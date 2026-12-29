// The recording code of the page (client/src/recorder.js, client/src/capture.js) in Node, for unit tests: the files run as
// they are; the browser's MediaRecorder, whose stop event comes late, and the page's other modules are stand-ins. The times
// of a lost hand are shortened, so that a test of the buffer takes a third of a second.
import fs from 'node:fs';
import { register } from 'node:module';
import * as THREE from 'three';

export const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export const LATE_MS = 40, BYTES = 100;                                // the stop event's delay; the size of one piece of sound
const LATE_MIC_MS = Number(process.env.GLOSSY_TEST_MIC_MS) || 0;   // run the tests with a slow microphone: GLOSSY_TEST_MIC_MS=60
export const live = new Set();                                        // the made-up recorders that record now
globalThis.window = globalThis;
globalThis.MediaRecorder = class {
  constructor(stream, { mimeType = 'audio/webm' } = {}) { this.state = 'inactive'; this.mimeType = mimeType; }
  static isTypeSupported() { return true; }
  piece() { this.ondataavailable?.({ data: new Blob(['x'.repeat(BYTES)]) }); }
  start() { this.state = 'recording'; live.add(this); this.pieces = setInterval(() => this.piece(), 10); }
  stop() { this.state = 'inactive'; live.delete(this); clearInterval(this.pieces); setTimeout(() => { this.piece(); this.onstop?.(); }, LATE_MS); }
};
/** openMs: how long the microphone takes to open. refuse: it does not open at all. close(): it has to open again, as after the headset has slept. */
export const mic = { openMs: LATE_MIC_MS, refuse: false, close: () => capture.recorder.release() };
const track = Object.assign(new EventTarget(), { readyState: 'live', stop() {}, getSettings: () => ({}) });
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: { getUserMedia: async () => { await wait(mic.openMs); if (mic.refuse) throw new Error('refused'); return { getAudioTracks: () => [track], getTracks: () => [track] }; } } } });

// The page around the recording code: only what it reads while a note is made.
const nothing = () => {}, classList = { add: nothing, remove: nothing };
export const logged = [], stored = [], sent = [], pieces = [];   // pieces: of the session audio
export const BUFFER_MS = 300, OPEN_MS = 40;
globalThis.document = { hidden: false };
globalThis.fetch = async (url) => { pieces.push(url); return { ok: true }; };
const text = (key) => key;
export const page = {
  loudness: 200, mode: 'pinch', session: { visibilityState: 'visible', inputSources: [] },
  VISITOR: false, scene: { add: nothing, remove: nothing }, camera: new THREE.PerspectiveCamera(), rig: new THREE.Group(),
  renderer: { xr: { isPresenting: true, getSession: () => page.session } },
  listener: { context: { state: 'running', createMediaStreamSource: () => ({ connect: nothing, disconnect: nothing }), createAnalyser: () => ({ getByteTimeDomainData: (a) => a.fill(page.loudness) }) } },
  hud: { author: { value: 'First' }, consent: { checked: true }, layer: { value: 'default' }, rec: { classList }, level: { classList }, levelBar: { style: {} }, voiceStart: { checked: true }, status: {} },
  log: Object.assign((kind, data) => logged.push({ kind, ...data }), { session: 's' }), ls: { get: (k, d) => d, set: nothing }, project: { id: 'p' },
  playingId: null, headsetWorn: () => true, xrHands: {}, handsPresent: () => true, handsSummary: nothing, recordMode: () => page.mode, cloudOn: () => false, currentQuestion: () => null, qIndex: 0,
  crosshair: { classList }, cursor: { userData: { edge: { material: {} } }, scale: { setScalar: nothing }, position: new THREE.Vector3() }, talkMode: () => false,
  T: text, say: nothing, setStatus: nothing, fmtDur: String, chatPanel: { messages: [], mesh: {} }, learned: {},
  markers: new Map(), aimPoint: () => ({ point: new THREE.Vector3() }), headAim: () => ({ plain: { point: new THREE.Vector3() }, about: { point: new THREE.Vector3() } }), nearObjects: () => null,
  ...(await import('../../client/src/config.js')), HAND_LOST_BUFFER_MS: BUFFER_MS, HAND_UNTRACKED_MS: 100, HAND_OPEN_MS: OPEN_MS, drawnTransforms: () => ({}), _from: new THREE.Vector3(), _probe: new THREE.Vector3(),
  annotations: { create: async (note) => { stored.push(note); return { id: String(stored.length) }; } },
  chat: { sendAudio: async (project, blob) => { sent.push(blob); return { id: 1 }; } },
};
globalThis.standIns = page;
const capturePath = new URL('../../client/src/capture.js', import.meta.url);
const names = {};                                              // module -> the names capture.js takes from it
for (const [, list, from] of fs.readFileSync(capturePath, 'utf8').matchAll(/^import \{([^}]+)\} from '(\.\/[^']+)';/gm)) names[from] = list.split(',').map((n) => n.trim().split(' as ')[0]).filter(Boolean);
// What capture.js takes from the page and these tests need no answer from. A name that is neither here nor in `page`, or that
// the page's own module does not export, stops the tests: a misspelled import must not pass as a function that does nothing.
const QUIET = new Set(['CHAT_MS_PER_WORD', 'CHAT_SHOW_MS', 'addMarker', 'aimRay', 'answerSaved', 'answerTo', 'awaitWords', 'bloom', 'drawsProposals', 'freshNote', 'onDerivedMark', 'onFreshNote', 'raycaster', 'refreshIdleStatus', 'speakVolume', 'statusLine', 'stepQuestion', 'stopAll', 'wordsCame', 'xrPanel']);
function standIn(file, list) {
  const own = fs.readFileSync(new URL(file, capturePath), 'utf8');
  const exported = new Set([...own.matchAll(/^export (?:async )?(?:const|let|function|class) (\w+)/gm)].map((m) => m[1]).concat([...own.matchAll(/^export \{([^}]+)\}/gm)].flatMap((m) => m[1].split(',').map((n) => n.trim().split(' as ').pop()))));
  return 'data:text/javascript,' + encodeURIComponent(list.map((n) => {
    if (!exported.has(n)) throw new Error(`capture.js imports ${n}, which ${file} does not export`);
    if (!(n in page) && !QUIET.has(n)) throw new Error(`capture.js imports ${n} from ${file}: give it a stand-in in recording-page.mjs`);
    return n in page ? `export const ${n} = globalThis.standIns.${n};` : `export const ${n} = () => {};`;
  }).join('\n'));
}
const swap = Object.fromEntries(['./api.js', './panel.js', './travel.js', './playback.js', './main.js', './config.js', './headset-off.js', './derived.js'].map((m) => [m, standIn(m, names[m])]));
register('data:text/javascript,' + encodeURIComponent(`const swap = ${JSON.stringify(swap)};
export const resolve = (specifier, context, next) => (context.parentURL?.endsWith('/capture.js') && swap[specifier] ? { url: swap[specifier], shortCircuit: true } : next(specifier, context));`));
export const capture = await import(capturePath);
export const { VoiceRecorder } = await import('../../client/src/recorder.js');

