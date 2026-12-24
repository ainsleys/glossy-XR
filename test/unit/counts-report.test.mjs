// scripts/counts-report.mjs: each test writes a made-up store through server/db.js, runs the script on it and reads back
// what it prints. The script's time zone is set here, three hours ahead of UTC.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { openDb } from '../../server/db.js';

const SCRIPT = fileURLToPath(new URL('../../scripts/counts-report.mjs', import.meta.url));
const MIN = 60000, ZONE = 'Europe/Istanbul';
const ms = (at) => Date.parse(`${at}:00+03:00`);              // '2026-01-05T10:00', on a clock in that zone
const HEADSET = 'made-up headset', LAPTOP = 'made-up laptop';

function store() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glossy-counts-'));
  const db = openDb(dir), project = db.projects.create({ name: 'room' }).id;
  let n = 0;
  const s = {
    dir, db, project,
    note: (author, at, more = {}) => db.annotations.create(more.project || project, { author, x: 0, y: 0, z: 0, audioUrl: '/audio/none.webm', consent: true, createdAt: new Date(at).toISOString(), ...more }),
    /**
     * A page load in VR from `start` for `minutes`, with a reading each minute. `says` is [minute, name, more] for each
     * note. `ahead` is how far the page's clock is ahead of the server's. `closed` is when the tab went away, in minutes.
     */
    load: (start, minutes, says = [], { ua = HEADSET, vr = true, ahead = 0, closed = minutes, session = `load${++n}`, into = project } = {}) => {
      const from = ms(start), events = [];
      const ev = (minute, kind, data = {}) => events.push({ t: minute * MIN, at: from + minute * MIN + ahead, kind, data });
      if (ua) ev(0, 'session:start', { ua });
      if (vr) { ev(0, 'xr:start'); for (let m = 0; m <= minutes; m++) ev(m, 'stats', { presenting: true, fps: 72 }); }
      const made = says.map(([minute, author, more]) => { const a = s.note(author, from + minute * MIN, { project: into, ...more }); ev(minute, 'record:saved', { id: a.id }); return a; });
      if (vr) ev(closed, 'xr:end');
      ev(closed, 'session:end');
      const put = new DatabaseSync(path.join(dir, 'glossy.db'));   // db.events.add stamps the time of this run
      const q = put.prepare('INSERT INTO events (project_id, session, t, at, received, kind, data) VALUES (?, ?, ?, ?, ?, ?, ?)');
      put.exec('BEGIN');
      for (const e of events.sort((a, b) => a.t - b.t)) q.run(into, session, e.t, new Date(e.at).toISOString(), new Date(e.at - ahead + 1000).toISOString(), e.kind, JSON.stringify(e.data));
      put.exec('COMMIT'); put.close();
      return made;
    },
    run: (...args) => spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', SCRIPT, '--data', dir, ...args], { encoding: 'utf8', env: { ...process.env, TZ: ZONE } }),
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

test('one name typed in two cases, or with spaces round it, counts once', () => {
  const s = store();
  s.load('2026-01-05T10:00', 10, [[2, 'Işıl Ada'], [4, ' IŞIL ADA '], [6, 'ışıl ada']]);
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

test('a log longer than one read of the store is read to its end', () => {
  const s = store();
  s.db.events.add(s.project, 'long', Array.from({ length: 20001 }, (_, t) => ({ t, at: new Date(ms('2026-01-04T10:00') + t).toISOString(), kind: 'move' })));
  s.load('2026-01-05T10:00', 5, [[2, 'Ada']]);
  assert.equal(s.json('--from', '2026-01-05', '--to', '2026-01-05').total.sittings, 1);
});

test('the report writes nothing: an older database is refused and stays as it is, and a missing one is not made', () => {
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
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'glossy-counts-'));
  const none = s.run('--data', empty);
  assert.equal(none.status, 1);
  assert.match(none.stderr, /^no database in /);
  assert.deepEqual(fs.readdirSync(empty), []);
});

test('an option that cannot be read is an error, not a wrong count', () => {
  const s = store();
  for (const [args, message] of [[['--from', '2026-02-30'], /--from must be a day/], [['--gap-minutes', 'x'], /--gap-minutes must be a number/], [['--from', '2026-01-02', '--to', '2026-01-01'], /--from is after --to/], [['--project', 'nope'], /no project nope/], [['--form', '2026-01-01'], /--form/]]) {
    const r = s.run(...args);
    assert.equal(r.status, 1, args.join(' '));
    assert.match(r.stderr, message);
    assert.equal(r.stdout, '');
  }
});
