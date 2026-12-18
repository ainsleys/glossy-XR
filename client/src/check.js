// The thumb check: five minutes of a seated wearer's own hands doing the thumb holds that travel will be read from,
// logged frame by frame against what was asked, so the reader's thresholds can be set from those hands. The steps are in
// shared/check-steps.js; test/embodied/check-report.mjs summarises a logged check.
//
// Self-contained on purpose: no project, no microphone, no notes, nothing from main.js. One panel in front of the
// wearer says what to do and counts down; a mark per hand says whether the headset tracks it now. Every frame while in
// VR is logged as { t, step, prompt, hand, phase, head, l, r } and posted once a second to /api/checks/<id>.
import * as THREE from 'three';
import { XRHandModelFactory } from 'three/addons/webxr/XRHandModelFactory.js';
import { JOINTS } from './hands.js';
import { checkSteps } from '../../shared/check-steps.js';

const FAST = new URLSearchParams(location.search).get('fast') === '1';   // every step 0.3 s, for the test
const STEPS = checkSteps().map((s) => ({ ...s, s: FAST ? 0.3 : s.s }));
const DONE_LOG_MS = 1000;            // frames are still logged this long into the last step, then the last batch is sent
const MAX_BATCH = 300;               // frames per request: about 3 s with both hands, some 350 KB, well inside the server's 1 MB body limit after a stretch of failures
const DONE_TRIES = 5, RETRY_MS = 1000;   // at Done, unsent frames are tried this many times, this far apart
const id = `check-${new Date().toISOString().replace(/[:.]/g, '-')}`;   // the ISO time with its colons and dot made safe for a file name

const startBtn = document.querySelector('#start');
const statusEl = document.querySelector('#status');
const setStatus = (s) => { statusEl.textContent = s; };

// ---- scene -------------------------------------------------------------------
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');
document.querySelector('#stage').appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x101216);
const camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.05, 100);
camera.position.set(0, 1.2, 0);
scene.add(new THREE.HemisphereLight(0xffffff, 0x303040, 2));
const grid = new THREE.GridHelper(20, 40, 0x3a4250, 0x232830);
scene.add(grid);
window.addEventListener('resize', () => { camera.aspect = window.innerWidth / window.innerHeight; camera.updateProjectionMatrix(); renderer.setSize(window.innerWidth, window.innerHeight); });

