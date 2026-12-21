// A headset session that an agent can operate. It keeps one emulated Quest 3
// session open on the page and takes commands over HTTP. The actor's side
// (/act, /frame) gives back only what a person in the headset gets: the
// rendered eye view. The checker's side (/checker/state) reads the page's
// state and the server's records, and is for assertions, not for the actor.
//
//   node test/embodied/driver.mjs [--port 3400] [--api-port 3310] [--vite-port 5384] [--out test-results/embodied]
//        [--repo <checkout to serve>] [--gestures <library.json>] [--author <name>] [--steady-hands]
//        [--hz 90] [--draw-every 9] [--whisper-model ~/.cache/whisper-cpp/ggml-large-v3-turbo-q5_0.bin]
//        [--room-noise <rms>] [--second-voice <seconds>] [--thumb ours|meta] [--loco scooter|hold] [--no-self-check] [--min-hz 70] [--gl metal|swiftshader]
//        [--posture standing|seated]
//   curl -s localhost:3400/act -d '{"look":{"yaw":30,"pitch":-10}}'
//   curl -s localhost:3400/act -d '{"hand":{"side":"right","pose":"point","pointAt":[640,420]}}'
//   curl -s localhost:3400/act -d '{"say":"The lamp on the table is broken."}'
//   curl -s localhost:3400/act -d '{"turn":90}'   (the body turns in place; a seated body refuses, see below)
//   curl -s localhost:3400/frame            → {"frame":"<png path>"}
//   curl -s localhost:3400/checker/state
//   curl -s localhost:3400/checker/act -d '{"replay":{"trace":"<file.ndjson>","from":0,"to":10}}'   (a recorded trace; not for the actor)
//        add "pinch":true to read pinches off the thumb-to-index gap; the reply's `replay.pinches` gives when each started and ended
//   curl -s localhost:3400/checker/set -d '{"thumbSource":"meta"}'   (a setting on the page, by the id of its control)
//   curl -s localhost:3400/checker/act -d '{"rig":{"x":0.09,"z":0.5,"yaw":30}}'   (put the play area at a scene place and facing: a test's start pose; not for the actor)
//   curl -s localhost:3400/checker/act -d '{"network":{"dropSessionAudioFor":10}}'   (session-audio posts fail for 10 s; not for the actor)
//   curl -s -X POST localhost:3400/quit
//
// Before it answers, the driver checks itself (16 Dec 2026): with a gesture library it plays one clip of every gesture and
// reads what the page made of it, under the thumb reading chosen with --thumb. The page's default on a Quest 3, which the
// emulator reports itself as, is the headset's own labels (meta); the library's intent-named clips (push, push-right) carry
// no such label, so under that default they can never move anyone. That is why an actor's thumb swipes did nothing on 15
// and 16 Dec 2026. The driver now sets the reading itself. The default is the headset's labels (meta), as on the wearer's
// Quest 3S: the label-carrying clips (left-swipe-right, left-swipe-left, left-tap-thumb, right-swipe-left, right-swipe-right)
// move, back up and turn the wearer, and the clips without a label are reported as carrying nothing for this reading.
// --thumb ours drives the page's own detector on the tracked joints instead; it reads a push and nothing else from the
// library's clips, so the wearer can go forward but not turn. The check also measures the frame rate, which that detector
// depends on. A gesture the page did not register, or a rate under --min-hz, makes the session invalid: the report is
// printed and the driver stops with exit code 1. --no-self-check skips it. The check's own events and moves are left out
// of /checker/state, which reports the result as `selfCheck`; the last line of the report is the "Thumb" line for an
// actor's brief (test/embodied/actor-brief.md, NAMES), naming only the gestures that did something.
//
// --loco sets the page's travel mode (its locoMode control), the same way --thumb sets the reading. The page's own
// default became hold on 18 Dec 2026, in which the thumb is read as a held position and labels and slides move nothing;
// the driver's default is scooter, so the gesture library, the self-check and an actor's swipes behave as before.
// --loco hold tries the held-thumb reading; the library's clips are strokes, not holds, so expect the check to report
// that they move nobody.
// The body (test/embodied/body-model.mjs holds the numbers). --posture standing, the default, is the body of the October
// 2026 sessions: head at 1.6 m, hands at the waist, and it turns with its head. --posture seated is the body of a seated
// worn session of Dec 2026: head at 1.18 m; the wrists at rest in the lap, 0.34 m under the head and 0.40 m from it,
// forward and a little out to each side, palms down; the head turns at most 70 degrees each way of the body's facing. A
// look past that turns the head to the limit and the reply's `notes` says so. A seated body never turns in place: a `turn`
// is refused with a line in `notes`. A `step` asked of a seated body is a lean: the head moves the way asked, at most
// 0.15 m from where it sits, and `notes` says when the limit held it. The page's own turn still turns the rig, and the
// head with it.
// A hand's rest place and the hands' aim are kept relative to the body's facing, so a seated head turns over still hands.
// The headset loses hands by the table in body-model.mjs (LOSS): the October rates for standing, the December rates for
// seated, by the hand's angle off the line of sight and its distance from the head. The losses go on while a recorded
// trace or gesture replays: the page sees the hand disconnected for the length of the loss, as it would in the headset,
// and the replay's `handLost` counts it with the losses already in the recording. --steady-hands turns all losses off.
// The self-check plays its clips without losses, since it checks how the page reads a gesture, not tracking.
//
// It listens on 127.0.0.1 only and refuses requests that come from a web page. It reads a trace file named in a
// /checker/act request and writes frames to --out, so treat it as a development tool for your own machine.
//
// It runs its own API server and Vite on their own ports with a throwaway data
// directory, so a dev session and the Playwright suite are left alone.
import { chromium } from '@playwright/test';
import { spawn, execFileSync } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pinchStep, pinchDelay, PINCH_CONTACT_M, PINCH_RELEASE_M, PINCH_DELAY_MS, PINCH_FALL_M, PINCH_FALL_MS } from './pinch-rule.mjs';
import { comfort, framesOf, againstReference } from './comfort-rules.mjs';
import { posture, lossFor, lossRate, gaze, clampYaw, capLean, LOSS_SPREAD } from './body-model.mjs';

// The worn sessions' comfort rates (comfort-reference.mjs), beside this file when it exists, so /checker/state's `comfort.reference` says which of a run's rates lie beyond anything a wearer has been through; null without the file
const COMFORT_REFERENCE = (() => { try { return JSON.parse(fs.readFileSync(new URL('./comfort-reference.json', import.meta.url), 'utf8')); } catch { return null; } })();
const REPO = fileURLToPath(new URL('../../', import.meta.url));
const arg = (name, dflt) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : dflt; };
const PORT = Number(arg('port', 3400));
const API_PORT = Number(arg('api-port', 3310));
const VITE_PORT = Number(arg('vite-port', 5384));
const OUT = path.resolve(arg('out', path.join(REPO, 'test-results/embodied')));
const SERVE = path.resolve(arg('repo', REPO));   // the checkout whose page and server are under test (this file's own by default)
// The eye view. A Quest 3 eye sees about 110 by 96 degrees; this frame has those angles. At 1280 px wide it holds
// about 8 px per degree at the centre, a third of what the headset shows, so small text looks coarser here than
// worn. "sharp": true adds a second frame of the middle of the view at about 22 px per degree, close to the headset.
const W = 1280, H = 996, FOVY = 96, SHARP_FOVY = 44;
const HZ = Number(arg('hz', 90)), DRAW_EVERY = Number(arg('draw-every', 9));
const ROOM_NOISE = Number(arg('room-noise', 0));   // --room-noise <rms>: steady noise in the microphone, 0 to 1 (0.008 is a quiet room with a fan; the default is none)
// --second-voice <seconds>: another person in the room. Every that many seconds a second voice speaks a short sentence into
// the same microphone at OTHER_LEVEL of the wearer's level. The wearer does nothing. The default is none.
const SECOND_VOICE = Number(arg('second-voice', 0)), OTHER_LEVEL = 0.35, OTHER_VOICE = 'Daniel';
const DROPOUTS = !process.argv.includes('--steady-hands');   // --steady-hands: the headset never loses a hand (for calibration runs)
const POSTURE_NAME = arg('posture', 'standing');
let POSTURE; try { POSTURE = posture(POSTURE_NAME); } catch (e) { console.error(`--${e.message}`); process.exit(1); }
const LOSS_TABLE = lossFor(POSTURE_NAME);
const WHISPER = arg('whisper-model', path.join(os.homedir(), '.cache/whisper-cpp/ggml-large-v3-turbo-q5_0.bin'));
const THUMB = arg('thumb', 'meta');   // which thumb reading drives travel on the page: its own detector on the tracked joints, or the headset's labels
if (!['ours', 'meta'].includes(THUMB)) { console.error('--thumb takes ours or meta'); process.exit(1); }
const LOCO = arg('loco', 'scooter');   // the page's travel mode: the scooter push the library's swipes drive, or the held thumb
if (!['scooter', 'hold'].includes(LOCO)) { console.error('--loco takes scooter or hold'); process.exit(1); }
const SELF_CHECK = !process.argv.includes('--no-self-check'), MIN_HZ = Number(arg('min-hz', 70));
// How Chromium draws: on the graphics chip through ANGLE's Metal backend (the default), or in software (swiftshader, as the
// Playwright suite does). Measured 16 Dec 2026 on an Apple-silicon Mac, the same session and scene both ways: Metal held 90
// frames a second at about 30% of one core across all processes; software drawing gave 85 to 89 at about nine cores, and
// two such jobs at once starve each other. The frames differ by 1 to 6% RMSE (edges and shading), nothing a
// reading of them notices. --gl swiftshader is for a machine without a graphics chip Chromium can use.
const GL = arg('gl', 'metal');
if (!['swiftshader', 'metal'].includes(GL)) { console.error('--gl takes swiftshader or metal'); process.exit(1); }
fs.mkdirSync(OUT, { recursive: true });
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'glossy-embodied-'));

