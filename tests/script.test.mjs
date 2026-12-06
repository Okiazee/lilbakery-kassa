// Tester för Google-skriptet som kassan visar (driveScriptText). Kör från kassa/: node --test tests/*.test.mjs
// Skriptet körs i en vm-kontext med ett litet låtsas-Google: kalender, egenskaper, Drive och e-post.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { m, scriptText, google } from './_google.mjs';

const ev = (over = {}) => ({ id: 'o1', titel: 'B7 Ada Exempel, hämtning', datum: '2026-11-14', tid: '10:30', minuter: 30, beskrivning: '2 × Kaffe', plats: '', ...over });

test('skriptet hittas och är version 6 med kalender, påminnelse och delning', () => {
  assert.ok(m, 'driveScriptText hittades inte');
  const s = scriptText('abc');
  assert.match(s, /version 6/);
  assert.match(s, /const NYCKEL = 'abc';/);
  assert.match(s, /const KALENDER = "lil'bakery beställningar";/);
  assert.doesNotMatch(s, /`|\$\{/);
  const g = google('abc');
  assert.deepEqual(g.get({ action: 'ping' }), { ok: true, mail: true, version: 6, faktura: true, kalender: true, paminnelse: true, synk: true });
  assert.equal(g.fns.doPost({ postData: { contents: JSON.stringify({ key: 'fel', action: 'kalender', handelser: [ev()] }) } }).error, 'Fel nyckel');
  assert.equal(g.cals.length, 0);
});

test('kalender: skapar egen kalender och en händelse med rätt tid', () => {
  const g = google();
  const r = g.post({ action: 'kalender', handelser: [ev()] });
  assert.deepEqual(r, { ok: true, klara: ['o1'], fel: [], kalender: "lil'bakery beställningar" });
  assert.equal(g.cals.length, 1);
  const [e] = g.cals[0].live();
  assert.equal(e.title, 'B7 Ada Exempel, hämtning');
  assert.equal(e.start.toISOString(), '2026-11-14T09:30:00.000Z');   // 10:30 svensk vintertid
  assert.equal(e.end.toISOString(), '2026-11-14T10:00:00.000Z');
  assert.equal(e.description, '2 × Kaffe');
  assert.equal(e.allDay, false);
  // Samma namn igen: ingen ny kalender. Eget namn: ny kalender.
  g.post({ action: 'kalender', kalender: "lil'bakery beställningar", handelser: [ev({ id: 'o2' })] });
  assert.equal(g.cals.length, 1);
  g.post({ action: 'kalender', kalender: '  Tårtor  ', handelser: [ev({ id: 'o3' })] });
  assert.deepEqual(g.cals.map((c) => c.name), ["lil'bakery beställningar", 'Tårtor']);
});

test('kalender: ändring uppdaterar samma händelse, byte heldag/tid skapar om den', () => {
  const g = google();
  g.post({ action: 'kalender', handelser: [ev()] });
  const first = g.cals[0].live()[0];
  g.post({ action: 'kalender', handelser: [ev({ titel: '✓ B7 Ada Exempel, hämtning', tid: '11:00', plats: 'Storgatan 1' })] });
  assert.equal(g.cals[0].live().length, 1);
  assert.equal(g.cals[0].live()[0], first);
  assert.equal(first.title, '✓ B7 Ada Exempel, hämtning');
  assert.equal(first.location, 'Storgatan 1');
  assert.equal(first.start.toISOString(), '2026-11-14T10:00:00.000Z');
  // Tiden tas bort: händelsen blir heldag, räknad från klockan tolv så att dagen blir rätt.
  g.post({ action: 'kalender', handelser: [ev({ tid: '' })] });
  const live = g.cals[0].live();
  assert.equal(live.length, 1); assert.notEqual(live[0], first);
  assert.equal(live[0].allDay, true);
  assert.equal(live[0].start.toISOString(), '2026-11-14T11:00:00.000Z');
  // Och tillbaka till en tid.
  g.post({ action: 'kalender', handelser: [ev({ tid: '09:00' })] });
  assert.equal(g.cals[0].live().length, 1); assert.equal(g.cals[0].live()[0].allDay, false);
  // Datum flyttas till sommartid.
  g.post({ action: 'kalender', handelser: [ev({ datum: '2026-06-01', tid: '09:00' })] });
  assert.equal(g.cals[0].live()[0].start.toISOString(), '2026-06-01T07:00:00.000Z');
});

test('kalender: borttagning, okända id:n och händelser som tagits bort i kalendern', () => {
  const g = google();
  g.post({ action: 'kalender', handelser: [ev(), ev({ id: 'o2' })] });
  const r = g.post({ action: 'kalender', bort: ['o1', 'finns-inte'] });
  assert.deepEqual(r.klara, ['o1', 'finns-inte']);
  assert.deepEqual(g.cals[0].live().map((e) => e.title), ['B7 Ada Exempel, hämtning']);
  assert.equal([...g.props.keys()].filter((k) => k.endsWith('|o1')).length, 0);
  // Någon har tagit bort händelsen direkt i Google Kalender: nästa ändring skapar en ny.
  g.cals[0].live()[0].deleted = true;
  const r2 = g.post({ action: 'kalender', handelser: [ev({ id: 'o2', titel: 'Ny titel' })] });
  assert.deepEqual(r2.fel, []);
  assert.deepEqual(g.cals[0].live().map((e) => e.title), ['Ny titel']);
});

test('kalender: en trasig händelse stoppar inte de andra', () => {
  const g = google();
  const r = g.post({ action: 'kalender', handelser: [ev({ id: 'ok1' }), { id: 'bad', titel: 'x', datum: null, tid: '' }, ev({ id: 'ok2' })] });
  assert.equal(r.ok, true);
  assert.deepEqual(r.klara, ['ok1', 'ok2']);
  assert.deepEqual(r.fel.map((f) => f.id), ['bad']);
  assert.equal(g.cals[0].live().length, 2);
});

test('kalender: händelser i olika kalendrar hålls isär', () => {
  const g = google();
  g.post({ action: 'kalender', handelser: [ev()] });
  g.post({ action: 'kalender', kalender: 'Annan', handelser: [ev()] });
  assert.equal(g.cals[0].live().length, 1);
  assert.equal(g.cals[1].live().length, 1);   // ny händelse i den nya kalendern, den gamla rörs inte
});

test('kalender: påminnelse kl. 14 tre dagar före, för tid och heldag', () => {
  const g = google();
  // 14 nov 10:30, påminnelse 11 nov 14:00: 2 dygn och 20,5 timmar före.
  g.post({ action: 'kalender', handelser: [ev({ paminnelse: '2026-11-11 14:00' })] });
  const e = g.cals[0].live()[0];
  assert.deepEqual(e.reminders, [(2 * 24 + 20.5) * 60]);
  // Heldag räknas från midnatt: 2 dygn och 10 timmar. Ny händelse eftersom heldag skapas om.
  g.post({ action: 'kalender', handelser: [ev({ tid: '', paminnelse: '2026-11-11 14:00' })] });
  assert.deepEqual(g.cals[0].live()[0].reminders, [3480]);
  // Uppdatering ersätter, null tar bort, utan fältet rörs inget.
  g.post({ action: 'kalender', handelser: [ev({ tid: '', paminnelse: '2026-11-12 14:00' })] });
  assert.deepEqual(g.cals[0].live()[0].reminders, [3480 - 1440]);
  g.post({ action: 'kalender', handelser: [ev({ tid: '', titel: 'Ny' })] });
  assert.deepEqual(g.cals[0].live()[0].reminders, [3480 - 1440]);
  g.post({ action: 'kalender', handelser: [ev({ tid: '', paminnelse: null })] });
  assert.deepEqual(g.cals[0].live()[0].reminders, []);
  // Påminnelse efter starten eller mer än fyra veckor före läggs inte in.
  g.post({ action: 'kalender', handelser: [ev({ id: 'o3', paminnelse: '2026-11-14 11:00' }), ev({ id: 'o4', paminnelse: '2026-10-01 14:00' })] });
  assert.deepEqual(g.cals[0].live().slice(-2).map((x) => x.reminders), [[], []]);
});

test('godkann rör Drive, e-post och kalender så att Google frågar om lov', () => {
  const g = google();
  g.fns.godkann();
  assert.deepEqual(g.cals.map((c) => c.name), ["lil'bakery beställningar"]);
});
