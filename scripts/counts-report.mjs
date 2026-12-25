#!/usr/bin/env node
// Counts sittings, names and contributions by day, from the stored data of one project or of all. Reads the database
// itself through server/db.js, read-only, so it needs no running server and may run beside one.
//
//   npm run report:counts -- [--project <id>] [--from 2026-01-31] [--to 2026-02-28] [--gap-minutes 30] [--utc] [--names] [--json] [--data <folder>]
//
// What each number means, and what the data cannot tell, is in the README under "Counts by day".
//
// How sittings are found. The log knows page loads, not people. A page load counts from what somebody did in it: it was
// in VR, it recorded, or it sent a spoken message. Its last event is of no use, because a tab left open logs its closing
// hours later. Each page load is cut into stretches, at a silence longer than the gap and where a note carries another
// name (`record:saved` holds the note's id, and the note holds the name). Stretches are then joined into one sitting when
// they follow each other within the gap and the data does not show two devices or two names: the browser strings do not
// differ, the names do not differ, and they do not overlap.
//
// Which clock. A stored event has the page's date (`at`), the page's running time (`t`) and the moment it reached the
// server (`received`). The date may be wrong, or be corrected while the page is open. The moment of arrival may be hours
// late: a headset that falls asleep sends its last lines when it wakes. So the date is used, corrected by the event that
// arrived fastest, and the correction is taken anew wherever the date and the running time part: there the headset slept or
// its date was changed. A headset that woke for a moment only sent those lines late as well, all in one post: they keep the
// correction from before.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { openDb } from '../server/db.js';

const IN_USE = new Set(['xr:start', 'stats', 'record:start', 'record:saved', 'chat:sent']);   // the page logs `stats` only in VR or while it records
const OVERLAP_MS = 5000;                                     // two page loads of one device may seem to overlap by this much: a page posts its lines every two seconds, and its clock is matched to the server's by them
const CLOCK_MS = 5000;                                       // the date and the running time of a page part by more than this: it slept, or its date was changed
const COLUMNS = ['sittings', 'names', 'contributions', 'replies', 'withdrawn'];
const LIMITS = [
  'Two people who typed one name count as one name, and as one sitting when they follow each other within the gap on the same kind of device.',
  'One person who typed two names counts as two names and as two sittings.',
  'Two headsets of one model look the same in the log. They count as two sittings only when both are in use at the same moment or the notes carry different names.',
  'Somebody who left no note has no name here. Their turn joins the sitting beside it when that is within the gap.',
  'Spoken messages to the laptop and the steps of a program are not contributions. Erased notes are not in the data, and a reply to an erased note counts as a note.',
  'Lines of the log that reach the server late are put back in their place by the clock of the page. When every line since the page opened, since its clock was changed or since the headset woke came late, they may count at the time they came.',
  'When the clock was changed while the headset slept, and it then woke only for a moment, the lines of that moment may be placed wrong by the size of the change: on a wrong day, or in one sitting too many or too few.',
  'A page clock that is set forward by a little under five seconds, at any time after a quick reload, may make one turn count as two sittings.',
];

const fail = (message) => { console.error(message); process.exit(1); };
let args;
try {
  args = parseArgs({ options: {
    project: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' }, 'gap-minutes': { type: 'string', default: '30' }, data: { type: 'string' },
    utc: { type: 'boolean', default: false }, names: { type: 'boolean', default: false }, json: { type: 'boolean', default: false },
  } }).values;
} catch (err) { fail(err.message); }
for (const k of ['project', 'data']) if (args[k] !== undefined && !args[k].trim()) fail(`--${k} is empty`);
for (const k of ['from', 'to']) {
  const d = args[k];
  if (d !== undefined && !(/^\d{4}-\d\d-\d\d$/.test(d) && Number.isFinite(Date.parse(d)) && new Date(d).toISOString().startsWith(d))) fail(`--${k} must be a day such as 2026-01-31`);
}
if (args.from && args.to && args.from > args.to) fail('--from is after --to');
if (!/^\d+(\.\d+)?$/.test(args['gap-minutes']) || Number(args['gap-minutes']) < 1) fail('--gap-minutes must be a number of minutes, at least 1');
const gapMinutes = Number(args['gap-minutes']), GAP_MS = gapMinutes * 60000;

