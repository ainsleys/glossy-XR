// Glossy XR client.
//
// 2016 Glossy: WebVR + three r79 + VRControls/VREffect + webvr-boilerplate,
// Vive gamepads polled by hand, recorder.js, spheres at the controller position,
// socket.io 1.x. Everything in that list is gone from browsers or three.js.
//
// This keeps the interaction model and swaps the plumbing:
//   WebXR (renderer.xr) + XRControllerModelFactory, MediaRecorder,
//   PositionalAudio, Socket.IO 4, ESM three via Vite.
// Desktop fallback (pointer lock + WASD, mouse button to record) kept from the
// original so the tool can be used without a headset.
//
// Projects: each project owns a set of assets (glTF, PLY, PCD, OBJ, Gaussian
// splat, flat image, 360 panorama, video), each with its own transform, plus
// the annotations. Annotations anchor to the surface the user points at and
// carry the name of the mesh hit.

import * as THREE from 'three';
import { VRButton } from 'three/addons/webxr/VRButton.js';
import { XRHandModelFactory } from 'three/addons/webxr/XRHandModelFactory.js';
import { HandTrace, GhostHands, describeHands } from './hands.js';
import { Viewpoint } from './viewpoint.js';
import { createSessionLog, createStatsSampler } from './session-log.js';
import { XRControllerModelFactory } from 'three/addons/webxr/XRControllerModelFactory.js';
import { PointerLockControls } from 'three/addons/controls/PointerLockControls.js';
import { VoiceRecorder, SessionAudio } from './recorder.js';
import { connect, projects as projectsApi, assets as assetsApi, annotations as annotationsApi, chat as chatApi, steps as stepsApi } from './api.js';
import { loadModel, SUPPORTED_EXTENSIONS } from './loaders.js';
import { createFog, clearOfFog } from './fog.js';
import { createDrawn } from './drawn.js';
import { createLoadTiming } from './load-timing.js';
import { createPreparer } from './prepare.js';
import { WHO } from '../../shared/who.js';
import { unclearReason, langName, cloudBadge } from '../../shared/text.js';
import { t, num, plural, LANGS, STRINGS } from '../../shared/strings.js';
import { computeBoundsTree, disposeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';
import {
  EYE_HEIGHT, walkRay, _from, _probe, _fwd, collidables, floorBelow, headWorld,
  beginFacing, endFacing, updateFacing, updateArrows, arrowPinch, arrowRelease, forgetArrowPinch, updateSticks, updateGlide, updateCruise, pollMicrogestures, updateDesktopMove, resetPush,
  traceTick, tracer, thumbTrail, queuedMicro, holdDev, updateHold,
} from './travel.js';
import {
  LANG_OVERRIDE, LANG, T, applyHtmlStrings, setLANG, forgetHint,
  statusLine, fill, setStatus, say, esc, fmtDur, whenOf, linksOf, describeRecord,
  xrPanel, chatPanel, learned, forgetLearned, forgetHeld, wordsCame, updateXrPanel, renderHint,
} from './panel.js';
import {
  micState, readyMic, reopenMic, level, levelNode, measureLevel, updateLevel, recorder,
  starting, recOpts, sess, listening, noteRunning, lastPlacementMs, pendingMarkers,
  carryPoints, beginRecording, releaseRecording, endRecording, setReleaseAt, trackRecording,
  messaging, onChat, spoken, updateTalk, beginMessage, endMessage, toggleMessage, updateMessage, aimChat, aimSign, openChat,
  wristMic, updateWristMic, handTrace, voiceStart, sessionAudio, sessionCapture, forgetWaiting,
} from './capture.js';
import { watchHeadset, updateHeadsetOff } from './headset-off.js';
import { derivedGroup, readDerived, updateDerived, derivedNow } from './derived.js';
import { LAYERS, MARKER_RADIUS, PLAY_DISTANCE, DEFAULT_TRANSFORM } from './config.js';
import {
  markers, markerGroup, fullDistance, updateFullDistance, addMarker, removeMarker, clearMarkers, updateCount, recolour,
  applyLayerFilter, shown, toDrawn, placeAgain, moveNotes, refreshNotes, updateYearBounds, applyTime, scaleMarkers, tmpV, bloom, playingId, playStartedAt, stopAll, play,
  armDelete, pickForPinch, hoverId, updateHover, nearId, setNear, refreshIdleStatus, focusMarker, renderList,
  forgetBands, raycaster, aimRay, aimMarker, aimPoint, playsNotes, inView,
} from './playback.js';

// BVH-accelerated raycasts for every mesh: anchoring, hover, and collision
THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

// ---- config: client/src/config.js ------------------------------------------

// ---- HUD -------------------------------------------------------------------

const $ = (id) => document.getElementById(id);
// Session log: the moments below are posted to the server per project and session (client/src/session-log.js)
const log = createSessionLog();
const stats = createStatsSampler();
const handsSummary = (h) => h?.frames?.length ? { frames: h.frames.length, ms: h.frames.at(-1).t - h.frames[0].t, lost: { l: h.frames.filter((f) => !f.l || f.lf).length, r: h.frames.filter((f) => !f.r || f.rf).length }, filled: h.filled ? { l: h.filled.l, r: h.filled.r } : undefined } : null;
// Visitor mode (?mode=visitor): the page an exhibition guest sees. Operator
// controls (projects, assets, layers, language, the script editor, erase) are
// hidden, the project's script is asked without a toggle, and nothing can be
// erased from this page. It is a presentation setting, not access control.
const VISITOR = new URLSearchParams(location.search).get('mode') === 'visitor';
// ?derived=1: in the headset the page draws the project's proposed notes, and no spoken ones (client/src/derived.js).
const DERIVED = new URLSearchParams(location.search).get('derived') === '1';
document.body.classList.toggle('visitor', VISITOR);
log.begin({ visitor: VISITOR });
const hud = {
  project: $('project'), newProject: $('newProject'), modelInfo: $('modelInfo'),
  author: $('author'), layer: $('layer'), consent: $('consent'), status: $('statusText'), rec: $('rec'), count: $('count'),
  assetList: $('assetList'), assetFile: $('assetFile'), uploadProgress: $('uploadProgress'), exportLink: $('exportLink'), edmLink: $('edmLink'), annList: $('annList'),
  t: { scale: $('tScale'), rotX: $('tRotX'), rotY: $('tRotY'), rotZ: $('tRotZ'), x: $('tX'), y: $('tY'), z: $('tZ'), pointSize: $('tPointSize') },
  zUp: $('zUp'), autoFit: $('autoFit'), resetFit: $('resetFit'), saveTransform: $('saveTransform'), selectedName: $('selectedName'),
  walk: $('walk'), autoplay: $('autoplay'), voiceStart: $('voiceStart'), talkMode: $('talkMode'), locoHand: $('locoHand'), locoMode: $('locoMode'), holdTurn: $('holdTurn'), turnSmooth: $('turnSmooth'), turnRepeat: $('turnRepeat'), holdOnsetTurn: $('holdOnsetTurn'), holdOnsetMove: $('holdOnsetMove'), holdStrafe: $('holdStrafe'), speakVolume: $('speakVolume'), recordMode: $('recordMode'), micAgc: $('micAgc'), thumbSource: $('thumbSource'), ghostStyle: $('ghostStyle'), ghostTrail: $('ghostTrail'), reviewLink: $('reviewLink'), language: $('language'), cloudFallback: $('cloudFallback'), consentText: $('consentText'), timeAll: $('timeAll'), year: $('year'), yearLabel: $('yearLabel'), periodBands: $('periodBands'),
  uiLanguage: $('uiLanguage'), interview: $('interview'), visitorLink: $('visitorLink'), question: $('question'), level: $('level'), levelBar: $('levelBar'), hint: $('hint'), enterNote: $('enterNote'), prevQ: $('prevQ'), askQ: $('askQ'), nextQ: $('nextQ'), scriptText: $('scriptText'), saveScript: $('saveScript'),
};
applyHtmlStrings();
const ls = { get: (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
hud.author.value = ls.get('glossy.author', '');
hud.layer.value = ls.get('glossy.layer', 'default');
// What was agreed: '1' for the plain label, 'cloud' for the label that names
// the external transcriber (renderConsentLabel). Either ticks the box.
hud.consent.checked = ['1', 'cloud'].includes(ls.get('glossy.consent', '0'));
hud.author.addEventListener('change', () => { ls.set('glossy.author', hud.author.value); forgetLearned(); });
hud.layer.addEventListener('change', () => ls.set('glossy.layer', hud.layer.value));
hud.consent.addEventListener('change', () => { ls.set('glossy.consent', hud.consent.checked ? (cloudOn() ? 'cloud' : '1') : '0'); if (hud.consent.checked) readyMic(); });
if (hud.consent.checked) document.addEventListener('pointerdown', () => { if (hud.consent.checked) readyMic(); }, { once: true });   // the box may have been unticked since (renderConsentLabel)
hud.walk.checked = ls.get('glossy.walk', '1') === '1';
hud.walk.addEventListener('change', () => ls.set('glossy.walk', hud.walk.checked ? '1' : '0'));
hud.autoplay.checked = ls.get('glossy.autoplay', '0') === '1';
hud.voiceStart.checked = ls.get('glossy.voiceStart', '1') === '1';
hud.voiceStart.addEventListener('change', () => ls.set('glossy.voiceStart', hud.voiceStart.checked ? '1' : '0'));
hud.locoHand.value = ls.get('glossy.locoHand', 'both');
hud.recordMode.value = ls.get('glossy.recordMode', 'session');
// Which reading of the thumb drives travel, until the operator chooses: on a Quest 3 or 3S the headset's own labels
// (the thumb is tracked well there, and its labels tell a slide along the finger from one across it, so only a
// slide toward the fingertip means go; with the page's own reading every stroke of the left thumb did, 14 Dec
// 2026). Elsewhere the page's own reading, which was the better one on the Quest 2.
hud.thumbSource.value = ls.get('glossy.thumbSource', /Quest 3/.test(navigator.userAgent) ? 'meta' : 'ours');
hud.thumbSource.addEventListener('change', () => { ls.set('glossy.thumbSource', hud.thumbSource.value); log('setting', { thumbSource: hud.thumbSource.value }); });
hud.recordMode.addEventListener('change', () => { ls.set('glossy.recordMode', hud.recordMode.value); log('setting', { recordMode: hud.recordMode.value }); });
hud.micAgc.value = ['default', 'on', 'off'].includes(ls.get('glossy.mic.agc', 'default')) ? ls.get('glossy.mic.agc', 'default') : 'default';
recorder.agc = hud.micAgc.value;                     // read when the microphone opens (recorder.js)
hud.micAgc.addEventListener('change', () => { ls.set('glossy.mic.agc', hud.micAgc.value); recorder.agc = hud.micAgc.value; log('setting', { micAgc: hud.micAgc.value }); reopenMic(); });
const recordMode = () => hud.recordMode.value;   // session | mic | pinch | voice (hands in a headset; controllers and the desktop keep their own ways)
// Talk mode (capture.js): with the always-on recording, what the wearer says goes to the chat as a message, not into a
// note, and the operator's spoken replies play in the headset. ?talk=1 turns it on for this visit without storing it,
// and ?name= fills the name field, for a wearer who cannot type in the headset. The consent box stays a deliberate tick.
const pageq = new URLSearchParams(location.search);
hud.talkMode.checked = pageq.get('talk') === '1' || ls.get('glossy.talkMode', '0') === '1';
hud.talkMode.addEventListener('change', () => { ls.set('glossy.talkMode', hud.talkMode.checked ? '1' : '0'); log('setting', { talkMode: hud.talkMode.checked }); });
const talkMode = () => hud.talkMode.checked;
// The loudness of spoken replies, 0 to 1, as the gain of the reply's sound (capture.js). 0.6 by default: the wearer
// asked twice for the replies to be quieter.
const storedVolume = Number(ls.get('glossy.speakVolume', '0.6'));
hud.speakVolume.value = String(Number.isFinite(storedVolume) ? Math.min(1, Math.max(0, storedVolume)) : 0.6);
hud.speakVolume.addEventListener('change', () => { ls.set('glossy.speakVolume', hud.speakVolume.value); log('setting', { speakVolume: Number(hud.speakVolume.value) }); });
const speakVolume = () => Number(hud.speakVolume.value);
if (pageq.get('name')?.trim()) { hud.author.value = pageq.get('name').trim().slice(0, 80); ls.set('glossy.author', hud.author.value); forgetLearned(); }   // as the field's change handler
// The side arrows (28 Dec 2026) are the default for new visitors: they turn, and no thumb gesture moves anybody. A stored
// choice is kept.
hud.locoMode.value = ls.get('glossy.locoMode', 'arrows');
if (hud.locoMode.value === 'vehicle') hud.locoMode.value = 'scooter';   // the 21 Oct morning's name
hud.locoMode.addEventListener('change', () => { ls.set('glossy.locoMode', hud.locoMode.value); resetPush(); log('setting', { locoMode: hud.locoMode.value }); });
hud.holdTurn.value = ls.get('glossy.holdTurn', 'along') === 'across' ? 'across' : 'along';
hud.holdTurn.addEventListener('change', () => { ls.set('glossy.holdTurn', hud.holdTurn.value); resetPush(); log('setting', { holdTurn: hud.holdTurn.value }); });
// Smooth and repeating turns are the defaults since 21 Dec 2026: the wearer prefers continuous turning.
hud.turnSmooth.checked = ls.get('glossy.turnSmooth', '1') === '1';
hud.turnSmooth.addEventListener('change', () => { ls.set('glossy.turnSmooth', hud.turnSmooth.checked ? '1' : '0'); log('setting', { turnSmooth: hud.turnSmooth.checked }); });
hud.turnRepeat.checked = ls.get('glossy.turnRepeat', '1') === '1';
// holdOnsetMs: how long a held thumb must stay past its gate before the command begins, for the turn (left) and for
// movement (right). Read by travel.js every frame, so a change applies without a reload.
const storedOnset = (() => { try { return JSON.parse(ls.get('glossy.holdOnsetMs', '{}')) || {}; } catch { return {}; } })();
hud.holdOnsetTurn.value = String(Number.isFinite(storedOnset.turn) ? storedOnset.turn : 700);
hud.holdOnsetMove.value = String(Number.isFinite(storedOnset.move) ? storedOnset.move : 150);
for (const el of [hud.holdOnsetTurn, hud.holdOnsetMove]) el.addEventListener('change', () => {
  const v = { turn: Math.max(0, Number(hud.holdOnsetTurn.value) || 0), move: Math.max(0, Number(hud.holdOnsetMove.value) || 0) };
  ls.set('glossy.holdOnsetMs', JSON.stringify(v)); log('setting', { holdOnsetMs: v });
});
// holdStrafe: the right thumb across the finger moves sideways. Off by default: on the wearer's hands it read sideways
// in 20% of rest frames, and her sideways gestures were not distinct from her rest (docs/FINDINGS.md).
hud.holdStrafe.checked = ls.get('glossy.holdStrafe', '0') === '1';
hud.holdStrafe.addEventListener('change', () => { ls.set('glossy.holdStrafe', hud.holdStrafe.checked ? '1' : '0'); log('setting', { holdStrafe: hud.holdStrafe.checked }); });
hud.turnRepeat.addEventListener('change', () => { ls.set('glossy.turnRepeat', hud.turnRepeat.checked ? '1' : '0'); log('setting', { turnRepeat: hud.turnRepeat.checked }); });
hud.locoHand.addEventListener('change', () => { ls.set('glossy.locoHand', hud.locoHand.value); log('setting', { locoHand: hud.locoHand.value }); });
hud.autoplay.addEventListener('change', () => ls.set('glossy.autoplay', hud.autoplay.checked ? '1' : '0'));
hud.interview.checked = ls.get('glossy.interview', '0') === '1';
hud.interview.addEventListener('change', () => { ls.set('glossy.interview', hud.interview.checked ? '1' : '0'); renderInterview(); });
say('status.connecting');

// ---- renderer / scene ------------------------------------------------------

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');
renderer.xr.addEventListener('sessionstart', () => { log('xr:start'); beginFacing(); fog.warmUp(); forgetLearned(); sess.sampled = false; readDerived(); });   // each headset session logs one voice sample
renderer.xr.addEventListener('sessionend', () => { log('xr:end'); resetPush(); endFacing(); forgetHeld(); });
watchHeadset();
document.body.appendChild(renderer.domElement);
const vrButton = VRButton.createButton(renderer, { optionalFeatures: ['hand-tracking'] });   // hands, when the headset tracks them, are part of a clip
document.body.appendChild(vrButton);
// a desktop without a headset gets no "VR NOT SUPPORTED" sign; the help text says where VR is
(navigator.xr ? navigator.xr.isSessionSupported('immersive-vr').catch(() => false) : Promise.resolve(false)).then((ok) => { if (!ok) vrButton.style.setProperty('display', 'none', 'important'); });

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0b0f14);
const camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.05, 500);
camera.position.set(0, 1.6, 2);
camera.lookAt(0, 0.9, -1.2);          // frame the table on first load
const listener = new THREE.AudioListener();
camera.add(listener);

// ---- in-headset panel --------------------------------------------------------
// The status panel and the chat board are built in client/src/panel.js and ride on the camera.
camera.add(xrPanel.mesh);
camera.add(chatPanel.mesh);


// player rig so desktop movement and XR share one transform
const rig = new THREE.Group();
rig.add(camera);
scene.add(rig);

scene.add(new THREE.HemisphereLight(0xffffff, 0x223344, 1.1));
const sun = new THREE.DirectionalLight(0xffffff, 1.2);
sun.position.set(3, 6, 2);
scene.add(sun);

// default environment: a 6 m room with a grid floor, shown when a project has no assets
const room = new THREE.Group();
{
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(6, 6), new THREE.MeshStandardMaterial({ color: 0x1b2330, roughness: 0.9 }));
  floor.rotation.x = -Math.PI / 2; floor.name = 'floor';
  room.add(floor, new THREE.GridHelper(6, 12, 0x3b4b5f, 0x2a3644));
  const walls = new THREE.Mesh(new THREE.BoxGeometry(6, 3, 6), new THREE.MeshStandardMaterial({ color: 0x141a22, side: THREE.BackSide, roughness: 1 }));
  walls.position.y = 1.5; walls.name = 'walls';
  room.add(walls);
  const mat = new THREE.MeshStandardMaterial({ color: 0x8a6d3b, roughness: 0.7 });
  const table = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.08, 0.7), mat); table.position.set(0, 0.75, -1.2); table.name = 'table';
  const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.22, 0.3, 24), new THREE.MeshStandardMaterial({ color: 0xb87333, metalness: 0.6, roughness: 0.35 })); pot.position.set(0, 0.94, -1.2); pot.name = 'pot';
  const chest = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.5, 0.5), mat); chest.position.set(-2, 0.25, 0.5); chest.name = 'chest';
  room.add(table, pot, chest);
}
scene.add(room);

