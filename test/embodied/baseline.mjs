// A fixed set of scripted tasks run against a driver that is already running, so the same numbers can be compared
// before and after a change. It talks to the driver over HTTP only and prints one JSON object. It is a measurement:
// the exit code is 0 when the run completes, whatever it measured. It is 1 when the driver cannot be reached, or stops
// answering during the run; then the JSON holds what was gathered so far and an `aborted` field.
//
//   node test/embodied/driver.mjs --port 3400 ...          (in another terminal; wait for "headset driver ready")
//   node test/embodied/baseline.mjs --port 3400 [--objects a,b,c] [--targets 6]
//
// Targets. The driver's /checker/state does not list the scene's objects or where they are. It lists the notes,
// each with the object it is on and its anchor point. So a target's position comes from, in this order:
//   1. the --objects entry itself, written name@x:y:z (scene metres), for example --objects lamp@1.2:0.9:-2;
//   2. the anchor of an existing note on that object, from /checker/state;
//   3. a table of points on the page's built-in room (pot, table, chest, walls, floor), when the name is in it.
// Without --objects, the targets are the built-in room's, so a run on a model needs --objects with positions.
// --targets caps how many targets are tried (6 by default).
//
// Tasks:
//   speakToNote  look at each target, say one sentence, and count the new notes and the object each is on
//   pauses       two sentences with a 2.7 s pause between them (expect two notes), then with a 1 s pause (expect one)
//   play         for up to 3 notes at least 0.3 m apart, aim the right hand at the note's mark, pinch and release, and
//                check that `heard` holds the note's own words and that the page started that note
//   silence      wait 15 s without speaking (expect no note)
//
// After each step the script waits until the page has settled: nothing pending, no note being recorded or saved, and
// the number of notes unchanged for a second. A note is counted once, in the step that made it.

const arg = (name, dflt) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : dflt; };
const PORT = Number(arg('port', 3400));
const BASE = `http://127.0.0.1:${PORT}`;
const N = Number(arg('targets', 6));
const SENTENCE = 'This part looks worn and should be checked again.';
const CALL_MS = 60_000;          // a call the driver has not answered in this time ends the run
const SETTLE_MAX_MS = 20_000;    // the longest wait for the page to settle after a step
const STEADY_MS = 1000;          // the number of notes must stay the same this long
const TRANSCRIPT_MAX_MS = 30_000;   // the longest wait for the notes' transcripts before play
// The status line while a note is being recorded or saved, in English and Turkish (shared/strings.js).
const BUSY = /^(recording|talking|saving)|kayıt yapılıyor|yanıt kaydı|konuşuyorsunuz|kaydediliyor/;

// Points on the page's built-in room (client/src/main.js): a 6 m room, a table with a pot on it, a chest.
const ROOM = [
  ['pot', [0, 0.94, -1.2]],
  ['table', [0.5, 0.79, -1.0]],
  ['chest', [-2, 0.45, 0.5]],
  ['walls', [0, 1.6, -3]],
  ['walls', [3, 1.4, 0.2]],
  ['floor', [0.6, 0, -0.4]],
];

const rad = Math.PI / 180;
const r1 = (v) => Math.round(v * 10) / 10, r3 = (v) => Math.round(v * 1000) / 1000;
const rotY = (v, a) => { const c = Math.cos(a), s = Math.sin(a); return [v[0] * c + v[2] * s, v[1], -v[0] * s + v[2] * c]; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The driver did not answer: the connection failed or the call timed out. The run stops.
class DriverGone extends Error {}
async function call(path, body) {
  let res, out;
  try {
    res = await fetch(BASE + path, { ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }), signal: AbortSignal.timeout(CALL_MS) });
    out = await res.json();
  } catch (e) {
    if (e instanceof SyntaxError) throw new Error(`${path}: the driver's answer is not JSON`);
    throw new DriverGone(`${path}: ${e.name === 'TimeoutError' ? `no answer within ${CALL_MS / 1000} s` : e.cause?.code || e.message}`);
  }
  if (!res.ok) throw new Error(`${path} ${JSON.stringify(body)}: ${out.error || res.status}`);
  return out;
}
const act = (cmd) => call('/act', cmd);
const state = () => call('/checker/state');