// ---- the two servers the page needs ------------------------------------------
for (const [what, url] of [['API', `http://localhost:${API_PORT}/api/health`], ['vite', `http://localhost:${VITE_PORT}/`]]) {
  let taken = false; try { await fetch(url); taken = true; } catch {}
  if (taken) { console.error(`something already answers on the ${what} port (${url}); stop it or choose other ports`); fs.rmSync(DATA, { recursive: true, force: true }); process.exit(1); }
}
const env = { ...process.env, GLOSSY_DATA: DATA, PORT: String(API_PORT), API_PORT: String(API_PORT), VITE_PORT: String(VITE_PORT) };
const procs = [
  spawn('node', ['--disable-warning=ExperimentalWarning', 'server/index.js'], { cwd: SERVE, env, stdio: 'ignore' }),
  spawn('npx', ['vite', '--host', 'localhost'], { cwd: SERVE, env, stdio: 'ignore' }),
];
let browser, stopping = false;
const shutdown = async () => { stopping = true; try { await browser?.close(); } catch {} procs.forEach((p) => p.kill()); fs.rmSync(DATA, { recursive: true, force: true }); };
// Whatever ends this program, the two servers and the data directory go with it. A server left behind would be taken
// for this run's own by the next start, since it answers on the same port.
const die = async (why) => { if (stopping) return; console.error(`headset driver stopping: ${why}`); await shutdown(); process.exit(1); };
process.on('SIGINT', async () => { await shutdown(); process.exit(0); });
process.on('SIGTERM', async () => { await shutdown(); process.exit(0); });
process.on('uncaughtException', (e) => die(e.stack || e));
process.on('unhandledRejection', (e) => die(e?.stack || e));
process.on('exit', () => { procs.forEach((p) => p.kill()); fs.rmSync(DATA, { recursive: true, force: true }); });
procs.forEach((p, i) => p.on('exit', (code) => die(`${i ? 'vite' : 'the API server'} exited with code ${code} (is port ${i ? VITE_PORT : API_PORT} in use?)`)));
const up = async (url) => { for (let i = 0; i < 120; i++) { try { if ((await fetch(url)).ok) return; } catch {} await new Promise((r) => setTimeout(r, 500)); } throw new Error(`${url} did not come up`); };
await up(`http://localhost:${API_PORT}/api/health`);
await up(`http://localhost:${VITE_PORT}/`);