const floorGrid = new THREE.GridHelper(20, 40, 0x2a3644, 0x1c2530);
floorGrid.visible = false;
scene.add(floorGrid);

// ---- assets ----------------------------------------------------------------
// Each asset lives under its own Group so its saved transform applies as a whole.

const assetsRoot = new THREE.Group();
scene.add(assetsRoot);
const loaded = new Map();         // assetId -> { asset, group, model, transform, error, progress }
let project = null;               // current project record
let selectedId = null;            // asset whose transform the panel edits
const selected = () => loaded.get(selectedId) || null;

const isScene = (a) => !['image', 'video'].includes(a.type) || a.options?.mode === 'sphere';   // a photo linked to a clip hangs in the default room; it does not replace it
const hasTransform = (a) => Object.keys(a.transform || {}).length > 0;   // {} means "not placed yet"

/** Take one model out of the scene and free what it holds. */
function unloadAsset(e) {
  e.model?.object.traverse((o) => o.geometry?.boundsTree && o.geometry.disposeBoundsTree());
  assetsRoot.remove(e.group); e.model?.dispose();
}
/** What follows from the list alone: the default room or the grid, and which asset the panel edits. */
function applyAssetList(list) {
  room.visible = !list.some(isScene);
  floorGrid.visible = !room.visible;
  selectedId = list.some((a) => a.id === selectedId) ? selectedId : (list[0]?.id ?? null);
}