// A scene point in the play area's space, where the head and hands are given. The rig is [x, z, turn in radians, y].
const toLocal = (p, rig) => rotY([p[0] - rig[0], p[1] - (rig[3] ?? 0), p[2] - rig[1]], -rig[2]);
// Yaw (degrees, left positive) and pitch (up positive) from a point to a target. Forward for yaw θ is (-sin θ, -cos θ).
const angles = (from, to) => { const d = [to[0] - from[0], to[1] - from[1], to[2] - from[2]]; return { yaw: Math.atan2(-d[0], -d[2]) / rad, pitch: Math.atan2(d[1], Math.hypot(d[0], d[2])) / rad }; };
const brief = (a) => ({ id: a.id, objectId: a.objectId ?? null, at: a.at?.map(r3), ms: a.ms, transcript: a.transcript ?? null });
const words = (t) => (t || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];

// The notes in `after` that are not in `before` and were not counted in an earlier step. They are counted now.
const counted = new Set();
const newNotes = (before, after) => {
  const seen = new Set(before.annotations.map((a) => a.id));
  const made = after.annotations.filter((a) => !seen.has(a.id) && !counted.has(a.id));
  for (const a of made) counted.add(a.id);
  return made;
};
// The sentences the script says, so play can prefer notes that hold its own words.
const spoken = new Set();
const say = (text) => { for (const w of words(text.replace(/\[\[[^\]]*\]\]/g, ' '))) spoken.add(w); return text; };

// Wait until the page has nothing pending and is not recording or saving, then until the number of notes has stayed
// the same for STEADY_MS. Gives the last state. A page that does not settle within SETTLE_MAX_MS is a failure.
async function settle(failures, where) {
  const t0 = Date.now();
  let s = await state(), count = s.annotations.length, countSince = Date.now(), quietSince = null;
  for (;;) {
    const now = Date.now();
    if (s.annotations.length !== count) { count = s.annotations.length; countSince = now; }
    const quiet = s.page.pending === 0 && !BUSY.test(s.page.status || '');
    quietSince = quiet ? quietSince ?? now : null;
    if (quiet && now - Math.max(quietSince, countSince) >= STEADY_MS) return s;
    if (now - t0 > SETTLE_MAX_MS) { failures.push({ ...where, problem: `the page did not settle within ${SETTLE_MAX_MS / 1000} s`, status: s.page.status, pending: s.page.pending }); return s; }
    await sleep(250);
    s = await state();
  }
}

function targetsFrom(s) {
  const fromNotes = new Map(); for (const a of s.annotations) if (a.objectId && a.at && !fromNotes.has(a.objectId)) fromNotes.set(a.objectId, a.at);
  const list = arg('objects');
  if (!list) return ROOM.map(([name, at]) => ({ name, at, from: 'built-in room' }));
  return list.split(',').map((e) => e.trim()).filter(Boolean).map((e) => {
    const [name, pos] = e.split('@');
    if (pos) { const at = pos.split(':').map(Number); if (at.length === 3 && at.every(Number.isFinite)) return { name, at, from: 'option' }; }
    if (fromNotes.has(name)) return { name, at: fromNotes.get(name), from: 'existing note' };
    const room = ROOM.find(([n]) => n === name); if (room) return { name, at: room[1], from: 'built-in room' };
    return { name, at: null, from: 'none' };
  });
}

async function lookAt(target, s) {
  const head = [s.page.head.x, s.page.head.y, s.page.head.z], local = toLocal(target, s.page.rig);
  const { yaw, pitch } = angles(head, local);
  await act({ look: { yaw: r1(yaw), pitch: r1(pitch) }, wait: 600 });
  return { yaw: r1(yaw), pitch: r1(pitch), head, local };
}