// ---- the page: emulated headset, a body, and a microphone that is silent until the body speaks ----
browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--use-gl=angle', `--use-angle=${GL}`, ...(GL === 'swiftshader' ? ['--enable-unsafe-swiftshader'] : []), '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: W, height: H }, permissions: ['microphone'] });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
// The frame clock. A Quest runs the page 90 times a second (72 on a Quest 2 by default), and the page reads the hands once per
// frame, so its gesture detectors depend on that rate: run on the recorded joints of 21 Oct 2026, the thumb detector agrees
// with the headset's log at F1 0.94 when sampled 90 times a second and 0.78 at 20 (the detector run directly on recorded joints; parity.mjs measures the whole page). Software drawing manages about 27 frames a
// second here. So frames are scheduled by a 90 Hz timer, and the picture is drawn on every ninth one and whenever a frame is taken (see below).
await page.addInitScript((hz) => {
  const period = 1000 / hz; let next = performance.now() + period, id = 0; const waiting = new Map();
  window.requestAnimationFrame = (cb) => { const my = ++id, now = performance.now(); if (next < now - period) next = now; const due = Math.max(0, next - now); waiting.set(my, setTimeout(() => { waiting.delete(my); if (performance.now() >= next - 1) next += period; window.__body?.frame?.(); cb(performance.now()); }, due)); return my; };
  window.cancelAnimationFrame = (my) => { clearTimeout(waiting.get(my)); waiting.delete(my); };
}, HZ);
await page.addInitScript({ path: path.join(REPO, 'node_modules/iwer/build/iwer.js') });
// The pinch rule for a replayed hand, from pinch-rule.mjs, so that the page and the unit test run the same code.
await page.addInitScript({ content: `window.__pinchRule = (() => { const PINCH_CONTACT_M = ${PINCH_CONTACT_M}, PINCH_RELEASE_M = ${PINCH_RELEASE_M}, PINCH_DELAY_MS = ${PINCH_DELAY_MS}, PINCH_FALL_M = ${PINCH_FALL_M}, PINCH_FALL_MS = ${PINCH_FALL_MS}; return { step: ${pinchStep.toString()}, delay: ${pinchDelay.toString()} }; })();` });
// The loss rate and the line of sight, from body-model.mjs, so the page and the unit test run the same code.
await page.addInitScript({ content: `window.__bodyModel = { lossRate: ${lossRate.toString()}, gaze: ${gaze.toString()} };` });
await page.addInitScript(({ W, H, FOVY, DROPOUTS, ROOM_NOISE, POSTURE, LOSS_TABLE, LOSS_SPREAD }) => {
  const dev = new IWER.XRDevice(IWER.metaQuest3);
  dev.installRuntime({ forceInstall: true });
  dev.fovy = FOVY * Math.PI / 180;
  window.__xr = dev;

  // The microphone: a stream this page owns. It carries silence until say() plays a clip into it.
  let ctx, dest;
  const audio = () => { if (!ctx) { ctx = new AudioContext(); dest = ctx.createMediaStreamDestination(); const g = ctx.createGain(); g.gain.value = 0; const o = ctx.createOscillator(); o.connect(g).connect(dest); o.start(); if (ROOM_NOISE > 0) { const b = ctx.createBuffer(1, ctx.sampleRate * 4, ctx.sampleRate), d = b.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * ROOM_NOISE * Math.sqrt(3); const n = ctx.createBufferSource(); n.buffer = b; n.loop = true; n.connect(dest); n.start(); } } return { ctx, dest }; };
  const realGUM = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = async (c) => (c && c.audio ? audio().dest.stream.clone() : realGUM(c));

  // The emulated head and hands. Head angles in degrees (yaw left positive, pitch up positive). A hand's place is given
  // relative to the head and the way the body faces: metres to the right, up, and forward.
  // Targets are approached at human rates with a small tremor, so nothing teleports.
  const rad = Math.PI / 180;
  const rest = (side) => ({ at: POSTURE.rest[side].slice(), want: POSTURE.rest[side].slice(), aim: POSTURE.restAim.slice(), wantAim: POSTURE.restAim.slice(), pose: 'default', pinch: 0, wantPinch: 0 });
  const B = {
    head: { yaw: 0, pitch: 0, x: 0, y: POSTURE.headY, z: 0.6 },
    want: { yaw: 0, pitch: 0, x: 0, z: 0.6 },
    hands: { left: rest('left'), right: rest('right') },
    speakingUntil: 0,
    // the way the body faces, in degrees: a standing body faces where its head turns; a seated one keeps its facing
    facing: 0, posture: POSTURE, seat: { x: 0, z: 0.6 },   // seat: where a seated body's head is when it does not lean
  };
  const facing = () => (POSTURE.turns ? B.head.yaw : B.facing);
  let seed = 20261214; const rand = () => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return seed / 0x7fffffff - 0.5; };
  // Hand wobble, measured on the worn sessions of 20 and 21 Oct 2026 (869 one-second windows with the hand held
  // still): the wrist strays about 1.0 mm and the pointing direction about 1.0 degree from a straight-line trend.
  // A slow random drift with those sizes, not white noise, so a held hand sways the way a real one does.
  const WOBBLE = { mm: 1.1, deg: 1.2, tau: 0.3 };   // set so that the same one-second measure on this body gives the recorded 1.0 mm and 1.0 degree
  const gauss = () => { let u = 0; while (u <= 1e-9) u = rand() + 0.5; return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * (rand() + 0.5)); };
  const drift = (n, sigma, dt) => n + (-n * dt / WOBBLE.tau) + sigma * Math.sqrt(2 * dt / WOBBLE.tau) * gauss();
  const toward = (v, w, max) => v + Math.max(-max, Math.min(max, w - v));
  const quat = (yawDeg, pitchDeg) => { const y = yawDeg * rad / 2, p = pitchDeg * rad / 2; const sy = Math.sin(y), cy = Math.cos(y), sp = Math.sin(p), cp = Math.cos(p); return [cy * sp, sy * cp, -sy * sp, cy * cp]; };
  const rotY = (v, yawDeg) => { const c = Math.cos(yawDeg * rad), s = Math.sin(yawDeg * rad); return [v[0] * c + v[2] * s, v[1], -v[0] * s + v[2] * c]; };
  const handWorld = (h) => { const o = rotY([h.at[0], h.at[1], -h.at[2]], facing()); return [B.head.x + o[0], B.head.y + o[1], B.head.z + o[2]]; };
  // Losing a hand, by the table in body-model.mjs (LOSS) for this posture: a chance per second by the hand's angle off
  // the line of sight and its distance from the head, and a log-normal length around the median. `wrist` is in the
  // play area's space. B.dropouts = false turns this off for calibration. Returns true when a loss starts now.
  B.dropouts = DROPOUTS; B.dropped = { left: 0, right: 0 };
  // Losses draw from their own generator, a 32-bit xorshift, not the LCG of the wobble: a loss is a draw under a threshold
  // of about 0.0005, and drawn from the shared LCG in the wobble's fixed order the two hands came out unequal (seated, at
  // rest, level gaze, 100 s: left lost 2 times, right 11, where 5 each was due).
  let lossSeed = 20261218; const lossRand = () => { lossSeed ^= lossSeed << 13; lossSeed ^= lossSeed >>> 17; lossSeed ^= lossSeed << 5; return (lossSeed >>> 0) / 4294967296; };
  const sightNow = () => { const g = window.__bodyModel.gaze(B.head.yaw, B.head.pitch); return [g[0], g[1], -g[2]]; };   // [right, up, forward] to the play area's x, y, z
  const maybeLose = (side, wrist, now, dt) => {
    const h = B.hands[side], x = dev.hands[side];
    if (h.lostUntil) { if (now >= h.lostUntil) { h.lostUntil = 0; x.connected = true; } return false; }
    if (!B.dropouts || !wrist) return false;
    const { perSecond, medianMs } = window.__bodyModel.lossRate(LOSS_TABLE, [wrist[0] - B.head.x, wrist[1] - B.head.y, wrist[2] - B.head.z], sightNow());
    if (!(lossRand() < perSecond * dt)) return false;
    h.lostUntil = now + medianMs * Math.exp(LOSS_SPREAD * gauss()); x.connected = false; B.dropped[side]++; return true;
  };
  let last = performance.now();
  B.tick = () => {
    const now = performance.now(), dt = Math.min(0.1, (now - last) / 1000); last = now;
    if (B.replaying) return;
    const hd = B.head, w = B.want;
    // The head. On the worn sessions it turned faster than 64 degrees a second in 1% of frames and faster than 212 in
    // 0.1%; held still, it strayed 0.26 mm and turned about 0.15 degree between 20 Hz samples. So a turn here peaks at
    // 120 degrees a second and slows as it arrives, and a still head drifts by those amounts.
    const ease = (v, to, peak) => toward(v, to, Math.min(peak, 15 + 5 * Math.abs(to - v)) * dt);
    hd.yaw = ease(hd.yaw, w.yaw, 120); hd.pitch = ease(hd.pitch, w.pitch, 80);
    const hn = (hd.n ??= [0, 0, 0, 0, 0]); for (let i = 0; i < 3; i++) hn[i] = drift(hn[i], 0.0003 / Math.sqrt(3), dt); for (let i = 3; i < 5; i++) hn[i] = drift(hn[i], 0.15 / Math.sqrt(2), dt);
    hd.x = toward(hd.x, w.x, 0.8 * dt); hd.z = toward(hd.z, w.z, 0.8 * dt);
    dev.position.set(hd.x + hn[0], hd.y + hn[1], hd.z + hn[2]);
    dev.quaternion.set(...quat(hd.yaw + hn[3], hd.pitch + hn[4]));
    for (const side of ['left', 'right']) {
      const h = B.hands[side], x = dev.hands[side];
      for (let i = 0; i < 3; i++) h.at[i] = toward(h.at[i], h.want[i], 1.2 * dt);
      for (let i = 0; i < 2; i++) h.aim[i] = toward(h.aim[i], h.wantAim[i], 200 * dt);
      h.pinch = toward(h.pinch, h.wantPinch, 8 * dt);
      const p = handWorld(h), n = (h.n ??= [0, 0, 0, 0, 0]), fy = facing();
      for (let i = 0; i < 3; i++) n[i] = drift(n[i], WOBBLE.mm / 1000 / Math.sqrt(3), dt);
      for (let i = 3; i < 5; i++) n[i] = drift(n[i], WOBBLE.deg / Math.sqrt(2), dt);
      h.applied = [p[0] + n[0], p[1] + n[1], p[2] + n[2], fy + h.aim[0] + n[3], h.aim[1] + n[4]];
      x.position.set(h.applied[0], h.applied[1], h.applied[2]);
      x.quaternion.set(...quat(h.applied[3], h.applied[4]));
      if (x.poseId !== h.pose) x.poseId = h.pose;
      x.updatePinchValue(h.pinch);
      maybeLose(side, h.applied, now, dt);
    }
  };
  // The headset's own thumb-gesture label, delivered the way a Quest delivers it: a button on the hand's gamepad.
  const META_BUTTON = { 'swipe-left': 5, 'swipe-right': 6, 'swipe-forward': 7, 'swipe-backward': 8, 'tap-thumb': 9 };
  B.metaLabel = (side, gesture) => {
    const src = [...(window.__glossy.renderer.xr.getSession()?.inputSources || [])].find((x) => x.hand && x.handedness === side); if (!src?.gamepad) return false;
    const pad = src.gamepad;
    if (!pad.__meta) { const real = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(pad), 'buttons').get, down = pad.__meta = new Set();
      Object.defineProperty(pad, 'buttons', { get() { const b = [...real.call(this)]; for (let i = b.length; i < 10; i++) b.push({ pressed: down.has(i), touched: down.has(i), value: down.has(i) ? 1 : 0 }); return b; } }); }
    const i = META_BUTTON[gesture]; pad.__meta.add(i); setTimeout(() => pad.__meta.delete(i), 150); return true;
  };
  B.frame = () => { B.tick(); B.replayStep?.(); };
  B.settled = () => { const hd = B.head, w = B.want; if (Math.abs(hd.yaw - w.yaw) > 0.5 || Math.abs(hd.pitch - w.pitch) > 0.5 || Math.abs(hd.x - w.x) > 0.01 || Math.abs(hd.z - w.z) > 0.01) return false;
    for (const h of Object.values(B.hands)) { if (h.at.some((v, i) => Math.abs(v - h.want[i]) > 0.005) || h.aim.some((v, i) => Math.abs(v - h.wantAim[i]) > 0.5) || Math.abs(h.pinch - h.wantPinch) > 0.02) return false; }
    return !B.replaying && performance.now() >= B.speakingUntil; };
  // How far away the thing along a line of sight is. A person gets this from two eyes; here the page's own
  // aim test against the scene gives it. Null when the line meets nothing that has a name.
  B.seeDepth = (d) => { try { const g = window.__glossy, probe = new g.camera.constructor(); g.rig.add(probe); probe.position.set(B.head.x, B.head.y, B.head.z);
    probe.quaternion.set(...quat(Math.atan2(-d[0], -d[2]) / rad, Math.atan2(d[1], Math.hypot(d[0], d[2])) / rad)); probe.updateMatrixWorld(true);
    const hit = g.aimPoint(probe), from = probe.getWorldPosition(new hit.point.constructor()); g.rig.remove(probe); return hit.objectId ? hit.point.distanceTo(from) : null; } catch { return null; } };
  B.pointAt = (side, u, v, depth) => {
    const t = Math.tan(dev.fovy / 2), a = W / H;
    let d = [(u / W * 2 - 1) * t * a, (1 - v / H * 2) * t, -1];
    const p = B.head.pitch * rad; d = [d[0], d[1] * Math.cos(p) - d[2] * Math.sin(p), d[1] * Math.sin(p) + d[2] * Math.cos(p)];   // head pitch
    d = rotY(d, B.head.yaw);
    const n = Math.hypot(...d); depth = depth ?? B.seeDepth(d) ?? 2; const target = [B.head.x + d[0] / n * depth, B.head.y + d[1] / n * depth, B.head.z + d[2] / n * depth];
    const h = B.hands[side], fy = facing(); const hw = (() => { const o = rotY([h.want[0], h.want[1], -h.want[2]], fy); return [B.head.x + o[0], B.head.y + o[1], B.head.z + o[2]]; })();
    const r = [target[0] - hw[0], target[1] - hw[1], target[2] - hw[2]];
    const yawWorld = Math.atan2(-r[0], -r[2]) / rad, pitch = Math.atan2(r[1], Math.hypot(r[0], r[2])) / rad;
    h.wantAim = [yawWorld - fy, pitch];
  };
  B.say = async (b64) => { const { ctx, dest } = audio(); const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0)); const buf = await ctx.decodeAudioData(bytes.buffer); const src = ctx.createBufferSource(); src.buffer = buf; src.connect(dest); src.start(); B.speakingUntil = performance.now() + buf.duration * 1000; return buf.duration; };
  // Another person speaking in the room: the same microphone at a lower level. It does not count as the body speaking.
  B.sayOther = async (b64, level) => { const { ctx, dest } = audio(); const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0)); const buf = await ctx.decodeAudioData(bytes.buffer); const src = ctx.createBufferSource(), g = ctx.createGain(); g.gain.value = level; src.buffer = buf; src.connect(g).connect(dest); src.start(); return buf.duration; };
  // Replay of a recorded trace (the page's own 20 Hz trace format: head in the play area's space, hand
  // joints in scene space, the rig's place and turn). The recorded motion is moved rigidly so that it
  // starts from where this body's head is now. A hand the headset lost in the recording is lost here too, and the
  // loss model (maybeLose) goes on losing hands as it does outside a replay, replayed or not.
  const rotX = (v, deg) => { const c = Math.cos(deg * rad), s = Math.sin(deg * rad); return [v[0], v[1] * c - v[2] * s, v[1] * s + v[2] * c]; };
  const yawOfQ = (q) => Math.atan2(2 * (q[3] * q[1] + q[0] * q[2]), 1 - 2 * (q[1] * q[1] + q[0] * q[0])) / rad;
  const pitchOfQ = (q) => Math.asin(Math.max(-1, Math.min(1, 2 * (q[3] * q[0] - q[1] * q[2])))) / rad;
  const qMulY = (deg, q) => { const s = Math.sin(deg * rad / 2), c = Math.cos(deg * rad / 2); const [x, y, z, w] = q; return [c * x + s * z, c * y + s * w, c * z - s * x, c * w - s * y]; };
  const priv = (obj, key) => Object.getOwnPropertySymbols(obj).map((k) => obj[k]).find((v) => v && typeof v === 'object' && key in v);
  B.replayJoints = { left: null, right: null };
  B.replay = (frames, { head = true, speed = 1, pinch = false, hands = ['left', 'right'], meta = [] } = {}) => new Promise((resolve) => {
    meta = meta.slice().sort((a, b) => a.t - b.t); let metaNo = 0;   // the labels the worn headset gave, each at its recorded moment
    const local = (f, p) => rotY([p[0] - f.rig[0], p[1] - f.rig[1], p[2] - f.rig[2]], -f.rig[3] / rad);   // scene space → the play area's space
    const start = { h: frames[0].head, yaw: yawOfQ(frames[0].head.slice(3)) };
    const now0 = { p: [B.head.x, B.head.y, B.head.z], yaw: B.head.yaw };
    // the rigid move for a frame: from the recorded head (at the start, or in that frame when the head is not replayed) to this body's head
    const mover = (f) => { const ref = head ? start : { h: f.head, yaw: yawOfQ(f.head.slice(3)) }; const d = now0.yaw - ref.yaw; return { d, at: (p) => { const o = rotY([p[0] - ref.h[0], p[1] - ref.h[1], p[2] - ref.h[2]], d); return [now0.p[0] + o[0], now0.p[1] + o[1], now0.p[2] + o[2]]; } }; };
    const lerp = (a, b, k) => a.map((v, i) => v + (b[i] - v) * k);
    for (const side of hands) {
      const x = dev.hands[side];
      x.updateHandPose = function () {
        const J = B.replayJoints[side]; if (!J) return;
        const wrist = J.slice(0, 3), mid = J.slice(30, 33), dir = [mid[0] - wrist[0], mid[1] - wrist[1], mid[2] - wrist[2]];
        const yaw = Math.atan2(-dir[0], -dir[2]) / rad, pitch = Math.atan2(dir[1], Math.hypot(dir[0], dir[2])) / rad;
        this.position.set(...wrist); this.quaternion.set(...quat(yaw, pitch));
        let i = 0;
        for (const space of this.inputSource.hand.values()) {
          const o = rotX(rotY([J[3 * i] - wrist[0], J[3 * i + 1] - wrist[1], J[3 * i + 2] - wrist[2]], -yaw), -pitch);
          const m = priv(space, 'offsetMatrix').offsetMatrix; m.fill(0); m[0] = m[5] = m[10] = m[15] = 1; m[12] = o[0]; m[13] = o[1]; m[14] = o[2]; i++;
        }
      };
    }
    // The trace holds no pinch events. With `pinch` the replay reads the pinch off the gap between the thumb tip and the
    // index tip (pinch-rule.mjs). A gap rule is wrong for thumb slides: in the 21 Oct Quest 3S session an earlier gap rule
    // gave 15 pinches in 27 s where the headset reported 6 in 20 min. So it is off unless asked for.
    // The select comes PINCH_DELAY_MS of trace time after the contact, as on the headset; a contact that opens again
    // before then gives none. The emulator starts a select in the frame where the pinch value leaves 0 and ends it in the
    // frame where the value returns to 0. So the value is 0 or 1 and changes only at a select's start and end: one
    // start and one end per pinch.
    const pin = Object.fromEntries(hands.map((side) => [side, { state: {}, delay: {}, contact: null, value: 0, list: [] }]));
    // a replayed hand starts tracked unless the body has lost it; a loss under way runs its course
    B.replaying = true; for (const side of hands) { dev.hands[side].connected = !B.hands[side].lostUntil; dev.hands[side].updatePinchValue(0); }
    const t0 = frames[0].t, tEnd = frames[frames.length - 1].t, began = performance.now();
    // Each pinch as { contact, start, end }: the contact by the gap rule, and the select's start and end. Each moment has
    // the page time (performance.now(), the clock of the page's trace and log), the trace time `t`, the index in the
    // replayed frames of the trace frame before it, and the gap in mm.
    // An end with `replayEnded` is where the replay stopped with the hand still pinched.
    const pinches = pinch ? Object.fromEntries(hands.map((side) => [side, pin[side].list])) : null;
    B.lastReplay = { began, t0, pinches };
    let i = 0, lost = { left: 0, right: 0 }, lastStep = began;
    const lastJ = { left: null, right: null };   // the last joints the replay placed, for handing the hand back when it ends lost
    B.replayStep = () => {
      const now = performance.now(), t = t0 + (now - began) * speed, dt = Math.min(0.1, (now - lastStep) / 1000); lastStep = now;
      while (i < frames.length - 2 && frames[i + 1].t <= t) i++;
      while (metaNo < meta.length && meta[metaNo].t <= t) { const m = meta[metaNo++]; if (hands.includes(m.hand)) B.metaLabel(m.hand, m.gesture); }
      const a = frames[i], b = frames[Math.min(i + 1, frames.length - 1)], k = b.t > a.t ? Math.max(0, Math.min(1, (t - a.t) / (b.t - a.t))) : 0;
      const mv = mover(a);
      if (head) { const p = mv.at(lerp(a.head.slice(0, 3), b.head.slice(0, 3), k)); dev.position.set(...p); const q = qMulY(mv.d, k < 0.5 ? a.head.slice(3) : b.head.slice(3)); dev.quaternion.set(...q); B.head.x = p[0]; B.head.y = p[1]; B.head.z = p[2]; B.head.yaw = yawOfQ(q); B.head.pitch = pitchOfQ(q); }
      for (const [side, key] of [['left', 'l'], ['right', 'r']]) {
        if (!hands.includes(side)) { if (maybeLose(side, B.hands[side].applied, now, dt)) lost[side]++; continue; }   // a hand the replay does not move is still the body's, and can be lost
        const x = dev.hands[side];
        if (!a[key] || !b[key]) { if (x.connected) { x.connected = false; lost[side]++; } B.replayJoints[side] = null; continue; }
        const J = new Array(75);
        for (let j = 0; j < 25; j++) { const pa = local(a, a[key].slice(3 * j, 3 * j + 3)), pb = local(b, b[key].slice(3 * j, 3 * j + 3)); const p = mv.at(lerp(pa, pb, k)); J[3 * j] = p[0]; J[3 * j + 1] = p[1]; J[3 * j + 2] = p[2]; }
        lastJ[side] = J;
        // the headset losing the hand now: the page sees it disconnected until the loss ends
        const was = x.connected;
        if (maybeLose(side, J, now, dt) && was) lost[side]++;
        if (B.hands[side].lostUntil) {
          x.connected = false; B.replayJoints[side] = null;
          if (pinch && pin[side].value === 1) {   // a pinch under way ends when the hand is lost, as the headset ends the select
            pin[side].list[pin[side].list.length - 1].end = { page: Math.round(now), t: Math.round(t), frame: i, gapMm: null, handLost: true };
            pin[side].value = 0; pin[side].state = {}; pin[side].delay = {}; x.updatePinchValue(0);
          }
          continue;
        }
        if (!x.connected) x.connected = true;
        B.replayJoints[side] = J;
        if (pinch) {   // set here, before the emulator's frame starts, so the select comes in this same frame
          const gap = Math.hypot(J[12] - J[27], J[13] - J[28], J[14] - J[29]), p = pin[side], c = window.__pinchRule.step(p.state, gap, t), e = window.__pinchRule.delay(p.delay, c, t);
          const at = { page: Math.round(now), t: Math.round(t), frame: i, gapMm: Math.round(gap * 10000) / 10 };
          if (c === 'start') p.contact = at;
          if (e === 'start') { p.list.push({ contact: p.contact, start: at, end: null }); p.value = 1; x.updatePinchValue(1); }
          if (e === 'end') { p.list[p.list.length - 1].end = at; p.value = 0; x.updatePinchValue(0); }
        }
      }
      if (t >= tEnd) {
        B.replayStep = null;
        for (const side of hands) {   // hand the hands back to the body where the recording left them
          const x = dev.hands[side], h = B.hands[side], J = B.replayJoints[side] || lastJ[side];
          if (pinch && pin[side].value === 1) {   // still pinched: the pinch ends with the replay
            const gap = J ? Math.round(Math.hypot(J[12] - J[27], J[13] - J[28], J[14] - J[29]) * 10000) / 10 : null;
            pin[side].list[pin[side].list.length - 1].end = { page: Math.round(now), t: Math.round(t), frame: i, gapMm: gap, replayEnded: true };
            pin[side].value = 0; x.updatePinchValue(0);
          }
          delete x.updateHandPose; x.connected = !h.lostUntil; B.replayJoints[side] = null;   // a loss under way runs its course in B.tick
          if (J) { const o = rotY([J[0] - B.head.x, J[1] - B.head.y, J[2] - B.head.z], -facing()); h.at = [o[0], o[1], -o[2]]; }
          h.pinch = h.wantPinch = 0; h.pose = 'default';
        }
        B.want.yaw = B.head.yaw; B.want.pitch = B.head.pitch; B.want.x = B.head.x; B.want.z = B.head.z;
        if (POSTURE.yawLimitDeg != null) B.want.yaw = B.facing + Math.max(-POSTURE.yawLimitDeg, Math.min(POSTURE.yawLimitDeg, B.want.yaw - B.facing));   // a recorded head turned further than a seated one can: it turns back to the limit
        B.replaying = false;
        resolve({ ms: Math.round(tEnd - t0), frames: frames.length, handLost: lost, began, t0, pinches });
      }
    };
  });
  window.__body = B;
}, { W, H, FOVY, DROPOUTS, ROOM_NOISE, POSTURE, LOSS_TABLE, LOSS_SPREAD });

