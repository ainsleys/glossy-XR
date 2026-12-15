// A fixed set of scripted tasks run against a driver that is already running, so the same numbers can be compared
// before and after a change. It talks to the driver over HTTP only and prints one JSON object. It is a measurement:
// the exit code is 0 unless the driver cannot be reached.
//
//   node test/embodied/driver.mjs --port 3400 ...          (in another terminal; wait for "headset driver ready")
//   node test/embodied/baseline.mjs --port 3400 [--objects a,b,c] [--targets 6]
//
// Targets. The driver's /checker/state does not list the scene's objects or where they are. It lists the notes,
// each with the object it is on and its anchor point. So a target's position comes from, in this order:
//   1. the --objects entry itself, written name@x:y:z (scene metres), for example --objects lamp@1.2:0.9:-2;
//   2. the anchor of an existing note on that object, from /checker/state;
//   3. a table of points on the page's built-in room (pot, table, chest, walls, floor), used when no --model is loaded.
// Without --objects, the targets are the built-in room's, so a run on a model needs --objects with positions.
//
// Tasks:
//   speakToNote  look at each target, say one sentence, and count the new notes and the object each is on
//   pauses       two sentences with a 2.7 s pause between them (expect two notes), then with a 1 s pause (expect one)
//   play         for up to 3 notes at least 0.3 m apart, aim the right hand at the note's mark, pinch and release, and
//                check that `heard` holds the note's own words and that the page started that note
//   silence      wait 15 s without speaking (expect no note)

const arg = (name, dflt) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : dflt; };
const PORT = Number(arg('port', 3400));
const BASE = `http://127.0.0.1:${PORT}`;
const N = Number(arg('targets', 6));
const SENTENCE = 'This part looks worn and should be checked again.';
const SETTLE_MS = 5000;   // after speech: the 2 s pause that ends a note, then saving and the upload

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

async function call(path, body) {
  const res = await fetch(BASE + path, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) });
  const out = await res.json();
  if (!res.ok) throw new Error(`${path} ${JSON.stringify(body)}: ${out.error || res.status}`);
  return out;
}
const act = (cmd) => call('/act', cmd);
const state = () => call('/checker/state');

// A scene point in the play area's space, where the head and hands are given. The rig is [x, z, turn in radians].
const toLocal = (p, rig) => { const d = rotY([p[0] - rig[0], p[1], p[2] - rig[1]], -rig[2]); return d; };
// Yaw (degrees, left positive) and pitch (up positive) from a point to a target. Forward for yaw θ is (-sin θ, -cos θ).
const angles = (from, to) => { const d = [to[0] - from[0], to[1] - from[1], to[2] - from[2]]; return { yaw: Math.atan2(-d[0], -d[2]) / rad, pitch: Math.atan2(d[1], Math.hypot(d[0], d[2])) / rad }; };
const newNotes = (before, after) => { const seen = new Set(before.annotations.map((a) => a.id)); return after.annotations.filter((a) => !seen.has(a.id)); };
const brief = (a) => ({ id: a.id, objectId: a.objectId ?? null, at: a.at?.map(r3), ms: a.ms, transcript: a.transcript ?? null });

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
  let s = await state();
  const targets = targetsFrom(s);
  const out = { targets: 0, made: 0, expected: 0, onTarget: 0, notes: [] };
  for (const t of targets.slice(0, N)) {
    if (!t.at) { failures.push({ task: 'speakToNote', target: t.name, problem: 'no position for this object: give it as name@x:y:z' }); continue; }
    out.targets++; out.expected++;
    s = await state();
    const before = s, aim = await lookAt(t.at, s);
    const reply = await act({ say: SENTENCE, wait: SETTLE_MS });
    const after = await state(), made = newNotes(before, after);
    out.made += made.length;
    const right = made.filter((a) => a.objectId === t.name).length; out.onTarget += right;
    out.notes.push({ target: t.name, from: t.from, yaw: aim.yaw, pitch: aim.pitch, made: made.map(brief) });
    if (made.length !== 1 || right !== 1) failures.push({ task: 'speakToNote', target: t.name, targetAt: t.at, yaw: aim.yaw, pitch: aim.pitch, said: reply.did, notes: made.map(brief), status: after.page.status, frame: reply.frame });
  }
  return { notesMade: out.made, notesExpected: out.expected, correctObject: out.onTarget, ofNotes: out.made, targetsTried: out.targets, notes: out.notes };
}

