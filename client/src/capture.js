// Capture: recording notes. The microphone and its level meter, beginRecording / endRecording, the
// rule that decides which thing a note is about (dwell), the wrist microphone, voice start, the
// always-on session recording and the session audio upload, and spoken messages to the laptop,
// which use the same recorder. Moved out of main.js; main.js calls the update functions from its
// animation loop and adds the cursor and the wrist microphone to the scene.
//
// This file and main.js import each other. That works only while nothing here reads an import from main.js
// or from capture.js, playback.js, panel.js or travel.js while the file loads: use them inside functions only.

import * as THREE from 'three';
import { HandTrace } from './hands.js';
import { VoiceRecorder, SessionAudio } from './recorder.js';
import { annotations as annotationsApi, chat as chatApi } from './api.js';
import { T, say, setStatus, fmtDur, statusLine, chatPanel, xrPanel, CHAT_SHOW_MS, CHAT_MS_PER_WORD, learned, awaitWords, wordsCame } from './panel.js';
import { _from, _probe } from './travel.js';
import { MARKER_RADIUS, QUIET_PEAK, SILENT_PEAK } from './config.js';
import { markers, addMarker, bloom, freshNote, onFreshNote, aimPoint, aimRay, raycaster, playingId, refreshIdleStatus, headAim, nearObjects, stopAll, drawnTransforms, drawsProposals } from './playback.js';
import { onDerivedMark, answerTo, answerSaved } from './derived.js';
import { headsetWorn } from './headset-off.js';
import { carry, carryDirection } from '../../shared/transform.js';
import {
  VISITOR, scene, camera, rig, renderer, listener, hud, log, ls, project, xrHands,
  handsPresent, handsSummary, recordMode, cloudOn, currentQuestion, qIndex, stepQuestion, crosshair, cursor, talkMode, speakVolume,
} from './main.js';

// The microphone is asked for here, on the flat page, in the gesture that ticks
// consent: a permission prompt that first appears inside an immersive session
// may not be seen (Quest Browser), and the first clip would be lost to it. With
// consent already ticked from an earlier visit, the first click on the page does it.
let micState = 'unasked';            // unasked | asking | ready | blocked | ended
async function readyMic() {
  if (micState === 'ready' || micState === 'asking') return;
  micState = 'asking';
  try { await recorder.init(); attachLevel(recorder.stream); micState = 'ready'; say('status.micReady', {}, { hold: 1500 }); log('mic:ready'); }
  catch (e) { micState = 'blocked'; say('status.micBlocked', { error: e.message }, { hold: 4000 }); log('mic:error', { error: e.message }); }
}

// Microphone level while recording, from an analyser on the capture stream,
// shown as a bar in the HUD and on the headset panel. The timer is in the
// status text ("recording… 3s").
let level = 0, levelNode = null, levelData = null, levelSrc = null, recStatusBase = '', recSecs = -1, recPeak = 0;
function measureLevel() {
  if (!levelNode) return 0;
  levelNode.getByteTimeDomainData(levelData);
  let s = 0; for (let i = 0; i < levelData.length; i++) { const v = (levelData[i] - 128) / 128; s += v * v; }
  return Math.min(1, Math.sqrt(s / levelData.length) * 4);
}
function updateLevel() {
  if (!recorder.isRecording) { if (level) { level = 0; hud.levelBar.style.width = '0%'; } hud.level.classList.remove('on'); return; }
  if (levelNode) {
    level = measureLevel();
    recPeak = Math.max(recPeak, level);
    if (recOpts.via !== 'session' && !messaging) voicedSample(level, performance.now());   // the always-on recording counts its voiced frames in sessionCapture, from where the voice began
  }
  hud.level.classList.add('on');
  hud.levelBar.style.width = `${Math.round(level * 100)}%`;
  if (listening()) return;                                    // waiting for a voice: nothing to count yet
  const secs = Math.floor((performance.now() - (recOpts.via === 'session' ? sess.spokeAt : recorder.startedAt)) / 1000);
  if (secs !== recSecs) { recSecs = secs; say('status.recTimer', { base: recStatusBase, secs }); }
}
// The level over the voiced part of the clip being recorded: the frames at or above the level that counts as a pause
// (sess.vStop in the always-on recording, VOICE_STOP otherwise). It uses the level the page already measures for the
// voice detector (measureLevel), so there is no second meter. In the always-on recording sessionCapture counts frames
// from sess.above, where the voice began, and starts the count again whenever sess.above goes back to 0. t0 is the
// first voiced frame and t1 the last, on the page clock (performance.now()), the clock of the trace and the session
// audio. floor is the room's level when the voice began; only the always-on recording follows it, so it is null elsewhere.
const voiced = { sum: 0, n: 0, peak: 0, t0: 0, t1: 0, floor: null };
function voicedReset() { voiced.sum = voiced.n = voiced.peak = voiced.t0 = voiced.t1 = 0; voiced.floor = null; }
function voicedSample(lvl, now) {
  if (lvl < (recOpts.via === 'session' ? sess.vStop : VOICE_STOP)) return;
  voiced.sum += lvl; voiced.n++; voiced.peak = Math.max(voiced.peak, lvl); voiced.t1 = now;
  if (!voiced.t0) voiced.t0 = now;
}
/** The voiced part's levels, rounded, or null when no frame was voiced or no meter ran. */
function voicedLevels() {
  if (!voiced.n) return null;
  const r3 = (x) => Math.round(x * 1000) / 1000;
  return { t0: Math.round(voiced.t0), t1: Math.round(voiced.t1), mean: r3(voiced.sum / voiced.n), peak: r3(voiced.peak), floor: voiced.floor === null ? null : r3(voiced.floor) };
}

// ---- recording -------------------------------------------------------------

const recorder = new VoiceRecorder();
function attachLevel(stream) {
  try {
    const ctx = listener.context;
    if (ctx.state === 'suspended') ctx.resume();
    if (!levelSrc || levelSrc.mediaStream !== stream) {
      levelSrc?.disconnect();
      levelSrc = ctx.createMediaStreamSource(stream);
      levelNode = ctx.createAnalyser(); levelNode.fftSize = 512;
      levelSrc.connect(levelNode);                         // analyser only; never to the destination (that would be feedback)
      levelData = new Uint8Array(levelNode.fftSize);
    }
  } catch {}
}
// What the browser gave for each new microphone stream, since the processing it applies (echo cancellation, noise
// suppression, automatic gain) changes the levels and the audio that later analysis reads. The device id is left out.
// The track's label is not kept either: the label of a Bluetooth or USB microphone often contains its owner's name, and
// the session log goes to the server. Only the kind of device the label names is logged.
const labelKind = (label = '') => (/bluetooth|airpods|hands-?free/i.test(label) ? 'bluetooth' : /usb/i.test(label) ? 'usb' : /built-?in|internal|integrated/i.test(label) ? 'builtin' : 'other');
recorder.onstream = (stream) => {
  const track = stream.getAudioTracks()[0], s = track?.getSettings?.() || {};
  log('mic:settings', { echoCancellation: s.echoCancellation, noiseSuppression: s.noiseSuppression, autoGainControl: s.autoGainControl, channelCount: s.channelCount, sampleRate: s.sampleRate, labelKind: labelKind(track?.label), agc: recorder.agc });
};
// The gain setting (main.js) applies to the next stream. With the microphone open and nothing recording, the stream is
// closed and opened again now, so the change applies at once. Otherwise it applies the next time the microphone opens.
function reopenMic() {
  if (micState !== 'ready' || recorder.isRecording || starting || messaging || recorder.stopping) return;
  recorder.release(); micState = 'unasked'; readyMic();
}
recorder.onstart = (stream) => { attachLevel(stream); if (micState !== 'ready') { log('mic:ready', { via: micState === 'ended' ? 'reacquired' : 'first clip' }); micState = 'ready'; } };
// The browser ended the microphone track (headset asleep, device unplugged). A clip in flight is
// closed by the loop's track-ended check; the next clip, or the hands reconnecting, asks again.
recorder.onended = () => { micState = 'ended'; log('mic:ended', { recording: !!anchorSource }); if (!anchorSource) say('status.micEnded', {}, { hold: 3000 }); };

let anchorSource = null;             // Object3D whose aim decides the anchor while recording
let starting = null;                 // source whose recording is still waiting on the microphone
let releasedEarly = false;           // trigger/button let go before the microphone was ready
let recOpts = {};                    // { parent } for a reply
// The always-on recording (see sessionCapture): its state, and what counts as a recording to the rest of the page.
const VOICE_STOP_LEVEL = 0.06;   // VOICE_STOP, which is declared further down with the voice-start rule
// hands: the wearer uses hands, in view or not, so the recording runs; keeps: a hand was tracked, so the session recording
// goes on when controllers are picked up; clearAt: since when the headset has reported no controller (0 while it reports one).
const sess = { spokeAt: 0, above: 0, quiet: 0, silent: 0, voiced: 0, low: 0, last: 0, hands: false, keeps: false, clearAt: 0, retryAt: 0, floor: 0, floorAt: 0, winAt: 0, winMin: 0, winMax: 0, heard: false, hold: false, vStop: VOICE_STOP_LEVEL, sampled: false };   // sampled: this headset session's voice sample is logged. main.js clears it at the session's start
const headNote = (via) => via === 'mic' || via === 'session';   // a note that lands on what the head rested on
const listening = () => recorder.isRecording && recOpts.via === 'session' && !sess.spokeAt;
const noteRunning = () => recorder.isRecording && !listening();
let releaseAt = 0;                   // performance.now() at the release that ended the clip
let saving = false;                  // between the end of a clip and its save: no new clip starts by voice, so "saved" is seen
let lastPlacementMs = null;          // release -> provisional marker visible, measured on the last clip