const project = await (await fetch(`http://localhost:${API_PORT}/api/projects`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'embodied' }) })).json();
// --model <file>: a model the page loads in place of its built-in room. An .obj takes its .mtl from the same
// folder when there is one, and the image files that .mtl names when they are there too.
const MODEL = arg('model', null);
if (process.argv.includes('--model') && !MODEL) { console.error('--model needs a file'); await shutdown(); process.exit(1); }
if (MODEL) {
  const form = new FormData(), file = path.resolve(MODEL);
  form.append('model', new Blob([fs.readFileSync(file)]), path.basename(file));
  const mtl = file.replace(/\.obj$/i, '.mtl');
  if (/\.obj$/i.test(file) && fs.existsSync(mtl)) {
    form.append('files', new Blob([fs.readFileSync(mtl)]), path.basename(mtl));
    const images = new Set([...fs.readFileSync(mtl, 'utf8').matchAll(/^\s*(?:map_\w+|bump|disp|decal)\s+(?:-\S+\s+\S+\s+)*(.+?)\s*$/gmi)].map((m) => path.basename(m[1].replace(/\\/g, '/'))));
    for (const name of images) { const f = path.join(path.dirname(file), name); if (fs.existsSync(f)) form.append('files', new Blob([fs.readFileSync(f)]), name); }
  }
  const res = await fetch(`http://localhost:${API_PORT}/api/projects/${project.id}/assets`, { method: 'POST', body: form });
  if (!res.ok) { console.error(`the model was refused: ${res.status} ${await res.text()}`); await shutdown(); process.exit(1); }
}
await page.goto(`http://localhost:${VITE_PORT}/?project=${project.id}`);
await page.waitForFunction((id) => window.__glossy?.project?.id === id, project.id);
// A name and consent, which a visitor gives on the page before putting the headset on.
await page.fill('#author', arg('author', 'Embodied tester'));
await page.locator('#author').dispatchEvent('change');
if (!(await page.isChecked('#consent'))) await page.check('#consent');
await page.evaluate(() => { window.__xr.primaryInputMode = 'hand'; });
await page.locator('#VRButton').click();
await page.waitForFunction(() => window.__glossy.renderer.xr.isPresenting, null, { timeout: 15_000 });
// draw the picture on every ninth frame only, and whenever a frame is asked for; everything else the page does per frame still runs on each one
await page.evaluate((every) => { const r = window.__glossy.renderer, draw = r.render.bind(r), B = window.__body; let n = 0; B.frames = 0; B.drawNow = 0;
  r.render = (...a) => { B.frames++; if (B.drawNow > 0 || n++ % every === 0) { if (B.drawNow > 0) B.drawNow--; draw(...a); if (B.wantShot && B.drawNow === 0) { B.wantShot = false; B.shot = r.domElement.toDataURL('image/png'); } } else { a[0].updateMatrixWorld(); } }; }, DRAW_EVERY);   // undrawn frames still place everything, so aiming and picking stay current