/** Open a project's assets: everything that was shown goes, everything in the list is loaded. */
async function showAssets(p) {
  for (const e of loaded.values()) unloadAsset(e);
  loaded.clear();
  const list = p.assets || [];
  applyAssetList(list);
  renderAssets();
  await Promise.all(list.map((a, i) => loadAsset(a, i)));
  frameAll();
  updateFullDistance();
  renderAssets();
  assetsReady = true;
  if (focusId && markers.has(focusId)) { focusMarker(focusId); focusId = null; }   // the clip picked on the review page wins over framing
}

/**
 * Bring the open project's models in line with a changed list, in place. Only a new model is loaded, only a missing one
 * is removed, and one whose file or options changed is loaded again; every other model stays in the scene as it is.
 * The view is framed only when the first scene model arrives in a project that had none.
 */
function updateAssets(p) {
  const list = p.assets || [], ids = new Set(list.map((a) => a.id));
  const hadScene = [...loaded.values()].some((e) => isScene(e.asset));
  for (const [id, e] of loaded) if (!ids.has(id)) { loaded.delete(id); unloadAsset(e); }
  applyAssetList(list);
  const source = (a) => JSON.stringify([a.url, a.options || {}]);
  const loads = [];
  list.forEach((a, i) => {
    const e = loaded.get(a.id);
    if (!e || source(a) !== source(e.asset)) {
      if (e) {                                              // its notes, and what an open recording holds about it, go to where the new one will stand
        moveNotes(a.id, e.drawnAt, hasTransform(e.asset) && hasTransform(a) ? a.transform : e.stored);
        if (e.shownAt && hasTransform(a)) carryPoints(a.id, e.shownAt, a.transform);
        unloadAsset(e);
      }
      loads.push(loadAsset(a, i));
      return;
    }
    if (!hasTransform(e.asset)) e.drawnAt = null;           // it had no stored place, so the server carries no note from there and neither does the page
    e.asset = a; e.stored = a.transform;
    if (changedElsewhere(e, 'visible', a.visible)) { e.group.visible = a.visible !== false; e.drawn = false; restate(e); }
    if (changedElsewhere(e, 'transform', a.transform) && hasTransform(a)) { e.transform = { ...DEFAULT_TRANSFORM, ...a.transform }; applyTransform(e); }
    if (hasTransform(a)) e.drawnAt ??= { ...e.transform };   // this page placed it, and the server has the place now
  });
  const settle = () => { assetsRoot.updateMatrixWorld(true); updateFullDistance(); renderAssets(); };
  settle();
  refreshNotes();
  if (loads.length) Promise.all(loads).then(() => {
    if (project?.id !== p.id) return;                       // another project was opened meanwhile
    if (!hadScene && list.some(isScene)) frameAll();
    settle();
  });
}

// The server sends every stored change to every page, also to the page that made it. A page must not apply its own
// change when it comes back, because the person may have moved the model further since. So each entry keeps the value
// last heard from the server (`known`) and the values this page has sent and not yet heard back (`sent`). A value that is
// neither came from somewhere else and is applied. It also empties `sent`: if a value of this page's was stored after
// it, that value comes next and is applied like any other, so the page ends on what the server holds.
const storedKey = {
  transform: (t) => (Object.keys(t || {}).length ? Object.keys(DEFAULT_TRANSFORM).map((k) => t[k] ?? DEFAULT_TRANSFORM[k]).join() : ''),
  visible: (v) => String(v !== false),
};
function changedElsewhere(e, field, value) {
  const key = storedKey[field](value), sent = e.sent[field];
  if (key === e.known[field]) return false;
  e.known[field] = key;
  const i = sent.indexOf(key);
  sent.splice(0, i < 0 ? sent.length : i + 1);
  return i < 0;
}
const SAVE_LIMIT_MS = 10_000;        // a save is a few hundred bytes and takes milliseconds: one that is out this long is not coming back
/**
 * The connection dropped or came: what this page sent may have come back unheard. A value left in `sent` would later hide an
 * outside change to the same value. Without it a late echo counts as an outside change: the model may jump once, and
 * the page ends on what the server holds.
 */
function forgetSent() { for (const e of loaded.values()) { e.sent.transform.length = 0; e.sent.visible.length = 0; } }
/** Store one field of an asset, noting it as this page's own change. */
async function saveAsset(e, field, value, only = { step: { who: WHO.person } }) {
  const key = storedKey[field](value), sent = e.sent[field];
  const forget = () => { const i = sent.indexOf(key); if (i >= 0) sent.splice(i, 1); };
  sent.push(key);
  // One at a time for each asset: two requests at once may reach the server in either order, and the older value would stay.
  // One that hangs is given up after SAVE_LIMIT_MS, so that the next can go.
  const body = { [field]: field === 'transform' ? { ...value } : value, ...only }, projectId = project.id;
  e.saving = (e.saving || Promise.resolve()).catch(() => {}).then(() => assetsApi.update(projectId, e.asset.id, body, { signal: AbortSignal.timeout(SAVE_LIMIT_MS) }));
  try {
    const a = await e.saving;
    if (storedKey[field](a[field]) !== key) forget();       // the server kept what it had, and that value comes, or came, by itself
  } catch (err) {
    forget();                                               // also when it was given up: should it be stored all the same, it comes back as somebody else's change
    throw err;
  }
}

/**
 * Note when a model is really drawn: three.js calls onBeforeRender only in a frame in which it draws that object. The splat
 * renderer draws its splats itself and never calls it, so a splat counts as drawn once the scene holds it for a frame.
 */
function noteDrawn(entry) {
  if (entry.model.kind === 'splat') { entry.drawn = true; return; }
  entry.model.object.traverse((o) => {
    if (!o.isMesh && !o.isPoints && !o.isLine) return;
    const before = o.onBeforeRender;
    o.onBeforeRender = function (...a) { before.apply(this, a); entry.drawn = true; entry.drawnFrame = frames; };
  });
}

// The page tells the server when it first drew each change of the room (client/src/drawn.js).
const drawnSteps = createDrawn({
  loaded,
  report: (n, t) => { if (project) stepsApi.drawn(project.id, n, { session: log.session, t }).catch(() => {}); },   // a report that is lost leaves the step's time empty
});
const stateKeyOf = (transform, visible) => `${storedKey.transform(transform)}|${storedKey.visible(visible)}`;
/** Call after an entry's transform or visibility changed: from here on another state is to be drawn. */
const restate = (e) => drawnSteps.restate(e, stateKeyOf(e.transform, e.group.visible));
/** What to wait for before step { n, item, hides } counts as drawn; null when no frame can show it. Called before the changed project is taken over. */
function stepToDraw({ n, item, hides }, p) {
  const a = (p.assets || []).find((x) => x.id === item), e = loaded.get(item);
  if (!a) return { n, item, what: 'gone' };
  if (a.visible === false && !hides) return null;           // an asset that is hidden, and was before
  if (!e) return { n, item, what: 'appear' };
  const own = ['transform', 'visible'].some((f) => { const key = storedKey[f](a[f]); return key !== e.known[f] && e.sent[f].includes(key); });   // this page made the change, and drew it before the server heard of it
  return { n, item, what: hides ? 'hidden' : 'change', key: stateKeyOf(a.transform, a.visible), own };
}

const loadTiming = createLoadTiming({ log });
const preparer = createPreparer({ renderer, scene, camera });

// Fog over what is changing, raised and lifted from the laptop with the control action `fog` (client/src/fog.js).
const fog = createFog({
  scene, log,
  asset(id) {
    const e = loaded.get(id), here = !!e?.model && e.group.visible;
    if (!here) return { here, drawn: false };
    e.group.updateWorldMatrix(true, false);
    return { here, drawn: e.drawn, box: e.model.box.clone().applyMatrix4(e.group.matrixWorld) };
  },
  hasSplats: () => [...loaded.values()].some((e) => e.model?.kind === 'splat' && e.group.visible),
});

