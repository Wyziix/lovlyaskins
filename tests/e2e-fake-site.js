/* End-to-end test of the userscript on a FAKE Skinport-like site (not the real one).
 * Checks wiring: network hooks -> pricing -> tiers -> hide/badges -> alerts -> buyer modes.
 * The real site's markup and data still have to be confirmed in your browser.
 *
 * Needs: npm i ws   (and Playwright with Chromium)
 * Run:   node tests/e2e-fake-site.js
 */
const http = require('http');
const path = require('path');
const fs = require('fs');
const { WebSocketServer } = require('ws');
const { chromium } = require('playwright');
const { mpEncode } = require('./cases.js');

const SCRIPT = path.join(__dirname, '..', 'skinport-deal-scanner.user.js');

const sale = (id, name, title, priceC, sugC, extra) => Object.assign({
  saleId: id, appid: 730, marketHashName: name, marketName: title, url: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
  salePrice: priceC, suggestedPrice: sugC, currency: 'EUR', wear: 0.2, lock: null,
}, extra || {});
const A = sale(1001, 'AK-47 | Redline (Field-Tested)', 'Redline', 1000, 2000);           // sure (live via ws text)
const B = sale(1002, 'AWP | Asiimov (Field-Tested)', 'Asiimov', 3000, 3200);              // hide
const C = sale(1003, 'M4A1-S | Printstream (Minimal Wear)', 'Printstream', 5000, 8000);   // alert (volume below auto-buy rule)
const D = sale(1004, 'Glock-18 | Fade (Factory New)', 'Fade', 50000, 100000);             // alert, binary frame only, no card
const E = sale(1005, 'P250 | Sand Dune (Field-Tested)', 'Sand Dune', 3, 4);               // hide (too cheap)
const F = sale(1006, 'MP9 | Hydra (Field-Tested)', 'Hydra', 900, 950);                    // hide

const hist = (name, m7, v7, m30, m1, v1) => ({
  market_hash_name: name, currency: 'EUR',
  last_24_hours: { median: m1, volume: v1 }, last_7_days: { median: m7, volume: v7 }, last_30_days: { median: m30, volume: v7 * 4 }, last_90_days: {},
});
const HISTORY = [
  hist(A.marketHashName, 20, 30, 20, 20, 5),
  hist(B.marketHashName, 31, 40, 31, 31, 6),
  hist(C.marketHashName, 75, 4, 75, 75, 0),
  hist(D.marketHashName, 1000, 4, 1000, null, 0),
  hist(E.marketHashName, 0.04, 100, 0.04, 0.04, 20),
  hist(F.marketHashName, 9.5, 50, 9.5, 9.5, 8),
];
const ITEMS = [
  { market_hash_name: A.marketHashName, currency: 'EUR', min_price: 18, suggested_price: 20, quantity: 12 },
  { market_hash_name: B.marketHashName, currency: 'EUR', min_price: 30, suggested_price: 32, quantity: 40 },
];

const euro = (c) => (c / 100).toFixed(2).replace('.', ',') + ' €';
const HEADER = '<header><a class="cart" href="/ru/cart">Корзина <span id="cc">0</span></a></header>' +
  '<script>function updCart(){document.getElementById("cc").textContent=JSON.parse(localStorage.cart||"[]").length}updCart()</script>';