// The author's viewpoint over the clip, sampled at POSE_HZ from the camera's
// world transform. In XR that is the headset pose; on desktop it is the
// mouse-steered virtual camera, recorded with poseSource 'desktop' so a viewer
// never mistakes it for a gaze path.
// What a wrist-microphone note is about. The note used to attach to whatever the head faced at the moment the
// microphone came up, and a person who raised it and then turned to the thing could not change that (14 Dec 2026).
// Now the client keeps, for the length of the clip, how long the head rested on each named thing, and counts the
// time with the voice up most. The thing with the most wins, and the mark goes to the middle of where the head
// rested on it. The thing faced at the start has a head start, so a glance elsewhere does not move the note.
// "Rested" means the head was turning slower than DWELL_MAX_DEG_S: a sweep across a wall is not attention.
const DWELL_MAX_DEG_S = 40, DWELL_HEAD_START_S = 0.8, DWELL_SILENT_WEIGHT = 0.25, DWELL_LEAD_S = 0.3, DWELL_SETTLE_S = 0.5;
const dwell = { things: new Map(), lead: undefined, lastDir: null, lastAt: 0 };
// Objects that came within 30 degrees of the head ray during the note (headAim in playback.js; trackRecording says when). They go with the
// note, and the server moves the note to one of them if the transcript names it.
const near = new Map();
const _dwDir = new THREE.Vector3();
// Per thing, how many samples the cone gave and how many in all, and the size and background flag headAim gave. The
// server reads them to decide whether the words may move the note (shared/name-words.js).
function seen(th, aim) {
  th.n = (th.n || 0) + 1; if (aim.by === 'cone') th.cone = (th.cone || 0) + 1;
  if (aim.size) th.size = aim.size;
  th.background = !!aim.background;
  return th;
}
/** A point the head rested on, with the asset it lies on: two assets may hold things of one name. */
const spot = (aim) => Object.assign(aim.point.clone(), { assetId: aim.assetId });
/**
 * A model is drawn at another transform: what an open or unsaved recording holds about it goes along. That is the points
 * the head rested on, the point the note began with, the near objects with the head ray they were seen from, and the
 * provisional marks. Without this a note about a model that moves while the person speaks would stay at the old place.
 */
function carryPoints(assetId, from, to) {
  const points = new Set();
  for (const th of [...dwell.things.values(), dwell.cand]) for (const p of th?.points || []) if (p.assetId === assetId) points.add(p);
  if (recOpts.anchor?.assetId === assetId) points.add(recOpts.anchor.point);
  for (const m of pendingMarkers) if (m.userData.assetId === assetId) points.add(m.position);
  for (const k of near.values()) if (k.assetId === assetId) { Object.assign(k.ray, carryDirection(k.ray, from, to)); points.add(k.origin); points.add(k.p); }
  for (const p of points) Object.assign(p, carry(p, from, to));
}
function dwellStart(aim) {
  dwell.things.clear(); dwell.lead = aim?.objectId; dwell.lastDir = null; dwell.lastAt = 0; dwell.cand = null; near.clear();
  if (aim?.objectId) dwell.things.set(aim.objectId, seen({ score: DWELL_HEAD_START_S, points: [spot(aim)] }, aim));
}
function dwellSample(aim, lvl, now) {
  const dt = dwell.lastAt ? Math.min(0.1, (now - dwell.lastAt) / 1000) : 0; dwell.lastAt = now;
  camera.getWorldDirection(_dwDir);
  const turned = dwell.lastDir && dt > 0 ? THREE.MathUtils.radToDeg(_dwDir.angleTo(dwell.lastDir)) / dt : 0;
  (dwell.lastDir ||= new THREE.Vector3()).copy(_dwDir);
  if (!aim.objectId || !dt || turned > DWELL_MAX_DEG_S) { dwell.cand = null; return false; }
  if (recOpts.via === 'session' ? !sess.spokeAt : (levelNode && recPeak < QUIET_PEAK)) {
    // Before the first word nothing has been said about anything: the note is about whatever the head rests on now.
    // Resting on a thing for DWELL_SETTLE_S makes it the subject and gives it the head start.
    if (aim.objectId === dwell.lead) { dwell.cand = null; const th = dwell.things.get(dwell.lead); if (th && th.points.length < 600) seen(th, aim).points.push(spot(aim)); return false; }
    if (dwell.cand?.id !== aim.objectId) dwell.cand = { id: aim.objectId, since: now, points: [] };
    seen(dwell.cand, aim).points.push(spot(aim));
    if (now - dwell.cand.since < DWELL_SETTLE_S * 1000) return false;
    dwell.things.clear(); dwell.things.set(aim.objectId, { ...dwell.cand, score: DWELL_HEAD_START_S }); dwell.lead = aim.objectId; dwell.cand = null;
    return true;
  }
  let th = dwell.things.get(aim.objectId); if (!th) dwell.things.set(aim.objectId, th = { score: 0, points: [] });
  seen(th, aim);
  th.score += dt * (lvl >= (recOpts.via === 'session' ? sess.vStop : VOICE_STOP) ? 1 : DWELL_SILENT_WEIGHT);
  if (th.points.length < 600) th.points.push(spot(aim)); else th.points[Math.floor(Math.random() * 600)] = spot(aim);   // a long clip: keep a sample of the whole of it
  const lead = dwell.things.get(dwell.lead);
  if (aim.objectId !== dwell.lead && (!lead || th.score > lead.score + DWELL_LEAD_S)) { dwell.lead = aim.objectId; return true; }
  return false;
}
/** The thing the clip is about and the middle of where the head rested on it; null when the head rested on nothing named. */
function dwellAnchor() {
  const th = dwell.things.get(dwell.lead); if (!th?.points.length) return null;
  const mid = (k) => th.points.map((p) => p[k]).sort((a, b) => a - b)[th.points.length >> 1];
  const m = new THREE.Vector3(mid('x'), mid('y'), mid('z'));
  let best = th.points[0]; for (const p of th.points) if (p.distanceToSquared(m) < best.distanceToSquared(m)) best = p;   // a point that was looked at, not an average inside the thing
  // by: 'cone' when most of the samples on the thing came from the cone, not from the centre ray hitting it
  return { point: best.clone(), objectId: dwell.lead, assetId: best.assetId, by: th.cone > th.n / 2 ? 'cone' : undefined, size: th.size, background: th.background, scores: Object.fromEntries([...dwell.things].map(([k, v]) => [k, +v.score.toFixed(1)])) };
}

const POSE_HZ = 10;
const pose = { samples: [], timer: null, t0: 0, source: 'desktop' };
const _pp = new THREE.Vector3(), _pq = new THREE.Quaternion();
function poseStart() {
  clearInterval(pose.timer);
  pose.samples = []; pose.t0 = performance.now(); pose.source = renderer.xr.isPresenting ? 'xr' : 'desktop';
  poseSample();
  pose.timer = setInterval(poseSample, 1000 / POSE_HZ);
}
function poseSample() {
  camera.getWorldPosition(_pp); camera.getWorldQuaternion(_pq);
  pose.samples.push({ t: Math.round(performance.now() - pose.t0), p: [_pp.x, _pp.y, _pp.z], q: [_pq.x, _pq.y, _pq.z, _pq.w] });
}
function poseStop() { clearInterval(pose.timer); pose.timer = null; poseSample(); return pose.samples; }