await page.waitForTimeout(800);
// The sound the page plays, so the actor can be told what it heard.
// It is the page's own sound output, taken where it leaves for the speakers: both channels, so loudness and side are real.
await page.evaluate(() => {
  const B = window.__body, L = window.__glossy.camera.children.find((c) => c.type === 'AudioListener'), ctx = L.context;
  const tap = ctx.createScriptProcessor(4096, 2, 2); L.getInput().connect(tap); tap.connect(ctx.destination);
  const S = B.sound = { rate: ctx.sampleRate, chunks: [] };
  tap.onaudioprocess = (e) => { S.chunks.push([e.inputBuffer.getChannelData(0).slice(), e.inputBuffer.getChannelData(1).slice()]); if (S.chunks.length > 900) S.chunks.shift(); };
  // everything since the last call: null when it was silent, else loudness per ear and 16 kHz mono samples
  B.takeSound = () => {
    const chunks = S.chunks.splice(0); if (!chunks.length) return null;
    let n = 0, sl = 0, sr = 0; for (const [l, r] of chunks) { for (let i = 0; i < l.length; i++) { sl += l[i] * l[i]; sr += r[i] * r[i]; } n += l.length; }
    const left = Math.sqrt(sl / n), right = Math.sqrt(sr / n); if (Math.max(left, right) < 0.002) return null;
    const step = S.rate / 16000, out = new Int16Array(Math.floor(n / step)); const flatL = new Float32Array(n), flatR = new Float32Array(n); let o = 0; for (const [l, r] of chunks) { flatL.set(l, o); flatR.set(r, o); o += l.length; }
    for (let i = 0; i < out.length; i++) { const a = Math.floor(i * step), b = Math.min(n, Math.floor((i + 1) * step)); let v = 0; for (let j = a; j < b; j++) v += (flatL[j] + flatR[j]) / 2; out[i] = Math.max(-1, Math.min(1, v / Math.max(1, b - a) * 4)) * 32767; }
    let bin = ''; const u8 = new Uint8Array(out.buffer); for (let i = 0; i < u8.length; i += 8192) bin += String.fromCharCode(...u8.subarray(i, i + 8192));
    return { left, right, seconds: n / S.rate, pcm: btoa(bin) };
  };
});

// ---- conditions in the room and on the network, set by the run and not by the actor ----
// The second voice. It uses OTHER_VOICE when macOS lists it and the default voice otherwise. `say -v` with a voice it does
// not have still exits 0 with the default voice, so the list is read first; a `say -v` that fails also falls back.
const hasVoice = (name) => { try { return execFileSync('say', ['-v', '?'], { encoding: 'utf8' }).split('\n').some((l) => l.split(/\s{2,}/)[0] === name); } catch { return false; } };
const OTHER_SENTENCES = ['The train leaves at half past four.', 'Can you pass me the other folder?', 'I think it will rain later today.', 'We still need to buy some bread.', 'The meeting moved to Thursday morning.'];
const otherVoice = { voice: SECOND_VOICE > 0 && hasVoice(OTHER_VOICE) ? OTHER_VOICE : null, spoken: [], clips: [] };
// The sentences are rendered once, here at startup, so that `say` never holds up the HTTP server during the run.
if (SECOND_VOICE > 0) {
  if (!otherVoice.voice) console.error(`macOS has no voice ${OTHER_VOICE}; the second voice uses the default voice`);
  for (const [i, text] of OTHER_SENTENCES.entries()) {
    const wav = path.join(DATA, `other-${i}.wav`);
    const render = (voice) => execFileSync('say', [...(voice ? ['-v', voice] : []), '--file-format=WAVE', '--data-format=LEI16@16000', '-o', wav, '--', text], { stdio: 'ignore' });
    if (otherVoice.voice) { try { render(otherVoice.voice); } catch { console.error(`say -v ${otherVoice.voice} failed; the second voice uses the default voice`); otherVoice.voice = null; render(null); } }
    else render(null);
    otherVoice.clips.push(fs.readFileSync(wav).toString('base64'));
    fs.rmSync(wav, { force: true });
  }
}
let otherBusy = false;
async function speakOther() {
  if (otherBusy || stopping) return; otherBusy = true;
  try {
    const i = otherVoice.spoken.length % OTHER_SENTENCES.length, text = OTHER_SENTENCES[i];
    const t = await page.evaluate(() => Math.round(performance.now()));
    const secs = await page.evaluate(([b64, level]) => window.__body.sayOther(b64, level), [otherVoice.clips[i], OTHER_LEVEL]);
    otherVoice.spoken.push({ t, text, secs: +secs.toFixed(1) });
  } catch (e) { if (!stopping) console.error(`second voice: ${e.message}`); }
  finally { otherBusy = false; }
}
if (SECOND_VOICE > 0) setInterval(speakOther, SECOND_VOICE * 1000);
// Dropped session audio: while a drop lasts, every session-audio post from the page fails as if the network were down.
// The route is put on the page by the first drop, so a run without one sends its requests untouched.
const SESSION_AUDIO_POST = /\/api\/projects\/[^/]+\/session-audio\/[^/?]+\?/;
const network = { routed: false, dropUntil: 0, dropped: 0 };
async function dropSessionAudio(seconds) {
  if (!(seconds > 0 && seconds <= 600)) throw new Error('dropSessionAudioFor takes seconds, more than 0 and at most 600');
  if (!network.routed) { await page.route(SESSION_AUDIO_POST, (route) => { if (route.request().method() === 'POST' && Date.now() < network.dropUntil) { network.dropped++; return route.abort('internetdisconnected'); } return route.continue(); }); network.routed = true; }
  network.dropUntil = Date.now() + seconds * 1000;
}