const MARKET = `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Маркет</title></head><body>${HEADER}
<div class="grid" style="display:grid;grid-template-columns:repeat(4,220px);gap:8px"></div>
<script>
const grid = document.querySelector('.grid');
const euro = ${euro.toString()};
function card(s) {
  const d = document.createElement('div'); d.className = 'ItemPreview'; d.style.cssText = 'height:200px;border:1px solid #ccc;padding:8px';
  // fake.slugOnly: like the real Skinport, the link has no sale id ("/item/<slug>")
  d.dataset.sale = s.saleId;
  d.innerHTML = '<a class="ItemPreview-link" href="/ru/item/' + s.url + (localStorage['fake.slugOnly'] ? '' : '/' + s.saleId) + '"><div>Мгновенно</div><div class="price">' + euro(s.salePrice) +
    '</div><div>-' + Math.round((1 - s.salePrice / s.suggestedPrice) * 100) + '%</div><div>Референтная цена ' + euro(s.suggestedPrice) + '</div><div>' + s.marketName + '</div></a>' +
    '<button class="cartbtn">В корзину</button>';
  d.querySelector('.cartbtn').onclick = () => { const c = JSON.parse(localStorage.cart || '[]'); c.push(s); localStorage.cart = JSON.stringify(c); updCart(); };
  return d;
}
fetch('/api/browse/730?sort=date&order=desc').then(r => r.json()).then(j => j.items.forEach(s => grid.appendChild(card(s))));
const ws = new WebSocket('ws://' + location.host + '/socket.io/?EIO=4&transport=websocket');
ws.binaryType = 'arraybuffer';
ws.onmessage = (e) => {
  if (typeof e.data === 'string' && e.data.startsWith('42')) {
    const [ev, p] = JSON.parse(e.data.slice(2));
    if (ev === 'saleFeed' && p.eventType === 'listed') p.sales.forEach(s => grid.prepend(card(s)));
  }
};
</script></body></html>`;

const CART = `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Корзина</title></head><body>${HEADER}
<div id="items"></div><div>Способ оплаты: Баланс Skinport</div><button id="pay">Оплатить</button><div id="res"></div>
<script>
const items = JSON.parse(localStorage.cart || '[]');
const euro = ${euro.toString()};
document.getElementById('items').textContent = items.map(s => s.marketName + ' ' + euro(s.salePrice)).join(' | ');
document.getElementById('pay').textContent = 'Оплатить ' + euro(items.reduce((a, s) => a + s.salePrice, 0));
document.getElementById('pay').onclick = () => {
  localStorage.paidClicks = String(Number(localStorage.paidClicks || 0) + 1);
  if (localStorage['fake.captcha']) {
    const f = document.createElement('iframe'); f.title = 'hCaptcha challenge'; f.src = 'about:blank'; document.body.appendChild(f);
  } else {
    setTimeout(() => { document.getElementById('res').textContent = 'Спасибо! Покупка завершена.'; localStorage.cart = '[]'; updCart(); }, 300);
  }
};
</script></body></html>`;

// GM_* stubs backed by localStorage, so state survives page loads like Tampermonkey storage.
const GM_STUBS = `
(() => {
  const load = () => JSON.parse(localStorage.getItem('__gm') || '{}');
  window.GM_getValue = (k) => { const v = load()[k]; return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); };
  window.GM_setValue = (k, v) => { const s = load(); s[k] = v; localStorage.setItem('__gm', JSON.stringify(s)); };
  window.GM_notification = (d) => { const n = JSON.parse(localStorage.getItem('__notes') || '[]'); n.push(d.title + ' | ' + d.text); localStorage.setItem('__notes', JSON.stringify(n)); };
  window.GM_xmlhttpRequest = (o) => {
    if (localStorage['fake.apiDown']) { setTimeout(() => o.onload && o.onload({ status: 503, responseText: '' }), 10); return; }
    const u = o.url.replace('https://api.skinport.com', location.origin + '/mockapi');
    fetch(u, { method: o.method, body: o.data }).then((r) => r.text().then((t) => o.onload && o.onload({ status: r.status, responseText: t })))
      .catch(() => o.onerror && o.onerror());
  };
  window.GM_openInTab = (url, opts) => { const t = JSON.parse(localStorage.getItem('__tabs') || '[]'); t.push({ url, active: !!(opts && opts.active) }); localStorage.setItem('__tabs', JSON.stringify(t)); };
  window.unsafeWindow = window;
})();`;