async function beginRecording(source, opts = {}) {
  if (recorder.isRecording || starting || messaging) return;
  // The clip before is still stopping: its stop event comes a little after stop(). Nothing starts in that gap: the first
  // clip's end would clear away what belongs to the second (resetRecordingUi) and leave its recorder running with no owner,
  // and the first clip would lose its sound. But nobody should hold and speak into nothing, so a press that is a hold (a
  // pinch, a trigger, the mouse button, R for a reply) waits, and its note starts when the stop is done if it is still held (startWaiting).
  // The same goes for a hold that comes while a message that was given up still waits for the microphone.
  const held = !opts.voice && (source !== camera || opts.via === 'mouse' || !!opts.parent);   // a reply is held with R
  if (recorder.stopping || (msgOpening && held)) {
    log('record:blocked', { reason: 'still stopping', held });
    if (held) waiting = { source, opts: { ...opts, author: hud.author.value.trim() }, project: project?.id, session: renderer.xr.getSession(), at: performance.now() };
    return;
  }
  const via = opts.voice ? 'voice' : opts.parent ? 'reply' : source === camera ? (opts.via || 'key') : handsPresent() ? 'pinch' : 'trigger';
  if (!project) { log('record:blocked', { reason: 'no project', via }); return say('status.noProject'); }
  if (!hud.author.value.trim()) { log('record:blocked', { reason: 'no name', via }); return say('status.noName'); }
  if (!hud.consent.checked) { log('record:blocked', { reason: 'no consent', via }); return say('status.noConsent'); }
  if ('speechSynthesis' in window && opts.via !== 'session') speechSynthesis.cancel();   // never record over our own voice
  starting = source; releasedEarly = false; recOpts = { ...opts, projectId: project.id, via, author: opts.author || hud.author.value.trim() };
  const silent = via === 'session';   // the always-on recording waits for a voice: it says and shows nothing until one comes
  if (!silent) say('status.micStarting');
  try { await recorder.start(); }
  catch (e) {
    try { recorder.release(); await recorder.start(); }   // a stream the browser ended under us (headset asleep, device gone): ask once more before giving up
    catch (e2) { starting = null; recOpts = {}; const again = silent && micState === 'blocked'; micState = 'blocked'; if (again) return; log('record:blocked', { reason: 'mic', via, error: e2.message }); return say('status.micBlockedShort', { error: e2.message }); }   // the always-on recording asks again every few seconds: said and logged once
  }
  starting = null;
  if (!silent) log('record:start', { source: via, question: currentQuestion() ? qIndex : undefined, layer: hud.layer.value, presenting: renderer.xr.isPresenting, hands: handsPresent() });
  anchorSource = source;
  poseStart();
  if (renderer.xr.isPresenting) handTrace.start();          // hands, if the headset tracks them, travel with the clip
  if (!silent) cursorAs(opts.parent ? null : 'record');      // a listening clip begun again keeps the aim mark it had
  if (!silent) { hud.rec.classList.add('on'); crosshair.classList.add('rec'); }
  const q = currentQuestion();
  recPeak = 0; voicedReset();
  if (headNote(via)) dwellStart(opts.anchor);
  if (silent) return;
  recStatusBase = opts.parent ? T('status.recordingReply') : opts.via === 'mic' ? (opts.anchor?.objectId ? T('status.talkingAbout', { object: opts.anchor.objectId }) : T('status.talking')) : q ? T('status.recordingAnswer', { n: qIndex + 1 }) : VISITOR ? T('status.recording') : T('status.recordingLayer', { layer: hud.layer.value });
  recSecs = -1;
  say('status.recTimer', { base: recStatusBase, secs: 0 });
  if (releasedEarly) endRecording();  // the first press on a cold mic: honour the release that already happened
}

// A press held while the clip before was still stopping: { source, opts, project, session, at }. Its note may begin only if
// the same hold has been there without a break until the stop is done. The page is told when a hold ends, and forgets the
// press then, so a press that is still here has been held all the time:
//   a hand's pinch or a controller's trigger: its release (releaseRecording), its input source going away, also when it comes
//     back (`disconnected` in main.js), another headset session (`session`, and sessionstart and sessionend in main.js);
//   the mouse button: let go anywhere, the pointer lock lost, or the window without focus (main.js);
//   R for a reply: its key let go, or the window without focus (main.js). The mouse and R share a source, so the end of one
//     forgets the other too: nothing starts, which is the safe side.
// A microphone that is refused forgets it as well (beginMessage).
let waiting = null;
/** What held the waiting press ended or can no longer be known to hold. With no source: whatever waits. */
function forgetWaiting(source) { if (!source || waiting?.source === source) waiting = null; }
/** The recorder has stopped, and whoever stopped it is done: a press that is still held begins its note now, as any other press does. */
function startWaiting() {
  if (!waiting || recorder.stopping) return;
  const { source, opts, project: pressedIn, session, at } = waiting; waiting = null;
  if (pressedIn !== project?.id || session !== renderer.xr.getSession()) return;
  if (source !== camera && (!renderer.xr.isPresenting || source.visible === false)) return;   // the session is over, or the headset gives no pose for what held it
  log('record:late-start', { source: opts.parent ? 'reply' : source === camera ? 'mouse' : source.userData.kind, waitedMs: Math.round(performance.now() - at) });
  beginRecording(source, opts);
}
recorder.onstopped = startWaiting;

// Release of the button/trigger that started a recording. Safe to call while the mic is still warming up.
function releaseRecording(source) {
  if (starting === source) { releasedEarly = true; releaseAt = performance.now(); return; }
  if (waiting?.source === source) waiting = null;             // let go before the clip before had stopped: nothing starts
  if (recorder.isRecording && anchorSource === source) { releaseAt = performance.now(); endRecording('release'); }
}

// Reset the recording UI when the microphone stops on its own (track ended,
// device unplugged) or when the clip cannot be kept.
function resetRecordingUi() {
  voiceArmed = false;                                         // whatever ended this clip, wait for a pause before speech can start another
  clearInterval(pose.timer); pose.timer = null;
  handTrace.reset();
  if (cursor.userData.kind !== 'aim') cursorAs(null);        // the aim mark outlives a listening clip begun again; trackRecording hides it
  anchorSource = null; recOpts = {};
  hud.rec.classList.remove('on'); crosshair.classList.remove('rec');
}

// A provisional marker goes into the scene at release, before the clip is
// encoded or uploaded, so the mark lands where the user is still looking.
const pendingMarkers = new Set();
function placeProvisional(anchor, assetId) {
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(MARKER_RADIUS, 12, 8), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5, wireframe: true, fog: false }));
  mesh.position.copy(anchor); mesh.userData.assetId = assetId; mesh.visible = !drawsProposals();   // no spoken note is drawn beside proposed ones
  scene.add(mesh); pendingMarkers.add(mesh);
  lastPlacementMs = Math.round(performance.now() - releaseAt);
  return mesh;
}
function clearProvisional(mesh) { scene.remove(mesh); pendingMarkers.delete(mesh); }