// ---- commands ------------------------------------------------------------------
let frameNo = 0, gestureNo = 0;
// A setting on the page, by the id of its control: {"thumbSource":"meta","locoHand":"left"}. Answers with the values now set.
const setControls = (set) => page.evaluate((set) => Object.fromEntries(Object.entries(set).map(([id, v]) => { const el = document.getElementById(id); if (!el) return [id, null]; if (el.type === 'checkbox') el.checked = !!v; else el.value = String(v); el.dispatchEvent(new Event('change', { bubbles: true })); return [id, el.type === 'checkbox' ? el.checked : el.value]; })), set);
const GESTURES = arg('gestures') ? JSON.parse(fs.readFileSync(arg('gestures'), 'utf8')) : {};
// What was heard since the last reply: the sound the page played, put into words by a speech model, with how loud
// it was in each ear. Sound that carries no words is reported as sound. Empty when it was silent.
async function hear() {
  const snd = await page.evaluate(() => window.__body.takeSound());
  if (!snd) return [];
  const side = snd.left > snd.right * 1.3 ? 'from the left' : snd.right > snd.left * 1.3 ? 'from the right' : 'from in front or all around';
  const about = { seconds: +snd.seconds.toFixed(1), loudness: +Math.max(snd.left, snd.right).toFixed(3), side };
  if (!fs.existsSync(WHISPER)) return [{ words: '(sound; no speech model to put it into words)', ...about }];
  const pcm = Buffer.from(snd.pcm, 'base64'), wav = path.join(DATA, `heard-${Date.now()}.wav`), head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + pcm.length, 4); head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(16000, 24); head.writeUInt32LE(32000, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(pcm.length, 40);
  fs.writeFileSync(wav, Buffer.concat([head, pcm]));
  let words = '';
  let failed = false;
  try { words = execFileSync('whisper-cli', ['-m', WHISPER, '-l', 'auto', '-nt', '-np', '-f', wav], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\s+/g, ' ').trim(); } catch { failed = true; }
  return [{ words: words || (failed ? '(sound; whisper-cli did not run, so no words)' : '(sound without words)'), ...about }];
}
async function frame(kind = 'frame') {
  // The picture as of now, read from the headset's own canvas in the same moment it is drawn. (A screenshot of the page
  // comes too late: frames here are not tied to the browser's own repaint, and the canvas is cleared in between.)
  const url = await page.evaluate(() => new Promise((res) => { const B = window.__body; B.shot = null; B.drawNow = 2; B.wantShot = true; const id = setInterval(() => { if (B.shot) { clearInterval(id); res(B.shot); } }, 5); }));
  fs.mkdirSync(OUT, { recursive: true });   // a Playwright run clears test-results, and this folder with it
  const file = path.join(OUT, `${kind}-${String(++frameNo).padStart(4, '0')}.png`);
  fs.writeFileSync(file, Buffer.from(url.split(',')[1], 'base64'));
  return file;
}
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
async function act(cmd, checker = false) {
  if (Array.isArray(cmd.sequence)) {   // one after another at the body's own pace: a person does not pause to think between raising a hand and speaking
    const frames = [], did = [], heard = [], notes = []; let last = {};
    for (const step of cmd.sequence.slice(0, 12)) { last = await act(step, checker); frames.push(last.frame); did.push(...last.did); heard.push(...last.heard); notes.push(...(last.notes || [])); }
    return { ...last, did, heard, frames, ...(notes.length ? { notes } : {}) };
  }
  const done = [], notes = [];   // notes: what the body could not do as asked (a seated body's limits); in the reply only when there are some
  if (cmd.look) {
    const yaw = await page.evaluate((l) => { const w = window.__body.want; if (l.yaw != null) w.yaw = l.yaw; if (l.pitch != null) w.pitch = Math.max(-70, Math.min(70, l.pitch)); if (l.byYaw) w.yaw += l.byYaw; if (l.byPitch) w.pitch = Math.max(-70, Math.min(70, w.pitch + l.byPitch)); return { want: w.yaw, facing: window.__body.facing }; }, cmd.look);
    const held = clampYaw(yaw.want, yaw.facing, POSTURE.yawLimitDeg);
    if (held.held) {
      await page.evaluate((y) => { window.__body.want.yaw = y; }, held.yaw);
      notes.push(`look: the head turned to ${POSTURE.yawLimitDeg} degrees ${held.yaw > yaw.facing ? 'left' : 'right'} of where the body faces and no further: a seated body turns its head at most ${POSTURE.yawLimitDeg} degrees each way`);
    }
    done.push('look');
  }
  if (cmd.turn != null) {   // the body turns in place by this many degrees (left positive), head and all
    if (!POSTURE.turns) notes.push('turn: refused, a seated body does not turn in place; turn the head with look, or use the app\'s own turn');
    else { await page.evaluate((d) => { window.__body.want.yaw += Number(d) || 0; }, cmd.turn); done.push('turn'); }
  }
  if (cmd.step) {   // a physical step inside the play area, relative to where the body faces
    if (!POSTURE.steps) {   // a seated body leans instead: the head moves that way, within POSTURE.leanM of the seat
      const w = await page.evaluate((s) => { const B = window.__body, r = Math.PI / 180 * B.facing; const f = s.forward || 0, rt = s.right || 0; return { seat: [B.seat.x, B.seat.z], want: [B.want.x - Math.sin(r) * f + Math.cos(r) * rt, B.want.z - Math.cos(r) * f - Math.sin(r) * rt] }; }, cmd.step);
      const lean = capLean(w.seat, w.want, POSTURE.leanM);
      await page.evaluate((l) => { window.__body.want.x = l.x; window.__body.want.z = l.z; }, lean);
      if (lean.held) notes.push(`step: a seated body leans instead, and its head moved ${POSTURE.leanM} m from where it sits and no further`);
      done.push('lean');
    } else { await page.evaluate((s) => { const B = window.__body, r = Math.PI / 180 * B.want.yaw; const f = s.forward || 0, rt = s.right || 0; B.want.x = Math.max(-1, Math.min(1, B.want.x - Math.sin(r) * f + Math.cos(r) * rt)); B.want.z = Math.max(-1, Math.min(1, B.want.z - Math.cos(r) * f - Math.sin(r) * rt)); }, cmd.step); done.push('step'); }
  }
  for (const h of [].concat(cmd.hand || [])) {
    const at = h.at && [clamp(h.at[0], -0.7, 0.7), clamp(h.at[1], -0.9, 0.5), clamp(h.at[2], 0.05, 0.7)];   // within arm's reach of the head
    await page.evaluate((h) => { const B = window.__body, x = B.hands[h.side]; if (h.at) x.want = h.at; if (h.pose) x.pose = h.pose === 'relaxed' ? 'default' : h.pose; if (h.aim) x.wantAim = h.aim; if (h.pointAt) B.pointAt(h.side, h.pointAt[0], h.pointAt[1], h.depth); if (h.pinch != null) { x.wantPinch = h.pinch ? 1 : 0; if (h.pinch) x.pose = 'pinch'; else if (x.pose === 'pinch') x.pose = 'default'; } }, { ...h, at });
    done.push(`hand:${h.side}`);
  }
  if (cmd.say) {
    const text = typeof cmd.say === 'string' ? cmd.say : cmd.say.text, voice = cmd.say.voice;
    if (typeof text !== 'string' || !text.trim() || (voice != null && !/^[\w ()-]{1,40}$/.test(voice))) throw new Error('say takes a sentence, and a voice name if any');
    const wav = path.join(DATA, `say-${Date.now()}.wav`);
    execFileSync('say', [...(voice ? ['-v', voice] : []), '--file-format=WAVE', '--data-format=LEI16@16000', '-o', wav, '--', text]);   // --: a sentence that starts with a dash is still a sentence, not an option
    const secs = await page.evaluate((b64) => window.__body.say(b64), fs.readFileSync(wav).toString('base64'));
    done.push(`say:${secs.toFixed(1)}s`);
  }
  if (cmd.network) {   // {"dropSessionAudioFor": seconds}: a condition of the run, so the checker's side only
    if (!checker) throw new Error('unknown command: network');
    if (cmd.network.dropSessionAudioFor != null) { await dropSessionAudio(Number(cmd.network.dropSessionAudioFor)); done.push(`network:drop-session-audio:${Number(cmd.network.dropSessionAudioFor)}s`); }
  }
  if (cmd.rig && !checker) throw new Error('unknown command: rig');         // placing the wearer is the checker's side only
  if (cmd.rig) {   // put the play area at a place and facing in the scene, as a test's starting pose: {"rig":{"x":0,"z":0,"yaw":30}} (yaw in degrees, the page's rig.rotation.y)
    await page.evaluate((r) => { const g = window.__glossy; if (r.x != null) g.rig.position.x = r.x; if (r.y != null) g.rig.position.y = r.y; if (r.z != null) g.rig.position.z = r.z; if (r.yaw != null) g.rig.rotation.y = r.yaw * Math.PI / 180; }, cmd.rig);
    done.push(`rig:${['x', 'y', 'z', 'yaw'].filter((k) => cmd.rig[k] != null).map((k) => `${k}=${cmd.rig[k]}`).join(',')}`);
  }
  if (cmd.replay && !checker) throw new Error('unknown command: replay');   // a trace file is named by the checker's side only (/checker/act)
  if (cmd.gesture) {   // a named gesture from the library of real recordings, played on the hand that made it, wherever the head is now
    const name = typeof cmd.gesture === 'string' ? cmd.gesture : cmd.gesture.name;
    const clips = GESTURES[name]; if (!clips?.length) throw new Error(`no gesture "${name}" in the library (have: ${Object.keys(GESTURES).join(', ') || 'none'})`);
    const c = cmd.gesture.clip != null ? clips[cmd.gesture.clip] : clips[gestureNo++ % clips.length];
    cmd = { ...cmd, replay: { trace: c.trace, fromT: c.fromT, toT: c.toT, head: false, hands: [c.hand], meta: c.meta } };
    done.push(`gesture:${name}`);
  }
  let replayed = null;
  if (cmd.replay) {   // {trace: <ndjson file>, from, to: seconds from the file's first frame, head: true|false, speed, pinch: true to infer pinches}
    const r = cmd.replay, lines = fs.readFileSync(r.trace, 'utf8').split('\n').filter(Boolean);
    const first = JSON.parse(lines[0]).t, lo = r.fromT ?? first + (r.from ?? 0) * 1000, hi = r.toT ?? first + (r.to ?? (r.from ?? 0) + 10) * 1000;   // fromT/toT: the trace's own clock, ms
    const frames = []; for (const l of lines) { const f = JSON.parse(l); if (f.t >= lo && f.t <= hi) frames.push(f); }
    if (frames.length < 2) throw new Error('no frames in that part of the trace');
    if (frames.length > 3000) throw new Error('more than 3000 frames; replay a shorter part');
    replayed = await page.evaluate(({ frames, opts }) => window.__body.replay(frames, opts), { frames, opts: { head: r.head !== false, speed: r.speed || 1, pinch: r.pinch === true, hands: r.hands || ['left', 'right'], meta: r.meta || [] } });
    if (!cmd.gesture) done.push(`replay:${(replayed.ms / 1000).toFixed(1)}s`, `lost:${replayed.handLost.left}/${replayed.handLost.right}`);   // a gesture's reply says only that the thumb moved
  }
  await page.waitForFunction(() => window.__body.settled(), null, { timeout: 30_000 });
  await page.waitForTimeout(Math.min(cmd.wait ?? 250, 15_000));
  const out = { did: done, heard: await hear(), frame: await frame() };
  if (notes.length) out.notes = notes;
  // the replay's timing and, with pinch: true, each pinch per hand (see B.replay); not in a gesture's reply
  if (replayed && !cmd.gesture) out.replay = replayed;
  if (cmd.sharp) {   // the middle of the view at about the headset's sharpness
    await page.evaluate((f) => { window.__xr.fovy = f * Math.PI / 180; }, SHARP_FOVY); await page.waitForTimeout(250);
    out.sharp = await frame('sharp');
    await page.evaluate((f) => { window.__xr.fovy = f * Math.PI / 180; }, FOVY); await page.waitForTimeout(120);
  }
  return out;
}
// For the checker only: what the page and the server hold. page.rig is [x, z, turn in radians, y]; y is last so that
// readers of the first three are unchanged.
let lastCount = null;
const selfCheck = { ran: false, ok: true, thumb: THUMB, loco: LOCO, hz: null, gestures: {}, invalid: [], until: 0 };   // `until`: page time; events up to it are the check's own
async function checkerState() {
  const pageState0 = await page.evaluate(() => { const g = window.__glossy, B = window.__body; return { posture: B.posture, facing: B.facing, lastReplay: B.lastReplay, dropped: B.dropped, frames: B.frames, status: g.status, logSession: g.log.session, markers: g.markers.size, pending: g.pending, playingId: g.playingId, handsPresent: g.handsPresent, chatListening: g.chat.listening, session: g.session, rig: [g.rig.position.x, g.rig.position.z, g.rig.rotation.y, g.rig.position.y], head: B.head, hands: { left: { at: B.hands.left.at, pose: B.hands.left.pose, pinch: B.hands.left.pinch }, right: { at: B.hands.right.at, pose: B.hands.right.pose, pinch: B.hands.right.pinch } } }; });
  // frames a second since the last call here: the page's detectors depend on the rate, and a busy machine lowers it
  const at = Date.now(), pageState = { ...pageState0, hz: lastCount ? +((pageState0.frames - lastCount.frames) / ((at - lastCount.at) / 1000)).toFixed(1) : null }; lastCount = { frames: pageState0.frames, at };
  await page.evaluate(() => window.__glossy.log.flush?.());
  const get = async (p) => (await fetch(`http://localhost:${API_PORT}/api/projects/${project.id}/${p}`)).json();
  // A server from an older checkout (--repo) has no session-audio endpoint: it answers 404 with a page, not a list.
  const listOrNull = async (p) => { try { const v = await get(p); return Array.isArray(v) ? v : null; } catch { return null; } };
  const [annotations, allEvents, sessionAudio] = await Promise.all([get('annotations'), get('events'), listOrNull('session-audio')]);
  const events = allEvents.filter((e) => e.t > selfCheck.until);
  // the comfort proxies (comfort-rules.mjs) over the page's own trace of this session, less the self-check's part; null until a trace has been posted
  const trace = await (async () => { try { const r = await fetch(`http://localhost:${API_PORT}/api/projects/${project.id}/traces/${pageState.logSession}`); return r.ok ? framesOf(await r.text()).filter((f) => f.t > selfCheck.until) : null; } catch { return null; } })();
  const comfortNow = trace && trace.length > 1 ? comfort(trace) : null;
  const fps = events.filter((e) => e.kind === 'stats' && e.data?.fps != null).map((e) => e.data.fps);
  const kinds = {}; for (const e of events) kinds[e.kind] = (kinds[e.kind] || 0) + 1;
  return { page: pageState, gestures: Object.keys(GESTURES), annotations: annotations.map((a) => ({ id: a.id, author: a.author, at: a.anchor && [a.anchor.x, a.anchor.y, a.anchor.z], objectId: a.anchor?.objectId, ms: a.durationMs, transcript: a.transcript, source: a.poseSource })), events: kinds,
    recordStarts: events.filter((e) => e.kind === 'record:start').map((e) => ({ t: e.t, source: e.data.source })), micro: events.filter((e) => e.kind === 'input:microgesture').map((e) => ({ t: e.t, hand: e.data.hand, gesture: e.data.gesture })), moves: events.filter((e) => e.kind === 'move').length, dropped: pageState.dropped,
      thumb: events.filter((e) => e.kind === 'input:thumb').map((e) => ({ t: e.t, hand: e.data.hand, intent: e.data.intent, source: e.data.source })), played: events.filter((e) => e.kind === 'play:start').map((e) => e.data), pageErrors,
    sessionAudio: sessionAudio && { parts: sessionAudio.map((p) => ({ part: p.part, pieces: p.pieces, bytes: p.bytes })), lost: events.filter((e) => e.kind === 'session-audio:lost').map((e) => e.data), dropping: Date.now() < network.dropUntil, droppedRequests: network.dropped },
    secondVoice: SECOND_VOICE > 0 ? { every: SECOND_VOICE, voice: otherVoice.voice || 'default', level: OTHER_LEVEL, spoken: otherVoice.spoken } : null,
    // until: the page time where the check ended; a reader of the trace leaves out frames up to it, as this state does
    selfCheck: { ran: selfCheck.ran, ok: selfCheck.ok, thumb: selfCheck.thumb, hz: selfCheck.hz, gestures: selfCheck.gestures, invalid: selfCheck.invalid, until: selfCheck.until },
    // how the view was carried and turned artificially so far, with the page's own frame rate by the second (min and mean): the proxies for comfort
    comfort: comfortNow && { ...comfortNow, reference: COMFORT_REFERENCE && againstReference(comfortNow, COMFORT_REFERENCE), fps: fps.length ? { min: Math.min(...fps), mean: Math.round(fps.reduce((a, b) => a + b, 0) / fps.length), seconds: fps.length } : null } };
}