async function pauses(failures) {
  const out = {};
  for (const [name, ms, expect] of [['pause2700', 2700, 2], ['pause1000', 1000, 1]]) {
    const before = await state();
    const text = `The first part is here. [[slnc ${ms}]] The second part is over there.`;
    const reply = await act({ look: { yaw: 0, pitch: -20 }, say: text, wait: SETTLE_MS });
    const after = await state(), made = newNotes(before, after);
    out[name] = { notesMade: made.length, notesExpected: expect, notes: made.map(brief) };
    if (made.length !== expect) failures.push({ task: 'pauses', case: name, text, yaw: 0, pitch: -20, expected: expect, notes: made.map(brief), said: reply.did, status: after.page.status, frame: reply.frame });
  }
  return out;
}

async function play(failures) {
  const s0 = await state();
  // newest first, at least 0.3 m apart: marks closer than that are drawn as a bunch, a little off their anchors
  const notes = [];
  for (const a of s0.annotations.filter((x) => x.at).reverse()) {
    if (notes.length < 3 && notes.every((b) => Math.hypot(a.at[0] - b.at[0], a.at[1] - b.at[1], a.at[2] - b.at[2]) >= 0.3)) notes.push(a);
  }
  const out = { tried: 0, heard: 0, started: 0, results: [] };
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
    // heard: the words heard include at least 80% of the distinct words in the note's own transcript (or any sound, when the note has no transcript)
    const words = (t) => (t || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
    const got = new Set(heard.flatMap((h) => words(h.words))), want = [...new Set(words(n.transcript))];
    const ok = want.length ? want.filter((w) => got.has(w)).length >= 0.8 * want.length : heard.length > 0, rightOne = started.includes(n.id);
    if (ok) out.heard++; if (rightOne) out.started++;
    out.results.push({ note: n.id, objectId: n.objectId, heard: heard.map((h) => h.words), playStarted: started });
    if (!ok || !rightOne) failures.push({ task: 'play', note: n.id, mark: n.at.map(r3), yaw: look.yaw, pitch: look.pitch, handAt: at, handAim: aim, heard, playStarted: started, status: after.page.status, frame: release.frame });
    await act({ hand: { side: 'right', at: [0.2, -0.55, 0.25], pose: 'default' }, wait: 300 });
  }
  return { notesTried: out.tried, heard: out.heard, rightNoteStarted: out.started, results: out.results };
}

async function silence(failures) {
  const before = await state();
  const reply = await act({ look: { yaw: 0, pitch: -10 }, wait: 15000 });
  const after = await state(), made = newNotes(before, after);
  if (made.length) failures.push({ task: 'silence', yaw: 0, pitch: -10, notes: made.map(brief), status: after.page.status, frame: reply.frame });
  return { notesMade: made.length, notesExpected: 0 };
}

let first;
try { first = await state(); } catch (e) { console.error(`the driver does not answer on ${BASE}: ${e.message}`); process.exit(1); }
const t0 = Date.now(), failures = [], result = { driver: BASE, startedAt: new Date().toISOString(), notesAtStart: first.annotations.length };
for (const [name, task] of [['speakToNote', speakToNote], ['pauses', pauses], ['play', play], ['silence', silence]]) {
  try { result[name] = await task(failures); } catch (e) { result[name] = { error: String(e.message || e) }; failures.push({ task: name, error: String(e.message || e) }); }
}
const last = await state().catch(() => null);
Object.assign(result, { seconds: Math.round((Date.now() - t0) / 1000), frameRate: last?.page.hz ?? null, handDropouts: last?.dropped ?? null, pageErrors: last?.pageErrors ?? null, failures });
console.log(JSON.stringify(result, null, 2));