// Ends the clip being recorded: stops the recorder, then saves the clip (encoding, upload, marker). With `detach` it
// returns once the recorder has stopped, as { saved }, a promise of the save, so a caller that needs the microphone
// (beginMessage) does not wait for the upload.
async function endRecording(reason = 'release', { detach = false } = {}) {
  if (!recorder.isRecording) return;
  const opts = recOpts; recOpts = {};
  const heldMs = Math.round(performance.now() - recorder.startedAt);
  if (opts.projectId !== project?.id) {                     // the project changed under the recording: nothing sensible to anchor to
    anchorSource = null;
    await recorder.stop(); resetRecordingUi();
    log('record:end', { reason: 'project-changed', source: opts.via, durationMs: heldMs }); log('record:discarded', { reason: 'project changed', source: opts.via });
    return say('status.projectChanged');
  }
  const parentRec = opts.parent ? markers.get(opts.parent)?.record : null;
  const { point: anchor, objectId, assetId, by, size, background } = parentRec
    ? { point: new THREE.Vector3(parentRec.anchor.x, parentRec.anchor.y, parentRec.anchor.z), objectId: parentRec.anchor.objectId, assetId: parentRec.anchor.assetId }
    : (headNote(opts.via) && dwellAnchor()) || opts.anchor || aimPoint(anchorSource);   // the wrist microphone: the thing the head rested on while the person spoke
  const nearList = headNote(opts.via) && !parentRec ? nearObjects(near) : null;   // now: the next clip clears `near` when it starts
  const provisional = placeProvisional(anchor, assetId);
  const at = { x: anchor.x, y: anchor.y, z: anchor.z };      // measured now, as the models are drawn now: the server carries it to where they are stored when the note arrives
  const assetTransforms = drawnTransforms([assetId, ...(nearList || []).map((o) => o.assetId)]);
  anchorSource = null; saving = true;                        // from here the clip is ending on purpose: the loop's "track ended" check and voice start both stand down until it is saved
  const samples = poseStop();
  const hands = handTrace.stop();
  const peak = recPeak;                                      // the always-on recording starts again at once, and that resets recPeak
  const levels = voicedLevels();                             // and voiced
  const answer = levels && answerTo(levels.t0, levels.t1);   // the proposed note whose card was up longest while the remark was spoken, if any (derived.js); a clip without a voice answers nothing
  const clip = await recorder.stop();
  resetRecordingUi();
  log('record:end', { reason, source: opts.via, durationMs: heldMs, hands: handsSummary(hands), about: headNote(opts.via) && !parentRec ? { object: objectId, first: opts.anchor?.objectId, rested: dwellAnchor()?.scores } : undefined });
  // The first voice of a headset session in the always-on recording is a known sample of the wearer's voice, so
  // later analysis can tell it from other voices. Whatever was said, it is logged once, and the clip goes on to be an
  // ordinary note.
  if (opts.via === 'session' && !sess.sampled && levels) { sess.sampled = true; log('session:voice-sample', levels); }
  if (!clip) { clearProvisional(provisional); saving = false; log('record:discarded', { reason: 'too short', source: opts.via, durationMs: heldMs }); return setStatus(''); }   // quietly: a slipped pinch is not worth a message (the wearer, 21 Oct)
  // Raising the wrist and lowering it again without a word left an empty note on the object (14 Dec 2026). The wrist
  // microphone starts by where the hand is, not by a held button, so silence there means nothing was meant. Only a
  // clip with no sound at all goes: quiet speech is kept and reported, as on every other way of recording.
  if (opts.via === 'mic' && !parentRec && levelNode && peak < SILENT_PEAK) { clearProvisional(provisional); saving = false; log('record:discarded', { reason: 'silent', source: opts.via, durationMs: heldMs }); return say('status.nothingHeard', {}, { hold: 2500 }); }
  const save = async () => {
    say('status.saving');
    const q = currentQuestion();
    try {
      const rec = await annotationsApi.create({
        project: project.id, ...clip, anchor: at, objectId, assetId, assetTransforms, nearObjects: nearList, author: opts.author || hud.author.value.trim(), stage: hud.layer.value, consent: true,
        about: headNote(opts.via) && !parentRec && objectId ? { by, size, background } : null,   // how the head note's object was chosen, and its size
        parent: parentRec?.id, pose: samples, poseSource: pose.source, hands,
        levels: levels && { mean: levels.mean, peak: levels.peak, floor: levels.floor },   // how loud the voiced part was, and the room under it
        cloudConsent: ls.get('glossy.consent', '0') === 'cloud' && cloudOn(),   // the server also checks the project
        prompt: q?.text, mode: q ? 'interview' : 'walk',
      });
      clearProvisional(provisional);
      const quiet = levelNode && peak < QUIET_PEAK;                 // the level meter never moved: likely the wrong input or a muted microphone
      // The first save of a session says what the chime that comes with it means: in a worn session (18 Dec 2026) the
      // chime played four times and the wearer did not know what it was.
      const chimeKnown = learned.chime;
      // The line for a note on this object. It is written again when the transcript comes, because the words may have moved
      // the note to another thing (awaitWords in panel.js). In a pass over proposed notes no spoken note is drawn on a thing, and the line names none.
      const savedLine = (object) => {
        const saved = parentRec ? T('status.savedReply', { author: parentRec.author })
          : T(object && !drawsProposals() ? (hands ? 'status.savedOnWith' : 'status.savedOn') : hands ? 'status.savedWith' : 'status.saved', { dur: fmtDur(clip.durationMs), object });
        const line = quiet ? T('status.savedQuiet', { saved }) : saved;
        return chimeKnown ? line : T('status.savedChime', { saved: line });
      };
      setStatus(savedLine(objectId), { hold: quiet ? 5000 : headNote(opts.via) ? 4000 : 2000 });   // the wrist microphone's line is read after the hand comes down
      learned.chime = true;
      log('record:saved', { id: rec.id, source: opts.via, durationMs: clip.durationMs, placementMs: lastPlacementMs, quiet: !!quiet, objectId, hands: handsSummary(rec.hands), reply: !!parentRec, question: q ? qIndex : undefined });
      answerSaved(answer, rec.id);
      if (headNote(opts.via)) learned.note = true;
      addMarker(rec);                 // local echo; server broadcast is deduped by id (the parent's reply count arrives as annotation:updated)
      freshNote(rec.id);
      bloom(rec.id);
      awaitWords(rec.id, savedLine(objectId), savedLine);
      if (markers.has(rec.id)) wordsCame(markers.get(rec.id).record);   // the transcript may have overtaken the answer to the upload
      if (q) stepQuestion(1);
    } catch (e) {
      clearProvisional(provisional);
      log('record:discarded', { reason: 'save failed', source: opts.via, error: e.message });
      say('status.saveFailed', { error: e.message });
    }
    saving = false;
  };
  if (detach) return { saved: save() };
  await save();
}

// A spoken message to the laptop: recorded with the clip recorder but kept out
// of the annotations, posted as audio, transcribed by the server, shown on the
// chat panel. While one records, clips stand down (no voice start, no pinch).
let messaging = null, msgQuiet = 0, msgOpening = false;       // msgOpening: a message waits for the microphone, also one that was ended meanwhile
const MSG_STOP_MS = 1500, MSG_MIN_MS = 700, TALK_STOP_MS = 2500, TALK_MSG_MAX_MS = 45_000;   // talk mode waits 2.5 s: 1.5 s split the wearer's slow sentences in two (21 Dec 2026)
// Show the chat panel from now, for CHAT_SHOW_MS or CHAT_MS_PER_WORD for each word of the newest line, whichever is longer.
function showChat() {
  const newest = chatPanel.messages[chatPanel.messages.length - 1];
  const words = String(newest?.text || '').split(/\s+/).filter(Boolean).length;
  chatPanel.shownAt = performance.now(); chatPanel.showMs = Math.max(CHAT_SHOW_MS, CHAT_MS_PER_WORD * words);
}
// The wearer opens the panel again, from the sign on the status panel: the replies count as read.
function openChat() { showChat(); chatPanel.unread = 0; log('chat:open'); }
function onChat(m, { history = false } = {}) {
  if (m.session && m.session !== log.session) return;          // for another page
  const i = chatPanel.messages.findIndex((x) => x.id === m.id);
  if (i >= 0) chatPanel.messages[i] = { ...chatPanel.messages[i], ...m }; else chatPanel.messages.push(m);
  if (chatPanel.messages.length > 40) chatPanel.messages.splice(0, chatPanel.messages.length - 40);
  if (history) return;
  if (m.role === 'operator' && i < 0) chatPanel.unread++;
  // A new message or reply, or a change to one, shows the panel again. Not while a note plays: the panel would cover
  // the view, so only the sign on the status panel shows, and the status line keeps the note.
  if (!playingId) showChat();
  if (m.role === 'operator') { log('chat:received', { id: m.id }); if (!playingId) say('status.chatReceived', {}, { hold: 2500 }); }
  if (m.role === 'operator' && m.audioUrl && talkMode() && !spoken.ids.has(m.id)) { spoken.ids.add(m.id); spoken.queue.push(m); }
}

// Talk mode: the operator's spoken replies. The server sends an operator row twice when it is to be spoken, first as
// text and then with its audio_url (server/speech.js); the second is queued here once, and updateTalk plays it through
// the scene's listener, so it is heard in the headset's own earphones. A reply waits while a message records, so it
// is not recorded into it. From the moment a reply starts loading until TALK_HOLD_MS after it ends, sessionCapture
// starts nothing (talkHeld), so the reply coming back through the microphone is not taken for the wearer.
// The hold-off must end even when the reply does not: a load is given up after TALK_LOAD_MS (the fetch is aborted, and
// updateTalk clears the flag in case decoding hangs), and a reply that has not ended TALK_END_SLACK_MS after its length
// (a suspended audio context never fires the end) is stopped and cleared. Otherwise the wearer would go unheard.
const TALK_HOLD_MS = 500, TALK_LOAD_MS = 10_000, TALK_END_SLACK_MS = 2000;
const spoken = { ids: new Set(), queue: [], count: 0, lastId: null, sound: null, loading: 0, endBy: 0, until: 0 };   // loading: performance.now() when the load began, 0 when none
const talkHeld = (now) => !!spoken.loading || !!spoken.sound || now < spoken.until;
function endReply(sound, now) {
  if (spoken.sound !== sound) return;
  spoken.sound = null; spoken.until = now + TALK_HOLD_MS;
}
async function loadReply(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(TALK_LOAD_MS) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return listener.context.decodeAudioData(await r.arrayBuffer());
}
function updateTalk(now) {
  if (spoken.queue.length && !talkMode()) spoken.queue.length = 0;   // talk mode turned off: replies not yet played are dropped
  if (spoken.loading && now - spoken.loading > TALK_LOAD_MS + 500) spoken.loading = 0;   // the abort should have done this
  if (spoken.sound && now > spoken.endBy) {
    const sound = spoken.sound; log('chat:spoken-stuck', { id: spoken.lastId, context: listener.context.state });
    try { if (sound.isPlaying) sound.stop(); sound.disconnect(); } catch {}
    endReply(sound, now);
  }
  if (!spoken.queue.length || spoken.loading || spoken.sound || messaging || starting || recorder.stopping) return;
  const m = spoken.queue.shift();
  const began = spoken.loading = now;
  if (recOpts.via === 'session' && noteRunning()) { releaseAt = now; endRecording('playback'); }   // a note begun before talk mode was turned on
  else if (listening()) dropListening();
  loadReply(m.audioUrl).then((buffer) => {
    if (spoken.loading !== began) return;                       // given up on already
    spoken.loading = 0;
    if (listener.context.state === 'suspended') listener.context.resume().catch(() => {});
    stopAll('reply');                                           // a note that is playing stops first
    const sound = new THREE.Audio(listener);
    sound.setBuffer(buffer);
    sound.setVolume(speakVolume());
    sound.onEnded = () => { sound.isPlaying = false; sound.disconnect(); endReply(sound, performance.now()); };
    spoken.sound = sound; spoken.endBy = performance.now() + buffer.duration * 1000 + TALK_END_SLACK_MS;
    sound.play();
    spoken.count++; spoken.lastId = m.id;
    log('chat:spoken', { id: m.id, ms: Math.round(buffer.duration * 1000) });
  }).catch((e) => { if (spoken.loading === began) spoken.loading = 0; log('chat:spoken-failed', { id: m.id, error: String(e?.message || e) }); });
}