async function loadAsset(asset, index = loaded.size) {
  const group = new THREE.Group();
  group.name = asset.name;
  assetsRoot.add(group);
  const entry = { asset, group, model: null, drawn: false, drawnFrame: -1, stateKey: null, fresh: false, seen: new Map(), transform: { ...DEFAULT_TRANSFORM, ...asset.transform }, error: null, progress: 0,
    stored: asset.transform, drawnAt: null, shownAt: null,   // see toDrawn in playback.js
    known: { transform: storedKey.transform(asset.transform), visible: storedKey.visible(asset.visible) }, sent: { transform: [], visible: [] } };
  if (hasTransform(asset)) entry.drawnAt = entry.shownAt = { ...entry.transform };   // while the file loads as well: a model loaded again may have notes, and be spoken about
  loaded.set(asset.id, entry);
  const gone = () => loaded.get(asset.id) !== entry;         // removed, or replaced, while it was loading
  group.visible = asset.visible !== false;
  restate(entry);
  const timing = loadTiming.begin(asset);
  try {
    const model = await loadModel({
      url: asset.url, type: asset.type, options: asset.options || {}, renderer, scene, camera, pointSize: entry.transform.pointSize,
      onProgress: (e) => { if (e.lengthComputable) { entry.progress = e.loaded / e.total; renderAssets(); } },
    });
    timing.loaded(model);
    if (gone()) { timing.drop(); model.dispose(); return; }
    if (model.kind === 'mesh' && model.imageMode !== 'sphere') {
      let built = 0;
      model.object.traverse((o) => { if (o.isMesh && o.geometry?.attributes?.position && !o.geometry.boundsTree) { o.geometry.computeBoundsTree(); built++; } });
      timing.indexed(built);
    }
    if (model.kind !== 'splat' && !model.video && model.imageMode !== 'sphere') {   // a splat has a renderer of its own; a video and a panorama are shown as soon as they are loaded
      await preparer.prepare(model.object, gone);
      if (gone()) { timing.drop(); model.dispose(); return; }
      timing.prepared();
    }
    entry.model = model; noteDrawn(entry);                  // from here on the page has the model
    group.add(model.object);
    timing.drawnBy(() => entry.drawnFrame === frames || (entry.model.kind === 'splat' && group.visible));   // splats have a renderer of their own, which tells nobody: the first frame that has them
    applyTransform(entry);
    if (!hasTransform(entry.asset)) {                       // entry.asset, not asset: a position may have arrived while the file loaded
      autoFit(entry, index);                                // first time this asset is shown
      await saveAsset(entry, 'transform', entry.transform, { ifUnplaced: true, step: { who: WHO.page } });   // a place that somebody gave it meanwhile stays
    }
  } catch (e) {
    if (!entry.model) timing.drop();                        // the file did not load; a first fit that was not saved is no reason to drop the times
    if (gone()) return;
    console.error(e);
    entry.error = e.message;
  }
  if (!gone()) renderAssets();
}

function applyTransform(entry) {
  const t = entry.transform, g = entry.group;
  g.scale.setScalar(t.scale);
  g.rotation.set(THREE.MathUtils.degToRad(t.rotX), THREE.MathUtils.degToRad(t.rotY), THREE.MathUtils.degToRad(t.rotZ));
  g.position.set(t.x, t.y, t.z);
  if (hasTransform({ transform: entry.stored })) moveNotes(entry.asset.id, entry.drawnAt, t);
  if (entry.shownAt) carryPoints(entry.asset.id, entry.shownAt, t);
  entry.drawnAt = { ...t }; entry.shownAt = { ...t };
  restate(entry);
  if (entry.model?.kind === 'points') entry.model.object.material.size = t.pointSize;
}

function autoFit(entry, index = 0) {
  const m = entry.model; if (!m) return;
  const t = entry.transform;
  // leave plausible real-world sizes alone; shrink giants (mm units) to ~4 m, grow miniatures (unitless) to ~1 m
  const raw = m.box, size = raw.getSize(new THREE.Vector3()), max = Math.max(size.x, size.y, size.z) || 1;
  t.scale = max > 12 ? 4 / max : max < 0.3 ? 1 / max : 1;
  const c = raw.getCenter(new THREE.Vector3());
  const zUp = Math.abs(t.rotX + 90) < 1;                  // after rotX=-90 the model's Y/Z swap
  if (m.imageMode === 'sphere') { t.x = t.y = t.z = 0; t.scale = 1; }   // panoramas wrap the viewer; keep them centred
  else {
    t.x = -c.x * t.scale + index * 2.5;                   // later assets step along +X so they don't overlap
    t.z = zUp ? c.y * t.scale : -c.z * t.scale;
    t.y = zUp ? -raw.min.z * t.scale : -raw.min.y * t.scale;
  }
  applyTransform(entry);
  if (entry === selected()) transformToHud();
}

// desktop only: step the camera back far enough to see every visible asset
function frameAll() {
  if (renderer.xr.isPresenting) return;
  if (hud.walk.checked && spawnInside()) return;        // walkable scene: start on the floor inside it, not outside looking in
  assetsRoot.updateMatrixWorld(true);
  const box = new THREE.Box3();
  for (const e of loaded.values()) {
    if (!e.model || !e.group.visible || e.model.imageMode) continue;      // panoramas surround the camera and flat photos hang at clips: neither frames the view
    const b = e.model.box.clone().applyMatrix4(e.group.matrixWorld);
    if (Number.isFinite(b.min.x)) box.union(b);
  }
  if (box.isEmpty()) return;
  const size = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3());
  const dist = Math.max(2, Math.max(size.x, size.y, size.z) * 1.1);
  camera.position.set(c.x, Math.max(1.6, c.y), c.z + dist);
  camera.lookAt(c.x, c.y, c.z);
}

// Put the camera inside the largest walkable mesh asset, on its floor.
function spawnInside() {
  let best = null, bestVol = 0;
  for (const e of loaded.values()) {
    if (!e.model || e.model.kind !== 'mesh' || e.model.imageMode || !e.group.visible) continue;
    const b = e.model.box.clone().applyMatrix4(e.group.matrixWorld), s = b.getSize(new THREE.Vector3());
    const vol = s.x * s.y * s.z;
    if (s.x > 2 && s.z > 2 && s.y > 1.5 && vol > bestVol) { best = b; bestVol = vol; }   // room-sized
  }
  if (!best) return false;
  const c = best.getCenter(new THREE.Vector3()), size = best.getSize(new THREE.Vector3());
  // Probe a grid of points, nearest-to-centre first, and take the first one whose
  // "floor" is actually the floor (within 30 cm of the scene's lowest point) with
  // standing headroom. The exact centre of a room is often a table.
  const probes = [];
  for (let i = -4; i <= 4; i++) for (let j = -4; j <= 4; j++) probes.push([c.x + i * size.x / 10, c.z + j * size.z / 10]);
  probes.sort((p, q) => (p[0] - c.x) ** 2 + (p[1] - c.z) ** 2 - ((q[0] - c.x) ** 2 + (q[1] - c.z) ** 2));
  const probe = new THREE.Vector3();
  for (const [x, z] of probes) {
    probe.set(x, best.min.y + EYE_HEIGHT + 0.3, z);      // start just above where a standing eye would be
    const floor = floorBelow(probe);
    if (floor === null || floor > best.min.y + 0.3) continue;
    if (!headroom(x, floor, z)) continue;
    camera.position.set(x, floor + EYE_HEIGHT, z);
    camera.lookAt(c.x === x && c.z === z ? x + 1 : c.x, floor + EYE_HEIGHT, c.z === z && c.x === x ? z : c.z);
    return true;
  }
  camera.position.set(c.x, best.max.y - 0.2, c.z);      // nothing qualified: drop in and let floor-following settle
  camera.lookAt(c.x + 1, camera.position.y, c.z);
  return true;
}
// is there clear space from the floor up to eye height at this spot?
function headroom(x, floorY, z) {
  const targets = collidables(); if (!targets.length) return true;
  _from.set(x, floorY + 0.05, z);
  walkRay.set(_from, new THREE.Vector3(0, 1, 0)); walkRay.far = EYE_HEIGHT + 0.2;
  return !walkRay.intersectObjects(targets, true).some((h) => h.object.type !== 'GridHelper');
}


// transform panel edits the selected asset
function transformToHud() {
  const e = selected();
  hud.selectedName.textContent = e ? `${e.asset.name} · ${e.asset.type}` : 'no asset selected';
  for (const k in hud.t) hud.t[k].value = e ? Number(e.transform[k].toPrecision(5)) : '';
}
function hudToTransform() {
  const e = selected(); if (!e) return;
  for (const k in hud.t) e.transform[k] = Number(hud.t[k].value) || (k === 'scale' ? 1 : k === 'pointSize' ? 0.01 : 0);
  applyTransform(e);
}
for (const k in hud.t) hud.t[k].addEventListener('input', hudToTransform);
hud.zUp.addEventListener('click', () => { const e = selected(); if (!e) return; e.transform.rotX = -90; transformToHud(); applyTransform(e); });
hud.resetFit.addEventListener('click', () => { const e = selected(); if (!e) return; e.transform = { ...DEFAULT_TRANSFORM }; transformToHud(); applyTransform(e); });
hud.autoFit.addEventListener('click', () => { const e = selected(); if (!e) return; autoFit(e, [...loaded.keys()].indexOf(e.asset.id)); frameAll(); });
hud.saveTransform.addEventListener('click', async () => {
  const e = selected(); if (!e || !project) return;
  await saveAsset(e, 'transform', e.transform);
  setStatus('transform saved');
});

