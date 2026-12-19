// ==UserScript==
// @name         Skinport capture (stage 0)
// @namespace    lovlyaskins
// @version      0.1.1
// @description  Records Skinport fetch/XHR/websocket traffic and the rendered page so the deal scanner can be built from real data. Saves a local JSON file; sends nothing anywhere.
// @match        https://skinport.com/*
// @match        https://*.skinport.com/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

/* Stage 0 recorder.
 * - Hooks fetch, XMLHttpRequest and WebSocket before the site's code runs.
 * - Keeps everything in memory only. "Download capture" writes one JSON file.
 * - Scrubs values whose key/param name looks sensitive (token, csrf, email,
 *   session, steamid, tradelink, balance, ...). Binary websocket frames are
 *   saved as base64 and can't be scrubbed by key.
 */
(function () {
  'use strict';

  const W = window;
  if (W.__spCaptureLoaded) return;
  W.__spCaptureLoaded = true;

  const VERSION = '0.1.1';
  const BODY_CAP = 300 * 1024;          // per HTTP body
  const WS_FRAME_CAP = 64 * 1024;       // per websocket frame
  const MAX_HTTP = 2000;
  const MAX_WS_FRAMES = 4000;
  const TOTAL_CAP = 40 * 1024 * 1024;   // all stored bodies/frames together
  const NOISE_HOST = /google|doubleclick|facebook|sentry|hotjar|clarity\.ms|cloudflareinsights|intercom|tiktok|twitter|reddit|bing\.com|hubspot|segment|amplitude|mixpanel|datadog|onesignal|yandex/i;
  const SENSITIVE = /csrf|xsrf|token|secret|passw|e_?mail|session|cookie|auth|trade_?(link|url)|api_?key|iban|phone|steam_?id|balance|wallet/i;

  const cap = {
    startedAt: new Date().toISOString(),
    http: [],
    ws: [],
    sockets: [],
    storedBytes: 0,
    dropped: { http: 0, ws: 0, bodies: 0 },
  };

  // ---------- helpers ----------
  const isSensitiveKey = (k) => SENSITIVE.test(String(k)) && !/^authors?$/i.test(String(k));
  const absUrl = (u) => { try { return new URL(u, location.href).toString(); } catch (_) { return String(u); } };
  const hostOf = (u) => { try { return new URL(u, location.href).hostname; } catch (_) { return ''; } };
  const isNoise = (u) => NOISE_HOST.test(hostOf(u));
  const isSkipType = (ct) => /^(image|font|video|audio)\//i.test(ct || '') || /text\/css/i.test(ct || '');
  const isBinaryType = (ct) => /msgpack|octet-stream|protobuf|cbor/i.test(ct || '');

  function room(n) {
    if (cap.storedBytes + n > TOTAL_CAP) { cap.dropped.bodies++; return false; }
    cap.storedBytes += n;
    return true;
  }

  function toU8(data) {
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    return null;
  }

  function concat(chunks) {
    let n = 0;
    for (const c of chunks) n += c.byteLength;
    const out = new Uint8Array(n);
    let o = 0;
    for (const c of chunks) { out.set(c, o); o += c.byteLength; }
    return out;
  }

  function b64(u8) {
    let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
  }

  function redactObj(v) {
    if (Array.isArray(v)) return v.map(redactObj);
    if (v && typeof v === 'object') {
      const o = {};
      for (const k of Object.keys(v)) o[k] = isSensitiveKey(k) ? '[redacted]' : redactObj(v[k]);
      return o;
    }
    return v;
  }

  function redactText(s) {
    if (typeof s !== 'string' || !s) return s;
    try { return JSON.stringify(redactObj(JSON.parse(s))); } catch (_) { /* not JSON */ }
    // socket.io / engine.io text packet: leading digits then JSON
    const m = /^(\d+)([[{][\s\S]*)$/.exec(s);
    if (m) { try { return m[1] + JSON.stringify(redactObj(JSON.parse(m[2]))); } catch (_) { /* fall through */ } }
    // form bodies: a=1&token=xyz
    if (/^[\w.%-]+=[^&]*(&[\w.%-]+=[^&]*)*$/.test(s)) {
      try {
        const p = new URLSearchParams(s);
        for (const k of [...p.keys()]) if (isSensitiveKey(k)) p.set(k, '[redacted]');
        return p.toString();
      } catch (_) { /* fall through */ }
    }
    return s.replace(
      /(["']?[\w-]*(?:csrf|xsrf|token|secret|password|email|session|steamid|tradelink|apikey)[\w-]*["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;&}\]]+)/gi,
      '$1"[redacted]"'
    );
  }

  function redactUrl(u) {
    try {
      const x = new URL(u);
      for (const k of [...x.searchParams.keys()]) if (isSensitiveKey(k)) x.searchParams.set(k, 'redacted');
      return x.toString();
    } catch (_) { return u; }
  }

  function decodeBody(u8, ct) {
    if (isBinaryType(ct)) return { b64: b64(u8) };
    try { return { text: new TextDecoder('utf-8', { fatal: true }).decode(u8) }; } catch (_) { return { b64: b64(u8) }; }
  }

  function reqBody(b) {
    if (b == null) return null;
    if (typeof b === 'string') return { text: b.slice(0, BODY_CAP) };
    if (typeof URLSearchParams !== 'undefined' && b instanceof URLSearchParams) return { text: b.toString().slice(0, BODY_CAP) };
    if (typeof FormData !== 'undefined' && b instanceof FormData) {
      const o = {};
      for (const [k, v] of b.entries()) o[k] = typeof v === 'string' ? v : '[file]';
      return { text: JSON.stringify(o) };
    }
    const u8 = toU8(b);
    if (u8) return { b64: b64(u8.slice(0, BODY_CAP)) };
    return { other: Object.prototype.toString.call(b) };
  }

  function newHttp(via, method, url, body) {
    if (cap.http.length >= MAX_HTTP) { cap.dropped.http++; return null; }
    const e = {
      t: Date.now(), via, method, url: absUrl(url),
      status: null, ct: null, req: reqBody(body),
      text: null, chunks: null, truncated: false,
    };
    cap.http.push(e);
    return e;
  }

  function storeText(e, s) {
    if (s == null) return;
    if (s.length > BODY_CAP) { s = s.slice(0, BODY_CAP); e.truncated = true; }
    if (room(s.length)) e.text = s;
  }

  function storeBytes(e, u8) {
    if (u8.byteLength > BODY_CAP) { u8 = u8.slice(0, BODY_CAP); e.truncated = true; }
    if (room(u8.byteLength)) e.chunks = [u8];
  }

  // ---------- fetch ----------
  const nativeFetch = W.fetch;
  if (typeof nativeFetch === 'function') {
    const hookedFetch = function (input, init) {
      const p = nativeFetch.apply(this, arguments);
      try {
        const url = typeof input === 'string' ? input : (input && input.url) || String(input);
        if (!isNoise(url)) {
          const method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
          const e = newHttp('fetch', method, url, init && init.body);
          if (e) p.then((res) => readFetch(e, res), (err) => { e.error = String(err); });
        }
      } catch (_) { /* never break the site */ }
      return p;
    };
    if (!setProp(W, 'fetch', hookedFetch)) (cap.hookErrors = cap.hookErrors || []).push('fetch: locked, not recorded');
  }

  async function readFetch(e, res) {
    try {
      e.status = res.status;
      e.ct = res.headers.get('content-type') || '';
      if (isSkipType(e.ct) || res.type === 'opaque' || !res.body) return;
      const reader = res.clone().body.getReader();
      e.chunks = [];
      let n = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const take = Math.min(value.byteLength, BODY_CAP - n);
        if (take <= 0 || !room(take)) { e.truncated = true; reader.cancel().catch(() => {}); break; }
        e.chunks.push(value.slice(0, take));
        n += take;
        if (take < value.byteLength) { e.truncated = true; reader.cancel().catch(() => {}); break; }
      }
    } catch (err) { e.readError = String(err); }
  }

  // Skinport (or an extension) can make XMLHttpRequest.prototype.send / WebSocket.prototype.send
  // read-only. Plain assignment then throws and used to kill this whole script, so no panel showed.
  function setProp(obj, k, v) {
    try { obj[k] = v; if (obj[k] === v) return true; } catch (_) { /* read-only */ }
    try { Object.defineProperty(obj, k, { value: v, writable: true, configurable: true }); return obj[k] === v; } catch (_) { return false; }
  }
  cap.hookErrors = cap.hookErrors || [];

  // ---------- XHR ----------
  try {
    const NX = W.XMLHttpRequest;
    const XP = NX && NX.prototype;
    if (XP) {
      const open = XP.open;
      const send = XP.send;
      const okOpen = setProp(XP, 'open', function (method, url) {
        try { this.__spc = { method: String(method).toUpperCase(), url: String(url) }; } catch (_) { /* ignore */ }
        return open.apply(this, arguments);
      });
      const okSend = okOpen && setProp(XP, 'send', function (body) {
        try {
          const m = this.__spc;
          if (m && !isNoise(m.url)) {
            const e = newHttp('xhr', m.method, m.url, body);
            if (e) this.addEventListener('loadend', () => readXhr(e, this));
          }
        } catch (_) { /* ignore */ }
        return send.apply(this, arguments);
      });
      if (!(okOpen && okSend)) {
        if (okOpen) setProp(XP, 'open', open);
        // Fallback: wrap the constructor and record each request when it finishes.
        const Wx = class XMLHttpRequest extends NX {
          constructor() {
            super();
            this.addEventListener('loadend', () => {
              try {
                const url = this.responseURL;
                if (!url || isNoise(url)) return;
                const e = newHttp('xhr', '?', url, null);
                if (e) readXhr(e, this);
              } catch (_) { /* ignore */ }
            });
          }
        };
        if (!setProp(W, 'XMLHttpRequest', Wx)) cap.hookErrors.push('xhr: locked, not recorded');
      }
    }
  } catch (err) { cap.hookErrors.push('xhr: ' + err); }

  function readXhr(e, x) {
    try {
      e.status = x.status;
      e.ct = x.getResponseHeader('content-type') || '';
      if (isSkipType(e.ct)) return;
      const rt = x.responseType;
      if (rt === '' || rt === 'text') storeText(e, x.responseText);
      else if (rt === 'json') storeText(e, JSON.stringify(x.response));
      else if (rt === 'arraybuffer' && x.response) storeBytes(e, new Uint8Array(x.response));
      else if (rt === 'blob' && x.response) x.response.arrayBuffer().then((b) => storeBytes(e, new Uint8Array(b)));
    } catch (err) { e.readError = String(err); }
  }

  // ---------- WebSocket ----------
  const NativeWS = W.WebSocket;
  if (typeof NativeWS === 'function') {
    const tracked = new WeakMap();
    const Wrapped = function WebSocket(url, protocols) {
      const ws = arguments.length > 1 ? new NativeWS(url, protocols) : new NativeWS(url);
      try { track(ws, url); } catch (_) { /* ignore */ }
      return ws;
    };
    Wrapped.prototype = NativeWS.prototype;
    for (const k of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']) Wrapped[k] = NativeWS[k];
    if (!setProp(W, 'WebSocket', Wrapped)) cap.hookErrors.push('ws: locked, not recorded');

    const nativeSend = NativeWS.prototype.send;
    if (!setProp(NativeWS.prototype, 'send', function (data) {
      try { const s = tracked.get(this); if (s) frame(s, 'out', data); } catch (_) { /* ignore */ }
      return nativeSend.apply(this, arguments);
    })) cap.hookErrors.push('ws send: locked, outgoing frames not recorded');

    function track(ws, url) {
      const s = { id: cap.sockets.length + 1, url: absUrl(String(url)), openedAt: Date.now(), closedAt: null };
      cap.sockets.push(s);
      tracked.set(ws, s);
      ws.addEventListener('open', () => { s.protocol = ws.protocol; s.binaryType = ws.binaryType; });
      ws.addEventListener('message', (ev) => frame(s, 'in', ev.data));
      ws.addEventListener('close', (ev) => { s.closedAt = Date.now(); s.closeCode = ev.code; });
    }
  }

  function frame(s, dir, data) {
    if (cap.ws.length >= MAX_WS_FRAMES) { cap.dropped.ws++; return; }
    const f = { t: Date.now(), sock: s.id, dir, type: null, size: 0, text: null, bytes: null, truncated: false };
    cap.ws.push(f);
    if (typeof data === 'string') {
      f.type = 'text';
      f.size = data.length;
      let t = data;
      if (t.length > WS_FRAME_CAP) { t = t.slice(0, WS_FRAME_CAP); f.truncated = true; }
      if (room(t.length)) f.text = t;
      return;
    }
    const u8 = toU8(data);
    if (u8) {
      f.type = 'binary';
      f.size = u8.byteLength;
      f.truncated = u8.byteLength > WS_FRAME_CAP;
      const c = u8.slice(0, WS_FRAME_CAP);
      if (room(c.byteLength)) f.bytes = c;
      return;
    }
    if (typeof Blob !== 'undefined' && data instanceof Blob) {
      f.type = 'binary';
      f.size = data.size;
      f.truncated = data.size > WS_FRAME_CAP;
      data.slice(0, WS_FRAME_CAP).arrayBuffer().then((b) => { if (room(b.byteLength)) f.bytes = new Uint8Array(b); });
    }
  }

  // ---------- DOM snapshot ----------
  function cssPath(el) {
    const parts = [];
    while (el && el.nodeType === 1 && el !== document.body && parts.length < 14) {
      let p = el.tagName.toLowerCase();
      if (el.id) p += '#' + el.id;
      const cls = [...el.classList].slice(0, 4).join('.');
      if (cls) p += '.' + cls;
      parts.unshift(p);
      el = el.parentElement;
    }
    return parts.join(' > ');
  }

  function cleanClone(el) {
    const c = el.cloneNode(true);
    c.querySelectorAll('svg').forEach((s) => { s.innerHTML = ''; });
    c.querySelectorAll('#sp-capture-panel').forEach((p) => p.remove());
    return c;
  }

  // Guess listing cards: links to item pages, climbed to the element that repeats in a grid.
  function findCards() {
    const links = [...document.querySelectorAll('a[href*="/item/"]')];
    const cards = [];
    const seen = new Set();
    for (const a of links) {
      let el = a;
      for (let i = 0; i < 8 && el.parentElement; i++) {
        const p = el.parentElement;
        const same = [...p.children].filter((c) => c.tagName === el.tagName && c.className === el.className);
        if (same.length >= 4) break;
        el = p;
      }
      if (seen.has(el)) continue;
      seen.add(el);
      cards.push(el);
      if (cards.length >= 6) break;
    }
    return cards.map((el) => ({
      path: cssPath(el),
      gridPath: el.parentElement ? cssPath(el.parentElement) : null,
      gridChildren: el.parentElement ? el.parentElement.children.length : null,
      text: (el.innerText || '').slice(0, 2000),
      html: cleanClone(el).outerHTML.slice(0, 60000),
    }));
  }

  function snapshotDom() {
    const root = cleanClone(document.documentElement);
    root.querySelectorAll('style').forEach((s) => { s.textContent = '/* ' + s.textContent.length + ' chars removed */'; });
    root.querySelectorAll('script:not([src])').forEach((s) => {
      let t = s.textContent;
      if (t.length > 200000) t = t.slice(0, 200000) + '/* truncated */';
      s.textContent = redactText(t);
    });
    root.querySelectorAll('meta, input').forEach((el) => {
      const n = el.getAttribute('name') || el.getAttribute('property') || el.id || '';
      if (isSensitiveKey(n) || el.type === 'password' || el.type === 'hidden') {
        if (el.hasAttribute('content')) el.setAttribute('content', '[redacted]');
        if (el.hasAttribute('value')) el.setAttribute('value', '[redacted]');
      }
    });
    let cards = [];
    try { cards = findCards(); } catch (err) { cards = [{ error: String(err) }]; }
    return { html: root.outerHTML, cards };
  }

  // ---------- export ----------
  function serialize() {
    const http = cap.http.map((e) => {
      const o = {
        t: e.t, via: e.via, method: e.method, url: redactUrl(e.url),
        status: e.status, ct: e.ct,
      };
      if (e.truncated) o.truncated = true;
      if (e.error) o.error = e.error;
      if (e.readError) o.readError = e.readError;
      if (e.req) o.req = e.req.text != null ? { text: redactText(e.req.text) } : e.req;
      let body = e.text != null ? { text: e.text } : null;
      if (!body && e.chunks && e.chunks.length) body = decodeBody(concat(e.chunks), e.ct);
      if (body && body.text != null) o.res = redactText(body.text);
      else if (body && body.b64) o.resB64 = body.b64;
      return o;
    });
    const ws = cap.ws.map((f) => {
      const o = { t: f.t, sock: f.sock, dir: f.dir, type: f.type, size: f.size };
      if (f.truncated) o.truncated = true;
      if (f.text != null) o.text = redactText(f.text);
      if (f.bytes) o.b64 = b64(f.bytes);
      return o;
    });
    return {
      meta: {
        tool: 'skinport-capture', version: VERSION,
        startedAt: cap.startedAt, savedAt: new Date().toISOString(),
        page: redactUrl(location.href), title: document.title,
        navigatorLang: navigator.language, htmlLang: document.documentElement.lang,
        userAgent: navigator.userAgent,
        viewport: { w: innerWidth, h: innerHeight },
        counts: { http: http.length, sockets: cap.sockets.length, wsFrames: ws.length },
        dropped: cap.dropped,
        hookErrors: cap.hookErrors || [],
      },
      sockets: cap.sockets.map((s) => Object.assign({}, s, { url: redactUrl(s.url) })),
      http,
      ws,
      dom: snapshotDom(),
    };
  }

  function download() {
    let json;
    try { json = JSON.stringify(serialize()); } catch (err) { alert('Capture export failed: ' + err); return; }
    const blob = new Blob([json], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'skinport-capture-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 5000);
  }

  function clear() {
    cap.http.length = 0;
    cap.ws.length = 0;
    cap.storedBytes = 0;
    cap.dropped = { http: 0, ws: 0, bodies: 0 };
    cap.startedAt = new Date().toISOString();
  }

  // ---------- panel ----------
  function button(label, fn) {
    const b = document.createElement('button');
    b.textContent = label;
    b.style.cssText = 'margin:6px 6px 0 0;padding:3px 8px;background:#1b2530;color:#7CFC9A;border:1px solid #7CFC9A;border-radius:4px;font:12px monospace;cursor:pointer';
    b.addEventListener('click', (ev) => { ev.preventDefault(); ev.stopPropagation(); fn(); });
    return b;
  }

  function mountPanel() {
    if (!document.body || document.getElementById('sp-capture-panel')) return;
    const p = document.createElement('div');
    p.id = 'sp-capture-panel';
    p.style.cssText = 'position:fixed;left:12px;bottom:12px;z-index:2147483647;background:#0b0f14;color:#7CFC9A;font:12px/1.4 monospace;padding:8px 10px;border:1px solid #7CFC9A;border-radius:6px;box-shadow:0 2px 10px rgba(0,0,0,.5);max-width:320px';
    const stats = document.createElement('div');
    stats.id = 'sp-cap-stats';
    stats.textContent = 'REC';
    p.appendChild(stats);
    p.appendChild(button('Download capture', download));
    p.appendChild(button('Clear', clear));
    document.body.appendChild(p);
  }

  setInterval(() => {
    mountPanel();
    const s = document.getElementById('sp-cap-stats');
    if (!s) return;
    const bin = cap.ws.filter((f) => f.type === 'binary').length;
    s.textContent =
      'REC  http ' + cap.http.length +
      ' | ws ' + cap.sockets.length + ' sock, ' + cap.ws.length + ' frames (' + bin + ' bin)' +
      ' | ' + (cap.storedBytes / 1048576).toFixed(1) + ' MB';
  }, 1000);
})();
