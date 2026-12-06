// Ett litet låtsas-Google för testerna: kalender, egenskaper, Drive med filer, lås och e-post.
// Skriptet som kassan visar (driveScriptText) körs i en vm-kontext mot det.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
export const m = /function driveScriptText\(\) \{\r?\n  return `([\s\S]*?)`;\r?\n\}/.exec(html);
export const scriptText = (key) => new Function('state', 'return `' + m[1] + '`;')({ settings: { driveKey: key } });

// Datum tolkas som svensk tid oavsett datorns tidszon, så att testerna blir lika överallt.
function parseDate(text, tz, fmt) {
  assert.equal(fmt, 'yyyy-MM-dd HH:mm');
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(text)) throw new Error('Ogiltigt datum: ' + text);   // som Utilities.parseDate
  const [d, t] = text.split(' '); const [y, mo, da] = d.split('-').map(Number); const [h, mi] = t.split(':').map(Number);
  const offset = tz === 'Europe/Stockholm' ? (mo >= 4 && mo <= 10 ? 2 : 1) : 0;   // räcker för testdatumen
  return new Date(Date.UTC(y, mo - 1, da, h - offset, mi));
}

export function google(key = 'k') {
  let seq = 0;
  class Ev {
    constructor(cal, title, start, end, opt, allDay) { this.cal = cal; this.id = `ev${++seq}@google.com`; this.title = title; this.start = start; this.end = end; this.description = opt.description; this.location = opt.location; this.allDay = allDay; this.deleted = false; this.reminders = []; }
    getId() { return this.id; } isAllDayEvent() { return this.allDay; }
    check() { if (this.deleted) throw new Error('Händelsen är borttagen'); }
    setTitle(t) { this.check(); this.title = t; } setDescription(t) { this.check(); this.description = t; } setLocation(t) { this.check(); this.location = t; }
    setTime(s, e) { this.check(); this.start = s; this.end = e; } setAllDayDate(d) { this.check(); this.start = d; this.end = null; }
    deleteEvent() { this.check(); this.deleted = true; }
    removeAllReminders() { this.check(); this.reminders = []; } addPopupReminder(min) { this.check(); this.reminders.push(min); }
  }
  class Cal {
    constructor(name, id) { this.name = name; this.id = id; this.events = []; }
    getName() { return this.name; } getId() { return this.id; } getTimeZone() { return 'Europe/Stockholm'; }
    getEventById(id) { return this.events.find((e) => e.id === id) || null; }
    createEvent(t, s, e, o) { const ev = new Ev(this, t, s, e, o, false); this.events.push(ev); return ev; }
    createAllDayEvent(t, d, o) { const ev = new Ev(this, t, d, null, o, true); this.events.push(ev); return ev; }
    live() { return this.events.filter((e) => !e.deleted); }
  }
  const cals = []; const props = new Map(); const mails = [];
  const Iter = (a) => ({ hasNext: () => a.length > 0, next: () => a.shift() });
  // Drive: mappar med filer. files = alla filer som skapats, i ordning.
  const files = []; const folders = []; let fileSeq = 0;
  const mkFile = (name, content) => { const f = { id: `fil${++fileSeq}`, name, content: String(content), trashed: false, writes: 1, getId() { return this.id; }, isTrashed() { return this.trashed; }, setTrashed(t) { this.trashed = t; }, setContent(c) { this.content = String(c); this.writes += 1; }, getBlob() { return { getDataAsString: () => this.content }; }, getLastUpdated: () => new Date('2026-11-01T12:00:00Z') }; files.push(f); return f; };
  const folder = (name) => { const d = { name, files: [], subs: [], getFilesByName: (n) => Iter(d.files.filter((f) => f.name === n)), createFile: (n, c) => { const f = mkFile(n, c); d.files.push(f); return f; }, getFoldersByName: (n) => Iter(d.subs.filter((x) => x.name === n)), createFolder: (n) => { const x = folder(n); d.subs.push(x); return x; } }; return d; };
  let locks = 0;
  const env = {
    CalendarApp: { getCalendarsByName: (n) => cals.filter((c) => c.name === n), createCalendar: (n) => { const c = new Cal(n, `cal${cals.length + 1}@group.calendar.google.com`); cals.push(c); return c; } },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (props.has(k) ? props.get(k) : null), setProperty: (k, v) => { props.set(k, String(v)); }, deleteProperty: (k) => { props.delete(k); } }) },
    Utilities: { parseDate, formatDate: () => '2026-11-01', getUuid: () => `db${++seq}` },
    Session: { getScriptTimeZone: () => 'America/New_York' },
    MailApp: { sendEmail: (o) => mails.push(o), getRemainingDailyQuota: () => 100 },
    DriveApp: { getFoldersByName: (n) => Iter(folders.filter((d) => d.name === n)), createFolder: (n) => { const d = folder(n); folders.push(d); return d; }, getFileById: (id) => { const f = files.find((x) => x.id === id); if (!f) throw new Error('Filen finns inte'); return f; } },
    LockService: { getScriptLock: () => ({ waitLock: () => { locks += 1; }, releaseLock: () => { locks -= 1; } }) },
    MimeType: { PLAIN_TEXT: 'text/plain' },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (s) => ({ setMimeType: () => JSON.parse(s) }) }
  };
  const fns = vm.runInNewContext(scriptText(key) + '\n;({ doPost, doGet, godkann })', env);
  return {
    cals, props, mails, fns, files, folders, locks: () => locks,
    post: (data) => fns.doPost({ postData: { contents: JSON.stringify({ key, ...data }) } }),
    get: (parameter) => fns.doGet({ parameter: { key, ...parameter } })
  };
}