function renderAssets() {
  const ul = hud.assetList;
  ul.innerHTML = '';
  const entries = project?.assets?.map((a) => loaded.get(a.id) || { asset: a }) || [];
  for (const e of entries) {
    const a = e.asset;
    const li = document.createElement('li');
    li.className = (a.id === selectedId ? 'selected ' : '') + (e.group && !e.group.visible ? 'hidden ' : '');
    const info = e.error ? `failed: ${esc(e.error)}` : e.model ? describe(e.model) : e.progress ? `${Math.round(e.progress * 100)}%` : 'loading…';
    li.innerHTML = `<input type="checkbox" class="vis" ${e.group?.visible === false ? '' : 'checked'} title="visible" /><span class="name" title="${esc(a.name)}">${esc(a.name)}</span><span class="meta">${esc(a.type)}${e.model?.imageMode ? ' · ' + e.model.imageMode : ''} · ${info}</span><button class="del" title="remove asset">✕</button>`;
    li.querySelector('.name').addEventListener('click', () => { selectedId = a.id; renderAssets(); });
    li.querySelector('.vis').addEventListener('change', async (ev) => {
      if (e.group) { e.group.visible = ev.target.checked; restate(e); refreshNotes(); }
      await saveAsset(e, 'visible', ev.target.checked);
      renderAssets();
    });
    li.querySelector('.del').addEventListener('click', async () => {
      await assetsApi.remove(project.id, a.id, { who: WHO.person });            // the server sends project:updated and the page takes it out
      setStatus('removed ' + a.name);
    });
    ul.appendChild(li);
  }
  const n = loaded.size, k = [...loaded.values()].filter((e) => e.model).length;
  hud.modelInfo.textContent = n ? `${k}/${n} asset${n === 1 ? '' : 's'} loaded` : 'no assets (default room)';
  transformToHud();
}
function describe(m) {
  const s = m.box.getSize(new THREE.Vector3());
  return `${m.count.toLocaleString()} ${m.kind === 'splat' ? 'splats' : 'verts'} · ${s.x.toFixed(1)}×${s.y.toFixed(1)}×${s.z.toFixed(1)} m`;
}

hud.assetFile.addEventListener('change', async () => {
  if (!project || !hud.assetFile.files.length) return;
  const files = [...hud.assetFile.files];
  const main = files.find((f) => SUPPORTED_EXTENSIONS.includes('.' + f.name.split('.').pop().toLowerCase()));
  if (!main) return setStatus('pick a ' + SUPPORTED_EXTENSIONS.join(' ') + ' file', { failed: true });
  hud.uploadProgress.hidden = false; hud.uploadProgress.value = 0;
  try {
    const extra = { step: JSON.stringify({ who: WHO.person }) };
    if (/\.(png|jpe?g|webp|avif|mp4|webm|mov)$/i.test(main.name) && $('as360').checked) extra.mode = 'sphere';
    const asset = await assetsApi.upload(project.id, main, files.filter((f) => f !== main), (p) => { hud.uploadProgress.value = p; }, extra);
    setStatus('uploaded ' + main.name);
    selectedId = asset.id;                                  // project:updated loads it
  } catch (e) { setStatus('upload failed: ' + e.message, { failed: true }); }
  hud.uploadProgress.hidden = true; hud.assetFile.value = '';
});

// ---- projects --------------------------------------------------------------

async function refreshProjectList() {
  const list = await projectsApi.list();
  hud.project.innerHTML = '';
  for (const p of list) {
    const o = document.createElement('option');
    o.value = p.id; o.dataset.name = p.name; o.dataset.suffix = p.assets?.length ? ' · ' + p.assets.length + ' asset' + (p.assets.length === 1 ? '' : 's') : '';
    o.textContent = `${p.name} (${p.id === project?.id ? markers.size : p.annotationCount})${o.dataset.suffix}`;
    hud.project.appendChild(o);
  }
  if (project) hud.project.value = project.id;
  return list;
}

// The newest state of each project that a message brought.
const heard = new Map();
const asked = new Map();             // project id -> how many times it was fetched
/**
 * Fetch a project. A message that comes while the answer is on its way is as new or newer, so it wins. Null when the
 * project was asked for again meanwhile: answers can come in any order, and only the newest question's counts.
 */
async function fetchProject(id, options) {
  const n = (asked.get(id) || 0) + 1;
  asked.set(id, n); heard.delete(id);
  const p = await projectsApi.get(id, options);
  return asked.get(id) === n ? heard.get(id) || p : null;
}
/** The open project changed: take over its settings and its models. */
function takeProject(p) {
  const settingsChanged = p.language !== project.language || p.uiLanguage !== project.uiLanguage || !!p.cloudFallback !== !!project.cloudFallback || JSON.stringify(p.script) !== JSON.stringify(project.script);
  project = p;
  if (settingsChanged) projectToHud();
  updateAssets(p);
}
/**
 * The page has a connection, for the first time or again. What changed without it was not heard, so the project is
 * fetched first and the notes are asked for after it: a note's place only fits the model's transform of the same moment.
 * The page enters the project's room at once, so control and chat messages reach it. Until the project has come it keeps its
 * old models with its old notes, which agree, and leaves aside what it hears about notes (notesDue): the whole list comes
 * after the project. A failed fetch is tried again after each of RETRY_MS, and then every RETRY_LATER_MS.
 */
const RETRY_MS = [500, 1000, 2000, 4000], RETRY_LATER_MS = 10_000;
// A fetch that hangs is given up soon the first times, and later gets the time that a slow connection needs.
const FETCH_LIMIT_MS = 3000, FETCH_LIMIT_LATER_MS = 10_000;
let notesDue = false;                // the page is in the room, and has not asked for the notes yet
let connection = 0;                  // goes up with every connect and disconnect
async function catchUp(id) {
  const mine = connection, current = () => mine === connection && project?.id === id;
  notesDue = true; net.join(id, { notes: false });
  for (let tries = 0; current(); tries++) {
    let done = true;
    try {
      const p = await fetchProject(id, { signal: AbortSignal.timeout(tries <= RETRY_MS.length ? FETCH_LIMIT_MS : FETCH_LIMIT_LATER_MS) });
      if (!current()) return;
      if (p) takeProject(p);
      else done = !notesDue;                                // the project is being opened anew, which asks for the notes itself; but that may fail, so look again
    } catch (e) {
      console.warn('project not fetched again', e);
      done = heard.has(id) || (e.status >= 400 && e.status < 500);   // a message brought the project instead, or the server has no such project
    }
    if (!current()) return;
    if (done) return notesDue && net.join(id);
    await new Promise((r) => setTimeout(r, RETRY_MS[tries] ?? RETRY_LATER_MS));
  }
}

let opening = 0;                     // goes up with every opening
async function openProject(id) {
  const mine = ++opening;
  let p;
  do {
    p = await fetchProject(id);
    if (mine !== opening) return;                           // another opening came after this one, also one of the same project: that one goes on
  } while (!p);                                             // a reconnect's fetch overtook this one's: ask again, and that one's answer no longer counts
  project = p;
  forgetHeld();                                             // a held line about the project that was open
  hud.project.value = id;
  hud.exportLink.href = `/api/projects/${id}/export`;
  hud.edmLink.href = `/api/projects/${id}/export?format=edm`;
  const langQ = LANG_OVERRIDE ? `&lang=${LANG_OVERRIDE}` : '';   // a kiosk's ?lang= survives a reload and goes with the visitor link
  history.replaceState(null, '', `?project=${id}${VISITOR ? '&mode=visitor' : ''}${DERIVED ? '&derived=1' : ''}${langQ}`);
  hud.visitorLink.href = `?project=${id}&mode=visitor${langQ}`;
  hud.reviewLink.href = `/review.html?project=${id}`;
  readDerived({ opened: true });                            // before the log goes over to this project: a look that ends here was at a proposal of the one before
  log.setProject(id); log('project:open', { id, name: project.name, assets: (project.assets || []).length });
  chatPanel.messages.length = 0; chatApi.list(id).then((rows) => { for (const m of rows.slice(-20)) onChat(m, { history: true }); }).catch(() => {});
  selectedId = null;
  clearMarkers();
  fog.clear();
  drawnSteps.clear();
  notesDue = false;                                         // the project is the newest there is, and so are the notes that this asks for
  net.join(id);
  projectToHud({ fresh: true });
  await showAssets(project);
}

// per-project settings in the HUD: transcription language and the interview script.
// Called on project open and when another client changes the settings; the
// question position is kept unless the questions themselves changed, and a
// textarea being edited is left alone.
let shownScript = null;
function projectToHud({ fresh = false } = {}) {
  hud.language.value = project?.language || '';
  hud.uiLanguage.value = project?.uiLanguage || 'en';
  setLang(LANG_OVERRIDE || project?.uiLanguage || 'en');
  hud.cloudFallback.checked = cloudOn();
  renderConsentLabel();
  const scriptKey = JSON.stringify((project?.script?.questions || []).map((q) => q.text));
  if (fresh || scriptKey !== shownScript) {
    if (document.activeElement !== hud.scriptText) hud.scriptText.value = (project?.script?.questions || []).map((q) => q.text).join('\n');
    qIndex = 0;
    shownScript = scriptKey;
    if (project?.script?.questions?.length || VISITOR) $('interviewPanel').open = true;   // a script arriving, or a scripted project opening, shows its questions
  }
  renderInterview();
}
hud.language.addEventListener('change', async () => {
  if (!project) return;
  try {
    project = await projectsApi.update(project.id, { language: hud.language.value || null });
    setStatus(hud.language.value ? 'transcription language: ' + hud.language.value : 'transcription language: detect');
  } catch (e) { hud.language.value = project.language || ''; setStatus('language not saved: ' + e.message, { failed: true }); }
});
hud.uiLanguage.addEventListener('change', async () => {
  if (!project) return;
  try {
    project = await projectsApi.update(project.id, { uiLanguage: hud.uiLanguage.value });
    setStatus('interface language: ' + project.uiLanguage);
  } catch (e) { hud.uiLanguage.value = project.uiLanguage || 'en'; setStatus('interface language not saved: ' + e.message, { failed: true }); }
  projectToHud();
});
hud.cloudFallback.addEventListener('change', async () => {
  if (!project) return;
  try {
    project = await projectsApi.update(project.id, { cloudFallback: hud.cloudFallback.checked });
    setStatus(project.cloudFallback ? 'unclear clips go to the cloud transcriber, for contributors who consent to it' : 'transcription stays local');
  } catch (e) { setStatus('cloud setting not saved: ' + e.message, { failed: true }); }
  projectToHud();
});
// The consent label follows the project: with the cloud fallback on it names the
// external transcriber. Consent given to the plain label does not cover that, so
// the box is unticked and has to be ticked again here.
// Switch the interface language: redraw what was already drawn in the old one.
// The status line keeps its text until the next message.
function setLang(lang) {
  if (lang === LANG) return;
  setLANG(lang);
  applyHtmlStrings();
  forgetHint(); forgetBands();
  if (statusLine) hud.status.textContent = T(statusLine.key, fill(statusLine.vars));   // "connected" arrived before the project said which language
  renderConsentLabel(); renderInterview(); updateCount(); updateYearBounds(); renderList();
}
function cloudOn() { return !!project?.cloudFallback; }
function renderConsentLabel() {
  hud.consentText.textContent = T(cloudOn() ? 'consent.cloud' : 'consent.plain');
  if (cloudOn() && hud.consent.checked && ls.get('glossy.consent', '0') !== 'cloud') {
    hud.consent.checked = false;
    ls.set('glossy.consent', '0');
    say('consent.reset', {}, { hold: 6000 });
    log('consent:reset', { project: project.id });
  }
}
hud.saveScript.addEventListener('click', async () => {
  if (!project) return;
  const questions = hud.scriptText.value.split('\n').map((t) => t.trim()).filter(Boolean).map((text) => ({ text }));
  project = await projectsApi.update(project.id, { script: questions.length ? { questions } : null });
  qIndex = 0; renderInterview();
  setStatus(questions.length ? `saved ${questions.length} question${questions.length === 1 ? '' : 's'}` : 'script cleared');
});