// Talk mode: a voice the always-on recording hears becomes a message to the laptop instead of a note. The listening
// clip that heard it goes on as the message, so the first words, which came before the voice was known to be one, are
// in it. From here the message flow takes over: updateMessage ends it at a pause of TALK_STOP_MS and endMessage sends it.
function listeningToMessage(now) {
  const t0 = voiced.t0 || sess.above || now, t1 = voiced.t1 || now;   // the voice began before it was known to be one
  poseStop(); handTrace.stop(); resetRecordingUi(); voicedReset();
  if (cursor.userData.kind) cursorAs(null);
  messaging = { startedAt: now, via: 'talk', t0, t1 }; msgQuiet = 0;
  chatPanel.unread = 0;
  recStatusBase = T('status.listening'); recSecs = -1;
  setStatus(recStatusBase);
  log('chat:listen', { via: 'talk' });
}
async function beginMessage() {
  // The always-on recording gives the microphone up for a message. A note that is running is ended: its recorder is
  // stopped here and the message recorder starts right after, while the note's upload and marker carry on. Until
  // 18 Dec 2026 the message waited for the save, 5.3 s in a worn session, and a sentence spoken in that gap was in no
  // recording. sess.hold keeps a fresh listening clip from taking the microphone in between.
  sess.hold = true;
  try {
    if (recOpts.via === 'session' && noteRunning()) { releaseAt = performance.now(); await endRecording('message', { detach: true }); }
    if (listening()) await dropListening();
  } finally { sess.hold = false; }
  if (messaging || msgOpening || recorder.isRecording || recorder.stopping || starting) return;   // the microphone still opens or stops: the pinch starts nothing
  messaging = { startedAt: performance.now() }; msgQuiet = 0;
  chatPanel.unread = 0;                                         // the panel shows while the message records: what was there is seen
  let started;
  msgOpening = true;
  try { started = await recorder.start(); } catch (e) { messaging = null; forgetWaiting(); say('status.micBlockedShort', { error: e.message }, { hold: 3000 }); return; } finally { msgOpening = false; }
  if (!started) { messaging = null; return; }
  if (!messaging) { recorder.stop(); return; }                 // ended before the mic was ready
  messaging.startedAt = performance.now();
  recStatusBase = T('status.listening'); recSecs = -1;
  setStatus(recStatusBase);
  log('chat:listen');
}
async function endMessage() {
  if (!messaging) return;
  const { t0, t1 } = messaging; messaging = null;               // where the voice began and its last sound, page time; the pause that ended the message is not in them
  showChat();                                                   // the panel stays up while the message is stopped and sent
  const clip = await recorder.stop();
  if (!clip) {   // under 300 ms (a second pinch right after the first, as happens) or nothing in it: logged, not sent. The
    // wearer is told "nothing heard" in both cases; a line of its own for the short case waits for a Turkish reader's sign-off.
    const ms = recorder.lastStop?.durationMs ?? 0;
    log('chat:discarded', { reason: ms > 0 && ms < 300 ? 'short' : 'empty', ms });
    say('status.nothingHeard', {}, { hold: 2000 }); return;
  }
  const local = { id: 'local-' + Date.now(), role: 'visitor', text: '', status: 'pending', mine: true };
  chatPanel.messages.push(local); showChat();
  say('status.sent', {}, { hold: 1500 });
  try {
    const row = await chatApi.sendAudio(project.id, clip.blob, { session: log.session, ...(t0 === undefined ? {} : { t0: Math.round(t0), t1: Math.round(t1) }) });
    Object.assign(local, row, { mine: true });
    log('chat:sent', { id: row.id, ms: clip.durationMs });
  } catch (e) { local.status = 'failed'; say('status.messageFailed', { error: e.message }, { hold: 3000 }); }
  showChat();                                                   // sent or failed: readable from here
}
const toggleMessage = () => (messaging ? endMessage() : beginMessage());
function updateMessage(now) {
  if (!messaging || !recorder.isRecording || !levelNode) return;
  const lvl = measureLevel();
  // A talk-mode message is begun by the always-on recording, which measures pauses above the room's own level
  // (sess.vStop); a fixed level never saw a pause in a noisy room. It is also capped at TALK_MSG_MAX_MS: it is sent,
  // and a voice that goes on begins the next message as soon as the always-on recording listens again.
  const talk = messaging.via === 'talk', stop = talk ? Math.max(VOICE_STOP, sess.vStop) : VOICE_STOP;
  if (lvl >= stop) { messaging.t0 ??= now; messaging.t1 = now; }
  if (talk && now - messaging.startedAt > TALK_MSG_MAX_MS) { log('chat:cap', { ms: Math.round(now - messaging.startedAt) }); endMessage(); return; }
  if (lvl < stop) { if (!msgQuiet) msgQuiet = now; else if (now - msgQuiet > (talk ? TALK_STOP_MS : MSG_STOP_MS) && now - messaging.startedAt > MSG_MIN_MS) endMessage(); }
  else msgQuiet = 0;
}
function aimChat(source) {
  if (!chatPanel.mesh.visible) return false;
  aimRay(source);
  return raycaster.intersectObject(chatPanel.mesh, false).length > 0;
}
// Whether the ray is on the unread-message sign of the status panel. The panel hangs from the head; the ray is tested
// against its plane, and the hit's height on the canvas against the sign row (xrPanel.signTarget, set while it is drawn).
function aimSign(source) {
  const row = xrPanel.signTarget;
  if (!row || !xrPanel.mesh.visible) return false;
  aimRay(source);
  const hit = raycaster.intersectObject(xrPanel.mesh, false)[0];
  if (!hit?.uv) return false;
  const y = (1 - hit.uv.y) * xrPanel.height;
  return y >= row.top && y <= row.bottom;
}

