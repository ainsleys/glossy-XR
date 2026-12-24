// node --test: a recorder's stop event comes a little after stop(). A press in that gap starts nothing, the clip that was
// ending keeps its sound. The recorder and the recording code of
// the page (client/src/recorder.js, client/src/capture.js) run as they are; the browser's MediaRecorder and the page's
// other modules are stand-ins.
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { register } from 'node:module';
import * as THREE from 'three';

const LATE_MS = 40, BYTES = 100;                                // the stop event's delay; the size of one piece of sound
const live = new Set();                                        // the made-up recorders that record now
globalThis.window = globalThis;
globalThis.MediaRecorder = class {
  constructor(stream, { mimeType = 'audio/webm' } = {}) { this.state = 'inactive'; this.mimeType = mimeType; }
  static isTypeSupported() { return true; }
  piece() { this.ondataavailable?.({ data: new Blob(['x'.repeat(BYTES)]) }); }
  start() { this.state = 'recording'; live.add(this); this.pieces = setInterval(() => this.piece(), 10); }
  stop() { this.state = 'inactive'; live.delete(this); clearInterval(this.pieces); setTimeout(() => { this.piece(); this.onstop?.(); }, LATE_MS); }
};
const track = Object.assign(new EventTarget(), { readyState: 'live', stop() {}, getSettings: () => ({}) });
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: { getUserMedia: async () => ({ getAudioTracks: () => [track], getTracks: () => [track] }) } } });

// The page around the recording code: only what it reads while a note is made.
const nothing = () => {}, classList = { add: nothing, remove: nothing };
const logged = [], stored = [], sent = [];
const text = (key) => key;
const page = {
  VISITOR: false, scene: { add: nothing, remove: nothing }, camera: new THREE.PerspectiveCamera(), rig: new THREE.Group(),
  renderer: { xr: { isPresenting: true, getSession: () => null } },
  listener: { context: { state: 'running', createMediaStreamSource: () => ({ connect: nothing, disconnect: nothing }), createAnalyser: () => ({ getByteTimeDomainData: (a) => a.fill(200) }) } },
  hud: { author: { value: 'First' }, consent: { checked: true }, layer: { value: 'default' }, rec: { classList }, level: { classList }, levelBar: { style: {} }, voiceStart: { checked: true }, status: {} },
  log: Object.assign((kind, data) => logged.push({ kind, ...data }), { session: 's' }), ls: { get: (k, d) => d, set: nothing }, project: { id: 'p' },
  xrHands: {}, handsPresent: () => true, handsSummary: nothing, recordMode: () => 'pinch', cloudOn: () => false, currentQuestion: () => null, qIndex: 0,
  crosshair: { classList }, cursor: { userData: {}, scale: { setScalar: nothing }, position: new THREE.Vector3() }, talkMode: () => false,
  T: text, say: nothing, setStatus: nothing, fmtDur: String, chatPanel: { messages: [], mesh: {} }, learned: {},
  markers: new Map(), aimPoint: () => ({ point: new THREE.Vector3() }), drawnTransforms: () => ({}), _from: new THREE.Vector3(), _probe: new THREE.Vector3(),
  annotations: { create: async (note) => { stored.push(note); return { id: String(stored.length) }; } },
  chat: { sendAudio: async (project, blob) => { sent.push(blob); return { id: 1 }; } },
};
globalThis.standIns = page;
const capturePath = new URL('../../client/src/capture.js', import.meta.url);
const names = {};                                              // module -> the names capture.js takes from it
for (const [, list, from] of fs.readFileSync(capturePath, 'utf8').matchAll(/^import \{([^}]+)\} from '(\.\/[^']+)';/gm)) names[from] = list.split(',').map((n) => n.trim().split(' as ')[0]).filter(Boolean);
const standIn = (list) => 'data:text/javascript,' + encodeURIComponent(list.map((n) => `export const ${n} = globalThis.standIns.${n} ?? (() => {});`).join('\n'));
const swap = Object.fromEntries(['./api.js', './panel.js', './travel.js', './playback.js', './main.js'].map((m) => [m, standIn(names[m])]));
register('data:text/javascript,' + encodeURIComponent(`const swap = ${JSON.stringify(swap)};
export const resolve = (specifier, context, next) => (context.parentURL?.endsWith('/capture.js') && swap[specifier] ? { url: swap[specifier], shortCircuit: true } : next(specifier, context));`));
const capture = await import(capturePath);
const { VoiceRecorder } = await import('../../client/src/recorder.js');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const settled = () => wait(LATE_MS * 3);
const hand = (handedness) => ({ userData: { handedness, kind: 'hand' } });
const whole = (blob, ms) => blob.size >= (ms / 10) * BYTES * 0.5;   // half of the pieces that were due: a slow machine makes fewer
after(() => { for (const rec of live) clearInterval(rec.pieces); });   // also when a test failed with something still recording
beforeEach(async () => { for (const rec of live) rec.stop(); await settled();   // what a failed test left
  logged.length = stored.length = sent.length = 0; page.hud.author.value = 'First';
});

test('a recorder that is still stopping starts nothing, and the clip that ends is whole', async () => {
  const r = new VoiceRecorder();
  assert.equal(await r.start(), true);
  await wait(500);
  const first = r.stop();
  assert.equal(await r.start(), false);
  assert.equal(live.size, 0);
  const clip = await first;
  assert.ok(whole(clip.blob, 500), `${clip.blob.size} bytes`);
  assert.equal(await r.start(), true);                          // once it has stopped, the next clip starts as ever
  assert.equal(live.size, 1);
  await r.stop();
  assert.equal(live.size, 0);
});

test('a second pinch, key, mouse press or message while the note before is still stopping starts nothing, then or later; the note is stored whole, once', async () => {
  for (const [name, press] of [
    ['pinch', () => capture.beginRecording(hand('right'))],
    ['key', () => capture.beginRecording(page.camera, { via: 'key' })],
    ['mouse', () => capture.beginRecording(page.camera, { via: 'mouse' })],
    ['message', () => capture.beginMessage()],
  ]) {
    stored.length = logged.length = 0;
    const source = hand('right');
    await capture.beginRecording(source);
    await wait(500);
    capture.releaseRecording(source);
    await press();
    assert.equal(live.size, 0, `${name}: nothing records`);
    if (name !== 'message') assert.ok(logged.some((e) => e.kind === 'record:blocked' && e.reason === 'still stopping'), `${name}: the log says why`);
    await settled();
    assert.equal(live.size, 0, `${name}: nor later`);
    assert.equal(stored.length, 1, name);
    assert.ok(whole(stored[0].blob, 500), `${name}: ${stored[0].blob.size} bytes`);
    assert.equal(stored[0].author, 'First');
  }
  const source = hand('right');                                 // and the page is free for the next note
  await capture.beginRecording(source);
  assert.equal(live.size, 1);
  await wait(400);
  capture.releaseRecording(source);
  await settled();
  assert.equal(stored.length, 2);
});