// ---- interview mode ---------------------------------------------------------
// The project's script is a list of questions. With interview mode on, the HUD
// shows one at a time, "Ask" reads it aloud, and every clip recorded answers
// the current question (stored as `prompt`, mode 'interview'). Saving a clip
// advances to the next question.

let qIndex = 0;
const interviewOn = () => VISITOR || hud.interview.checked;     // a visitor is asked the script without a toggle
const questions = () => (interviewOn() && project?.script?.questions) || [];
const currentQuestion = () => questions()[qIndex] || null;
function renderInterview() {
  const qs = questions();
  const q = currentQuestion();
  hud.question.textContent = !project?.script?.questions?.length ? (VISITOR ? '' : 'no script: add questions below')
    : !interviewOn() ? `${project.script.questions.length} question${project.script.questions.length === 1 ? '' : 's'} (tick to start)`
    : q ? `${qIndex + 1}/${qs.length} · ${q.text}` : T('hint.allAnswered');
  hud.prevQ.disabled = !qs.length || qIndex === 0;
  hud.nextQ.disabled = !qs.length || qIndex >= qs.length;
  hud.askQ.disabled = !q;
}
function stepQuestion(d) { const n = questions().length; qIndex = Math.max(0, Math.min(n, qIndex + d)); log('question:step', { index: qIndex }); renderInterview(); }
hud.prevQ.addEventListener('click', () => stepQuestion(-1));
hud.nextQ.addEventListener('click', () => stepQuestion(1));
// Read the question aloud with the browser's speech synthesis where it exists.
// Never while the microphone is open: the headset speakers leak into its mic.
function speak(text) {
  if (!text) return 'nothing';
  if (noteRunning() || (starting && recOpts.via !== 'session')) return 'muted';
  if (!('speechSynthesis' in window)) return 'unavailable';
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  if (project?.language) u.lang = project.language;
  speechSynthesis.speak(u);
  return 'ok';
}
let lastAsked = null;
function askCurrent() {
  const q = currentQuestion(); if (!q) return;
  lastAsked = q.text;
  const r = speak(q.text);
  log('question:ask', { index: qIndex, result: r });
  if (r === 'muted') say('status.askMuted');
  else if (r === 'unavailable') say('status.askUnavailable');
}
hud.askQ.addEventListener('click', askCurrent);

hud.project.addEventListener('change', () => openProject(hud.project.value));
hud.newProject.addEventListener('click', async () => {
  const name = prompt('Project name');
  if (!name) return;
  const p = await projectsApi.create(name);
  await refreshProjectList();
  await openProject(p.id);
});

// ---- annotations in the scene ---------------------------------------------
// The markers are in client/src/playback.js. Their group joins the scene here.
scene.add(markerGroup);
if (DERIVED) {
  scene.add(derivedGroup);           // the marks of proposed notes, beside the markers and in no list that anything aims at
  for (const change of ['sessionstart', 'sessionend']) renderer.xr.addEventListener(change, refreshNotes);   // the spoken notes go while the headset draws proposed ones, and come back
}
hud.layer.addEventListener('change', () => { applyLayerFilter(); renderList(); });

hud.timeAll.addEventListener('change', applyTime);
hud.year.addEventListener('input', applyTime);

let focusId = new URLSearchParams(location.search).get('focus'), assetsReady = false;

// ---- recording -------------------------------------------------------------
// The recording code is in client/src/capture.js. Its cursor is made and joins the scene here.
// The same mesh is the aim mark while the always-on recording listens (cursorAs in capture.js): pale, half the size,
// and drawn over the surface it sits on.
const cursor = new THREE.Mesh(new THREE.SphereGeometry(MARKER_RADIUS * 1.2, 16, 12), new THREE.MeshBasicMaterial({ color: 0xff3333, wireframe: true }));
cursor.userData.recordMaterial = cursor.material;
cursor.userData.aimMaterial = new THREE.MeshBasicMaterial({ color: 0xf2f2f2, wireframe: true, transparent: true, opacity: 0.9, depthTest: false, depthWrite: false, fog: false });
// Behind the lines, in both looks, a dark ball a little larger, whose rim is a dark edge around the mark. The pale lines
// alone could not be seen on a white thing, nor the red ones on a red thing. On a dark thing the lines show and the edge does not.
cursor.userData.edge = new THREE.Mesh(new THREE.SphereGeometry(MARKER_RADIUS * 1.5, 24, 16), new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.6, depthWrite: false, fog: false }));
cursor.add(cursor.userData.edge);
cursor.userData.kind = null;
cursor.visible = false;
clearOfFog(cursor, { over: true });
scene.add(cursor);


// ---- XR controllers --------------------------------------------------------

const controllerModelFactory = new XRControllerModelFactory(null, (model) => clearOfFog(model, { over: true }));
const xrControllers = [];
for (const change of ['sessionstart', 'sessionend']) renderer.xr.addEventListener(change, () => forgetWaiting());   // a press of one headset session begins no note in the next
for (let i = 0; i < 2; i++) {
  const ctrl = renderer.xr.getController(i);
  xrControllers.push(ctrl);
  ctrl.add(new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -1)]),
    new THREE.LineBasicMaterial({ color: 0x88ccff, transparent: true, opacity: 0.5, fog: false }),
  ));
  // Every select is logged with its hand and what the page set out to do with it (input:select), once the aim tests have
  // said what is under the ray and before the page acts. Until 18 Dec 2026 only the right hand's pick wrote a row
  // (pickForPinch's `pinch`), so the left pinch that ended a note and opened a message in a worn session left no trace,
  // and no test could see it.
  const select = (did, extra) => log('input:select', { hand: ctrl.userData.handedness, kind: ctrl.userData.kind, did, ...extra });
  ctrl.addEventListener('selectstart', () => {
    const onPanel = aimChat(ctrl);
    // The hand that does not play notes (the left) works the chat panel and the unread sign as the other hand does, and
    // in the air does nothing. Until 18 Dec 2026 a left pinch anywhere began or sent a message (the wearer, 21 Oct:
    // aiming at the box was hard). In a worn session the left hand, busy with thumb gestures and losing its tracking,
    // pinched by accident: the running note ended and a message nobody meant began.
    if (!playsNotes(ctrl)) {
      if (onPanel) { select(messaging ? 'message:end' : 'message:begin'); return toggleMessage(); }
      if (aimSign(ctrl)) { select('chat:open'); return openChat(); }
      return select('nothing');
    }
    if (arrowPinch(ctrl)) return select('arrow');                                      // the head is on a side arrow: the pinch is for turning (travel.js), whatever the hand's ray is on
    if (messaging && onPanel) { select('message:end'); return toggleMessage(); }       // a pinch on the panel while a message records sends it
    if (aimSign(ctrl)) { select('chat:open'); return openChat(); }                   // the unread-message sign on the status panel opens the chat panel, and does nothing else
    // A note under the ray comes before the chat panel, which hangs in front of everything. Over the panel only a note
    // the ray is on now counts (aimMarker), not one it held a moment ago (pickForPinch's memory).
    const hit = onPanel ? aimMarker(ctrl) : pickForPinch(ctrl);
    if (hit) { select('play', { id: hit }); play(hit); if (playingId === hit) learned.play = true; return; }
    if (onPanel) { select('message:begin'); return toggleMessage(); }                    // a pinch on the chat panel talks to the laptop
    if (!handsPresent() || recordMode() === 'pinch') { select('record'); beginRecording(ctrl); }   // with hands, the pinch records only when that is the chosen way
    else select('nothing');
  });
  ctrl.addEventListener('disconnected', () => forgetArrowPinch(ctrl));
  ctrl.addEventListener('disconnected', () => forgetWaiting(ctrl));   // a press that waits for the recorder: a hand or controller that goes, and may come back, has not held it all the time
  ctrl.addEventListener('connected', (e) => { ctrl.userData.handedness = e.data?.handedness; ctrl.userData.kind = e.data?.hand ? 'hand' : 'controller'; });
  ctrl.addEventListener('selectend', () => { select('release'); if (!arrowRelease(ctrl)) releaseRecording(ctrl); });
  ctrl.addEventListener('connected', (e) => log('input:connected', { kind: e.data?.hand ? 'hand' : 'controller', handedness: e.data?.handedness, profiles: (e.data?.profiles || []).slice(0, 3) }));
  ctrl.addEventListener('disconnected', (e) => log('input:disconnected', { kind: e.data?.hand ? 'hand' : 'controller', handedness: e.data?.handedness }));
  ctrl.addEventListener('squeezestart', () => {
    if (VISITOR) return askCurrent();                        // a guest hears the question again; layers are an operator concern
    const next = LAYERS[(LAYERS.indexOf(hud.layer.value) + 1) % LAYERS.length];
    hud.layer.value = next; hud.layer.dispatchEvent(new Event('change'));
    setStatus('layer: ' + next);
  });
  rig.add(ctrl);
  const grip = renderer.xr.getControllerGrip(i);
  grip.add(controllerModelFactory.createControllerModel(grip));
  rig.add(grip);
}

