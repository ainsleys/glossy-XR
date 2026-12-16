// Measures playing notes in the emulated headset: aiming and pinching at a note by distance, notes in a bunch, loudness
// by distance, the two hands' rays, the status card, and what controls a playing note. It talks to a driver that is
// already running (test/embodied/driver.mjs) and to that driver's API server, and prints one JSON object. It is a
// measurement, not a pass/fail test: the exit code is 0 when the run completes, whatever it measured.
//
//   node test/embodied/driver.mjs --port 3400 --api-port 3310 ...       (in another terminal; wait for "headset driver ready")
//   node test/embodied/playback-baseline.mjs --port 3400 --api-port 3310 [--tasks A,B,C,D,E,F] [--tries 5]
//        [--distances 0.6,1,2,3.5] [--loud-distances 0.6,1,2,3.5,6] [--pinch-clips <file.json>]
//        [--bunch-object x:y:z] [--bunch-distances 1,2.5]
//
// Most notes are put in place through the API server (POST /api/projects/:id/annotations) with a spoken sentence made by
// the macOS `say` command, so that a note can sit exactly where a measurement needs it. Task B makes its notes the way a
// wearer does, by looking at a point and speaking. Each note's author field is a short tag, so the status line names it.
//
// The hand rays come from the page's own trace (`rray`, `lray`: the ray the page aims with, 20 times a second), which
// the page posts to the API server once a second. Angles are between that ray and the line from its origin to the
// mark. Page times (trace `t`, the session log) are the page's performance.now().
//
// --pinch-clips names a JSON list of real right-hand pinches cut from worn traces: [{ trace, fromT, toT, closeT }].
// closeT is the time of the trace frame that ends the largest fall of the thumb-to-index gap from one frame to the
// next. Times are on the trace's own clock, in ms. An entry may also carry selectT, the time of the select that the
// worn session logged, and the row then reports it. Without the list, task A runs the scripted pinch only.
// For a recorded pinch the script first replays the clip without a pinch, reads where the replayed ray points 400 ms
// before closeT, and puts the note on that ray at the wanted distance. It then replays the clip again with the pinch.
// In that replay the driver reads the pinch off the gap (test/embodied/pinch-rule.mjs). It reports for each pinch the
// contact, the select's start 50 ms of trace time later, and the end. The script reads the ray angles at the select's
// start and end. When the driver reports no pinch, it uses the time of the first play:start in the session log, and
// the release is unknown.
//
// Tasks:
//   A  picking by distance: scripted pinch (the hand shape changes, the ray does not move), then recorded pinches
//   B  a bunch of four notes made by speaking at one object from one head pose; aim at each drawn mark of the opened ring
//   C  loudness of one note by distance, played through the page's control channel
//   D  the two hands' rays: which label shows, and which note a right pinch plays
//   E  the status card and the mark: where the card sits in the view, picking under it, and when the "near" line shows
//   F  control over a playing note: pinch again, another note, stepping away, the end, replay
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const arg = (name, dflt) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : dflt; };
const BASE = `http://127.0.0.1:${Number(arg('port', 3400))}`;
const API = `http://127.0.0.1:${Number(arg('api-port', 3310))}`;
const TASKS = arg('tasks', 'A,B,C,D,E,F').split(',');
const TRIES = Number(arg('tries', 5));
const nums = (s) => s.split(',').map(Number);
const DISTANCES = nums(arg('distances', '0.6,1,2,3.5'));
const LOUD_DISTANCES = nums(arg('loud-distances', '0.6,1,2,3.5,6'));
const BUNCH_DISTANCES = nums(arg('bunch-distances', '1,2.5'));
const BUNCH_OBJECT = arg('bunch-object') ? arg('bunch-object').split(':').map(Number) : null;
const CLIPS = arg('pinch-clips') ? JSON.parse(fs.readFileSync(arg('pinch-clips'), 'utf8')) : [];
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'playback-baseline-'));
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));

const rad = Math.PI / 180;
const r1 = (v) => (v == null ? null : Math.round(v * 10) / 10), r3 = (v) => Math.round(v * 1000) / 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], len = (v) => Math.hypot(...v), norm = (v) => { const l = len(v); return v.map((x) => x / l); };
const angDeg = (a, b) => Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) / rad;
const rotY = (v, a) => { const c = Math.cos(a), s = Math.sin(a); return [v[0] * c + v[2] * s, v[1], -v[0] * s + v[2] * c]; };
const anglesTo = (from, to) => { const d = sub(to, from); return { yaw: Math.atan2(-d[0], -d[2]) / rad, pitch: Math.atan2(d[1], Math.hypot(d[0], d[2])) / rad }; };
const fwd = (yawDeg) => [-Math.sin(yawDeg * rad), 0, -Math.cos(yawDeg * rad)];