// The wrist microphone (the wearer, 21 Oct: chosen over arm-then-talk and touch-the-thing). A small
// microphone sits on the inside of the left wrist. Raise it to your mouth and a clip starts, anchored
// to what your head rests on while you speak (see dwellSample), and the panel says what that is; lower it and the clip is saved.
// Deliberate, visible, and it ends the pinch's double life.
const MIC_ON_M = 0.19, MIC_OFF_M = 0.28, MIC_NEAR_M = 0.38, MIC_DWELL_MS = 150, MIC_RELEASE_MS = 400, MIC_FACE_DROP_M = 0.15, MIC_LOST_START_M = 0.30, MIC_LOST_START_MS = 200, MIC_UNSEEN_WAIT_MS = 4000, MIC_AHEAD_M = 0.05, MIC_LOST_PAUSE_MS = 4000, MIC_LOST_WAIT_MS = 8000, MIC_LOST_MAX_MS = 30_000;   // measured from the palm (index metacarpal): in the wearer's recording the wrist never came within 23 cm of the mouth while the hand did; NEAR shows a 'closer…' hint
const wristMic = (() => {
  const g = new THREE.Group(); g.name = 'wrist-mic'; g.visible = false;
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.013, 0.07, 12), new THREE.MeshStandardMaterial({ color: 0x2b2f36, roughness: 0.5, metalness: 0.3 }));
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.018, 14, 10), new THREE.MeshStandardMaterial({ color: 0x9aa3ad, roughness: 0.9, metalness: 0.1 }));
  head.position.y = 0.045;
  const live = new THREE.Mesh(new THREE.TorusGeometry(0.024, 0.003, 8, 24), new THREE.MeshBasicMaterial({ color: 0xff4d4d }));
  live.position.y = 0.045; live.visible = false;
  g.add(body, head, live);
  return { group: g, live, near: 0, far: 0, armed: false, ref: null, rising: 0, seen: 0, lastD: Infinity, lastAtFace: false, unseenStart: false };   // armed: the microphone has been away from the mouth since the hand appeared, so a hand that shows up near the face does not record by itself
})();
const _mouth = new THREE.Vector3(), _micPos = new THREE.Vector3(), _palmPos = new THREE.Vector3(), _wq = new THREE.Quaternion();
function updateWristMic(now) {
  const h = xrHands.left, wrist = h?.joints?.wrist;
  const on = renderer.xr.isPresenting && recordMode() === 'mic' && wrist && wrist.visible;
  wristMic.group.visible = !!on;
  if (!on) {
    // The hand vanishes for a moment at the mouth (Quest 3S, 21 Oct: a 204 ms clip, hands lost at 16 cm).
    // A live recording rides that out; it ends only if the hand stays gone.
    if (recOpts.via === 'mic' && recorder.isRecording) {
      // On the Quest 3S the left hand is out of sight for most of the time it is at the mouth (12:02:
      // 30 of 35 frames lost; clips cut at 1.7 s). Out of sight, the clip runs on and ends when the
      // voice stops for a moment, or after a long cap; in sight again, lowering the hand ends it.
      // How long a silence ends it depends on what is known (14 Dec 2026: a clip ended 1.8 s after the microphone
      // came up, before the first word, and the sentence that followed was lost). Before any word, the person is
      // still choosing what to say: wait MIC_LOST_WAIT_MS. After words, a pause in the telling is not the end of
      // it: wait MIC_LOST_PAUSE_MS. A hand last seen on its way down has been lowered: end as if it were seen.
      if (!wristMic.lost) wristMic.lost = now;
      wristMic.rising = wristMic.seen = 0;   // the rise that began this recording is spent: it must not begin another when this one ends (review, 15 Dec 2026)
      const lvl = levelNode ? measureLevel() : 1;
      if (lvl < VOICE_STOP) { if (!wristMic.quiet) wristMic.quiet = now; } else wristMic.quiet = 0;
      const spoke = !levelNode || recPeak >= VOICE_START;
      const quietLong = wristMic.quiet && now - wristMic.quiet > (spoke ? MIC_LOST_PAUSE_MS : wristMic.unseenStart ? MIC_UNSEEN_WAIT_MS : MIC_LOST_WAIT_MS) && now - recorder.startedAt > VOICE_MIN_MS;
      const lowered = wristMic.far && wristMic.farFrames >= 3 && now - wristMic.far > MIC_RELEASE_MS;   // seen away from the mouth on three frames running, not one stray pose at the edge of tracking
      if (quietLong || lowered || now - wristMic.lost > MIC_LOST_MAX_MS) { wristMic.lost = wristMic.quiet = wristMic.far = 0; releaseAt = now; endRecording(lowered ? 'release' : quietLong ? 'pause' : 'cap'); }
      return;
    }
    // A hand last seen coming up, close to the mouth, and then lost has arrived there: the headset loses the hand at
    // the mouth, and when it did so before the microphone had been held near for MIC_DWELL_MS, nothing started and
    // nothing showed (15 Dec 2026, emulated Quest 3 with the dropout rates of the worn sessions: 4 raises in 19).
    // The recording starts once the hand has been gone for MIC_LOST_START_MS, so one missed frame does not start one.
    // A hand goes to the face for other reasons too (to push the headset up, to touch glasses), so the hand must
    // have been at face height when last seen, and a recording begun this way waits only MIC_UNSEEN_WAIT_MS for a
    // first word, not MIC_LOST_WAIT_MS. If nobody speaks it is thrown away as silent.
    if (renderer.xr.isPresenting && recordMode() === 'mic' && !recorder.isRecording && !recorder.stopping && !starting && !saving && !messaging && wristMic.armed && wristMic.seen
      && wristMic.lastD < MIC_LOST_START_M && wristMic.lastAtFace && wristMic.rising && wristMic.seen - wristMic.rising < 600) {
      if (now - wristMic.seen < MIC_LOST_START_MS) return;
      wristMic.near = wristMic.rising = wristMic.seen = 0; wristMic.ref = null; wristMic.unseenStart = true;
      const aim = headAim(camera).about; beginRecording(camera, { via: 'mic', anchor: aim }); log('record:start-unseen', { d: +wristMic.lastD.toFixed(3) });
      setStatus(aim.objectId ? T('status.talkingAbout', { object: aim.objectId }) : T('status.talking'));
      return;
    }
    wristMic.near = wristMic.far = wristMic.lost = wristMic.quiet = wristMic.rising = wristMic.seen = 0; wristMic.ref = null; wristMic.armed = false;
    if (statusLine?.key === 'status.closer') { setStatus(''); refreshIdleStatus(); }   // the hand went out of sight, or the headset came off, with the line up
    return;
  }
  wristMic.lost = wristMic.quiet = 0;
  // drawn on the inside of the wrist; the trigger is measured from the palm, which is what people bring to the mouth
  wrist.getWorldPosition(_micPos); wrist.getWorldQuaternion(_wq);
  const palm = h.joints['index-finger-metacarpal'];
  if (palm?.visible) palm.getWorldPosition(_palmPos); else _palmPos.copy(_micPos);
  wristMic.group.position.copy(_micPos).add(_probe.set(0, -0.02, 0.03).applyQuaternion(_wq));
  wristMic.group.quaternion.copy(_wq);
  wristMic.group.rotateX(Math.PI / 2);
  wristMic.live.visible = recorder.isRecording && recOpts.via === 'mic';
  // the mouth: a little below and in front of the head
  const cam = renderer.xr.getCamera();
  _mouth.copy(cam.position).applyQuaternion(rig.quaternion).add(rig.position);
  _mouth.add(_probe.set(0, -0.09, -0.06).applyQuaternion(cam.quaternion).applyQuaternion(rig.quaternion));
  const d = _palmPos.distanceTo(_mouth);
  // at the face for the lost-hand start below: at face height and in front of the head, which the mouth is and a
  // headset strap is not (emulated headset, 15 Dec 2026: a hand taken to the strap began 2 recordings in 6 without this)
  _probe.set(0, 0, -1).applyQuaternion(cam.quaternion).applyQuaternion(rig.quaternion);
  const ahead = _probe.dot(_from.copy(_palmPos).sub(_mouth)) + 0.06;   // metres in front of the head (the mouth is 6 cm in front)
  wristMic.lastD = d; wristMic.seen = now; wristMic.lastAtFace = _palmPos.y > _mouth.y - MIC_FACE_DROP_M && ahead > MIC_AHEAD_M;
  if (d > MIC_OFF_M) wristMic.armed = true;
  if (!recorder.isRecording && !recorder.stopping && !starting) {
    wristMic.far = wristMic.farFrames = 0;
    // "closer" is for a microphone that stopped short of the mouth. A left hand held in view for a thumb slide, or
    // seen from above with the head down, is also within NEAR of the mouth, and the line stayed up at rest (14 Dec
    // 2026). So it shows while the hand is coming up (the distance fell 3 cm in a quarter second, good for 1.5 s),
    // and it stays for as long as the hand is held at face height, which a hand at rest or at work is not.
    if (!wristMic.ref || now - wristMic.ref.t > 250) { if (wristMic.ref && wristMic.ref.d - d > 0.03) wristMic.rising = now; wristMic.ref = { d, t: now }; }
    const rising = wristMic.rising && now - wristMic.rising < 1500, atFace = _palmPos.y > _mouth.y - MIC_FACE_DROP_M;
    if (d < MIC_NEAR_M && d >= MIC_ON_M && wristMic.armed && !messaging && (rising || atFace)) say('status.closer', {}, { idle: true });
    else if (statusLine?.key === 'status.closer') { setStatus(''); refreshIdleStatus(); }
    if (d < MIC_ON_M && wristMic.armed) { if (!wristMic.near) wristMic.near = now; else if (now - wristMic.near > MIC_DWELL_MS) { wristMic.near = wristMic.rising = wristMic.seen = 0; wristMic.unseenStart = false; const aim = headAim(camera).about; beginRecording(camera, { via: 'mic', anchor: aim }); setStatus(aim.objectId ? T('status.talkingAbout', { object: aim.objectId }) : T('status.talking')); } }
    else wristMic.near = 0;
  } else if (recOpts.via === 'mic') {
    if (d > MIC_OFF_M) { wristMic.farFrames = (wristMic.farFrames || 0) + 1; if (!wristMic.far) wristMic.far = now; else if (now - wristMic.far > MIC_RELEASE_MS) { wristMic.far = 0; releaseAt = now; endRecording('release'); } }
    else wristMic.far = wristMic.farFrames = 0;
  }
}

const handTrace = new HandTrace(() => xrHands);

// Voice start: speech above VOICE_START for VOICE_START_MS begins a clip; a pause below VOICE_STOP for VOICE_STOP_MS ends it
const VOICE_START = 0.1, VOICE_START_MS = 250, VOICE_STOP = 0.06, VOICE_STOP_MS = 1200, VOICE_MIN_MS = 600;
let voiceAbove = 0, voiceQuiet = 0, voiceArmed = true;   // armed: a quiet moment has passed since the last clip, so speech may start a new one
function voiceStart(now) {
  if (!renderer.xr.isPresenting || !handsPresent() || !hud.voiceStart.checked || !levelNode) return;
  if (recordMode() !== 'voice') return;                                                       // the wrist microphone or the pinch is the arming now
  if (!headsetWorn()) { voiceAbove = 0; return; }                                            // a voice near a headset that was put down
  if (messaging) { voiceAbove = 0; return; }                                                 // talking to the laptop is not a clip
  if ('speechSynthesis' in window && speechSynthesis.speaking) { voiceAbove = 0; return; }   // the Ask voice is not the visitor
  if (playingId && !recorder.isRecording) { voiceAbove = 0; return; }                        // nor is a clip being listened to
  const lvl = measureLevel();
  if (recorder.isRecording) {
    if (!recOpts.voice) return;                                 // a pinch-held clip ends on release, not on silence
    if (lvl < VOICE_STOP) { if (!voiceQuiet) voiceQuiet = now; else if (now - voiceQuiet > VOICE_STOP_MS && now - recorder.startedAt > VOICE_MIN_MS) { voiceQuiet = 0; releaseAt = now; endRecording('voice-pause'); } }
    else voiceQuiet = 0;
    return;
  }
  if (starting || saving || recorder.stopping) return;
  if (lvl < VOICE_STOP) voiceArmed = true;                    // speech that simply continues after a clip ended does not start the next one
  if (!voiceArmed) { voiceAbove = 0; return; }
  if (lvl > VOICE_START) { if (!voiceAbove) voiceAbove = now; else if (now - voiceAbove > VOICE_START_MS) { voiceAbove = 0; voiceQuiet = 0; voiceArmed = false; beginRecording(camera, { voice: true }); } }
  else voiceAbove = 0;
}

