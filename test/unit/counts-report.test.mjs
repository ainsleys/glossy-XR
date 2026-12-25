// scripts/counts-report.mjs: each test writes a made-up store through server/db.js, runs the script on it and reads back
// what it prints. The script's time zone is set here, three hours ahead of UTC.
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { openDb } from '../../server/db.js';

const ROOT = fileURLToPath(new URL('../..', import.meta.url)), SCRIPT = path.join(ROOT, 'scripts/counts-report.mjs');
const MIN = 60000, ZONE = 'Europe/Istanbul';
const ms = (at) => Date.parse(`${at}:00+03:00`);              // '2026-01-05T10:00', on a clock in that zone
const HEADSET = 'made-up headset', LAPTOP = 'made-up laptop';

const made = [];                                              // what the running test made: { dir, db? }
afterEach(() => {
  for (const { dir, db } of made.splice(0)) {
    try { db?.close(); } catch { /* the test closed it */ }
    fs.chmodSync(dir, 0o755);                                 // a test may have failed while the folder was locked
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
function folder() { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glossy-counts-')); made.push({ dir }); return dir; }

function store() {
  const dir = folder(), db = openDb(dir);
  made.at(-1).db = db;
  const project = db.projects.create({ name: 'room' }).id;
  let n = 0;
  const opened = new Map();                                   // session → when it opened: the page's running time goes on over several calls
  const s = {
    dir, db, project,
    note: (author, at, more = {}) => db.annotations.create(more.project || project, { author, x: 0, y: 0, z: 0, audioUrl: '/audio/none.webm', consent: true, createdAt: new Date(at).toISOString(), ...more }),
    /**
     * A page load in VR from `start` for `minutes`, with a reading each minute. `says` is [minute, name, more] for each
     * note. `ahead` is how far the page's clock is ahead of the server's: a number, or a function of the minute. `closed` is
     * when the tab went away, in minutes. `asleep` is a list of [from, to, held]: the headset slept
     * between those minutes, the page's running time stood still, and what was logged from minute `held` on was sent when it woke. `more` is [minute, kind] for
     * other events.
     */
    load: (start, minutes, says = [], { ua = HEADSET, vr = true, ahead = 0, closed = minutes, session = `load${++n}`, into = project, asleep = [], more = [] } = {}) => {
      const from = ms(start), events = [];
      if (!opened.has(session)) opened.set(session, from);
      const off = (minute) => (typeof ahead === 'function' ? ahead(minute) : ahead);
      const slept = (minute) => asleep.reduce((sum, [from, to]) => sum + (minute >= to ? to - from : 0), 0);
      const held = (minute) => asleep.find(([, to, since]) => minute >= since && minute < to)?.[1] ?? minute;
      const ev = (minute, kind, data = {}) => events.push({ t: from - opened.get(session) + (minute - slept(minute)) * MIN, at: from + minute * MIN + off(minute), received: from + held(minute) * MIN + 1000, kind, data });
      if (ua) ev(0, 'session:start', { ua });
      if (vr) { ev(0, 'xr:start'); for (let m = 0; m <= minutes; m++) ev(m, 'stats', { presenting: true, fps: 72 }); }
      const made = says.map(([minute, author, more]) => { const a = s.note(author, from + minute * MIN, { project: into, ...more }); ev(minute, 'record:saved', { id: a.id }); return a; });
      for (const [minute, kind] of more) ev(minute, kind);
      if (vr) ev(closed, 'xr:end');
      ev(closed, 'session:end');
      const put = new DatabaseSync(path.join(dir, 'glossy.db'));   // db.events.add stamps the time of this run
      const q = put.prepare('INSERT INTO events (project_id, session, t, at, received, kind, data) VALUES (?, ?, ?, ?, ?, ?, ?)');
      put.exec('BEGIN');
      for (const e of events.sort((a, b) => a.t - b.t)) q.run(into, session, e.t, new Date(e.at).toISOString(), new Date(e.received).toISOString(), e.kind, JSON.stringify(e.data));
      put.exec('COMMIT'); put.close();
      return made;
    },
    run: (...args) => { const env = typeof args[0] === 'object' ? args.shift() : {}; return spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', SCRIPT, '--data', dir, ...args], { encoding: 'utf8', env: { ...process.env, TZ: ZONE, ...env } }); },
    json: (...args) => { const r = s.run('--json', ...args); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout); },
  };
  return s;
}
const pick = (r, ...keys) => keys.map((k) => r[k]);

test('two days, three people: the table by day and the total', () => {
  const s = store();
  const [first] = s.load('2026-01-05T10:00', 10, [[2, 'Ada'], [5, 'Ada']]);
  s.load('2026-01-05T11:00', 10, [[3, 'Bo'], [4, 'Bo', { parent: first.id }], [6, 'Bo', { consent: false }]]);
  s.load('2026-01-06T10:00', 10, [[3, 'Cy']]);
  s.load('2026-01-06T11:00', 10, [[3, 'Ada']]);
  const r = s.run('--project', s.project);
  assert.equal(r.status, 0, r.stderr);
  const rows = r.stdout.split('\n').filter((l) => /^(day|total|2026)/.test(l)).map((l) => l.trim().split(/\s+/));
  assert.deepEqual(rows, [
    ['day', 'sittings', 'names', 'contributions', 'replies', 'withdrawn'],
    ['2026-01-05', '2', '2', '3', '1', '1'],
    ['2026-01-06', '2', '2', '2', '0', '0'],
    ['total', '4', '3', '5', '1', '1'],
  ]);
  assert.match(r.stdout, /Days in the local time of this computer \(Europe\/Istanbul\)\. A silence of more than 30 minutes ends a sitting\./);
  assert.match(r.stdout, /What these counts cannot tell:\n- Two people who typed one name/);
});

test('a reload inside a sitting makes no second sitting', () => {
  const s = store();
  s.load('2026-01-05T10:00', 5, [[2, 'Ada']]);
  s.load('2026-01-05T10:06', 5);                              // nobody saved a note in this one
  s.load('2026-01-05T10:12', 5, [[2, 'Ada']]);
  assert.deepEqual(pick(s.json().total, 'sittings', 'unnamedSittings'), [1, 0]);
});

test('one name twice on a day makes two sittings when the time between is longer than the gap', () => {
  const s = store();
  s.load('2026-01-05T10:00', 10, [[2, 'Ada']]);
  s.load('2026-01-05T10:41', 10, [[2, 'Ada']]);               // 31 minutes after the first ended
  assert.deepEqual(pick(s.json().total, 'sittings', 'names'), [2, 1]);
  assert.equal(s.json('--gap-minutes', '31').total.sittings, 1);
});

test('each way of using a page makes a sitting by itself, and opening it or listening does not', () => {
  for (const [kind, sittings] of [['xr:start', 1], ['stats', 1], ['record:start', 1], ['record:saved', 1], ['chat:sent', 1], ['play:start', 0], ['project:open', 0]]) {
    const s = store();
    s.load('2026-01-05T10:00', 5, [], { vr: false, more: [[2, kind]] });
    assert.deepEqual([kind, ...pick(s.json().total, 'sittings', 'unusedPageLoads')], [kind, sittings, 1 - sittings]);
  }
});

test('a sitting takes the name and the browser of a page load that joins it', () => {
  const name = store();
  name.load('2026-01-05T10:00', 5);
  name.load('2026-01-05T10:06', 5, [[2, 'Ada']]);
  name.load('2026-01-05T10:12', 5, [[2, 'Bo']]);
  assert.deepEqual(pick(name.json().total, 'sittings', 'unnamedSittings'), [2, 0]);
  const browser = store();
  browser.load('2026-01-05T10:00', 5, [], { ua: null });
  browser.load('2026-01-05T10:06', 5, [], { ua: HEADSET });
  browser.load('2026-01-05T10:12', 5, [], { ua: LAPTOP });
  assert.equal(browser.json().total.sittings, 2);
});

test('a page load goes to the sitting of its own name before one without a name', () => {
  const s = store();
  s.load('2026-01-05T10:00', 20, [[2, 'Ada']]);
  s.load('2026-01-05T10:05', 20);                             // somebody else, at the same time, who left no note
  s.load('2026-01-05T10:26', 5, [[2, 'Ada']]);
  assert.deepEqual(pick(s.json().total, 'sittings', 'unnamedSittings'), [2, 1]);
});

test('page loads that seem to overlap by a few seconds are one device', () => {
  const s = store();
  s.load('2026-01-05T10:00', 10, [], { more: [[10 + 3 / 60, 'stats']] });
  s.load('2026-01-05T10:10', 10);
  assert.equal(s.json().total.sittings, 1);
  const inside = store();                                     // a page load of a second in the last four of a turn does not end the turn earlier
  inside.load('2026-01-05T10:00', 10);
  inside.load('2026-01-05T10:00', 10, [], { vr: false, more: [[9 + 56 / 60, 'stats'], [9 + 57 / 60, 'stats']] });
  inside.load('2026-01-05T10:00', 40, [], { vr: false, more: [[39 + 58 / 60, 'stats']] });   // 29 minutes 58 seconds after the turn
  assert.equal(inside.json().total.sittings, 1);
});

test('a tab left open: its closing hours later is no use of it, and a second turn in it is a second sitting', () => {
  const s = store();
  s.load('2026-01-05T10:00', 10, [[2, 'Ada']], { closed: 200 });
  assert.equal(s.json().total.sittings, 1);
  s.load('2026-01-05T13:25', 5, [[2, 'Ada']]);                // five minutes after that tab closed
  assert.equal(s.json().total.sittings, 2);
  const one = store();
  one.load('2026-01-05T10:00', 5, [[2, 'Ada']], { session: 'same' });
  one.load('2026-01-05T12:00', 5, [[2, 'Ada']], { session: 'same', ua: null });
  assert.equal(one.json().total.sittings, 2);
});

test('another name in the same page load is another sitting', () => {
  const s = store();
  s.load('2026-01-05T10:00', 20, [[2, 'Ada'], [5, 'Ada'], [12, 'Bo'], [15, 'Bo']]);
  assert.deepEqual(pick(s.json().total, 'sittings', 'names'), [2, 2]);
});

test('page loads that overlap, or have different browsers, are different devices', () => {
  const overlap = store();
  overlap.load('2026-01-05T10:00', 10);
  overlap.load('2026-01-05T10:05', 10);
  assert.equal(overlap.json().total.sittings, 2);
  const browsers = store();
  browsers.load('2026-01-05T10:00', 10, [], { ua: HEADSET });
  browsers.load('2026-01-05T10:11', 10, [], { ua: LAPTOP });
  assert.equal(browsers.json().total.sittings, 2);
});

test('a page whose clock is wrong is placed by the server\'s clock', () => {
  const s = store();
  s.load('2026-01-05T10:00', 10, [[2, 'Ada']], { ahead: 24 * 60 * MIN });
  s.load('2026-01-05T10:12', 10, [[2, 'Ada']]);
  const r = s.json();
  assert.deepEqual(r.days.map((d) => [d.day, d.sittings, d.contributions]), [['2026-01-05', 1, 2]]);
});

test('a page whose clock is corrected in the middle of a turn is one sitting on the right day', () => {
  const YEARS = ms('2026-01-05T10:00') - ms('2020-01-01T10:00');
  for (const [what, ahead] of [['forward', (m) => (m < 5 ? -60 * MIN : 0)], ['back', (m) => (m < 5 ? 60 * MIN : 0)], ['from 2020', (m) => (m < 1 ? -YEARS : 0)]]) {
    const s = store();
    s.load('2026-01-05T10:00', 10, [[7, 'Ada']], { ahead });
    const r = s.json();
    assert.deepEqual([what, r.days.map((d) => pick(d, 'day', 'sittings', 'unnamedSittings'))], [what, [['2026-01-05', 1, 0]]]);
  }
});

test('a page clock that is set back just before the end of a turn leaves the turn on its day', () => {
  const s = store();                                          // a day ahead until the last minute, whose lines come in one post
  s.load('2026-01-05T10:00', 10, [[2, 'Ada']], { ahead: (m) => (m < 10 ? 24 * 60 * MIN : 0) });
  assert.deepEqual(s.json().days.map((d) => pick(d, 'day', 'sittings')), [['2026-01-05', 1]]);
});

test('lines that reach the server late count when they were logged', () => {
  const asleep = store();                                     // the last two readings before the headset slept arrive when it wakes, three hours later
  asleep.load('2026-01-05T10:00', 10, [[2, 'Ada']], { asleep: [[10, 190, 9]], closed: 191 });
  assert.equal(asleep.json().total.sittings, 1);
  const lost = store();                                       // the connection came back after a day; what was logged from minute 5 on came then
  const day = 24 * 60 * MIN;
  lost.load('2026-01-05T10:00', 10, [[2, 'Ada']]);
  const put = new DatabaseSync(path.join(lost.dir, 'glossy.db'));
  put.prepare('UPDATE events SET received = ? WHERE t >= ?').run(new Date(ms('2026-01-05T10:00') + day).toISOString(), 5 * MIN);
  put.close();
  assert.deepEqual(lost.json().days.map((d) => pick(d, 'day', 'sittings')), [['2026-01-05', 1]]);
});

test('a headset that wakes for a moment between two sleeps makes no sitting when it wakes for good', () => {
  for (const wakes of [200, 20 * 60]) {                       // three hours later, and on the next day
    const s = store();
    s.load('2026-01-05T10:00', 10, [[2, 'Ada']], { asleep: [[10.1, 20, 10.1], [20.1, wakes, 20]], more: [[20, 'stats']], closed: wakes + 1 });
    assert.deepEqual([wakes, s.json().days.map((d) => pick(d, 'day', 'sittings'))], [wakes, [['2026-01-05', 1]]]);
  }
});

test('a clock that was set back while the headset slept is not taken for lines that came late', () => {
  const s = store();                                          // an hour ahead until it sleeps at 22:40, right when it wakes at 00:40
  s.load('2026-01-05T22:30', 10, [[2, 'Ada']], { ahead: (m) => (m < 130 ? 60 * MIN : 0), asleep: [[10.1, 130, 10.1]], more: [[130, 'stats'], [131, 'stats'], [132, 'stats']], closed: 133 });
  assert.deepEqual(s.json().days.map((d) => pick(d, 'day', 'sittings')), [['2026-01-05', 1], ['2026-01-06', 1]]);
});

test('one name typed in two cases, or with spaces round it, counts once', () => {
  const s = store();
  s.load('2026-01-05T10:00', 10, [[2, 'Işıl Ada'], [4, ' IŞIL ADA '], [6, 'ışıl ada']]);
  const marks = store();                                      // İ in lower case is i and a separate dot; é is one sign or two
  marks.load('2026-01-05T10:00', 10, [[2, 'İpek'], [3, 'i\u0307pek'], [4, 'ipek']]);
  marks.load('2026-01-05T11:00', 10, [[2, 'Ren\u00e9'], [3, 'Rene\u0301']]);
  assert.deepEqual(pick(marks.json().total, 'sittings', 'names'), [2, 2]);
  assert.deepEqual(pick(s.json().total, 'sittings', 'names', 'contributions'), [1, 1, 3]);
});

test('replies and withdrawn notes have columns of their own', () => {
  const s = store();
  const [a] = s.load('2026-01-05T10:00', 10, [[1, 'Ada']]);
  s.load('2026-01-05T10:12', 10, [[1, 'Ada', { parent: a.id }], [2, 'Ada', { parent: a.id }], [3, 'Ada', { consent: false }], [4, 'Ada', { consent: false, parent: a.id }]]);
  assert.deepEqual(pick(s.json().total, 'contributions', 'replies', 'withdrawn'), [1, 2, 2]);
});

test('a sitting over midnight counts on the day it began, its notes on their own days, in both time settings', () => {
  const s = store();
  s.load('2026-01-05T23:50', 20, [[2, 'Ada'], [15, 'Ada']]);  // over midnight in the local zone; 20:50 in UTC
  s.load('2026-01-07T02:50', 20, [[2, 'Bo'], [15, 'Bo']]);    // over midnight in UTC: 23:50 on the 6th
  const by = (r) => r.days.map((d) => pick(d, 'day', 'sittings', 'names', 'contributions'));
  const local = s.json(), utc = s.json('--utc');
  assert.deepEqual(by(local), [['2026-01-05', 1, 1, 1], ['2026-01-06', 0, 1, 1], ['2026-01-07', 1, 1, 2]]);
  assert.deepEqual(by(utc), [['2026-01-05', 1, 1, 2], ['2026-01-06', 1, 1, 1], ['2026-01-07', 0, 1, 1]]);
  assert.deepEqual([pick(local, 'clock', 'timeZone'), pick(utc, 'clock', 'timeZone')], [['local', ZONE], ['utc', 'UTC']]);
  assert.match(s.run('--utc').stdout, /Days in UTC\./);
});

test('the range holds both its days, and a sitting that began before it is not counted again', () => {
  const s = store();
  s.load('2026-01-04T10:00', 5, [[2, 'Ada']]);
  s.load('2026-01-04T23:50', 20, [[15, 'Bo']]);
  s.load('2026-01-06T10:00', 5, [[2, 'Cy']]);
  s.load('2026-01-07T10:00', 5, [[2, 'Di']]);
  const r = s.json('--from', '2026-01-05', '--to', '2026-01-06');
  assert.deepEqual(r.days.map((d) => pick(d, 'day', 'sittings', 'contributions')), [['2026-01-05', 0, 1], ['2026-01-06', 1, 1]]);
  assert.deepEqual(pick(r.total, 'sittings', 'names', 'contributions'), [1, 2, 2]);
});

test('an empty project prints zeros', () => {
  const s = store();
  const r = s.run('--project', s.project);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^total +0 +0 +0 +0 +0$/m);
  assert.deepEqual(s.json('--project', s.project).days, []);
});

test('one project or all: a page that changes project is one sitting in all', () => {
  const s = store(), other = s.db.projects.create({ name: 'other' }).id;
  s.load('2026-01-05T10:00', 5, [[2, 'Ada']], { session: 'moves' });
  s.load('2026-01-05T10:06', 5, [[2, 'Ada']], { session: 'moves', ua: null, into: other });
  s.load('2026-01-05T10:12', 5, [], { ua: LAPTOP, into: other });
  assert.deepEqual(pick(s.json('--project', s.project).total, 'sittings', 'contributions'), [1, 1]);
  assert.deepEqual(pick(s.json().total, 'sittings', 'contributions'), [2, 2]);
  assert.equal(s.json('--project', other).total.sittings, 2);  // the browser of the page that moved is known from the first project
});

test('page loads nobody used and notes without a page load are told apart from sittings', () => {
  const s = store();
  s.load('2026-01-05T10:00', 5, [], { vr: false, ua: LAPTOP });
  s.note('Ada', ms('2026-01-05T12:00'));
  s.db.events.add(s.project, 'server', [{ t: 0, at: new Date(ms('2026-01-05T12:01')).toISOString(), kind: 'transcribe:fallback' }]);
  const r = s.json();
  assert.deepEqual(pick(r.total, 'sittings', 'contributions', 'unusedPageLoads', 'unloggedNotes'), [0, 1, 1, 1]);
  assert.match(s.run().stdout, /no page load in the log claims.*: 1\.\nPage loads left out.*: 1\./);
});

test('names are printed only with --names, and never one that is on withdrawn notes only', () => {
  const s = store();
  s.load('2026-01-05T10:00', 10, [[2, 'Ada'], [6, 'Bo', { consent: false }]]);
  assert.doesNotMatch(s.run().stdout + s.run('--json').stdout, /Ada|Bo/);
  assert.match(s.run('--names').stdout, /^Names: Ada; and 1 left out, on withdrawn notes only$/m);
  const r = s.json('--names');
  assert.deepEqual([r.days[0].nameList, r.total.nameList, r.total.names], [['Ada'], ['Ada'], 2]);
  assert.doesNotMatch(s.run('--names', '--json').stdout, /Bo/);
});

test('a name is shown as it was first typed, also over several projects', () => {
  const s = store(), later = s.db.projects.create({ name: 'later' }).id;
  for (const [first, second] of [[s.project, later], [later, s.project]]) {
    const at = first === later ? '2026-01-05' : '2026-01-06';
    s.note('ada', ms(`${at}T10:00`), { project: first });
    s.note('ADA', ms(`${at}T11:00`), { project: second });
  }
  assert.deepEqual(s.json('--names').days.map((d) => d.nameList), [['ada'], ['ada']]);
});

test('the JSON is clean when npm is told to be silent, as the README says', () => {
  const s = store();
  assert.match(fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8'), /`npm run --silent report:counts -- --json`/);
  const r = spawnSync('npm', ['run', '--silent', 'report:counts', '--', '--json', '--data', s.dir], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(JSON.parse(r.stdout).total.sittings, 0);
});

test('the recorded movements are not read: a store larger than the memory of the script is counted', () => {
  const s = store();
  for (let i = 0; i < 10; i++) s.note('Ada', ms('2026-01-05T10:00') + i * MIN);
  const put = new DatabaseSync(path.join(s.dir, 'glossy.db'));
  put.exec(`UPDATE annotations SET hands = '[' || replace(hex(zeroblob(2000000)), '00', '0,') || '0]'`);   // 4 MB for each note, 40 MB in all: more than the script may hold, as text or read
  put.close();
  const r = s.run({ NODE_OPTIONS: '--max-old-space-size=32' }, '--json');
  assert.equal(r.status, 0, r.stderr.slice(0, 300));
  assert.equal(JSON.parse(r.stdout).total.contributions, 10);
});

test('a log longer than one read of the store is read to its end', () => {
  const s = store();
  s.db.events.add(s.project, 'long', Array.from({ length: 20001 }, (_, t) => ({ t, at: new Date(ms('2026-01-04T10:00') + t).toISOString(), kind: 'move' })));
  s.load('2026-01-05T10:00', 5, [[2, 'Ada']]);
  assert.equal(s.json('--from', '2026-01-05', '--to', '2026-01-05').total.sittings, 1);
});

test('the report leaves the database file as it is: an older one is refused, and a missing one is not made', () => {
  const s = store();
  s.db.close();
  const file = path.join(s.dir, 'glossy.db'), old = new DatabaseSync(file);
  old.exec('PRAGMA journal_mode = DELETE; ALTER TABLE annotations DROP COLUMN asset_id');
  old.close();
  const before = fs.readFileSync(file);
  const r = s.run();
  assert.equal(r.status, 1);
  assert.match(r.stderr, /from an older version of the server \(no such column: a\.asset_id\)/);
  assert.ok(before.equals(fs.readFileSync(file)));
  const other = store();                                      // SQLite words a missing column in two ways
  other.db.close();
  const less = new DatabaseSync(path.join(other.dir, 'glossy.db'));
  less.exec('ALTER TABLE steps DROP COLUMN extra');
  less.close();
  assert.match(other.run().stderr, /from an older version of the server \(table steps has no column named extra\)/);
  for (const sql of ['ALTER TABLE projects DROP COLUMN deleted_at', 'ALTER TABLE annotations DROP COLUMN updated_at', 'ALTER TABLE assets DROP COLUMN note_id', 'DROP TABLE time_layers', 'DROP TABLE perspectives', 'DROP TABLE past_ties']) {
    const s = store(), at = path.join(s.dir, 'glossy.db'); s.db.close();
    const d = new DatabaseSync(at); d.exec(`PRAGMA journal_mode = DELETE; ${sql}`); d.close();
    const was = fs.readFileSync(at);
    assert.match(s.run().stderr, /from an older version of the server/, sql); assert.ok(was.equals(fs.readFileSync(at)), sql);
  }
  const empty = folder();
  const none = s.run('--data', empty);
  assert.equal(none.status, 1);
  assert.match(none.stderr, /^no database in /);
  assert.deepEqual(fs.readdirSync(empty), []);
  fs.writeFileSync(path.join(empty, 'glossy.db'), '');
  assert.match(s.run('--data', empty).stderr, /glossy\.db is an empty file\n$/);
});

test('a read-only open only sets how long to wait: nothing is created, upgraded or set for writing', () => {
  const s = store(), exec = DatabaseSync.prototype.exec, ran = [];
  s.db.close();
  DatabaseSync.prototype.exec = function (sql) { ran.push(sql); return exec.call(this, sql); };
  try { const db = openDb(s.dir, { readOnly: true }); db.projects.list(); db.close(); } finally { DatabaseSync.prototype.exec = exec; }
  assert.deepEqual(ran, ['PRAGMA busy_timeout = 5000']);
});

test('beside a closed database only the two helper files of SQLite appear, and a file that cannot be read and a folder that cannot be written are named', { skip: process.getuid?.() === 0 && 'root may write anywhere' }, () => {
  const s = store(), file = path.join(s.dir, 'glossy.db');
  s.load('2026-01-05T10:00', 5, [[2, 'Ada']]);
  s.db.close();
  const before = fs.readFileSync(file);
  assert.deepEqual(fs.readdirSync(s.dir), ['glossy.db']);
  fs.chmodSync(s.dir, 0o555);
  const r = s.run();
  fs.chmodSync(s.dir, 0o755);
  fs.chmodSync(file, 0o000);
  const shut = s.run();
  fs.chmodSync(file, 0o644);
  assert.equal(shut.status, 1);
  assert.match(shut.stderr, /^you may not read .*glossy\.db\n$/);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /needs to put two helper files, glossy\.db-shm and glossy\.db-wal, beside it, and .* cannot be written/);
  assert.equal(s.json().total.sittings, 1);
  assert.deepEqual(fs.readdirSync(s.dir).filter((f) => !/^glossy\.db(-shm|-wal)?$/.test(f)), []);
  assert.ok(before.equals(fs.readFileSync(file)));
});

test('what stops the report is named, and the message does not show what is stored', () => {
  for (const [sql, message] of [
    [`UPDATE annotations SET created_at = 'secret'`, /^the time of a note cannot be read, so nothing was counted\n$/],
    [`UPDATE events SET at = 'secret'`, /^the time of a line of the session log cannot be read, so nothing was counted\n$/],
    [`UPDATE assets SET transform = '{secret'`, /^a stored text that should be JSON is damaged, so nothing was counted\n$/],
    [`UPDATE annotations SET author = x'736563726574'`, /^an unexpected error stopped the report, so nothing was counted: TypeError at counts-report\.mjs:\d+\n$/],
  ]) {
    const s = store();
    s.load('2026-01-05T10:00', 5, [[2, 'Ada']]);
    s.db.assets.create(s.project, { url: '/models/x', type: 'obj', name: 'x' });
    const put = new DatabaseSync(path.join(s.dir, 'glossy.db'));
    put.exec(sql); put.close();
    const r = s.run('--utc');
    assert.deepEqual([sql, r.status, r.stdout], [sql, 1, '']);
    assert.match(r.stderr, message);
  }
});

test('an option that cannot be read is an error, not a wrong count', () => {
  const s = store();
  for (const [args, message] of [[['--from', '2026-02-30'], /--from must be a day/], [['--gap-minutes', 'x'], /--gap-minutes must be a number/], [['--gap-minutes', '0'], /at least 1/], [['--project', ''], /--project is empty/], [['--data', ''], /--data is empty/], [['--from', '2026-01-02', '--to', '2026-01-01'], /--from is after --to/], [['--project', 'nope'], /no project nope/], [['--form', '2026-01-01'], /--form/]]) {
    const r = s.run(...args);
    assert.equal(r.status, 1, args.join(' '));
    assert.match(r.stderr, message);
    assert.equal(r.stdout, '');
  }
});