async function call(base, p, body, { raw = false, method } = {}) {
  const init = body === undefined ? { method: method || 'GET' } : body instanceof FormData ? { method: 'POST', body } : { method: method || 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
  // One retry: after a long synchronous step (making a spoken clip) the kept connection may have been closed by the server.
  const once = () => fetch(base + p, { ...init, signal: AbortSignal.timeout(90_000) });
  const res = await once().catch((e) => { if (init.method === 'GET') return once(); throw e; });
  if (!res.ok) throw new Error(`${p}: ${res.status} ${await res.text()}`);
  return raw ? res.text() : res.status === 204 ? null : res.json();
}
const act = (cmd) => call(BASE, '/act', cmd);
const cact = (cmd) => call(BASE, '/checker/act', cmd);
const state = () => call(BASE, '/checker/state');
let PROJECT = null;
const api = (p, body, o) => call(API, `/api/projects/${PROJECT}${p}`, body, o);

// ---- notes put in place through the API ----------------------------------------------------------------------------
const clipCache = new Map();
function clipFor(text) {
  if (clipCache.has(text)) return clipCache.get(text);
  const wav = path.join(TMP, `c${clipCache.size}.wav`), m4a = wav.replace('.wav', '.m4a');
  execFileSync('say', ['--file-format=WAVE', '--data-format=LEI16@22050', '-o', wav, '--', text]);
  execFileSync('afconvert', ['-f', 'm4af', '-d', 'aac', wav, m4a]);
  const b = fs.readFileSync(wav), n = (b.length - 44) / 2; let s = 0; for (let i = 0; i < n; i++) { const v = b.readInt16LE(44 + 2 * i) / 32768; s += v * v; }
  const c = { file: m4a, ms: Math.round((n / 22050) * 1000), rms: +Math.sqrt(s / n).toFixed(3) };
  clipCache.set(text, c); return c;
}
const SENTENCES = ['The window frame here was painted blue in the spring.', 'This shelf held the oldest books in the house.', 'A crack runs along the plaster above this door.', 'The lamp was brought from the market by my uncle.', 'Water came through the ceiling at this corner.'];
async function addNote(at, tag, text = SENTENCES[0]) {
  const c = clipFor(text), before = (await state()).page.markers;
  const form = new FormData();
  form.append('audio', new Blob([fs.readFileSync(c.file)], { type: 'audio/mp4' }), 'note.m4a');
  for (const [k, v] of Object.entries({ x: at[0], y: at[1], z: at[2], author: tag, consent: 'true', durationMs: c.ms })) form.append(k, String(v));
  const rec = await api('/annotations', form);
  for (let i = 0; i < 40 && (await state()).page.markers <= before; i++) await sleep(150);
  await sleep(1200);                                       // the page decodes the audio after the marker appears; play() refuses until then
  return { id: rec.id, tag, at, ms: c.ms, text };
}
const removeNote = (n) => api(`/annotations/${n.id}`, undefined, { method: 'DELETE' }).catch(() => {});
const control = (action, args = {}) => api('/control', { action, args });

// ---- the page's trace and log --------------------------------------------------------------------------------------
async function traceFrames(sinceT) {
  await sleep(1300);                                       // the page posts its trace once a second
  const list = await api('/traces');
  if (!list.length) return [];
  const s = list.sort((a, b) => (a.modified < b.modified ? 1 : -1))[0].session;
  return (await api(`/traces/${s}`, undefined, { raw: true })).split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((f) => f.t >= sinceT);
}
// Events of a kind since a page time, each given once over the whole run, so a late lower bound on the clock does not
// count an earlier step's event again.
const seenEvents = new Set();
async function events(kind, sinceT) {
  await state();                                           // the page flushes its log when the checker reads its state
  return (await api('/events')).filter((e) => e.kind === kind && e.t >= sinceT).filter((e) => { const k = `${e.t}:${e.kind}:${JSON.stringify(e.data)}`; if (seenEvents.has(k)) return false; seenEvents.add(k); return true; });
}
// A lower bound on the page clock: the newest logged event or trace frame, after the page has flushed its log.
async function pageNow() {
  await state();
  const ev = await api('/events?limit=50000'), list = await api('/traces');
  let t = ev.length ? ev[ev.length - 1].t : 0;
  if (list.length) { const s = list.sort((a, b) => (a.modified < b.modified ? 1 : -1))[0].session, lines = (await api(`/traces/${s}`, undefined, { raw: true })).trim().split('\n'); t = Math.max(t, JSON.parse(lines[lines.length - 1]).t); }
  return t;
}
const near = (frames, t) => frames.reduce((b, f) => (!b || Math.abs(f.t - t) < Math.abs(b.t - t) ? f : b), null);
const rayAngle = (ray, mark) => (ray ? angDeg(ray.slice(3), norm(sub(mark, ray.slice(0, 3)))) : null);
const gapMm = (j) => (j ? Math.hypot(j[12] - j[27], j[13] - j[28], j[14] - j[29]) * 1000 : null);
const tagOf = (status) => { const m = /\b(T\d+[a-z]?)\b/.exec(status || ''); return m ? m[1] : null; };
const labelKind = (status) => (!status ? 'none' : /^near:/.test(status) ? 'near' : /to stop$/.test(status) ? 'hoverStop' : /to play$/.test(status) ? 'hover' : /^▶/.test(status) ? 'playing' : 'other');

// ---- the body --------------------------------------------------------------------------------------------------------
const head = async () => { const s = await state(); return { at: [s.page.head.x, s.page.head.y, s.page.head.z], yaw: s.page.head.yaw, pitch: s.page.head.pitch, s }; };
async function moveHeadTo(x, z) {
  await act({ look: { yaw: 0, pitch: 0 }, wait: 100 });
  const h = await head();
  await act({ step: { forward: -(z - h.at[2]), right: x - h.at[0] }, wait: 300 });
  return head();
}
async function lookAt(p, wait = 400) { const h = await head(); const a = anglesTo(h.at, p); await act({ look: { yaw: r1(a.yaw), pitch: r1(a.pitch) }, wait }); return a; }
// a hand held in front of the chest, its ray turned at a point; `at` is relative to the head as the driver takes it
function handAim(h, side, at, p) {
  const off = rotY([at[0], at[1], -at[2]], h.yaw * rad), hand = [h.at[0] + off[0], h.at[1] + off[1], h.at[2] + off[2]];
  const a = anglesTo(hand, p); return { side, at, pose: 'point', aim: [r1(a.yaw - h.yaw), r1(a.pitch)] };
}
const RIGHT_AT = [0.2, -0.3, 0.4], LEFT_AT = [-0.2, -0.3, 0.4], REST = { right: [0.2, -0.55, 0.25], left: [-0.2, -0.55, 0.25] };
const rest = (side) => ({ side, at: REST[side], pose: 'default', pinch: false });
const aimAway = (h, side, at) => { const p = [h.at[0] + fwd(h.yaw + (side === 'right' ? -60 : 60))[0] * 2, 0.05, h.at[2] + fwd(h.yaw + (side === 'right' ? -60 : 60))[2] * 2]; return handAim(h, side, at, p); };

// ---- A: picking by distance --------------------------------------------------------------------------------------------
async function taskA() {
  const out = { scripted: [], recorded: [] };
  // Scripted pinch: the hand shape closes, the ray stays where the hand points (with the driver's 1.2 degree wobble).
  for (const D of DISTANCES) {
    for (let k = 0; k < TRIES; k++) {
      let h = await head();
      const yaw = h.yaw, dir = fwd(yaw); dir[1] = -0.25; const dn = norm(dir);
      const mark = [h.at[0] + dn[0] * D, h.at[1] + dn[1] * D, h.at[2] + dn[2] * D];
      const tag = `T${String(Math.round(D * 10)).padStart(2, '0')}${'abcdefghij'[k]}`;
      const note = await addNote(mark, tag);
      await lookAt(mark, 200); h = await head();
      const t0 = await pageNow();
      const aimed = await act({ hand: handAim(h, 'right', RIGHT_AT, mark), wait: 700 });
      const label = (await state()).page.status;
      const pinch = await act({ hand: { side: 'right', pinch: true }, wait: 150 });
      const release = await act({ hand: { side: 'right', pinch: false }, wait: 300 });
      const started = (await events('play:start', t0)).map((e) => ({ id: e.data.id, t: e.t }));
      const fr = (await traceFrames(t0)).filter((f) => f.r && f.rray);
      // the pinch in the trace: the driver switches the hand to its pinch shape at once, so the first frame with the
      // thumb-to-index gap under 15 mm after three open frames; the release is the next frame with it open again
      const iP = fr.findIndex((f, i) => i >= 3 && gapMm(f.r) < 15 && fr.slice(i - 3, i).every((g) => gapMm(g.r) >= 15)), iR = iP < 0 ? -1 : fr.findIndex((f, i) => i > iP && gapMm(f.r) >= 15);
      const at = (i) => (i >= 0 && fr[i] ? r1(rayAngle(fr[i].rray, mark)) : null);
      out.scripted.push({ distance: D, note: tag, mark: mark.map(r3), head: h.at.map(r3), headYaw: r1(h.yaw), headPitch: r1(h.pitch), hand: { at: RIGHT_AT, aim: handAim(h, 'right', RIGHT_AT, mark).aim },
        handDistance: iP > 0 ? r3(len(sub(mark, fr[iP].rray.slice(0, 3)))) : null, labelBefore: tagOf(label), labelKind: labelKind(label), angleBefore: at(iP - 2), angleAtPinch: at(iP), angleAtRelease: at(iR),
        started: started.map((s) => (s.id === note.id ? 'this note' : s.id)), frame: pinch.frame });
      await control('stop'); await act({ hand: rest('right'), wait: 200 }); await removeNote(note);
    }
  }
  // Recorded pinches, replayed from worn traces.
  for (const D of CLIPS.length ? DISTANCES : []) {
    for (let k = 0; k < TRIES; k++) {
      const c = CLIPS[(k + DISTANCES.indexOf(D) * TRIES) % CLIPS.length];
      await act({ look: { yaw: 0, pitch: -10 }, hand: rest('right'), wait: 300 });
      const replay = (pinch) => cact({ replay: { trace: c.trace, fromT: c.fromT, toT: c.toT, head: false, hands: ['right'], pinch } });
      // dry run: where does the replayed ray point at the aimed moment?
      const tDry = await pageNow(); await replay(false);
      const dry = (await traceFrames(tDry)).filter((f) => f.rray);
      const rpDry = (await state()).page.lastReplay;
      const aimF = near(dry, rpDry.began + (c.closeT - 400 - rpDry.t0));
      if (!aimF) { out.recorded.push({ distance: D, clip: k, problem: 'no ray in the dry run' }); continue; }
      const o = aimF.rray.slice(0, 3), d = aimF.rray.slice(3), mark = [o[0] + d[0] * D, o[1] + d[1] * D, o[2] + d[2] * D];
      const tag = `T${String(Math.round(D * 10)).padStart(2, '0')}${'klmnopqrst'[k]}`;
      const note = await addNote(mark, tag);
      // the run: poll the status line while the clip plays
      const t0 = await pageNow(), wall0 = Date.now(), labels = [];
      let done = false; const run = replay(true).finally(() => { done = true; });
      while (!done) { const s = await state().catch(() => null); if (s) labels.push({ ms: Date.now() - wall0, tag: tagOf(s.page.status), kind: labelKind(s.page.status) }); await sleep(120); }
      const shot = await run;
      const rp = (await state()).page.lastReplay;
      const toPage = (T) => rp.began + (T - rp.t0);
      const fr = (await traceFrames(t0)).filter((f) => f.t >= rp.began - 50);
      const started = (await events('play:start', t0)).map((e) => ({ id: e.data.id, t: e.t }));
      // the driver's select: the first pinch it reports for the right hand, at a page time
      const pinches = shot.replay?.pinches?.right ?? rp.pinches?.right ?? [], first = pinches[0];
      const selT = first?.start.page ?? started[0]?.t ?? null, relT = first?.end?.page ?? null;
      const angAt = (t) => { const f = t == null ? null : near(fr, t); return f ? r1(rayAngle(f.rray, mark)) : null; };
      const pinchMs = selT == null ? null : selT - rp.began;
      out.recorded.push({ distance: D, note: tag, clip: (k + DISTANCES.indexOf(D) * TRIES) % CLIPS.length, mark: mark.map(r3), handOrigin: o.map(r3), head: (await head()).at.map(r3),
        angleAimed: angAt(toPage(c.closeT - 400)), angleBeforePinch: angAt(selT == null ? null : selT - 100), angleAtPinch: angAt(selT), angleAtClose: angAt(toPage(c.closeT)), angleAtRelease: angAt(relT), angleMaxAfterClose: (() => { const a = fr.filter((f) => f.t >= toPage(c.closeT) && f.t <= toPage(c.closeT) + 400).map((f) => rayAngle(f.rray, mark)); return a.length ? r1(Math.max(...a)) : null; })(),
        selectMsIntoClip: pinchMs, closeMsIntoClip: c.closeT - rp.t0, releaseMsIntoClip: relT == null ? null : relT - rp.began, releaseAtReplayEnd: !!first?.end?.replayEnded,
        pinches: pinches.length, contactMsIntoClip: first?.contact ? first.contact.page - rp.began : null, gapAtContactMm: first?.contact?.gapMm ?? null, gapAtPinchMm: first?.start.gapMm ?? null, gapAtReleaseMm: first?.end?.gapMm ?? null, ...(c.selectT != null ? { headsetSelectMsIntoClip: c.selectT - rp.t0 } : {}),
        labelBeforePinch: (() => { const l = labels.filter((x) => pinchMs != null && x.ms < pinchMs - 50).pop(); return l ? l.tag || l.kind : null; })(), labels: labels.map((l) => `${l.ms}:${l.tag || l.kind}`).join(' '),
        started: started.map((s) => (s.id === note.id ? 'this note' : s.id)), frame: shot.frame });
      await control('stop'); await removeNote(note); await sleep(300);
    }
  }
  const sum = (rows) => Object.fromEntries([...new Set(rows.map((r) => r.distance))].map((D) => { const x = rows.filter((r) => r.distance === D); return [D, { tries: x.length, labelOnNote: x.filter((r) => (r.labelBefore ?? r.labelBeforePinch) === r.note).length, thisNoteStarted: x.filter((r) => r.started?.includes('this note')).length, nothingStarted: x.filter((r) => !r.started?.length).length }]; }));
  return { summary: { scripted: sum(out.scripted), recorded: sum(out.recorded) }, ...out };
}

// ---- B: a bunch -------------------------------------------------------------------------------------------------------
// Where playback.js (layoutBunches) draws the marks of an open bunch, for a viewer at `eye` facing yaw/pitch.
function ringTargets(anchors, eye, yaw, pitch) {
  const n = anchors.length, centre = anchors.reduce((a, p) => [a[0] + p[0] / n, a[1] + p[1] / n, a[2] + p[2] / n], [0, 0, 0]);
  const d = Math.max(0.2, len(sub(centre, eye))), r = Math.min(0.15, Math.max(0.02, 0.012 * d)), spread = 2 * Math.sin(Math.PI / n);
  const most = d * Math.tan(14 * rad), closed = Math.min(most, (0.95 * r * 2) / spread), wide = Math.min(most, Math.max(closed, (d * Math.tan(6 * rad)) / spread));
  const bx = [Math.cos(yaw * rad), 0, -Math.sin(yaw * rad)], by = [Math.sin(pitch * rad) * Math.sin(yaw * rad), Math.cos(pitch * rad), Math.sin(pitch * rad) * Math.cos(yaw * rad)];
  const bto = norm(sub(eye, centre));
  return anchors.map((_, i) => { const a = Math.PI / 2 + (2 * Math.PI * i) / n; return [0, 1, 2].map((j) => centre[j] + bx[j] * wide * Math.cos(a) + by[j] * wide * Math.sin(a) + bto[j] * 0.07 + (j === 1 ? wide + r * 0.5 : 0)); });
}
function headSpotAt(p, D, from) {   // a head place inside the play area (x, z within ±1 m) about D from p, nearest to `from`
  let best = null;
  for (let x = -1; x <= 1.0001; x += 0.05) for (let z = -1; z <= 1.0001; z += 0.05) { const e = Math.abs(len(sub(p, [x, 1.6, z])) - D) + 0.01 * len(sub([x, 1.6, z], from)); if (!best || e < best.e) best = { e, x, z }; }
  return best;
}
async function taskB() {
  if (!BUNCH_OBJECT) return { skipped: 'give --bunch-object x:y:z' };
  const out = { made: [], from: [] };
  const h0 = await head(), spot = headSpotAt(BUNCH_OBJECT, BUNCH_DISTANCES[0], h0.at);
  await moveHeadTo(spot.x, spot.z); await lookAt(BUNCH_OBJECT, 600);
  const pose = await head();
  const ids0 = new Set((await state()).annotations.map((a) => a.id));
  const lines = ['First note on this thing.', 'Second note on this thing.', 'Third note on this thing.', 'Fourth note on this thing.'];
  for (const l of lines) {   // speak, then wait out the 2 s pause that ends a note and the save
    await act({ say: l, wait: 3500 });
    for (let i = 0; i < 40; i++) { const s = await state(); if (s.page.pending === 0 && !/^(recording|talking|saving)/.test(s.page.status || '')) break; await sleep(250); }
  }
  await sleep(1500);
  const all = await api('/annotations');
  const made = all.filter((a) => !ids0.has(a.id)).sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
  out.madeFrom = { head: pose.at.map(r3), yaw: r1(pose.yaw), pitch: r1(pose.pitch) };
  out.made = made.map((a) => ({ id: a.id, at: [a.anchor.x, a.anchor.y, a.anchor.z].map(r3), objectId: a.anchor.objectId ? '(named)' : null, transcript: a.transcript || null }));
  if (made.length < 2) return { ...out, problem: `${made.length} notes made` };
  const anchors = made.map((a) => [a.anchor.x, a.anchor.y, a.anchor.z]);
  out.spreadMm = Math.round(Math.max(...anchors.flatMap((p) => anchors.map((q) => len(sub(p, q))))) * 1000);
  const word = (a) => (/(first|second|third|fourth)/i.exec(a.transcript || '') || [])[1]?.toLowerCase() || a.id.slice(0, 6);
  for (const D of BUNCH_DISTANCES) {
    const sp = headSpotAt(BUNCH_OBJECT, D, (await head()).at); await moveHeadTo(sp.x, sp.z);
    const centre = anchors.reduce((a, p) => [a[0] + p[0] / anchors.length, a[1] + p[1] / anchors.length, a[2] + p[2] / anchors.length], [0, 0, 0]);
    await lookAt(centre, 600); const h = await head();
    const targets = ringTargets(anchors, h.at, h.yaw, h.pitch);
    const tries = [];
    for (let i = 0; i < made.length; i++) {
      const t0 = await pageNow();
      await act({ hand: handAim(h, 'right', RIGHT_AT, targets[i]), wait: 900 });
      const s = await state();
      const pinch = await act({ hand: { side: 'right', pinch: true }, wait: 150 });
      await act({ hand: { side: 'right', pinch: false }, wait: 400 });
      const started = (await events('play:start', t0)).map((e) => made.findIndex((m) => m.id === e.data.id));
      tries.push({ aimedAt: word(made[i]), target: targets[i].map(r3), label: s.page.status?.slice(0, 90) || null, started: started.map((j) => (j >= 0 ? word(made[j]) : 'other')), frame: pinch.frame });
      await control('stop'); await act({ hand: rest('right'), wait: 1800 });   // let the ring close again
    }
    // a pinch at the closed bunch's centre, as a wearer who does not know it opens would aim
    const t0 = await pageNow();
    await act({ hand: handAim(h, 'right', RIGHT_AT, centre), wait: 900 }); const s = await state();
    const pinch = await act({ hand: { side: 'right', pinch: true }, wait: 150 }); await act({ hand: { side: 'right', pinch: false }, wait: 400 });
    const started = (await events('play:start', t0)).map((e) => made.findIndex((m) => m.id === e.data.id));
    tries.push({ aimedAt: 'centre', label: s.page.status?.slice(0, 90) || null, started: started.map((j) => (j >= 0 ? word(made[j]) : 'other')), frame: pinch.frame });
    await control('stop'); await act({ hand: rest('right'), wait: 300 });
    out.from.push({ distance: r1(len(sub(centre, h.at))), head: h.at.map(r3), yaw: r1(h.yaw), pitch: r1(h.pitch), playedAsAimed: tries.filter((t) => t.started.length === 1 && t.started[0] === t.aimedAt).length, of: made.length, tries });
  }
  for (const a of made) await removeNote({ id: a.id });
  return out;
}

// ---- C: loudness by distance ------------------------------------------------------------------------------------------
async function taskC() {
  const rows = [];
  for (const D of LOUD_DISTANCES) {
    // inside the room where it fits: straight ahead up to 4 m, along the diagonal from the play area's corner beyond
    const far = D > 4;
    const h = far ? await moveHeadTo(1, 1) : await moveHeadTo(0, 0.6);
    const dir = far ? norm([-3.8, 0, -4.6]) : [0, 0, -1];
    const mark = [h.at[0] + dir[0] * D, 1.5, h.at[2] + dir[2] * D];
    const note = await addNote(mark, `T9${rows.length}`, SENTENCES[1]);
    await lookAt(mark, 300);
    await act({ wait: 300 });                               // empties what was heard so far
    const t0 = await pageNow();
    await control('play', { id: note.id });
    const heard = await act({ wait: note.ms + 1200 });
    const started = (await events('play:start', t0)).some((e) => e.data.id === note.id);
    const hp = (await head()).at, dist = len(sub(mark, hp));
    const words = heard.heard.map((x) => x.words).join(' ');
    const want = SENTENCES[1].toLowerCase().match(/\p{L}+/gu), got = new Set(words.toLowerCase().match(/\p{L}+/gu) || []);
    rows.push({ distance: r3(dist), mark: mark.map(r3), head: hp.map(r3), started, loudness: heard.heard[0]?.loudness ?? 0, side: heard.heard[0]?.side ?? null, words, wordsRecognised: `${want.filter((w) => got.has(w)).length}/${want.length}`,
      gainByCode: r3(0.4 / (0.4 + 2 * (Math.max(dist, 0.4) - 0.4))), frame: heard.frame });
    await control('stop'); await removeNote(note);
  }
  const ref = rows[0]?.loudness || null;
  for (const r of rows) r.relativeToFirst = ref ? r3(r.loudness / ref) : null;
  await moveHeadTo(0, 0.6);
  return { clipRms: clipFor(SENTENCES[1]).rms, rows };
}

// ---- D: two hands ---------------------------------------------------------------------------------------------------------
async function taskD() {
  const h0 = await moveHeadTo(0, 0.6); await act({ look: { yaw: 0, pitch: -10 }, wait: 300 }); const h = await head();
  const n1 = await addNote([h.at[0] + 0.35, 1.3, h.at[2] - 1.5], 'T71', SENTENCES[2]), n2 = await addNote([h.at[0] - 0.35, 1.3, h.at[2] - 1.5], 'T72', SENTENCES[3]);
  const steps = [];
  const look = async (what, extra = {}) => { const s = await state(); steps.push({ step: what, label: tagOf(s.page.status) || labelKind(s.page.status), playing: s.page.playingId === n1.id ? 'T71' : s.page.playingId === n2.id ? 'T72' : s.page.playingId, ...extra }); };
  const pinchRight = async (what) => { const t0 = await pageNow(); const p = await act({ hand: { side: 'right', pinch: true }, wait: 150 }); await act({ hand: { side: 'right', pinch: false }, wait: 300 });
    const st = (await events('play:start', t0)).map((e) => (e.data.id === n1.id ? 'T71' : e.data.id === n2.id ? 'T72' : e.data.id)); const msg = (await events('chat:listen', t0)).length; await look(what, { started: st, messageStarted: msg, frame: p.frame }); await control('stop'); };
  await act({ hand: [handAim(h, 'right', RIGHT_AT, n1.at), rest('left')], wait: 800 }); await look('right ray on T71, left hand down');
  await act({ hand: handAim(h, 'left', LEFT_AT, n2.at), wait: 800 }); await look('left ray brought onto T72');
  await pinchRight('right pinch while both rays are on notes');
  await act({ hand: aimAway(h, 'left', LEFT_AT), wait: 800 }); await look('left ray taken away');
  await act({ hand: [aimAway(h, 'right', RIGHT_AT), handAim(h, 'left', LEFT_AT, n2.at)], wait: 800 }); await look('left ray on T72, right ray on nothing');
  await pinchRight('right pinch with its ray on nothing');
  { const t0 = await pageNow(); const p = await act({ hand: { side: 'left', pinch: true }, wait: 150 }); await act({ hand: { side: 'left', pinch: false }, wait: 600 });
    const st = (await events('play:start', t0)).length, msg = (await events('chat:listen', t0)).length; await look('left pinch with its ray on T72', { started: st, messageStarted: msg, frame: p.frame });
    if (msg) { await act({ hand: { side: 'left', pinch: true }, wait: 150 }); await act({ hand: { side: 'left', pinch: false }, wait: 300 }); } }
  await act({ hand: [rest('left'), rest('right')], wait: 300 }); await removeNote(n1); await removeNote(n2);
  return { notes: { T71: n1.at.map(r3), T72: n2.at.map(r3) }, head: h.at.map(r3), steps };
}

// ---- E: the card -----------------------------------------------------------------------------------------------------------
// The status card (panel.js xrPanel) hangs from the camera at (0, -0.22, -0.9), tilted back 0.25 rad, 0.5 by 0.1875 m.
// Its dark background is drawn from the top edge down as far as the lines reach. Angles below the line of sight:
const CARD = (() => { const c = [0, -0.22, -0.9], h = 0.1875 / 2, t = -0.25; const top = [0, c[1] + h * Math.cos(t), c[2] + h * Math.sin(t)], bot = [0, c[1] - h * Math.cos(t), c[2] - h * Math.sin(t)];
  return { topDeg: r1(Math.atan2(-top[1], -top[2]) / rad), bottomDeg: r1(Math.atan2(-bot[1], -bot[2]) / rad), halfWidthDeg: r1(Math.atan2(0.25, 0.9) / rad) }; })();
async function taskE() {
  const rows = [];
  await moveHeadTo(0, 0.6);
  for (const D of [1, 2]) for (const yaw of [0, 90, 180, 270]) {
    const h0 = await head(), f = fwd(yaw), drop = D * Math.tan(11 * rad);   // the mark 11 degrees below a level gaze: under the card's top rows
    const mark = [h0.at[0] + f[0] * D, h0.at[1] - drop, h0.at[2] + f[2] * D];
    const tag = `T5${rows.length}`; const note = await addNote(mark, tag);
    for (const gaze of ['level', 'at mark']) {
      if (gaze === 'level') await act({ look: { yaw, pitch: 0 }, wait: 300 }); else await lookAt(mark, 300);
      const h = await head(), t0 = await pageNow();
      const below = -anglesTo(h.at, mark).pitch + h.pitch;
      await act({ hand: handAim(h, 'right', RIGHT_AT, mark), wait: 800 }); const s = await state();
      const p = await act({ hand: { side: 'right', pinch: true }, wait: 150, sharp: true }); await act({ hand: { side: 'right', pinch: false }, wait: 300 });
      const started = (await events('play:start', t0)).map((e) => (e.data.id === note.id ? 'this note' : e.data.id));
      rows.push({ distance: D, yaw, gaze, mark: mark.map(r3), head: h.at.map(r3), markBelowGazeDeg: r1(below), markInCardBand: below >= CARD.topDeg && below <= CARD.bottomDeg, label: tagOf(s.page.status) || labelKind(s.page.status), started, frame: p.frame, sharp: p.sharp });
      await control('stop'); await act({ hand: rest('right'), wait: 200 });
    }
    await removeNote(note);
  }
  // the "near" line without aiming: a note behind the head at 1.0 m and at 1.4 m, both hands down
  const nearRows = [];
  for (const D of [1.0, 1.4]) {
    await act({ look: { yaw: 0, pitch: 0 }, hand: [rest('left'), rest('right')], wait: 300 });
    const h = await head(), mark = [h.at[0], 1.3, h.at[2] + D];
    const note = await addNote(mark, `T6${nearRows.length}`); await act({ wait: 800 });
    const s = await state(); const fr = await act({ wait: 100 });
    nearRows.push({ distanceBehind: D, status: s.page.status?.slice(0, 120) || '', kind: labelKind(s.page.status), frame: fr.frame });
    await removeNote(note);
  }
  return { card: CARD, rows, near: nearRows };
}

// ---- F: control over a playing note ---------------------------------------------------------------------------------------
async function taskF() {
  await moveHeadTo(0, 0.6); await act({ look: { yaw: 0, pitch: -10 }, wait: 300 }); const h = await head();
  const long = 'This is a long note. It goes on for a while, so that there is time to do something else while it plays. The front room was where the family met in the evenings. The stove stood in the corner, and the children did their homework at the table under the lamp. In winter the windows were covered with blankets to keep the warmth in.';
  const n1 = await addNote([h.at[0] + 0.3, 1.3, h.at[2] - 1.5], 'T81', long), n2 = await addNote([h.at[0] - 0.3, 1.3, h.at[2] - 1.5], 'T82', SENTENCES[4]);
  const tag = (id) => (id === n1.id ? 'T81' : id === n2.id ? 'T82' : id);
  const steps = [];
  const snap = async (what, t0) => { await state(); const s = await state(); const ev = await api('/events'); const since = ev.filter((e) => e.t >= t0 && /^play:/.test(e.kind)).map((e) => `${e.kind}:${tag(e.data.id)}${e.data.reason ? ':' + e.data.reason : ''}`);
    steps.push({ step: what, playing: tag(s.page.playingId) ?? null, status: s.page.status?.slice(0, 100) || '', events: since }); };
  const pinchAt = async (n) => { await act({ hand: handAim(await head(), 'right', RIGHT_AT, n.at), wait: 700 }); await act({ hand: { side: 'right', pinch: true }, wait: 150 }); return act({ hand: { side: 'right', pinch: false }, wait: 300 }); };
  let t0 = await pageNow(); await pinchAt(n1); await snap('pinch at T81', t0);
  const fr = await act({ wait: 800, sharp: true }); steps[steps.length - 1].frame = fr.frame; steps[steps.length - 1].sharp = fr.sharp;
  t0 = await pageNow(); await act({ hand: { side: 'right', pinch: true }, wait: 150 }); await act({ hand: { side: 'right', pinch: false }, wait: 300 }); await snap('pinch again at T81 while it plays', t0);
  t0 = await pageNow(); await pinchAt(n1); await pinchAt(n2); await snap('pinch T81, then T82 while T81 plays', t0);
  await control('stop');
  t0 = await pageNow(); await pinchAt(n1); await act({ hand: rest('right'), wait: 200 }); await moveHeadTo(0, 1); await act({ look: { yaw: 180, pitch: 0 }, wait: 1000 }); await snap('play T81, step 0.4 m back and turn round', t0);
  await act({ wait: Math.max(0, n1.ms - 3000) }); await snap('after T81 should have ended', t0);
  await moveHeadTo(0, 0.6); await act({ look: { yaw: 0, pitch: -10 }, wait: 300 });
  t0 = await pageNow(); await pinchAt(n2); await act({ wait: n2.ms + 800 }); await pinchAt(n2); await snap('T82 played to its end, then pinched again', t0);
  await control('stop'); await act({ hand: rest('right'), wait: 200 }); await removeNote(n1); await removeNote(n2);
  return { steps };
}

// ---- run ----------------------------------------------------------------------------------------------------------------------
const result = { driver: BASE, api: API, startedAt: new Date().toISOString() };
try { await state(); const ps = await call(API, '/api/projects'); PROJECT = (ps.find((p) => p.name === 'embodied') || ps[ps.length - 1]).id; }
catch (e) { console.error(`the driver or its API server does not answer: ${e.message}`); process.exit(1); }
const t0 = Date.now();
for (const [name, task] of [['A', taskA], ['B', taskB], ['C', taskC], ['D', taskD], ['E', taskE], ['F', taskF]]) {
  if (!TASKS.includes(name)) continue;
  try { result[name] = await task(); } catch (e) { result[name] = { error: String(e.stack || e) }; }
  await act({ hand: [rest('left'), rest('right')], wait: 100 }).catch(() => {});
}
const last = await state().catch(() => null);
Object.assign(result, { seconds: Math.round((Date.now() - t0) / 1000), frameRate: last?.page.hz ?? null, handDropouts: last?.dropped ?? null, pageErrors: last?.pageErrors ?? null });
console.log(JSON.stringify(result, null, 2));