// ---- the self-check: is this emulation to be trusted? ---------------------------
// Every gesture in the library, one clip each, under the chosen thumb reading. For each: what the clip is known to carry
// for that reading (its `expect` or `ours` intents, or its `meta` labels), what the page registered, and what it did to
// the wearer (metres along the gaze, degrees turned). Clips that carry nothing for this reading are reported as such and
// do not count. Then the rig goes back to where it was, and the check's events are left out of /checker/state.
// The library (build-gestures.mjs) keeps the clips the page misread when it was built, tagged `agree: false` with what the
// page read on each of three plays (`read`). The check plays a clip that agreed, and reports per gesture how many clips
// the page read as intended (`asIntended`) and how many it did not (`misread`). A clip without the tag comes from a
// library built before the tag, which kept only clips that agreed, so it counts as read as intended.
const clipCounts = (clips) => ({ asIntended: clips.filter((c) => c.agree !== false).length, misread: clips.filter((c) => c.agree === false).length });
const stillRig = async () => { let last = null; for (let i = 0; i < 25; i++) { const rig = await page.evaluate(() => { const r = window.__glossy.rig; return [r.position.x, r.position.z, r.rotation.y]; }); if (last && rig.every((v, k) => Math.abs(v - last[k]) < 0.002)) return rig; last = rig; await page.waitForTimeout(200); } return last; };
async function runSelfCheck() {
  const t0 = Date.now(), frames0 = await page.evaluate(() => window.__body.frames);
  const rig0 = await page.evaluate(() => { const r = window.__glossy.rig; return [r.position.x, r.position.y, r.position.z, r.rotation.y]; });
  const dropouts = await page.evaluate(() => { const B = window.__body, was = B.dropouts; B.dropouts = false; return was; });   // the check reads the page, not tracking
  try {
  for (const [name, clips] of Object.entries(GESTURES)) {
    const carries = (c) => (THUMB === 'meta' ? c.meta?.length : (c.expect || c.ours || []).length);
    let i = clips.findIndex((c) => carries(c) && c.agree !== false); if (i < 0) i = clips.findIndex(carries);
    if (i < 0) { selfCheck.gestures[name] = { carries: 'nothing for this reading', clips: clips.length, ...clipCounts(clips) }; continue; }
    const c = clips[i], expected = THUMB === 'meta' ? c.meta.map((m) => m.gesture) : (c.expect || c.ours);
    // each gesture starts where the session began, so that one that carries the wearer into furniture does not hide the next
    await page.evaluate((r) => { const g = window.__glossy; g.rig.position.set(r[0], r[1], r[2]); g.rig.rotation.y = r[3]; }, rig0);
    const before = await checkerState(), yaw = before.page.head.yaw * Math.PI / 180 + rig0[3], fwd = [-Math.sin(yaw), -Math.cos(yaw)];   // the gaze on the floor in the scene: the head's yaw in the rig, and the rig's
    const rigA = await stillRig();
    await act({ gesture: { name, clip: i }, wait: 600 }, true);
    const rigB = await stillRig(), after = await checkerState();
    const seen = THUMB === 'meta' ? after.micro.slice(before.micro.length).filter((m) => m.hand === c.hand).map((m) => m.gesture) : after.thumb.slice(before.thumb.length).filter((x) => x.hand === c.hand).map((x) => x.intent);
    const along = (rigB[0] - rigA[0]) * fwd[0] + (rigB[1] - rigA[1]) * fwd[1], turned = (rigB[2] - rigA[2]) * 180 / Math.PI;
    const effect = Math.abs(turned) > 1 ? `turned ${turned.toFixed(0)}°` : Math.abs(along) > 0.02 ? `${along > 0 ? 'forward' : 'back'} ${Math.abs(along).toFixed(2)} m` : 'none';
    const did = after.moves > before.moves ? `${after.moves - before.moves} move${after.moves - before.moves > 1 ? 's' : ''}` : 'no move';   // what the page commanded, whatever the furniture then allowed
    const registered = expected.every((g) => seen.includes(g));
    selfCheck.gestures[name] = { hand: c.hand, clip: i, expected, registered: seen, did, effect, ok: registered, clips: clips.length, ...clipCounts(clips) };
    if (!registered) selfCheck.invalid.push(`${name}: the page registered [${seen.join(', ')}] where the clip carries [${expected.join(', ')}]`);
  }
  } finally { await page.evaluate((was) => { window.__body.dropouts = was; }, dropouts); }
  const frames1 = await page.evaluate(() => window.__body.frames);
  selfCheck.hz = +((frames1 - frames0) / ((Date.now() - t0) / 1000)).toFixed(1);
  if (selfCheck.hz < MIN_HZ) selfCheck.invalid.push(`${selfCheck.hz} frames a second, under ${MIN_HZ}: the page's thumb detector needs the headset's rate`);
  // back to where the wearer stood, with nothing left of the check in the state the checker reads
  await page.evaluate((r) => { const g = window.__glossy; g.rig.position.set(r[0], r[1], r[2]); g.rig.rotation.y = r[3]; }, rig0);
  await page.evaluate(() => window.__glossy.log.flush?.());
  selfCheck.until = await page.evaluate(() => Math.round(performance.now()));
  lastCount = null;
  selfCheck.ran = true; selfCheck.ok = selfCheck.invalid.length === 0;
  const counted = (g) => `${g.asIntended} of ${g.clips} clips read as intended, ${g.misread} misread`;
  for (const [name, g] of Object.entries(selfCheck.gestures)) console.log(`  ${g.ok === false ? 'FAIL' : g.ok ? 'ok  ' : '--  '} ${name.padEnd(22)} ${g.carries ? g.carries : `${g.hand} hand: registered ${g.registered.join(',') || 'nothing'}; ${g.did}; ${g.effect}`}; ${counted(g)}`);
  console.log(`  ${selfCheck.hz} frames a second; thumb reading: ${THUMB}`);
  const useful = Object.entries(selfCheck.gestures).filter(([, g]) => g.effect && g.effect !== 'none').map(([name, g]) => `${name} (${g.effect.replace(/ [\d.]+ m$/, '').replace(/ -?\d+°$/, (m) => m.includes('-') ? ' right' : ' left')}; ${g.asIntended} of ${g.clips} recordings read as intended, ${g.misread} misread)`);
  console.log(`  for an actor's brief, NAMES: ${useful.join(', ') || 'none moved the wearer'}`);
  if (!selfCheck.ok) { console.error(`self-check FAILED, so this emulation is not to be trusted:\n  ${selfCheck.invalid.join('\n  ')}`); await shutdown(); process.exit(1); }
}
// The thumb reading and the travel mode are set whether or not the check runs. A page without that control (an older checkout) cannot be
// told, and travel would not read the thumb as --thumb says: the check fails on it, and without the check it is a warning.
{
  const set = await setControls({ thumbSource: THUMB, locoMode: LOCO });
  for (const [id, flag, want] of [['thumbSource', 'thumb', THUMB], ['locoMode', 'loco', LOCO]]) {
    if (set[id] === want) continue;
    const why = `the page did not take --${flag} ${want}: its ${id} control answered ${JSON.stringify(set[id])}`;
    if (SELF_CHECK) selfCheck.invalid.push(why); else console.error(`WARNING: ${why}`);
  }
}
if (SELF_CHECK) {
  if (Object.keys(GESTURES).length) { console.log('self-check: every gesture in the library, once'); await runSelfCheck(); }
  else { selfCheck.ran = true; selfCheck.ok = selfCheck.invalid.length === 0; if (!selfCheck.ok) { console.error(`self-check FAILED:\n  ${selfCheck.invalid.join('\n  ')}`); await shutdown(); process.exit(1); } }
}