// Always recording (the default with hands in a headset, 15 Dec 2026). In a headset session with no controller,
// whether or not a hand is in view, two things run on the microphone. The whole session is recorded and sent to the server in pieces (SessionAudio),
// so nothing that was said is lost. And the page cuts live notes out of what it hears: a clip recorder is always
// running, a voice makes its clip a note, and a pause of SESSION_PAUSE_MS ends the note and saves it on the thing
// the head rested on while the person spoke. Nobody has to do anything to record. This replaced the wrist
// microphone as the default because a raise that the headset missed lost the words for good; here a wrong guess
// leaves a note on the wrong thing, which can be put right afterwards.
//
// While no voice has come, the running clip is only a head start for the next note (so its first word is whole): it
// is thrown away and begun again out of silence (at the latest after SESSION_LISTEN_MAX_MS); the page logs nothing about it and the panel shows only a listening sign. listening()
// is that state. To the rest of the page a listening recorder is not a recording: hints show, notes can be played,
// a question can be read aloud. It stands down while a note plays or the page speaks, so those are not taken for
// the visitor.
const SESSION_ROLL_MS = 2500, SESSION_PAUSE_MS = 2000, SESSION_MAX_MS = 90_000, SESSION_SILENT = 0.02, SESSION_SILENT_MS = 600, SESSION_VOICED_MS = 180, SESSION_DIP_MS = 350, SESSION_VOICE_WINDOW_MS = 1500, SESSION_LISTEN_MAX_MS = 8000, MIC_RETRY_MS = 5000, SESSION_FLOOR_RISE_S = 10, SESSION_STEADY_MS = 1200, CONTROLLER_WAIT_MS = 1000;
const sessionAudio = new SessionAudio(async (meta, blob) => {
  // The address is the project and session the part began in, not the ones current when a piece is sent.
  const url = `/api/projects/${meta.project}/session-audio/${meta.session}?part=${meta.part}&seq=${meta.seq}&t0=${meta.t0}&wall=${meta.wall}&mime=${encodeURIComponent(meta.mime)}`;
  // A piece is tried for a minute, 8 s an attempt (the network of a headset drops for seconds at a time). After that the part
  // is given up and SessionAudio starts another, so the gap is one minute and not the rest of the session.
  const began = performance.now();
  for (let attempt = 0; ; attempt++) {
    try { const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: blob, signal: AbortSignal.timeout(8000) }); if (r.ok) return; if (r.status < 500) throw new Error(`refused: ${r.status}`); }
    catch (e) { if (performance.now() - began > 60_000 || /refused/.test(e.message)) throw e; }
    await new Promise((res) => setTimeout(res, Math.min(5000, 500 * (attempt + 1))));
  }
});
sessionAudio.onpart = (meta) => log('session-audio:start', { part: meta.part, t0: meta.t0, mime: meta.mime });
sessionAudio.onlost = (meta, error) => log('session-audio:lost', { part: meta.part, seq: meta.seq, error });
/** Stop the listening clip without keeping it. */
async function dropListening() {
  if (!listening()) return;
  recOpts = {}; anchorSource = null;
  poseStop(); handTrace.stop();
  await recorder.stop();
  resetRecordingUi();
}
/** What the page itself still lacks before anything may be recorded: a project, a name, the consent box. '' when nothing is missing. */
function recordingLacks() {
  if (!project) return 'project';
  const name = !!hud.author.value.trim(), consent = hud.consent.checked;
  return name ? (consent ? '' : 'consent') : consent ? 'name' : 'nameAndConsent';
}
/**
 * Why nothing of what the wearer says is being recorded in the always-recording mode in the headset, as the last part of
 * a notRecording.* key, or '' while something is recorded: the whole session, a note, or a message to the laptop. The
 * panel shows it (panel.js), so a wearer never talks to a page that keeps nothing without being told. It follows the rules
 * of sessionCapture and changes none of them. The way in which speech begins a note has an answer only while the page is
 * paused (headset-off.js) and speech would begin one otherwise (voiceStart). With pinch and hold and with the wrist
 * microphone there is none: nothing records between two notes there, and a movement starts nothing.
 */
function notRecording() {
  if (!renderer.xr.isPresenting || noteRunning()) return '';
  const paused = !headsetWorn(), voice = recordMode() === 'voice';
  if (recordMode() !== 'session' && !(voice && paused && hud.voiceStart.checked && handsPresent())) return '';
  const lacks = recordingLacks();
  if (lacks) return lacks;
  if (micState === 'blocked') return 'micBlocked';
  if (voice && micState !== 'ready') return 'mic';
  if (paused) return controllersHeld() && !handsPresent() ? 'controller' : 'paused';   // with controllers a movement brings back no recording, and the trigger records during the pause too
  if (micState === 'ready' && sessionAudio.on) return '';      // also with controllers picked up after hands: the session recording goes on
  if (!sess.hands) return controllersHeld() ? 'controller' : 'starting';   // 'starting': the wait of CONTROLLER_WAIT_MS
  if (micState !== 'ready') return 'mic';
  return recorder.isRecording ? '' : 'starting';
}
const controllersHeld = () => [...(renderer.xr.getSession()?.inputSources || [])].some((src) => !src.hand && src.gamepad);
/**
 * The headset was put down, hidden, or slept (headset-off.js): no sound is kept from here on, only its level in the log. A note that
 * is running is ended and saved, whatever began it, a message is ended and sent, and a listening clip is dropped. It does
 * not wait for the next frame, because a hidden headset has none. The microphone itself stays open for when it goes on.
 */
