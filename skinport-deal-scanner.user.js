// ==UserScript==
// @name         Skinport Deal Scanner
// @namespace    lovlyaskins
// @version      1.2.0
// @description  Scans Skinport CS2 listings live, hides non-deals, alarms on deals, auto-buys only "sure" deals (dry-run by default). Profit is computed for reselling on Skinport.
// @match        https://skinport.com/*
// @run-at       document-start
// @sandbox      JavaScript
// @noframes
// @grant        unsafeWindow
// @grant        GM_xmlhttpRequest
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_notification
// @grant        GM_openInTab
// @connect      api.skinport.com
// @connect      api.telegram.org
// ==/UserScript==

(function () {
  'use strict';

  /* =====================================================================
   * 1. CONFIG
   * ===================================================================== */

  const VERSION = '1.2.0';

  const DEFAULTS = {
    cfgVersion: 2,
    currency: 'EUR',
    // resale math (you resell on Skinport)
    sellerFeePct: 8,
    undercutPct: 2,
    holdBufferPct: 2,
    lockBufferPerDayPct: 0,
    buyerFeePct: 0,
    payoutFeePct: 0,
    useMedian7d: true,
    useMedian24h: true,
    min24hVolumeForMedian: 3,
    useLowestListing: true,
    useSuggested: false,
    useLastSales: true, // median of the latest sales read from the item page
    lastSalesCount: 10,
    lastSalesMaxAgeH: 12,
    // what to show
    minPriceToShow: 5,
    alertDiscountPct: 28, // hard minimum for alerts AND auto-buy
    minDiscountBSPct: 34, // Battle-Scarred sells slowly: needs a bigger discount
    minDiscountWWPct: 28, // Well-Worn
    alertMinVolume7d: 3,
    fallbackAlertSpDiscountPct: 28,
    blacklist: '',
    // auto-buy ("sure") rules
    autobuyMinMarginPct: 15,
    autobuyMinProfit: 0.5,
    minVolume7d: 7,
    autobuyMinPrice: 5,
    autobuyMaxPrice: 150,
    maxTrendDropPct: 5,
    maxLockDays: 8,
    noAutobuyList: 'Doppler',
    autobuyNeedsLastSales: true,
    lastSalesWaitSec: 20,
    // buyer + limits
    autobuyEnabled: true,
    buyMode: 'dry', // dry | rehearsal | live
    minOrder: 5, // Skinport refuses checkouts under this total
    maxPricePerItem: 150,
    dailyBudget: 100,
    maxBuysPerHour: 3,
    sameItemCooldownMin: 60,
    maxPricingAgeMin: 20,
    killHotkey: 'Ctrl+Shift+K',
    // texts the buyer looks for on Skinport (| separated, case-insensitive)
    txtAddToCart: 'в корзину|добавить в корзину|add to cart',
    txtCheckout: 'оформить заказ|перейти к оформлению|к оформлению|checkout|proceed to checkout',
    txtPay: 'оплатить|купить сейчас|pay now|pay|complete purchase',
    txtBalance: 'баланс|balance',
    txtSuccess: 'спасибо|успешно|заказ оформлен|покупка завершена|thank you|successful|order placed',
    // alerts
    soundVolume: 0.5,
    loopDealAlarm: false,
    openTabOn: 'sure + deals', // off | sure | sure + deals
    maxTabsPer10Min: 5,
    notifyDesktop: true,
    telegramToken: '',
    telegramChatId: '',
    telegramOnAlert: true,
    telegramOnBuy: true,
  };

  // [key, label, type, help, options]
  const SCHEMA = [
    ['Resale math (you resell on Skinport)', [
      ['sellerFeePct', 'Skinport seller fee %', 'num', 'Fee Skinport keeps when your resale sells.'],
      ['undercutPct', 'Undercut %', 'num', 'You list this % under the resale reference so it sells fast.'],
      ['holdBufferPct', 'Safety buffer %', 'num', 'Haircut on what you get back, for price moves before it sells.'],
      ['lockBufferPerDayPct', 'Extra buffer % per trade-lock day', 'num', 'Added per day the item is still trade-locked. 0 if you can relist locked items right away.'],
      ['buyerFeePct', 'Buyer fee %', 'num', 'Extra you pay on top of the listed price. 0 when paying from Skinport balance.'],
      ['payoutFeePct', 'Payout fee %', 'num', 'Cost to cash out balance, if you want it counted.'],
      ['useMedian7d', 'Reference: 7-day median sale', 'bool', 'Median Skinport sale price, last 7 days.'],
      ['useMedian24h', 'Reference: 24h median sale', 'bool', 'Median Skinport sale price, last 24 hours.'],
      ['min24hVolumeForMedian', 'Min 24h sales to use 24h median', 'num', 'Ignore the 24h median below this many sales.'],
      ['useLowestListing', 'Reference: lowest other listing', 'bool', 'Cheapest other listing of the same item (refreshed every 5 min).'],
      ['useLastSales', 'Reference: median of the latest sales', 'bool', 'Read from the item page ("Latest sales") in the tab the scanner opens. The most direct check of what this item really sells for.'],
      ['lastSalesCount', 'Latest sales to use', 'num', 'How many of the newest sales go into the median (Skinport shows 10).'],
      ['lastSalesMaxAgeH', 'Reuse latest sales for (hours)', 'num', 'After this, the item page is read again.'],
      ['useSuggested', 'Reference: Skinport suggested price', 'bool', 'Skinport\'s own "reference price". Off by default.'],
    ]],
    ['What to show', [
      ['minPriceToShow', 'Min price to consider (€)', 'num', 'Anything cheaper is hidden. 5 = Skinport\'s minimum order, so one item can be bought alone.'],
      ['alertDiscountPct', 'Min discount % vs resale reference (alerts and auto-buy)', 'num', '28 = nothing alerts or gets bought unless it is 28% or more under the reference.'],
      ['minDiscountBSPct', 'Min discount % for Battle-Scarred', 'num', 'Very worn skins are hard to resell, so they need a bigger discount. Used for alerts and auto-buy.'],
      ['minDiscountWWPct', 'Min discount % for Well-Worn', 'num', 'Same for Well-Worn. The higher of this and the general minimum is used.'],
      ['alertMinVolume7d', 'Min Skinport sales in 7 days for an alert', 'num', 'Items that rarely sell have unreliable medians and cause junk alerts.'],
      ['fallbackAlertSpDiscountPct', 'Page-only alert at Skinport discount %', 'num', 'Used only when listing data could not be read and the card shows just Skinport\'s own discount.'],
      ['blacklist', 'Blacklist (hide completely)', 'text', 'Parts of item names, separated by |. Example: Sticker |Graffiti'],
    ]],
    ['Auto-buy rules ("sure" deal)', [
      ['autobuyMinMarginPct', 'Min net margin %', 'num', 'After seller fee, undercut and buffers.'],
      ['autobuyMinProfit', 'Min net profit (€)', 'num', 'Skips tiny wins on cheap items.'],
      ['minVolume7d', 'Min Skinport sales in 7 days', 'num', 'Liquidity check.'],
      ['autobuyMinPrice', 'Min price (€)', 'num', ''],
      ['autobuyMaxPrice', 'Max price (€)', 'num', ''],
      ['maxTrendDropPct', 'Max drop of 7d median vs 30d %', 'num', '"Not falling" rule. 5 = 7d median may be at most 5% under the 30d median.'],
      ['maxLockDays', 'Max trade-lock days', 'num', '0 = only instant items.'],
      ['autobuyNeedsLastSales', 'Check latest sales before buying', 'bool', 'Opens the item page in a background tab, reads its latest sales, and only buys if the deal still passes with them.'],
      ['lastSalesWaitSec', 'Wait for latest sales (s)', 'num', 'If the item page could not be read in this time, the deal is skipped.'],
      ['noAutobuyList', 'Never auto-buy (still alerts)', 'text', 'Name parts separated by |. Doppler is here because all phases share one market name.'],
    ]],
    ['Buyer and limits', [
      ['autobuyEnabled', 'Auto-buy enabled', 'bool', 'Off = no buying and no dry-run log. The kill switch turns this off.'],
      ['buyMode', 'Mode', 'select', 'dry: only logs. rehearsal: adds to cart, opens cart, stops before paying. live: buys.', ['dry', 'rehearsal', 'live']],
      ['minOrder', 'Skinport minimum order (€)', 'num', 'Skinport refuses a checkout under this total. Items cheaper than this are never bought.'],
      ['maxPricePerItem', 'Hard max price per item (€)', 'num', 'Never buys above this, whatever the rules say.'],
      ['dailyBudget', 'Daily budget (€)', 'num', 'Total per calendar day.'],
      ['maxBuysPerHour', 'Max buys per hour', 'num', ''],
      ['sameItemCooldownMin', 'Same item cooldown (min)', 'num', 'Never buys the same item name twice within this time.'],
      ['maxPricingAgeMin', 'Max age of price data (min)', 'num', 'No buying when Skinport sales data is older than this.'],
      ['killHotkey', 'Kill switch hotkey', 'text', 'Example: Ctrl+Shift+K'],
    ]],
    ['Buyer: button texts on Skinport', [
      ['txtAddToCart', 'Add to cart', 'text', 'Separated by |, case-insensitive.'],
      ['txtCheckout', 'Checkout', 'text', ''],
      ['txtPay', 'Pay', 'text', ''],
      ['txtBalance', 'Balance payment', 'text', 'Live mode only pays if this text is on the checkout page.'],
      ['txtSuccess', 'Success message', 'text', ''],
    ]],
    ['Alerts', [
      ['soundVolume', 'Sound volume (0-1)', 'num', ''],
      ['loopDealAlarm', 'Repeat the alarm for DEAL alerts', 'bool', 'Off = 3 short beeps per DEAL. SURE deals and buy stops always repeat until you acknowledge.'],
      ['openTabOn', 'Open the item in a new tab for', 'select', 'Opens the listing in a background tab so you can look at it.', ['off', 'sure', 'sure + deals']],
      ['maxTabsPer10Min', 'Max new tabs per 10 min', 'num', 'Stops a flood of tabs.'],
      ['notifyDesktop', 'Desktop notifications', 'bool', ''],
      ['telegramToken', 'Telegram bot token', 'secret', 'From @BotFather. Stored only in Tampermonkey storage.'],
      ['telegramChatId', 'Telegram chat id', 'text', ''],
      ['telegramOnAlert', 'Telegram on deals', 'bool', ''],
      ['telegramOnBuy', 'Telegram on buys and stops', 'bool', ''],
    ]],
  ];

  /* =====================================================================
   * 2. CORE: pure functions (money, fees, tiers, guards, decoding)
   *    Exported for tests/ via module.exports or window.SPDSCore.
   * ===================================================================== */

  const toCents = (x) => Math.round(Number(x) * 100);
  const eur = (c) => (c == null || !isFinite(c) ? '–' : (c < 0 ? '-€' : '€') + (Math.abs(c) / 100).toFixed(2));
  const pct = (x) => (x == null || !isFinite(x) ? '–' : x.toFixed(1) + '%');

  // Saved settings from older versions: raise the minimums that changed in cfgVersion 2.
  function migrateCfg(raw) {
    if (!raw || typeof raw !== 'object' || Number(raw.cfgVersion) >= 2) return raw;
    const o = Object.assign({}, raw, { cfgVersion: 2 });
    const atLeast = (k, v) => { if (o[k] != null && Number(o[k]) < v) o[k] = v; };
    atLeast('alertDiscountPct', 28);
    atLeast('fallbackAlertSpDiscountPct', 28);
    if (Number(o.fallbackAlertSpDiscountPct) === 30) o.fallbackAlertSpDiscountPct = 28;
    atLeast('autobuyMinPrice', 5);
    atLeast('minPriceToShow', 5);
    return o;
  }

  function sanitizeCfg(raw) {
    const out = {};
    for (const k of Object.keys(DEFAULTS)) {
      const d = DEFAULTS[k];
      let v = raw && Object.prototype.hasOwnProperty.call(raw, k) ? raw[k] : d;
      if (typeof d === 'number') { v = Number(v); if (!isFinite(v) || v < 0) v = d; }
      else if (typeof d === 'boolean') v = !!v;
      else v = v == null ? d : String(v);
      out[k] = v;
    }
    if (!['dry', 'rehearsal', 'live'].includes(out.buyMode)) out.buyMode = 'dry';
    if (!['off', 'sure', 'sure + deals'].includes(out.openTabOn)) out.openTabOn = DEFAULTS.openTabOn;
    return out;
  }

  // "2,14 €", "€1,234.56", "1 234,56 €" -> number
  function parseMoney(s) {
    if (s == null) return null;
    const m = /\d[\d.,]*/.exec(String(s).replace(/[\s\u00a0\u202f]/g, ''));
    if (!m) return null;
    const t = m[0];
    const c = t.lastIndexOf(','), d = t.lastIndexOf('.');
    let dec = -1;
    if (c >= 0 && d >= 0) dec = Math.max(c, d);
    else if (c >= 0) dec = t.length - c - 1 <= 2 ? c : -1;
    else if (d >= 0) dec = t.length - d - 1 <= 2 ? d : -1;
    const ip = (dec >= 0 ? t.slice(0, dec) : t).replace(/[.,]/g, '');
    const fp = dec >= 0 ? t.slice(dec + 1) : '';
    const v = parseFloat(ip + (fp ? '.' + fp : ''));
    return isFinite(v) ? v : null;
  }

  function splitList(s) { return String(s || '').split('|').map((x) => x.trim().toLowerCase()).filter(Boolean); }
  function listHit(name, list) {
    const n = String(name || '').toLowerCase();
    return splitList(list).find((w) => n.includes(w)) || null;
  }

  // Whole-label match: "Оплатить 23,64 €" matches "оплатить"; "PayPal" does not match "pay".
  function textMatches(text, phrases) {
    const t = String(text || '').replace(/\s+/g, ' ').trim().toLowerCase();
    if (!t) return false;
    for (const p of splitList(phrases)) {
      if (t === p) return true;
      if (t.startsWith(p) && !/[\p{L}\p{N}]/u.test(t.charAt(p.length))) return true;
    }
    return false;
  }
  function containsAny(text, phrases) {
    const t = String(text || '').toLowerCase();
    return splitList(phrases).some((p) => t.includes(p));
  }

  function lockDaysFrom(v, now) {
    if (v == null || v === false || v === 0 || v === '') return 0;
    let t = null;
    if (typeof v === 'number') t = v > 1e12 ? v : v > 1e9 ? v * 1000 : null;
    else if (typeof v === 'string') { const p = Date.parse(v); t = isNaN(p) ? null : p; }
    if (t == null) return NaN;
    return Math.max(0, (t - now) / 864e5);
  }

  // Exterior from a market name or card text (English and Russian Skinport).
  function wearOf(text) {
    const t = String(text || '');
    if (/battle-scarred|закал[её]нн\S* в боях/i.test(t)) return 'bs';
    if (/well-worn|поношенн/i.test(t)) return 'ww';
    return null;
  }
  // Discount the listing needs, in % (positive number): the general minimum, raised for worn exteriors.
  function minDiscountFor(L, cfg, base) {
    const w = L.name ? wearOf(L.name) : L.exterior;
    let d = base;
    if (w === 'bs') d = Math.max(d, cfg.minDiscountBSPct);
    if (w === 'ww') d = Math.max(d, cfg.minDiscountWWPct);
    return d;
  }

  // All money amounts in a text, in currency units. "#14951" pattern numbers are ignored.
  function moniesIn(text) {
    const t = String(text || '').replace(/[#№]\s?\d+/g, ' ');
    const re = /€[ \u00a0]?\d[\d \u00a0.,]*\d|€[ \u00a0]?\d|\d[\d \u00a0.,]*[ \u00a0]?€/g;
    const out = [];
    let m;
    while ((m = re.exec(t))) { const v = parseMoney(m[0]); if (v != null) out.push(v); }
    return out;
  }

  // Card text -> price, Skinport discount, reference, float, lock. Text is the card's text nodes joined by spaces.
  function parseCardText(text) {
    const out = { priceCents: null, refCents: null, spDiscount: null, wear: null, lockDays: null, exterior: wearOf(text) };
    // Charms and some items show a pattern number like "#14951" right before the price.
    // Without this, "#14951 €0.09" reads as €14951.
    const t = String(text || '').replace(/[#№]\s?\d+/g, ' ');
    const monies = moniesIn(t);
    if (monies.length) out.priceCents = toCents(monies[0]);
    if (monies.length > 1) out.refCents = toCents(monies[1]);
    const d = /[-−–]\s?(\d{1,2})\s?%/.exec(t);
    if (d) out.spDiscount = Number(d[1]);
    const w = /(?:^|\s)(0[.,]\d{3,})(?=\s|$)/.exec(t);
    if (w) out.wear = parseFloat(w[1].replace(',', '.'));
    if (/мгновенно|instant/i.test(t)) out.lockDays = 0;
    else {
      const dd = /(\d+)\s*(?:дн|день|дня|day)/i.exec(t);
      const hh = /(\d+)\s*(?:час|hour|ч\b)/i.exec(t);
      if (dd) out.lockDays = Number(dd[1]);
      else if (hh) out.lockDays = Number(hh[1]) / 24;
    }
    return out;
  }

  // Fees and profit, all in integer cents.
  function metrics(priceC, refC, lockDays, cfg) {
    const listC = Math.round(refC * (1 - cfg.undercutPct / 100));
    const feeC = Math.max(1, Math.round(listC * cfg.sellerFeePct / 100));
    const proceedsC = Math.round((listC - feeC) * (1 - cfg.payoutFeePct / 100));
    const bufferPct = cfg.holdBufferPct + cfg.lockBufferPerDayPct * Math.ceil(lockDays || 0);
    const safeC = Math.round(proceedsC * (1 - bufferPct / 100));
    const costC = Math.round(priceC * (1 + cfg.buyerFeePct / 100));
    const profitC = safeC - costC;
    return {
      listC, feeC, proceedsC, bufferPct, safeC, costC, profitC,
      marginPct: costC > 0 ? (profitC / costC) * 100 : 0,
      discountPct: refC > 0 ? (priceC / refC - 1) * 100 : 0,
    };
  }

  // Rows of the item page "Latest sales" list -> [{ t, p (cents), f (float) }], newest first.
  function parseSalesRows(rows) {
    const out = [];
    for (const r of rows || []) {
      const ms = moniesIn(r.price);
      if (!ms.length) continue;
      const t = Date.parse(String(r.date || '').trim());
      const fm = /(?:^|\s)(0[.,]\d{2,})(?=\s|$)/.exec(String(r.info || ''));
      out.push({ t: isNaN(t) ? null : t, p: toCents(ms[ms.length - 1]), f: fm ? parseFloat(fm[1].replace(',', '.')) : null });
    }
    return out;
  }
  // Stored latest sales -> summary, or null when missing, too few or too old.
  function salesSummary(entry, cfg, now) {
    if (!entry || !Array.isArray(entry.sales) || now - (entry.at || 0) > cfg.lastSalesMaxAgeH * 3600e3) return null;
    const ps = entry.sales.slice(0, Math.max(1, cfg.lastSalesCount)).map((x) => x.p).filter((p) => p > 0);
    if (ps.length < 3) return null;
    const sorted = ps.slice().sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    const med = sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
    const ts = entry.sales.slice(0, ps.length).map((x) => x.t).filter((t) => t != null);
    const spanDays = ts.length >= 2 ? (Math.max(...ts) - Math.min(...ts)) / 864e5 : null;
    return { n: ps.length, med, low: sorted[0], high: sorted[sorted.length - 1], spanDays, at: entry.at };
  }

  // Resale reference = lowest of the enabled sources.
  function resaleRef(priceC, h, it, cfg, ls) {
    const c = [];
    if (ls && cfg.useLastSales) c.push(['median of last ' + ls.n + ' sales', ls.med]);
    if (h) {
      if (cfg.useMedian7d && h.m7 > 0 && h.v7 > 0) c.push(['7d median', h.m7]);
      if (cfg.useMedian24h && h.m1 > 0 && h.v1 >= cfg.min24hVolumeForMedian) c.push(['24h median', h.m1]);
    }
    if (it) {
      if (cfg.useLowestListing && it.min > 0 && Math.abs(it.min - priceC) > 1) c.push(['lowest listing', it.min]);
      if (cfg.useSuggested && it.sug > 0) c.push(['suggested', it.sug]);
    }
    if (!c.length) return null;
    c.sort((a, b) => a[1] - b[1]);
    return { refCents: c[0][1], basis: c[0][0], all: c };
  }

  // Tier: sure | alert | hide | unknown | sold
  function evaluate(L, data, cfg) {
    const r = { tier: 'hide', reasons: [], m: null };
    if (!L) { r.tier = 'unknown'; r.reasons.push('no data'); return r; }
    if (L.sold) { r.tier = 'sold'; r.reasons.push('sold'); return r; }
    if (L.priceCents == null) { r.tier = 'unknown'; r.reasons.push('price not readable'); return r; }
    const bl = L.name && listHit(L.name, cfg.blacklist);
    if (bl) { r.reasons.push('blacklisted: ' + bl); return r; }
    if (L.priceCents < toCents(cfg.minPriceToShow)) { r.reasons.push('under min price'); return r; }
    if (!L.name) {
      if (L.spDiscount != null && L.spDiscount >= minDiscountFor(L, cfg, cfg.fallbackAlertSpDiscountPct)) {
        r.tier = 'alert';
        r.reasons.push('page-only: Skinport shows -' + L.spDiscount + '%');
      } else r.reasons.push('page-only data (no market name)');
      return r;
    }
    const h = data && data.hist ? data.hist[L.name] : null;
    const it = data && data.items ? data.items[L.name] : null;
    const ls = data && data.ls && cfg.useLastSales ? salesSummary(data.ls[L.name], cfg, Date.now()) : null;
    const ref = resaleRef(L.priceCents, h, it, cfg, ls);
    if (!ref) { r.reasons.push('no Skinport sales data for this item'); return r; }
    const m = metrics(L.priceCents, ref.refCents, L.lockDays, cfg);
    Object.assign(m, {
      refC: ref.refCents, basis: ref.basis,
      vol7: h ? h.v7 || 0 : 0, vol1: h ? h.v1 || 0 : 0,
      m7: h ? h.m7 : null, m30: h ? h.m30 : null, ls,
    });
    r.m = m;
    const fails = [];
    if (m.marginPct < cfg.autobuyMinMarginPct) fails.push('margin ' + pct(m.marginPct) + ' < ' + cfg.autobuyMinMarginPct + '%');
    if (m.profitC < toCents(cfg.autobuyMinProfit)) fails.push('profit ' + eur(m.profitC) + ' < ' + eur(toCents(cfg.autobuyMinProfit)));
    if (!(m.vol7 >= cfg.minVolume7d)) fails.push('7d sales ' + m.vol7 + ' < ' + cfg.minVolume7d);
    const minDisc = minDiscountFor(L, cfg, cfg.alertDiscountPct);
    if (m.discountPct > -minDisc) fails.push('discount ' + pct(m.discountPct) + ' not at least -' + minDisc + '%');
    if (L.priceCents < toCents(cfg.minOrder)) fails.push('under Skinport minimum order ' + eur(toCents(cfg.minOrder)));
    if (L.priceCents < toCents(cfg.autobuyMinPrice) || L.priceCents > toCents(cfg.autobuyMaxPrice)) fails.push('price outside auto-buy range');
    if (m.m7 > 0 && m.m30 > 0) {
      const drop = ((m.m30 - m.m7) / m.m30) * 100;
      if (drop > cfg.maxTrendDropPct) fails.push('falling: 7d median ' + drop.toFixed(1) + '% under 30d');
    } else fails.push('no 7d/30d trend data');
    if (L.lockDays == null || isNaN(L.lockDays)) fails.push('trade lock unknown');
    else if (L.lockDays > cfg.maxLockDays) fails.push('trade lock ' + Math.ceil(L.lockDays) + 'd > ' + cfg.maxLockDays + 'd');
    const na = listHit(L.name, cfg.noAutobuyList);
    if (na) fails.push('on never-auto-buy list: ' + na);
    if (L.priceMismatch) fails.push('page price differs from data');
    if (L.currency && L.currency !== cfg.currency) fails.push('currency ' + L.currency + ' is not ' + cfg.currency);
    if (!fails.length) { r.tier = 'sure'; r.reasons.push('passes every auto-buy rule'); return r; }
    r.reasons = fails;
    const dealLike = m.discountPct <= -minDisc;
    if (dealLike && m.vol7 >= cfg.alertMinVolume7d) r.tier = 'alert';
    else if (dealLike) r.reasons.unshift('too few sales for an alert (' + m.vol7 + ' in 7d)');
    return r;
  }

  function dayKey(t) { const d = new Date(t); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); }

  // Returns a reason string when the buy must not happen, null when it may.
  function checkGuards(L, ev, cfg, attempts, now, ctx) {
    ctx = ctx || {};
    if (!cfg.autobuyEnabled || ctx.killed) return 'auto-buy is off';
    if (!ev || ev.tier !== 'sure') return 'not a sure deal';
    if (L.sold) return 'already sold';
    if (ctx.busy) return 'another buy is in progress';
    if (ctx.pricingAgeMin == null || ctx.pricingAgeMin > cfg.maxPricingAgeMin) return 'price data missing or older than ' + cfg.maxPricingAgeMin + ' min';
    if (L.priceCents < toCents(cfg.minOrder)) return 'under Skinport minimum order ' + eur(toCents(cfg.minOrder));
    if (L.priceCents > toCents(cfg.maxPricePerItem)) return 'price above hard max per item';
    const day = dayKey(now);
    const spent = attempts.filter((a) => dayKey(a.t) === day).reduce((s, a) => s + (a.priceC || 0), 0);
    if (spent + L.priceCents > toCents(cfg.dailyBudget)) return 'daily budget would be exceeded (' + eur(spent) + ' used)';
    if (attempts.filter((a) => now - a.t < 3600e3).length >= cfg.maxBuysPerHour) return 'max buys per hour reached';
    if (attempts.some((a) => a.name === L.name && now - a.t < cfg.sameItemCooldownMin * 60e3)) return 'same item bought in the last ' + cfg.sameItemCooldownMin + ' min';
    return null;
  }

  // ---- decoding of site data ----

  function toU8(d) {
    if (!d) return null;
    const tag = Object.prototype.toString.call(d);
    if (tag === '[object Uint8Array]') return d;
    if (tag === '[object ArrayBuffer]') return new Uint8Array(d);
    if (ArrayBuffer.isView(d)) return new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
    return null;
  }

  // Minimal MessagePack decoder (socket.io-msgpack-parser / notepack.io frames).
  function msgpackDecode(input) {
    const u8 = toU8(input);
    if (!u8) throw new Error('msgpack: not binary');
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const td = new TextDecoder();
    let p = 0;
    const need = (n) => { if (p + n > u8.length) throw new Error('msgpack: truncated'); };
    const str = (n) => { need(n); const s = td.decode(u8.subarray(p, p + n)); p += n; return s; };
    const bin = (n) => { need(n); const b = u8.slice(p, p + n); p += n; return b; };
    const arr = (n) => { const a = new Array(n); for (let i = 0; i < n; i++) a[i] = read(); return a; };
    const map = (n) => { const o = {}; for (let i = 0; i < n; i++) { const k = read(); o[String(k)] = read(); } return o; };
    const ext = (type, b) => {
      const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
      if (type === 0) { if (b.length === 1) return undefined; if (b.length === 8) return v.getFloat64(0); return b; }
      if (type === -1) {
        if (b.length === 4) return v.getUint32(0) * 1000;
        if (b.length === 8) { const ns = v.getUint32(0) >>> 2; const sec = (v.getUint32(0) & 3) * 4294967296 + v.getUint32(4); return sec * 1000 + ns / 1e6; }
        if (b.length === 12) return Number(v.getBigInt64(4)) * 1000 + v.getUint32(0) / 1e6;
      }
      return { ext: type, bytes: b };
    };
    function read() {
      need(1);
      const b = u8[p++];
      if (b <= 0x7f) return b;
      if (b <= 0x8f) return map(b & 0x0f);
      if (b <= 0x9f) return arr(b & 0x0f);
      if (b <= 0xbf) return str(b & 0x1f);
      if (b >= 0xe0) return b - 0x100;
      let n;
      switch (b) {
        case 0xc0: return null;
        case 0xc2: return false;
        case 0xc3: return true;
        case 0xc4: need(1); n = u8[p]; p += 1; return bin(n);
        case 0xc5: need(2); n = dv.getUint16(p); p += 2; return bin(n);
        case 0xc6: need(4); n = dv.getUint32(p); p += 4; return bin(n);
        case 0xc7: need(2); n = u8[p]; { const t = dv.getInt8(p + 1); p += 2; return ext(t, bin(n)); }
        case 0xc8: need(3); n = dv.getUint16(p); { const t = dv.getInt8(p + 2); p += 3; return ext(t, bin(n)); }
        case 0xc9: need(5); n = dv.getUint32(p); { const t = dv.getInt8(p + 4); p += 5; return ext(t, bin(n)); }
        case 0xca: need(4); p += 4; return dv.getFloat32(p - 4);
        case 0xcb: need(8); p += 8; return dv.getFloat64(p - 8);
        case 0xcc: need(1); return u8[p++];
        case 0xcd: need(2); p += 2; return dv.getUint16(p - 2);
        case 0xce: need(4); p += 4; return dv.getUint32(p - 4);
        case 0xcf: need(8); p += 8; return Number(dv.getBigUint64(p - 8));
        case 0xd0: need(1); p += 1; return dv.getInt8(p - 1);
        case 0xd1: need(2); p += 2; return dv.getInt16(p - 2);
        case 0xd2: need(4); p += 4; return dv.getInt32(p - 4);
        case 0xd3: need(8); p += 8; return Number(dv.getBigInt64(p - 8));
        case 0xd4: case 0xd5: case 0xd6: case 0xd7: case 0xd8: {
          const size = { 0xd4: 1, 0xd5: 2, 0xd6: 4, 0xd7: 8, 0xd8: 16 }[b];
          need(1); const t = dv.getInt8(p); p += 1; return ext(t, bin(size));
        }
        case 0xd9: need(1); n = u8[p]; p += 1; return str(n);
        case 0xda: need(2); n = dv.getUint16(p); p += 2; return str(n);
        case 0xdb: need(4); n = dv.getUint32(p); p += 4; return str(n);
        case 0xdc: need(2); n = dv.getUint16(p); p += 2; return arr(n);
        case 0xdd: need(4); n = dv.getUint32(p); p += 4; return arr(n);
        case 0xde: need(2); n = dv.getUint16(p); p += 2; return map(n);
        case 0xdf: need(4); n = dv.getUint32(p); p += 4; return map(n);
        default: throw new Error('msgpack: bad byte 0x' + b.toString(16));
      }
    }
    return read();
  }

  // Websocket frame -> list of [eventName|null, payload], or null when it can't be decoded.
  function decodeFrame(data) {
    if (typeof data === 'string') {
      const i = data.search(/[[{]/);
      if (i < 0) return []; // engine.io ping/pong/noop
      let v;
      try { v = JSON.parse(data.slice(i)); } catch (_) { return null; }
      return Array.isArray(v) && typeof v[0] === 'string' ? [[v[0], v.slice(1)]] : [[null, v]];
    }
    let v;
    try { v = msgpackDecode(data); } catch (_) { return null; }
    if (v && typeof v === 'object' && Array.isArray(v.data)) {
      const d = v.data;
      return typeof d[0] === 'string' ? [[d[0], d.slice(1)]] : [[null, d]];
    }
    return [[null, v]];
  }

  const FIELDS = {
    id: ['saleId', 'sale_id', 'id'],
    name: ['marketHashName', 'market_hash_name'],
    price: ['salePrice', 'sale_price', 'price'],
    sug: ['suggestedPrice', 'suggested_price'],
    wear: ['wear', 'float', 'floatValue'],
    lock: ['lock', 'tradeLock', 'tradableAt', 'tradable_at'],
    url: ['url', 'itemUrl', 'link'],
    title: ['marketName', 'title'],
  };
  function pick(o, keys) { for (const k of keys) if (o[k] != null) return [k, o[k]]; return [null, null]; }
  // integer number -> cents (Skinport sends salePrice in cents); decimal number or string -> currency units
  function priceToCents(v) {
    if (typeof v === 'string') { const x = parseMoney(v); return x == null ? null : toCents(x); }
    const n = Number(v);
    if (!isFinite(n)) return null;
    return Number.isInteger(n) ? n : toCents(n);
  }

  function normalizeListing(o, source, eventType, now) {
    const [, name] = pick(o, FIELDS.name);
    const [, pv] = pick(o, FIELDS.price);
    const [, id] = pick(o, FIELDS.id);
    if (typeof name !== 'string' || !name || id == null) return null;
    const appid = o.appid != null ? o.appid : o.appId != null ? o.appId : o.app_id;
    if (appid != null && Number(appid) !== 730) return null;
    const priceCents = priceToCents(pv);
    if (priceCents == null || priceCents <= 0) return null;
    const [, sv] = pick(o, FIELDS.sug);
    const [, wear] = pick(o, FIELDS.wear);
    const [, lv] = pick(o, FIELDS.lock);
    const [, url] = pick(o, FIELDS.url);
    const [, title] = pick(o, FIELDS.title);
    // Other ids the card link might use instead of saleId.
    const altIds = [];
    for (const k of ['saleId', 'sale_id', 'id', 'itemId', 'item_id', 'assetId', 'assetid', 'productId']) {
      if (o[k] != null && /^[1-9]\d*$/.test(String(o[k])) && String(o[k]) !== String(id) && !altIds.includes(String(o[k]))) altIds.push(String(o[k]));
    }
    // Any field holding a link to this exact offer ("/item/<slug>/<id>").
    let exactUrl = null;
    for (const k of Object.keys(o)) {
      const v = o[k];
      if (typeof v === 'string' && v.length < 400 && /\/item\/[^\s"?#/]+\/\d+/.test(v)) { exactUrl = v; break; }
    }
    const um = typeof url === 'string' ? /\/(\d+)\/?$/.exec(url) : null;
    if (um && um[1] !== String(id) && !altIds.includes(um[1])) altIds.push(um[1]);
    return {
      saleId: String(id),
      altIds,
      name,
      title: typeof title === 'string' ? title : name,
      priceCents,
      suggestedCents: sv != null ? priceToCents(sv) : null,
      wear: wear != null && isFinite(Number(wear)) ? Number(wear) : null,
      lockDays: lockDaysFrom(lv, now),
      url: typeof url === 'string' ? url : null,
      exactUrl,
      currency: typeof o.currency === 'string' ? o.currency : null,
      sold: /sold|remov|delist|cancel/i.test(eventType || '') || /sold/i.test(String(o.saleStatus || '')),
      source,
    };
  }

  // Walk any decoded payload and pull out objects that look like listings.
  function extractListings(root, source, now) {
    const out = [];
    let nodes = 0;
    (function walk(v, depth, ev) {
      if (!v || typeof v !== 'object' || depth > 10 || nodes++ > 50000) return;
      if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1, ev); return; }
      if (toU8(v)) return;
      const e = typeof v.eventType === 'string' ? v.eventType : ev;
      const n = pick(v, FIELDS.name)[1];
      if (typeof n === 'string' && pick(v, FIELDS.price)[1] != null && pick(v, FIELDS.id)[1] != null) {
        const L = normalizeListing(v, source, e, now);
        if (L) { out.push(L); return; }
      }
      for (const k in v) if (Object.prototype.hasOwnProperty.call(v, k)) walk(v[k], depth + 1, e);
    })(root, 0, null);
    return out;
  }

  // Skinport public API -> compact maps in cents.
  const cents = (v) => (v == null || !isFinite(Number(v)) ? null : toCents(Number(v)));
  function compactItems(arr, currency) {
    if (!Array.isArray(arr)) throw new Error('items: unexpected format');
    const out = {};
    let n = 0;
    for (const it of arr) {
      if (!it || typeof it.market_hash_name !== 'string') continue;
      if (currency && it.currency && it.currency !== currency) throw new Error('items: currency ' + it.currency);
      out[it.market_hash_name] = { min: cents(it.min_price), sug: cents(it.suggested_price), q: Number(it.quantity) || 0 };
      n++;
    }
    if (!n) throw new Error('items: no entries');
    return out;
  }
  function compactHistory(arr, currency) {
    if (!Array.isArray(arr)) throw new Error('sales history: unexpected format');
    const out = {};
    let n = 0;
    const g = (o, k) => (o && o[k] != null ? o[k] : null);
    for (const h of arr) {
      if (!h || typeof h.market_hash_name !== 'string') continue;
      if (currency && h.currency && h.currency !== currency) throw new Error('sales history: currency ' + h.currency);
      out[h.market_hash_name] = {
        m1: cents(g(h.last_24_hours, 'median')), v1: Number(g(h.last_24_hours, 'volume')) || 0,
        m7: cents(g(h.last_7_days, 'median')), v7: Number(g(h.last_7_days, 'volume')) || 0,
        m30: cents(g(h.last_30_days, 'median')), v30: Number(g(h.last_30_days, 'volume')) || 0,
      };
      n++;
    }
    if (!n) throw new Error('sales history: no entries');
    return out;
  }

  function toCSV(rows, cols) {
    const esc = (v) => { const s = v == null ? '' : String(v); return /[",;\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    return [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\r\n');
  }

  function parseHotkey(s) {
    const parts = String(s || '').split('+').map((x) => x.trim().toLowerCase()).filter(Boolean);
    const key = parts.pop() || '';
    return { ctrl: parts.includes('ctrl'), shift: parts.includes('shift'), alt: parts.includes('alt'), meta: parts.includes('meta') || parts.includes('cmd'), key };
  }
  function hotkeyMatches(hk, e) {
    return !!hk.key && e.key && e.key.toLowerCase() === hk.key && !!e.ctrlKey === hk.ctrl && !!e.shiftKey === hk.shift && !!e.altKey === hk.alt && !!e.metaKey === hk.meta;
  }

  const Core = {
    VERSION, DEFAULTS, SCHEMA, sanitizeCfg, migrateCfg, toCents, eur, parseMoney, splitList, listHit, textMatches, containsAny,
    lockDaysFrom, parseCardText, wearOf, moniesIn, parseSalesRows, salesSummary, metrics, resaleRef, evaluate, dayKey, checkGuards, toU8, msgpackDecode,
    decodeFrame, normalizeListing, extractListings, compactItems, compactHistory, toCSV, parseHotkey, hotkeyMatches,
  };
  if (typeof module === 'object' && module && module.exports) { module.exports = Core; return; }
  if (typeof window !== 'undefined' && window.__SPDS_TEST__) { window.SPDSCore = Core; return; }

  /* =====================================================================
   * 3. STORAGE
   * ===================================================================== */

  const store = {
    get(k, d) { try { const v = GM_getValue(k); return v === undefined ? d : v; } catch (_) { return d; } },
    set(k, v) { try { GM_setValue(k, v); } catch (e) { report('storage', e); } },
  };

  /* =====================================================================
   * 4. STATE + HEALTH
   * ===================================================================== */

  const PAGE = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  const bootAt = Date.now();
  const S = {
    cfg: (() => {
      const raw = store.get('cfg', {});
      const cfg = sanitizeCfg(migrateCfg(raw));
      if (raw && Number(raw.cfgVersion) !== cfg.cfgVersion && Object.keys(raw).length) store.set('cfg', cfg);
      return cfg;
    })(),
    listings: new Map(),
    evals: new Map(),
    cardsBySale: new Map(),
    alerted: new Set(store.get('alerted', [])),
    considered: new Set(),
    mismatchIds: new Set(),
    alias: new Map(), // id found in a card link -> saleId of the network listing
    bySlug: new Map(), // item slug (card links have no sale id) -> saleIds, newest last
    sample: { net: null, card: null },
    freezes: [], // { t, ms } long main-thread blocks
    lsRev: null, // revision of the stored latest sales
    lsAsked: new Map(), // market name -> time an item tab was opened to read latest sales
    lsWait: new Map(), // saleId -> time auto-buy stops waiting for latest sales
    blocker: null, // { t, desc } element that swallowed a click and covers most of the screen
    deals: [],
    errors: [],
    showAll: false,
    hooks: { fetch: false, xhr: false, ws: false },
    stats: {
      httpPayloads: 0, wsFrames: 0, wsUndecoded: 0, sockets: 0,
      netListings: 0, lastNetAt: 0, cards: 0, matched: 0, domOnly: 0, unparsed: 0,
      shown: 0, hidden: 0, deals: 0, sure: 0, wouldBuy: 0,
    },
  };

  function report(where, err) {
    const msg = String((err && err.message) || err);
    S.errors.push({ t: Date.now(), where, msg });
    if (S.errors.length > 40) S.errors.shift();
    try { console.warn('[Skinport scanner]', where, err); } catch (_) { /* ignore */ }
  }

  // One Skinport tab does the alerting and buying (the "scanning" tab); others only show badges.
  const INSTANCE = Math.random().toString(36).slice(2, 10);
  const TAB_ID = (() => {
    try {
      let id = sessionStorage.getItem('spds.tab');
      if (!id) { id = INSTANCE; sessionStorage.setItem('spds.tab', id); }
      return id;
    } catch (_) { return INSTANCE; }
  })();
  function leaderRec() { const r = store.get('leader', null); return r && typeof r === 'object' ? r : null; }
  function isLeader() { const r = leaderRec(); return !!r && r.inst === INSTANCE; }
  function claimLeader() {
    store.set('leader', { inst: INSTANCE, tab: TAB_ID, t: Date.now() });
    S.alerted = new Set(store.get('alerted', []));
    reevaluateAll();
  }
  function leaderTick() {
    const r = leaderRec();
    if (r && r.inst === INSTANCE) { store.set('leader', { inst: INSTANCE, tab: TAB_ID, t: Date.now() }); return; }
    if (isMarketPage() && (!r || Date.now() - r.t > 6000)) claimLeader();
  }
  window.addEventListener('pagehide', () => { if (isLeader()) store.set('leader', null); });

  const isMarketPage = () => /\/market/.test(location.pathname);
  const isCartPage = () => /\/(cart|checkout)\b/.test(location.pathname);

  function computeHealth() {
    const w = [];
    const now = Date.now();
    const st = S.stats;
    if (!S.hooks.fetch && !S.hooks.ws) w.push(['err', 'Network hooks could not be installed. Only page text is used.']);
    if (isMarketPage() && now - bootAt > 10000) {
      if (st.cards === 0) w.push(['err', 'No listing cards found on the page. Card detection broke (no links to /item/).']);
      if (st.netListings === 0) w.push(['warn', 'No listing data read from the network. Using page text only: no market names, so no auto-buy and alerts use Skinport\'s own discount.']);
      else if (st.cards > 0 && st.matched === 0) {
        const n = S.sample.net;
        w.push(['err', 'Listing data never matches a card (sale id not in card links). Auto-buy cannot work.' +
          (n ? ' Example card link: ' + S.sample.card + ' | network saleId ' + n.saleId + (n.alt.length ? ', other ids ' + n.alt.join('/') : '') + (n.url ? ', url ' + n.url : '') : '')]);
      }
      if (st.cards > 0 && st.unparsed === st.cards) w.push(['err', 'Prices on cards cannot be read. Hiding is paused.']);
    }
    if (st.wsFrames > 30 && st.wsUndecoded > st.wsFrames / 2) w.push(['warn', 'Most websocket messages could not be decoded (' + st.wsUndecoded + '/' + st.wsFrames + ').']);
    if (!P.hist) w.push(['err', 'No Skinport sales data yet' + (P.err ? ': ' + P.err : ' (loading…)') + '. Hiding is paused.']);
    else if (pricingAgeMin() > S.cfg.maxPricingAgeMin) w.push(['warn', 'Sales data is ' + Math.round(pricingAgeMin()) + ' min old' + (P.err ? ' (' + P.err + ')' : '') + '. Auto-buy blocked.']);
    if (S.mismatchIds.size) w.push(['warn', S.mismatchIds.size + ' listing(s) where card price ≠ data price. Auto-buy blocked for those.']);
    const fz = S.freezes.filter((f) => now - f.t < 10 * 60e3);
    if (fz.length) {
      const worst = fz.reduce((a, b) => (b.ms > a.ms ? b : a));
      w.push(['warn', 'Page froze ' + fz.length + 'x in the last 10 min (worst ' + (worst.ms / 1000).toFixed(1) + ' s at ' + new Date(worst.t).toLocaleTimeString() + ').']);
    }
    if (S.blocker && now - S.blocker.t < 10 * 60e3) w.push(['warn', 'A click hit something covering the page: ' + S.blocker.desc]);
    const recent = S.errors.filter((e) => now - e.t < 60000 && e.where !== 'pricing');
    if (recent.length) w.push(['warn', 'Errors in the last minute: ' + recent.slice(-3).map((e) => e.where + ': ' + e.msg).join(' | ')]);
    return w;
  }

  function canHide() {
    return !!P.hist && S.stats.cards > 0 && S.stats.unparsed < S.stats.cards;
  }

  /* =====================================================================
   * 5. DATA INTERCEPTION (fetch, XHR, WebSocket on the page)
   * ===================================================================== */

  function isSiteUrl(u) {
    try {
      const x = new URL(u, location.href);
      return x.origin === location.origin || x.hostname === 'skinport.com' || x.hostname.endsWith('.skinport.com');
    } catch (_) { return false; }
  }

  function onHttpText(url, text) {
    if (!text || text.length < 20) return;
    let j;
    try { j = JSON.parse(text); } catch (_) { return; }
    onHttpObj(url, j);
  }
  function onHttpObj(url, obj) {
    S.stats.httpPayloads++;
    const ls = extractListings(obj, 'http', Date.now());
    if (ls.length) ingest(ls);
  }

  function onWsData(data) {
    S.stats.wsFrames++;
    if (data && typeof data === 'object' && typeof data.arrayBuffer === 'function' && typeof data.size === 'number') {
      data.arrayBuffer().then((b) => handleFrame(decodeFrame(new Uint8Array(b))), (e) => report('ws blob', e));
      return;
    }
    handleFrame(decodeFrame(typeof data === 'string' ? data : toU8(data)));
  }
  function handleFrame(packets) {
    if (packets === null) { S.stats.wsUndecoded++; return; }
    for (const [ev, payload] of packets) {
      const ls = extractListings(payload, 'ws' + (ev ? ':' + ev : ''), Date.now());
      if (ls.length) ingest(ls);
    }
  }

  function installHooks(win) {
    try {
      const nf = win.fetch;
      if (typeof nf === 'function') {
        win.fetch = function (input, init) {
          const p = nf.apply(this, arguments);
          try {
            const url = typeof input === 'string' ? input : (input && input.url) || String(input);
            if (isSiteUrl(url)) {
              p.then((res) => {
                try {
                  if (/json/i.test(res.headers.get('content-type') || '')) res.clone().text().then((t) => onHttpText(url, t), () => {});
                } catch (e) { report('fetch read', e); }
              }, () => {});
            }
          } catch (e) { report('fetch hook', e); }
          return p;
        };
        S.hooks.fetch = true;
      }
    } catch (e) { report('install fetch', e); }

    try {
      const onXhrLoad = (xhr, url) => {
        try {
          url = url || xhr.responseURL;
          if (!url || !isSiteUrl(url)) return;
          if (!/json/i.test(xhr.getResponseHeader('content-type') || '')) return;
          const rt = xhr.responseType;
          if (rt === '' || rt === 'text') onHttpText(url, xhr.responseText);
          else if (rt === 'json') onHttpObj(url, xhr.response);
        } catch (e) { report('xhr read', e); }
      };
      // Some page or extension code makes XMLHttpRequest.prototype.send read-only, so plain
      // assignment throws. Try assignment, then defineProperty, then wrap the constructor.
      const setProp = (obj, k, v) => {
        try { obj[k] = v; if (obj[k] === v) return true; } catch (_) { /* read-only */ }
        try { Object.defineProperty(obj, k, { value: v, writable: true, configurable: true }); return obj[k] === v; } catch (_) { return false; }
      };
      const NX = win.XMLHttpRequest;
      const XP = NX.prototype;
      const open = XP.open;
      const send = XP.send;
      const okOpen = setProp(XP, 'open', function (method, url) {
        try { this.__spdsUrl = String(url); } catch (_) { /* ignore */ }
        return open.apply(this, arguments);
      });
      const okSend = okOpen && setProp(XP, 'send', function () {
        try { this.addEventListener('load', () => onXhrLoad(this, this.__spdsUrl)); } catch (e) { report('xhr hook', e); }
        return send.apply(this, arguments);
      });
      if (okOpen && okSend) S.hooks.xhr = true;
      else {
        if (okOpen) setProp(XP, 'open', open);
        // Fallback: subclass the constructor and read responseURL on load.
        const W = class XMLHttpRequest extends NX {
          constructor() {
            super();
            try { this.addEventListener('load', () => onXhrLoad(this, null)); } catch (e) { report('xhr hook', e); }
          }
        };
        if (setProp(win, 'XMLHttpRequest', W)) S.hooks.xhr = 'wrapped';
        else report('install xhr', new Error('XMLHttpRequest is locked; only fetch and websocket are read'));
      }
    } catch (e) { report('install xhr', e); }

    try {
      const NWS = win.WebSocket;
      if (typeof NWS === 'function') {
        const Wrapped = function WebSocket(url, protocols) {
          const ws = arguments.length > 1 ? new NWS(url, protocols) : new NWS(url);
          try {
            S.stats.sockets++;
            ws.addEventListener('message', (ev) => { try { onWsData(ev.data); } catch (e) { report('ws message', e); } });
          } catch (e) { report('ws hook', e); }
          return ws;
        };
        Wrapped.prototype = NWS.prototype;
        for (const k of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']) Wrapped[k] = NWS[k];
        win.WebSocket = Wrapped;
        S.hooks.ws = true;
      }
    } catch (e) { report('install ws', e); }
  }

  function ingest(ls) {
    const now = Date.now();
    for (const L of ls) {
      S.stats.netListings++;
      S.stats.lastNetAt = now;
      S.sample.net = { saleId: L.saleId, alt: (L.altIds || []).slice(0, 3), url: L.url };
      const slug = slugOf(L.url);
      if (slug && !L.sold) {
        const ids = S.bySlug.get(slug) || [];
        if (!ids.includes(L.saleId)) { ids.push(L.saleId); if (ids.length > 60) ids.shift(); }
        S.bySlug.set(slug, ids);
      }
      for (const a of L.altIds || []) {
        S.alias.set(a, L.saleId);
        const old = S.listings.get(a);
        const card = S.cardsBySale.get(a);
        if (old && old.source === 'dom' && card) {
          S.listings.delete(a); S.evals.delete(a); S.cardsBySale.delete(a);
          S.cardsBySale.set(L.saleId, card);
          const c = CARDS.get(card);
          if (c) c.key = L.saleId;
          L.href = old.href;
          L.firstSeen = old.firstSeen;
        }
      }
      const prev = S.listings.get(L.saleId);
      if (L.sold) {
        if (prev) prev.sold = true; else S.listings.set(L.saleId, Object.assign(L, { firstSeen: now }));
      } else if (prev) {
        const keep = { firstSeen: prev.firstSeen, href: prev.href, domPriceCents: prev.domPriceCents, spDiscount: prev.spDiscount, sold: prev.sold };
        for (const k of Object.keys(prev)) delete prev[k];
        Object.assign(prev, L, keep);
      } else {
        S.listings.set(L.saleId, Object.assign(L, { firstSeen: now }));
      }
      onListingChanged(L.saleId);
    }
    scheduleScan();
    trimListings();
  }

  function trimListings() {
    if (S.listings.size <= 6000) return;
    for (const [id] of S.listings) {
      if (S.listings.size <= 5000) break;
      const c = S.cardsBySale.get(id);
      if (c && c.isConnected) continue;
      S.listings.delete(id);
      S.evals.delete(id);
      S.cardsBySale.delete(id);
    }
  }

  /* =====================================================================
   * 6. PRICING DATA (Skinport public API, bulk, cached in GM storage)
   * ===================================================================== */

  const P = { ls: {}, items: null, hist: null, itemsAt: 0, histAt: 0, err: null, backoff: 0, nextTry: 0, loading: false };
  const ITEMS_TTL = 5 * 60e3;
  const HIST_TTL = 15 * 60e3;

  function pricingAgeMin() {
    if (!P.hist || !P.histAt) return null;
    const oldest = P.items ? Math.min(P.itemsAt, P.histAt) : P.histAt;
    return (Date.now() - oldest) / 60e3;
  }

  function loadPricingCache() {
    const c = store.get('pricing.v1', null);
    if (c && c.currency === S.cfg.currency && c.hist) {
      if (!P.histAt || c.histAt > P.histAt) { P.hist = c.hist; P.histAt = c.histAt; }
      if (c.items && (!P.itemsAt || c.itemsAt > P.itemsAt)) { P.items = c.items; P.itemsAt = c.itemsAt; }
    }
  }

  function gmJson(url) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'GET', url, headers: { Accept: 'application/json' }, timeout: 90000,
        onload: (r) => {
          if (r.status !== 200) { const e = new Error('HTTP ' + r.status + ' from ' + new URL(url).pathname); e.status = r.status; reject(e); return; }
          try { resolve(JSON.parse(r.responseText)); } catch (_) { reject(new Error('bad JSON from ' + new URL(url).pathname)); }
        },
        onerror: () => reject(new Error('network error')),
        ontimeout: () => reject(new Error('timeout')),
      });
    });
  }

  async function refreshPricing() {
    if (P.loading || Date.now() < P.nextTry) return;
    if (Date.now() - P.itemsAt <= ITEMS_TTL && Date.now() - P.histAt <= HIST_TTL) return;
    loadPricingCache(); // another tab may have refreshed already
    if (Date.now() - P.itemsAt <= ITEMS_TTL && Date.now() - P.histAt <= HIST_TTL) { reevaluateAll(); return; }
    P.loading = true;
    try {
      const cur = encodeURIComponent(S.cfg.currency);
      if (Date.now() - P.histAt > HIST_TTL) {
        P.hist = compactHistory(await gmJson('https://api.skinport.com/v1/sales/history?app_id=730&currency=' + cur), S.cfg.currency);
        P.histAt = Date.now();
      }
      if (Date.now() - P.itemsAt > ITEMS_TTL) {
        P.items = compactItems(await gmJson('https://api.skinport.com/v1/items?app_id=730&currency=' + cur + '&tradable=0'), S.cfg.currency);
        P.itemsAt = Date.now();
      }
      store.set('pricing.v1', { currency: S.cfg.currency, items: P.items, hist: P.hist, itemsAt: P.itemsAt, histAt: P.histAt });
      P.err = null;
      P.backoff = 0;
      reevaluateAll();
    } catch (e) {
      P.err = String(e.message || e);
      report('pricing', e);
      P.backoff = Math.min(P.backoff ? P.backoff * 2 : 60e3, 30 * 60e3);
      if (e.status === 429) P.backoff = Math.max(P.backoff, 5 * 60e3);
      P.nextTry = Date.now() + P.backoff;
    } finally {
      P.loading = false;
      requestRender();
    }
  }

  /* =====================================================================
   * 7. PAGE: cards, badges, hide/show
   * ===================================================================== */

  const CARDS = new WeakMap(); // card -> { href, key }
  const PRICE_IN_TEXT = /\d[\d.,]*\s?[€$£]|[€$£]\s?\d/;

  function cardText(el) {
    const parts = [];
    const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.parentElement && n.parentElement.closest('.spds-badge') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    let n;
    while ((n = tw.nextNode())) { const t = n.nodeValue.trim(); if (t) parts.push(t); }
    return parts.join(' ');
  }

  // Climb from an item link to the element that repeats in the grid and holds a price.
  function cardForLink(a) {
    let el = a;
    for (let i = 0; i < 9 && el && el.parentElement; i++) {
      const p = el.parentElement;
      let same = 0;
      for (const c of p.children) if (c.tagName === el.tagName && c.className === el.className) same++;
      if (same >= 3 && PRICE_IN_TEXT.test(el.textContent || '')) return el;
      el = p;
    }
    return null;
  }

  function saleIdFromHref(href) {
    const m = /\/item\/[^?#]*?\/(\d+)(?:[/?#]|$)/.exec(href || '');
    return m ? m[1] : null;
  }

  // "/ru/item/ak-47-redline-field-tested/123" or "ak-47-redline-field-tested" -> "ak-47-redline-field-tested"
  function slugOf(u) {
    if (typeof u !== 'string' || !u) return null;
    let p = u;
    const m = /\/item\/([^?#]+)/.exec(u);
    if (m) p = m[1];
    else if (/^https?:/.test(u)) return null;
    p = p.replace(/^\/+/, '').replace(/\/+$/, '').replace(/\/\d+$/, '');
    return p && !p.includes('/') ? p.toLowerCase() : null;
  }

  // Skinport card links are "/item/<slug>" without the sale id. Bind the card to a network
  // listing with the same slug and the same price that no other card on the page uses.
  function matchBySlug(card, href, prev) {
    if (prev && prev.href === href && prev.key && !prev.key.startsWith('href:')) {
      const L = S.listings.get(prev.key);
      if (L && !L.sold) return prev.key;
    }
    const ids = S.bySlug.get(slugOf(href));
    if (!ids || !ids.length) return null;
    const priceC = parseCardText(cardText(card)).priceCents;
    if (priceC == null) return null;
    for (let i = ids.length - 1; i >= 0; i--) {
      const L = S.listings.get(ids[i]);
      if (!L || L.sold || L.source === 'dom' || Math.abs(L.priceCents - priceC) > 1) continue;
      const c = S.cardsBySale.get(ids[i]);
      if (c && c !== card && c.isConnected) continue;
      return ids[i];
    }
    return null;
  }

  // Link to the listing. Skinport card links are "/item/<slug>" (the item page, which can show
  // another seller's offer), so prefer a link that carries this sale's id. The "#spds-<id>-<cents>"
  // tag lets the opened tab check that it shows the deal's price.
  function itemUrl(L) {
    const abs = (u) => { try { return new URL(u, location.origin).toString(); } catch (_) { return null; } };
    let u = null;
    if (L.exactUrl) u = abs(L.exactUrl);
    else if (L.href && saleIdFromHref(L.href)) u = abs(L.href);
    else if (L.source !== 'dom' && L.saleId) {
      const sl = slugOf(L.url) || slugOf(L.href);
      if (sl) u = location.origin + '/item/' + sl + '/' + L.saleId;
    }
    if (!u && L.href) u = abs(L.href);
    if (!u && L.url && /^https?:/.test(L.url)) u = L.url;
    if (!u) return null;
    return L.priceCents != null ? u.replace(/#.*$/, '') + '#spds-' + encodeURIComponent(L.saleId) + '-' + L.priceCents : u;
  }
  const isExactUrl = (u) => /\/item\/[^#?]+\/\d+(?:[?#]|$)/.test(u || '');

  // Open the item page in a background tab so it can read "Latest sales" (unless just asked).
  function requestLastSales(L) {
    const now = Date.now();
    if (!L.name || now - (S.lsAsked.get(L.name) || 0) < 60e3) return;
    const url = itemUrl(L);
    if (!url) return;
    S.lsAsked.set(L.name, now);
    openTab(url, false);
  }

  // Item page: read the "Latest sales" list and store it for the scanning tab.
  const isItemPage = () => /\/item\//.test(location.pathname);
  function readLastSales() {
    if (!isItemPage()) return;
    const t0 = Date.now();
    let clicked = false, lastCount = -1;
    const iv = setInterval(() => {
      try {
        const rows = [...document.querySelectorAll('.ItemHistoryList-row')];
        if (!rows.length && !clicked && Date.now() - t0 > 3000) {
          const tab = [...document.querySelectorAll('.ItemHistory-link, [role="tab"]')].find((e) => /latest sales|последние продажи/i.test(e.textContent || ''));
          if (tab) { tab.click(); clicked = true; }
        }
        const stable = rows.length && rows.length === lastCount;
        lastCount = rows.length;
        if (!stable && Date.now() - t0 < 25000) return;
        clearInterval(iv);
        const sales = parseSalesRows(rows.map((r) => {
          const c = r.querySelectorAll('.ItemHistoryList-col');
          return { date: c[0] ? c[0].textContent : '', info: c[1] ? c[1].textContent : '', price: c.length ? c[c.length - 1].textContent : '' };
        }));
        if (!sales.length) return;
        const hm = /^#spds-([^-]+)-/.exec(location.hash);
        const tm = /^(.+?)\s+[-–]\s+(?:Counter-Strike|CS2|CS:GO)/.exec(document.title);
        const all = store.get('lastSales', {});
        const entry = { at: Date.now(), sales, page: location.pathname };
        if (tm) all[tm[1].trim()] = entry;
        if (hm) all['sale:' + decodeURIComponent(hm[1])] = entry;
        const keys = Object.keys(all);
        if (keys.length > 300) keys.sort((a, b) => all[a].at - all[b].at).slice(0, keys.length - 300).forEach((k) => delete all[k]);
        store.set('lastSales', all);
        store.set('lastSales.rev', Date.now());
      } catch (e) { clearInterval(iv); report('latest sales', e); }
    }, 1000);
  }

  // Scanning tab: pick up latest sales stored by item tabs.
  function syncLastSales() {
    const rev = store.get('lastSales.rev', 0);
    if (rev === S.lsRev) return;
    S.lsRev = rev;
    const all = store.get('lastSales', {});
    for (const k of Object.keys(all)) {
      if (!k.startsWith('sale:')) continue;
      const L = S.listings.get(k.slice(5));
      if (L && L.name && !(all[L.name] && all[L.name].at >= all[k].at)) all[L.name] = all[k];
    }
    P.ls = all;
    reevaluateAll();
  }

  // Runs in a tab the scanner opened: warn when the page doesn't show the deal's price.
  function checkOpenedOffer() {
    const m = /#spds-([^-]+)-(\d+)$/.exec(location.hash);
    if (!m || isMarketPage()) return;
    const want = Number(m[2]);
    const t0 = Date.now();
    const iv = setInterval(() => {
      const txt = document.body ? document.body.innerText : '';
      const found = moniesIn(txt).some((v) => Math.abs(toCents(v) - want) <= 1);
      if (found || Date.now() - t0 > 15000) { clearInterval(iv); offerBanner(found, want); }
    }, 1000);
  }
  function offerBanner(ok, want) {
    const b = document.createElement('div');
    b.id = 'spds-offer';
    b.style.cssText = 'position:fixed;top:10px;left:50%;transform:translateX(-50%);z-index:2147483646;padding:8px 12px;border-radius:6px;' +
      'font:600 13px system-ui,sans-serif;color:#fff;box-shadow:0 2px 10px rgba(0,0,0,.4);background:' + (ok ? '#0b8a3e' : '#b62324');
    b.textContent = ok ? 'Deal price ' + eur(want) + ' is on this page.'
      : 'This page does not show the deal price ' + eur(want) + '. It is probably another seller\'s offer. Use "find" in the scanner tab to click the real card.';
    const x = document.createElement('button');
    x.textContent = '×';
    x.style.cssText = 'margin-left:10px;background:none;border:0;color:#fff;font-size:16px;cursor:pointer';
    x.onclick = () => b.remove();
    b.appendChild(x);
    document.body.appendChild(b);
    if (ok) setTimeout(() => b.remove(), 6000);
  }

  function scanCards() {
    if (!isMarketPage() || !document.body) return;
    const seen = new Set();
    let cards = 0, matched = 0, domOnly = 0, unparsed = 0, shown = 0, hidden = 0;
    for (const a of document.querySelectorAll('a[href*="/item/"]')) {
      const card = cardForLink(a);
      if (!card || seen.has(card)) continue;
      seen.add(card);
      cards++;
      let href = a.getAttribute('href');
      if (!saleIdFromHref(href)) {
        for (const x of card.querySelectorAll('a[href*="/item/"]')) { const hx = x.getAttribute('href'); if (saleIdFromHref(hx)) { href = hx; break; } }
      }
      const raw = saleIdFromHref(href);
      const prev = CARDS.get(card);
      const key = raw ? S.alias.get(raw) || raw : matchBySlug(card, href, prev) || 'href:' + href;
      if (!S.sample.card) S.sample.card = href;
      if (!prev || prev.href !== href || prev.key !== key || !card.querySelector(':scope > .spds-badge')) {
        if (prev && prev.key !== key && S.cardsBySale.get(prev.key) === card) S.cardsBySale.delete(prev.key);
        CARDS.set(card, { href, key });
        S.cardsBySale.set(key, card);
        let L = S.listings.get(key);
        if (!L) { L = { saleId: key, name: null, source: 'dom', firstSeen: Date.now() }; S.listings.set(key, L); }
        L.href = href;
        onListingChanged(key);
      }
      const L = S.listings.get(key);
      if (L && L.source !== 'dom') matched++; else domOnly++;
      if (!L || L.domPriceCents == null) unparsed++;
      if (card.getAttribute('data-spds-hide') === '1') hidden++; else shown++;
    }
    Object.assign(S.stats, { cards, matched, domOnly, unparsed, shown, hidden });
    for (const [k, c] of S.cardsBySale) if (!c.isConnected) S.cardsBySale.delete(k);
    const hideOk = canHide();
    if (hideOk !== S.lastCanHide) { S.lastCanHide = hideOk; rerenderCards(); }
  }

  function rerenderCards() {
    for (const [id, card] of S.cardsBySale) {
      const L = S.listings.get(id);
      const ev = S.evals.get(id);
      if (L && ev && card.isConnected) renderCard(card, L, ev);
    }
  }

  function applyDom(L, card) {
    const d = parseCardText(cardText(card));
    L.domPriceCents = d.priceCents;
    if (d.spDiscount != null) L.spDiscount = d.spDiscount;
    if (d.exterior) L.exterior = d.exterior;
    if (L.source === 'dom') {
      L.priceCents = d.priceCents;
      L.lockDays = d.lockDays;
      L.wear = d.wear;
    } else {
      L.priceMismatch = d.priceCents != null && Math.abs(d.priceCents - L.priceCents) > 1;
      if (L.priceMismatch) S.mismatchIds.add(L.saleId); else S.mismatchIds.delete(L.saleId);
    }
  }

  function setAttr(el, k, v) {
    if (v == null) { if (el.hasAttribute(k)) el.removeAttribute(k); } else if (el.getAttribute(k) !== v) el.setAttribute(k, v);
  }

  function badgeText(L, ev) {
    const m = ev.m;
    const vol = m ? ' · 7d ' + m.vol7 : '';
    if (ev.tier === 'sold') return 'SOLD';
    if (ev.tier === 'unknown') return '? ' + (ev.reasons[0] || '');
    if (ev.tier === 'sure') return 'SURE +' + eur(m.profitC) + ' · ' + pct(m.marginPct) + vol;
    if (ev.tier === 'alert') return m ? 'DEAL ' + pct(m.discountPct) + ' · ' + (m.profitC >= 0 ? '+' : '') + eur(m.profitC) + ' · ' + pct(m.marginPct) + vol : 'DEAL (page only) SP -' + L.spDiscount + '%';
    return m ? pct(m.discountPct) + ' · ' + eur(m.profitC) + ' · ' + pct(m.marginPct) + vol : 'skip · ' + (ev.reasons[0] || '');
  }
  function badgeTitle(L, ev) {
    const m = ev.m;
    const lines = [(L.name || '(no market name, page text only)')];
    if (m) {
      lines.push('Buy ' + eur(L.priceCents) + ' | resale ref ' + eur(m.refC) + ' (' + m.basis + ')');
      lines.push('List at ' + eur(m.listC) + ', fee ' + eur(m.feeC) + ', buffer ' + m.bufferPct + '% -> ' + eur(m.safeC));
      lines.push('Net profit ' + eur(m.profitC) + ' (' + pct(m.marginPct) + '), 7d sales ' + m.vol7 + ', 24h ' + m.vol1);
      if (m.m7 && m.m30) lines.push('Median 7d ' + eur(m.m7) + ' vs 30d ' + eur(m.m30));
      if (m.ls) lines.push('Latest ' + m.ls.n + ' sales: median ' + eur(m.ls.med) + ', low ' + eur(m.ls.low) + ', high ' + eur(m.ls.high) + (m.ls.spanDays != null ? ', over ' + m.ls.spanDays.toFixed(1) + ' days' : ''));
    }
    lines.push('Source: ' + L.source + (L.lockDays ? ' | lock ' + Math.ceil(L.lockDays) + 'd' : ''));
    lines.push(ev.reasons.join('\n'));
    return lines.join('\n');
  }

  function renderCard(card, L, ev) {
    if (getComputedStyle(card).position === 'static') card.style.position = 'relative';
    let b = card.querySelector(':scope > .spds-badge');
    if (!b) { b = document.createElement('div'); card.appendChild(b); }
    b.className = 'spds-badge ' + ev.tier;
    const txt = badgeText(L, ev);
    if (b.textContent !== txt) b.textContent = txt;
    b.title = badgeTitle(L, ev);
    const skip = ev.tier === 'hide' || ev.tier === 'sold';
    const hide = skip && !S.showAll && canHide();
    setAttr(card, 'data-spds-hide', hide ? '1' : null);
    setAttr(card, 'data-spds-dim', skip && !hide ? '1' : null);
  }

  function onListingChanged(id) {
    const L = S.listings.get(id);
    if (!L) return;
    const card = S.cardsBySale.get(id);
    const onPage = card && card.isConnected;
    if (onPage) applyDom(L, card);
    const ev = evaluate(L, P, S.cfg);
    S.evals.set(id, ev);
    if (onPage) renderCard(card, L, ev);
    const d = ev.m && S.deals.find((x) => x.saleId === id);
    if (d) Object.assign(d, { profitC: ev.m.profitC, marginPct: ev.m.marginPct, refC: ev.m.refC, basis: ev.m.basis, ls: ev.m.ls, nowTier: ev.tier });
    maybeAlert(L, ev);
    if (ev.tier === 'sure') scheduleConsider(L.saleId);
  }

  function reevaluateAll() {
    for (const id of S.listings.keys()) onListingChanged(id);
    requestRender();
  }

  const CSS = `
[data-spds-hide="1"]{display:none!important}
[data-spds-dim="1"]{opacity:.35!important}
[data-spds-hl="1"]{outline:3px solid #ff2d2d!important;outline-offset:-3px;animation:spdsPulse 1s steps(2,jump-none) 8!important}
@keyframes spdsPulse{0%{outline-color:#ff2d2d}100%{outline-color:#ffd43b}}
.spds-badge{position:absolute;top:6px;left:6px;right:6px;z-index:6;font:600 11px/1.35 system-ui,Segoe UI,sans-serif;padding:3px 6px;border-radius:4px;color:#fff;text-align:left;pointer-events:auto;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.spds-badge.sure{background:#0b8a3e}
.spds-badge.alert{background:#d9480f}
.spds-badge.hide{background:rgba(40,40,40,.9)}
.spds-badge.unknown{background:#5c636a}
.spds-badge.sold{background:#111;text-decoration:line-through}
`;
  function injectCss() {
    if (document.getElementById('spds-css')) return;
    const s = document.createElement('style');
    s.id = 'spds-css';
    s.textContent = CSS;
    (document.head || document.documentElement).appendChild(s);
  }

  let scanTimer = null;
  function scheduleScan() { if (!scanTimer) scanTimer = setTimeout(() => { scanTimer = null; try { scanCards(); } catch (e) { report('scan', e); } requestRender(); }, 120); }
  function startObserver() {
    const mo = new MutationObserver((muts) => {
      for (const m of muts) {
        const t = m.target;
        if (t.nodeType === 1 && (t.closest('.spds-badge') || t.id === 'spds-host')) continue;
        if (m.type === 'childList') {
          const ours = [...m.addedNodes, ...m.removedNodes].every((n) => n.nodeType === 1 && n.classList && n.classList.contains('spds-badge'));
          if (ours && (m.addedNodes.length || m.removedNodes.length)) continue;
        }
        scheduleScan();
        return;
      }
    });
    mo.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['href'] });
  }

  /* =====================================================================
   * 8. ALERTS: sound, desktop notification, title flash, highlight, Telegram
   * ===================================================================== */

  const A = { ctx: null, armed: false, active: false, kind: null, nodes: [], next: 0, chimeNext: 0, pump: null, titleTimer: null, baseTitle: null, flashKind: null, since: 0 };
  const PATTERNS = {
    alert: [[880, 0.15], [0, 0.08], [1320, 0.15], [0, 0.4]],
    sure: [[1320, 0.1], [0, 0.05], [1760, 0.1], [0, 0.05], [1320, 0.1], [0, 0.3]],
    stop: [[440, 0.45], [330, 0.45], [0, 0.25]],
  };
  const PRIO = { alert: 1, sure: 2, stop: 3 };
  const isMuted = () => !!store.get('ui.muted', false);

  function arm() {
    try {
      const AC = PAGE.AudioContext || PAGE.webkitAudioContext || window.AudioContext;
      if (!A.ctx) A.ctx = new AC();
      A.ctx.resume();
      A.armed = true;
      if (!isMuted()) tone(A.ctx.currentTime + 0.05, 660, 0.12);
      if (A.active) { A.next = 0; pump(); }
    } catch (e) { report('arm', e); }
    requestRender();
  }
  function tone(t, f, d) {
    const o = A.ctx.createOscillator();
    const g = A.ctx.createGain();
    const v = Math.min(1, Math.max(0.0001, S.cfg.soundVolume));
    o.type = 'square';
    o.frequency.value = f;
    g.gain.setValueAtTime(v, t);
    g.gain.setValueAtTime(v, t + d * 0.8);
    g.gain.exponentialRampToValueAtTime(0.0001, t + d);
    o.connect(g);
    g.connect(A.ctx.destination);
    o.start(t);
    o.stop(t + d + 0.01);
    A.nodes.push(o);
    o.onended = () => { const i = A.nodes.indexOf(o); if (i >= 0) A.nodes.splice(i, 1); };
  }
  // Looping alarm: beeps are scheduled 15 s ahead on the audio clock, so background-tab timer throttling doesn't stop it.
  function pump() {
    if (!A.active || !A.armed || !A.ctx) return;
    if (isMuted()) { if (A.nodes.length) stopSound(); return; }
    if (A.next < A.ctx.currentTime) A.next = A.ctx.currentTime + 0.05;
    const pat = PATTERNS[A.kind] || PATTERNS.alert;
    while (A.next < A.ctx.currentTime + 15) for (const [f, d] of pat) { if (f) tone(A.next, f, d); A.next += d; }
  }
  // Short, non-repeating sound (DEAL alerts by default).
  function chime(kind) {
    if (!A.armed || !A.ctx || isMuted()) return;
    let t = Math.max(A.ctx.currentTime + 0.05, A.chimeNext);
    if (t > A.ctx.currentTime + 6) return; // don't pile up a backlog of beeps
    for (let i = 0; i < 3; i++) for (const [f, d] of PATTERNS[kind]) { if (f) tone(t, f, d); t += d; }
    A.chimeNext = t;
  }
  function stopSound() { for (const o of A.nodes.splice(0)) { try { o.stop(0); } catch (_) { /* ignore */ } } A.next = 0; A.chimeNext = 0; }

  // kind: alert (DEAL) | sure | stop
  function alarm(kind) {
    if (!A.since) A.since = Date.now();
    startTitleFlash(kind);
    if (kind === 'alert' && !S.cfg.loopDealAlarm) { chime('alert'); requestRender(); return; }
    if (!A.active || PRIO[kind] > PRIO[A.kind]) { stopSound(); A.kind = kind; }
    A.active = true;
    pump();
    if (!A.pump) A.pump = setInterval(pump, 1000);
    requestRender();
  }
  function ackLocal() {
    for (const c of document.querySelectorAll('[data-spds-hl]')) c.removeAttribute('data-spds-hl');
    A.active = false;
    A.kind = null;
    A.since = 0;
    stopSound();
    clearInterval(A.pump);
    A.pump = null;
    stopTitleFlash();
    requestRender();
  }
  // Acknowledge in every Skinport tab (other tabs pick it up within a second).
  function ack() { store.set('alarm.ackAt', Date.now()); ackLocal(); }
  function toggleMute() {
    const m = !isMuted();
    store.set('ui.muted', m);
    if (m) stopSound(); else if (A.active) { A.next = 0; pump(); }
    requestRender();
  }
  function startTitleFlash(kind) {
    if (!A.flashKind || PRIO[kind] > PRIO[A.flashKind]) A.flashKind = kind;
    if (A.titleTimer) return;
    A.baseTitle = document.title;
    let on = false;
    A.titleTimer = setInterval(() => {
      on = !on;
      document.title = on ? (A.flashKind === 'stop' ? '!!! BUY STOPPED !!!' : A.flashKind === 'sure' ? '!!! SURE DEAL !!!' : '!!! DEAL !!!') : A.baseTitle;
    }, 800);
  }
  function stopTitleFlash() {
    clearInterval(A.titleTimer);
    A.titleTimer = null;
    A.flashKind = null;
    if (A.baseTitle != null) document.title = A.baseTitle;
    A.baseTitle = null;
  }

  function highlight(saleId) {
    const c = S.cardsBySale.get(saleId);
    if (c && c.isConnected) c.setAttribute('data-spds-hl', '1');
  }

  function notify(title, text, url, saleId) {
    if (!S.cfg.notifyDesktop) return;
    try {
      GM_notification({
        title, text: text || ' ', timeout: 30000,
        onclick: () => {
          ack();
          try { window.focus(); } catch (_) { /* ignore */ }
          const c = saleId && S.cardsBySale.get(saleId);
          if (c && c.isConnected) c.scrollIntoView({ block: 'center' });
          else if (url) openTab(url, true);
        },
      });
    } catch (e) { report('notification', e); }
  }

  function openTab(url, active) {
    try { GM_openInTab(url, { active: !!active, insert: true, setParent: true }); } catch (e) { report('open tab', e); }
  }
  function maybeOpenTab(d) {
    const mode = S.cfg.openTabOn;
    if (mode === 'off' || !d.url || (mode === 'sure' && d.tier !== 'sure')) return;
    const now = Date.now();
    const opened = store.get('tabs.opened', []).filter((t) => now - t < 600e3);
    if (opened.length >= S.cfg.maxTabsPer10Min) return;
    opened.push(now);
    store.set('tabs.opened', opened);
    if (d.realName) S.lsAsked.set(d.realName, now);
    openTab(d.url, false);
  }

  const TG = { q: [], busy: false };
  function telegram(text) {
    if (!S.cfg.telegramToken || !S.cfg.telegramChatId) return;
    TG.q.push(text);
    if (TG.q.length > 20) TG.q.shift();
    drainTelegram();
  }
  function drainTelegram() {
    if (TG.busy || !TG.q.length) return;
    TG.busy = true;
    const done = () => setTimeout(() => { TG.busy = false; drainTelegram(); }, 1100);
    GM_xmlhttpRequest({
      method: 'POST',
      url: 'https://api.telegram.org/bot' + S.cfg.telegramToken.trim() + '/sendMessage',
      headers: { 'Content-Type': 'application/json' },
      data: JSON.stringify({ chat_id: S.cfg.telegramChatId.trim(), text: TG.q.shift(), disable_web_page_preview: true }),
      timeout: 15000,
      onload: (r) => { if (r.status !== 200) report('telegram', 'HTTP ' + r.status); done(); },
      onerror: () => { report('telegram', 'network error'); done(); },
      ontimeout: () => { report('telegram', 'timeout'); done(); },
    });
  }

  function persistAlerted() { store.set('alerted', [...S.alerted].slice(-1500)); }

  function maybeAlert(L, ev) {
    if (ev.tier !== 'alert' && ev.tier !== 'sure') return;
    // Only the scanning tab alerts; other Skinport tabs just show badges.
    if (!isLeader()) { highlight(L.saleId); return; }
    // Page-only data: give the network data a few seconds to arrive before alerting on Skinport's own discount.
    if (L.source === 'dom' && Date.now() - (L.firstSeen || 0) < 6000) {
      if (!L.recheck) L.recheck = setTimeout(() => { L.recheck = null; onListingChanged(L.saleId); }, 6500);
      return;
    }
    const key = L.saleId + ':' + ev.tier;
    if (S.alerted.has(key) || (ev.tier === 'alert' && S.alerted.has(L.saleId + ':sure'))) { highlight(L.saleId); return; }
    S.alerted.add(key);
    persistAlerted();
    const m = ev.m;
    const d = {
      t: Date.now(), tier: ev.tier, saleId: L.saleId, name: L.name || '(page only) ' + (L.title || ''), realName: L.name || null,
      priceC: L.priceCents, profitC: m ? m.profitC : null, marginPct: m ? m.marginPct : null,
      discountPct: m ? m.discountPct : L.spDiscount != null ? -L.spDiscount : null,
      refC: m ? m.refC : null, basis: m ? m.basis : null, vol7: m ? m.vol7 : null, url: itemUrl(L), reasons: ev.reasons,
    };
    S.deals.unshift(d);
    if (S.deals.length > 40) S.deals.pop();
    if (ev.tier === 'sure') S.stats.sure++; else S.stats.deals++;
    alarm(ev.tier === 'sure' ? 'sure' : 'alert');
    highlight(L.saleId);
    const head = (ev.tier === 'sure' ? 'SURE deal ' : 'Deal ') + eur(d.priceC) + (m ? ' -> +' + eur(m.profitC) + ' (' + pct(m.marginPct) + ')' : '');
    notify(head, d.name, d.url, d.saleId);
    maybeOpenTab(d);
    if (S.cfg.telegramOnAlert) {
      telegram(head + '\n' + d.name + (m ? '\nResale ref ' + eur(m.refC) + ' (' + m.basis + '), 7d sales ' + m.vol7 : '') + (d.url ? '\n' + d.url : ''));
    }
    requestRender();
  }

  /* =====================================================================
   * 9. BUYER: guards, dry-run, rehearsal, live
   * ===================================================================== */

  const B = { busy: false, killed: false, continuing: false };
  class Stop extends Error {}
  class Done extends Error {}
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function waitFor(fn, timeout, every) {
    const end = Date.now() + timeout;
    for (;;) {
      const v = fn();
      if (v) return v;
      if (Date.now() > end) return null;
      await sleep(every || 150);
    }
  }

  function loadAttempts(kind) {
    const a = store.get('attempts.' + kind, []);
    return Array.isArray(a) ? a.filter((x) => Date.now() - x.t < 8 * 864e5) : [];
  }
  function addAttempt(kind, rec) {
    const a = loadAttempts(kind);
    a.push(rec);
    store.set('attempts.' + kind, a);
  }

  function getLog() { const l = store.get('log', []); return Array.isArray(l) ? l : []; }
  function addLog(L, ev, mode, result, note) {
    const m = ev && ev.m;
    const e = {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), t: Date.now(), mode, result, note: note || '',
      saleId: L.saleId, name: L.name || L.title || '', priceC: L.priceCents,
      refC: m ? m.refC : null, profitC: m ? m.profitC : null, marginPct: m ? Number(m.marginPct.toFixed(2)) : null, url: itemUrl(L),
    };
    const log = getLog();
    log.push(e);
    if (log.length > 1500) log.splice(0, log.length - 1500);
    store.set('log', log);
    requestRender();
    return e;
  }
  function updateLog(id, patch) {
    const log = getLog();
    const e = log.find((x) => x.id === id);
    if (e) { Object.assign(e, patch); store.set('log', log); }
    requestRender();
  }

  const buyQueue = [];
  function scheduleConsider(saleId) {
    if (!isLeader() || S.considered.has(saleId)) return;
    S.considered.add(saleId);
    // short delay so the card has time to render after the network event
    setTimeout(() => { buyQueue.push(saleId); drainBuyQueue(); }, 1200);
  }
  function drainBuyQueue() {
    while (buyQueue.length && !B.busy) {
      const id = buyQueue.shift();
      try { consider(id); } catch (e) { report('buyer', e); }
    }
  }

  function consider(saleId) {
    const L = S.listings.get(saleId);
    if (!L || !isLeader()) return;
    const ev = evaluate(L, P, S.cfg);
    if (ev.tier !== 'sure') {
      if (S.lsWait.has(saleId)) {
        S.lsWait.delete(saleId);
        addLog(L, ev, S.cfg.buyMode, 'skipped', 'latest sales: not a sure deal any more (' + ev.reasons.slice(0, 2).join('; ') + ')');
      }
      return;
    }
    const cfg = S.cfg;
    if (!cfg.autobuyEnabled || B.killed) return;
    const mode = cfg.buyMode;
    const kind = mode === 'live' ? 'live' : mode === 'rehearsal' ? 'rehearsal' : 'dry';
    const now = Date.now();
    const reason = checkGuards(L, ev, cfg, loadAttempts(kind), now, { killed: B.killed, busy: B.busy, pricingAgeMin: pricingAgeMin() });
    if (reason) { addLog(L, ev, mode, 'skipped', reason); S.lsWait.delete(saleId); return; }
    if (cfg.autobuyNeedsLastSales && !ev.m.ls) {
      const until = S.lsWait.get(saleId);
      if (until == null) { S.lsWait.set(saleId, now + cfg.lastSalesWaitSec * 1000); requestLastSales(L); return; }
      if (now < until) return; // tick() calls again when the sales arrive
      S.lsWait.delete(saleId);
      addLog(L, ev, mode, 'skipped', 'latest sales not read within ' + cfg.lastSalesWaitSec + ' s (item tab blocked or closed?)');
      return;
    }
    S.lsWait.delete(saleId);
    if (mode === 'dry') {
      const card = S.cardsBySale.get(saleId);
      const onPage = !!(card && card.isConnected);
      const note = 'dry-run. card on page: ' + (onPage ? 'yes' : 'no') +
        (onPage ? ', page price ' + (L.priceMismatch ? 'DIFFERENT' : 'matches') : '') +
        ', ref ' + ev.m.basis + ', 7d sales ' + ev.m.vol7;
      addAttempt('dry', { t: now, name: L.name, priceC: L.priceCents });
      addLog(L, ev, mode, 'would-buy', note);
      S.stats.wouldBuy++;
      return;
    }
    runBuy(L, ev, mode);
  }

  function stopIfKilled() { if (B.killed || !S.cfg.autobuyEnabled) throw new Stop('killed'); }

  const BLOCK_IFRAME = /captcha|turnstile|challenges\.cloudflare|recaptcha|hcaptcha|arkose|funcaptcha|3ds|three-?d|acs|securecode|secure-?code|stripe|adyen|checkout\.com|paypal|klarna|braintree|worldpay|bank/i;
  const BLOCK_TEXT = /captcha|капч|робот|not a robot|3-?d ?secure|подтверд|confirm (your|the) (payment|purchase)|verification|верификац|two.?factor|2fa|steam guard|sms|код из/i;
  function findBlocker() {
    for (const f of document.querySelectorAll('iframe')) {
      const s = [f.src, f.title, f.name, f.id].join(' ');
      if (BLOCK_IFRAME.test(s)) return 'frame: ' + s.trim().slice(0, 90);
    }
    for (const d of document.querySelectorAll('[role="dialog"],[aria-modal="true"],dialog[open]')) {
      if (d.closest('#spds-host')) continue;
      const t = d.innerText || '';
      if (BLOCK_TEXT.test(t)) return 'dialog: ' + t.replace(/\s+/g, ' ').trim().slice(0, 90);
    }
    if (/challenge|captcha|verify|3ds/i.test(location.pathname)) return 'page ' + location.pathname;
    return null;
  }
  function stopIfBlocked() { const b = findBlocker(); if (b) throw new Stop('needs you: ' + b); }

  function findButton(root, phrases) {
    for (const el of root.querySelectorAll('button, a, [role="button"], input[type="submit"], input[type="button"]')) {
      if (el.closest('#spds-host') || !el.getClientRects().length) continue;
      const texts = [el.innerText || el.textContent || el.value || '', el.getAttribute('aria-label') || '', el.getAttribute('title') || ''];
      if (texts.some((t) => textMatches(t, phrases))) return el;
    }
    return null;
  }
  const btnLabel = (el) => (el ? (el.innerText || el.textContent || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 40) : '');
  function findCartLink() {
    for (const a of document.querySelectorAll('a[href*="/cart"]')) if (!a.closest('#spds-host') && a.getClientRects().length) return a;
    return document.querySelector('a[href*="/cart"]');
  }
  function readCartCount() {
    const a = findCartLink();
    if (!a) return null;
    const m = /\d+/.exec(a.textContent || '');
    return m ? Number(m[0]) : null;
  }
  function hover(el) {
    for (const t of ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'mousemove']) {
      try { el.dispatchEvent(new MouseEvent(t, { bubbles: t !== 'mouseenter' && t !== 'pointerenter', cancelable: true, view: window })); } catch (_) { /* ignore */ }
    }
  }
  const priceVariants = (c) => { const s = (c / 100).toFixed(2); return [s.replace('.', ','), s]; };

  function saveBuyState(st) { store.set('buy.state', st); }
  function loadBuyState() { return store.get('buy.state', null); }
  function clearBuyState() { store.set('buy.state', null); }

  async function runBuy(L, ev, mode) {
    B.busy = true;
    const rec = addLog(L, ev, mode, 'started', '');
    const st = { saleId: L.saleId, name: L.name, priceC: L.priceCents, mode, t: Date.now(), logId: rec.id, refC: ev.m.refC, profitC: ev.m.profitC, tab: TAB_ID };
    try {
      stopIfKilled();
      stopIfBlocked();
      const card = S.cardsBySale.get(L.saleId);
      if (!card || !card.isConnected) throw new Stop('listing card is not on the page');
      const d = parseCardText(cardText(card));
      if (d.priceCents == null || Math.abs(d.priceCents - L.priceCents) > 1) throw new Stop('card price ' + eur(d.priceCents) + ' differs from data ' + eur(L.priceCents));
      const c0 = readCartCount();
      if (c0 == null) throw new Stop('cart counter not found in the header');
      if (c0 !== 0) throw new Stop('cart is not empty (' + c0 + '). Empty it first');
      hover(card);
      const btn = await waitFor(() => findButton(card, S.cfg.txtAddToCart), 3000);
      if (!btn) throw new Stop('add-to-cart button not found on the card');
      stopIfKilled();
      btn.click();
      if (!(await waitFor(() => readCartCount() === 1, 6000))) throw new Stop('item did not land in the cart');
      addAttempt(mode, { t: Date.now(), name: L.name, priceC: L.priceCents, stage: 'cart' });
      saveBuyState(st);
      const cart = findCartLink();
      if (!cart) throw new Stop('cart link not found');
      stopIfKilled();
      cart.click();
      await continueBuy();
    } catch (e) {
      finishBuy(st, e);
    }
  }

  // Runs on the cart/checkout page. Also called after a full page load if a buy was in progress.
  async function continueBuy() {
    const st = loadBuyState();
    if (!st || st.tab !== TAB_ID || B.continuing) return;
    B.continuing = true;
    B.busy = true;
    try {
      if (Date.now() - st.t > 120000) throw new Stop('buy flow took longer than 2 min');
      stopIfKilled();
      if (!(await waitFor(() => isCartPage(), 10000))) throw new Stop('cart page did not open (now on ' + location.pathname + ')');
      await sleep(1200);
      stopIfBlocked();
      const body = document.body.innerText || '';
      if (!priceVariants(st.priceC).some((v) => body.includes(v))) throw new Stop('item price ' + eur(st.priceC) + ' not found on the cart page');
      const pay = findButton(document, S.cfg.txtPay);
      const co = findButton(document, S.cfg.txtCheckout);
      if (st.mode === 'rehearsal') {
        const target = pay || co;
        if (target) target.setAttribute('data-spds-hl', '1');
        if (!target) throw new Stop('rehearsal: no checkout or pay button found on the cart page');
        store.set('buy.rehearsalOk', { t: Date.now(), pay: btnLabel(pay), checkout: btnLabel(co), path: location.pathname });
        throw new Done('rehearsal OK. Found ' + (pay ? 'pay "' + btnLabel(pay) + '"' : 'no pay button') + (co ? ', checkout "' + btnLabel(co) + '"' : '') + '. Nothing paid. Remove the item from the cart');
      }
      // live
      let payBtn = pay;
      if (!payBtn && co) {
        stopIfKilled();
        co.click();
        payBtn = await waitFor(() => { stopIfBlocked(); return findButton(document, S.cfg.txtPay); }, 10000);
      }
      if (!payBtn) throw new Stop('pay button not found');
      await sleep(500);
      stopIfBlocked();
      if (!containsAny(document.body.innerText, S.cfg.txtBalance)) throw new Stop('Skinport balance is not shown as the payment method');
      if (payBtn.disabled || payBtn.getAttribute('aria-disabled') === 'true') throw new Stop('pay button is disabled: something needs your confirmation');
      stopIfKilled();
      const before = (document.body.innerText || '').toLowerCase();
      const path0 = location.pathname;
      addAttempt('live-paid', { t: Date.now(), name: st.name, priceC: st.priceC });
      payBtn.click();
      const res = await waitFor(() => {
        const b = findBlocker();
        if (b) return { blocked: b };
        const now = (document.body.innerText || '').toLowerCase();
        const newText = splitList(S.cfg.txtSuccess).some((p) => now.split(p).length > before.split(p).length);
        const newPath = location.pathname !== path0 && /order|success|thank|purchase|complete/i.test(location.pathname);
        return newText || newPath ? { ok: true } : null;
      }, 25000, 250);
      if (!res) throw new Stop('no success message after paying. Check your orders manually');
      if (res.blocked) throw new Stop('extra step after paying: ' + res.blocked);
      throw new Done('bought');
    } catch (e) {
      finishBuy(st, e);
    } finally {
      B.continuing = false;
    }
  }

  function finishBuy(st, e) {
    clearBuyState();
    B.busy = false;
    const msg = String((e && e.message) || e);
    const name = st.name || st.saleId;
    if (e instanceof Done) {
      const bought = msg === 'bought';
      updateLog(st.logId, { result: bought ? 'bought' : 'rehearsal-ok', note: msg });
      alarm(bought ? 'sure' : 'alert');
      const head = bought ? 'BOUGHT ' + eur(st.priceC) + ' (exp. +' + eur(st.profitC) + ')' : 'Rehearsal done';
      notify(head, name + (bought ? '' : '\n' + msg));
      if (S.cfg.telegramOnBuy) telegram(head + '\n' + name + '\n' + msg);
    } else if (msg === 'killed') {
      updateLog(st.logId, { result: 'stopped', note: 'kill switch' });
    } else {
      updateLog(st.logId, { result: 'stopped', note: msg });
      alarm('stop');
      notify('BUY STOPPED: needs you', name + '\n' + msg);
      if (S.cfg.telegramOnBuy) telegram('BUY STOPPED: ' + name + '\n' + msg);
      if (!(e instanceof Stop)) report('buyer', e);
    }
    setTimeout(drainBuyQueue, 500);
  }

  function kill() {
    B.killed = true;
    S.cfg.autobuyEnabled = false;
    store.set('cfg', S.cfg);
    clearBuyState();
    buyQueue.length = 0;
    toast('AUTO-BUY KILLED');
    if (UI.root && UI.tab === 'settings') renderSettings();
    requestRender();
  }

  /* =====================================================================
   * 10. UI PANEL (shadow DOM, no innerHTML)
   * ===================================================================== */

  const UI = { host: null, root: null, els: {}, tab: 'deals', collapsed: !!store.get('ui.collapsed', false), renderTimer: null, logRenderedAt: 0 };

  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) {
      if (v == null) continue;
      if (k === 'on') for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
      else if (k === 'class') el.className = v;
      else if (k in el && typeof v !== 'string') el[k] = v;
      else el.setAttribute(k, v);
    }
    for (const k of kids.flat()) if (k != null) el.appendChild(typeof k === 'string' ? document.createTextNode(k) : k);
    return el;
  }

  const PANEL_CSS = `
:host{all:initial}
.p{width:380px;max-height:72vh;display:flex;flex-direction:column;background:#0d1117;color:#e6edf3;font:12px/1.4 system-ui,Segoe UI,sans-serif;border:1px solid #30363d;border-radius:8px;box-shadow:0 6px 24px rgba(0,0,0,.55);overflow:hidden}
.hd{display:flex;align-items:center;gap:6px;padding:6px 8px;background:#161b22;border-bottom:1px solid #30363d;cursor:default}
.hd b{font-size:12px;letter-spacing:.3px}
.pill{padding:1px 6px;border-radius:9px;font-size:10px;font-weight:700;background:#30363d}
.ok{background:#1f6f43}.warn{background:#9a6700}.err{background:#b62324}.live{background:#b62324;animation:bl 1s infinite}.info{background:#1f4f8f}
@keyframes bl{50%{opacity:.4}}
.sp{flex:1}
.bd{overflow:auto;padding:8px}
.btns{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0}
button{font:600 11px system-ui,sans-serif;padding:5px 9px;border-radius:5px;border:1px solid #30363d;background:#21262d;color:#e6edf3;cursor:pointer}
button:hover{background:#30363d}
button.kill{background:#b62324;border-color:#f85149}
button.arm{background:#1f6f43;border-color:#3fb950}
button.ackb{background:#9a6700;border-color:#d29922}
.hl{margin:4px 0;padding:5px 7px;border-radius:5px;font-size:11px}
.hl.err{background:#3d1214;border:1px solid #b62324}
.hl.warn{background:#3a2a05;border:1px solid #9a6700}
.cnt{color:#8b949e;font-size:11px;margin:3px 0}
.tabs{display:flex;gap:4px;margin:8px 0 6px}
.tabs button.on{background:#1f4f8f;border-color:#388bfd}
table{width:100%;border-collapse:collapse;font-size:11px}
td,th{padding:3px 4px;border-bottom:1px solid #21262d;text-align:left;vertical-align:top}
th{color:#8b949e;font-weight:600}
a{color:#58a6ff;text-decoration:none}
.t-sure{color:#3fb950;font-weight:700}.t-alert{color:#f0883e;font-weight:700}
.grp{margin:10px 0 4px;font-weight:700;color:#58a6ff}
.row{display:grid;grid-template-columns:1fr 130px;gap:6px;align-items:center;margin:3px 0}
.row input[type=text],.row input[type=number],.row input[type=password],.row select{width:100%;box-sizing:border-box;background:#0d1117;color:#e6edf3;border:1px solid #30363d;border-radius:4px;padding:3px 5px;font:11px system-ui,sans-serif}
.help{grid-column:1/3;color:#8b949e;font-size:10px;margin-top:-2px}
.toast{position:absolute;bottom:100%;right:0;margin-bottom:6px;background:#b62324;color:#fff;padding:6px 10px;border-radius:6px;font-weight:700}
.muted{color:#8b949e}
`;

  function mountPanel() {
    if (UI.host && UI.host.isConnected) return;
    const host = document.createElement('div');
    host.id = 'spds-host';
    host.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:2147483646;';
    const root = host.attachShadow({ mode: 'open' });
    root.appendChild(h('style', null, PANEL_CSS));
    const E = UI.els;
    E.status = h('span', { class: 'sp' });
    E.health = h('div');
    E.counters = h('div', { class: 'cnt' });
    E.pricing = h('div', { class: 'cnt' });
    E.armBtn = h('button', { class: 'arm', on: { click: arm } }, 'ARM SOUND');
    E.ackBtn = h('button', { class: 'ackb', on: { click: ack } }, 'ACKNOWLEDGE');
    E.muteBtn = h('button', { on: { click: toggleMute } }, 'Mute');
    E.standby = h('div', { class: 'hl warn' }, 'Another Skinport tab is the scanning tab. This tab only shows badges: no alarms, no buying. ',
      h('button', { on: { click: () => { claimLeader(); requestRender(); } } }, 'Scan in this tab'));
    E.showBtn = h('button', { on: { click: () => { S.showAll = !S.showAll; reevaluateAll(); } } }, 'Show all: off');
    E.killBtn = h('button', { class: 'kill', title: 'Hotkey: ' + S.cfg.killHotkey, on: { click: kill } }, 'KILL AUTO-BUY');
    E.tabs = {};
    const tabBtn = (id, label) => (E.tabs[id] = h('button', { on: { click: () => { UI.tab = id; if (id === 'settings') renderSettings(); requestRender(); } } }, label));
    E.dealsBox = h('div');
    E.logBox = h('div');
    E.setBox = h('div');
    E.logTable = h('div');
    E.logBox.appendChild(h('div', { class: 'btns' },
      h('button', { on: { click: exportCsv } }, 'Export CSV'),
      h('button', { on: { click: () => { if (confirm('Clear the purchase log?')) { store.set('log', []); requestRender(); } } } }, 'Clear log')));
    E.logBox.appendChild(E.logTable);
    E.setForm = h('div');
    E.setBox.appendChild(E.setForm);
    E.setBox.appendChild(h('div', { class: 'btns' },
      h('button', { class: 'arm', on: { click: saveSettings } }, 'Save settings'),
      h('button', { on: { click: () => { if (confirm('Reset all settings to defaults? (Telegram token is kept)')) { const keep = { telegramToken: S.cfg.telegramToken, telegramChatId: S.cfg.telegramChatId }; S.cfg = sanitizeCfg(Object.assign({}, DEFAULTS, keep)); store.set('cfg', S.cfg); renderSettings(); reevaluateAll(); } } } }, 'Defaults')));
    E.body = h('div', { class: 'bd' },
      E.health, E.pricing, E.counters,
      E.standby,
      h('div', { class: 'btns' }, E.armBtn, E.ackBtn, E.muteBtn, E.showBtn, E.killBtn),
      h('div', { class: 'tabs' }, tabBtn('deals', 'Deals'), tabBtn('log', 'Purchase log'), tabBtn('settings', 'Settings')),
      E.dealsBox, E.logBox, E.setBox);
    E.collapse = h('button', { on: { click: () => { UI.collapsed = !UI.collapsed; store.set('ui.collapsed', UI.collapsed); requestRender(); } } }, '–');
    E.panel = h('div', { class: 'p' }, h('div', { class: 'hd' }, h('b', null, 'SP scanner'), E.status, E.collapse), E.body);
    root.appendChild(E.panel);
    for (const t of ['keydown', 'keyup', 'keypress']) root.addEventListener(t, (e) => e.stopPropagation());
    document.documentElement.appendChild(host);
    UI.host = host;
    UI.root = root;
    requestRender();
  }

  function toast(msg) {
    if (!UI.els.panel) return;
    const t = h('div', { class: 'toast' }, msg);
    UI.els.panel.parentNode.appendChild(t);
    setTimeout(() => t.remove(), 2500);
  }

  function requestRender() {
    if (UI.renderTimer) return;
    UI.renderTimer = setTimeout(() => { UI.renderTimer = null; try { render(); } catch (e) { report('render', e); } }, 250);
  }

  function pill(text, cls) { return h('span', { class: 'pill ' + cls }, text); }

  // Rebuild an element's children only when its content changed. Rebuilding on every render
  // swapped buttons out between mousedown and mouseup, so clicks on them were lost.
  function renderIf(el, key, build) {
    if (el.__spdsKey === key) return;
    el.__spdsKey = key;
    build();
  }

  function render() {
    if (!UI.root) return;
    const E = UI.els;
    const cfg = S.cfg;
    const health = computeHealth();
    const scanning = isMarketPage() && S.stats.cards > 0;
    const leader = isLeader();
    const muted = isMuted();
    const alarmPill = A.active || A.since
      ? h('span', { class: 'pill ' + (A.active ? 'live' : 'warn'), style: 'cursor:pointer', title: 'Click to acknowledge', on: { click: ack } }, (A.active ? 'ALARM' : 'NEW DEAL') + ' x')
      : '';
    const statusKey = [leader, scanning, isMarketPage(), muted, A.armed, cfg.autobuyEnabled, cfg.buyMode, A.active, !!A.since].join('|');
    renderIf(E.status, statusKey, () => E.status.replaceChildren(
      !leader ? pill('STANDBY', 'warn') : pill(scanning ? 'SCANNING' : isMarketPage() ? 'NO CARDS' : 'IDLE', scanning ? 'ok' : 'warn'), ' ',
      pill(muted ? 'MUTED' : A.armed ? 'ARMED' : 'NOT ARMED', muted ? 'warn' : A.armed ? 'ok' : 'err'), ' ',
      !cfg.autobuyEnabled ? pill('AUTO-BUY OFF', 'warn') : cfg.buyMode === 'live' ? pill('LIVE', 'live') : cfg.buyMode === 'rehearsal' ? pill('REHEARSAL', 'info') : pill('DRY-RUN', 'info'),
      alarmPill ? ' ' : '', alarmPill));
    E.standby.style.display = leader || !isMarketPage() ? 'none' : '';
    E.muteBtn.textContent = muted ? 'Unmute' : 'Mute';
    E.body.style.display = UI.collapsed ? 'none' : '';
    E.collapse.textContent = UI.collapsed ? '+' : '–';
    const armHint = !A.armed && leader && !muted;
    renderIf(E.health, JSON.stringify([health, armHint]), () => {
      E.health.replaceChildren(...(health.length ? health.map(([lvl, msg]) => h('div', { class: 'hl ' + lvl }, msg)) : [h('div', { class: 'cnt' }, 'Health: OK')]));
      if (armHint) E.health.appendChild(h('div', { class: 'hl warn' }, 'Click ARM SOUND once so alarms can play (browsers block sound until you click).'));
    });
    const age = pricingAgeMin();
    E.pricing.textContent = P.hist
      ? 'Sales data: ' + Object.keys(P.hist).length + ' items, ' + Math.round(age) + ' min old' + (P.items ? '' : ' (lowest listings not loaded)') + (P.err ? ' | last error: ' + P.err : '')
      : 'Sales data: ' + (P.loading ? 'loading…' : P.err || 'waiting');
    const st = S.stats;
    const live = loadAttempts('live-paid');
    const day = dayKey(Date.now());
    const spent = live.filter((a) => dayKey(a.t) === day).reduce((s, a) => s + a.priceC, 0);
    E.counters.textContent = 'Cards ' + st.cards + ' (shown ' + st.shown + ', hidden ' + st.hidden + ') | data-matched ' + st.matched +
      ' | deals ' + st.deals + ' | sure ' + st.sure + ' | would-buy ' + st.wouldBuy +
      ' | paid today ' + eur(spent) + '/' + eur(toCents(cfg.dailyBudget)) +
      ' | net: http ' + st.httpPayloads + ', ws ' + st.sockets + '/' + st.wsFrames + ', listings ' + st.netListings;
    E.showBtn.textContent = 'Show all: ' + (S.showAll ? 'on' : 'off');
    E.killBtn.title = 'Hotkey: ' + cfg.killHotkey;
    for (const [id, b] of Object.entries(E.tabs)) b.className = UI.tab === id ? 'on' : '';
    E.dealsBox.style.display = UI.tab === 'deals' ? '' : 'none';
    E.logBox.style.display = UI.tab === 'log' ? '' : 'none';
    E.setBox.style.display = UI.tab === 'settings' ? '' : 'none';
    if (UI.tab === 'deals') renderDeals();
    if (UI.tab === 'log') renderLog();
  }

  const hhmm = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

  // Links open through Tampermonkey: a plain window.open/target=_blank tab keeps a link to this tab,
  // and Skinport then treats it as its Steam login popup ("You are being logged in").
  function itemLink(url, text, title) {
    return h('a', { href: url, title: title || url, rel: 'noopener noreferrer', on: { click: (e) => { e.preventDefault(); openTab(url, true); } } }, text);
  }
  const onPage = (saleId) => { const c = S.cardsBySale.get(saleId); return !!(c && c.isConnected); };

  function renderDeals() {
    const E = UI.els;
    const key = S.deals.map((d) => d.t + ':' + d.saleId + ':' + d.tier + ':' + onPage(d.saleId) + ':' + d.profitC + ':' + (d.ls ? d.ls.at : '')).join(',');
    if (E.dealsBox.__spdsKey === key) return;
    E.dealsBox.__spdsKey = key;
    if (!S.deals.length) { E.dealsBox.replaceChildren(h('div', { class: 'muted' }, 'No deals yet. Deals and sure deals show up here.')); return; }
    const rows = S.deals.map((d) => h('tr', null,
      h('td', null, hhmm(d.t)),
      h('td', { class: 't-' + d.tier }, d.tier === 'sure' ? 'SURE' : 'DEAL'),
      h('td', null, d.url ? itemLink(d.url, d.name, d.reasons.join('\n')) : d.name,
        d.url && !isExactUrl(d.url) ? h('span', { class: 'muted', title: 'No offer id known: the link opens the item page, which can show another seller. Use find.' }, ' (item page)') : null),
      h('td', null, eur(d.priceC)),
      h('td', { title: d.basis ? 'Resale reference: ' + d.basis : '' }, d.profitC != null ? eur(d.profitC) + ' ' + pct(d.marginPct) : pct(d.discountPct),
        d.ls ? h('div', { class: 'muted' }, 'last ' + d.ls.n + ': med ' + eur(d.ls.med) + ', low ' + eur(d.ls.low)) : null),
      h('td', null,
        d.url ? h('button', { title: 'Open the listing in a new tab', on: { click: () => openTab(d.url, true) } }, 'open') : null,
        onPage(d.saleId) ? h('button', { title: 'Scroll to the card on this page', on: { click: () => S.cardsBySale.get(d.saleId).scrollIntoView({ block: 'center' }) } }, 'find') : null)));
    E.dealsBox.replaceChildren(h('table', null, h('tr', null, ...['time', '', 'item', 'price', 'profit', ''].map((x) => h('th', null, x))), ...rows));
  }

  function renderLog() {
    const log = getLog().slice(-80).reverse();
    const E = UI.els;
    const key = JSON.stringify(log);
    if (E.logTable.__spdsKey === key) return;
    E.logTable.__spdsKey = key;
    if (!log.length) { E.logTable.replaceChildren(h('div', { class: 'muted' }, 'Empty. Dry-run "would-buy" entries, skips, rehearsals and buys appear here.')); return; }
    const rows = log.map((e) => h('tr', null,
      h('td', null, hhmm(e.t)),
      h('td', null, e.mode),
      h('td', { title: e.note, class: e.result === 'bought' || e.result === 'would-buy' ? 't-sure' : e.result === 'stopped' ? 't-alert' : '' }, e.result),
      h('td', { title: e.note }, e.url ? itemLink(e.url, e.name) : e.name),
      h('td', null, eur(e.priceC)),
      h('td', null, e.profitC != null ? eur(e.profitC) : '–')));
    E.logTable.replaceChildren(h('table', null, h('tr', null, ...['time', 'mode', 'result', 'item', 'price', 'exp. profit'].map((x) => h('th', null, x))), ...rows));
  }

  function exportCsv() {
    const rows = getLog().map((e) => ({
      time: new Date(e.t).toISOString(), mode: e.mode, result: e.result, item: e.name,
      price_eur: e.priceC != null ? (e.priceC / 100).toFixed(2) : '',
      resale_ref_eur: e.refC != null ? (e.refC / 100).toFixed(2) : '',
      expected_profit_eur: e.profitC != null ? (e.profitC / 100).toFixed(2) : '',
      margin_pct: e.marginPct != null ? e.marginPct : '', sale_id: e.saleId, url: e.url || '', note: e.note,
    }));
    const cols = ['time', 'mode', 'result', 'item', 'price_eur', 'resale_ref_eur', 'expected_profit_eur', 'margin_pct', 'sale_id', 'url', 'note'];
    const blob = new Blob(['\ufeff' + toCSV(rows, cols)], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'skinport-purchase-log-' + new Date().toISOString().slice(0, 10) + '.csv';
    document.documentElement.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 3000);
  }

  function renderSettings() {
    const f = UI.els.setForm;
    if (!f) return;
    const kids = [];
    for (const [group, fields] of SCHEMA) {
      kids.push(h('div', { class: 'grp' }, group));
      for (const [key, label, type, help, opts] of fields) {
        let input;
        if (type === 'bool') input = h('input', { type: 'checkbox', checked: !!S.cfg[key] });
        else if (type === 'select') input = h('select', null, ...opts.map((o) => h('option', { value: o, selected: S.cfg[key] === o }, o)));
        else input = h('input', { type: type === 'num' ? 'number' : type === 'secret' ? 'password' : 'text', step: 'any', value: String(S.cfg[key]) });
        input.dataset.key = key;
        input.dataset.type = type;
        kids.push(h('label', { class: 'row' }, h('span', { title: help || '' }, label), input, help ? h('div', { class: 'help' }, help) : null));
      }
    }
    kids.push(h('div', { class: 'muted', style: 'margin-top:8px' }, 'v' + VERSION + '. Settings are stored in Tampermonkey storage on this browser.'));
    f.replaceChildren(...kids);
  }

  function saveSettings() {
    const next = Object.assign({}, S.cfg);
    for (const input of UI.els.setForm.querySelectorAll('[data-key]')) {
      const k = input.dataset.key;
      const t = input.dataset.type;
      if (t === 'bool') next[k] = input.checked;
      else if (t === 'num') { const v = parseFloat(input.value); if (isFinite(v)) next[k] = v; }
      else next[k] = input.value;
    }
    if (next.buyMode === 'live' && S.cfg.buyMode !== 'live') {
      const reh = store.get('buy.rehearsalOk', null);
      if (!reh) {
        alert('Run REHEARSAL mode until one rehearsal succeeds before switching to LIVE.');
        next.buyMode = S.cfg.buyMode;
      } else if (!confirm('LIVE mode spends real money from your Skinport balance on "sure" deals.\n\n' +
        'Limits: max ' + eur(toCents(next.maxPricePerItem)) + ' per item, ' + eur(toCents(next.dailyBudget)) + ' per day, ' +
        next.maxBuysPerHour + ' buys per hour.\nKill switch: ' + next.killHotkey + ' or the red button.\n\nSwitch to LIVE?')) {
        next.buyMode = S.cfg.buyMode;
      }
    }
    if (next.autobuyEnabled && !S.cfg.autobuyEnabled) B.killed = false;
    const currencyChanged = next.currency !== S.cfg.currency;
    S.cfg = sanitizeCfg(next);
    store.set('cfg', S.cfg);
    hotkey = parseHotkey(S.cfg.killHotkey);
    if (currencyChanged) { P.hist = P.items = null; P.histAt = P.itemsAt = 0; refreshPricing(); }
    renderSettings();
    reevaluateAll();
    toast('Settings saved');
  }

  /* =====================================================================
   * 11. BOOT
   * ===================================================================== */

  let hotkey = parseHotkey(S.cfg.killHotkey);
  window.addEventListener('keydown', (e) => {
    if (hotkeyMatches(hotkey, e)) { e.preventDefault(); e.stopPropagation(); kill(); }
  }, true);

  loadPricingCache();
  installHooks(PAGE);

  let lastHref = location.href;
  function tick() {
    if (location.href !== lastHref) {
      lastHref = location.href;
      scheduleScan();
      if (loadBuyState()) continueBuy();
    }
    leaderTick();
    if (isMarketPage()) {
      syncLastSales();
      for (const [id, until] of S.lsWait) {
        const L = S.listings.get(id);
        const has = L && L.name && salesSummary(P.ls[L.name], S.cfg, Date.now());
        if (has || Date.now() >= until) { buyQueue.push(id); drainBuyQueue(); }
      }
    }
    const ackAt = store.get('alarm.ackAt', 0);
    if (A.since && ackAt > A.since) ackLocal();
    if (isMarketPage() || isCartPage() || loadBuyState()) mountPanel();
    else if (UI.host && UI.host.isConnected) UI.host.remove();
    if (!document.getElementById('spds-css')) injectCss();
    requestRender();
  }

  // Diagnostics for "the page stops reacting": long main-thread blocks, and clicks that land
  // on an element covering most of the screen (an invisible overlay). Both only observe.
  function startDiagnostics() {
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) if (e.duration >= 300) { S.freezes.push({ t: Date.now(), ms: Math.round(e.duration) }); if (S.freezes.length > 30) S.freezes.shift(); }
      }).observe({ type: 'longtask', buffered: false });
    } catch (_) { /* not supported */ }
    window.addEventListener('pointerdown', (e) => {
      try {
        const el = e.target;
        if (!el || el.nodeType !== 1 || el === document.body || el === document.documentElement || el.id === 'spds-host') return;
        const r = el.getBoundingClientRect();
        if (r.width < innerWidth * 0.8 || r.height < innerHeight * 0.8) return;
        if (el.querySelector && el.querySelector('a[href*="/item/"]')) return; // normal page container
        const cs = getComputedStyle(el);
        const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).slice(0, 3).join('.') : '';
        S.blocker = { t: Date.now(), desc: el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (cls ? '.' + cls : '') + ' (' + cs.position + ', z-index ' + cs.zIndex + ', opacity ' + cs.opacity + ')' };
        requestRender();
      } catch (_) { /* ignore */ }
    }, { capture: true, passive: true });
  }

  function boot() {
    startDiagnostics();
    checkOpenedOffer();
    readLastSales();
    P.ls = store.get('lastSales', {});
    injectCss();
    leaderTick();
    if (isMarketPage() || isCartPage() || loadBuyState()) mountPanel();
    startObserver();
    scanCards();
    refreshPricing();
    setInterval(refreshPricing, 30e3);
    setInterval(() => { try { scanCards(); } catch (e) { report('scan', e); } }, 2000);
    setInterval(tick, 1000);
    const st = loadBuyState();
    if (st) continueBuy();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();
