// Cuts a library of named thumb gestures out of recorded headset sessions, plays each clip three times through the
// emulated headset, and keeps every clip tagged with what the page read on each play.
//
// Input, one of:
//   --data <dir>       a data directory from a worn session (glossy.db with the session log, traces/<project>/<session>.ndjson
//                      with the 20 Hz head and hand trace)
//   --session <dir>    one session exported as files: events.json, an array of rows { kind, t, data } with `data` an object
//                      or a JSON string, and one trace*.ndjson with frames { t, head, rig, l, r, ... }, 25 joints per hand
// For each thumb gesture the page's own detector logged (`input:thumb`, source ours) and each label the headset gave
// (`input:microgesture`), the part of the trace around it is a candidate. A running driver (test/embodied/driver.mjs)
// replays each candidate three times. Every candidate tried goes into the library with `read`, what the page did on each
// play ('none' when it did nothing), and `agree`, true when all three plays gave what the clip carries. Keeping the clips the
// page misreads lets a run meet them as a wearer would; the driver's self-check plays one that agreed and counts both kinds.
// The library file only points into the trace files, so the recordings themselves stay where they are.
//
//   node test/embodied/driver.mjs &
//   node test/embodied/build-gestures.mjs --data <data dir> --out <data dir>/gestures.json [--port 3400] [--candidates 14] [--only <name prefix>]
//   node test/embodied/build-gestures.mjs --session <session folder> --out <file> ...
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PLAYS = 3, BEFORE_MS = 1500, AFTER_MS = 500, LABEL_BEFORE_MS = 1200, LABEL_AFTER_MS = 400;

/** A log row as { session, kind, t, ...data }, with `data` given as an object or as a JSON string. */
export function rowOf(session, kind, t, data) {
  const d = typeof data === 'string' ? (data ? JSON.parse(data) : {}) : (data || {});
  return { session, kind, t, ...d };
}

/** The frames of a trace file, keeping only the time and whether each hand was tracked. */
export function traceFrames(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => { const f = JSON.parse(l); return { t: f.t, l: !!f.l, r: !!f.r }; });
}

/**
 * A session exported as files: events.json and one trace*.ndjson in `dir`. Returns { session, events, traceFile }, the
 * events as rows from rowOf with the folder's name as their session. Throws when a file is missing or not of that shape.
 */