function startServer() {
  const server = http.createServer((req, res) => {
    const json = (o) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)); };
    const html = (s) => { res.setHeader('content-type', 'text/html; charset=utf-8'); res.end(s); };
    if (req.url.startsWith('/api/browse')) return json({ success: true, items: [B, C, E, F] });
    if (req.url.startsWith('/mockapi/v1/sales/history')) return json(HISTORY);
    if (req.url.startsWith('/mockapi/v1/items')) return json(ITEMS);
    if (req.url.startsWith('/ru/market')) return html(MARKET);
    if (req.url.startsWith('/ru/cart')) return html(CART);
    // item page: with an offer id it shows that offer; without, another seller's cheaper-looking offer
    if (/\/item\//.test(req.url)) {
      const id = (/\/item\/[^/?#]+\/(\d+)/.exec(req.url) || [])[1];
      const s = [A, B, C, D, E, F].find((x) => String(x.saleId) === id);
      // "Latest sales" like Skinport's item page; prices come from localStorage['fake.sales'] (euros, | separated)
      const rows = "<div class=\"ItemHistory\"><ul><li class=\"ItemHistory-link\">Sales history</li><li class=\"ItemHistory-link active\">Latest sales</li></ul><div class=\"ItemHistoryList\"></div></div>" +
        "<script>setTimeout(() => { const l = document.querySelector('.ItemHistoryList'); (localStorage['fake.sales'] || '19|19.5|20|18.8|19.2').split('|').forEach((p, i) => {" +
        " const r = document.createElement('div'); r.className = 'ItemHistoryList-row'; r.innerHTML = '<div class=\"ItemHistoryList-col\"><a class=\"ItemHistoryList-link\" href=\"#\">Dec ' + (19 - i) + ', 2026 8:20 AM</a></div><div class=\"ItemHistoryList-col\">Field-Tested 0.2' + i + '</div><div class=\"ItemHistoryList-col\">€' + Number(p).toFixed(2) + '</div>'; l.appendChild(r); }); }, 800);</script>";
      return html('<!doctype html><title>' + (s ? s.marketHashName : 'Item') + ' - Counter-Strike 2 - Skinport</title><h1>' + (s ? s.marketName : 'Item') + '</h1><div>' + (s ? euro(s.salePrice) : '99,00 €') + '</div>' + rows);
    }
    return html('<!doctype html><title>blank</title>');
  });
  const wss = new WebSocketServer({ server });
  wss.on('connection', (ws) => {
    ws.send('0{"sid":"x","upgrades":[],"pingInterval":25000,"pingTimeout":20000}');
    ws.send('40{"sid":"y"}');
    setTimeout(() => ws.send('42' + JSON.stringify(['saleFeed', { eventType: 'listed', sales: [A] }])), 1500);
    setTimeout(() => ws.send(Buffer.from(mpEncode({ type: 2, data: ['saleFeed', { eventType: 'listed', sales: [D] }], nsp: '/' }))), 2000);
  });
  return new Promise((r) => server.listen(0, () => r(server)));
}

let failures = 0;
const check = (name, cond, extra) => { console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond || extra === undefined ? '' : '  -> ' + JSON.stringify(extra))); if (!cond) failures++; };

async function scenario(browser, base, name, gmSeed, extraLocal, fn) {
  console.log('\n== ' + name);
  // older scenarios test the buyer without the latest-sales check (covered by its own scenarios)
  gmSeed = Object.assign({}, gmSeed, { cfg: Object.assign({ autobuyNeedsLastSales: false }, gmSeed.cfg) });
  const ctx = await browser.newContext({ viewport: { width: 1300, height: 900 }, deviceScaleFactor: process.env.SHOT ? 2 : 1 });
  await ctx.addInitScript(GM_STUBS);
  // the helper page /blank (used to seed storage) must not run the userscript
  await ctx.addInitScript("if (location.pathname !== '/blank') {\n" + fs.readFileSync(SCRIPT, 'utf8') + '\n}');
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(base + '/blank');
  await page.evaluate(([gm, extra]) => { localStorage.clear(); localStorage.setItem('__gm', JSON.stringify(gm)); for (const [k, v] of Object.entries(extra)) localStorage.setItem(k, v); }, [gmSeed, extraLocal || {}]);
  await page.goto(base + '/ru/market');
  await fn(page);
  check('no page errors', errors.length === 0, errors);
  await ctx.close();
}