export const settled = () => wait(LATE_MS * 3);
export const hand = (handedness) => ({ userData: { handedness, kind: 'hand' } });
export const whole = (blob, ms) => blob.size >= (ms / 10) * BYTES * 0.5;   // half of the pieces that were due: a slow machine makes fewer
/** What a test, also one that failed, left running. */
export async function clean() {
  capture.endWithSession?.(); capture.endMessage(); for (const rec of live) rec.stop(); await settled();
  logged.length = stored.length = sent.length = pieces.length = 0; mic.openMs = LATE_MIC_MS; mic.refuse = false;
  if (LATE_MIC_MS) mic.close();
  Object.assign(page, { loudness: 200, mode: 'pinch' }); page.hud.author.value = 'First';
  page.session.visibilityState = 'visible'; document.hidden = false;
}
/** Run the page's frame loop, as far as recording goes, until the returned function is called. */
export function frameLoop() {
  const id = setInterval(() => { const now = performance.now(); capture.trackRecording(); capture.updateLevel(); capture.voiceStart(now); capture.sessionCapture(now); capture.updateMessage(now); }, 10);
  return () => clearInterval(id);
}
/** A right hand that can be lost, seen, opened and closed. `button: false`: the headset gives none for it. */
export function rightHand({ button = true } = {}) {
  const joint = (x) => { const j = new THREE.Object3D(); j.position.x = x; return j; };
  const source = hand('right'), joints = { wrist: joint(0), 'thumb-tip': joint(0), 'index-finger-tip': joint(0.09) };
  const input = { hand: {}, gamepad: button ? { buttons: [{ pressed: false }] } : undefined };
  const h = {
    source, joints,
    see() { page.xrHands.right = { joints }; capture.handBack(source, input); },
    lose() { delete page.xrHands.right; capture.handGone(source); },
    tips(together) { joints['index-finger-tip'].position.x = together ? 0.01 : 0.09; },
    button(on) { if (button) input.gamepad.buttons[0].pressed = on; },
    close() { h.button(true); h.tips(true); return capture.handResumes(source) ? undefined : capture.beginRecording(source); },
    open() { h.button(false); h.tips(false); capture.handOpens(source); },
  };
  return h;
}