export function readSessionFolder(dir) {
  const session = path.basename(path.resolve(dir));
  const rows = JSON.parse(fs.readFileSync(path.join(dir, 'events.json'), 'utf8'));
  if (!Array.isArray(rows)) throw new Error(`${path.join(dir, 'events.json')} is not an array of rows`);
  const events = rows.map((r, i) => {
    if (!r || typeof r.kind !== 'string' || typeof r.t !== 'number') throw new Error(`events.json row ${i} has no kind or t`);
    return rowOf(session, r.kind, r.t, r.data);
  }).sort((a, b) => a.t - b.t);
  const traces = fs.readdirSync(dir).filter((f) => /^trace.*\.ndjson$/.test(f));
  if (traces.length !== 1) throw new Error(`${dir} must hold one trace*.ndjson, it holds ${traces.length}`);
  const traceFile = path.join(path.resolve(dir), traces[0]);
  const first = fs.readFileSync(traceFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((f) => f.l || f.r);
  const joints = first && (first.l || first.r);
  if (joints && joints.length !== 75) throw new Error(`${traceFile}: a hand has ${joints.length} numbers, not 25 joints of 3`);
  return { session, events, traceFile };
}

/** A worn session's data directory: the events from glossy.db, and the trace file for each session id. */
export function readDataDir(dir) {
  const db = new DatabaseSync(path.join(dir, 'glossy.db'), { readOnly: true });
  const events = db.prepare("select session, kind, t, data from events where kind in ('input:thumb', 'input:microgesture') order by session, t").all()
    .map((e) => rowOf(e.session, e.kind, e.t, e.data));
  const traceFiles = {};
  for (const sub of fs.readdirSync(path.join(dir, 'traces'))) for (const f of fs.readdirSync(path.join(dir, 'traces', sub))) traceFiles[f.replace('.ndjson', '')] = path.join(dir, 'traces', sub, f);
  return { events, traceFileFor: (session) => { const key = Object.keys(traceFiles).find((k) => session.startsWith(k)); return key ? traceFiles[key] : null; } };
}

/**
 * The candidate clips in a set of events, by kind: "<intent>/<hand>" for the page's own detector, "<label>/<hand>/meta" for
 * the headset's labels. `traceFor(session)` gives { file, frames } or null. A clip is a candidate when its hand is tracked
 * through the whole window and the window holds no other gesture of its kind on that hand (a brake keeps the push before it).
 */
export function findCandidates(events, traceFor) {
  const thumbs = events.filter((e) => e.kind === 'input:thumb' && (e.source ?? 'ours') === 'ours');
  const labels = events.filter((e) => e.kind === 'input:microgesture');
  const candidates = {};
  for (const e of thumbs) {
    const tr = traceFor(e.session); if (!tr) continue;
    // A brake is only read as the flick back after a push, so its clip starts before that push.
    let fromT = e.t - BEFORE_MS; const toT = e.t + AFTER_MS, key = e.hand === 'left' ? 'l' : 'r';
    if (e.intent === 'brake') { const push = thumbs.filter((x) => x.session === e.session && x.hand === e.hand && x.intent === 'push' && x.t < e.t && e.t - x.t < 4000).pop(); if (!push) continue; fromT = push.t - BEFORE_MS; }
    const win = tr.frames.filter((f) => f.t >= fromT && f.t <= toT);
    if (win.length < 30 || win.some((f) => !f[key])) continue;
    const inWin = thumbs.filter((x) => x.session === e.session && x.hand === e.hand && x.t >= fromT - 300 && x.t <= toT + 300);
    if (inWin[inWin.length - 1] !== e) continue;
    const expect = inWin.map((x) => x.intent);
    if (e.intent === 'push' && expect.length !== 1) continue;                    // a push on its own
    if (e.intent === 'brake' && expect.join() !== 'push,brake') continue;
    (candidates[`${e.intent}/${e.hand}`] ??= []).push({ trace: tr.file, fromT, toT, hand: e.hand, expect, session: e.session.slice(0, 8) });
  }
  // The headset's own labels (Meta's recogniser: swipe-left, swipe-right, swipe-forward, swipe-backward, tap-thumb). The
  // recogniser itself cannot be run here, so a clip carries the label it gave, at the moment it gave it, and the driver
  // delivers that label the way the headset does.
  for (const e of labels) {
    const tr = traceFor(e.session); if (!tr) continue;
    const fromT = e.t - LABEL_BEFORE_MS, toT = e.t + LABEL_AFTER_MS, key = e.hand === 'left' ? 'l' : 'r';
    const win = tr.frames.filter((f) => f.t >= fromT && f.t <= toT);
    if (win.length < 24 || win.some((f) => !f[key])) continue;
    if (labels.some((x) => x !== e && x.session === e.session && x.hand === e.hand && x.t >= fromT - 300 && x.t <= toT + 300)) continue;   // one label in the clip
    (candidates[`${e.gesture}/${e.hand}/meta`] ??= []).push({ trace: tr.file, fromT, toT, hand: e.hand, meta: [{ t: e.t, hand: e.hand, gesture: e.gesture }], session: e.session.slice(0, 8) });
  }
  return candidates;
}

/** The library's name for a kind of candidate: "left-swipe-right" for a label, "push" or "push-right" for the page's detector. */
export function gestureName(kind) {
  const [intent, hand, byMeta] = kind.split('/');
  return byMeta ? `${hand}-${intent}` : hand === 'left' ? intent : `${intent}-right`;
}

/** n candidates spread evenly over the list. */
export const spread = (list, n) => list.length <= n ? list : Array.from({ length: n }, (_, i) => list[Math.floor(i * list.length / n)]);

async function main() {
  const arg = (name, dflt) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : dflt; };
  const DATA = arg('data'), SESSION = arg('session');
  if (!DATA === !SESSION) { console.error('give one of --data <dir> or --session <dir>'); process.exit(2); }
  const OUT = path.resolve(arg('out', path.join(path.resolve(DATA || SESSION), 'gestures.json')));
  const DRIVER = `http://localhost:${arg('port', 3400)}`;
  const PER_KIND = Number(arg('candidates', 14));

  const traces = {};
  let events, traceFor;
  if (SESSION) {
    const s = readSessionFolder(SESSION); events = s.events;
    traceFor = () => (traces[s.traceFile] ??= { file: s.traceFile, frames: traceFrames(s.traceFile) });
  } else {
    const d = readDataDir(path.resolve(DATA)); events = d.events;
    traceFor = (session) => { const file = d.traceFileFor(session); return file ? (traces[file] ??= { file, frames: traceFrames(file) }) : null; };
  }
  const candidates = findCandidates(events, traceFor);

  const act = async (body) => (await fetch(`${DRIVER}/checker/act`, { method: 'POST', body: JSON.stringify(body) })).json();
  const thumbs = async () => (await (await fetch(`${DRIVER}/checker/state`)).json()).thumb;
  const micros = async () => (await (await fetch(`${DRIVER}/checker/state`)).json()).micro;
  const said = (list) => list.join() || 'none';

  const only = arg('only'); const library = only && fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : {}, report = {};
  for (const [kind, list] of Object.entries(candidates)) {
    const name = gestureName(kind), byMeta = kind.endsWith('/meta'), intent = kind.split('/')[0];
    if (only && !name.startsWith(only)) continue;
    const tried = spread(list, PER_KIND), clips = [];
    for (const c of tried) {
      if (byMeta) {   // what the page read: the label it logged, and its own detector's reading of the motion
        const read = [], ours = [];
        for (let i = 0; i < PLAYS; i++) {
          const b1 = (await thumbs()).length, b2 = (await micros()).length;
          await act({ replay: { trace: c.trace, fromT: c.fromT, toT: c.toT, head: false, hands: [c.hand], meta: c.meta }, wait: 1700 });
          read.push(said((await micros()).slice(b2).filter((x) => x.hand === c.hand).map((x) => x.gesture)));
          ours.push((await thumbs()).slice(b1).filter((x) => x.hand === c.hand && x.source === 'ours').map((x) => x.intent).join());
        }
        // agree is the rule the builder kept clips by before: the label once on every play, and the motion read alike each time
        const agree = read.every((r) => r === intent) && ours.every((r) => r === ours[0]);
        clips.push({ trace: c.trace, fromT: c.fromT, toT: c.toT, hand: c.hand, meta: c.meta, ours: ours[0] ? ours[0].split(',') : [], read, oursRead: ours.map((r) => r || 'none'), agree });
        continue;
      }
      const read = [];
      for (let i = 0; i < PLAYS; i++) {
        const before = (await thumbs()).length;
        await act({ replay: { trace: c.trace, fromT: c.fromT, toT: c.toT, head: false, hands: [c.hand] }, wait: 1700 });   // the wait lets the detector forget the last slide
        read.push(said((await thumbs()).slice(before).filter((x) => x.hand === c.hand && x.source === 'ours').map((x) => x.intent)));
      }
      clips.push({ trace: c.trace, fromT: c.fromT, toT: c.toT, hand: c.hand, expect: c.expect, read, agree: read.every((r) => r === c.expect.join()) });
    }
    report[name] = { inSessions: list.length, tried: tried.length, readAsIntended: clips.filter((c) => c.agree).length, misread: clips.filter((c) => !c.agree).length };
    if (clips.length) library[name] = clips;
    console.log(name, JSON.stringify(report[name]));
  }
  fs.writeFileSync(OUT, JSON.stringify(library, null, 1));
  console.log(`wrote ${OUT}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
