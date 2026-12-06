/* lil'bakery Kassa: flera enheter delar samma kassa.
   Rena funktioner utan DOM och nätverk: vilka poster som ska skickas, hur svaret tas emot och hur två
   versioner av samma post slås ihop. Skriptet i Google håller den gemensamma kopian (action: 'synk').
   I webbläsaren: window.KassaSynk. I Node: require('./synk.js').

   Varje post har en nyckel 'typ|id' och ett löpnummer (seq) från skriptet. Enheten minns för varje post
   löpnumret och en kontrollsumma av det den senast såg (S.poster), och för små poster även själva
   innehållet (S.bas), så att två ändringar av samma post kan slås ihop fält för fält. */
(function (root) {
  'use strict';

  const VERSION = 1;         // höjs när nya posttyper eller delade inställningar tillkommer: då hämtas allt en gång till
  const POOL = 3;            // beställningsnummer som enheten håller i reserv, så att det går att ta emot beställningar utan nät
  const MAX_CHARS = 900000;  // ungefärlig gräns för ett anrop, resten skickas i nästa
  const GONE = '-';          // kontrollsumma för en borttagen post
  const BASE_DAYS = 90;      // avslutade beställningar äldre än så sparas utan bas
  const MASS = 10;           // fler borttagna kvitton, beställningar och dagsavslut än så, och mer än hälften av dem, kräver att kassan sagt till (S.massOk)
  const GUARDED = { kvitto: true, order: true, avslut: true };   // det som inte går att få tillbaka. Produkter och kategorier får bytas ut i klump.
  // Inställningar som delas. PIN, Google Drive och kalendern ställs in på varje enhet.
  // Läggs en ny till här: höj VERSION och flytta värdet från state.meta.delat till inställningarna i kassans migrate.
  const SHARED = ['foretag', 'orgnr', 'adress', 'swish', 'kvittoText', 'epost', 'webb', 'mallBekraftelse', 'mallPaminnelse', 'momsStandard', 'vaxelkassa'];
  // typ → listan i kassans state
  const LISTS = { order: 'preorders', kvitto: 'receipts', avslut: 'closings', produkt: 'products', kategori: 'categories', kod: 'codes' };
  const WITH_BASE = { order: true, produkt: true, kod: true, avslut: true, install: true, ordning: true };
  const UNION = ['history', 'sent', 'mailed'];   // loggar: båda sidors rader behålls
  // Betalningen hålls ihop: fälten tas alltid från samma sida, så att beställningen stämmer med kvittot.
  const PAY = ['status', 'payment', 'paidAt', 'receiptId', 'receiptNr', 'deliveredAt'];
  const KNOWN = (typ) => !!LISTS[typ] || typ === 'install' || typ === 'ordning';
  const ORDER_KEYS = ['ordning|produkter', 'ordning|kategorier'];

  const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const idOf = (typ, x) => (typ === 'avslut' ? x.day : x.id);
  const typeOf = (k) => k.slice(0, k.indexOf('|'));
  const keyId = (k) => k.slice(k.indexOf('|') + 1);
  // Kontrollsumman bryr sig inte om i vilken ordning postens fält står.
  function canon(value) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return JSON.stringify(value);
    let s = '{';
    for (const k of Object.keys(value).sort()) { const v = JSON.stringify(value[k]); if (v !== undefined) s += JSON.stringify(k) + ':' + v + ','; }
    return s + '}';
  }
  function hash(value) {
    if (value === null || value === undefined) return GONE;
    const s = canon(value); let a = 5381; let b = 52711;
    for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = ((a * 33) ^ c) >>> 0; b = ((b * 31) + c) >>> 0; }
    return a.toString(36) + '.' + b.toString(36);
  }

  // ---------- Enhetens synkläge ----------
  function fresh(enhet, serie) { return { v: VERSION, on: false, enhet: enhet || '', serie: serie === undefined ? null : serie, db: null, seq: 0, poster: {}, bas: {}, poolB: [], lastOk: null, lastError: '' }; }
  function migrate(S) {
    const f = fresh(); for (const k of Object.keys(f)) if (S[k] === undefined) S[k] = f[k];
    if (S.v !== VERSION) { S.v = VERSION; S.seq = 0; }   // ny version av kassan: hämta allt en gång till
    return S;
  }
  // Stänger av: enhetens id och kvittoserie behålls, så att numren inte börjar om ifall delningen slås på igen.
  // sist = den delade kassa enheten senast var med i. Slås delningen på igen mot samma kassa behöver inget ersättas.
  function off(S) { const n = fresh(S.enhet, S.serie); const sist = S.db || S.sist; if (sist) n.sist = sist; for (const k of Object.keys(S)) delete S[k]; return Object.assign(S, n); }
  // Enheten glömmer vad den har sett och jämför allt med skriptet på nytt (resync). Skriptets version gäller då,
  // och det som bara finns här skickas upp. Används när det sparade läget inte går att lita på.
  function forget(S) { S.poster = {}; S.bas = {}; S.seq = 0; S.resync = true; return S; }

  // ---------- Ordning på produkter och kategorier ----------
  // Ordningen är en egen post: en lista med id:n. Det som inte står i listan hamnar sist i id-ordning,
  // lika på alla enheter (nya produkter får stigande id:n och hamnar alltså sist i den ordning de skapades).
  function canonIds(ids, order) {
    const pos = new Map((Array.isArray(order) ? order : []).map((x, i) => [x, i]));
    const uniq = [...new Set(ids)];
    return uniq.filter((x) => pos.has(x)).sort((a, b) => pos.get(a) - pos.get(b)).concat(uniq.filter((x) => !pos.has(x)).sort());
  }
  function orderList(list, order) {
    const buckets = new Map(); for (const x of list) { if (!buckets.has(x.id)) buckets.set(x.id, []); buckets.get(x.id).push(x); }
    const out = []; for (const id of canonIds([...buckets.keys()], order)) out.push(...buckets.get(id));
    const moved = out.some((x, i) => x !== list[i]);
    if (moved) list.splice(0, list.length, ...out);
    return moved;
  }
  // Har ordningen ändrats här sedan den senast var i fas med skriptet?
  function orderDirty(ids, S, k) { return !S.poster[k] || !same(ids, canonIds(ids, S.bas[k])); }

  // ---------- Kassans poster ----------
  function records(state) {
    const out = {};
    for (const typ of Object.keys(LISTS)) for (const x of state[LISTS[typ]] || []) { const id = idOf(typ, x); if (id) out[typ + '|' + id] = x; }
    const s = state.settings || {}; const delade = {}; for (const key of SHARED) if (s[key] !== undefined) delade[key] = s[key];
    // Delade inställningar som en nyare version av kassan har lagt till följer med orörda.
    const extra = (state.meta && state.meta.delat) || {}; for (const key of Object.keys(extra)) if (!SHARED.includes(key)) delade[key] = extra[key];
    out['install|delade'] = delade;
    out['ordning|produkter'] = (state.products || []).map((p) => p.id);
    out['ordning|kategorier'] = (state.categories || []).map((c) => c.id);
    return out;
  }
  // Lägger in en post i kassan. Objekt som redan finns ändras på plats, så att öppna rutor ser det nya.
  function put(state, k, data) {
    const typ = typeOf(k); const id = keyId(k);
    if (typ === 'install') {
      if (!data) return null;
      for (const key of Object.keys(data)) {
        if (SHARED.includes(key)) state.settings[key] = clone(data[key]);
        else { state.meta = state.meta || {}; (state.meta.delat = state.meta.delat || {})[key] = clone(data[key]); }
      }
      return null;
    }
    if (typ === 'ordning') {
      const list = id === 'produkter' ? state.products : id === 'kategorier' ? state.categories : null;
      if (list && Array.isArray(data)) orderList(list, data);
      return null;
    }
    const name = LISTS[typ]; if (!name) return null;
    const list = state[name] || (state[name] = []);
    const i = list.findIndex((x) => idOf(typ, x) === id);
    if (data === null || data === undefined) { if (i >= 0) list.splice(i, 1); return null; }
    if (i < 0) { const made = clone(data); list.push(made); return made; }
    const obj = list[i]; for (const key of Object.keys(obj)) delete obj[key];
    return Object.assign(obj, clone(data));
  }
  // Tar bort det som bara finns här, när enheten hämtar en delad kassa som redan finns.
  // Enhetens egen räknare för beställningsnummer börjar om, numren kommer från den delade kassan.
  function prune(state, S) {
    for (const typ of Object.keys(LISTS)) {
      const list = state[LISTS[typ]] || [];
      for (let i = list.length - 1; i >= 0; i--) { const kn = S.poster[typ + '|' + idOf(typ, list[i])]; if (!kn || kn[1] === GONE) list.splice(i, 1); }
    }
    state.nextPreorderNr = 1; state.nextPreorderNr = nextB(state);
  }
  // En beställning som pekar på ett makulerat kvitto är inte betald. Kan uppstå när en borttagen eller gammal
  // version av beställningen kommer tillbaka. Rättas likadant på alla enheter (tiden tas från makuleringen).
  function repair(state) {
    const fixed = []; const byId = new Map((state.receipts || []).map((r) => [r.id, r]));
    for (const o of state.preorders || []) {
      const r = o.receiptId ? byId.get(o.receiptId) : null;
      if (!r || r.status === 'ok' || o.payment !== 'betald') continue;
      const ts = (r.voided && r.voided.ts) || o.updatedAt || ''; const text = `Kvitto #${r.nr} makulerat, obetald igen`;
      o.status = 'bekraftad'; o.payment = 'obetald'; delete o.paidAt; delete o.receiptId; delete o.receiptNr; delete o.deliveredAt;
      o.history = Array.isArray(o.history) ? o.history : [];
      if (!o.history.some((h) => h.text === text)) o.history.push({ ts, text });
      if (String(ts) > String(o.updatedAt || '')) o.updatedAt = ts;
      fixed.push('order|' + o.id);
    }
    return fixed;
  }

  // ---------- Nummer ----------
  // Nästa lediga beställningsnummer så långt den här enheten vet.
  function nextB(state) { let n = Number(state.nextPreorderNr) || 1; for (const o of state.preorders || []) if (Number(o.nr) >= n) n = Number(o.nr) + 1; return n; }
  // Nummer ur reserven som ingen beställning redan har. Tar bort det ur reserven. null = reserven är slut.
  function takeB(state, S) {
    const used = new Set((state.preorders || []).map((o) => Number(o.nr)));
    while (S.poolB.length) { const n = S.poolB.shift(); if (!used.has(Number(n))) return n; }
    return null;
  }
  // Två beställningar med samma nummer. Händer när beställningar har tagits emot medan delningen var avstängd, eller när
  // ett nummer ur reserven hann användas på två håll. Den som skriptet har sett behåller numret, annars den som skapades
  // först. Den andra får ett nytt ur reserven. Kvittot till en betald beställning ändras inte.
  // Ger { done: [id, gammalt nummer, nytt nummer], left: antal som väntar på fler nummer i reserven }.
  function renumber(state, S) {
    const done = []; let left = 0; const byNr = new Map();
    for (const o of state.preorders || []) { const n = Number(o.nr); if (!n) continue; if (!byNr.has(n)) byNr.set(n, []); byNr.get(n).push(o); }
    const unseen = (o) => { const kn = S.poster['order|' + o.id]; return kn && kn[1] !== GONE ? 0 : 1; };
    for (const [n, list] of byNr) {
      if (list.length < 2) continue;
      list.sort((a, b) => unseen(a) - unseen(b) || String(a.created || '').localeCompare(String(b.created || '')) || String(a.id).localeCompare(String(b.id)));
      for (const o of list.slice(1)) {
        const nr = takeB(state, S);
        if (nr === null) { left += 1; continue; }
        o.nr = nr; done.push([o.id, n, nr]);
      }
    }
    return { done, left };
  }
  // Kvittonummer: första enheten har 1, 2, 3 …, övriga en bokstav framför: A1, A2 …
  function receiptNr(serie, n) { return serie ? serie + n : n; }
  function nextNr(receipts, serie) {
    let max = 0; const pre = serie || '';
    for (const r of receipts || []) { const s = String(r.nr); if (!s.startsWith(pre)) continue; const rest = s.slice(pre.length); if (/^\d+$/.test(rest) && Number(rest) > max) max = Number(rest); }
    return max + 1;
  }

  // ---------- Slå ihop ----------
  const stamp = (x) => String((x && (x.updatedAt || x.savedAt)) || '');
  function unionList(a, b) {
    const seen = new Set(); const out = [];
    for (const x of [...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])]) { const j = JSON.stringify(x); if (!seen.has(j)) { seen.add(j); out.push(x); } }
    const t = (x) => String((x && (x.ts || x.at)) || '');
    return out.map((x, i) => ({ x, i })).sort((p, q) => t(p.x).localeCompare(t(q.x)) || p.i - q.i).map((p) => p.x);
  }
  // base = det båda utgick från (saknas ibland), local = den här enheten, remote = skriptets version. null = borttagen.
  // Fält som bara den ena har ändrat tas därifrån. Har båda ändrat samma fält vinner den senast ändrade,
  // och utan tidsstämpel den här enheten. En ändrad post vinner över en borttagen, utom för kvitton.
  // info.double sätts när en beställning har betalats på två enheter: { keep, extra } är kvittonumren.
  function merge(typ, base, local, remote, info) {
    const gone = (x) => x === null || x === undefined;
    // Ett raderat kvitto kommer inte tillbaka. Numren börjar om efter Radera kvitton, och ett gammalt kvitto skulle krocka med ett nytt.
    if (typ === 'kvitto' && (gone(local) || gone(remote))) return null;
    if (gone(local)) return gone(remote) ? null : clone(remote);
    if (gone(remote)) return clone(local);
    if (typ === 'ordning') { if (!Array.isArray(remote)) return clone(local); if (!Array.isArray(local)) return clone(remote); const seen = new Set(remote); return remote.concat(local.filter((x) => !seen.has(x))); }
    if (Array.isArray(local) || Array.isArray(remote) || typeof local !== 'object' || typeof remote !== 'object') return clone(local);
    const b = gone(base) || typeof base !== 'object' ? null : base;
    const localNewer = stamp(local) >= stamp(remote);
    // Kvitton sparas utan bas. Det enda som ändras i dem är makulering och mejllogg, och ett makulerat kvitto ska förbli makulerat.
    const voided = typ === 'kvitto' && !b ? (local.status !== 'ok' ? local : remote.status !== 'ok' ? remote : null) : null;
    // Beställningens betalning tas från en sida. Har båda ändrat den vinner den som har ett nytt kvitto, annars den senaste.
    let paySide = null;
    if (typ === 'order') {
      const changed = (x) => !b || PAY.some((key) => !same(x[key], b[key]));
      const paid = (x) => !!x.receiptId && (!b || x.receiptId !== b.receiptId);
      const lc = changed(local); const rc = changed(remote);
      if (lc && rc) {
        const lp = paid(local); const rp = paid(remote);
        // Två olika kvitton: det senast betalda gäller. Då vinner också en ny betalning över ett kvitto som den andra sidan har makulerat.
        const two = lp && rp && local.receiptId !== remote.receiptId;
        const later = String(local.paidAt || '') >= String(remote.paidAt || '') ? local : remote;
        paySide = lp && !rp ? local : rp && !lp ? remote : two ? later : localNewer ? local : remote;
        if (two && info) info.double = { keep: paySide.receiptNr, extra: (paySide === local ? remote : local).receiptNr };
      } else paySide = lc ? local : remote;
    }
    const keys = []; const seenKey = new Set();
    for (const src of [remote, local]) for (const key of Object.keys(src)) if (!seenKey.has(key)) { seenKey.add(key); keys.push(key); }
    const out = {};
    for (const key of keys) {
      const l = local[key]; const r = remote[key]; let v;
      if (same(l, r)) v = r;
      else if (paySide && PAY.includes(key)) v = paySide[key];
      else if (b && same(l, b[key])) v = r;
      else if (b && same(r, b[key])) v = l;
      else if (UNION.includes(key)) v = unionList(l, r);
      else if (key === 'updatedAt') v = String(l || '') > String(r || '') ? l : r;
      else if (key === 'icsSeq') v = Math.max(Number(l) || 0, Number(r) || 0);
      else if (voided) v = voided[key];
      else v = localNewer ? l : r;
      if (v !== undefined) out[key] = clone(v);
    }
    return out;
  }
  function keepBase(typ, data, now) {
    if (!WITH_BASE[typ] || data === null || data === undefined) return false;
    if (typ !== 'order') return true;
    if (data.status === 'ny' || data.status === 'bekraftad') return true;
    const t = Date.parse(data.updatedAt || data.deliveredAt || data.created || ''); return !Number.isFinite(t) || now - t < BASE_DAYS * 86400000;
  }
  function setKnown(S, k, seq, data, now) {
    S.poster[k] = [seq, hash(data)];
    if (keepBase(typeOf(k), data, now)) S.bas[k] = clone(data); else delete S.bas[k];
  }

  // ---------- Anrop och svar ----------
  // Vad som ska skickas. pull = skicka inget eget, bara hämta (när enheten går med, eller jämför allt på nytt).
  // sent = det som skickades, till absorb. more = allt fick inte plats, kör en gång till.
  // blocked = antal borttagningar som stoppades: enheten skulle ha raderat de flesta kvitton och beställningar hos de andra utan att kassan bett om det.
  function request(state, S, { pull = false } = {}) {
    const poster = []; const sent = {}; let chars = 0; let more = false; let blocked = 0;
    if (!pull) {
      const recs = records(state);
      const add = (k, bas, data, h) => {
        if (chars > MAX_CHARS) { more = true; return; }
        poster.push([k, bas, data]); sent[k] = { data, h }; chars += data === null ? 40 : JSON.stringify(data).length + 40;
      };
      const tombs = Object.keys(S.poster).filter((k) => !(k in recs) && S.poster[k][1] !== GONE && KNOWN(typeOf(k)));
      const lost = tombs.filter((k) => GUARDED[typeOf(k)]).length;
      const live = Object.keys(S.poster).filter((k) => GUARDED[typeOf(k)] && S.poster[k][1] !== GONE).length;
      if (lost > MASS && lost > live / 2 && !S.massOk) blocked = lost;
      else {
        for (const k of Object.keys(recs)) {
          const kn = S.poster[k]; const h = hash(recs[k]);
          const dirty = typeOf(k) === 'ordning' ? orderDirty(recs[k], S, k) : !kn || kn[1] !== h;
          if (dirty) add(k, kn ? kn[0] : 0, clone(recs[k]), h);
        }
        for (const k of tombs) add(k, S.poster[k][0], null, GONE);
      }
    }
    return { body: { action: 'synk', enhet: S.enhet, serie: S.serie, db: S.db, sedan: S.seq, poster, minB: pull ? 1 : nextB(state), villB: Math.max(0, POOL - S.poolB.length) }, sent, more, blocked };
  }
  // Tar emot skriptets svar. force = skriptets version gäller rakt av. Utan keep tas också det som bara finns här bort
  // (när en ny enhet går med); med keep ligger det kvar och skickas upp sedan (resync). Med keep slås dessutom kvitton,
  // beställningar och dagsavslut som skiljer sig ihop utan bas, så att en betalning, makulering eller avbokning som
  // gjordes här medan delningen var avstängd inte går förlorad. Det skriptet har tagit bort förblir borttaget.
  // Ger { changed: nycklar som ändrats i kassan, conflicts: nycklar som slagits ihop, removed: [nyckel, posten som togs bort],
  //       doubles: beställningar betalda på två enheter, progress: något hände,
  //       reset: den delade kassan är en annan än den enheten gick med i }.
  function absorb(state, S, sent, json, { force = false, keep = false, now = Date.now() } = {}) {
    const res = { changed: [], conflicts: [], removed: [], doubles: [], progress: false, reset: false };
    if (json.bytt || (S.db && json.db && S.db !== json.db)) { res.reset = true; return res; }
    if (json.db) S.db = json.db;
    if (json.serie !== undefined && json.serie !== null) S.serie = json.serie;
    for (const [k, seq] of json.klara || []) { const s = sent[k]; if (s) { setKnown(S, k, seq, s.data, now); res.progress = true; } }
    let recs = records(state);
    // Var ordningen i fas före svaret? Då ska den följa skriptets lista även när produkter kommer och går i svaret.
    const ordClean = {}; for (const k of ORDER_KEYS) ordClean[k] = force || !orderDirty(recs[k], S, k);
    const last = (k) => (typeOf(k) === 'ordning' ? 1 : 0);   // ordningen sist, när produkterna finns på plats
    const incoming = (json.poster || []).slice().sort((p, q) => last(p[0]) - last(q[0]));
    const got = new Set(); const mark = (k) => { if (!res.changed.includes(k)) res.changed.push(k); };
    for (const [k, seq, raw] of incoming) {
      const typ = typeOf(k); got.add(k); if (!KNOWN(typ)) continue;
      const data = raw === undefined ? null : raw;
      if (!LISTS[typ]) recs = records(state);   // härledda poster räknas om
      const local = k in recs ? recs[k] : null; const kn = S.poster[k]; const lh = hash(local);
      const both = force && keep && GUARDED[typ] && local !== null && data !== null && lh !== hash(data);
      const dirty = typ === 'ordning' ? !ordClean[k] : force ? both : (kn ? kn[1] !== lh : local !== null);
      let next = data;
      if (dirty) {
        const info = {}; next = merge(typ, force ? undefined : S.bas[k], local, data, info); res.conflicts.push(k);
        if (info.double) res.doubles.push(Object.assign({ k, nr: next && next.nr }, info.double));
      }
      if (typ === 'ordning') {
        const list = keyId(k) === 'produkter' ? state.products : state.categories;
        if (Array.isArray(next) && list && orderList(list, next)) mark(k);
      } else if (lh !== hash(next)) {
        if (next === null && local !== null) res.removed.push([k, clone(local)]);
        const obj = put(state, k, next); mark(k);
        if (LISTS[typ]) { if (obj) recs[k] = obj; else delete recs[k]; }
      }
      setKnown(S, k, seq, data, now); res.progress = true;
    }
    if (force && !keep) prune(state, S);   // det som bara fanns här försvinner, skriptets kassa gäller
    for (const k of ORDER_KEYS) {
      if (!ordClean[k] || !S.poster[k]) continue;
      const list = keyId(k) === 'produkter' ? state.products : state.categories;
      if (list && orderList(list, S.bas[k])) mark(k);
    }
    for (const k of repair(state)) mark(k);
    if (typeof json.seq === 'number') S.seq = json.seq;
    // Nekad post som inte kom med i svaret: hämta allt från början nästa gång, så att den går att slå ihop.
    if ((json.nej || []).some((k) => !got.has(k))) S.seq = 0;
    for (const n of json.nyaB || []) if (!S.poolB.includes(n)) { S.poolB.push(n); res.progress = true; }
    // Nummer som en beställning redan har får inte ligga kvar i reserven.
    const used = new Set((state.preorders || []).map((o) => Number(o.nr)));
    S.poolB = S.poolB.filter((n) => !used.has(Number(n)));
    return res;
  }

  const api = { VERSION, POOL, GONE, SHARED, LISTS, hash, fresh, migrate, off, forget, records, put, prune, repair, canonIds, orderList, nextB, takeB, renumber, receiptNr, nextNr, unionList, merge, request, absorb, typeOf, keyId };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.KassaSynk = api;
})(typeof self !== 'undefined' ? self : this);