const gm = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('__gm') || '{}'));
const tabs = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('__tabs') || '[]'));
const notes = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('__notes') || '[]'));
const cardAttr = (page, id, attr) => page.evaluate(([id, attr]) => { const a = document.querySelector('a[href$="/' + id + '"]'); return a ? a.closest('.ItemPreview').getAttribute(attr) : 'NO CARD'; }, [id, attr]);
const panelText = (page) => page.evaluate(() => { const h = document.getElementById('spds-host'); if (!h || !h.shadowRoot) return ''; return [...h.shadowRoot.children].filter((e) => e.tagName !== 'STYLE').map((e) => e.textContent).join(' '); });
const badge = (page, id) => page.evaluate((id) => { const a = document.querySelector('a[href$="/' + id + '"]'); const b = a && a.closest('.ItemPreview').querySelector('.spds-badge'); return b ? b.textContent : null; }, id);

(async () => {
  const server = await startServer();
  const base = 'http://localhost:' + server.address().port;
  const browser = await chromium.launch();

  await scenario(browser, base, 'dry-run: hide, badges, alerts, would-buy log, kill switch', { cfg: {} }, null, async (page) => {
    await page.locator('#spds-host >> text=ARM SOUND').click();
    await page.waitForFunction(() => document.querySelector('a[href$="/1001"]'), null, { timeout: 8000 });
    await page.waitForTimeout(2500);
    check('A (sure) visible with SURE badge', (await badge(page, 1001) || '').startsWith('SURE'), await badge(page, 1001));
    check('A highlighted', (await cardAttr(page, 1001, 'data-spds-hl')) === '1');
    check('B hidden (small discount)', (await cardAttr(page, 1002, 'data-spds-hide')) === '1');
    check('C visible as DEAL (low volume) from network data', /^DEAL -33/.test(await badge(page, 1003) || '') && (await cardAttr(page, 1003, 'data-spds-hide')) === null, await badge(page, 1003));
    check('E hidden (too cheap)', (await cardAttr(page, 1005, 'data-spds-hide')) === '1');
    check('F hidden', (await cardAttr(page, 1006, 'data-spds-hide')) === '1');
    const g = await gm(page);
    const wb = (g.log || []).filter((e) => e.result === 'would-buy');
    check('dry-run logged exactly one would-buy for A', wb.length === 1 && wb[0].saleId === '1001', g.log);
    check('would-buy has expected profit', wb[0] && wb[0].profitC === 591 && wb[0].refC === 1800, wb[0]);
    check('nothing added to cart in dry-run', (await page.textContent('#cc')) === '0');
    const n = await notes(page);
    check('desktop notifications for A, C and binary-only D', n.some((x) => x.startsWith('SURE deal €10.00')) && n.some((x) => x.includes('Printstream')) && n.some((x) => x.includes('Glock-18 | Fade')), n);
    check('no page-only alert when network data exists', !n.some((x) => /page only/.test(x)), n);
    const tb = await tabs(page);
    check('opened background tabs for A, C, D (sure + deals)', tb.length === 3 && tb.every((x) => !x.active) &&
      tb.some((x) => /\/item\/ak-47-redline-field-tested-?\/1001(#|$)/.test(x.url)) && tb.some((x) => /\/1003(#|$)/.test(x.url)) && tb.some((x) => /\/1004(#|$)/.test(x.url)), tb);
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
    const panel = await panelText(page);
    check('panel shows DRY-RUN, ARMED, ALARM', /DRY-RUN/.test(panel) && /ARMED/.test(panel) && /ALARM/.test(panel), panel.slice(0, 200));
    check('panel health OK', /Health: OK/.test(panel), panel.slice(0, 400));
    const titles = [];
    for (let i = 0; i < 4; i++) { titles.push(await page.title()); await page.waitForTimeout(450); }
    check('title flashes', titles.some((x) => /!!!/.test(x)), titles);
    const before = (await tabs(page)).length;
    await page.locator('#spds-host tr', { hasText: 'Glock-18' }).getByRole('button', { name: 'open' }).click();
    await page.locator('#spds-host').getByRole('link', { name: 'M4A1-S | Printstream (Minimal Wear)' }).click();
    await page.waitForTimeout(300);
    const after = await tabs(page);
    check('deal "open" button and name link open via Tampermonkey (active tab, no window.open)',
      after.length === before + 2 && after.slice(-2).every((x) => x.active) && /\/1004(#|$)/.test(after[after.length - 2].url) && /\/1003(#|$)/.test(after[after.length - 1].url) && page.context().pages().length === 1, after);
    check('"find" only for deals with a card on the page',
      (await page.locator('#spds-host tr', { hasText: 'Glock-18' }).getByRole('button', { name: 'find' }).count()) === 0 &&
      (await page.locator('#spds-host tr', { hasText: 'Printstream' }).getByRole('button', { name: 'find' }).count()) === 1);
    {
      // A human click holds the button ~100-300 ms. If the panel rebuilds the row meanwhile, the click is lost.
      const n0 = (await tabs(page)).length;
      const box = await page.locator('#spds-host tr', { hasText: 'Glock-18' }).getByRole('button', { name: 'open' }).boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.waitForTimeout(1300);
      await page.mouse.up();
      await page.waitForTimeout(300);
      check('slow click on "open" during an alarm still works', (await tabs(page)).length === n0 + 1);
    }
    await page.locator('#spds-host >> text=ACKNOWLEDGE').click();
    await page.waitForTimeout(400);
    check('acknowledge stops alarm', !/ALARM|NEW DEAL/.test(await panelText(page)));
    check('acknowledge clears card highlights', (await page.evaluate(() => document.querySelectorAll('[data-spds-hl]').length)) === 0);
    await page.evaluate(() => { const d = document.createElement('div'); d.id = 'ghost'; d.className = 'modal-backdrop'; d.style.cssText = 'position:fixed;inset:0;z-index:999;opacity:0'; document.body.appendChild(d); });
    await page.mouse.click(300, 300);
    await page.waitForTimeout(400);
    check('health box names an invisible overlay that eats clicks', /covering the page: div#ghost\.modal-backdrop/.test(await panelText(page)), (await panelText(page)).slice(0, 500));
    await page.evaluate(() => document.getElementById('ghost').remove());
    await page.locator('#spds-host').getByRole('button', { name: 'Mute', exact: true }).click();
    await page.waitForTimeout(400);
    check('mute shows MUTED and persists', /MUTED/.test(await panelText(page)) && (await gm(page))['ui.muted'] === true);
    await page.locator('#spds-host').getByRole('button', { name: 'Unmute', exact: true }).click();
    await page.locator('#spds-host >> text=Show all: off').click();
    await page.waitForTimeout(500);
    check('show all reveals hidden cards (dimmed)', (await cardAttr(page, 1002, 'data-spds-hide')) === null && (await cardAttr(page, 1002, 'data-spds-dim')) === '1');
    await page.keyboard.press('Control+Shift+K');
    await page.waitForTimeout(400);
    check('Ctrl+Shift+K kills auto-buy', (await gm(page)).cfg.autobuyEnabled === false);
    check('panel shows AUTO-BUY OFF', /AUTO-BUY OFF/.test(await panelText(page)));
  });

  await scenario(browser, base, 'rehearsal: add to cart, open cart, stop before paying', { cfg: { buyMode: 'rehearsal' } }, null, async (page) => {
    await page.waitForURL(/\/ru\/cart/, { timeout: 12000 });
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('__gm') || '{}')['buy.rehearsalOk'], null, { timeout: 8000 });
    const g = await gm(page);
    check('rehearsalOk saved with pay button label', g['buy.rehearsalOk'] && /Оплатить/.test(g['buy.rehearsalOk'].pay), g['buy.rehearsalOk']);
    check('log result rehearsal-ok', (g.log || []).some((e) => e.result === 'rehearsal-ok' && e.saleId === '1001'), g.log);
    check('pay NOT clicked', (await page.evaluate(() => localStorage.paidClicks || '0')) === '0');
    check('pay button highlighted', (await page.getAttribute('#pay', 'data-spds-hl')) === '1');
    check('buy state cleared', !g['buy.state']);
  });

  await scenario(browser, base, 'live: buys from balance when nothing unexpected shows up',
    { cfg: { buyMode: 'live' }, 'buy.rehearsalOk': { t: 1 } }, null, async (page) => {
      await page.waitForURL(/\/ru\/cart/, { timeout: 12000 });
      await page.waitForFunction(() => (JSON.parse(localStorage.getItem('__gm') || '{}').log || []).some((e) => e.result === 'bought' || e.result === 'stopped'), null, { timeout: 15000 });
      const g = await gm(page);
      const e = g.log.find((x) => x.saleId === '1001');
      check('log result bought', e && e.result === 'bought', g.log);
      check('pay clicked once', (await page.evaluate(() => localStorage.paidClicks)) === '1');
      check('spend recorded', (g['attempts.live-paid'] || []).length === 1);
      check('BOUGHT notification', (await notes(page)).some((x) => x.startsWith('BOUGHT €10.00')));
    });

  await scenario(browser, base, 'live: captcha after paying -> stop and alarm',
    { cfg: { buyMode: 'live' }, 'buy.rehearsalOk': { t: 1 } }, { 'fake.captcha': '1' }, async (page) => {
      await page.waitForURL(/\/ru\/cart/, { timeout: 12000 });
      await page.waitForFunction(() => (JSON.parse(localStorage.getItem('__gm') || '{}').log || []).some((e) => e.result === 'bought' || e.result === 'stopped'), null, { timeout: 15000 });
      const g = await gm(page);
      const e = g.log.find((x) => x.saleId === '1001');
      check('log result stopped with captcha reason', e && e.result === 'stopped' && /frame: .*hCaptcha/.test(e.note), e);
      check('BUY STOPPED notification', (await notes(page)).some((x) => x.startsWith('BUY STOPPED')));
      await page.waitForTimeout(600);
      check('alarm active', /ALARM/.test(await panelText(page)));
    });

  await scenario(browser, base, 'live: cart not empty -> refuses to start',
    { cfg: { buyMode: 'live' }, 'buy.rehearsalOk': { t: 1 } }, { cart: JSON.stringify([F]) }, async (page) => {
      await page.waitForFunction(() => (JSON.parse(localStorage.getItem('__gm') || '{}').log || []).some((e) => e.result === 'stopped'), null, { timeout: 12000 });
      const g = await gm(page);
      check('stopped: cart is not empty', /cart is not empty/.test(g.log.find((x) => x.result === 'stopped').note), g.log);
      check('stayed on market page', /\/ru\/market/.test(page.url()));
    });

  await scenario(browser, base, 'two market tabs: one scans, the other is standby; acknowledge works across tabs', { cfg: {} }, null, async (page) => {
    await page.waitForFunction(() => document.querySelector('a[href$="/1001"]'), null, { timeout: 8000 });
    await page.waitForTimeout(2000);
    const page2 = await page.context().newPage();
    await page2.goto(base + '/ru/market');
    await page2.waitForFunction(() => document.querySelector('a[href$="/1001"]'), null, { timeout: 8000 });
    await page2.waitForTimeout(3000);
    check('first tab SCANNING', /SCANNING/.test(await panelText(page)));
    check('second tab STANDBY', /STANDBY/.test(await panelText(page2)), (await panelText(page2)).slice(0, 120));
    const n = await notes(page);
    check('no duplicate notifications from the second tab', n.filter((x) => x.startsWith('SURE deal')).length === 1, n);
    check('second tab still badges and hides', (await cardAttr(page2, 1002, 'data-spds-hide')) === '1' && /^SURE/.test(await badge(page2, 1001) || ''));
    check('first tab alarm on', /ALARM/.test(await panelText(page)));
    await page2.locator('#spds-host >> text=ACKNOWLEDGE').click();
    await page.waitForTimeout(1600);
    check('ACKNOWLEDGE in tab 2 silences tab 1', !/ALARM|NEW DEAL/.test(await panelText(page)), (await panelText(page)).slice(0, 120));
    await page2.locator('#spds-host >> text=Scan in this tab').click();
    await page.waitForTimeout(2500);
    check('Scan in this tab moves scanning to tab 2', /SCANNING/.test(await panelText(page2)) && /STANDBY/.test(await panelText(page)));
    await page2.close();
  });

  await scenario(browser, base, 'price API down: nothing hidden, clear error, no buying', { cfg: {} }, { 'fake.apiDown': '1' }, async (page) => {
    await page.waitForFunction(() => document.querySelector('a[href$="/1001"]'), null, { timeout: 8000 });
    await page.waitForTimeout(2500);
    check('B not hidden while price data is missing', (await cardAttr(page, 1002, 'data-spds-hide')) === null);
    const t = await panelText(page);
    check('panel shows sales data error', /No Skinport sales data yet: HTTP 503/.test(t), t.slice(0, 300));
    check('no would-buy without price data', !((await gm(page)).log || []).some((e) => e.result === 'would-buy'));
  });

  await scenario(browser, base, 'card links without sale id (real Skinport format): matched by item + price', { cfg: {} }, { 'fake.slugOnly': '1' }, async (page) => {
    await page.locator('#spds-host >> text=ARM SOUND').click();
    await page.waitForFunction(() => document.querySelector('[data-sale="1001"]'), null, { timeout: 8000 });
    await page.waitForTimeout(2500);
    const bySale = (id) => page.evaluate((id) => { const c = document.querySelector('[data-sale="' + id + '"]'); const b = c && c.querySelector('.spds-badge'); return { badge: b ? b.textContent : null, hide: c ? c.getAttribute('data-spds-hide') : 'NO CARD' }; }, id);
    check('links really have no sale id', (await page.getAttribute('[data-sale="1001"] a', 'href')) === '/ru/item/ak-47-redline-field-tested-');
    check('A gets SURE badge from network data', ((await bySale(1001)).badge || '').startsWith('SURE'), await bySale(1001));
    check('C gets DEAL badge from network data', /^DEAL -33/.test((await bySale(1003)).badge || ''), await bySale(1003));
    check('B hidden', (await bySale(1002)).hide === '1');
    const panel = await panelText(page);
    check('no "never matches" error', !/never matches/.test(panel), panel.slice(0, 400));
    check('data-matched counts cards', /data-matched [1-9]/.test(panel), panel.slice(0, 400));
    const wb = ((await gm(page)).log || []).filter((e) => e.result === 'would-buy');
    const tb = await tabs(page);
    const tabA = tb.find((x) => /ak-47-redline/.test(x.url));
    check('opened tab for A links the exact offer, not the bare item page', tabA && /\/item\/ak-47-redline-field-tested-\/1001#spds-1001-1000$/.test(tabA.url), tb);
    check('deals list does not mark A as "(item page)"', !/Redline[^|]*\(item page\)/.test(panel));
    if (tabA) {
      const p2 = await page.context().newPage();
      await p2.goto(tabA.url);
      await p2.waitForSelector('#spds-offer', { timeout: 8000 });
      check('opened offer page: green "deal price is on this page"', /Deal price €10\.00 is on this page/.test(await p2.textContent('#spds-offer')));
      await p2.goto(tabA.url.replace(/\/1001#/, '#'));
      await p2.waitForSelector('#spds-offer', { timeout: 20000 });
      check('bare item page: red "another seller" warning', /does not show the deal price €10\.00/.test(await p2.textContent('#spds-offer')));
      await p2.close();
    }
    check('would-buy for A with card on page', wb.length === 1 && wb[0].saleId === '1001' && /card on page: yes, page price matches/.test(wb[0].note), wb);
  });

  await scenario(browser, base, 'rehearsal with card links without sale id', { cfg: { buyMode: 'rehearsal' } }, { 'fake.slugOnly': '1' }, async (page) => {
    await page.waitForURL(/\/ru\/cart/, { timeout: 12000 });
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('__gm') || '{}')['buy.rehearsalOk'], null, { timeout: 8000 });
    const g = await gm(page);
    check('rehearsal-ok for A', (g.log || []).some((e) => e.result === 'rehearsal-ok' && e.saleId === '1001'), g.log);
    check('cart holds A only', (await page.textContent('#items')) === 'Redline 10,00 €');
    check('pay NOT clicked', (await page.evaluate(() => localStorage.paidClicks || '0')) === '0');
  });

  for (const [label, prices, expectBuy] of [['latest sales confirm the deal -> would-buy', '19|19.5|20|18.8|19.2', true], ['latest sales are low -> skipped', '13|12.5|13.2|12.9|13', false]]) {
    await scenario(browser, base, 'dry-run with latest-sales check: ' + label, { cfg: { autobuyNeedsLastSales: true } }, { 'fake.sales': prices }, async (page) => {
      await page.waitForFunction(() => document.querySelector('a[href$="/1001"]'), null, { timeout: 8000 });
      await page.waitForTimeout(2500);
      const g0 = await gm(page);
      check('no buy decision before the latest sales are read', !(g0.log || []).some((e) => e.saleId === '1001'), g0.log);
      const tabA = (await tabs(page)).find((x) => /\/1001#/.test(x.url));
      check('item tab for A was opened', !!tabA, await tabs(page));
      const p2 = await page.context().newPage();
      await p2.goto(tabA.url);
      await page.waitForTimeout(5000);
      const g = await gm(page);
      const ls = g.lastSales && g.lastSales['AK-47 | Redline (Field-Tested)'];
      check('item tab stored 5 latest sales under the market name', ls && ls.sales.length === 5 && ls.sales[0].f === 0.2, ls);
      const log = (g.log || []).filter((e) => e.saleId === '1001');
      if (expectBuy) check('would-buy after the check', log.length === 1 && log[0].result === 'would-buy', log);
      else {
        check('skipped with a latest-sales reason', log.length === 1 && log[0].result === 'skipped' && /latest sales/.test(log[0].note), log);
        check('badge no longer SURE', !(await badge(page, 1001) || '').startsWith('SURE'), await badge(page, 1001));
      }
      check('deals list shows latest sales', /last 5: med/.test(await panelText(page)));
      await p2.close();
    });
  }

  await scenario(browser, base, 'dry-run with latest-sales check: item tab never loads -> skipped after the wait', { cfg: { autobuyNeedsLastSales: true, lastSalesWaitSec: 3 } }, null, async (page) => {
    await page.waitForFunction(() => document.querySelector('a[href$="/1001"]'), null, { timeout: 8000 });
    await page.waitForTimeout(7000);
    const log = ((await gm(page)).log || []).filter((e) => e.saleId === '1001');
    check('skipped: latest sales not read in time', log.length === 1 && log[0].result === 'skipped' && /not read within 3 s/.test(log[0].note), log);
  });

  await scenario(browser, base, 'switching to live without a rehearsal is refused', { cfg: {} }, null, async (page) => {
    page.on('dialog', (d) => d.accept());
    await page.locator('#spds-host').getByRole('button', { name: 'Settings', exact: true }).click();
    await page.locator('#spds-host select[data-key="buyMode"]').selectOption('live');
    await page.locator('#spds-host >> text=Save settings').click();
    await page.waitForTimeout(400);
    check('mode stays dry', (await gm(page)).cfg.buyMode === 'dry');
  });

  await browser.close();
  server.close();
  console.log('\n' + (failures ? failures + ' check(s) FAILED' : 'all checks passed'));
  process.exitCode = failures ? 1 : 0;
})().catch((e) => { console.error(e); process.exit(1); });