async function speakToNote(failures) {
  let s = await settle(failures, { task: 'speakToNote', step: 'start' });
  const targets = targetsFrom(s);
  const out = { targets: 0, made: 0, expected: 0, onTarget: 0, notes: [] };
  for (const t of targets.slice(0, N)) {
    if (!t.at) { failures.push({ task: 'speakToNote', target: t.name, problem: 'no position for this object: give it as name@x:y:z' }); continue; }
    out.targets++; out.expected++;
    const before = s, aim = await lookAt(t.at, s);
    const reply = await act({ say: say(SENTENCE), wait: 500 });
    const after = await settle(failures, { task: 'speakToNote', target: t.name }), made = newNotes(before, after);
    s = after;
    out.made += made.length;
    const right = made.filter((a) => a.objectId === t.name).length; out.onTarget += right;
    out.notes.push({ target: t.name, from: t.from, yaw: aim.yaw, pitch: aim.pitch, made: made.map(brief) });
    if (made.length !== 1 || right !== 1) failures.push({ task: 'speakToNote', target: t.name, targetAt: t.at, yaw: aim.yaw, pitch: aim.pitch, said: reply.did, notes: made.map(brief), status: after.page.status, frame: reply.frame });
  }
  return { notesMade: out.made, notesExpected: out.expected, correctObject: out.onTarget, ofNotes: out.made, targetsTried: out.targets, notes: out.notes };
}

async function pauses(failures) {
  const out = {};
  let before = await settle(failures, { task: 'pauses', step: 'start' });
  for (const [name, ms, expect] of [['pause2700', 2700, 2], ['pause1000', 1000, 1]]) {
    const text = `The first part is here. [[slnc ${ms}]] The second part is over there.`;
    const reply = await act({ look: { yaw: 0, pitch: -20 }, say: say(text), wait: 500 });
    const after = await settle(failures, { task: 'pauses', case: name }), made = newNotes(before, after);
    before = after;
    out[name] = { notesMade: made.length, notesExpected: expect, notes: made.map(brief) };
    if (made.length !== expect) failures.push({ task: 'pauses', case: name, text, yaw: 0, pitch: -20, expected: expect, notes: made.map(brief), said: reply.did, status: after.page.status, frame: reply.frame });
  }
  return out;
}