// Hands. With hand tracking the headset reports an input source per hand:
// its target ray and pinch arrive through the same controller objects above
// (a pinch is a select), and the joints through renderer.xr.getHand(i). The
// joints are sampled into the clip while recording (HandTrace) and drawn back
// on playback (GhostHands). With hands and no controller there is no trigger
// to hold, so, when "start a clip when I speak" is on, speech starts a clip
// anchored where the author looks and a pause ends it.
const handModelFactory = new XRHandModelFactory();
const xrHands = {};                  // handedness -> XRHandSpace while connected
for (let i = 0; i < 2; i++) {
  const hand = renderer.xr.getHand(i);
  hand.add(handModelFactory.createHandModel(hand, 'spheres'));
  hand.addEventListener('connected', () => clearOfFog(hand, { over: true }));   // the hand's mesh is made by the factory's own listener, which runs first
  hand.addEventListener('connected', (e) => { if (e.data?.hand) xrHands[e.data.handedness] = hand; if (e.data?.hand && renderer.xr.isPresenting) readyMic(); });   // with hands there is no trigger: voice start needs the microphone open
  hand.addEventListener('disconnected', (e) => { for (const k of Object.keys(xrHands)) if (xrHands[k] === hand) delete xrHands[k]; });
  rig.add(hand);
}
const handsPresent = () => Object.keys(xrHands).length > 0;

// The wrist microphone is in client/src/capture.js; it joins the scene here.
clearOfFog(wristMic.group, { over: true });
scene.add(wristMic.group);


// how the ghost hands are drawn: a setting, persisted, and overridable from the URL (?ghost=solid&trail=1) so a headset can switch without the laptop
const urlq = new URLSearchParams(location.search);
hud.ghostStyle.value = urlq.get('ghost') || ls.get('glossy.ghostStyle', 'skeleton');
hud.ghostTrail.checked = urlq.has('trail') ? urlq.get('trail') !== '0' : ls.get('glossy.ghostTrail', '0') === '1';
const ghost = new GhostHands(scene, { style: hud.ghostStyle.value, trail: hud.ghostTrail.checked });
hud.ghostStyle.addEventListener('change', () => { ghost.setStyle(hud.ghostStyle.value); ls.set('glossy.ghostStyle', ghost.style); log('setting', { ghost: ghost.style }); });
hud.ghostTrail.addEventListener('change', () => { ghost.trail = hud.ghostTrail.checked; ls.set('glossy.ghostTrail', ghost.trail ? '1' : '0'); log('setting', { trail: ghost.trail }); });
const viewpoint = new Viewpoint(scene);                     // the author's head and gaze, replayed with the clip

// ---- desktop fallback ------------------------------------------------------

const lock = new PointerLockControls(camera, renderer.domElement);
const crosshair = document.getElementById('crosshair');
// Where the Pointer Lock API is unavailable (some iframes, headless browsers)
// the mouse is "captured" in software instead: same look-and-record behaviour,
// the cursor just stays visible. Esc releases either kind of capture.
let softCapture = false;
const captured = () => lock.isLocked || softCapture;
const euler = new THREE.Euler(0, 0, 0, 'YXZ');
function softLook(e) {
  if (!softCapture || lock.isLocked) return;
  euler.setFromQuaternion(camera.quaternion);
  euler.y -= e.movementX * 0.002;
  euler.x = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, euler.x - e.movementY * 0.002));
  camera.quaternion.setFromEuler(euler);
}
function setCaptured(on) {
  crosshair.hidden = !on;
  if (!on) releaseRecording(camera);   // Esc mid-recording still saves
}
// First click captures the mouse. After that the mouse button works like the
// controller trigger: hold to record at the crosshair, release to save, and a
// click on a marker plays it instead of recording.
renderer.domElement.addEventListener('mousedown', (e) => {
  if (renderer.xr.isPresenting || e.button !== 0) return;
  if (!captured()) {
    // ask for pointer lock ourselves so a refusal (headless, some iframes) is a quiet pointerlockerror, not an unhandled rejection
    try { renderer.domElement.requestPointerLock()?.catch?.(() => {}); } catch {}
    return;
  }
  const hit = aimMarker(camera);
  if (hit) play(hit); else beginRecording(camera, { via: 'mouse' });
});
renderer.domElement.addEventListener('mouseup', (e) => { if (e.button === 0) releaseRecording(camera); });
renderer.domElement.addEventListener('mousemove', softLook);
document.addEventListener('pointerlockchange', () => { softCapture = false; setCaptured(lock.isLocked); });
document.addEventListener('pointerlockerror', () => {
  if (lock.isLocked) return;
  softCapture = true; setCaptured(true);
  say('status.softCapture');
});
window.addEventListener('keydown', (e) => { if (e.code === 'Escape' && softCapture) { softCapture = false; setCaptured(false); } });
const keys = new Set();
window.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  keys.add(e.code);
  if (e.code === 'KeyK') beginRecording(camera, { via: 'key' });
  if (e.code === 'KeyL') releaseRecording(camera);
  if (e.code === 'KeyR' && !e.repeat) { const hit = aimMarker(camera); if (hit) beginRecording(camera, { parent: hit }); else say('status.aimToReply'); }
  if (e.code === 'Space') { const hit = aimMarker(camera); if (hit) play(hit); }
  if (e.code === 'Delete' || e.code === 'Backspace') {
    const hit = aimMarker(camera);
    if (hit) armDelete(hit, 'press Delete again to erase this clip');
  }
});
window.addEventListener('keyup', (e) => { keys.delete(e.code); if (e.code === 'KeyR') releaseRecording(camera); });
// A press that waits for the recorder (capture.js) is forgotten when its release may go unheard here: the mouse button let go
// beside the canvas, and a window that loses the focus, which gets no key or button any more.
window.addEventListener('mouseup', (e) => { if (e.button === 0) forgetWaiting(camera); }, true);
window.addEventListener('blur', () => forgetWaiting(camera));

// ---- network ---------------------------------------------------------------

const net = connect({
  onAll: (all) => {
    notesDue = false;
    clearMarkers(); all.forEach(addMarker);
    setStatus(markers.size ? '' : T(VISITOR ? 'status.emptyVisitor' : 'status.empty'), { hold: markers.size ? 0 : 6000 });
    if (focusId && markers.has(focusId)) { focusMarker(focusId); if (assetsReady) focusId = null; }   // opened from the review page: stand in front of that clip (again once the assets have framed the view)
  },
  onNew: (a) => { if (!notesDue && a.project === project?.id) (markers.has(a.id) ? placeAgain : addMarker)(a); },
  onChat,
  onControl: (c) => {                 // an operator at a laptop (POST /api/projects/:id/control) steering this page; see the README
    if (c.session && c.session !== log.session) return;
    const a = c.args || {};
    log('control', { action: c.action, args: a });
    switch (c.action) {
      case 'say': setStatus(String(a.text || '').slice(0, 200), { hold: Number(a.holdMs) || 6000 }); break;
      case 'play': if (markers.has(a.id)) play(a.id); break;
      case 'stop': stopAll('control'); break;
      case 'ghost':
        if (a.style) { hud.ghostStyle.value = a.style; hud.ghostStyle.dispatchEvent(new Event('change')); }
        if (a.trail !== undefined) { hud.ghostTrail.checked = !!a.trail; hud.ghostTrail.dispatchEvent(new Event('change')); }
        break;
      case 'voiceStart': hud.voiceStart.checked = !!a.on; hud.voiceStart.dispatchEvent(new Event('change')); break;
      case 'interview': hud.interview.checked = !!a.on; hud.interview.dispatchEvent(new Event('change')); break;
      case 'ask': askCurrent(); break;
      case 'step': stepQuestion(Number(a.by) || 1); break;
      case 'project': if (a.id && a.id !== project?.id) openProject(a.id); break;
      case 'reload': log.flush().finally(() => location.reload()); break;
      case 'exitVR': renderer.xr.getSession()?.end(); break;
      case 'fog': fog.command(a); break;
      case 'trace': tracer.on = a.on !== false; setStatus(tracer.on ? 'tracing hands and head' : 'tracing off', { hold: 1500 }); break;
    }
  },
  onDeleted: (d) => { if (notesDue) return; removeMarker(d); renderList(); },
  onUpdated: (a) => {                 // transcript, period, reply count or parent changed for an existing marker
    const m = markers.get(a.id);
    if (!m || notesDue || a.project !== project?.id) return;
    toDrawn(a);
    if (m.record.parent && !a.parent) { m.mesh.position.set(a.anchor.x, a.anchor.y, a.anchor.z); m.mesh.userData.reply = false; }   // parent erased: now a root
    m.record = a;
    recolour(m);                     // period or age may have changed
    applyLayerFilter();
    m.mesh.visible = shown(a);
    renderList();
    wordsCame(a);                    // the wearer's own fresh note: its words go to the headset panel
    if (hoverId === a.id || nearId === a.id) refreshIdleStatus();   // a label of the note shows its words too; whether the aim is still on it is for the next frame (updateHover), which also takes the light off a mark it has left
  },
  onProjectUpdated: (p, step) => {      // step: { n, item, hides }, when a change of the room is why the project is sent
    heard.set(p.id, p);
    refreshProjectList();
    if (p.id !== project?.id) return;
    const wait = step && stepToDraw(step, p);
    takeProject(p);
    if (wait) drawnSteps.wait(wait);
  },
  onProjectsChanged: refreshProjectList,
  onProposalsLoaded: (f) => { if (f.project === project?.id) readDerived(); },
  onProposal: (p) => { if (p.project === project?.id) readDerived(); },   // a review or a reopen of one
  onStatus: (s) => { connection++; forgetSent(); say('status.' + s); if (s === 'connected' && project) { catchUp(project.id); readDerived(); } },   // a load without the connection was not heard
});