function stopCapture(now) {
  if (messaging) endMessage();
  else if (listening()) dropListening();
  else if (recorder.isRecording) { releaseAt = now; endRecording('headset-off'); }
  sessionAudio.stop();
}
function sessionCapture(now) {
  // May anything be recorded at all: a headset session, this mode, a project, a name, the consent box, and the headset on
  // somebody's head. Without them a note that is running is ended and saved, a listening clip is dropped, and the session
  // recording stops.
  const may = renderer.xr.isPresenting && recordMode() === 'session' && !recordingLacks() && headsetWorn();
  if (!may) {
    sess.hands = sess.keeps = false; sess.clearAt = 0;
    if (listening()) dropListening(); else if (recOpts.via === 'session' && recorder.isRecording) { releaseAt = now; endRecording('off'); }
    sessionAudio.stop();
    return;
  }
  // It begins at once when a hand is tracked, and without any hand when the headset has reported no controller for
  // CONTROLLER_WAIT_MS: a seated wearer's hands may rest in the lap, never in view. The wait is there because the headset
  // may report its controllers only some time after the session starts. Then it goes on for the session: a headset that stops
  // reporting the hands for a while must not stop the recording.
  // Controllers picked up in place of hands take it back: their trigger records, and a listening clip would be in its way.
  // The session recording goes on then if a hand was tracked before (sess.keeps). If none was, the wearer holds
  // controllers that the headset reported late, and everything stops: a note that is running is ended and saved.
  // In talk mode there is no wait: it begins at once when no controller is there.
  const controllers = controllersHeld();
  if (controllers) sess.clearAt = 0; else if (!sess.clearAt) sess.clearAt = now;
  if (handsPresent() || (talkMode() && !controllers)) sess.hands = sess.keeps = true;
  else if (controllers) sess.hands = false;
  else if (now - sess.clearAt > CONTROLLER_WAIT_MS) sess.hands = true;
  if (!sess.hands) {
    if (listening()) dropListening(); else if (!sess.keeps && recOpts.via === 'session' && recorder.isRecording) { releaseAt = now; endRecording('controllers'); }
    if (!sess.keeps) sessionAudio.stop();
    return;
  }
  if (listening() && recOpts.projectId !== project.id) { dropListening(); return; }   // a clip begun in another project: its note would be thrown away
  const others = !!playingId || ('speechSynthesis' in window && (speechSynthesis.speaking || speechSynthesis.pending)) || !!messaging || sess.hold || talkHeld(now);   // sound that is not the visitor telling something
  if (!recorder.isRecording) {
    if (starting || recorder.stopping || others) return;
    if (micState === 'blocked') { if (now - (sess.retryAt || 0) < MIC_RETRY_MS) return; sess.retryAt = now; }   // a refused microphone is asked for again now and then, not given up for the session
    sess.spokeAt = sess.above = sess.quiet = sess.silent = sess.voiced = sess.low = sess.last = 0;
    beginRecording(camera, { via: 'session', anchor: headAim(camera).about });
    return;
  }
  if (recOpts.via !== 'session') return;
  sessionAudio.ensure(recorder.stream, recorder.mimeType, { project: project.id, session: log.session });
  const lvl = levelNode ? measureLevel() : 0;
  // The room's own level. A fixed "this loud is a voice" works in a silent room and nowhere else: with steady noise
  // just under VOICE_START the page heard a voice all the time and made one note of 90 s (emulated headset, 15 Dec
  // 2026). The floor follows the level down at once and up slowly (SESSION_FLOOR_RISE_S), so the gaps between words
  // hold it down while someone talks; a voice, a pause and silence are then measured above it.
  const fdt = Math.min(0.1, (now - (sess.floorAt || now)) / 1000); sess.floorAt = now;
  sess.floor = lvl < sess.floor ? (sess.floor + lvl) / 2 : sess.floor + (lvl - sess.floor) * Math.min(1, fdt / SESSION_FLOOR_RISE_S);
  // Steady sound is the room, whatever its level: when the level has stayed within a narrow band for
  // SESSION_STEADY_MS the floor goes straight to it. Speech is never that even. Without this a loud room took 10 s to
  // be recognised and made a false note meanwhile (review, 15 Dec 2026). Until the first such look at the room
  // (sess.heard) nothing counts as a voice.
  if (!sess.winAt) { sess.winAt = now; sess.winMin = sess.winMax = lvl; }
  sess.winMin = Math.min(sess.winMin, lvl); sess.winMax = Math.max(sess.winMax, lvl);
  if (now - sess.winAt > SESSION_STEADY_MS) {
    if (sess.winMax - sess.winMin < 0.3 * sess.winMax + 0.01) sess.floor = Math.max(sess.floor, sess.winMin);
    sess.heard = true; sess.winAt = 0;
  }
  const vStart = Math.max(VOICE_START, sess.floor * 2.5 + 0.02), vStop = Math.max(VOICE_STOP, sess.floor * 1.6 + 0.01), vSilent = Math.max(SESSION_SILENT, sess.floor * 1.3);
  sess.vStop = vStop;
  if (!sess.spokeAt) {
    if (others) { dropListening(); return; }                   // a note that is already running is ended where the sound is started: play() and beginMessage()
    // A voice is SESSION_VOICED_MS of sound above vStart, not all of it in one piece: words with stops in them
    // ("first part here") dip between syllables, and a rule that wanted a quarter second unbroken missed whole
    // sentences (15 Dec 2026: 3 in about 40). Only SESSION_DIP_MS under vStop sets the count back.
    const dt = Math.min(100, now - (sess.last || now)); sess.last = now;
    if (lvl > vStart && sess.heard) { if (!sess.above) sess.above = now; sess.voiced += dt; sess.low = 0; }
    else if (lvl < vStop) { if (!sess.low) sess.low = now; else if (now - sess.low > SESSION_DIP_MS) sess.above = sess.voiced = 0; }
    if (sess.above && now - sess.above > SESSION_VOICE_WINDOW_MS && sess.voiced <= SESSION_VOICED_MS) sess.above = sess.voiced = 0;   // scattered blips over a long time are not a voice
    if (sess.above) voicedSample(lvl, now); else voicedReset();   // the start of a voice is counted before it is known to be one
    if (sess.voiced > SESSION_VOICED_MS && talkMode()) { listeningToMessage(now); return; }
    if (sess.voiced > SESSION_VOICED_MS) {
      sess.spokeAt = sess.above; sess.quiet = 0;              // a voice: from here this clip is a note
      voiced.floor = sess.floor;                               // the room's level when the voice began
      log('record:start', { source: 'session', layer: hud.layer.value, presenting: true, hands: handsPresent(), leadMs: Math.round(sess.spokeAt - recorder.startedAt) });
      cursorAs('record'); hud.rec.classList.add('on');
      recStatusBase = T('status.talking'); recSecs = -1;      // not the object's name: a model's id is a word the wearer does not know (18 Dec 2026), and the grey aim mark shows where the note goes
    } else if (!sess.above) {
      // Begin again only out of real silence. A soft first syllable is under VOICE_START, and a clip begun again in
      // the middle of it lost the first words of the note (15 Dec 2026).
      if (lvl < vSilent) { if (!sess.silent) sess.silent = now; } else sess.silent = 0;
      // A room that is never silent (a fan, a street) would otherwise never begin again, and the next note would carry
      // minutes of it: with no sign of a voice the clip is begun again at SESSION_LISTEN_MAX_MS whatever the level.
      const age = now - recorder.startedAt;
      if ((sess.silent && now - sess.silent > SESSION_SILENT_MS && age > SESSION_ROLL_MS) || age > SESSION_LISTEN_MAX_MS) dropListening();
    }
    return;
  }
  voicedSample(lvl, now);
  if (lvl < vStop) { if (!sess.quiet) sess.quiet = now; else if (now - sess.quiet > SESSION_PAUSE_MS) { releaseAt = now; endRecording('pause'); return; } }
  else sess.quiet = 0;
  if (now - sess.spokeAt > SESSION_MAX_MS) { releaseAt = now; endRecording('cap'); }
}

// The cursor's two looks. 'record': the red cursor of a note being recorded. 'aim': while the always-on recording only
// listens, a small pale mark where a note would go, so the wearer sees what the head is aimed at before speaking
// (16 Dec 2026: a first-time wearer took the target to be the exact centre of the view). null hides it.
function cursorAs(kind) {
  if (cursor.userData.kind !== kind) {
    cursor.userData.kind = kind;
    cursor.material = kind === 'aim' ? cursor.userData.aimMaterial : cursor.userData.recordMaterial;
    cursor.scale.setScalar(kind === 'aim' ? 0.5 : 1);
    cursor.renderOrder = kind === 'aim' ? 997 : 0;
    const edge = cursor.userData.edge; edge.renderOrder = cursor.renderOrder - 1; edge.material.depthTest = kind !== 'aim';   // the dark edge is drawn first and the lines over it
  }
  cursor.visible = !!kind;
}

// Once a frame, from the animation loop in main.js: hand joints into the clip, the cursor and the dwell rule while
// recording, and the recording UI reset when the microphone track ended.
function trackRecording() {
  handTrace.tick();                                          // hand joints into the clip at HAND_HZ, from the frames they were posed in
  if (recorder.isRecording && anchorSource) {
    // a note from the head: the cursor shows where the head ray hits, and the dwell rule counts what the head is aimed
    // at, which may be a thin object beside that hit (headAim). Objects near the ray are kept for the words rule: in the
    // always-recording mode from when the voice begins, and with the wrist microphone for the whole clip.
    const head = headNote(recOpts.via) && !recOpts.parent;
    // The cursor sits where the note would go: on the thin object when the cone chose one (about), else where the ray
    // hit. While only listening it is the aim mark, shown when something is aimed at, whether or not a hand is in view (a
    // seated wearer's hands rest in the lap, out of sight), and hidden while a note plays or the chat board is open.
    // It also keeps off a note that was just saved, since the head still rests there and the mark would cover the new note,
    // and off the marks of proposed notes; it is hidden for as long as the head rests on one (derived.js).
    const { plain, about } = head ? headAim(anchorSource, listening() ? null : near) : { plain: aimPoint(anchorSource) };
    cursor.position.copy(head ? about.point : plain.point);
    if (listening()) cursorAs(head && !talkMode() && !playingId && !chatPanel.mesh.visible && (plain.hit || about.by === 'cone') && !onFreshNote(cursor.position, MARKER_RADIUS * 0.75) && !onDerivedMark(cursor.position, MARKER_RADIUS * 0.75) ? 'aim' : null);
    if (head && dwellSample(about, levelNode ? measureLevel() : 1, performance.now()) && !listening() && recOpts.via === 'mic') {   // the wrist microphone's line names the thing the note is now about; the always-on line says only "talking…"
      recStatusBase = T('status.talkingAbout', { object: dwell.lead }); recSecs = -1;
    }
  }
  else if (anchorSource && !starting && !recorder.isRecording && recOpts.via === 'session' && !sess.spokeAt) resetRecordingUi();   // only listening: nothing was lost, and sessionCapture asks for the microphone again
  else if (anchorSource && !starting && !recorder.isRecording) { log('record:end', { reason: 'track-ended', source: recOpts.via }); resetRecordingUi(); say('status.micStoppedNothingSaved', {}, { hold: 3000 }); }   // the track ended under us (a hold, or the hover text replaces it in the same frame)
  // The listening clip is begun again every few seconds, and the aim mark stays through that. It goes when the
  // always-on recording stops (sess.hands is cleared then, also when controllers are picked up: their trigger records where
  // their own ray points, not where the head does), when a note plays or the chat panel shows.
  if (cursor.userData.kind === 'aim' && !(renderer.xr.isPresenting && recordMode() === 'session' && sess.hands && !playingId && !chatPanel.mesh.visible)) cursorAs(null);
}

// play() in playback.js ends the always-on note before a clip plays and records the release time through this
// (playback.js cannot assign `releaseAt`).
function setReleaseAt(t) { releaseAt = t; }

export {
  micState, readyMic, reopenMic, level, levelNode, measureLevel, updateLevel, recorder, attachLevel,
  starting, recOpts, sess, listening, noteRunning, lastPlacementMs, pendingMarkers,
  carryPoints, beginRecording, releaseRecording, endRecording, setReleaseAt, trackRecording,
  messaging, onChat, spoken, talkHeld, updateTalk, beginMessage, endMessage, toggleMessage, updateMessage, aimChat, aimSign, openChat,
  wristMic, updateWristMic, handTrace, voiceStart, sessionAudio, sessionCapture, stopCapture, recordingLacks, notRecording, forgetWaiting,
};