// The panel: a canvas texture on a plane, redrawn only when what it shows changes.
const canvas = document.createElement('canvas');
canvas.width = 1024; canvas.height = 512;
const ctx = canvas.getContext('2d');
const texture = new THREE.CanvasTexture(canvas);
texture.colorSpace = THREE.SRGBColorSpace;
const panel = new THREE.Mesh(new THREE.PlaneGeometry(1.0, 0.5), new THREE.MeshBasicMaterial({ map: texture, transparent: true }));
panel.position.set(0, 1.2, -1.2);
scene.add(panel);
let drawn = '';
function wrap(text, maxW) {
  const lines = []; let line = '';
  for (const w of text.split(' ')) { const tryLine = line ? `${line} ${w}` : w; if (ctx.measureText(tryLine).width > maxW && line) { lines.push(line); line = w; } else line = tryLine; }
  if (line) lines.push(line);
  return lines;
}
function drawPanel(text, count, tracked, foot) {
  const key = JSON.stringify([text, count, tracked, foot]);
  if (key === drawn) return;
  drawn = key;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = 'rgba(16,20,28,0.92)'; ctx.beginPath(); ctx.roundRect(0, 0, canvas.width, canvas.height, 32); ctx.fill();
  ctx.fillStyle = '#f2f2f2'; ctx.font = '600 54px system-ui, sans-serif'; ctx.textBaseline = 'top';
  wrap(text, canvas.width - 96).slice(0, 5).forEach((l, i) => ctx.fillText(l, 48, 48 + i * 68));
  ctx.font = '500 40px system-ui, sans-serif';
  if (count != null) { ctx.fillStyle = '#9fc6ff'; ctx.fillText(`${count}`, canvas.width - 120, canvas.height - 80); }
  if (foot) { ctx.fillStyle = '#b8e0b0'; ctx.fillText(foot, 48, canvas.height - 80); }
  // the tracking marks, left and right, along the bottom
  for (const [i, side] of [[0, 'left'], [1, 'right']]) {
    if (foot) break;
    const x = 64 + i * 220, y = canvas.height - 60;
    ctx.fillStyle = tracked[side] ? '#5fd17a' : '#555b66'; ctx.beginPath(); ctx.arc(x, y, 18, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#d0d4da'; ctx.fillText(side === 'left' ? 'L' : 'R', x + 32, y - 20);
  }
  texture.needsUpdate = true;
}
drawPanel('Press "Start check" on the page.', null, { left: false, right: false });

// ---- hands -------------------------------------------------------------------
const hands = {};                    // handedness -> XRHandSpace while connected
const handModels = new XRHandModelFactory();
for (let i = 0; i < 2; i++) {
  const hand = renderer.xr.getHand(i);
  hand.add(handModels.createHandModel(hand, 'spheres'));
  hand.addEventListener('connected', (e) => { if (e.data?.hand) hands[e.data.handedness] = hand; });
  hand.addEventListener('disconnected', () => { for (const k of Object.keys(hands)) if (hands[k] === hand) delete hands[k]; });
  scene.add(hand);
}
const _v = new THREE.Vector3(), _head = new THREE.Vector3();
const r3 = (n) => +n.toFixed(3);
const r4 = (n) => +n.toFixed(4);
/** The 75 joint coordinates of one hand in metres, or null when it is not tracked this frame (as the session tracer in travel.js). */
function joints(side) {
  const j = hands[side]?.joints;
  if (!j || !j.wrist?.visible) return null;
  const out = new Array(JOINTS.length * 3);
  for (let i = 0; i < JOINTS.length; i++) { const jj = j[JOINTS[i]]; if (!jj) return null; jj.getWorldPosition(_v); out[3 * i] = r3(_v.x); out[3 * i + 1] = r3(_v.y); out[3 * i + 2] = r3(_v.z); }
  return out;
}

// ---- the check ---------------------------------------------------------------
// run.frames is the queue of frames not yet accepted by the server: new frames go on the end, a batch that failed goes
// back on the front, so nothing is dropped and the file keeps the frames in order.
const run = { step: -1, stepAt: 0, t0: 0, frames: [], lastPost: 0, inFlight: null, posted: 0, failed: 0, done: false, saved: false, placed: false };
window.__check = {
  id, steps: STEPS,
  get step() { return run.step; },
  get kind() { return STEPS[run.step]?.kind ?? null; },
  get hand() { return STEPS[run.step]?.hand ?? null; },
  get phase() { return STEPS[run.step]?.phase ?? null; },
  get prompt() { return STEPS[run.step]?.text ?? null; },
  get posted() { return run.posted; },
  get failed() { return run.failed; },      // requests that failed (their frames went back on the queue)
  get pending() { return run.frames.length; },
  get done() { return run.done; },
  get saved() { return run.saved; },
  get drawn() { return drawn; },
  get toned() { return !!run.toned; },
  get panel() { return run.placed ? panel.position.toArray() : null; },
};

/** Sends the oldest queued frames, one request at a time. No keepalive: Chromium refuses a keepalive request whose body
 *  is over 64 KB, and one second of frames with both hands tracked is about 100 KB. A failed request puts its frames
 *  back at the front of the queue for the next flush. */
function flush() {
  run.lastPost = performance.now();
  if (run.inFlight || !run.frames.length) return run.inFlight || Promise.resolve();
  const frames = run.frames.splice(0, MAX_BATCH);
  run.inFlight = fetch(`/api/checks/${id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ frames }) })
    .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); run.posted += frames.length; })
    .catch(() => { run.failed++; run.frames = frames.concat(run.frames); })
    .finally(() => { run.inFlight = null; });
  return run.inFlight;
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Sends everything still queued; a request that fails is tried again after RETRY_MS, DONE_TRIES failures in all. */
async function drain() {
  await run.inFlight;
  for (let tries = 0; run.frames.length && tries < DONE_TRIES;) {
    const before = run.failed;
    await flush();
    if (run.failed > before) { tries++; if (run.frames.length && tries < DONE_TRIES) await wait(RETRY_MS); }
  }
}

async function finish() {
  run.done = true;
  const text = STEPS[STEPS.length - 1].text;
  drawPanel(text, null, {}, 'Saving...');
  setStatus('Saving...');
  await drain();
  run.saved = run.frames.length === 0;
  const msg = run.saved ? `The check was saved (${run.posted} frames).` : `Warning: ${run.frames.length} frames could not be sent; ${run.posted} were saved.`;
  drawPanel(text, null, {}, msg);
  setStatus(`Done. ${msg} Check id: ${id}`);
}

/** Puts the panel at eye height, 1.2 m straight ahead of where the head looks, facing it. Done once, from the first frame
 *  that has both eyes' poses, and left there: it does not follow the head. */
function placePanel(cam) {
  const [eyeL, eyeR] = cam.cameras;
  if (!eyeL || !eyeR) return;                                   // no viewer pose yet: try again next frame
  const head = new THREE.Vector3().copy(eyeL.position).add(eyeR.position).multiplyScalar(0.5);
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(eyeL.quaternion); fwd.y = 0;
  if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, -1);
  fwd.normalize();
  panel.position.set(head.x + fwd.x * 1.2, head.y, head.z + fwd.z * 1.2);
  panel.lookAt(head.x, head.y, head.z);
  run.placed = true;
}

// Two rising notes when the session starts, so entering is unmistakable even before the panel is found. The audio
// context is made in the click on "Start check", since a page may only start sound from a gesture.
let audio = null;
function entryTone() {
  if (!audio) return;
  audio.resume();
  const t0 = audio.currentTime + 0.05;
  for (const [i, hz] of [[0, 660], [1, 880]]) {
    const osc = audio.createOscillator(), gain = audio.createGain(), at = t0 + i * 0.18;
    osc.frequency.value = hz; osc.connect(gain).connect(audio.destination);
    gain.gain.setValueAtTime(0, at); gain.gain.linearRampToValueAtTime(0.25, at + 0.02); gain.gain.exponentialRampToValueAtTime(0.001, at + 0.16);
    osc.start(at); osc.stop(at + 0.17);
  }
  run.toned = true;
}
renderer.xr.addEventListener('sessionstart', entryTone);

function frame(now) {
  if (!renderer.xr.isPresenting || run.done) return;
  const cam = renderer.xr.getCamera();
  if (!run.placed) placePanel(cam);
  if (run.step < 0) { run.step = 0; run.stepAt = now; run.t0 = now; run.lastPost = now; }
  while (run.step < STEPS.length - 1 && now - run.stepAt >= STEPS[run.step].s * 1000) { run.stepAt += STEPS[run.step].s * 1000; run.step++; }
  const s = STEPS[run.step];
  const l = joints('left'), r = joints('right');
  // The head: the point between the two eyes, turned as the left eye. Before the frame is drawn the XR camera holds the
  // left eye's pose only (32 mm off centre), and after it the frustum camera, which sits behind the eyes.
  const [eyeL, eyeR] = cam.cameras;
  if (eyeR) _head.copy(eyeL.position).add(eyeR.position).multiplyScalar(0.5); else _head.copy(cam.position);
  const q = eyeL ? eyeL.quaternion : cam.quaternion;
  run.frames.push({ t: Math.round(now - run.t0), step: run.step, prompt: s.text, hand: s.hand, phase: s.phase,
    head: [r3(_head.x), r3(_head.y), r3(_head.z), r4(q.x), r4(q.y), r4(q.z), r4(q.w)], l, r });
  const left = s.s * 1000 - (now - run.stepAt);
  drawPanel(s.text, s.phase === 'done' ? null : Math.max(1, Math.ceil(left / 1000)), { left: !!l, right: !!r }, s.phase === 'done' ? 'Saving...' : null);
  if (s.phase === 'done' && now - run.stepAt >= DONE_LOG_MS) { finish(); return; }
  if (now - run.lastPost >= 1000) flush();
}
renderer.setAnimationLoop((time) => { frame(performance.now()); renderer.render(scene, camera); });

// ---- entering VR ---------------------------------------------------------------
renderer.xr.addEventListener('sessionend', () => {
  if (run.done) return;
  const at = run.step;
  run.done = true;
  setStatus('The headset session ended early. Saving...');
  drain().then(() => setStatus(`The headset session ended at step ${at + 1} of ${STEPS.length}; ${run.posted} frames saved as ${id}${run.frames.length ? `; warning: ${run.frames.length} frames could not be sent` : ''}. Reload the page for a new check.`));
});
async function start() {
  try {
    audio ??= new AudioContext();
    const session = await navigator.xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor', 'hand-tracking'] });
    await renderer.xr.setSession(session);
    startBtn.disabled = true;
    setStatus(`Running in the headset. Check id: ${id}`);
  } catch (e) { setStatus(`Could not start VR: ${e.message}`); }
}
startBtn.addEventListener('click', start);
(navigator.xr ? navigator.xr.isSessionSupported('immersive-vr').catch(() => false) : Promise.resolve(false)).then((ok) => {
  if (!ok) { startBtn.disabled = true; setStatus('This browser cannot open a VR session. Open this page in the headset browser.'); }
});