const server = http.createServer(async (req, res) => {
  const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  // While the driver stops, the page is already gone: drop the connection so a client sees that the driver went away.
  if (stopping) return res.destroy();
  try {
    if (req.headers.origin) return send(403, { error: 'requests from a web page are refused' });
    if (req.url === '/frame') return send(200, { frame: await frame() });
    if (req.url === '/checker/state') return send(200, await checkerState());
    if (req.url.startsWith('/checker/sample')) {   // the hands' applied place and aim at 20 Hz, to compare the wobble with recordings
      const ms = Number(new URL(req.url, 'http://x').searchParams.get('ms') || 10000);
      return send(200, await page.evaluate((ms) => new Promise((res) => { const out = []; const t0 = performance.now(); const id = setInterval(() => { const B = window.__body; out.push({ t: Math.round(performance.now() - t0), l: B.hands.left.applied.slice(), r: B.hands.right.applied.slice() }); if (performance.now() - t0 >= ms) { clearInterval(id); res(out); } }, 50); }), ms));
    }
    if (req.url === '/quit' && req.method === 'POST') { send(200, { ok: true }); server.close(); await shutdown(); process.exit(0); }
    if (req.url === '/act' && req.method === 'POST') {
      let body = ''; for await (const c of req) body += c;
      return send(200, await act(JSON.parse(body || '{}')));
    }
    if (req.url === '/checker/set' && req.method === 'POST') {   // a setting on the page, by the id of its control: {"thumbSource":"meta","locoHand":"left"}
      let body = ''; for await (const c of req) body += c;
      return send(200, await setControls(JSON.parse(body || '{}')));
    }
    if (req.url === '/checker/act' && req.method === 'POST') {   // the same body, plus the replay of a recorded trace
      let body = ''; for await (const c of req) body += c;
      return send(200, await act(JSON.parse(body || '{}'), true));
    }
    send(404, { error: 'unknown' });
  } catch (e) { if (stopping) res.destroy(); else send(500, { error: String(e.message || e) }); }
});
server.listen(PORT, '127.0.0.1', () => console.log(`headset driver ready on 127.0.0.1:${PORT}, frames in ${OUT}${selfCheck.ran ? `, self-check ${selfCheck.ok ? 'ok' : 'FAILED'}${selfCheck.hz ? ` at ${selfCheck.hz} frames a second` : ''}, thumb reading: ${THUMB}` : ', no self-check'}`));