async function play(failures) {
  let s0 = await settle(failures, { task: 'play', step: 'start' });
  // The server transcribes a note after saving it, so wait until the notes have their transcripts (null until then).
  const t0 = Date.now();
  while (s0.annotations.some((a) => a.at && a.transcript == null) && Date.now() - t0 < TRANSCRIPT_MAX_MS) { await sleep(1000); s0 = await state(); }
  // Notes whose words the script itself spoke come first, then other notes with words, then notes with none; newest first in each.
  const ours = (a) => { const w = [...new Set(words(a.transcript))]; return w.length > 0 && w.filter((x) => spoken.has(x)).length >= 0.8 * w.length; };
  const rank = (a) => (ours(a) ? 0 : words(a.transcript).length ? 1 : 2);
  const candidates = s0.annotations.map((a, i) => ({ a, i })).filter(({ a }) => a.at).sort((x, y) => rank(x.a) - rank(y.a) || y.i - x.i).map(({ a }) => a);
  // at least 0.3 m apart: marks closer than that are drawn as a bunch, a little off their anchors
  const notes = [];
  for (const a of candidates) {
    if (notes.length < 3 && notes.every((b) => Math.hypot(a.at[0] - b.at[0], a.at[1] - b.at[1], a.at[2] - b.at[2]) >= 0.3)) notes.push(a);
  }
  const out = { tried: 0, heard: 0, noTranscript: 0, started: 0, made: 0, results: [] };
  let before = s0;
  for (const n of notes) {
    out.tried++;
    let s = await state();
    const look = await lookAt(n.at, s);
    s = await state();
    // the right hand raised in front of the chest, then its ray turned at the mark from where the hand is
    const at = [0.2, -0.3, 0.4], yawH = s.page.head.yaw * rad;
    const off = rotY([at[0], at[1], -at[2]], yawH), hand = [s.page.head.x + off[0], s.page.head.y + off[1], s.page.head.z + off[2]];
    const a = angles(hand, toLocal(n.at, s.page.rig)), aim = [r1(a.yaw - s.page.head.yaw), r1(a.pitch)];
    await act({ hand: { side: 'right', at, pose: 'point', aim }, wait: 500 });
    const playedBefore = (await state()).played.length;
    const press = await act({ hand: { side: 'right', pinch: true }, wait: 200 });
    const release = await act({ hand: { side: 'right', pinch: false }, wait: Math.min(15000, (n.ms || 4000) + 1500) });
    const after = await state();
    const started = after.played.slice(playedBefore).map((p) => p.id);
    const heard = [...press.heard, ...release.heard];
    // heard: the words heard include at least 80% of the distinct words in the note's own transcript.
    // A note without words cannot be checked this way, so it is counted under noTranscript and never as heard.
    const got = new Set(heard.flatMap((h) => words(h.words))), want = [...new Set(words(n.transcript))];
    const ok = want.length ? want.filter((w) => got.has(w)).length >= 0.8 * want.length : null, rightOne = started.includes(n.id);
    if (ok) out.heard++; if (ok === null) out.noTranscript++; if (rightOne) out.started++;
    out.results.push({ note: n.id, objectId: n.objectId, transcript: n.transcript ?? null, spokenByScript: rank(n) === 0, heard: heard.map((h) => h.words), playStarted: started });
    if (ok === false || !rightOne) failures.push({ task: 'play', note: n.id, mark: n.at.map(r3), yaw: look.yaw, pitch: look.pitch, handAt: at, handAim: aim, heard, playStarted: started, status: after.page.status, frame: release.frame });
    await act({ hand: { side: 'right', at: [0.2, -0.55, 0.25], pose: 'default' }, wait: 300 });
    const settled = await settle(failures, { task: 'play', note: n.id }), made = newNotes(before, settled);
    before = settled; out.made += made.length;
    if (made.length) failures.push({ task: 'play', note: n.id, problem: 'a note was made while playing', notes: made.map(brief) });
  }
  return { notesTried: out.tried, heard: out.heard, noTranscript: out.noTranscript, rightNoteStarted: out.started, notesMade: out.made, results: out.results };
}

async function silence(failures) {
  const before = await settle(failures, { task: 'silence', step: 'start' });
  const reply = await act({ look: { yaw: 0, pitch: -10 }, wait: 15000 });
  const after = await settle(failures, { task: 'silence' }), made = newNotes(before, after);
  if (made.length) failures.push({ task: 'silence', yaw: 0, pitch: -10, notes: made.map(brief), status: after.page.status, frame: reply.frame });
  return { notesMade: made.length, notesExpected: 0 };
}

let first;
try { first = await state(); } catch (e) { console.error(`the driver does not answer on ${BASE}: ${e.message}`); process.exit(1); }
const t0 = Date.now(), failures = [], result = { driver: BASE, startedAt: new Date().toISOString(), notesAtStart: first.annotations.length };
for (const [name, task] of [['speakToNote', speakToNote], ['pauses', pauses], ['play', play], ['silence', silence]]) {
  try { result[name] = await task(failures); } catch (e) {
    if (e instanceof DriverGone) { result.aborted = { task: name, error: e.message }; break; }
    result[name] = { error: String(e.message || e) }; failures.push({ task: name, error: String(e.message || e) });
  }
}
const last = result.aborted ? null : await state().catch(() => null);
Object.assign(result, { seconds: Math.round((Date.now() - t0) / 1000), frameRate: last?.page.hz ?? null, handDropouts: last?.dropped ?? null, pageErrors: last?.pageErrors ?? null, failures });
console.log(JSON.stringify(result, null, 2));
if (result.aborted) process.exitCode = 1;
