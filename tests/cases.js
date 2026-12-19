/* Test cases for the pure parts of skinport-deal-scanner.user.js.
 * Used by tests/run-tests.js (Node) and tests/test.html (browser). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SPDSCases = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Tiny MessagePack encoder, only for building test frames.
  function mpEncode(v) {
    const out = [];
    const te = new TextEncoder();
    const u16 = (n) => out.push((n >> 8) & 255, n & 255);
    const u32 = (n) => out.push((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
    (function w(x) {
      if (x === null || x === undefined) out.push(0xc0);
      else if (x === true) out.push(0xc3);
      else if (x === false) out.push(0xc2);
      else if (typeof x === 'number' && Number.isInteger(x) && x >= 0 && x < 128) out.push(x);
      else if (typeof x === 'number' && Number.isInteger(x) && x >= 0 && x <= 0xffffffff) { out.push(0xce); u32(x); }
      else if (typeof x === 'number') { const b = new DataView(new ArrayBuffer(8)); b.setFloat64(0, x); out.push(0xcb, ...new Uint8Array(b.buffer)); }
      else if (typeof x === 'string') { const s = te.encode(x); if (s.length < 32) out.push(0xa0 | s.length); else { out.push(0xda); u16(s.length); } out.push(...s); }
      else if (Array.isArray(x)) { if (x.length < 16) out.push(0x90 | x.length); else { out.push(0xdc); u16(x.length); } x.forEach(w); }
      else if (x instanceof Date) { const b = new DataView(new ArrayBuffer(8)); b.setFloat64(0, x.getTime()); out.push(0xd7, 0x00, ...new Uint8Array(b.buffer)); }
      else { const ks = Object.keys(x); if (ks.length < 16) out.push(0x80 | ks.length); else { out.push(0xde); u16(ks.length); } ks.forEach((k) => { w(k); w(x[k]); }); }
    })(v);
    return new Uint8Array(out);
  }

  const NOW = Date.UTC(2026, 11, 18, 14, 0, 0);

  function run(C) {
    const results = [];
    const t = (name, fn) => {
      try { fn(); results.push({ name, ok: true }); } catch (e) { results.push({ name, ok: false, err: String((e && e.message) || e) }); }
    };
    const eq = (a, b, msg) => {
      const ja = JSON.stringify(a), jb = JSON.stringify(b);
      if (ja !== jb) throw new Error((msg ? msg + ': ' : '') + 'expected ' + jb + ', got ' + ja);
    };
    const ok = (v, msg) => { if (!v) throw new Error(msg || 'expected truthy'); };
    const near = (a, b, d, msg) => { if (Math.abs(a - b) > d) throw new Error((msg || '') + ' expected ~' + b + ', got ' + a); };

    const cfg = C.sanitizeCfg({});
    const hist = (m7, v7, m30, m1, v1) => ({ m1: m1 == null ? m7 : m1, v1: v1 == null ? 5 : v1, m7, v7, m30, v30: v7 * 4 });
    const listing = (o) => Object.assign({ saleId: '1', name: 'AK-47 | Redline (Field-Tested)', priceCents: 1000, lockDays: 0, source: 'ws' }, o);

    // ---- money ----
    t('parseMoney: ru/en/space formats', () => {
      eq(C.parseMoney('2,14 €'), 2.14);
      eq(C.parseMoney('€1,234.56'), 1234.56);
      eq(C.parseMoney('1 234,56 €'), 1234.56);
      eq(C.parseMoney('1\u00a0234,5 €'), 1234.5);
      eq(C.parseMoney('0,03 €'), 0.03);
      eq(C.parseMoney('€12'), 12);
      eq(C.parseMoney('99.91'), 99.91);
      eq(C.parseMoney('1.234'), 1234);
      eq(C.parseMoney('abc'), null);
    });

    // ---- fee math ----
    t('metrics: worked example in cents', () => {
      const m = C.metrics(1000, 2000, 0, cfg);
      eq(m.listC, 1960, 'list = ref - 2% undercut');
      eq(m.feeC, 157, 'seller fee 8% of 1960 = 156.8 -> 157');
      eq(m.proceedsC, 1803);
      eq(m.safeC, 1767, 'after 2% buffer');
      eq(m.costC, 1000);
      eq(m.profitC, 767);
      near(m.marginPct, 76.7, 0.001);
      near(m.discountPct, -50, 1e-9);
    });
    t('metrics: seller fee is at least 1 cent', () => {
      eq(C.metrics(1, 5, 0, cfg).feeC, 1);
    });
    t('metrics: lock buffer per day and buyer fee', () => {
      const c2 = C.sanitizeCfg({ lockBufferPerDayPct: 1, buyerFeePct: 2 });
      const m = C.metrics(1000, 2000, 2.3, c2);
      eq(m.bufferPct, 2 + 3, '2% + 1% x ceil(2.3)');
      eq(m.costC, 1020);
    });
    t('metrics: break-even at default settings is ~23% under ref for 15% margin', () => {
      // price at which margin is exactly 15%
      const ref = 10000;
      let lo = 1, hi = ref;
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (C.metrics(mid, ref, 0, cfg).marginPct >= 15) lo = mid; else hi = mid; }
      near(lo / ref, 0.768, 0.005);
    });

    // ---- resale reference ----
    t('resaleRef: lowest enabled source wins', () => {
      const r = C.resaleRef(1000, hist(2000, 20, 2100, 1900, 5), { min: 1800, sug: 2500 }, cfg);
      eq(r.refCents, 1800);
      eq(r.basis, 'lowest listing');
    });
    t('resaleRef: own listing (same price) is not the floor', () => {
      const r = C.resaleRef(1000, hist(2000, 20, 2100, 1900, 5), { min: 1000 }, cfg);
      eq(r.refCents, 1900);
      eq(r.basis, '24h median');
    });
    t('resaleRef: 24h median ignored with few sales', () => {
      const r = C.resaleRef(1000, hist(2000, 20, 2100, 1500, 1), null, cfg);
      eq(r.refCents, 2000);
    });
    t('resaleRef: suggested only when enabled; null without data', () => {
      eq(C.resaleRef(1000, null, { sug: 500 }, cfg), null);
      eq(C.resaleRef(1000, null, { sug: 500 }, C.sanitizeCfg({ useSuggested: true })).refCents, 500);
      eq(C.resaleRef(1000, null, null, cfg), null);
    });

    // ---- tiers ----
    const data = (h, it) => ({ hist: { 'AK-47 | Redline (Field-Tested)': h }, items: it ? { 'AK-47 | Redline (Field-Tested)': it } : {} });
    t('evaluate: sure deal', () => {
      const r = C.evaluate(listing(), data(hist(2000, 20, 2000)), cfg);
      eq(r.tier, 'sure', r.reasons.join('; '));
      eq(r.m.refC, 2000);
    });
    t('evaluate: big discount but below auto-buy volume -> alert', () => {
      const r = C.evaluate(listing(), data(hist(2000, 5, 2000)), cfg);
      eq(r.tier, 'alert');
      ok(r.reasons.some((x) => /7d sales/.test(x)));
    });
    t('evaluate: big discount but almost no sales -> hidden (junk filter)', () => {
      const r = C.evaluate(listing(), data(hist(2000, 2, 2000)), cfg);
      eq(r.tier, 'hide');
      ok(/too few sales for an alert/.test(r.reasons[0]), r.reasons[0]);
      eq(C.evaluate(listing(), data(hist(2000, 2, 2000)), C.sanitizeCfg({ alertMinVolume7d: 0 })).tier, 'alert');
    });
    t('evaluate: good margin but discount under 28% -> hide, not sure', () => {
      const r = C.evaluate(listing({ priceCents: 1450 }), data(hist(2000, 20, 2000)), cfg);
      eq(r.tier, 'hide');
      ok(r.m.marginPct > 15 && r.m.discountPct > -28, r.m);
      eq(C.evaluate(listing({ priceCents: 1440 }), data(hist(2000, 20, 2000)), cfg).tier, 'sure');
    });
    t('evaluate: under minimum order -> never sure', () => {
      const r = C.evaluate(listing({ priceCents: 400 }), data(hist(800, 20, 800)), C.sanitizeCfg({ autobuyMinPrice: 0, minPriceToShow: 0 }));
      ok(r.tier !== 'sure' && r.reasons.some((x) => /minimum order/.test(x)), r);
    });
    t('migrateCfg: old saved settings get the new minimums', () => {
      const m = C.sanitizeCfg(C.migrateCfg({ alertDiscountPct: 20, fallbackAlertSpDiscountPct: 30, autobuyMinPrice: 1, minPriceToShow: 0.5, dailyBudget: 9 }));
      eq(m.alertDiscountPct, 28); eq(m.fallbackAlertSpDiscountPct, 28); eq(m.autobuyMinPrice, 5); eq(m.minPriceToShow, 5); eq(m.dailyBudget, 9); eq(m.cfgVersion, 2);
      const keep = C.sanitizeCfg(C.migrateCfg({ alertDiscountPct: 35, autobuyMinPrice: 8 }));
      eq(keep.alertDiscountPct, 35); eq(keep.autobuyMinPrice, 8);
      eq(C.migrateCfg({ cfgVersion: 2, minPriceToShow: 1 }).minPriceToShow, 1);
    });
    t('wearOf: English and Russian exteriors', () => {
      eq(C.wearOf('AK-47 | Redline (Battle-Scarred)'), 'bs');
      eq(C.wearOf('Закалённое в боях Штурмовая винтовка'), 'bs');
      eq(C.wearOf('M4A4 | Howl (Well-Worn)'), 'ww');
      eq(C.wearOf('AWP | Asiimov (Field-Tested)'), null);
    });
    t('evaluate: Battle-Scarred needs -34%, others -28%', () => {
      const bs = (p) => C.evaluate(listing({ priceCents: p, name: 'AK-47 | Redline (Battle-Scarred)' }), ({ hist: { 'AK-47 | Redline (Battle-Scarred)': hist(2000, 20, 2000) }, items: {} }), cfg);
      eq(bs(1400).tier, 'hide');
      ok(bs(1400).reasons.some((x) => /-34%/.test(x)), bs(1400).reasons);
      eq(bs(1320).tier, 'sure');
      eq(C.evaluate(listing({ priceCents: 1400 }), data(hist(2000, 20, 2000)), cfg).tier, 'sure');
    });
    t('evaluate: page-only Battle-Scarred card needs -34% on Skinport discount', () => {
      const L = (d) => ({ saleId: 'x', name: null, source: 'dom', priceCents: 1000, spDiscount: d, exterior: 'bs' });
      eq(C.evaluate(L(30), data(hist(2000, 20, 2000)), cfg).tier, 'hide');
      eq(C.evaluate(L(35), data(hist(2000, 20, 2000)), cfg).tier, 'alert');
    });
    t('normalizeListing: keeps a link to the exact offer', () => {
      const L = C.normalizeListing({ saleId: 5, marketHashName: 'X', salePrice: 600, url: 'x', link: 'https://skinport.com/item/x/5' }, 'ws', 'listed', Date.now());
      eq(L.exactUrl, 'https://skinport.com/item/x/5');
    });
    t('parseSalesRows: Skinport "Latest sales" rows', () => {
      const r = C.parseSalesRows([
        { date: 'Dec 19, 2026 8:20 AM', info: 'Factory New 0.034 - Fade 80.6%', price: '€170.00' },
        { date: '19 дек. 2026 г., 08:20', info: 'Прямо с завода 0,031', price: '207,54 €' },
        { date: 'x', info: '', price: 'no price' },
      ]);
      eq(r.length, 2);
      eq(r[0].p, 17000); eq(r[0].f, 0.034); ok(r[0].t > 0);
      eq(r[1].p, 20754); eq(r[1].f, 0.031); eq(r[1].t, null);
    });
    t('salesSummary: median, low, freshness, minimum count', () => {
      const now = Date.now();
      const e = (ps, age) => ({ at: now - (age || 0), sales: ps.map((p, i) => ({ t: now - i * 3600e3, p })) });
      const sm = C.salesSummary(e([1500, 1300, 1700, 1400]), cfg, now);
      eq(sm.med, 1450); eq(sm.low, 1300); eq(sm.high, 1700); eq(sm.n, 4);
      eq(C.salesSummary(e([1500, 1300]), cfg, now), null);
      eq(C.salesSummary(e([1500, 1300, 1700], 13 * 3600e3), cfg, now), null);
    });
    t('evaluate: low latest sales turn a sure deal into a skip', () => {
      const now = Date.now();
      const ls = (p) => ({ 'AK-47 | Redline (Field-Tested)': { at: now, sales: [p, p, p, p, p].map((x) => ({ t: now, p: x })) } });
      const d = (p) => Object.assign(data(hist(2000, 20, 2000)), { ls: ls(p) });
      eq(C.evaluate(listing(), d(1900), cfg).tier, 'sure');
      const r = C.evaluate(listing(), d(1300), cfg);
      eq(r.m.refC, 1300); ok(/last 5 sales/.test(r.m.basis), r.m.basis); ok(r.tier !== 'sure', r);
      eq(C.evaluate(listing(), d(1300), C.sanitizeCfg({ useLastSales: false })).tier, 'sure');
    });
    t('evaluate: small discount -> hide', () => {
      eq(C.evaluate(listing({ priceCents: 1900 }), data(hist(2000, 20, 2000)), cfg).tier, 'hide');
    });
    t('evaluate: falling trend blocks sure, still alert', () => {
      const r = C.evaluate(listing(), data(hist(2000, 20, 2400)), cfg);
      eq(r.tier, 'alert');
      ok(r.reasons.some((x) => /falling/.test(x)));
    });
    t('evaluate: never-auto-buy list (Doppler) -> alert not sure', () => {
      const L = listing({ name: '★ Karambit | Doppler (Factory New)' });
      const d = { hist: { [L.name]: hist(2000, 20, 2000) }, items: {} };
      eq(C.evaluate(L, d, cfg).tier, 'alert');
    });
    t('evaluate: blacklist hides', () => {
      const r = C.evaluate(listing(), data(hist(2000, 20, 2000)), C.sanitizeCfg({ blacklist: 'redline' }));
      eq(r.tier, 'hide');
    });
    t('evaluate: price outside auto-buy range', () => {
      const r = C.evaluate(listing({ priceCents: 20000 }), data(hist(40000, 20, 40000)), cfg);
      eq(r.tier, 'alert');
      ok(r.reasons.includes('price outside auto-buy range'));
    });
    t('evaluate: trade lock too long', () => {
      const r = C.evaluate(listing({ lockDays: 9 }), data(hist(2000, 20, 2000)), C.sanitizeCfg({ maxLockDays: 7 }));
      eq(r.tier, 'alert');
    });
    t('evaluate: page price mismatch blocks sure', () => {
      eq(C.evaluate(listing({ priceMismatch: true }), data(hist(2000, 20, 2000)), cfg).tier, 'alert');
    });
    t('evaluate: below min price to show -> hide', () => {
      eq(C.evaluate(listing({ priceCents: 30 }), data(hist(100, 50, 100)), cfg).tier, 'hide');
    });
    t('evaluate: no sales data -> hide', () => {
      eq(C.evaluate(listing(), { hist: {}, items: {} }, cfg).tier, 'hide');
    });
    t('evaluate: sold -> sold', () => {
      eq(C.evaluate(listing({ sold: true }), data(hist(2000, 20, 2000)), cfg).tier, 'sold');
    });
    t('evaluate: page-only listing uses Skinport discount', () => {
      eq(C.evaluate({ saleId: 'x', name: null, priceCents: 500, spDiscount: 35, source: 'dom' }, null, cfg).tier, 'alert');
      eq(C.evaluate({ saleId: 'x', name: null, priceCents: 500, spDiscount: 10, source: 'dom' }, null, cfg).tier, 'hide');
      eq(C.evaluate({ saleId: 'x', name: null, priceCents: null, source: 'dom' }, null, cfg).tier, 'unknown');
    });
    t('evaluate: currency mismatch blocks sure', () => {
      eq(C.evaluate(listing({ currency: 'USD' }), data(hist(2000, 20, 2000)), cfg).tier, 'alert');
    });

    // ---- guards ----
    const sure = { tier: 'sure' };
    const ctx = { pricingAgeMin: 3 };
    t('guards: ok when nothing blocks', () => eq(C.checkGuards(listing(), sure, cfg, [], NOW, ctx), null));
    t('guards: auto-buy off / killed', () => {
      ok(/off/.test(C.checkGuards(listing(), sure, C.sanitizeCfg({ autobuyEnabled: false }), [], NOW, ctx)));
      ok(/off/.test(C.checkGuards(listing(), sure, cfg, [], NOW, { pricingAgeMin: 3, killed: true })));
    });
    t('guards: not sure', () => ok(C.checkGuards(listing(), { tier: 'alert' }, cfg, [], NOW, ctx)));
    t('guards: stale or missing price data', () => {
      ok(/price data/.test(C.checkGuards(listing(), sure, cfg, [], NOW, { pricingAgeMin: 25 })));
      ok(/price data/.test(C.checkGuards(listing(), sure, cfg, [], NOW, {})));
    });
    t('guards: hard max per item', () => ok(/max per item/.test(C.checkGuards(listing({ priceCents: 20000 }), sure, cfg, [], NOW, ctx))));
    t('guards: daily budget', () => {
      const a = [{ t: NOW - 1000, name: 'x', priceC: 9000 }];
      ok(/budget/.test(C.checkGuards(listing({ priceCents: 1100 }), sure, cfg, a, NOW, ctx)));
      eq(C.checkGuards(listing({ priceCents: 900 }), sure, cfg, a, NOW, ctx), null);
    });
    t('guards: under Skinport minimum order is never bought', () => {
      ok(/minimum order/.test(C.checkGuards(listing({ priceCents: 499 }), sure, cfg, [], NOW, ctx)));
      eq(C.checkGuards(listing({ priceCents: 500 }), sure, cfg, [], NOW, ctx), null);
    });
    t('guards: yesterday does not count toward today', () => {
      const a = [{ t: NOW - 26 * 3600e3, name: 'x', priceC: 9900 }];
      eq(C.checkGuards(listing(), sure, cfg, a, NOW, ctx), null);
    });
    t('guards: max buys per hour', () => {
      const a = [1, 2, 3].map((i) => ({ t: NOW - i * 60e3, name: 'n' + i, priceC: 100 }));
      ok(/per hour/.test(C.checkGuards(listing(), sure, cfg, a, NOW, ctx)));
    });
    t('guards: same item cooldown', () => {
      const a = [{ t: NOW - 30 * 60e3, name: 'AK-47 | Redline (Field-Tested)', priceC: 100 }];
      ok(/same item/.test(C.checkGuards(listing(), sure, cfg, a, NOW, ctx)));
      const b = [{ t: NOW - 61 * 60e3, name: 'AK-47 | Redline (Field-Tested)', priceC: 100 }];
      eq(C.checkGuards(listing(), sure, cfg, b, NOW, ctx), null);
    });
    t('guards: busy / sold', () => {
      ok(/in progress/.test(C.checkGuards(listing(), sure, cfg, [], NOW, { pricingAgeMin: 1, busy: true })));
      ok(/sold/.test(C.checkGuards(listing({ sold: true }), sure, cfg, [], NOW, ctx)));
    });

    // ---- text matching ----
    t('textMatches: button labels', () => {
      ok(C.textMatches('В корзину', cfg.txtAddToCart));
      ok(C.textMatches('  Add to cart ', cfg.txtAddToCart));
      ok(C.textMatches('Оплатить 23,64 €', cfg.txtPay));
      ok(C.textMatches('Pay now', cfg.txtPay));
      ok(!C.textMatches('PayPal', cfg.txtPay), 'PayPal must not match pay');
      ok(!C.textMatches('Payment methods', cfg.txtPay));
      ok(!C.textMatches('', cfg.txtPay));
    });

    // ---- card text ----
    t('parseCardText: instant item with discount', () => {
      const d = C.parseCardText('Мгновенно 23,64 € - 18% Референтная цена 28,93 € Партизаны Охотник Агент, Исключительный');
      eq(d.priceCents, 2364);
      eq(d.refCents, 2893);
      eq(d.spDiscount, 18);
      eq(d.lockDays, 0);
      eq(d.wear, null);
    });
    t('parseCardText: locked weapon with float', () => {
      const d = C.parseCardText('через 7 дней 99,91 € Референтная цена 79,14 € AWP Бдыщ! Прямо с завода Снайперская винтовка 0.069');
      eq(d.priceCents, 9991);
      eq(d.refCents, 7914);
      eq(d.wear, 0.069);
      eq(d.lockDays, 7);
    });
    t('parseCardText: charm pattern number is not the price', () => {
      const d = C.parseCardText('in 7 days #32378 €0.06 -33% Reference price €0.09 Charm Lil\' Ava High Grade Charm');
      eq(d.priceCents, 6);
      eq(d.refCents, 9);
      eq(d.spDiscount, 33);
      const r = C.parseCardText('через 7 дней #14951 0,09 € - 31% Референтная цена 0,13 € Брелок');
      eq(r.priceCents, 9);
      eq(r.refCents, 13);
    });
    t('normalizeListing: keeps other ids for card matching', () => {
      const L = C.normalizeListing({ saleId: 555, id: 777, itemId: 888, marketHashName: 'Charm | Lil\' Ava', salePrice: 6, url: 'charm-lil-ava/999' }, 'ws', 'listed', Date.now());
      eq(L.saleId, '555');
      eq(L.altIds.join(','), '777,888,999');
    });
    t('parseCardText: hours lock and English layout', () => {
      const d = C.parseCardText('in 4 hours €1,234.50 -31% Suggested price €1,790.00 AWP Asiimov 0.152');
      eq(d.priceCents, 123450);
      eq(d.spDiscount, 31);
      near(d.lockDays, 4 / 24, 1e-9);
      eq(d.wear, 0.152);
    });

    // ---- decoding ----
    const sale = {
      saleId: 555, productId: 1, appid: 730, marketHashName: 'AK-47 | Redline (Field-Tested)', marketName: 'AK-47 | Redline',
      url: 'ak-47-redline-field-tested', salePrice: 1234, suggestedPrice: 2000, currency: 'EUR', wear: 0.2512, lock: null,
    };
    t('decodeFrame: socket.io text event', () => {
      const pk = C.decodeFrame('42["saleFeed",' + JSON.stringify({ eventType: 'listed', sales: [sale] }) + ']');
      eq(pk.length, 1);
      eq(pk[0][0], 'saleFeed');
      const ls = C.extractListings(pk[0][1], 'ws', NOW);
      eq(ls.length, 1);
      eq(ls[0].saleId, '555');
      eq(ls[0].priceCents, 1234);
      eq(ls[0].suggestedCents, 2000);
      eq(ls[0].lockDays, 0);
      eq(ls[0].sold, false);
    });
    t('decodeFrame: engine.io control frames', () => {
      eq(C.decodeFrame('2'), []);
      eq(C.decodeFrame('3'), []);
      eq(C.extractListings(C.decodeFrame('0{"sid":"abc","pingInterval":25000}')[0][1], 'ws', NOW), []);
    });
    t('decodeFrame: socket.io msgpack binary event', () => {
      const lock = new Date(NOW + 3 * 864e5);
      const frame = mpEncode({ type: 2, data: ['saleFeed', { eventType: 'listed', sales: [Object.assign({}, sale, { lock, wear: 0.0712 })] }], nsp: '/' });
      const pk = C.decodeFrame(frame.buffer);
      eq(pk[0][0], 'saleFeed');
      const ls = C.extractListings(pk[0][1], 'ws', NOW);
      eq(ls.length, 1);
      near(ls[0].lockDays, 3, 1e-6, 'notepack Date ext');
      near(ls[0].wear, 0.0712, 1e-12);
    });
    t('decodeFrame: garbage binary -> null', () => eq(C.decodeFrame(new Uint8Array([0xc1, 0x00]).buffer), null));
    t('msgpackDecode: ints, strings, nested', () => {
      const v = { a: 1, b: 'русский текст', c: [true, false, null, 70000, 1.5], d: { e: 'x'.repeat(40) } };
      eq(C.msgpackDecode(mpEncode(v)), v);
      eq(C.msgpackDecode(new Uint8Array([0xff])), -1);
      eq(C.msgpackDecode(new Uint8Array([0xd1, 0xff, 0x38])), -200);
    });
    t('extractListings: sold events, other games, nested http payload', () => {
      const sold = C.extractListings({ eventType: 'sold', sales: [sale] }, 'ws', NOW);
      eq(sold[0].sold, true);
      eq(C.extractListings({ sales: [Object.assign({}, sale, { appid: 570 })] }, 'ws', NOW), []);
      const http = C.extractListings({ success: true, items: [sale, Object.assign({}, sale, { saleId: 556, salePrice: 12.5 })], filters: { x: 1 } }, 'http', NOW);
      eq(http.map((x) => x.priceCents), [1234, 1250]);
    });
    t('extractListings: lock in the future, ISO string', () => {
      const ls = C.extractListings([Object.assign({}, sale, { lock: new Date(NOW + 2 * 864e5).toISOString() })], 'http', NOW);
      near(ls[0].lockDays, 2, 1e-6);
    });

    // ---- Skinport public API data ----
    t('compactItems / compactHistory: cents and currency check', () => {
      const it = C.compactItems([{ market_hash_name: 'A', currency: 'EUR', min_price: 1.5, suggested_price: 2.25, quantity: 7 }], 'EUR');
      eq(it.A, { min: 150, sug: 225, q: 7 });
      const hi = C.compactHistory([{ market_hash_name: 'A', currency: 'EUR', last_24_hours: { median: 1.1, volume: 3 }, last_7_days: { median: 1.2, volume: 30 }, last_30_days: { median: 1.3, volume: 90 }, last_90_days: {} }], 'EUR');
      eq(hi.A, { m1: 110, v1: 3, m7: 120, v7: 30, m30: 130, v30: 90 });
      let threw = false;
      try { C.compactItems([{ market_hash_name: 'A', currency: 'USD', min_price: 1 }], 'EUR'); } catch (_) { threw = true; }
      ok(threw, 'currency mismatch must throw');
      threw = false;
      try { C.compactHistory({ error: 'x' }, 'EUR'); } catch (_) { threw = true; }
      ok(threw, 'non-array must throw');
    });

    // ---- misc ----
    t('toCSV escapes quotes, commas, semicolons', () => {
      eq(C.toCSV([{ a: 'x,y', b: 'say "hi"', c: 1 }], ['a', 'b', 'c']), 'a,b,c\r\n"x,y","say ""hi""",1');
    });
    t('hotkey parse/match', () => {
      const hk = C.parseHotkey('Ctrl+Shift+K');
      ok(C.hotkeyMatches(hk, { key: 'K', ctrlKey: true, shiftKey: true, altKey: false, metaKey: false }));
      ok(!C.hotkeyMatches(hk, { key: 'k', ctrlKey: true, shiftKey: false, altKey: false, metaKey: false }));
    });
    t('sanitizeCfg: bad values fall back to defaults', () => {
      const c = C.sanitizeCfg({ dailyBudget: 'abc', buyMode: 'yolo', autobuyMinMarginPct: -5, sellerFeePct: '6' });
      eq(c.dailyBudget, 100);
      eq(c.buyMode, 'dry');
      eq(c.autobuyMinMarginPct, 15);
      eq(c.sellerFeePct, 6);
      eq(C.sanitizeCfg({}).buyMode, 'dry', 'dry-run is the default');
      eq(C.sanitizeCfg({ openTabOn: 'everything' }).openTabOn, 'sure + deals');
      eq(C.sanitizeCfg({}).loopDealAlarm, false);
    });

    return results;
  }

  return { run, mpEncode };
});
