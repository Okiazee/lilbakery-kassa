// Tester för synk.js och skriptets action 'synk': flera enheter delar samma kassa.
// Två låtsasenheter pratar med skriptet i en vm-kontext (tests/_google.mjs). Kör från kassa/: node --test tests/*.test.mjs
process.env.TZ = 'Europe/Stockholm';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { google } from './_google.mjs';

const require = createRequire(import.meta.url);
const K = require('../synk.js');
const O = require('../bestallning.js');

const NOW = Date.parse('2026-12-06T12:00:00Z');
const settings = (over = {}) => ({ foretag: "lil'bakery", orgnr: '', adress: '', swish: '', kvittoText: 'Tack!', epost: '', webb: '', mallBekraftelse: '', mallPaminnelse: '', momsStandard: 6, pin: '', vaxelkassa: 500, driveUrl: 'u', driveKey: 'k', driveAuto: true, calSync: false, calName: '', ...over });
const emptyState = (over = {}) => ({ settings: settings(), categories: [], products: [], receipts: [], closings: [], preorders: [], codes: [], cart: { lines: [], discount: null }, nextReceiptNr: 1, nextPreorderNr: 1, meta: {}, ...over });
const order = (over = {}) => O.migrate({ id: 'o1', nr: 1, created: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z', status: 'bekraftad', payment: 'obetald', name: 'Ada Exempel', pickupDate: '2026-12-12', pickupTime: '10:00', lines: [{ name: 'Kanelbulle', qty: 2, price: 35, vat: 6 }], ...over });
const receipt = (over = {}) => ({ id: 'r1', nr: 1, ts: '2026-12-05T10:00:00.000Z', day: '2026-12-05', lines: [{ name: 'Kaffe', qty: 1, price: 30, vat: 6 }], total: 30, payment: 'swish', status: 'ok', voided: null, preorder: null, ...over });
const product = (id, name, over = {}) => ({ id, name, price: 35, vat: 6, categoryId: 'c1', emoji: '', active: true, ...over });

// En enhet: kassans state, synkläget S och samma varv som kassan kör.
// sync({ pull: true }) = en ny enhet går med: den delade kassan hämtas och ersätter det som finns.
// sync({ lose: true }) = skriptet tar emot anropet men svaret kommer aldrig fram.
function device(g, id, state = emptyState(), flags = {}) {
  const d = { state, S: Object.assign(K.fresh(id), { on: true }, flags), calls: 0 };
  d.sync = (opts = {}) => {
    let o = opts; const all = { changed: [], conflicts: [], removed: [], doubles: [], renumbered: [], reset: false, upptagen: false, blocked: false };
    for (let round = 0; round < 14; round++) {
      const join = !!o.pull; const pull = !!d.S.resync; const mass = !!d.S.massOk;
      const { body, sent, more, blocked } = K.request(d.state, d.S, { pull: join || pull });
      if (blocked) { all.blocked = true; K.forget(d.S); continue; }
      if (round && !pull && !d.S.forst && !d.S.nollstall && !body.poster.length && !body.villB) break;
      if (d.S.nollstall) body.nollstall = d.S.nollstall; else if (d.S.forst) body.forst = true;
      const json = g.post(JSON.parse(JSON.stringify(body))); d.calls += 1;
      if (o.lose) return all;
      if (o.during) o.during(d);   // något händer i kassan medan anropet är på väg
      assert.equal(json.ok, true, json.error);
      if (json.upptagen) { all.upptagen = true; K.off(d.S); break; }
      const res = K.absorb(d.state, d.S, sent, json, join ? { force: true, now: NOW } : pull ? { force: true, keep: true, now: NOW } : { now: NOW });
      all.changed.push(...res.changed); all.conflicts.push(...res.conflicts); all.removed.push(...res.removed); all.doubles.push(...res.doubles);
      if (res.reset) { all.reset = true; break; }
      const rn = K.renumber(d.state, d.S); all.renumbered.push(...rn.done);
      delete d.S.forst; delete d.S.nollstall; if (pull && !rn.left) delete d.S.resync; if (mass && !more) delete d.S.massOk;
      o = {};
      if (!pull && !res.progress && !more && !rn.done.length) break;
      assert.ok(round < 13, 'synken tar inte slut');
    }
    return all;
  };
  d.idle = () => K.request(d.state, d.S).body.poster.length === 0;
  return d;
}
const view = (d) => { const s = d.state; return JSON.parse(JSON.stringify({ preorders: [...s.preorders].sort((p, q) => p.id.localeCompare(q.id)), receipts: [...s.receipts].sort((p, q) => p.id.localeCompare(q.id)), closings: [...s.closings].sort((p, q) => p.day.localeCompare(q.day)), codes: s.codes, products: s.products, categories: s.categories, kvittoText: s.settings.kvittoText })); };
const live = (g) => { const db = JSON.parse(sharedFile(g).content); return Object.keys(db.poster).filter((k) => db.poster[k][1] !== null); };
// Betalar en beställning som kassan gör: kvitto och beställning pekar på varandra.
function pay(d, o, id, ts) {
  const nr = K.receiptNr(d.S.serie, d.state.nextReceiptNr); d.state.nextReceiptNr += 1;
  d.state.receipts.push(receipt({ id, nr, ts, preorder: { id: o.id, nr: o.nr, name: o.name } }));
  Object.assign(o, { status: 'utlamnad', payment: 'betald', paidAt: ts, deliveredAt: ts, updatedAt: ts, receiptId: id, receiptNr: nr }); O.log(o, 'Betald, kvitto #' + nr, new Date(ts));
  return nr;
}
function voidIt(d, r, ts) {
  r.status = 'makulerad'; r.voided = { ts, reason: 'test' };
  const o = r.preorder && d.state.preorders.find((q) => q.id === r.preorder.id && q.receiptId === r.id);
  if (o) { o.status = 'bekraftad'; o.payment = 'obetald'; delete o.paidAt; delete o.receiptId; delete o.receiptNr; delete o.deliveredAt; o.updatedAt = ts; O.log(o, `Kvitto #${r.nr} makulerat, obetald igen`, new Date(ts)); }
}
function rejoin(d) { d.S = Object.assign(K.fresh(d.S.enhet, d.S.serie), { on: true }); K.forget(d.S); return d.sync(); }
const sharedFile = (g) => g.files.find((f) => f.name === 'kassa-delad.json' && !f.trashed);

test('merge: fält som bara den ena ändrat tas därifrån', () => {
  const base = order();
  const local = order({ note: 'Utan nötter', updatedAt: '2026-12-02T09:00:00.000Z' });
  const remote = order({ status: 'utlamnad', payment: 'betald', paidAt: '2026-12-02T10:00:00.000Z', receiptId: 'r9', receiptNr: 'A3', updatedAt: '2026-12-02T10:00:00.000Z' });
  const m = K.merge('order', base, local, remote);
  assert.equal(m.note, 'Utan nötter'); assert.equal(m.payment, 'betald'); assert.equal(m.status, 'utlamnad');
  assert.equal(m.receiptId, 'r9'); assert.equal(m.receiptNr, 'A3'); assert.equal(m.updatedAt, '2026-12-02T10:00:00.000Z');
  assert.deepEqual(K.merge('order', base, remote, local), m);   // samma resultat åt andra hållet
});

test('merge: båda ändrar samma fält, den senaste vinner och loggarna slås ihop', () => {
  const base = order({ history: [{ ts: '2026-12-01T10:00:00.000Z', text: 'Skapad' }] });
  const local = order({ pickupTime: '11:00', updatedAt: '2026-12-02T09:00:00.000Z', history: [...base.history, { ts: '2026-12-02T09:00:00.000Z', text: 'Ändrad' }] });
  const remote = order({ pickupTime: '14:00', updatedAt: '2026-12-02T12:00:00.000Z', history: [...base.history, { ts: '2026-12-02T12:00:00.000Z', text: 'Ändrad' }] });
  const m = K.merge('order', base, local, remote);
  assert.equal(m.pickupTime, '14:00');
  assert.deepEqual(m.history.map((h) => h.ts), ['2026-12-01T10:00:00.000Z', '2026-12-02T09:00:00.000Z', '2026-12-02T12:00:00.000Z']);
  assert.equal(K.merge('order', base, remote, local).pickupTime, '14:00');
});

test('merge: makulering som tar bort fält följer med, och utan bas vinner den senast ändrade', () => {
  const base = order({ status: 'utlamnad', payment: 'betald', paidAt: 'x', receiptId: 'r1', receiptNr: 1, deliveredAt: 'x' });
  const voided = JSON.parse(JSON.stringify(base)); Object.assign(voided, { status: 'bekraftad', payment: 'obetald' });
  delete voided.paidAt; delete voided.receiptId; delete voided.receiptNr; delete voided.deliveredAt;
  const other = order({ ...base, internalNote: 'Ring först' });
  const m = K.merge('order', base, voided, other);
  assert.equal(m.payment, 'obetald'); assert.equal(m.status, 'bekraftad'); assert.equal(m.internalNote, 'Ring först');
  assert.ok(!('receiptId' in m)); assert.ok(!('paidAt' in m));
  const a = order({ note: 'A', updatedAt: '2026-12-03T10:00:00.000Z' }); const b = order({ note: 'B', updatedAt: '2026-12-02T10:00:00.000Z' });
  assert.equal(K.merge('order', undefined, a, b).note, 'A'); assert.equal(K.merge('order', undefined, b, a).note, 'A');
});

test('merge: makulerat kvitto förblir makulerat, borttaget mot ändrat behåller det ändrade utom för kvitton, ordning', () => {
  const ok = receipt({ mailed: [{ to: 'a@example.com', at: '2026-12-05T11:00:00.000Z' }] });
  const voided = receipt({ status: 'makulerad', voided: { ts: '2026-12-05T12:00:00.000Z', reason: 'felslag' } });
  for (const m of [K.merge('kvitto', undefined, ok, voided), K.merge('kvitto', undefined, voided, ok)]) {
    assert.equal(m.status, 'makulerad'); assert.equal(m.voided.reason, 'felslag'); assert.equal(m.mailed.length, 1);
  }
  assert.deepEqual(K.merge('produkt', product('p1', 'Bulle'), null, product('p1', 'Bulle', { price: 40 })), product('p1', 'Bulle', { price: 40 }));
  assert.deepEqual(K.merge('produkt', product('p1', 'Bulle'), product('p1', 'Bulle', { price: 40 }), null), product('p1', 'Bulle', { price: 40 }));
  assert.equal(K.merge('produkt', product('p1', 'Bulle'), null, null), null);
  // Ett raderat kvitto kommer inte tillbaka, vilken sida som än raderade det.
  assert.equal(K.merge('kvitto', undefined, voided, null), null); assert.equal(K.merge('kvitto', undefined, null, voided), null);
  assert.deepEqual(K.merge('ordning', undefined, ['a', 'x', 'b'], ['b', 'a', 'c']), ['b', 'a', 'c', 'x']);
});

test('put ändrar objektet på plats, och ordningen sorterar listan', () => {
  const state = emptyState({ preorders: [order()], products: [product('p1', 'A'), product('p2', 'B'), product('p3', 'C')] });
  const ref = state.preorders[0];
  K.put(state, 'order|o1', order({ note: 'Ny' }));
  assert.equal(state.preorders[0], ref); assert.equal(ref.note, 'Ny');
  K.put(state, 'ordning|produkter', ['p3', 'okänd', 'p1']);
  assert.deepEqual(state.products.map((p) => p.id), ['p3', 'p1', 'p2']);
  K.put(state, 'install|delade', { swish: '123 456 78 90', pin: '9999', driveKey: 'annan' });
  assert.equal(state.settings.swish, '123 456 78 90'); assert.equal(state.settings.pin, ''); assert.equal(state.settings.driveKey, 'k');
  K.put(state, 'order|o1', null); assert.equal(state.preorders.length, 0);
});

test('kvittonummer per enhet', () => {
  assert.equal(K.receiptNr('', 12), 12); assert.equal(K.receiptNr('A', 3), 'A3');
  const rs = [{ nr: 1 }, { nr: 14 }, { nr: 'A3' }, { nr: 'A20' }, { nr: 'C7' }];
  assert.equal(K.nextNr(rs, ''), 15); assert.equal(K.nextNr(rs, 'A'), 21); assert.equal(K.nextNr(rs, 'C'), 8); assert.equal(K.nextNr(rs, 'D'), 1);
  assert.equal(K.nextB({ nextPreorderNr: 3, preorders: [{ nr: 7 }, { nr: 2 }] }), 8);
});

test('synk: första enheten lägger upp allt, den andra hämtar och får egen kvittoserie', () => {
  const g = google();
  const ipad = device(g, 'ipad', emptyState({
    categories: [{ id: 'c1', name: 'Bullar', color: 'pink', image: null }], products: [product('p1', 'Kanelbulle'), product('p2', 'Kardemummabulle')],
    preorders: [order({ id: 'o1', nr: 1 }), order({ id: 'o2', nr: 2, name: 'Bo Prov' })], receipts: [receipt()], nextPreorderNr: 3, nextReceiptNr: 2,
    closings: [{ id: 'x', day: '2026-12-05', float: 500, counted: 530, expected: 530, diff: 0, note: '' }], codes: [{ id: 'k1', code: 'JUL', type: 'procent', value: 10, active: true }],
    settings: settings({ swish: '123 456 78 90', pin: '1234' })
  }));
  const peek = g.post({ action: 'synk', titta: true, enhet: 'ipad' });
  assert.equal(peek.seq, 0); assert.deepEqual(peek.antal, {}); assert.equal(peek.enheter, 0);
  ipad.sync();
  assert.equal(ipad.S.serie, ''); assert.ok(ipad.idle());
  assert.deepEqual(ipad.S.poolB, [3, 4, 5]);
  const peek2 = g.post({ action: 'synk', titta: true, enhet: 'telefon' });
  assert.deepEqual(peek2.antal, { order: 2, kvitto: 1, avslut: 1, produkt: 2, kategori: 1, kod: 1, install: 1, ordning: 2 });
  assert.equal(peek2.enheter, 1);   // att titta registrerar inte enheten

  // Den andra enheten har bara exempelsortimentet. Det försvinner och ersätts av den delade kassan.
  const tel = device(g, 'telefon', emptyState({ products: [product('seed1', 'Exempel')], settings: settings({ swish: '', pin: '', driveKey: 'k' }), nextPreorderNr: 40 }));
  tel.sync({ pull: true });
  assert.equal(tel.calls, 1, 'enheten som går med ska inte ha något eget att skicka');
  assert.equal(tel.S.serie, 'A');
  assert.deepEqual(tel.state.products.map((p) => p.id), ['p1', 'p2']);
  assert.deepEqual(tel.state.preorders.map((o) => o.nr), [1, 2]);
  assert.equal(tel.state.receipts.length, 1); assert.equal(tel.state.closings[0].day, '2026-12-05'); assert.equal(tel.state.codes[0].code, 'JUL');
  assert.equal(tel.state.settings.swish, '123 456 78 90'); assert.equal(tel.state.settings.pin, '');   // PIN delas inte
  assert.deepEqual(tel.S.poolB, [6, 7, 8]);   // enhetens egna gamla räknare påverkar inte numren
  assert.ok(tel.idle()); ipad.sync(); assert.ok(ipad.idle());
  assert.equal(K.receiptNr(tel.S.serie, K.nextNr(tel.state.receipts, tel.S.serie)), 'A1');
  assert.equal(g.locks(), 0);
});

test('synk: ändringar går åt båda håll, och inget skickas när inget har hänt', () => {
  const g = google();
  const a = device(g, 'a', emptyState({ preorders: [order()], products: [product('p1', 'Bulle')], nextPreorderNr: 2 })); a.sync();
  const b = device(g, 'b'); b.sync({ pull: true });
  // B tar emot en ny beställning med nummer ur sin reserv, A säljer.
  const nr = b.S.poolB.shift();
  b.state.preorders.push(order({ id: 'o2', nr, name: 'Cia Test' })); b.sync();
  a.state.receipts.push(receipt({ id: 'r1', nr: 1 })); a.state.nextReceiptNr = 2;
  const res = a.sync();
  assert.ok(res.changed.includes('order|o2'));
  assert.deepEqual(a.state.preorders.map((o) => o.nr), [1, nr]);
  b.sync(); assert.equal(b.state.receipts[0].nr, 1);
  assert.ok(a.idle() && b.idle());
  assert.equal(new Set([...a.S.poolB, ...b.S.poolB, 1, nr]).size, a.S.poolB.length + b.S.poolB.length + 2);   // inga dubbla nummer
  // Snabb väg: filen läses eller skrivs inte när inget har hänt.
  const f = sharedFile(g); const writes = f.writes; const before = a.calls;
  a.sync(); b.sync();
  assert.equal(f.writes, writes); assert.equal(a.calls, before + 1);
  // Borttagning och ändrad ordning följer med.
  a.state.products.push(product('p2', 'Kaka'), product('p3', 'Te')); a.sync(); b.sync();
  b.state.products.reverse(); b.state.preorders = b.state.preorders.filter((o) => o.id !== 'o2'); b.sync(); a.sync();
  assert.deepEqual(a.state.products.map((p) => p.id), ['p3', 'p2', 'p1']);
  assert.deepEqual(a.state.preorders.map((o) => o.id), ['o1']);
  assert.ok(a.idle() && b.idle());
});

test('synk: två enheter ändrar samma beställning, ingen ändring går förlorad', () => {
  const g = google();
  const a = device(g, 'a', emptyState({ preorders: [order()], nextPreorderNr: 2 })); a.sync();
  const b = device(g, 'b'); b.sync({ pull: true });
  const ref = a.state.preorders[0];
  // B skriver en anteckning. A tar betalt innan den hunnit synka.
  Object.assign(b.state.preorders[0], { internalNote: 'Kunden ringer först', updatedAt: '2026-12-06T09:00:00.000Z' }); O.log(b.state.preorders[0], 'Ändrad', new Date('2026-12-06T09:00:00Z'));
  Object.assign(ref, { status: 'utlamnad', payment: 'betald', paidAt: '2026-12-06T09:05:00.000Z', deliveredAt: '2026-12-06T09:05:00.000Z', updatedAt: '2026-12-06T09:05:00.000Z', receiptId: 'r5', receiptNr: 5 }); O.log(ref, 'Betald med Swish, kvitto #5', new Date('2026-12-06T09:05:00Z'));
  b.sync();
  const res = a.sync();
  assert.deepEqual(res.conflicts, ['order|o1']);
  assert.equal(a.state.preorders[0], ref);   // samma objekt, ändrat på plats
  assert.equal(ref.internalNote, 'Kunden ringer först'); assert.equal(ref.payment, 'betald'); assert.equal(ref.receiptNr, 5);
  assert.deepEqual(ref.history.map((h) => h.text), ['Ändrad', 'Betald med Swish, kvitto #5']);
  b.sync();
  assert.deepEqual(b.state.preorders[0], ref);
  assert.ok(a.idle() && b.idle());
});

test('synk: dagsavslut för samma dag och inställningar slås ihop', () => {
  const g = google();
  const a = device(g, 'a'); a.sync();
  const b = device(g, 'b'); b.sync({ pull: true });
  a.state.closings.push({ id: 'ca', day: '2026-12-06', savedAt: '2026-12-06T16:00:00.000Z', float: 500, counted: 900, note: 'A' });
  b.state.closings.push({ id: 'cb', day: '2026-12-06', savedAt: '2026-12-06T17:00:00.000Z', float: 500, counted: 950, note: 'B' });
  a.state.settings.kvittoText = 'Välkommen åter!'; b.state.settings.swish = '070 000 00 00';
  a.sync(); b.sync(); a.sync();
  assert.equal(a.state.closings.length, 1); assert.equal(b.state.closings.length, 1);
  assert.equal(a.state.closings[0].note, 'B'); assert.deepEqual(a.state.closings, b.state.closings);   // den senast sparade
  for (const d of [a, b]) { assert.equal(d.state.settings.kvittoText, 'Välkommen åter!'); assert.equal(d.state.settings.swish, '070 000 00 00'); }
  assert.ok(a.idle() && b.idle());
});

test('synk: många poster skickas i flera omgångar, och ordningen hamnar rätt hos den andra', () => {
  const g = google();
  const long = 'x'.repeat(4000);
  const products = Array.from({ length: 400 }, (_, i) => product('p' + i, 'Produkt ' + i, { text: long }));
  const a = device(g, 'a', emptyState({ products })); a.sync();
  assert.ok(a.calls > 1, 'borde ha delats upp');
  const b = device(g, 'b'); b.sync({ pull: true });
  assert.deepEqual(b.state.products.map((p) => p.id), products.map((p) => p.id));
  // A lägger till fler. B hinner synka mitt i och får inte skicka en halvfärdig ordning.
  for (let i = 400; i < 800; i++) a.state.products.unshift(product('p' + i, 'Produkt ' + i, { text: long }));
  const { body, sent } = K.request(a.state, a.S); K.absorb(a.state, a.S, sent, g.post(body), { now: NOW });
  b.sync(); assert.ok(b.idle(), 'B ska inte ha något eget att skicka');
  a.sync(); b.sync(); a.sync();
  assert.deepEqual(b.state.products.map((p) => p.id), a.state.products.map((p) => p.id));
  assert.equal(a.state.products[0].id, 'p799');
  assert.ok(a.idle() && b.idle());
});

test('synk: fel nyckel, enhet från en gammal delad kassa och trasig fil', () => {
  const g = google('hemlig');
  assert.equal(g.fns.doPost({ postData: { contents: JSON.stringify({ key: 'fel', action: 'synk', enhet: 'a', poster: [] }) } }).error, 'Fel nyckel');
  assert.equal(g.post({ action: 'synk', poster: [] }).error, 'Enheten saknar id');
  const a = device(g, 'a', emptyState({ preorders: [order()] })); a.sync();
  // Filen läggs i papperskorgen: delningen börjar om, och enheten får veta det i stället för att skriva in sitt i den nya.
  sharedFile(g).trashed = true;
  a.state.preorders[0].note = 'Ändrad efteråt';
  const res = a.sync();
  assert.equal(res.reset, true);
  assert.deepEqual(JSON.parse(sharedFile(g).content).poster, {});
  // En fil som inte går att läsa skrivs aldrig över.
  sharedFile(g).content = '{ trasig';
  const r = g.post({ action: 'synk', enhet: 'b', sedan: 0, poster: [['order|o9', 0, order({ id: 'o9' })]] });
  assert.equal(r.ok, false); assert.equal(sharedFile(g).content, '{ trasig'); assert.equal(g.locks(), 0);
});

test('synk: nekad ändring som inte kom med i svaret hämtas om från början', () => {
  const state = emptyState({ preorders: [order({ note: 'Min' })] });
  const S = Object.assign(K.fresh('a'), { on: true, db: 'db1', serie: '', seq: 9, poolB: [1, 2, 3] });
  S.poster['order|o1'] = [4, K.hash(order())];
  const { sent } = K.request(state, S);
  K.absorb(state, S, sent, { ok: true, db: 'db1', seq: 9, poster: [], klara: [], nej: ['order|o1'], nyaB: [] }, { now: NOW });
  assert.equal(S.seq, 0);
});

// Slumpade ändringar på tre enheter med slumpad synkordning. Till slut ska alla ha exakt samma kassa,
// ingen ska ha något kvar att skicka, och inga nummer får vara dubbla.
test('synk: slumpade ändringar på tre enheter möts i samma kassa', () => {
  for (let seed = 1; seed <= 24; seed++) {
    let x = seed * 2654435761 >>> 0;
    const rnd = (n) => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n; };
    const pick = (a) => a[rnd(a.length)];
    const g = google();
    const first = device(g, 'a', emptyState({ products: [product('p1', 'Bulle'), product('p2', 'Kaka')], categories: [{ id: 'c1', name: 'Bröd' }], preorders: [order()], nextPreorderNr: 2 }));
    first.sync();
    const devs = [first, device(g, 'b'), device(g, 'c')];
    devs[1].sync({ pull: true }); devs[2].sync({ pull: true });
    let clock = Date.parse('2026-12-06T08:00:00Z'); let uid = 0;
    const tick = () => new Date(clock += 60000).toISOString();
    for (let step = 0; step < 300; step++) {
      const d = pick(devs); const st = d.state; const op = rnd(12);
      if (op === 0 && d.S.poolB.length) st.preorders.push(order({ id: 'o' + seed + '-' + (++uid), nr: d.S.poolB.shift(), name: 'Kund ' + uid, created: tick(), updatedAt: tick() }));
      else if (op === 1 && st.preorders.length) { const o = pick(st.preorders); o.note = 'Anteckning ' + step; o.updatedAt = tick(); O.log(o, 'Ändrad', new Date(clock)); }
      else if (op === 2 && st.preorders.length) { const o = pick(st.preorders); o.pickupTime = pick(['09:00', '12:00', '15:30']); o.icsSeq += 1; o.updatedAt = tick(); }
      else if (op === 3 && st.preorders.length) {
        const o = pick(st.preorders);
        if (O.canPay(o)) pay(d, o, 'r' + seed + '-' + (++uid), tick());
      }
      else if (op === 4 && st.receipts.length) { const r = pick(st.receipts); if (r.status === 'ok') voidIt(d, r, tick()); }
      else if (op === 5) st.products.push(product('p' + seed + '-' + (++uid), 'Produkt ' + uid));
      else if (op === 6 && st.products.length) pick(st.products).price = 20 + rnd(40);
      else if (op === 7 && st.products.length > 1) { const i = rnd(st.products.length - 1); [st.products[i], st.products[i + 1]] = [st.products[i + 1], st.products[i]]; }
      else if (op === 8 && st.products.length > 2) st.products.splice(rnd(st.products.length), 1);
      else if (op === 9) st.settings.kvittoText = 'Tack ' + step;
      else if (op === 10 && st.preorders.length > 3) st.preorders.splice(rnd(st.preorders.length), 1);
      else if (op === 11) { const day = '2026-12-0' + (1 + rnd(5)); let c = st.closings.find((q) => q.day === day); if (!c) { c = { id: 'c' + (++uid), day }; st.closings.push(c); } Object.assign(c, { savedAt: tick(), counted: rnd(900) }); }
      if (rnd(3) === 0) pick(devs).sync();
    }
    for (let i = 0; i < 4; i++) devs.forEach((d) => d.sync());
    for (const d of devs) { assert.ok(d.idle(), `enhet har ändringar kvar (frö ${seed})`); assert.deepEqual(view(d), view(devs[0]), `enheterna skiljer sig (frö ${seed})`); }
    const nrs = devs[0].state.receipts.map((r) => String(r.nr)); assert.equal(new Set(nrs).size, nrs.length, 'dubbla kvittonummer');
    const bs = devs[0].state.preorders.map((o) => o.nr); assert.equal(new Set(bs).size, bs.length, 'dubbla beställningsnummer');
    // En betald beställning pekar aldrig på ett makulerat kvitto.
    const byId = new Map(devs[0].state.receipts.map((r) => [r.id, r]));
    for (const o of devs[0].state.preorders) if (o.payment === 'betald' && byId.has(o.receiptId)) assert.equal(byId.get(o.receiptId).status, 'ok', `B${o.nr} är betald med ett makulerat kvitto (frö ${seed})`);
    const before = devs.map((d) => d.calls); devs.forEach((d) => d.sync());
    assert.deepEqual(devs.map((d) => d.calls - 1), before, 'en synk i vila ska vara ett enda anrop');
    assert.equal(g.locks(), 0);
  }
});

test('hash bryr sig inte om fältens ordning, och okända delade inställningar följer med orörda', () => {
  assert.equal(K.hash({ a: 1, b: [1, 2], c: { x: 1 } }), K.hash({ c: { x: 1 }, b: [1, 2], a: 1 }));
  assert.notEqual(K.hash({ a: 1 }), K.hash({ a: 2 })); assert.equal(K.hash(null), K.GONE);
  // En nyare kassa har lagt till en delad inställning som den här versionen inte känner till.
  const state = emptyState();
  K.put(state, 'install|delade', { swish: '1', framtid: { x: 1 } });
  assert.equal(state.settings.framtid, undefined); assert.deepEqual(state.meta.delat, { framtid: { x: 1 } });
  assert.deepEqual(K.records(state)['install|delade'].framtid, { x: 1 });
  const S = K.migrate({ v: 0, on: true, enhet: 'a', seq: 44, poster: {}, bas: {} });
  assert.equal(S.seq, 0); assert.equal(S.v, K.VERSION);   // ny version av kassan: allt hämtas en gång till
});

test('merge: betalningen hålls ihop och tas från en sida', () => {
  const base = order();
  const paidA = order({ status: 'utlamnad', payment: 'betald', paidAt: '2026-12-06T10:00:00.000Z', deliveredAt: '2026-12-06T10:00:00.000Z', receiptId: 'ra', receiptNr: 'A1', updatedAt: '2026-12-06T10:00:00.000Z' });
  const paidB = order({ status: 'bekraftad', payment: 'betald', paidAt: '2026-12-06T10:01:00.000Z', receiptId: 'rb', receiptNr: 5, updatedAt: '2026-12-06T10:01:00.000Z' });
  // Betald på två enheter: den senaste gäller rakt av, och kassan får veta vilket kvitto som blev över.
  const info = {}; const m = K.merge('order', base, paidA, paidB, info);
  assert.equal(m.receiptId, 'rb'); assert.equal(m.receiptNr, 5); assert.equal(m.status, 'bekraftad'); assert.ok(!('deliveredAt' in m));
  assert.deepEqual(info.double, { keep: 5, extra: 'A1' });
  const info2 = {}; assert.deepEqual(K.merge('order', base, paidB, paidA, info2), m); assert.deepEqual(info2.double, { keep: 5, extra: 'A1' });
  // Avbokad här, betald där: betalningen vinner även om avbokningen är senare.
  const cancelled = order({ status: 'avbokad', updatedAt: '2026-12-06T11:00:00.000Z' });
  const c = K.merge('order', base, cancelled, paidA, {});
  assert.equal(c.payment, 'betald'); assert.equal(c.status, 'utlamnad'); assert.equal(c.receiptId, 'ra');
  // Makulerad här, utlämnad där: en sida gäller helt, aldrig hälften av varje.
  const wasPaid = order({ status: 'bekraftad', payment: 'betald', paidAt: 'x', receiptId: 'r1', receiptNr: 1 });
  const voided = order({ updatedAt: '2026-12-06T12:00:00.000Z' });
  const delivered = order({ ...wasPaid, status: 'utlamnad', deliveredAt: '2026-12-06T11:30:00.000Z', updatedAt: '2026-12-06T11:30:00.000Z' });
  const v = K.merge('order', wasPaid, voided, delivered, {});
  assert.equal(v.payment, 'obetald'); assert.equal(v.status, 'bekraftad'); assert.ok(!('receiptId' in v) && !('deliveredAt' in v) && !('paidAt' in v));
});

test('repair: en beställning som pekar på ett makulerat kvitto blir obetald, lika på alla enheter', () => {
  const state = emptyState({
    receipts: [receipt({ id: 'r1', nr: 'A1', status: 'makulerad', voided: { ts: '2026-12-06T12:00:00.000Z', reason: 'fel' } }), receipt({ id: 'r2', nr: 2 })],
    preorders: [order({ id: 'o1', status: 'utlamnad', payment: 'betald', paidAt: 'x', deliveredAt: 'x', receiptId: 'r1', receiptNr: 'A1' }), order({ id: 'o2', nr: 2, status: 'utlamnad', payment: 'betald', receiptId: 'r2', receiptNr: 2 })]
  });
  assert.deepEqual(K.repair(state), ['order|o1']);
  const o = state.preorders[0];
  assert.equal(o.payment, 'obetald'); assert.equal(o.status, 'bekraftad'); assert.ok(!('receiptId' in o) && !('deliveredAt' in o));
  assert.equal(o.updatedAt, '2026-12-06T12:00:00.000Z'); assert.equal(o.history[o.history.length - 1].text, 'Kvitto #A1 makulerat, obetald igen');
  assert.equal(state.preorders[1].payment, 'betald');
  assert.deepEqual(K.repair(state), []);   // andra gången finns inget att rätta
});

test('nummer: reserven ger aldrig ett nummer som en beställning redan har', () => {
  const state = emptyState({ preorders: [order({ nr: 3 })] });
  const S = Object.assign(K.fresh('a'), { on: true, poolB: [3, 4, 5] });   // en annan flik hann ta nummer 3
  assert.equal(K.takeB(state, S), 4); assert.deepEqual(S.poolB, [5]);
  S.poolB = []; assert.equal(K.takeB(state, S), null);
  // Ett svar med en beställning som har ett nummer ur reserven: numret tas ur reserven.
  const S2 = Object.assign(K.fresh('b'), { on: true, db: 'db1', poolB: [7, 8, 9] });
  K.absorb(emptyState(), S2, {}, { ok: true, db: 'db1', seq: 3, poster: [['order|o8', 3, order({ id: 'o8', nr: 8 })]], klara: [], nej: [], nyaB: [8, 10] }, { now: NOW });
  assert.deepEqual(S2.poolB, [7, 9, 10]);
});

test('synk: ordningen blir densamma på alla enheter när en flyttar och en annan lägger till', () => {
  const g = google();
  const a = device(g, 'a', emptyState({ products: [product('p1', 'A'), product('p2', 'B'), product('p3', 'C')] })); a.sync();
  const b = device(g, 'b'); b.sync({ pull: true });
  const c = device(g, 'c'); c.sync({ pull: true });
  a.state.products.unshift(a.state.products.pop());           // A flyttar p3 först
  b.state.products.push(product('p4', 'D'));                   // B lägger till samtidigt
  c.state.products = c.state.products.filter((p) => p.id !== 'p1');   // C tar bort
  b.sync(); a.sync(); c.sync();
  for (let i = 0; i < 3; i++) [a, b, c].forEach((d) => d.sync());
  for (const d of [a, b, c]) { assert.deepEqual(d.state.products.map((p) => p.id), ['p3', 'p2', 'p4']); assert.ok(d.idle()); }
  // Två enheter flyttar olika saker: den vars ändring kommer sist till skriptet gäller, och båda får samma lista.
  a.state.products.reverse(); b.state.products.push(b.state.products.shift());
  a.sync(); b.sync(); a.sync(); c.sync();
  assert.deepEqual(a.state.products.map((p) => p.id), b.state.products.map((p) => p.id));
  assert.deepEqual(c.state.products.map((p) => p.id), b.state.products.map((p) => p.id));
  assert.ok(a.idle() && b.idle() && c.idle());
});

test('synk: kassan på enheten är äldre än synkläget, då raderas inget hos de andra', () => {
  const g = google();
  const a = device(g, 'a', emptyState({ preorders: [order()], products: [product('p1', 'Bulle')], nextPreorderNr: 2 })); a.sync();
  const b = device(g, 'b'); b.sync({ pull: true });
  const saved = JSON.stringify(a.state);                        // det som ligger sparat på A
  b.state.preorders.push(order({ id: 'o2', nr: b.S.poolB.shift(), name: 'Bo' })); b.sync();
  a.state.receipts.push(receipt({ id: 'r1', nr: 1 })); a.sync();   // A får o2 och skickar r1, men kassan hinner inte sparas
  assert.equal(a.state.preorders.length, 2);
  a.state = JSON.parse(saved);                                  // omstart: gammal kassa, nytt synkläge
  K.forget(a.S);                                                // det kassan gör när den ser att kassan är äldre
  const res = a.sync();
  assert.equal(res.blocked, false);
  assert.deepEqual(a.state.preorders.map((o) => o.id), ['o1', 'o2']); assert.equal(a.state.receipts.length, 1);
  b.sync();
  assert.equal(b.state.preorders.length, 2); assert.equal(b.state.receipts.length, 1);
  assert.equal(live(g).filter((k) => k.startsWith('order|') || k.startsWith('kvitto|')).length, 3);
  assert.ok(a.idle() && b.idle()); assert.deepEqual(view(a), view(b));
});

test('synk: en enhet som har tappat det mesta raderar inte hos de andra, men Radera kvitton går fram', () => {
  const g = google();
  const receipts = Array.from({ length: 30 }, (_, i) => receipt({ id: 'r' + i, nr: i + 1 }));
  const a = device(g, 'a', emptyState({ receipts, nextReceiptNr: 31 })); a.sync();
  const b = device(g, 'b'); b.sync({ pull: true });
  a.state.receipts = [];                                        // lagringen tappade kvittona, kassören har inte raderat något
  const res = a.sync();
  assert.equal(res.blocked, true);
  assert.equal(a.state.receipts.length, 30); b.sync(); assert.equal(b.state.receipts.length, 30);
  assert.equal(live(g).filter((k) => k.startsWith('kvitto|')).length, 30);
  // Radera kvitton i kassan säger till (massOk), och då följer raderingen med.
  a.state.receipts = []; a.S.massOk = true;
  const res2 = a.sync(); assert.equal(res2.blocked, false); assert.equal(a.S.massOk, undefined);
  const got = b.sync();
  assert.equal(b.state.receipts.length, 0); assert.equal(got.removed.length, 30); assert.equal(got.removed[0][1].total, 30);
  assert.ok(a.idle() && b.idle());
  // Några få borttagna stoppas aldrig.
  const c = device(g, 'c', emptyState({ products: Array.from({ length: 12 }, (_, i) => product('p' + i, 'P' + i)) }), { nollstall: 'm1' }); c.sync();
  c.state.products.splice(0, 5); assert.equal(c.sync().blocked, false); assert.equal(live(g).filter((k) => k.startsWith('produkt|')).length, 7);
});

test('synk: första delningen tål ett tappat svar, och två enheter kan inte båda dela först', () => {
  const g = google();
  const mk = () => emptyState({ preorders: [order()], products: [product('p1', 'Bulle')], receipts: [receipt()], nextPreorderNr: 2, nextReceiptNr: 2 });
  const a = device(g, 'a', mk(), { forst: true });
  a.sync({ lose: true });                                       // skriptet tog emot allt, svaret kom aldrig fram
  assert.equal(a.S.db, null); assert.equal(a.S.forst, true);
  assert.ok(live(g).includes('order|o1'));
  const res = a.sync();                                         // nästa varv skickar samma sak igen
  assert.equal(res.upptagen, false); assert.equal(a.S.forst, undefined); assert.equal(a.S.serie, '');
  assert.equal(a.state.preorders.length, 1); assert.equal(a.state.receipts.length, 1); assert.ok(a.idle());
  assert.equal(live(g).filter((k) => k.startsWith('order|')).length, 1);
  // B såg också en tom delad kassa och tror att den delar först. Den får nej och rör varken sin egen kassa eller den delade.
  const b = device(g, 'b', emptyState({ preorders: [order({ id: 'ob', nr: 1, name: 'B egen' })], products: [product('pb', 'B-bulle')] }), { forst: true });
  const rb = b.sync();
  assert.equal(rb.upptagen, true); assert.equal(b.S.on, false);
  assert.deepEqual(b.state.preorders.map((o) => o.id), ['ob']);
  assert.ok(!live(g).includes('order|ob')); assert.equal(JSON.parse(sharedFile(g).content).enheter.b, undefined);
  assert.equal(g.locks(), 0);
});

test('synk: Börja om tål ett tappat svar, och de andra får veta att kassan är en annan', () => {
  const g = google();
  const a = device(g, 'a', emptyState({ preorders: [order()], nextPreorderNr: 2 })); a.sync();
  const b = device(g, 'b'); b.sync({ pull: true });
  b.state.preorders.push(order({ id: 'o2', nr: b.S.poolB.shift() }));
  const state = b.state; const again = device(g, 'b', state, { nollstall: 'm1' }); again.S.serie = b.S.serie;
  again.sync({ lose: true });
  assert.equal(again.S.nollstall, 'm1');
  again.sync();
  assert.equal(again.S.nollstall, undefined); assert.ok(again.idle());
  assert.deepEqual(live(g).filter((k) => k.startsWith('order|')).sort(), ['order|o1', 'order|o2']);
  assert.equal(a.sync().reset, true);
  K.off(a.S); assert.equal(a.S.on, false); assert.ok(a.S.sist && a.S.sist !== again.S.db);   // A minns den gamla kassan, inte den nya
});

test('synk: en enhet som har delat kassan förut går med igen utan att något ersätts', () => {
  const g = google();
  const a = device(g, 'a', emptyState({ preorders: [order(), order({ id: 'o2', nr: 2 })], products: [product('p1', 'Bulle')], nextPreorderNr: 3 })); a.sync();
  const b = device(g, 'b'); b.sync({ pull: true });
  const db = b.S.db;
  K.off(b.S); assert.equal(b.S.sist, db); assert.equal(b.S.serie, 'A'); assert.equal(b.S.on, false);
  // Medan B är avstängd: B säljer, A ändrar ett pris och tar bort en beställning.
  b.state.receipts.push(receipt({ id: 'rb', nr: 'A1' })); b.state.nextReceiptNr = 2;
  a.state.products[0].price = 42; a.state.preorders = a.state.preorders.filter((o) => o.id !== 'o2'); a.sync();
  // B slår på igen. Samma delade kassa som förut (sist), alltså hämta och behåll det egna.
  assert.equal(g.post({ action: 'synk', titta: true, enhet: 'b' }).db, db);
  b.S = Object.assign(K.fresh(b.S.enhet, b.S.serie), { on: true }); K.forget(b.S);
  b.sync();
  assert.equal(b.S.serie, 'A'); assert.equal(b.S.resync, undefined);
  assert.equal(b.state.products[0].price, 42); assert.deepEqual(b.state.preorders.map((o) => o.id), ['o1']);
  assert.equal(b.state.receipts.length, 1);
  a.sync(); assert.equal(a.state.receipts[0].nr, 'A1');
  assert.ok(a.idle() && b.idle()); assert.deepEqual(view(a), view(b));
});

test('synk: samma beställning betalas på två enheter, och makulering mot utlämning', () => {
  const g = google();
  const a = device(g, 'a', emptyState({ preorders: [order(), order({ id: 'o2', nr: 2 })], nextPreorderNr: 3 })); a.sync();
  const b = device(g, 'b'); b.sync({ pull: true });
  pay(a, a.state.preorders[0], 'ra', '2026-12-06T10:00:00.000Z');
  pay(b, b.state.preorders[0], 'rb', '2026-12-06T10:01:00.000Z');
  a.sync();
  const res = b.sync();
  assert.deepEqual(res.doubles, [{ k: 'order|o1', nr: 1, keep: 'A1', extra: 1 }]);
  a.sync(); b.sync();
  assert.equal(a.state.preorders[0].receiptId, 'rb'); assert.equal(a.state.receipts.length, 2);
  assert.deepEqual(view(a), view(b)); assert.ok(a.idle() && b.idle());
  // o2 betalas på A. Sedan makulerar A kvittot medan B, som inte hunnit få makuleringen, ändrar utlämningen.
  pay(a, a.state.preorders[1], 'r2', '2026-12-06T11:00:00.000Z'); a.sync(); b.sync();
  voidIt(a, a.state.receipts.find((r) => r.id === 'r2'), '2026-12-06T11:10:00.000Z');
  const ob = b.state.preorders[1]; Object.assign(ob, { status: 'bekraftad', updatedAt: '2026-12-06T11:20:00.000Z' }); delete ob.deliveredAt;
  a.sync(); b.sync(); a.sync(); b.sync();
  for (const d of [a, b]) {
    const o = d.state.preorders[1];
    assert.equal(o.payment, 'obetald'); assert.equal(o.status, 'bekraftad'); assert.ok(!('receiptId' in o));
    assert.equal(d.state.receipts.find((r) => r.id === 'r2').status, 'makulerad');
  }
  assert.deepEqual(view(a), view(b)); assert.ok(a.idle() && b.idle());
});

test('skriptet: en delad kassa som blivit för stor sparas inte halvt', () => {
  const g = google();
  const a = device(g, 'a', emptyState({ preorders: [order()] })); a.sync();
  const before = sharedFile(g).content;
  const r = g.post({ action: 'synk', enhet: 'a', db: a.S.db, serie: '', sedan: a.S.seq, poster: [['order|stor', 0, order({ id: 'stor', note: 'x'.repeat(6100000) })]] });
  assert.equal(r.ok, false); assert.match(r.error, /full/);
  assert.equal(sharedFile(g).content, before); assert.equal(g.locks(), 0);
  assert.equal(a.sync().reset, false); assert.ok(a.idle());   // delningen fungerar som förut efteråt
});

test('synk: betalning, makulering och avbokning medan delningen var avstängd följer med när enheten går med igen', () => {
  const g = google();
  const a = device(g, 'a', emptyState({ preorders: [order(), order({ id: 'o2', nr: 2 }), order({ id: 'o3', nr: 3 }), order({ id: 'o4', nr: 4 })], receipts: [receipt()], nextPreorderNr: 5, nextReceiptNr: 2 })); a.sync();
  const b = device(g, 'b'); b.sync({ pull: true });
  K.off(b.S);
  const po = (d, id) => d.state.preorders.find((o) => o.id === id);
  // B, avstängd: tar betalt för o1, makulerar kvitto 1, avbokar o2 och tar betalt för o4.
  pay(b, po(b, 'o1'), 'rb1', '2026-12-06T09:00:00.000Z');
  voidIt(b, b.state.receipts.find((r) => r.id === 'r1'), '2026-12-06T09:05:00.000Z');
  Object.assign(po(b, 'o2'), { status: 'avbokad', updatedAt: '2026-12-06T09:10:00.000Z' });
  pay(b, po(b, 'o4'), 'rb4', '2026-12-06T09:20:00.000Z');
  // A under tiden: ny anteckning på o3, och tar också betalt för o4, tidigare än B.
  Object.assign(po(a, 'o3'), { note: 'Glutenfri', updatedAt: '2026-12-06T08:00:00.000Z' });
  pay(a, po(a, 'o4'), 'ra4', '2026-12-06T08:30:00.000Z'); a.sync();
  const res = rejoin(b);
  assert.equal(po(b, 'o1').payment, 'betald'); assert.equal(po(b, 'o1').receiptId, 'rb1');
  assert.equal(b.state.receipts.find((r) => r.id === 'r1').status, 'makulerad');
  assert.equal(po(b, 'o2').status, 'avbokad'); assert.equal(po(b, 'o3').note, 'Glutenfri');
  // o4 är betald på båda: det senaste kvittot gäller, och kassan får veta om det andra.
  assert.equal(po(b, 'o4').receiptId, 'rb4'); assert.equal(res.doubles.length, 1);
  assert.deepEqual([res.doubles[0].keep, res.doubles[0].extra], [po(b, 'o4').receiptNr, a.state.receipts.find((r) => r.id === 'ra4').nr]);
  assert.equal(b.state.receipts.length, 4);
  a.sync(); b.sync();
  assert.ok(a.idle() && b.idle()); assert.deepEqual(view(a), view(b));
  assert.equal(po(a, 'o1').receiptId, 'rb1'); assert.equal(po(a, 'o2').status, 'avbokad');
  assert.equal(a.state.receipts.find((r) => r.id === 'r1').status, 'makulerad');
});

test('merge: två olika kvitton på samma beställning, det senast betalda gäller', () => {
  // Den ena sidan har ett gammalt kvitto och en ny anteckning. Den andra har makulerat det kvittot och tagit betalt igen.
  const local = order({ payment: 'betald', receiptId: 'x', receiptNr: 1, paidAt: '2026-12-06T08:00:00.000Z', note: 'Ring först', updatedAt: '2026-12-06T12:00:00.000Z' });
  const remote = order({ payment: 'betald', receiptId: 'y', receiptNr: 2, paidAt: '2026-12-06T10:00:00.000Z', updatedAt: '2026-12-06T10:00:00.000Z' });
  const info = {}; const m = K.merge('order', undefined, local, remote, info);
  assert.equal(m.receiptId, 'y'); assert.equal(m.receiptNr, 2); assert.equal(m.note, 'Ring först');
  assert.deepEqual(info.double, { keep: 2, extra: 1 });
  assert.equal(K.merge('order', undefined, remote, local).receiptId, 'y');
});

test('synk: hela sortimentet kan bytas ut och en kategori med många produkter tas bort', () => {
  const g = google();
  const products = Array.from({ length: 40 }, (_, i) => product('p' + String(i).padStart(2, '0'), 'P' + i, { categoryId: i < 30 ? 'c1' : 'c2' }));
  const a = device(g, 'a', emptyState({ products, categories: [{ id: 'c1', name: 'Bullar' }, { id: 'c2', name: 'Kakor' }], receipts: [receipt()], nextReceiptNr: 2 })); a.sync();
  const b = device(g, 'b'); b.sync({ pull: true });
  // Kategorin Bullar tas bort med sina 30 produkter.
  a.state.products = a.state.products.filter((p) => p.categoryId !== 'c1'); a.state.categories = a.state.categories.filter((c) => c.id !== 'c1');
  assert.equal(a.sync().blocked, false); b.sync();
  assert.equal(b.state.products.length, 10); assert.equal(b.state.categories.length, 1);
  // Importen ersätter hela sortimentet.
  a.state.products = [product('n1', 'Ny bulle', { categoryId: 'n' }), product('n2', 'Ny kaka', { categoryId: 'n' })]; a.state.categories = [{ id: 'n', name: 'Nytt' }];
  assert.equal(a.sync().blocked, false); b.sync();
  assert.deepEqual(b.state.products.map((p) => p.id), ['n1', 'n2']); assert.deepEqual(b.state.categories.map((c) => c.id), ['n']);
  assert.equal(b.state.receipts.length, 1); assert.ok(a.idle() && b.idle()); assert.deepEqual(view(a), view(b));
});

test('synk: Radera kvitton medan ett anrop är på väg går ändå fram', () => {
  const g = google();
  const receipts = Array.from({ length: 30 }, (_, i) => receipt({ id: 'r' + i, nr: i + 1 }));
  const a = device(g, 'a', emptyState({ receipts, nextReceiptNr: 31 })); a.sync();
  const b = device(g, 'b'); b.sync({ pull: true });
  a.sync({ during: (d) => { d.state.receipts = []; d.S.massOk = true; } });   // kassören raderar medan kassan väntar på svar
  assert.equal(a.S.massOk, true); assert.equal(a.state.receipts.length, 0);
  const res = a.sync();
  assert.equal(res.blocked, false); assert.equal(a.S.massOk, undefined); assert.equal(a.state.receipts.length, 0);
  b.sync(); assert.equal(b.state.receipts.length, 0);
  assert.equal(live(g).filter((k) => k.startsWith('kvitto|')).length, 0);
});

test('synk: ett raderat kvitto kommer inte tillbaka när en annan enhet hade ändrat det', () => {
  const g = google();
  const receipts = Array.from({ length: 12 }, (_, i) => receipt({ id: 'r' + i, nr: i + 1 }));
  const a = device(g, 'a', emptyState({ receipts, nextReceiptNr: 13 })); a.sync();
  const b = device(g, 'b'); b.sync({ pull: true });
  a.state.receipts = []; a.state.nextReceiptNr = 1; a.S.massOk = true; a.sync();   // Radera kvitton på A
  voidIt(b, b.state.receipts[3], '2026-12-06T09:00:00.000Z');                       // B makulerar ett av dem utan att veta om det
  const res = b.sync();
  assert.equal(b.state.receipts.length, 0); assert.equal(res.removed.length, 12);
  a.sync(); assert.equal(a.state.receipts.length, 0);
  assert.equal(live(g).filter((k) => k.startsWith('kvitto|')).length, 0); assert.ok(a.idle() && b.idle());
});

test('synk: Börja om som skickas två gånger tömmer inte det en annan enhet har hunnit lägga till', () => {
  const g = google();
  const first = device(g, 'a', emptyState({ preorders: [order()], nextPreorderNr: 2 })); first.sync();
  const a = device(g, 'a', first.state, { nollstall: 'märke-1' });
  a.sync({ lose: true });                                       // skriptet började om, svaret kom aldrig fram
  const b = device(g, 'b'); b.sync({ pull: true });             // B går med i den nya delade kassan
  b.state.preorders.push(order({ id: 'o2', nr: b.S.poolB.shift(), name: 'B ny' })); b.sync();
  const res = a.sync();                                         // A skickar samma Börja om igen
  assert.equal(res.reset, false); assert.equal(a.S.nollstall, undefined);
  assert.deepEqual(a.state.preorders.map((o) => o.id).sort(), ['o1', 'o2']);
  assert.equal(b.sync().reset, false); assert.ok(live(g).includes('order|o2'));
  assert.ok(a.idle() && b.idle()); assert.deepEqual(view(a), view(b));
  // Ett nytt Börja om har ett nytt märke, och då töms den delade kassan.
  const again = device(g, 'a', a.state, { nollstall: 'märke-2' }); again.sync();
  assert.equal(b.sync().reset, true);
});

test('nummer: beställningar som fått samma nummer medan delningen var avstängd får nya', () => {
  const g = google();
  const a = device(g, 'a', emptyState({ preorders: [order()], nextPreorderNr: 2 })); a.sync();
  const b = device(g, 'b'); b.sync({ pull: true });
  K.off(b.S);
  // B är avstängd och räknar själv: B2 till B9. A tar under tiden emot fem beställningar med nummer från skriptet.
  for (let i = 0; i < 8; i++) b.state.preorders.push(order({ id: 'b' + i, nr: 2 + i, name: 'B' + i, created: `2026-12-06T10:0${i}:00.000Z` }));
  b.state.nextPreorderNr = 10;
  for (let i = 0; i < 5; i++) { if (!a.S.poolB.length) a.sync(); a.state.preorders.push(order({ id: 'a' + i, nr: K.takeB(a.state, a.S), name: 'A' + i })); }
  a.sync();
  const before = Object.fromEntries(a.state.preorders.map((o) => [o.id, o.nr]));
  const clash = b.state.preorders.filter((o) => o.id.startsWith('b') && Object.values(before).includes(o.nr)).length;
  assert.ok(clash > K.POOL, 'testet behöver fler krockar än reserven räcker till');
  const res = rejoin(b);
  assert.equal(res.renumbered.length, clash); assert.equal(b.S.resync, undefined);
  a.sync(); b.sync();
  const nrs = a.state.preorders.map((o) => o.nr);
  assert.equal(nrs.length, 14); assert.equal(new Set(nrs).size, 14);
  for (const o of a.state.preorders) if (before[o.id]) assert.equal(o.nr, before[o.id]);   // de som redan delades behöll sina nummer
  assert.ok(a.idle() && b.idle()); assert.deepEqual(view(a), view(b));
  // Två som skriptet redan har sett: den som skapades först behåller numret.
  const st = emptyState({ preorders: [order({ id: 'x', nr: 5, created: '2026-12-02T10:00:00.000Z' }), order({ id: 'y', nr: 5, created: '2026-12-01T10:00:00.000Z' })] });
  const S = Object.assign(K.fresh('z'), { poster: { 'order|x': [1, 'h'], 'order|y': [2, 'h'] }, poolB: [5, 9] });
  assert.deepEqual(K.renumber(st, S), { done: [['x', 5, 9]], left: 0 });
  assert.deepEqual(K.renumber(st, S), { done: [], left: 0 });
  st.preorders.push(order({ id: 'w', nr: 9 })); assert.deepEqual(K.renumber(st, S), { done: [], left: 1 });   // reserven är slut
});