// dev-only handle for poking at the scene from the console
if (import.meta.env.DEV) window.__glossy = {
  scene, renderer, camera, rig, room, assetsRoot, loaded, markers, recorder, hud, keys, lock,
  get project() { return project; }, get selected() { return selected(); }, get playingId() { return playingId; }, get nearId() { return nearId; },
  visitor: VISITOR, get lastAsked() { return lastAsked; }, xrPanel, get level() { return level; }, get fullDistance() { return fullDistance; },
  get status() { return hud.status.textContent; }, get lang() { return LANG; },
  get consent() { return { checked: hud.consent.checked, stored: ls.get('glossy.consent', '0') }; },
  get captured() { return captured(); },
  get session() { return { listening: listening(), speaking: !!sess.spokeAt, floor: +sess.floor.toFixed(3), audio: { on: sessionAudio.on, part: sessionAudio.part, sent: sessionAudio.sent, failed: sessionAudio.failed } }; },
  get lastPlacementMs() { return lastPlacementMs; },
  get cursor() { return { visible: cursor.visible, kind: cursor.userData.kind, position: cursor.position.toArray(), scale: cursor.scale.x }; },
  visibleIds: () => [...markers.values()].filter((m) => m.mesh.visible).map((m) => m.record.id),
  fullIds: () => [...markers.values()].filter((m) => m.mesh.visible && m.mesh.userData.full !== false).map((m) => m.record.id),
  nearestId: () => { camera.getWorldPosition(tmpV); let best = null, bd = Infinity; for (const m of markers.values()) { if (!m.mesh.visible) continue; const d = m.mesh.position.distanceTo(tmpV); if (d < bd) { bd = d; best = m.record.id; } } return best; },
  get speakVolume() { return Number(hud.speakVolume.value); }, set speakVolume(v) { hud.speakVolume.value = String(v); hud.speakVolume.dispatchEvent(new Event('change')); },
  get talkMode() { return hud.talkMode.checked; }, set talkMode(on) { hud.talkMode.checked = !!on; hud.talkMode.dispatchEvent(new Event('change')); },
  get pending() { return pendingMarkers.size; }, get frames() { return frames; }, aimSign, openChat,
  get interview() { return { on: hud.interview.checked, index: qIndex, question: currentQuestion()?.text || null, total: questions().length }; },
  autoFit, frameAll, applyTransform, aimPoint, aimMarker, pickForPinch, floorBelow, spawnInside, focusMarker, play, endRecording,
  ghost, viewpoint: { get visible() { return viewpoint.visible; }, get headShown() { return viewpoint.headShown; }, get position() { return viewpoint.position; }, get forward() { return viewpoint.forward; } }, xrHands, get handsPresent() { return handsPresent(); }, log, microgesture: (hand, gesture) => queuedMicro.push([hand, gesture]),
  thumbHold: (side, sample) => holdDev.inject(side, sample), get hold() { return holdDev.state(); },
  chat: { get spoken() { return { count: spoken.count, lastId: spoken.lastId, playing: !!spoken.sound, volume: spoken.sound ? spoken.sound.getVolume() : null }; }, begin: beginMessage, end: endMessage, toggle: toggleMessage, get listening() { return !!messaging; }, get messages() { return chatPanel.messages; }, panel: chatPanel },
  wristMic, tracer, fog, get derived() { return derivedNow(); },
  handRay: (side) => { const c = xrControllers.find((x) => x.userData.handedness === side && x.visible); if (!c) return null; aimRay(c); return [...raycaster.ray.origin.toArray(), ...raycaster.ray.direction.toArray()]; },   // the ray the page aims with, for comparing with the trace
  debugHead() { headWorld(); const xr = renderer.xr.getCamera(); const d1 = new THREE.Vector3(); xr.getWorldDirection(d1); const d2 = new THREE.Vector3(); camera.getWorldDirection(d2); const d3 = new THREE.Vector3(); camera.updateWorldMatrix(true, false); camera.getWorldDirection(d3); return { fwd: [+_fwd.x.toFixed(3), +_fwd.z.toFixed(3)], xrCam: [+d1.x.toFixed(3), +d1.z.toFixed(3)], userCam: [+d2.x.toFixed(3), +d2.z.toFixed(3)], userCamUpdated: [+d3.x.toFixed(3), +d3.z.toFixed(3)], rigYaw: +((rig.rotation.y * 180) / Math.PI).toFixed(1), xrParent: xr.parent?.type || null, camParent: camera.parent?.type || null }; },
};

// ---- boot ------------------------------------------------------------------

(async () => {
  const list = await refreshProjectList();
  const wanted = new URLSearchParams(location.search).get('project');
  const first = list.find((p) => p.id === wanted) || list[0];
  if (first) await openProject(first.id);
})();

// ---- loop ------------------------------------------------------------------

const clock = new THREE.Clock();
const near = new THREE.Vector3();
let frames = 0;                      // frames run, for tests that must see the loop run before checking that something did not happen
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.1);
  frames++;
  loadTiming.frameStart();

  updateHeadsetOff();
  updateFacing();
  updateArrows(performance.now());
  updateDesktopMove(dt);

  trackRecording();
  updateHover();
  scaleMarkers();
  updateDerived(performance.now());
  updateLevel();
  updateXrPanel();
  renderHint();

  // approach: the nearest visible marker within PLAY_DISTANCE is previewed; it
  // plays only with autoplay on (once per approach, active layer only). Only a marker in front of the head is previewed
  // (inView); autoplay still plays one on approach from any side.
  camera.getWorldPosition(near);
  let bestId = null, bestD = PLAY_DISTANCE;
  for (const { mesh, sound, record } of markers.values()) {
    if (!mesh.visible) continue;
    const d = mesh.position.distanceTo(near);
    if (d < bestD && inView(mesh.position, near, record.id === nearId)) { bestD = d; bestId = record.id; }
    if (hud.autoplay.checked && record.stage === hud.layer.value && sound.buffer) {
      if (d < PLAY_DISTANCE && !sound.isPlaying && !mesh.userData.played) { mesh.userData.played = true; play(record.id); }
      if (d > PLAY_DISTANCE * 1.5) mesh.userData.played = false;
    }
  }
  setNear(bestId);
  voiceStart(performance.now());
  sessionCapture(performance.now());
  updateMessage(performance.now());
  updateTalk(performance.now());
  if (renderer.xr.isPresenting) {
    let h = false; for (const c of xrControllers) if (aimChat(c)) { h = true; break; } chatPanel.hot = h;
    chatPanel.signHot = xrControllers.some((c) => aimSign(c));   // the sign is drawn brighter on the next frame; either hand's pinch opens it
  }
  if (ghost.visible) ghost.update(performance.now() - playStartedAt);
  if (viewpoint.visible) viewpoint.update(performance.now() - playStartedAt, near);   // `near` is the listener's head, filled above

  // once a second while presenting or recording: frame rate, hand tracking coverage, microphone level
  stats.frame(); stats.level(recorder.isRecording ? level : levelNode ? measureLevel() : 0);   // the page's level is only kept while recording; the log wants it whenever the microphone is open
  for (const [side, key] of [['l', 'left'], ['r', 'right']]) { const h = xrHands[key]; stats.hand(side, !!h, !!h?.joints?.wrist?.visible); }
  const tNow = performance.now();     // one clock for the thumb's sampling and the hold reader, so a sample is this frame's
  pollMicrogestures(tNow);
  updateGlide();
  updateCruise(dt);
  updateHold(dt, tNow);
  updateSticks(dt, performance.now());
  updateWristMic(performance.now());
  traceTick(performance.now());
  if (stats.due) { const line = stats.take(); if (renderer.xr.isPresenting || noteRunning()) log('stats', { presenting: renderer.xr.isPresenting, recording: recorder.isRecording, ...line, thumb: thumbTrail.left.length ? thumbTrail.left.filter((s, i, a) => i === a.length - 1 || i % Math.max(1, Math.round(a.length / 15)) === 0).map((s) => [Math.round(s[1] * 1000), Math.round(s[2] * 1000)]) : undefined }); }   // thumb: the left thumb tip along / off the index finger, mm, ~15 Hz over the last second, while a hand is seen

  preparer.frame();
  fog.update(dt);
  const frameAt = Math.round(performance.now());                // page time, as the session log has it
  renderer.render(scene, camera);
  loadTiming.frameEnd();
  drawnSteps.frame(frames, frameAt);
});

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// Read by the modules split out of this file (travel.js, panel.js, capture.js, playback.js). Live bindings: they see the current values.
export { renderer, camera, rig, room, loaded, xrHands, hud, log, project, lock, keys, captured };
export { VISITOR, DERIVED, recordMode, talkMode, speakVolume, handsPresent, questions, currentQuestion, qIndex };
export { scene, listener, ls, handsSummary, cloudOn, stepQuestion, crosshair, cursor };
export { assetsRoot, xrControllers, ghost, viewpoint };