/** The end of a run that something unforeseen stopped. The error's own words may quote what is stored, so only its kind and place are printed. */
process.on('uncaughtException', (err) => {
  const nothing = 'so nothing was counted';
  if (err instanceof Unreadable) fail(`${err.message} cannot be read, ${nothing}`);
  if (err?.code === 'ERR_SQLITE_ERROR') fail(`cannot read the database: ${err.message}`);
  if (err instanceof SyntaxError) fail(`a stored text that should be JSON is damaged, ${nothing}`);
  fail(`an unexpected error stopped the report, ${nothing}: ${err?.name} at ${String(err?.stack).match(/\n +at .*?([\w.-]+\.m?js:\d+):\d+\)?(?=\n|$)/)?.[1] ?? 'an unknown place'}`);
});
class Unreadable extends Error {}                            // its message names the thing and never holds its value

const dataDir = path.resolve(args.data || process.env.GLOSSY_DATA || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data'));
const file = path.join(dataDir, 'glossy.db');
const allowed = (what, how) => { try { fs.accessSync(what, how); return true; } catch { return false; } };
if (!fs.existsSync(file)) fail(`no database in ${dataDir}`);
if (!allowed(file, fs.constants.R_OK)) fail(`you may not read ${file}`);
if (!fs.statSync(file).size) fail(`${file} is an empty file`);
let db;
try { db = openDb(dataDir, { readOnly: true }); } catch (err) {
  if (!allowed(dataDir, fs.constants.W_OK)) fail(`cannot read the database: SQLite needs to put two helper files, glossy.db-shm and glossy.db-wal, beside it, and ${dataDir} cannot be written. Copy the folder to a place that can be, and ask again with --data`);
  fail(/no such (table|column)|has no column/.test(err.message) ? `this database is from an older version of the server (${err.message}). Start this version of the server on it once, or on a copy, and ask again` : `cannot read the database: ${err.message}`);
}

const two = (n) => String(n).padStart(2, '0');
const dayOf = (ms) => { const d = new Date(ms); return args.utc ? d.toISOString().slice(0, 10) : `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };
const inRange = (day) => (!args.from || day >= args.from) && (!args.to || day <= args.to);
const nameKey = (name) => name.trim().toUpperCase().normalize('NFC').replace(/İ/g, 'I');   // upper case also joins ı with i and ß with ss

const time = (iso, of) => { const at = Date.parse(iso); if (Number.isNaN(at)) throw new Unreadable(`the time of ${of}`); return at; };
/** Everything the counts need, read from the store in one go. */
function read() {
  const all = db.projects.list(), projects = args.project ? all.filter((p) => p.id === args.project) : all;
  if (args.project && !projects.length) fail(`no project ${args.project}`);
  const notes = projects.flatMap((p) => db.annotations.facts(p.id)).map((a) => ({ id: a.id, at: time(a.createdAt, 'a note'), name: a.author.trim(), key: nameKey(a.author), consent: a.consent, reply: !!a.parent })).sort((a, b) => a.at - b.at);
  const keyOf = new Map(notes.map((n) => [n.id, n.key]));
  // Page loads, each once: a page that changes project logs into both under one session id, and only the first has its `session:start`.
  const loads = new Map(), saved = new Set();
  for (const p of projects) {
    for (let after = 0, page; (page = db.events.list(p.id, { after })).length; after = page.at(-1).id) {
      for (const e of page) {
        if (e.session === 'server') continue;                // the server's own events
        if (!loads.has(e.session)) loads.set(e.session, { events: [] });
        loads.get(e.session).events.push({ t: e.t, date: time(e.at, 'a line of the session log'), received: time(e.received, 'a line of the session log'), used: IN_USE.has(e.kind), key: (e.kind === 'record:saved' && keyOf.get(e.data?.id)) || null });
        if (e.kind === 'record:saved') saved.add(e.data?.id);
      }
    }
  }
  for (const p of all) for (const s of db.events.sessions(p.id)) if (s.ua && loads.has(s.session)) loads.get(s.session).ua = s.ua;
  db.close();
  return { projects, notes, loads, saved };
}
const { projects, notes, loads, saved } = read();

// Every event gets `at`, on the server's clock like the notes.
for (const l of loads.values()) {
  const runs = []; let run = null, last = null;              // a run: the events between two breaks of the page's clock
  for (const e of l.events.sort((a, b) => a.t - b.t)) {
    const ahead = last ? (e.date - last.date) - (e.t - last.t) : Infinity;
    if (Math.abs(ahead) > CLOCK_MS) runs.push(run = { behind: Infinity, ahead, posts: new Set() });
    run.behind = Math.min(run.behind, e.received - e.date); run.posts.add(e.received);
    e.run = run; last = e;
  }
  runs.forEach((r, i) => { if (i && r.ahead > 0 && r.posts.size === 1 && r.behind - runs[i - 1].behind > CLOCK_MS) r.behind = runs[i - 1].behind; });
  for (const e of l.events) e.at = e.date + e.run.behind;
  l.use = l.events.filter((e) => e.used).sort((a, b) => a.at - b.at);
}

const stretches = [];
for (const l of loads.values()) {
  let cur = null;
  for (const e of l.use) {
    if (!cur || e.at - cur.end > GAP_MS || (e.key && cur.key && e.key !== cur.key)) stretches.push(cur = { start: e.at, end: e.at, key: null, ua: l.ua });
    cur.end = e.at; cur.key ||= e.key;
  }
}
const sittings = [], differ = (a, b) => a && b && a !== b;
for (const s of stretches.sort((a, b) => a.start - b.start)) {
  const on = sittings.filter((x) => s.start - x.end <= GAP_MS && s.start - x.end >= -OVERLAP_MS && !differ(x.ua, s.ua) && !differ(x.key, s.key))
    .sort((a, b) => (b.key === s.key) - (a.key === s.key) || b.end - a.end)[0];   // the same name first, then the latest
  if (on) { on.end = Math.max(on.end, s.end); on.key ||= s.key; on.ua ||= s.ua; } else sittings.push(s);
}

const blank = () => ({ sittings: 0, names: 0, contributions: 0, replies: 0, withdrawn: 0, unnamedSittings: 0, unloggedNotes: 0, unusedPageLoads: 0 });
const days = new Map(), total = { counts: blank(), notes: [] };
/** Runs fn on the day of this moment and on the total, when the day is in the range. */
const count = (ms, fn) => {
  const day = dayOf(ms);
  if (!inRange(day)) return;
  if (!days.has(day)) days.set(day, { counts: blank(), notes: [] });
  fn(days.get(day)); fn(total);
};
for (const s of sittings) count(s.start, ({ counts }) => { counts.sittings++; if (!s.key) counts.unnamedSittings++; });   // on the day it began
for (const l of loads.values()) if (!l.use.length) count(l.events[0].at, ({ counts }) => { counts.unusedPageLoads++; });
for (const n of notes) count(n.at, (d) => { d.counts[!n.consent ? 'withdrawn' : n.reply ? 'replies' : 'contributions']++; if (!saved.has(n.id)) d.counts.unloggedNotes++; d.notes.push(n); });
const row = ({ counts, notes: of }) => {
  const typed = new Map();                                   // key → the name as first typed, of notes that may be shown
  for (const n of of) if (n.consent && !typed.has(n.key)) typed.set(n.key, n.name);
  return { ...counts, names: new Set(of.map((n) => n.key)).size, ...(args.names ? { nameList: [...typed.values()] } : {}) };
};

const report = {
  schema: 'glossy-xr/counts/0.1', project: args.project ? { id: projects[0].id, name: projects[0].name } : null, projects: projects.length,
  from: args.from ?? null, to: args.to ?? null, clock: args.utc ? 'utc' : 'local', timeZone: args.utc ? 'UTC' : Intl.DateTimeFormat().resolvedOptions().timeZone, gapMinutes,
  days: [...days].sort(([a], [b]) => (a < b ? -1 : 1)).map(([day, d]) => ({ day, ...row(d) })), total: row(total), limits: LIMITS,
};
if (args.json) console.log(JSON.stringify(report, null, 2));
else {
  const t = report.total, line = (first, r) => first.padEnd(12) + COLUMNS.map((c) => String(r[c] ?? c).padStart(c.length + 3)).join('');
  console.log(`${report.project ? `${report.project.name} (${report.project.id})` : `All projects (${report.projects})`}, ${report.from ?? 'the first day'} to ${report.to ?? 'the last day'}`);
  console.log(`Days in ${args.utc ? 'UTC' : `the local time of this computer (${report.timeZone})`}. A silence of more than ${gapMinutes} minutes ends a sitting.\n`);
  console.log(line('day', {}));
  for (const d of report.days) console.log(line(d.day, d));
  console.log(line('total', t));
  console.log('\nA name that comes on several days counts once in the total. A sitting counts on the day it began.');
  if (t.unnamedSittings) console.log(`Sittings without a name, because no stored note belongs to them: ${t.unnamedSittings}.`);
  if (t.unloggedNotes) console.log(`Notes that no page load in the log claims, so that no sitting was counted for them: ${t.unloggedNotes}.`);
  if (t.unusedPageLoads) console.log(`Page loads left out of the sittings, because nobody entered VR, recorded or sent a message in them: ${t.unusedPageLoads}.`);
  if (args.names) console.log(`\nNames: ${t.nameList.join(', ') || 'none'}${t.names > t.nameList.length ? `; and ${t.names - t.nameList.length} left out, on withdrawn notes only` : ''}`);
  console.log(`\nWhat these counts cannot tell:\n${LIMITS.map((l) => `- ${l}`).join('\n')}`);
}
