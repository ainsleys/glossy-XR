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
import { SlideDetector } from '../../shared/thumb-slide.js';
import { JOINTS } from './hands.js';
import { XRControllerModelFactory } from 'three/addons/webxr/XRControllerModelFactory.js';
import { PointerLockControls } from 'three/addons/controls/PointerLockControls.js';
import { VoiceRecorder, SessionAudio } from './recorder.js';
import { connect, projects as projectsApi, assets as assetsApi, annotations as annotationsApi, chat as chatApi } from './api.js';
import { loadModel, SUPPORTED_EXTENSIONS } from './loaders.js';
import { unclearReason, langName, cloudBadge } from '../../shared/text.js';
import { t, num, plural, LANGS, STRINGS } from '../../shared/strings.js';
import { computeBoundsTree, disposeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';

// BVH-accelerated raycasts for every mesh: anchoring, hover, and collision
THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

// ---- config ----------------------------------------------------------------

const LAYERS = ['default', 'draft', 'review', 'final'];
const MARKER_RADIUS = 0.06;
const PLAY_DISTANCE = 1.2;                        // metres; within this a marker is "near": previewed and lit, played on click (or on approach with autoplay on)
const BLOOM_MS = 450;
const SILENT_PEAK = 0.02;         // below this a wrist-microphone clip holds no voice at all and is not kept; between the two it is kept with the warning
const QUIET_PEAK = 0.05;          // recording peak (RMS × 4) below which a clip is reported as near-silent                             // the commit cue: a saved marker swells and glows for this long
const DELETE_ARM_MS = 2500;                       // erase asks twice; the second press must come within this window
// A crowded room stays readable: only the nearest MAX_FULL markers within
// FULL_DISTANCE draw at full size; the rest are abstracted to small faint
// dots until approached. Nothing is hidden by this rule.
const MAX_FULL = 40;
let fullDistance = 4.5;                           // set from the scene's size in updateFullDistance()
const OLD_AFTER_DAYS = 180;                       // clips older than this are drawn a little dimmer
const DEFAULT_TRANSFORM = { scale: 1, rotX: 0, rotY: 0, rotZ: 0, x: 0, y: 0, z: 0, pointSize: 0.01 };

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
document.body.classList.toggle('visitor', VISITOR);
// Interface language for what a contributor reads (shared/strings.js): ?lang=
// for this page if given (a kiosk, a test), else the project's uiLanguage, else
// English. Operator panels stay English. Every contributor string goes through T().
const langQuery = new URLSearchParams(location.search).get('lang');
const LANG_OVERRIDE = LANGS.includes(langQuery) ? langQuery : null;
let LANG = LANG_OVERRIDE || 'en';
const T = (key, vars) => t(key, vars, LANG);
log('session:start', { ua: navigator.userAgent.slice(0, 200), visitor: VISITOR, viewport: [innerWidth, innerHeight], href: location.pathname + location.search });
const hud = {
  project: $('project'), newProject: $('newProject'), modelInfo: $('modelInfo'),
  author: $('author'), layer: $('layer'), consent: $('consent'), status: $('statusText'), rec: $('rec'), count: $('count'),
  assetList: $('assetList'), assetFile: $('assetFile'), uploadProgress: $('uploadProgress'), exportLink: $('exportLink'), edmLink: $('edmLink'), annList: $('annList'),
  t: { scale: $('tScale'), rotX: $('tRotX'), rotY: $('tRotY'), rotZ: $('tRotZ'), x: $('tX'), y: $('tY'), z: $('tZ'), pointSize: $('tPointSize') },
  zUp: $('zUp'), autoFit: $('autoFit'), resetFit: $('resetFit'), saveTransform: $('saveTransform'), selectedName: $('selectedName'),
  walk: $('walk'), autoplay: $('autoplay'), voiceStart: $('voiceStart'), locoHand: $('locoHand'), locoMode: $('locoMode'), recordMode: $('recordMode'), thumbSource: $('thumbSource'), ghostStyle: $('ghostStyle'), ghostTrail: $('ghostTrail'), reviewLink: $('reviewLink'), language: $('language'), cloudFallback: $('cloudFallback'), consentText: $('consentText'), timeAll: $('timeAll'), year: $('year'), yearLabel: $('yearLabel'), periodBands: $('periodBands'),
  uiLanguage: $('uiLanguage'), interview: $('interview'), visitorLink: $('visitorLink'), question: $('question'), level: $('level'), levelBar: $('levelBar'), hint: $('hint'), prevQ: $('prevQ'), askQ: $('askQ'), nextQ: $('nextQ'), scriptText: $('scriptText'), saveScript: $('saveScript'),
};
// Fixed page text a contributor reads: elements marked data-t (text), data-t-title
// and data-t-placeholder in index.html take their string from the table.
function applyHtmlStrings() {
  document.documentElement.lang = LANG; document.title = T('html.title');
  for (const el of document.querySelectorAll('[data-t]')) el.textContent = T(el.dataset.t);
  for (const el of document.querySelectorAll('[data-t-title]')) el.title = T(el.dataset.tTitle);
  for (const el of document.querySelectorAll('[data-t-placeholder]')) el.placeholder = T(el.dataset.tPlaceholder);
}
applyHtmlStrings();
const ls = { get: (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
hud.author.value = ls.get('glossy.author', '');
hud.layer.value = ls.get('glossy.layer', 'default');
// What was agreed: '1' for the plain label, 'cloud' for the label that names
// the external transcriber (renderConsentLabel). Either ticks the box.
hud.consent.checked = ['1', 'cloud'].includes(ls.get('glossy.consent', '0'));
hud.author.addEventListener('change', () => { ls.set('glossy.author', hud.author.value); learned.note = learned.travel = false; });
hud.layer.addEventListener('change', () => ls.set('glossy.layer', hud.layer.value));
hud.consent.addEventListener('change', () => { ls.set('glossy.consent', hud.consent.checked ? (cloudOn() ? 'cloud' : '1') : '0'); if (hud.consent.checked) readyMic(); });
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
const recordMode = () => hud.recordMode.value;   // session | mic | pinch | voice (hands in a headset; controllers and the desktop keep their own ways)
hud.locoMode.value = ls.get('glossy.locoMode', 'scooter');
if (hud.locoMode.value === 'vehicle') hud.locoMode.value = 'scooter';   // the 21 Oct morning's name
hud.locoMode.addEventListener('change', () => { ls.set('glossy.locoMode', hud.locoMode.value); push = 0; log('setting', { locoMode: hud.locoMode.value }); });
hud.locoHand.addEventListener('change', () => { ls.set('glossy.locoHand', hud.locoHand.value); log('setting', { locoHand: hud.locoHand.value }); });
hud.autoplay.addEventListener('change', () => ls.set('glossy.autoplay', hud.autoplay.checked ? '1' : '0'));
hud.interview.checked = ls.get('glossy.interview', '0') === '1';
hud.interview.addEventListener('change', () => { ls.set('glossy.interview', hud.interview.checked ? '1' : '0'); renderInterview(); });
// Status line. A message with `hold` stays on screen for that long against
// idle refreshes (hover and approach text), so "saved" is actually seen even
// when the new marker sits under the crosshair. Explicit messages always win.
let statusHeldUntil = 0;
// statusLine: the key and variables of a line said through say(), so a change of
// interface language can redraw it in place. Variables may be functions, read at
// each drawing ("click" in the new language). A literal line clears it.
let statusLine = null;
const fill = (vars = {}) => Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, typeof v === 'function' ? v() : v]));
const setStatus = (t, { hold = 0, idle = false } = {}) => {
  if (idle && performance.now() < statusHeldUntil) return false;
  hud.status.textContent = t; statusLine = null;
  statusHeldUntil = hold ? performance.now() + hold : 0;
  if (hold) setTimeout(refreshIdleStatus, hold + 20);   // then let hover or approach text take over
  return true;
};
const say = (key, vars, opts) => { if (setStatus(T(key, fill(vars)), opts)) statusLine = { key, vars }; };
say('status.connecting');
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmtDur = (ms) => (ms ? T('list.seconds', { n: num(ms / 1000, 1, LANG) }) : '');
const snippet = (t, n = 70) => (t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t);
// When a clip is from: its period label if it has one, otherwise how long ago it was recorded.
const whenOf = (r) => {
  if (r.period) return r.period.label || [r.period.from, r.period.to].filter(Boolean).join('–');
  const days = Math.floor((Date.now() - Date.parse(r.createdAt)) / 86400e3);
  if (!(days >= 0)) return '';
  const ago = (key, n) => T(plural(key, n), { n });
  return days < 1 ? T('list.today') : days < 30 ? ago('list.daysAgo', days) : days < 365 ? ago('list.monthsAgo', Math.max(1, Math.floor(days / 30))) : ago('list.yearsAgo', Math.floor(days / 365));
};
// One line about a clip for the status row: author · when · layer (unless default) · length · first words.
const linksOf = (r) => { const n = (r.links || []).length; return n ? T(plural((r.links || []).every((l) => l.kind === 'image') ? 'list.photos' : 'list.attachments', n), { n }) : ''; };
const spokenText = (r) => (r.transcript && !unclearReason(r.transcript) ? r.transcript : '');   // older records may hold a loop the guard now catches
const describeRecord = (r) => [r.author, whenOf(r), r.layer !== 'default' ? r.layer : '', fmtDur(r.durationMs), linksOf(r), r.hands ? T('list.gesture') : '', spokenText(r) ? '“' + snippet(spokenText(r)) + '”' : ''].filter(Boolean).join(' · ');

// ---- renderer / scene ------------------------------------------------------

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');
renderer.xr.addEventListener('sessionstart', () => { log('xr:start'); learned.note = learned.travel = false; });
renderer.xr.addEventListener('sessionend', () => { log('xr:end'); push = 0; });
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
// The HUD does not exist in the headset. A small canvas panel fixed below the
// line of sight carries the current question and the status line (recording,
// saved, the near clip's preview) so a guest in a Quest has the same cues as a
// desktop user. It is redrawn only when its text changes and hidden when empty.
const xrPanel = (() => {
  const canvas = document.createElement('canvas'); canvas.width = 1024; canvas.height = 384;
  const ctx = canvas.getContext('2d');
  const tex = new THREE.CanvasTexture(canvas); tex.colorSpace = THREE.SRGBColorSpace;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.1875), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false }));
  mesh.position.set(0, -0.22, -0.9); mesh.rotation.x = -0.25; mesh.renderOrder = 999; mesh.visible = false;
  camera.add(mesh);
  let shown = '';
  const wrap = (text, max) => { const lines = []; let cur = ''; for (const w of String(text).split(/\s+/)) { const t = cur ? cur + ' ' + w : w; if (cur && ctx.measureText(t).width > max) { lines.push(cur); cur = w; } else cur = t; } if (cur) lines.push(cur); return lines; };
  function draw(question, statusText, hint, recording, level = 0) {
    const key = [question, statusText, hint, recording ? 'R' : '', recording ? Math.round(level * 10) : ''].join('\n');
    if (key === shown) return;
    shown = key;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!question && !statusText && !hint) { mesh.visible = false; tex.needsUpdate = true; return; }
    // The lines stack from the top and the dark background is drawn only behind them, so one line of status covers one
    // line's worth of the view (14 Dec 2026: the panel hid the thing being talked about). Every text wraps, so no line
    // is cut at the side edge. When there is no room for all of it the hint gives way, a whole line at a time from the end.
    const W = canvas.width - 80, rows = [];
    ctx.font = '600 46px system-ui, sans-serif'; if (question) for (const l of wrap(question, W).slice(0, 3)) rows.push({ l, font: '600 46px system-ui, sans-serif', color: '#fff', h: 56 });
    ctx.font = '40px system-ui, sans-serif'; if (statusText) for (const l of wrap(statusText, W)) rows.push({ l, font: '40px system-ui, sans-serif', color: recording ? '#ff6b6b' : '#9f9', h: 50 });
    ctx.font = '30px system-ui, sans-serif'; const hintRows = hint ? wrap(hint, W).slice(0, 3).map((l) => ({ l, font: '30px system-ui, sans-serif', color: '#9ab', h: 38 })) : [];
    const high = (list) => list.reduce((n, r) => n + r.h, 0) + 44 + (recording ? 16 : 0);
    while (hintRows.length && high(rows) + high(hintRows) - 44 + 12 > canvas.height) hintRows.pop();
    while (rows.length > 1 && high(rows) > canvas.height) rows.pop();
    const all = hintRows.length ? [...rows, { gap: 12 }, ...hintRows] : rows;
    const height = Math.min(canvas.height, all.reduce((n, r) => n + (r.h || r.gap), 0) + 44 + (recording ? 16 : 0));
    ctx.fillStyle = recording ? 'rgba(70,0,0,0.7)' : 'rgba(0,0,0,0.62)';
    ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(0, 0, canvas.width, height, 28); else ctx.rect(0, 0, canvas.width, height); ctx.fill();
    let y = 22;
    for (const r of all) { if (r.gap) { y += r.gap; continue; } y += r.h; ctx.font = r.font; ctx.fillStyle = r.color; ctx.fillText(r.l, 40, y - r.h * 0.22); }
    if (recording) { ctx.fillStyle = 'rgba(255,255,255,0.15)'; ctx.fillRect(40, height - 22, W, 6); ctx.fillStyle = '#ff6b6b'; ctx.fillRect(40, height - 22, W * Math.min(1, level), 6); }
    tex.needsUpdate = true; mesh.visible = true;
  }
  return { mesh, draw, get text() { return shown; } };
})();
// The chat panel: a second board in the headset, above the status panel,
// carrying the conversation with the laptop. A pinch on it starts a
// spoken message; a pause, or another pinch, sends it. The laptop's lines
// arrive over the socket (POST /api/projects/:id/chat) and appear here.
const chatPanel = (() => {
  const canvas = document.createElement('canvas'); canvas.width = 1024; canvas.height = 716;
  const ctx = canvas.getContext('2d');
  const tex = new THREE.CanvasTexture(canvas); tex.colorSpace = THREE.SRGBColorSpace;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.35), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false }));
  mesh.position.set(0, 0.09, -0.9); mesh.renderOrder = 998; mesh.visible = false; mesh.name = 'chat-panel';   // centred, just above the status line: the wearer, 21 Oct, could not read it off to one side
  camera.add(mesh);
  const messages = [];
  let shown = '', hot = false;
  const wrap = (text, max) => { const lines = []; let cur = ''; for (const w of String(text).split(/\s+/)) { const t = cur ? cur + ' ' + w : w; if (cur && ctx.measureText(t).width > max) { lines.push(cur); cur = w; } else cur = t; } if (cur) lines.push(cur); return lines; };
  function draw(state, hovered) {
    const key = messages.map((m) => m.id + ':' + m.status + ':' + m.text).join('|') + '\n' + state + (hovered ? 'H' : '') + LANG;
    if (key === shown) return;
    shown = key;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = state === 'listening' ? 'rgba(60,20,0,0.78)' : 'rgba(0,0,0,0.7)';
    ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(0, 0, canvas.width, canvas.height, 28); else ctx.rect(0, 0, canvas.width, canvas.height); ctx.fill();
    if (hovered) { ctx.strokeStyle = '#9fd3ff'; ctx.lineWidth = 8; ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(4, 4, canvas.width - 8, canvas.height - 8, 26); else ctx.rect(4, 4, canvas.width - 8, canvas.height - 8); ctx.stroke(); }
    // messages, newest at the bottom, as many as fit; the text starts right of the longest speaker label
    ctx.font = '600 26px system-ui, sans-serif';
    const textX = Math.max(100, 40 + Math.max(...['chat.laptop', 'chat.you'].map((k) => ctx.measureText(T(k)).width)));
    const lines = [];
    for (const m of messages) {
      const who = T(m.role === 'operator' ? 'chat.laptop' : 'chat.you');
      const text = m.status === 'pending' ? '…' : m.status === 'failed' ? T('chat.notUnderstood') : m.text;
      ctx.font = '36px system-ui, sans-serif';
      const ws = wrap(text, canvas.width - textX);
      lines.push({ who, first: true, text: ws[0] || '', role: m.role });
      for (const l of ws.slice(1)) lines.push({ who, first: false, text: l, role: m.role });
      lines.push(null);
    }
    const bottom = canvas.height - 110, lh = 44;
    let y = bottom;
    for (let i = lines.length - 1; i >= 0 && y > 70; i--) {
      const l = lines[i];
      if (l === null) { y -= 18; continue; }
      ctx.fillStyle = l.role === 'operator' ? '#9fd3ff' : '#fff';
      ctx.font = '36px system-ui, sans-serif';
      ctx.fillText(l.text, textX, y);
      if (l.first) { ctx.fillStyle = '#8a9bb0'; ctx.font = '600 26px system-ui, sans-serif'; ctx.fillText(l.who, 24, y); }
      y -= lh;
    }
    // state line
    ctx.fillStyle = state === 'listening' ? '#ff9b6b' : '#9ab'; ctx.font = '30px system-ui, sans-serif';
    const line = T(state === 'listening' ? 'chat.listening' : state === 'sending' ? 'chat.sending' : state === 'transcribing' ? 'chat.transcribing' : 'chat.idle');
    ctx.fillText(line, 24, canvas.height - 40);
    tex.needsUpdate = true;
  }
  return { mesh, messages, draw, get hot() { return hot; }, set hot(v) { hot = v; } };
})();

const learned = { note: false, travel: false };   // what this visitor has already done once; reset when the name changes or the headset session starts
function updateXrPanel() {
  if (!renderer.xr.isPresenting) { if (xrPanel.mesh.visible) xrPanel.draw('', '', '', false); chatPanel.mesh.visible = false; return; }
  chatPanel.mesh.visible = chatPanel.messages.length > 0 || !!messaging || chatPanel.hot;
  if (chatPanel.mesh.visible) chatPanel.draw(messaging ? 'listening' : chatPanel.messages.some((m) => m.role === 'visitor' && m.status === 'pending' && m.mine) ? 'transcribing' : 'idle', chatPanel.hot);
  const qs = questions(), q = currentQuestion();
  const question = q ? `${qIndex + 1}/${qs.length} · ${q.text}` : qs.length && qIndex >= qs.length ? T('hint.allAnswered') : '';
  const hands = handsPresent();
  const act = T(hands ? (recordMode() === 'session' ? 'hint.answerSession' : recordMode() === 'mic' ? 'hint.answerMic' : recordMode() === 'voice' && hud.voiceStart.checked ? 'hint.answerVoice' : 'hint.answerPinch') : 'hint.answerTrigger');
  let hint = q ? (VISITOR && !hands ? T('hint.squeezeThen', { act }) : act) : hands ? T(recordMode() === 'session' ? 'hint.leaveSession' : recordMode() === 'mic' ? 'hint.leaveMic' : recordMode() === 'voice' && hud.voiceStart.checked ? 'hint.leaveVoice' : 'hint.leavePinch') : '';
  // A hint is for the first time. Once this visitor has left a note, or has travelled, that sentence goes, and the
  // panel is then empty unless something is happening. While a note is being recorded there is no hint at all.
  if (!q && hands && (recordMode() === 'mic' || recordMode() === 'session') && learned.note) hint = '';
  if (!q && hands && hud.locoHand.value !== 'off' && !learned.travel) hint += (hint ? ' · ' : '') + T('hint.travel');   // nothing else in the headset says how to go further than the play area
  if (noteRunning()) hint = '';
  if (micState !== 'ready' && !noteRunning()) hint = T(micState === 'blocked' ? 'hint.micBlocked' : micState === 'ended' ? 'hint.micEnded' : 'hint.micNotAllowed');
  else if (!hud.consent.checked && !noteRunning()) hint = T('hint.consentNeeded');   // an open microphone, but the box was unticked when the label changed
  xrPanel.draw(question, hud.status.textContent, hint, hud.rec.classList.contains('on'), level);
}

// The one-line key hint under the status, changing with state. Empty in the
// headset, where the panel carries its own hints.
let shownHint = null;
function renderHint() {
  let h = '';
  if (renderer.xr.isPresenting) h = '';
  else if (recorder.isRecording || starting) h = T('hint.release');
  else if (!captured()) h = T('hint.capture');
  else if (hoverId) h = T(VISITOR ? 'hint.hoverVisitor' : 'hint.hover');
  else h = T('hint.idle');
  if (h !== shownHint) { shownHint = h; hud.hint.textContent = h; }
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
  }
  hud.level.classList.add('on');
  hud.levelBar.style.width = `${Math.round(level * 100)}%`;
  if (listening()) return;                                    // waiting for a voice: nothing to count yet
  const secs = Math.floor((performance.now() - (recOpts.via === 'session' ? sess.spokeAt : recorder.startedAt)) / 1000);
  if (secs !== recSecs) { recSecs = secs; say('status.recTimer', { base: recStatusBase, secs }); }
}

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

async function showAssets(p) {
  for (const e of loaded.values()) {
    e.model?.object.traverse((o) => o.geometry?.boundsTree && o.geometry.disposeBoundsTree());
    assetsRoot.remove(e.group); e.model?.dispose();
  }
  loaded.clear();
  const list = p.assets || [];
  const isScene = (a) => !['image', 'video'].includes(a.type) || a.options?.mode === 'sphere';   // a photo linked to a clip hangs in the default room; it does not replace it
  room.visible = !list.some(isScene);
  floorGrid.visible = !room.visible;
  selectedId = list.some((a) => a.id === selectedId) ? selectedId : (list[0]?.id ?? null);
  renderAssets();
  await Promise.all(list.map((a, i) => loadAsset(a, i)));
  frameAll();
  updateFullDistance();
  renderAssets();
  assetsReady = true;
  if (focusId && markers.has(focusId)) { focusMarker(focusId); focusId = null; }   // the clip picked on the review page wins over framing
}

async function loadAsset(asset, index = loaded.size) {
  const group = new THREE.Group();
  group.name = asset.name;
  assetsRoot.add(group);
  const entry = { asset, group, model: null, transform: { ...DEFAULT_TRANSFORM, ...asset.transform }, error: null, progress: 0 };
  loaded.set(asset.id, entry);
  group.visible = asset.visible !== false;
  try {
    entry.model = await loadModel({
      url: asset.url, type: asset.type, options: asset.options || {}, renderer, scene, camera, pointSize: entry.transform.pointSize,
      onProgress: (e) => { if (e.lengthComputable) { entry.progress = e.loaded / e.total; renderAssets(); } },
    });
    group.add(entry.model.object);
    if (entry.model.kind === 'mesh' && entry.model.imageMode !== 'sphere') {
      entry.model.object.traverse((o) => { if (o.isMesh && o.geometry?.attributes?.position && !o.geometry.boundsTree) o.geometry.computeBoundsTree(); });
    }
    applyTransform(entry);
    if (!asset.transform || Object.keys(asset.transform).length === 0) {
      autoFit(entry, index);                                // first time this asset is shown
      entry.asset = await assetsApi.update(project.id, asset.id, { transform: entry.transform });
    }
  } catch (e) {
    console.error(e);
    entry.error = e.message;
  }
  renderAssets();
}

function applyTransform(entry) {
  const t = entry.transform, g = entry.group;
  g.scale.setScalar(t.scale);
  g.rotation.set(THREE.MathUtils.degToRad(t.rotX), THREE.MathUtils.degToRad(t.rotY), THREE.MathUtils.degToRad(t.rotZ));
  g.position.set(t.x, t.y, t.z);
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

// ---- walking: floor-following and wall collision (desktop) ----------------
const EYE_HEIGHT = 1.6, BODY_RADIUS = 0.35, STEP_UP = 0.4;
const walkRay = new THREE.Raycaster();
walkRay.firstHitOnly = true;                            // three-mesh-bvh: stop at the nearest hit
const _down = new THREE.Vector3(0, -1, 0), _from = new THREE.Vector3(), _dir = new THREE.Vector3(), _n = new THREE.Vector3();

function collidables() {
  const out = [];
  for (const e of loaded.values()) if (e.model?.kind === 'mesh' && !e.model.imageMode && e.group.visible) out.push(e.model.object);
  if (room.visible) out.push(room);
  return out;
}
// Something to walk into that the horizontal ray at 1 m passes over or under: a chest, a table top, a shelf at
// chest height (14 Dec 2026: travel went through the chest and the table). A ray straight down from just under
// head height at the place the body is going; anything it meets higher than a step is in the way.
const HEAD_CLEAR = 1.5;
/** The same, unless the head is already over such a thing (leaning over a table to look): then every way out would be refused. */
function lowObstacleAhead(x, z, floorY) { return lowObstacle(x, z, floorY) && !lowObstacle(_head.x, _head.z, floorY); }
function lowObstacle(x, z, floorY) {
  const targets = collidables(); if (!targets.length) return false;
  _from.set(x, floorY + HEAD_CLEAR, z);
  walkRay.set(_from, _down); walkRay.far = HEAD_CLEAR - STEP_UP;
  return walkRay.intersectObjects(targets, true).some((h) => h.object.type !== 'GridHelper');
}
// floor height under a point, searching from knee height upward so small steps are climbable
function floorBelow(pos) {
  const targets = collidables(); if (!targets.length) return null;
  _from.set(pos.x, pos.y - EYE_HEIGHT + STEP_UP, pos.z);
  walkRay.set(_from, _down); walkRay.far = 4;
  const hit = walkRay.intersectObjects(targets, true).find((h) => h.object.type !== 'GridHelper');
  return hit ? hit.point.y : null;
}
// move horizontally by `delta`, sliding along walls
function walkMove(delta) {
  const targets = collidables();
  if (!targets.length || delta.lengthSq() === 0) { camera.position.add(delta); return; }
  let d = delta.clone();
  for (let pass = 0; pass < 2 && d.lengthSq() > 1e-10; pass++) {
    let blocked = null;
    for (const h of [0, -EYE_HEIGHT + 0.5]) {           // probe at eye level and at hip level
      _from.copy(camera.position); _from.y += h;
      _dir.copy(d).normalize();
      walkRay.set(_from, _dir); walkRay.far = d.length() + BODY_RADIUS;
      const hit = walkRay.intersectObjects(targets, true).find((x) => x.object.type !== 'GridHelper');
      if (hit && (!blocked || hit.distance < blocked.distance)) blocked = hit;
    }
    if (!blocked) { camera.position.add(d); return; }
    _n.copy(blocked.face.normal).transformDirection(blocked.object.matrixWorld); _n.y = 0; _n.normalize();
    const allowed = Math.max(0, blocked.distance - BODY_RADIUS);
    camera.position.addScaledVector(_dir, allowed);
    d.sub(_n.multiplyScalar(d.dot(_n)));                // slide: drop the component into the wall
    d.multiplyScalar(0.98);
  }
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
  e.asset = await assetsApi.update(project.id, e.asset.id, { transform: e.transform });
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
      if (e.group) e.group.visible = ev.target.checked;
      e.asset = await assetsApi.update(project.id, a.id, { visible: ev.target.checked });
      renderAssets();
    });
    li.querySelector('.del').addEventListener('click', async () => {
      await assetsApi.remove(project.id, a.id);            // server broadcasts project:updated → reload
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
  if (!main) return setStatus('pick a ' + SUPPORTED_EXTENSIONS.join(' ') + ' file');
  hud.uploadProgress.hidden = false; hud.uploadProgress.value = 0;
  try {
    const extra = {};
    if (/\.(png|jpe?g|webp|avif|mp4|webm|mov)$/i.test(main.name) && $('as360').checked) extra.mode = 'sphere';
    const asset = await assetsApi.upload(project.id, main, files.filter((f) => f !== main), (p) => { hud.uploadProgress.value = p; }, extra);
    setStatus('uploaded ' + main.name);
    selectedId = asset.id;                                  // project:updated will reload the asset list
  } catch (e) { setStatus('upload failed: ' + e.message); }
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

async function openProject(id) {
  project = await projectsApi.get(id);
  hud.project.value = id;
  hud.exportLink.href = `/api/projects/${id}/export`;
  hud.edmLink.href = `/api/projects/${id}/export?format=edm`;
  const langQ = LANG_OVERRIDE ? `&lang=${LANG_OVERRIDE}` : '';   // a kiosk's ?lang= survives a reload and goes with the visitor link
  history.replaceState(null, '', `?project=${id}${VISITOR ? '&mode=visitor' : ''}${langQ}`);
  hud.visitorLink.href = `?project=${id}&mode=visitor${langQ}`;
  hud.reviewLink.href = `/review.html?project=${id}`;
  log.setProject(id); log('project:open', { id, name: project.name, assets: (project.assets || []).length });
  chatPanel.messages.length = 0; chatApi.list(id).then((rows) => { for (const m of rows.slice(-20)) onChat(m); }).catch(() => {});
  selectedId = null;
  clearMarkers();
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
  } catch (e) { hud.language.value = project.language || ''; setStatus('language not saved: ' + e.message); }
});
hud.uiLanguage.addEventListener('change', async () => {
  if (!project) return;
  try {
    project = await projectsApi.update(project.id, { uiLanguage: hud.uiLanguage.value });
    setStatus('interface language: ' + project.uiLanguage);
  } catch (e) { hud.uiLanguage.value = project.uiLanguage || 'en'; setStatus('interface language not saved: ' + e.message); }
  projectToHud();
});
hud.cloudFallback.addEventListener('change', async () => {
  if (!project) return;
  try {
    project = await projectsApi.update(project.id, { cloudFallback: hud.cloudFallback.checked });
    setStatus(project.cloudFallback ? 'unclear clips go to the cloud transcriber, for contributors who consent to it' : 'transcription stays local');
  } catch (e) { setStatus('cloud setting not saved: ' + e.message); }
  projectToHud();
});
// The consent label follows the project: with the cloud fallback on it names the
// external transcriber. Consent given to the plain label does not cover that, so
// the box is unticked and has to be ticked again here.
// Switch the interface language: redraw what was already drawn in the old one.
// The status line keeps its text until the next message.
function setLang(lang) {
  if (lang === LANG) return;
  LANG = lang;
  applyHtmlStrings();
  shownHint = null; shownBands = null;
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

const markers = new Map();           // id -> { mesh, sound, record }
const markerGroup = new THREE.Group();
scene.add(markerGroup);
const audioLoader = new THREE.AudioLoader();
// Colour says when. A period's midpoint maps from amber (the project's earliest
// year) to blue (its latest); timeless clips are grey; clips older than
// OLD_AFTER_DAYS are desaturated. Layer is text in the operator's list, not a
// colour, because a visitor cannot read it.
const TIMELESS = new THREE.Color(0xb6bcc4);
let yearBounds = { min: NaN, max: NaN };
function markerColor(record) {
  const old = Date.parse(record.createdAt) < Date.now() - OLD_AFTER_DAYS * 86400e3;
  if (!record.period) return TIMELESS.clone().multiplyScalar(old ? 0.7 : 1);
  const a = yearOf(record.period.from, NaN), b = yearOf(record.period.to, NaN);
  const mid = Number.isFinite(a) && Number.isFinite(b) ? (a + b) / 2 : Number.isFinite(a) ? a : b;
  const span = yearBounds.max - yearBounds.min;
  const t = Number.isFinite(mid) && span > 0 ? THREE.MathUtils.clamp((mid - yearBounds.min) / span, 0, 1) : 0;
  return new THREE.Color().setHSL(0.08 + 0.52 * t, old ? 0.3 : 0.75, old ? 0.45 : 0.55);
}
function recolour(m) { const c = markerColor(m.record); m.mesh.material.color.copy(c); m.mesh.material.emissive.copy(c); }
const RING_GEO = new THREE.RingGeometry(MARKER_RADIUS * 1.5, MARKER_RADIUS * 1.8, 28);
const RING_MAT = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false });
// How far a marker may be and still draw in full: half the scene's diagonal,
// so a 6 m room and a 40 m courtyard both thin by distance.
function updateFullDistance() {
  const box = new THREE.Box3();
  for (const e of loaded.values()) if (e.model && e.group.visible && e.model.imageMode !== 'sphere') box.union(e.model.box.clone().applyMatrix4(e.group.matrixWorld));
  if (box.isEmpty()) box.set(new THREE.Vector3(-3, 0, -3), new THREE.Vector3(3, 3, 3));   // the default room
  fullDistance = Math.max(3, 0.5 * box.getSize(new THREE.Vector3()).length());
}

function addMarker(record) {
  if (markers.has(record.id)) return;
  const mesh = new THREE.Mesh(
    new THREE.SphereGeometry(MARKER_RADIUS, 20, 14),
    new THREE.MeshStandardMaterial({ color: markerColor(record), emissive: markerColor(record), emissiveIntensity: 0.35 }),
  );
  mesh.position.set(record.anchor.x, record.anchor.y, record.anchor.z);
  const isReply = !!record.parent && markers.has(record.parent);   // a reply whose parent is gone stands as a root
  if (isReply) {                                            // replies sit in a short column above their parent
    const n = [...markers.values()].filter((m) => m.record.parent === record.parent).length;
    mesh.position.y += 0.12 * (n + 1);
    mesh.userData.replyNo = n + 1;
  }
  mesh.userData.id = record.id;
  markerGroup.add(mesh);
  mesh.userData.reply = isReply;
  const ring = new THREE.Mesh(RING_GEO, RING_MAT);        // the "full" state: a sphere with a ring; abstracted markers are bare dots
  ring.visible = false; ring.raycast = () => {};
  mesh.add(ring); mesh.userData.ring = ring;
  const sound = new THREE.PositionalAudio(listener);
  sound.setRefDistance(0.4);
  sound.setRolloffFactor(2);
  mesh.add(sound);
  audioLoader.load(record.audioUrl, (buffer) => sound.setBuffer(buffer));
  markers.set(record.id, { mesh, sound, record, dist: Infinity });
  frameNo = 0;                                              // re-rank on the next frame rather than up to ten frames later
  updateCount();
  applyLayerFilter();
  renderList();
}
function removeMarker({ id }) {
  const m = markers.get(id);
  if (!m) return;
  if (id === playingId) stopAll('removed');                 // stopping the sound here clears its onEnded, so take the replay down through the usual path
  m.sound.isPlaying && m.sound.stop();
  markerGroup.remove(m.mesh);
  markers.delete(id);
  if (playingId === id) playingId = null;
  updateCount();
  renderList();
}
function clearMarkers() { for (const id of [...markers.keys()]) removeMarker({ id }); }
function updateCount() {
  hud.count.textContent = T(plural('html.count', markers.size), { n: markers.size });
  const o = project && [...hud.project.options].find((o) => o.value === project.id);   // keep the selector's count in step
  if (o) o.textContent = `${o.dataset.name} (${markers.size})${o.dataset.suffix || ''}`;
}

function applyLayerFilter() {
  for (const { mesh, record } of markers.values()) {
    const active = VISITOR || record.layer === hud.layer.value;   // layers are an operator's working view; a visitor sees every clip alike
    mesh.material.opacity = active ? 1 : 0.25;
    mesh.material.transparent = true;
    mesh.userData.baseScale = active ? 1 : 0.7;
    mesh.userData.layerActive = active;
    mesh.visible = inTime(record);
  }
  updateYearBounds();
}
hud.layer.addEventListener('change', () => { applyLayerFilter(); renderList(); });

// ---- time as a navigation axis -----------------------------------------------
// Every record may carry a period {from, to}. With "all periods" unticked the
// year slider is the viewer's position in time: clips whose period includes
// the year stay, clips outside it disappear, and clips with no period are
// timeless and always stay.
const yearOf = (v, d) => { const n = parseInt(String(v ?? ''), 10); return Number.isFinite(n) ? n : d; };
function inTime(record) {
  if (hud.timeAll.checked || !record.period) return true;
  const y = Number(hud.year.value);
  return yearOf(record.period.from, -Infinity) <= y && y <= yearOf(record.period.to, Infinity);
}
function updateYearBounds() {
  let min = Infinity, max = -Infinity;
  for (const { record } of markers.values()) {
    if (!record.period) continue;
    const a = yearOf(record.period.from, NaN), b = yearOf(record.period.to, NaN);
    if (Number.isFinite(a)) { min = Math.min(min, a); max = Math.max(max, a); }
    if (Number.isFinite(b)) { min = Math.min(min, b); max = Math.max(max, b); }
  }
  const has = Number.isFinite(min);
  hud.year.disabled = hud.timeAll.checked || !has;
  if (has) { hud.year.min = min; hud.year.max = max; if (Number(hud.year.value) < min || Number(hud.year.value) > max) hud.year.value = max; }
  if (`${min}-${max}` !== `${yearBounds.min}-${yearBounds.max}`) {        // the time scale moved: every colour is relative to it
    yearBounds = { min, max };
    for (const m of markers.values()) recolour(m);
  }
  renderBands();
  const vis = [...markers.values()].filter((m) => m.mesh.visible).length;
  if (hud.timeAll.checked) hud.yearLabel.textContent = has ? `${min}–${max}` : '';
  else {
    const y = Number(hud.year.value);
    const covering = distinctPeriods().filter(({ period }) => yearOf(period.from, -Infinity) <= y && y <= yearOf(period.to, Infinity)).map(({ period }) => periodLabelOf(period));
    hud.yearLabel.textContent = `${hud.year.value} · ${covering.length ? covering.join(', ') : T('html.betweenPeriods')} · ${vis}/${markers.size}`;
  }
}

// Period bands under the year slider: one bar per distinct period in the
// project, on the slider's scale and in the period's colour, so the viewer can
// see where the clips sit in time and when a year falls between periods.
const periodKey = (p) => `${p.from ?? ''}|${p.to ?? ''}|${p.label ?? ''}`;
const periodLabelOf = (p) => p.label || [p.from, p.to].filter(Boolean).join('–');
function distinctPeriods() {
  const seen = new Map();
  for (const { record } of markers.values()) {
    if (!record.period) continue;
    const k = periodKey(record.period), e = seen.get(k) || { period: record.period, n: 0 };
    e.n++; seen.set(k, e);
  }
  return [...seen.values()].sort((x, y) => yearOf(x.period.from, -Infinity) - yearOf(y.period.from, -Infinity));
}
let shownBands = null;
function renderBands() {
  const el = hud.periodBands, { min, max } = yearBounds, span = max - min;
  const periods = span > 0 ? distinctPeriods().slice(0, 12) : [];
  const key = `${min}-${max}:` + periods.map((p) => periodKey(p.period) + '#' + p.n).join(';');
  if (key === shownBands) return;
  shownBands = key;
  el.innerHTML = '';
  if (!periods.length) { el.hidden = true; return; }
  const lanes = [];                                       // overlapping periods stack in lanes instead of covering each other
  for (const { period, n } of periods) {
    const a = yearOf(period.from, min), b = yearOf(period.to, max);
    let lane = lanes.findIndex((end) => end <= a);
    if (lane < 0) { lane = lanes.length; lanes.push(0); }
    lanes[lane] = b;
    const s = document.createElement('span');
    s.style.left = `${((a - min) / span) * 100}%`;
    s.style.width = `${Math.max(((b - a) / span) * 100, 1)}%`;
    s.style.top = `${lane * 10}px`;
    s.style.background = '#' + markerColor({ period, createdAt: new Date().toISOString() }).getHexString();
    s.title = `${periodLabelOf(period)} · ${a}–${b} · ${T(plural('list.clips', n), { n })}`;
    s.textContent = periodLabelOf(period);
    el.appendChild(s);
  }
  el.style.height = `${lanes.length * 10}px`;
  el.hidden = false;
}
function applyTime() {
  for (const m of markers.values()) {
    m.mesh.visible = inTime(m.record);
    if (!m.mesh.visible && m.sound.isPlaying) { m.sound.stop(); if (playingId === m.record.id) stopAll(); }
  }
  updateYearBounds();
  renderList();
  if (!hud.timeAll.checked) say('status.yearView', { year: hud.year.value, n: [...markers.values()].filter((m) => m.mesh.visible).length, total: markers.size });
}
hud.timeAll.addEventListener('change', applyTime);
hud.year.addEventListener('input', applyTime);

// Markers keep a readable size on screen: bigger when far, smaller when close.
// In a crowded room only the nearest MAX_FULL within FULL_DISTANCE are drawn in
// full; the others become small faint dots (still there, still hoverable).
const tmpV = new THREE.Vector3(), tmpQ = new THREE.Quaternion();
const fullSet = new Set();
let frameNo = 0;
// Notes left on the same spot. Several notes about one thing land within a few centimetres of each other, and
// from where a person stands they are one dot: only the nearest could be aimed at (14 Dec 2026: two of five). So
// notes that sit closer together than BUNCH_DEG as seen from the viewer are drawn as a bunch, touching, which
// shows that there are several without a number. When the viewer aims at the bunch, comes near it, or plays one of
// them, the bunch opens into a ring facing the viewer with FAN_DEG between neighbours, wide enough to aim at each,
// and it closes FAN_CLOSE_MS after the attention leaves. Only where the marks are drawn changes; each note keeps
// the place it was left. Replies stay in their column above their parent and move with it.
const BUNCH_DEG = 3.5, BUNCH_STAY = 1.4, BUNCH_MAX_M = 0.3, FAN_DEG = 6, FAN_MAX_DEG = 14, FAN_CLOSE_MS = 1500, BUNCH_EASE = 10;   // STAY: a member leaves only at 1.4 times the distance at which it joined, so head sway does not regroup; MAX_M: notes further apart than this are on different things however far the viewer is; FAN_MAX: the ring's radius as seen, whatever the count
const bunches = new Map();                                // id of the oldest note in the bunch -> { ids, centre, open, since }
const _anchor = new THREE.Vector3(), _bx = new THREE.Vector3(), _by = new THREE.Vector3(), _bto = new THREE.Vector3(), _target = new THREE.Vector3();
let bunchClock = 0;
function groupBunches() {
  const roots = [...markers.values()].filter((m) => m.mesh.visible && !m.mesh.userData.reply).sort((a, b) => (a.record.createdAt < b.record.createdAt ? -1 : 1));
  const found = [];
  for (const m of roots) {
    _anchor.set(m.record.anchor.x, m.record.anchor.y, m.record.anchor.z);
    const reach = Math.min(BUNCH_MAX_M, Math.max(0.05, _anchor.distanceTo(tmpV) * Math.tan(THREE.MathUtils.degToRad(BUNCH_DEG))));
    const b = found.find((x) => x.seed.distanceTo(_anchor) < reach * (m.mesh.userData.bunch === x.ids[0] ? BUNCH_STAY : 1));
    if (b) { b.ids.push(m.record.id); b.sum.add(_anchor); } else found.push({ ids: [m.record.id], seed: _anchor.clone(), sum: _anchor.clone() });
  }
  const keep = new Set();
  for (const f of found) {
    for (const id of f.ids) markers.get(id).mesh.userData.bunch = f.ids.length > 1 ? f.ids[0] : null;
    if (f.ids.length < 2) continue;
    keep.add(f.ids[0]);
    const b = bunches.get(f.ids[0]) || { open: 0, since: 0 };
    b.ids = f.ids; b.centre = f.sum.multiplyScalar(1 / f.ids.length);
    bunches.set(f.ids[0], b);
  }
  for (const k of [...bunches.keys()]) if (!keep.has(k)) bunches.delete(k);
}
function layoutBunches(now) {
  const dt = bunchClock ? Math.min(0.1, (now - bunchClock) / 1000) : 0; bunchClock = now;
  const ease = 1 - Math.exp(-dt * BUNCH_EASE);
  _bx.set(1, 0, 0).applyQuaternion(tmpQ); _by.set(0, 1, 0).applyQuaternion(tmpQ);
  const sources = renderer.xr.isPresenting ? xrControllers : captured() ? [camera] : [];
  for (const b of bunches.values()) {
    const n = b.ids.length, d = Math.max(0.2, b.centre.distanceTo(tmpV));
    const r = THREE.MathUtils.clamp(0.012 * d, 0.02, 0.15), spread = 2 * Math.sin(Math.PI / n);
    const most = d * Math.tan(THREE.MathUtils.degToRad(FAN_MAX_DEG));
    const closed = Math.min(most, 0.95 * r * 2 / spread), wide = Math.min(most, Math.max(closed, d * Math.tan(THREE.MathUtils.degToRad(FAN_DEG)) / spread));
    // attention: one of them is aimed at, near or playing, or a ray points into the ring
    let attended = b.ids.some((id) => id === hoverId || id === nearId || id === playingId);
    for (const src of sources) {
      if (attended) break;
      aimRay(src); _bto.copy(b.centre).sub(raycaster.ray.origin);
      attended = _bto.angleTo(raycaster.ray.direction) < Math.atan(wide / d) + THREE.MathUtils.degToRad(3);
    }
    if (attended) b.since = now;
    const want = now - b.since < FAN_CLOSE_MS && b.since ? 1 : 0;
    b.open += (want - b.open) * ease;
    const R = closed + (wide - closed) * b.open;
    _bto.copy(tmpV).sub(b.centre).normalize();
    b.ids.forEach((id, i) => {
      const m = markers.get(id); if (!m) return;
      const a = Math.PI / 2 + (2 * Math.PI * i) / n;
      _target.copy(b.centre).addScaledVector(_bx, R * Math.cos(a)).addScaledVector(_by, R * Math.sin(a)).addScaledVector(_bto, 0.02 + 0.05 * b.open);
      _target.y += R + r * 0.5;   // the whole bunch stands above the spot, so on a flat top the lower marks are not sunk into the thing (14 Dec 2026)
      m.mesh.position.lerp(_target, ease || 1);
    });
  }
  for (const m of markers.values()) {
    const u = m.mesh.userData;
    if (u.reply) { const parent = markers.get(m.record.parent); if (parent) m.mesh.position.copy(parent.mesh.position).y += 0.12 * (u.replyNo || 1); }
    else if (!u.bunch || !m.mesh.visible) { _target.set(m.record.anchor.x, m.record.anchor.y, m.record.anchor.z); if (!m.mesh.visible || m.mesh.position.distanceToSquared(_target) < 1e-6) m.mesh.position.copy(_target); else m.mesh.position.lerp(_target, ease || 1); }   // alone again, or hidden by a filter: back to where it was left
  }
}
function scaleMarkers() {
  camera.getWorldPosition(tmpV);
  if (frameNo % 10 === 0) groupBunches();
  if (frameNo++ % 10 === 0) {                                               // re-rank every tenth frame
    const ranked = [];
    for (const m of markers.values()) if (m.mesh.visible) { m.dist = m.mesh.position.distanceTo(tmpV); ranked.push(m); }
    ranked.sort((a, b) => a.dist - b.dist);
    fullSet.clear();
    for (const m of ranked) { if (fullSet.size >= MAX_FULL || m.dist > fullDistance) break; fullSet.add(m.record.id); }
    const cutoff = Date.now() - OLD_AFTER_DAYS * 86400e3;
    for (const m of markers.values()) {
      const full = fullSet.has(m.record.id) || m.mesh.userData.playing || m.mesh.userData.hover || m.dist < PLAY_DISTANCE * 1.5;
      m.mesh.userData.full = full;
      const old = Date.parse(m.record.createdAt) < cutoff;
      m.mesh.material.opacity = (m.mesh.userData.layerActive === false ? 0.25 : full ? 1 : 0.35) * (old ? 0.8 : 1);
      if (!m.mesh.userData.playing && !m.mesh.userData.hover && !m.mesh.userData.near && !m.mesh.userData.bloomUntil) m.mesh.material.emissiveIntensity = old ? 0.2 : 0.35;
    }
  }
  const now = performance.now();
  camera.getWorldQuaternion(tmpQ);
  layoutBunches(now);
  for (const { mesh } of markers.values()) {
    const d = mesh.position.distanceTo(tmpV);
    const r = THREE.MathUtils.clamp(0.012 * d, 0.02, 0.15);              // world radius, ~0.7° of view
    const full = mesh.userData.full !== false;
    mesh.scale.setScalar((mesh.userData.baseScale ?? 1) * (mesh.userData.playing ? 1.3 : mesh.userData.hover ? 1.3 : full ? 1 : 0.35) * r / MARKER_RADIUS);
    const ring = mesh.userData.ring;
    if (ring) { ring.visible = full && mesh.visible; if (ring.visible) ring.quaternion.copy(tmpQ); }
    if (mesh.userData.reply) mesh.scale.multiplyScalar(0.75);
    if (mesh.userData.bloomUntil) {                                        // commit cue: swell and settle
      const left = (mesh.userData.bloomUntil - now) / BLOOM_MS;
      if (left <= 0) { delete mesh.userData.bloomUntil; if (!mesh.userData.playing && !mesh.userData.hover) mesh.material.emissiveIntensity = mesh.userData.near ? 0.6 : 0.35; }
      else mesh.scale.multiplyScalar(1 + 1.2 * Math.sin((1 - left) * Math.PI));
    }
  }
}

// The commit cue for a clip that was just saved: the marker blooms and a short
// two-note chime plays through the scene's audio context (the headset speakers in XR).
function bloom(id) {
  const m = markers.get(id);
  if (!m) return;
  m.mesh.userData.bloomUntil = performance.now() + BLOOM_MS;
  m.mesh.material.emissiveIntensity = 1.0;
  try {
    const ctx = listener.context;
    if (ctx.state === 'suspended') ctx.resume();
    const t = ctx.currentTime, g = ctx.createGain(), o = ctx.createOscillator();
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.1, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
    o.type = 'sine'; o.frequency.setValueAtTime(660, t); o.frequency.setValueAtTime(990, t + 0.09);
    o.connect(g); g.connect(ctx.destination); o.start(t); o.stop(t + 0.25);
  } catch {}
}

const LEAD_LEVEL = 0.012, LEAD_KEEP_S = 0.4;
const leadIns = new WeakMap();
/** Seconds of near-silence at the start of a decoded clip that playback may skip (0 when it starts within a second). */
function leadIn(buffer) {
  if (leadIns.has(buffer)) return leadIns.get(buffer);
  const d = buffer.getChannelData(0), win = Math.round(buffer.sampleRate * 0.05); let at = 0;
  for (let i = 0; i + win <= d.length; i += win) { let sum = 0; for (let k = i; k < i + win; k++) sum += d[k] * d[k]; if (Math.sqrt(sum / win) > LEAD_LEVEL) { at = i / buffer.sampleRate; break; } }
  const lead = at > 1 ? at - LEAD_KEEP_S : 0;
  leadIns.set(buffer, lead); return lead;
}
let playingId = null;
function stopAll(reason = 'other') {
  ghost.hide(); viewpoint.hide();
  if (playingId) log('play:stop', { id: playingId, reason });
  for (const other of markers.values()) {
    if (other.sound.isPlaying) other.sound.stop();
    other.mesh.userData.playing = false;
    other.mesh.material.emissiveIntensity = 0.35;
  }
  playingId = null;
  renderList();
}
function play(id) {
  const m = markers.get(id);
  if (!m) return;
  if (!m.sound.buffer) return say('status.audioLoading', {}, { hold: 1000 });
  if (recOpts.via === 'session' && noteRunning()) { releaseAt = performance.now(); endRecording('playback'); }   // the always-on note ends here, so the played clip is not recorded into it
  if (listener.context.state === 'suspended') listener.context.resume();
  if (playingId === id) { stopAll('click'); say('status.stopped'); return; }   // click the playing marker again to stop
  stopAll('other');
  m.sound.onEnded = () => { m.sound.isPlaying = false; ghost.hide(); viewpoint.hide(); if (playingId === id) { log('play:stop', { id, reason: 'ended' }); playingId = null; m.mesh.userData.playing = false; m.mesh.material.emissiveIntensity = 0.35; renderList(); } };
  // A clip can open with seconds of nothing (the microphone came up before the words did), and a listener takes
  // that for a clip that does not play. Start a little before the first sound.
  const lead = leadIn(m.sound.buffer);
  m.sound.offset = lead;
  m.sound.play();
  playingId = id;
  const drawViewpoint = m.record.poseSource === 'xr' && !!m.record.pose?.length;   // a headset viewpoint; a desktop trace is where the mouse pointed, not a gaze, and is not drawn
  log('play:start', { id, hands: !!m.record.hands, viewpoint: drawViewpoint });
  playStartedAt = performance.now() - lead * 1000;   // the hands and the viewpoint keep the clip's own clock
  if (m.record.hands) ghost.show(m.record.hands); else ghost.hide();
  if (drawViewpoint) viewpoint.show(m.record.pose); else viewpoint.hide();
  m.mesh.userData.playing = true;
  m.mesh.material.emissiveIntensity = 1.0;
  renderList();
  say(m.record.anchor.objectId ? 'status.playingOn' : 'status.playing', { desc: describeRecord(m.record), object: m.record.anchor.objectId });
}

// Erase asks twice everywhere: the first press (Delete at the crosshair, or ✕
// in the list) arms it and the list's ✕ turns into "erase?"; a second press
// within DELETE_ARM_MS erases. A visitor's mis-click removes nothing.
let armedDelete = null;   // { id, timer }
function armDelete(id, message) {
  if (!markers.has(id)) return;
  if (VISITOR) return say('status.eraseAtDesk');
  if (armedDelete?.id === id) { clearTimeout(armedDelete.timer); armedDelete = null; return deleteAnnotation(id); }
  if (armedDelete) clearTimeout(armedDelete.timer);
  armedDelete = { id, timer: setTimeout(() => { if (armedDelete?.id === id) { armedDelete = null; renderList(); } }, DELETE_ARM_MS) };
  renderList();
  setStatus(message);
}
async function deleteAnnotation(id) {
  if (!project || !markers.has(id)) return;
  if (armedDelete?.id === id) { clearTimeout(armedDelete.timer); armedDelete = null; }
  try {
    await annotationsApi.remove(project.id, id);   // server broadcasts annotation:deleted, which removes the marker
    removeMarker({ id });
    setStatus('deleted');
  } catch (e) { setStatus('delete failed: ' + e.message); }
}

// Hover: the marker under the crosshair (desktop) or either controller ray (XR)
// Closing thumb and finger moves the hand, and the ray with it: a mark that was aimed at steadily could lose the
// pinch to its neighbour in the last moment (14 Dec 2026). So each hand's ray has its own short memory: a mark it
// held for a quarter second keeps that hand's pinch for half a second after the ray slips off it. The memory is
// used only where a pinch cannot start a recording (hands, with the wrist microphone or the voice as the way to
// record); with controllers, or with the pinch as the way to record, the pinch acts on what the ray is on now.
const aimMemory = new Map();                            // controller -> { id, since, was: { id, until } }
function rememberAim(source, now) {
  let h = aimMemory.get(source); if (!h) aimMemory.set(source, h = { id: null, since: 0, was: null });
  const id = aimMarker(source);
  if (id !== h.id) { if (h.id && now - h.since > 250) h.was = { id: h.id, until: now + 500 }; h.id = id; h.since = now; }
  return id;
}
function pickForPinch(source) {
  const now = performance.now(), hit = aimMarker(source), h = aimMemory.get(source);
  if (!handsPresent() || recordMode() === 'pinch' || !h?.was) return hit;
  if (now < h.was.until && markers.has(h.was.id) && hit !== h.was.id && now - h.since < 250) return h.was.id;   // slipped off a held mark a moment ago, onto nothing or onto a neighbour
  return hit;
}
let hoverId = null;
function updateHover() {
  let id = null;
  if (renderer.xr.isPresenting) { const now = performance.now(); for (const c of xrControllers) { const hit = rememberAim(c, now); if (hit && !id) id = hit; } }
  else if (captured()) id = aimMarker(camera);
  if (id === hoverId) return;
  const prev = markers.get(hoverId);
  if (prev) { prev.mesh.userData.hover = false; prev.mesh.material.emissiveIntensity = prev.mesh.userData.playing ? 1.0 : 0.35; }
  hoverId = id;
  const cur = markers.get(id);
  if (cur) { cur.mesh.userData.hover = true; if (!cur.mesh.userData.playing) cur.mesh.material.emissiveIntensity = 1.0; }
  crosshair.classList.toggle('hover', !!id);
  markRow(id || nearId, !!id);
  refreshIdleStatus();
}

// Approach: the nearest visible marker within PLAY_DISTANCE is "near". It is
// lit and previewed in the status row (author, when, first words) so a visitor
// can read it before deciding to play. Playing takes a click or trigger; the
// autoplay toggle restores play-on-approach for guided walks.
let nearId = null;
function setNear(id) {
  if (id === nearId) return;
  const prev = markers.get(nearId);
  if (prev) { prev.mesh.userData.near = false; if (!prev.mesh.userData.playing && !prev.mesh.userData.hover && !prev.mesh.userData.bloomUntil) prev.mesh.material.emissiveIntensity = 0.35; }
  nearId = id;
  const cur = markers.get(id);
  if (cur) { cur.mesh.userData.near = true; if (!cur.mesh.userData.playing && !cur.mesh.userData.hover && !cur.mesh.userData.bloomUntil) cur.mesh.material.emissiveIntensity = 0.6; }
  if (!hoverId) markRow(id, false);
  refreshIdleStatus();
}

// What the status row shows when nothing explicit is being said: the hovered
// clip, else nothing while a clip plays, else the near clip, else blank.
function refreshIdleStatus() {
  if (noteRunning() || (starting && recOpts.via !== 'session')) return;
  const how = !renderer.xr.isPresenting ? 'click' : handsPresent() ? 'pinch' : 'trigger';          // the same line reads on the headset panel
  const cur = markers.get(hoverId);
  if (cur) return say(cur.record.id === playingId ? 'status.hoverStop' : 'status.hoverPlay', { desc: describeRecord(cur.record), press: () => T('status.press.' + how) }, { idle: true });
  if (playingId) return;
  const n = markers.get(nearId);
  if (n) return say('status.near', { desc: describeRecord(n.record), act: () => T('status.nearAct.' + how) }, { idle: true });
  setStatus('', { idle: true });
}

// The list and the scene point at each other: aiming at or standing near a
// marker marks its row and brings it into view; a row under the mouse lights
// its marker; clicking a name turns the desktop camera to the marker.
let hotId = null;
function markRow(id, scroll) {
  const ul = hud.annList;
  hotId = id || null;
  for (const li of ul.querySelectorAll('li.hot')) if (li.dataset.id !== id) li.classList.remove('hot');
  if (!id) return;
  const li = ul.querySelector(`li[data-id="${id}"]`);
  if (!li) return;
  li.classList.add('hot');
  if (scroll && !ul.matches(':hover')) li.scrollIntoView({ block: 'nearest' });
}
let focusId = new URLSearchParams(location.search).get('focus'), assetsReady = false;
function focusMarker(id) {
  const m = markers.get(id);
  if (!m || renderer.xr.isPresenting) return;
  const a = new THREE.Vector3(m.record.anchor.x, m.record.anchor.y, m.record.anchor.z);   // where the note was left; in a bunch the mark is drawn a little off it
  const toCentre = new THREE.Vector3(-a.x, 0, -a.z); if (toCentre.lengthSq() < 1e-4) toCentre.set(0, 0, 1); toCentre.normalize();
  camera.position.set(a.x + toCentre.x * 1.0, 1.6, a.z + toCentre.z * 1.0);   // within approach distance, so the status previews this clip
  camera.lookAt(a); camera.updateMatrixWorld(true);
  bloom(id);
  markRow(id, true);
}

// HUD list of annotations in the current project
function renderList() {
  const ul = hud.annList;
  ul.innerHTML = '';
  // newest first; replies directly under their parent, oldest reply first
  const all = [...markers.values()].filter((m) => m.mesh.visible).map((m) => m.record);
  const byParent = new Map();
  for (const r of all) if (r.parent) byParent.set(r.parent, [...(byParent.get(r.parent) || []), r]);
  const roots = all.filter((r) => !r.parent || !markers.has(r.parent)).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  const items = [];
  for (const r of roots) { items.push(r); for (const c of (byParent.get(r.id) || []).sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))) items.push(c); }
  for (const record of items) {
    const li = document.createElement('li');
    li.className = (record.id === playingId ? 'playing ' : '') + (VISITOR || record.layer === hud.layer.value ? '' : 'dim ') + (record.id === hotId ? 'hot ' : '') + (record.parent && markers.has(record.parent) ? 'reply' : '');
    li.dataset.id = record.id;
    const tr = record.transcription || {};
    const unclear = tr.unclear || unclearReason(record.transcript);         // stored as unclear, or an older transcript the guard now catches
    const text = record.transcript && !unclear ? `<div class="text">${esc(record.transcript)}</div>`
      : tr.status === 'pending' ? `<div class="text pending">${esc(T('list.transcribing'))}</div>`
      : tr.status === 'failed' ? `<div class="text failed" title="${esc(tr.error || '')}">${esc(T('list.failed'))} <button class="retry">retry</button></div>`
      : unclear ? `<div class="text pending" title="${esc(tr.raw || record.transcript || '')}">(${esc(T(['repetition', 'silence'].includes(unclear) ? 'list.unclear.' + unclear : 'list.unclear'))})</div>`
      : tr.status === 'done' ? `<div class="text pending">${esc(T('list.noSpeech'))}</div>` : '';
    const periodLabel = record.period ? (record.period.label || [record.period.from, record.period.to].filter(Boolean).join('–')) : '';
    const cloud = cloudBadge(tr, LANG);
    const badges = (cloud ? `<span class="badge cloud" title="${esc(cloud.title)}">${esc(cloud.text)}</span>` : '') + (record.hands ? `<span class="badge" title="${esc(describeHands(record.hands, LANG))}">✋</span>` : '') + (record.replies ? `<span class="badge" title="${esc(T('list.replies'))}">↩ ${record.replies}</span>` : '') + (periodLabel ? `<span class="period" title="${esc(T('list.period'))}">${esc(periodLabel)}</span>` : '');
    const prompt = record.prompt ? `<div class="prompt">${esc(T('list.prompt', { prompt: record.prompt }))}</div>` : '';
    // the project or clip forced one language and the model heard another: say so, offer the other decoder
    const mismatch = tr.status === 'done' && tr.heard && tr.language && tr.heard !== tr.language;
    const heard = langName(tr.heard, LANG), set = langName(tr.language, LANG);
    const note = mismatch ? `<div class="note" title="${esc(T('list.soundsLikeTitle', { lang: set, heard }))}">${esc(T('list.soundsLike', { heard, lang: set }))}${VISITOR ? '' : ` <button class="asHeard">transcribe as ${esc(langName(tr.heard))}</button>`}</div>` : '';
    const armed = armedDelete?.id === record.id;
    const when = whenOf(record);
    const sw = markers.get(record.id)?.mesh.material.color.getStyle() || '#888';
    const photos = linksOf(record);
    li.innerHTML = `<button class="play" title="${esc(T('list.play'))}">${record.id === playingId ? '■' : '▶'}</button><span class="sw" style="background:${sw}" title="${esc(when)}"></span><span class="who" title="${esc(T('list.turnTo'))}">${esc(record.author)}</span><span class="meta" title="${esc([when, record.anchor.objectId ? T('list.onObject', { object: record.anchor.objectId }) : ''].filter(Boolean).join(' · '))}">${record.layer !== 'default' ? esc(record.layer) + ' · ' : ''}${record.period ? '' : esc(when) + ' · '}${fmtDur(record.durationMs)}${photos ? ' · ' + photos : ''}</span>${badges}<button class="del${armed ? ' armed' : ''}" title="${armed ? 'click again to erase' : 'erase (asks twice)'}">${armed ? 'erase?' : '✕'}</button>${prompt}${text}${note}`;
    li.querySelector('.play').addEventListener('click', () => play(record.id));
    li.querySelector('.who').addEventListener('click', () => focusMarker(record.id));
    li.querySelector('.del').addEventListener('click', () => armDelete(record.id, 'click ✕ again to erase this clip'));
    li.querySelector('.retry')?.addEventListener('click', () => annotationsApi.transcribe(project.id, record.id).catch((e) => setStatus('retry failed: ' + e.message)));
    li.querySelector('.asHeard')?.addEventListener('click', () => annotationsApi.transcribe(project.id, record.id, { language: tr.heard }).then(() => setStatus('transcribing again as ' + langName(tr.heard))).catch((e) => setStatus('retry failed: ' + e.message)));
    li.addEventListener('mouseenter', () => { const m = markers.get(record.id); if (m) m.mesh.material.emissiveIntensity = 0.9; });
    li.addEventListener('mouseleave', () => { const m = markers.get(record.id); if (m && !m.mesh.userData.playing) m.mesh.material.emissiveIntensity = 0.35; });
    ul.appendChild(li);
  }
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
recorder.onstart = (stream) => { attachLevel(stream); if (micState !== 'ready') { log('mic:ready', { via: micState === 'ended' ? 'reacquired' : 'first clip' }); micState = 'ready'; } };
// The browser ended the microphone track (headset asleep, device unplugged). A clip in flight is
// closed by the loop's track-ended check; the next clip, or the hands reconnecting, asks again.
recorder.onended = () => { micState = 'ended'; log('mic:ended', { recording: !!anchorSource }); if (!anchorSource) say('status.micEnded', {}, { hold: 3000 }); };
const cursor = new THREE.Mesh(new THREE.SphereGeometry(MARKER_RADIUS * 1.2, 16, 12), new THREE.MeshBasicMaterial({ color: 0xff3333, wireframe: true }));
cursor.visible = false;
scene.add(cursor);
let anchorSource = null;             // Object3D whose aim decides the anchor while recording
let starting = null;                 // source whose recording is still waiting on the microphone
let releasedEarly = false;           // trigger/button let go before the microphone was ready
let recOpts = {};                    // { parent } for a reply
// The always-on recording (see sessionCapture): its state, and what counts as a recording to the rest of the page.
const VOICE_STOP_LEVEL = 0.06;   // VOICE_STOP, which is declared further down with the voice-start rule
const sess = { spokeAt: 0, above: 0, quiet: 0, silent: 0, voiced: 0, low: 0, last: 0, hands: false, retryAt: 0, floor: 0, floorAt: 0, winAt: 0, winMin: 0, winMax: 0, heard: false, hold: false, vStop: VOICE_STOP_LEVEL };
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
const _dwDir = new THREE.Vector3();
function dwellStart(aim) {
  dwell.things.clear(); dwell.lead = aim?.objectId; dwell.lastDir = null; dwell.lastAt = 0; dwell.cand = null;
  if (aim?.objectId) dwell.things.set(aim.objectId, { score: DWELL_HEAD_START_S, points: [aim.point.clone()] });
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
    if (aim.objectId === dwell.lead) { dwell.cand = null; const th = dwell.things.get(dwell.lead); if (th && th.points.length < 600) th.points.push(aim.point.clone()); return false; }
    if (dwell.cand?.id !== aim.objectId) dwell.cand = { id: aim.objectId, since: now, points: [] };
    dwell.cand.points.push(aim.point.clone());
    if (now - dwell.cand.since < DWELL_SETTLE_S * 1000) return false;
    dwell.things.clear(); dwell.things.set(aim.objectId, { score: DWELL_HEAD_START_S, points: dwell.cand.points }); dwell.lead = aim.objectId; dwell.cand = null;
    return true;
  }
  let th = dwell.things.get(aim.objectId); if (!th) dwell.things.set(aim.objectId, th = { score: 0, points: [] });
  th.score += dt * (lvl >= (recOpts.via === 'session' ? sess.vStop : VOICE_STOP) ? 1 : DWELL_SILENT_WEIGHT);
  if (th.points.length < 600) th.points.push(aim.point.clone()); else th.points[Math.floor(Math.random() * 600)].copy(aim.point);   // a long clip: keep a sample of the whole of it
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
  return { point: best.clone(), objectId: dwell.lead, scores: Object.fromEntries([...dwell.things].map(([k, v]) => [k, +v.score.toFixed(1)])) };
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
  const via = opts.voice ? 'voice' : opts.parent ? 'reply' : source === camera ? (opts.via || 'key') : handsPresent() ? 'pinch' : 'trigger';
  if (!project) { log('record:blocked', { reason: 'no project', via }); return say('status.noProject'); }
  if (!hud.author.value.trim()) { log('record:blocked', { reason: 'no name', via }); return say('status.noName'); }
  if (!hud.consent.checked) { log('record:blocked', { reason: 'no consent', via }); return say('status.noConsent'); }
  if ('speechSynthesis' in window && opts.via !== 'session') speechSynthesis.cancel();   // never record over our own voice
  starting = source; releasedEarly = false; recOpts = { ...opts, projectId: project.id, via, author: hud.author.value.trim() };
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
  cursor.visible = !opts.parent && !silent;
  if (!silent) { hud.rec.classList.add('on'); crosshair.classList.add('rec'); }
  const q = currentQuestion();
  recPeak = 0;
  if (headNote(via)) dwellStart(opts.anchor);
  if (silent) return;
  recStatusBase = opts.parent ? T('status.recordingReply') : opts.via === 'mic' ? (opts.anchor?.objectId ? T('status.talkingAbout', { object: opts.anchor.objectId }) : T('status.talking')) : q ? T('status.recordingAnswer', { n: qIndex + 1 }) : VISITOR ? T('status.recording') : T('status.recordingLayer', { layer: hud.layer.value });
  recSecs = -1;
  say('status.recTimer', { base: recStatusBase, secs: 0 });
  if (releasedEarly) endRecording();  // the first press on a cold mic: honour the release that already happened
}

// Release of the button/trigger that started a recording. Safe to call while the mic is still warming up.
function releaseRecording(source) {
  if (starting === source) { releasedEarly = true; releaseAt = performance.now(); return; }
  if (recorder.isRecording && anchorSource === source) { releaseAt = performance.now(); endRecording('release'); }
}

// Reset the recording UI when the microphone stops on its own (track ended,
// device unplugged) or when the clip cannot be kept.
function resetRecordingUi() {
  voiceArmed = false;                                         // whatever ended this clip, wait for a pause before speech can start another
  clearInterval(pose.timer); pose.timer = null;
  handTrace.reset();
  cursor.visible = false; anchorSource = null; recOpts = {};
  hud.rec.classList.remove('on'); crosshair.classList.remove('rec');
}

// A provisional marker goes into the scene at release, before the clip is
// encoded or uploaded, so the mark lands where the user is still looking.
const pendingMarkers = new Set();
function placeProvisional(anchor) {
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(MARKER_RADIUS, 12, 8), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5, wireframe: true }));
  mesh.position.copy(anchor);
  scene.add(mesh); pendingMarkers.add(mesh);
  lastPlacementMs = Math.round(performance.now() - releaseAt);
  return mesh;
}
function clearProvisional(mesh) { scene.remove(mesh); pendingMarkers.delete(mesh); }

async function endRecording(reason = 'release') {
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
  const { point: anchor, objectId } = parentRec
    ? { point: new THREE.Vector3(parentRec.anchor.x, parentRec.anchor.y, parentRec.anchor.z), objectId: parentRec.anchor.objectId }
    : (headNote(opts.via) && dwellAnchor()) || opts.anchor || aimPoint(anchorSource);   // the wrist microphone: the thing the head rested on while the person spoke
  const provisional = placeProvisional(anchor);
  anchorSource = null; saving = true;                        // from here the clip is ending on purpose: the loop's "track ended" check and voice start both stand down until it is saved
  const samples = poseStop();
  const hands = handTrace.stop();
  const peak = recPeak;                                      // the always-on recording starts again at once, and that resets recPeak
  const clip = await recorder.stop();
  resetRecordingUi();
  log('record:end', { reason, source: opts.via, durationMs: heldMs, hands: handsSummary(hands), about: headNote(opts.via) && !parentRec ? { object: objectId, first: opts.anchor?.objectId, rested: dwellAnchor()?.scores } : undefined });
  if (!clip) { clearProvisional(provisional); saving = false; log('record:discarded', { reason: 'too short', source: opts.via, durationMs: heldMs }); return setStatus(''); }   // quietly: a slipped pinch is not worth a message (the wearer, 21 Oct)
  // Raising the wrist and lowering it again without a word left an empty note on the object (14 Dec 2026). The wrist
  // microphone starts by where the hand is, not by a held button, so silence there means nothing was meant. Only a
  // clip with no sound at all goes: quiet speech is kept and reported, as on every other way of recording.
  if (opts.via === 'mic' && !parentRec && levelNode && peak < SILENT_PEAK) { clearProvisional(provisional); saving = false; log('record:discarded', { reason: 'silent', source: opts.via, durationMs: heldMs }); return say('status.nothingHeard', {}, { hold: 2500 }); }
  say('status.saving');
  const q = currentQuestion();
  try {
    const rec = await annotationsApi.create({
      project: project.id, ...clip, anchor, objectId, author: opts.author || hud.author.value.trim(), layer: hud.layer.value, consent: true,
      parent: parentRec?.id, pose: samples, poseSource: pose.source, hands,
      cloudConsent: ls.get('glossy.consent', '0') === 'cloud' && cloudOn(),   // the server also checks the project
      prompt: q?.text, mode: q ? 'interview' : 'walk',
    });
    clearProvisional(provisional);
    const quiet = levelNode && peak < QUIET_PEAK;                 // the level meter never moved: likely the wrong input or a muted microphone
    const saved = parentRec ? T('status.savedReply', { author: parentRec.author })
      : T(objectId ? (hands ? 'status.savedOnWith' : 'status.savedOn') : hands ? 'status.savedWith' : 'status.saved', { dur: fmtDur(clip.durationMs), object: objectId });
    setStatus(quiet ? T('status.savedQuiet', { saved }) : saved, { hold: quiet ? 5000 : headNote(opts.via) ? 4000 : 2000 });   // the wrist microphone's line is read after the hand comes down
    log('record:saved', { id: rec.id, source: opts.via, durationMs: clip.durationMs, placementMs: lastPlacementMs, quiet: !!quiet, objectId, hands: handsSummary(rec.hands), reply: !!parentRec, question: q ? qIndex : undefined });
    if (headNote(opts.via)) learned.note = true;
    addMarker(rec);                  // local echo; server broadcast is deduped by id (the parent's reply count arrives as annotation:updated)
    bloom(rec.id);
    if (q) stepQuestion(1);
  } catch (e) {
    clearProvisional(provisional);
    log('record:discarded', { reason: 'save failed', source: opts.via, error: e.message });
    say('status.saveFailed', { error: e.message });
  }
  saving = false;
}

// ---- aiming ----------------------------------------------------------------
// Where does a controller (or the desktop camera) point? Prefer a hit on an
// asset or the default room; fall back to a point a fixed distance ahead.

const raycaster = new THREE.Raycaster();
raycaster.params.Points.threshold = 0.03;
raycaster.far = 30;
const tmpMat = new THREE.Matrix4();
const FALLBACK_AHEAD = { controller: 0.08, camera: 0.6 };

function aimRay(source) {
  tmpMat.identity().extractRotation(source.matrixWorld);
  raycaster.ray.origin.setFromMatrixPosition(source.matrixWorld);
  raycaster.ray.direction.set(0, 0, -1).applyMatrix4(tmpMat);
}
const PICK_CONE = THREE.MathUtils.degToRad(4), PICK_KEEP = THREE.MathUtils.degToRad(7), PICK_SWITCH = THREE.MathUtils.degToRad(1.5), PICK_FAR = 8;
const aimKept = new Map();   // per ray source: the mark it last chose
const _toM = new THREE.Vector3();
function aimMarker(source) {
  aimRay(source);
  const hit = raycaster.intersectObjects(markerGroup.children, false).find((h) => h.object.visible);   // hidden by the time filter: not a target
  const keep = (id) => { if (id) aimKept.set(source, id); else aimKept.delete(source); return id; };
  if (hit) return keep(hit.object.userData.id);
  // No exact hit: a mark is a pea at arm's length and a hand ray jitters more than that. Take the
  // nearest visible mark within a 4° cone of the ray (an angle, so the tolerance grows with distance).
  // A mark that is already chosen stays chosen until the ray is well away from it (15 Dec 2026: at 2.5 m a hand's
  // wobble crossed the edge of the 4° cone, so the label came and went and a pinch often found nothing). It holds
  // out to PICK_KEEP, and another mark takes over only when it is clearly nearer the ray, by PICK_SWITCH.
  const kept = aimKept.get(source);
  let best = null, bestAng = PICK_CONE, keptAng = Infinity, keptMark = null;
  for (const m of markerGroup.children) {
    if (!m.visible) continue;
    _toM.copy(m.position).sub(raycaster.ray.origin);
    const d = _toM.length(); if (d > PICK_FAR || d < 0.2) continue;
    const ang = Math.acos(THREE.MathUtils.clamp(_toM.divideScalar(d).dot(raycaster.ray.direction), -1, 1));
    if (m.userData.id === kept) { keptAng = ang; keptMark = m; }
    if (ang < bestAng) { bestAng = ang; best = m; }
  }
  if (keptMark && keptAng < PICK_KEEP && (!best || best === keptMark || bestAng > keptAng - PICK_SWITCH)) best = keptMark;
  return keep(best?.userData.id || null);
}
function aimPoint(source) {
  aimRay(source);
  const targets = [];
  for (const e of loaded.values()) {
    if (!e.model || !e.group.visible || e.model.kind === 'splat') continue;
    if (e.model.kind === 'points' && e.model.count > 3_000_000) continue;   // brute-force raycast on huge clouds stalls the frame
    targets.push(e.model.object);
  }
  if (room.visible) targets.push(room);
  let hit = targets.length ? raycaster.intersectObjects(targets, true).find((h) => h.object.type !== 'GridHelper') || null : null;
  // Gaussian splats: our own cone test against sampled centres; keep whichever hit is nearest
  for (const e of loaded.values()) {
    if (!e.model?.hitTest || !e.group.visible) continue;
    const p = e.model.hitTest(raycaster.ray);
    if (!p) continue;
    const d = p.distanceTo(raycaster.ray.origin);
    if (!hit || d < hit.distance) hit = { point: p, object: e.model.object, distance: d };
  }
  if (hit) {
    // name the thing that was hit: the mesh's own name, unless it is a generic
    // exporter name (mesh_0, Object_12, node3…), in which case the asset's name
    let o = hit.object, name = o.name;
    while (!name && o.parent && o.parent !== scene) { o = o.parent; name = o.name; }
    if (!name || /^(mesh|object|node|group|geometry|default|scene)[_\-]?\d*$/i.test(name)) {
      let g = hit.object; while (g && g.parent !== assetsRoot) g = g.parent;
      if (g?.name) name = g.name.replace(/\.[^.]+$/, '');                 // asset file name without extension
    }
    return { point: hit.point.clone(), objectId: name || undefined };
  }
  const ahead = source === camera ? FALLBACK_AHEAD.camera : FALLBACK_AHEAD.controller;
  return { point: raycaster.ray.at(ahead, new THREE.Vector3()), objectId: undefined };
}

// ---- XR controllers --------------------------------------------------------

const controllerModelFactory = new XRControllerModelFactory();
const xrControllers = [];
for (let i = 0; i < 2; i++) {
  const ctrl = renderer.xr.getController(i);
  xrControllers.push(ctrl);
  ctrl.add(new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -1)]),
    new THREE.LineBasicMaterial({ color: 0x88ccff, transparent: true, opacity: 0.5 }),
  ));
  ctrl.addEventListener('selectstart', () => {
    if (aimChat(ctrl)) return toggleMessage();              // a pinch on the chat panel talks to the laptop
    if (xrHands.left === ctrl || ctrl.userData.handedness === 'left') return toggleMessage();   // hands: the left pinch talks, anywhere; the right pinch selects or records (the wearer, 21 Oct: aiming at the box was hard)
    const hit = pickForPinch(ctrl);
    if (hit) play(hit); else if (!handsPresent() || recordMode() === 'pinch') beginRecording(ctrl);   // with hands, the pinch records only when that is the chosen way
  });
  ctrl.addEventListener('connected', (e) => { ctrl.userData.handedness = e.data?.handedness; });
  ctrl.addEventListener('selectend', () => releaseRecording(ctrl));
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
  hand.addEventListener('connected', (e) => { if (e.data?.hand) xrHands[e.data.handedness] = hand; if (e.data?.hand && renderer.xr.isPresenting) readyMic(); });   // with hands there is no trigger: voice start needs the microphone open
  hand.addEventListener('disconnected', (e) => { for (const k of Object.keys(xrHands)) if (xrHands[k] === hand) delete xrHands[k]; });
  rig.add(hand);
}
const handsPresent = () => Object.keys(xrHands).length > 0;
// Microgestures (Quest Browser, oculus-hand profile): the thumb swiping along the side of the index
// finger, or tapping it, arrives as extra gamepad buttons 5–9 on the hand's input source. Confirmed on
// a Quest 2 on 21 Oct 2026. The hand chosen under Settings ("Thumb moves me", left by default) moves
// the person: forward and back swipes step a metre along the gaze, left and right swipes turn 30°;
// each move is a short glide, not a cut, and nothing is drawn or armed first. The other hand's
// gestures are logged and shown, nothing more, until the right hand has a job.
// A spoken message to the laptop: recorded with the clip recorder but kept out
// of the annotations, posted as audio, transcribed by the server, shown on the
// chat panel. While one records, clips stand down (no voice start, no pinch).
let messaging = null, msgQuiet = 0;
const MSG_STOP_MS = 1500, MSG_MIN_MS = 700;
function onChat(m) {
  if (m.session && m.session !== log.session) return;          // for another page
  const i = chatPanel.messages.findIndex((x) => x.id === m.id);
  if (i >= 0) chatPanel.messages[i] = { ...chatPanel.messages[i], ...m }; else chatPanel.messages.push(m);
  if (chatPanel.messages.length > 40) chatPanel.messages.splice(0, chatPanel.messages.length - 40);
  if (m.role === 'operator') { log('chat:received', { id: m.id }); say('status.chatReceived', {}, { hold: 2500 }); }
}
async function beginMessage() {
  // The always-on recording gives the microphone up for a message. A note that is running is ended and saved first;
  // sess.hold keeps a fresh listening clip from taking the microphone while that save is on its way.
  sess.hold = true;
  try {
    if (recOpts.via === 'session' && noteRunning()) { releaseAt = performance.now(); await endRecording('message'); }
    if (listening()) await dropListening();
  } finally { sess.hold = false; }
  if (messaging || recorder.isRecording || starting) return;
  messaging = { startedAt: performance.now() }; msgQuiet = 0;
  try { await recorder.start(); } catch (e) { messaging = null; say('status.micBlockedShort', { error: e.message }, { hold: 3000 }); return; }
  if (!messaging) { recorder.stop(); return; }                 // ended before the mic was ready
  messaging.startedAt = performance.now();
  recStatusBase = T('status.listening'); recSecs = -1;
  setStatus(recStatusBase);
  log('chat:listen');
}
async function endMessage() {
  if (!messaging) return;
  const started = messaging.startedAt; messaging = null;
  const clip = await recorder.stop();
  if (!clip) { say('status.nothingHeard', {}, { hold: 2000 }); return; }
  const local = { id: 'local-' + Date.now(), role: 'visitor', text: '', status: 'pending', mine: true };
  chatPanel.messages.push(local);
  say('status.sent', {}, { hold: 1500 });
  try {
    const row = await chatApi.sendAudio(project.id, clip.blob, { session: log.session });
    Object.assign(local, row, { mine: true });
    log('chat:sent', { id: row.id, ms: clip.durationMs });
  } catch (e) { local.status = 'failed'; say('status.messageFailed', { error: e.message }, { hold: 3000 }); }
}
const toggleMessage = () => (messaging ? endMessage() : beginMessage());
function updateMessage(now) {
  if (!messaging || !recorder.isRecording || !levelNode) return;
  const lvl = measureLevel();
  if (lvl < VOICE_STOP) { if (!msgQuiet) msgQuiet = now; else if (now - msgQuiet > MSG_STOP_MS && now - messaging.startedAt > MSG_MIN_MS) endMessage(); }
  else msgQuiet = 0;
}
function aimChat(source) {
  if (!chatPanel.mesh.visible) return false;
  aimRay(source);
  return raycaster.intersectObject(chatPanel.mesh, false).length > 0;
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
  scene.add(g);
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
    if (renderer.xr.isPresenting && recordMode() === 'mic' && !recorder.isRecording && !starting && !saving && !messaging && wristMic.armed && wristMic.seen
      && wristMic.lastD < MIC_LOST_START_M && wristMic.lastAtFace && wristMic.rising && wristMic.seen - wristMic.rising < 600) {
      if (now - wristMic.seen < MIC_LOST_START_MS) return;
      wristMic.near = wristMic.rising = wristMic.seen = 0; wristMic.ref = null; wristMic.unseenStart = true;
      const aim = aimPoint(camera); beginRecording(camera, { via: 'mic', anchor: aim }); log('record:start-unseen', { d: +wristMic.lastD.toFixed(3) });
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
  if (!recorder.isRecording && !starting) {
    wristMic.far = wristMic.farFrames = 0;
    // "closer" is for a microphone that stopped short of the mouth. A left hand held in view for a thumb slide, or
    // seen from above with the head down, is also within NEAR of the mouth, and the line stayed up at rest (14 Dec
    // 2026). So it shows while the hand is coming up (the distance fell 3 cm in a quarter second, good for 1.5 s),
    // and it stays for as long as the hand is held at face height, which a hand at rest or at work is not.
    if (!wristMic.ref || now - wristMic.ref.t > 250) { if (wristMic.ref && wristMic.ref.d - d > 0.03) wristMic.rising = now; wristMic.ref = { d, t: now }; }
    const rising = wristMic.rising && now - wristMic.rising < 1500, atFace = _palmPos.y > _mouth.y - MIC_FACE_DROP_M;
    if (d < MIC_NEAR_M && d >= MIC_ON_M && wristMic.armed && !messaging && (rising || atFace)) say('status.closer', {}, { idle: true });
    else if (statusLine?.key === 'status.closer') { setStatus(''); refreshIdleStatus(); }
    if (d < MIC_ON_M && wristMic.armed) { if (!wristMic.near) wristMic.near = now; else if (now - wristMic.near > MIC_DWELL_MS) { wristMic.near = wristMic.rising = wristMic.seen = 0; wristMic.unseenStart = false; const aim = aimPoint(camera); beginRecording(camera, { via: 'mic', anchor: aim }); setStatus(aim.objectId ? T('status.talkingAbout', { object: aim.objectId }) : T('status.talking')); } }
    else wristMic.near = 0;
  } else if (recOpts.via === 'mic') {
    if (d > MIC_OFF_M) { wristMic.farFrames = (wristMic.farFrames || 0) + 1; if (!wristMic.far) wristMic.far = now; else if (now - wristMic.far > MIC_RELEASE_MS) { wristMic.far = 0; releaseAt = now; endRecording('release'); } }
    else wristMic.far = wristMic.farFrames = 0;
  }
}

// Controllers: the thumbsticks move you the way every headset app does. Left stick glides you on the
// floor relative to where you look (1.2 m/s, walls stop you, the floor is followed); right stick
// snap-turns 30° per flick. This is the known-good fallback while hand locomotion stays a research thread.
const STICK_SPEED = 1.2, STICK_DEAD = 0.15, SNAP_ON = 0.7, SNAP_OFF = 0.3;
const stick = { snapArmed: true, movingSince: 0, lastLog: 0 };
const _sv = new THREE.Vector3(), _sr = new THREE.Vector3();
function updateSticks(dt, now) {
  const session = renderer.xr.getSession(); if (!session) return;
  let lx = 0, ly = 0, rx = 0;
  for (const src of session.inputSources) {
    if (src.hand || !src.gamepad || src.gamepad.axes.length < 4) continue;
    const [, , x, y] = src.gamepad.axes;                                          // xr-standard: 2,3 = thumbstick
    if (src.handedness === 'left') { lx = x; ly = y; } else if (src.handedness === 'right') rx = x;
  }
  // right stick: snap turn on a flick past SNAP_ON, re-armed when it comes back under SNAP_OFF
  if (stick.snapArmed && Math.abs(rx) > SNAP_ON) { stick.snapArmed = false; turnRig(rx < 0 ? TURN_DEG : -TURN_DEG); }
  else if (!stick.snapArmed && Math.abs(rx) < SNAP_OFF) stick.snapArmed = true;
  // left stick: glide, head-relative
  const mag = Math.hypot(lx, ly);
  if (mag < STICK_DEAD) { if (stick.movingSince) { log('move', { kind: 'stick', ms: Math.round(now - stick.movingSince) }); stick.movingSince = 0; } return; }
  if (!stick.movingSince) stick.movingSince = now;
  headWorld();
  _sr.set(-_fwd.z, 0, _fwd.x);                                                    // right of the gaze on the floor
  _sv.copy(_fwd).multiplyScalar(-ly).addScaledVector(_sr, lx).multiplyScalar(STICK_SPEED * Math.min(1, mag) * dt / Math.max(mag, 1e-6));
  const targets = collidables();
  if (targets.length && _sv.lengthSq() > 0) {
    walkRay.set(_probe.set(_head.x, rig.position.y + 1.0, _head.z), _sv.clone().normalize()); walkRay.far = _sv.length() + BODY_RADIUS;
    const hit = walkRay.intersectObjects(targets, true).find((h) => h.object.type !== 'GridHelper');
    if (hit) return;
    _sr.copy(_sv).normalize().multiplyScalar(BODY_RADIUS * 0.7);
    if (lowObstacleAhead(_head.x + _sv.x + _sr.x, _head.z + _sv.z + _sr.z, rig.position.y)) return;
  }
  rig.position.add(_sv);
  const floor = floorBelow(_probe.set(_head.x + _sv.x, rig.position.y + EYE_HEIGHT, _head.z + _sv.z));
  if (floor !== null) rig.position.y += (floor - rig.position.y) * Math.min(1, dt * 10);
}

const STEP_M = 1.0, TURN_DEG = 30, GLIDE_MS = 220;
let glide = null;
const _head = new THREE.Vector3(), _fwd = new THREE.Vector3(), _probe = new THREE.Vector3();
function headWorld() {
  // Inside an XR frame the XR camera's local pose (reference space = rig space) is fresh but its world
  // matrix is not yet composed with the rig, so getWorldDirection there ignores any turn we made:
  // compose by hand. Measured 21 Oct: every move after a turn kept the old heading ("moving sideways").
  const cam = renderer.xr.isPresenting ? renderer.xr.getCamera() : camera;
  _head.copy(cam.position).applyQuaternion(rig.quaternion).add(rig.position);
  _fwd.set(0, 0, -1).applyQuaternion(cam.quaternion).applyQuaternion(rig.quaternion); _fwd.y = 0;
  if (_fwd.lengthSq() < 1e-6) _fwd.set(0, 0, -1);
  _fwd.normalize();
}
function startGlide(toPos, toRotY) { glide = { fromPos: rig.position.clone(), toPos, fromRot: rig.rotation.y, toRot: toRotY, t0: performance.now() }; }
function updateGlide() {
  if (!glide) return;
  const k = Math.min(1, (performance.now() - glide.t0) / GLIDE_MS), e = k * (2 - k);   // ease out
  rig.position.lerpVectors(glide.fromPos, glide.toPos, e);
  rig.rotation.y = glide.fromRot + (glide.toRot - glide.fromRot) * e;
  if (k >= 1) glide = null;
}
/** One step along the gaze (sign +1 forward, -1 back), shortened by whatever is in the way, landing on the floor there. */
function settleGlide() { if (!glide) return; rig.position.copy(glide.toPos); rig.rotation.y = glide.toRot; glide = null; }   // a swipe mid-glide: land, then move again, never drop it
function stepRig(sign) {
  settleGlide();
  headWorld();
  const dir = _fwd.clone().multiplyScalar(sign);
  let dist = STEP_M;
  const targets = collidables();
  if (targets.length) {
    walkRay.set(_probe.set(_head.x, rig.position.y + 1.0, _head.z), dir); walkRay.far = STEP_M + BODY_RADIUS;   // at hip height, from where the person stands
    const hit = walkRay.intersectObjects(targets, true).find((h) => h.object.type !== 'GridHelper');
    if (hit) dist = Math.max(0, hit.distance - BODY_RADIUS);
    for (let d = 0.1; d <= dist + 1e-6; d += 0.15) if (lowObstacleAhead(_head.x + dir.x * (d + BODY_RADIUS * 0.7), _head.z + dir.z * (d + BODY_RADIUS * 0.7), rig.position.y)) { dist = Math.max(0, d - 0.15); break; }
  }
  if (dist < 0.05) { say('status.inTheWay', {}, { hold: 1000 }); log('move', { kind: 'step', by: 0, blocked: true }); return; }
  const to = rig.position.clone().addScaledVector(dir, dist);
  const floor = floorBelow(_probe.set(_head.x + dir.x * dist, rig.position.y + EYE_HEIGHT, _head.z + dir.z * dist));
  if (floor !== null) to.y = floor;
  learned.travel = true;
  startGlide(to, rig.rotation.y);
  log('move', { kind: 'step', by: +(sign * dist).toFixed(2), gaze: [+_fwd.x.toFixed(2), +_fwd.z.toFixed(2)], yaw: +((rig.rotation.y * 180) / Math.PI).toFixed(0) });
}
/** Turn in place: the rig rotates about the vertical axis through the head, so the person pivots where they stand. */
function turnRig(deg) {
  settleGlide();
  headWorld();
  const a = THREE.MathUtils.degToRad(deg), c = Math.cos(a), s = Math.sin(a);
  const dx = rig.position.x - _head.x, dz = rig.position.z - _head.z;
  const to = new THREE.Vector3(_head.x + dx * c + dz * s, rig.position.y, _head.z - dx * s + dz * c);
  startGlide(to, rig.rotation.y + a);
  log('move', { kind: 'turn', by: deg });
}
// Vehicle mode (the wearer, 21 Oct: "like riding a horse or a motorcycle, you look where you want to
// go"): a forward swipe sets a cruising speed and you move along the gaze, re-aimed every frame by
// the head; another forward swipe goes faster, a back swipe slows, stops, then reverses. Walls stop
// you, the floor is followed. Speeds are gentle: 0.7, 1.2, 1.8 m/s.
// Scooter (the wearer, 21 Oct: "looking should only control where you're going while you're actively
// steering"): a forward swipe is a push along where you are looking at that moment; the push fades
// over a couple of seconds and carries you about two metres; swipe again to keep going or to change
// course (the new push takes the new gaze). Between pushes looking around does not steer. A back
// swipe, or a thumb tap, brakes. Left and right swipes do nothing here: with the head steering they
// are not needed, and on the Quest 2 they were the most often misreported gesture (21 Oct: 62 right
// swipes in a stretch where few were meant), each one then a 30° spin.
// Turning without a body turn (seated, or a cramped room): two swipes the same way within 700 ms
// turn 45°. One swipe does nothing but say so. A misreported swipe is rarely followed by the same
// misreport, so a single stray left or right no longer spins anyone.
const TURN2_DEG = 45, TURN2_MS = 700;
let armedTurn = null;                                   // { gesture, at }
function acrossTurn(intent) {
  // One swipe across the finger turns 30° at once. A second one the same way within TURN2_MS tops it up
  // to 45°. (Until 21 Oct a single swipe only armed and waited for a second; the wearer's swipes come 2–5 s
  // apart on the Quest 3S, so nine turn intents produced one turn: "I still seem to be unable to turn".)
  const now = performance.now();
  const sign = intent === 'turn-left' ? 1 : -1;
  if (armedTurn && armedTurn.gesture === intent && now - armedTurn.at < TURN2_MS) { armedTurn = null; turnRig(sign * (TURN2_DEG - TURN_DEG)); return; }
  armedTurn = { gesture: intent, at: now };
  turnRig(sign * TURN_DEG);
}
const PUSH = 1.2, PUSH_MAX = 2.0, PUSH_TAU = 1.5;      // m/s per swipe, cap, decay time constant
let push = 0;                                           // current speed, m/s
const _pushDir = new THREE.Vector3(0, 0, -1);
const BACKUP_REST_MS = 800;                             // a brake backs you up only once you have been still this long
let stoppedAt = 0;
function kick(dir) {
  const now = performance.now();
  if (dir > 0) { headWorld(); _pushDir.copy(_fwd); push = Math.min(PUSH_MAX, Math.max(0, push) + PUSH); stoppedAt = 0; learned.travel = true; }
  else if (Math.abs(push) > 0.05) { push = 0; stoppedAt = now; }   // moving: brake
  else if (stoppedAt && now - stoppedAt < BACKUP_REST_MS) { log('input:ignored', { intent: 'brake', reason: 'just stopped', afterMs: Math.round(now - stoppedAt) }); return; }   // the recogniser fires brakes in bursts (21 Oct: five in 1.5 s); a burst stops you, it does not bounce you back
  else { headWorld(); _pushDir.copy(_fwd); push = -0.8; stoppedAt = 0; }  // at rest: back up a little, the way you are facing (the wearer, 21 Oct: "I should be able to back up")
  log('move', { kind: 'push', by: +push.toFixed(2), dir: [+_pushDir.x.toFixed(2), +_pushDir.z.toFixed(2)] });
}
const _vel = new THREE.Vector3();
function updateCruise(dt) {
  if (!push || !renderer.xr.isPresenting) return;
  push *= Math.exp(-dt / PUSH_TAU);
  if (Math.abs(push) < 0.03) { push = 0; return; }
  headWorld();
  const v = push;
  _vel.copy(_pushDir).multiplyScalar(v * dt);
  const targets = collidables();
  if (targets.length) {
    walkRay.set(_probe.set(_head.x, rig.position.y + 1.0, _head.z), _vel.clone().normalize()); walkRay.far = Math.abs(v * dt) + BODY_RADIUS;
    const hit = walkRay.intersectObjects(targets, true).find((h) => h.object.type !== 'GridHelper');
    const lead = BODY_RADIUS * 0.7 / Math.max(1e-6, Math.abs(v * dt));
    if (hit || lowObstacleAhead(_head.x + _vel.x * (1 + lead), _head.z + _vel.z * (1 + lead), rig.position.y)) { push = 0; say('status.inTheWay', {}, { hold: 1000 }); return; }
  }
  rig.position.add(_vel);
  const floor = floorBelow(_probe.set(_head.x + _vel.x, rig.position.y + EYE_HEIGHT, _head.z + _vel.z));
  if (floor !== null) rig.position.y += (floor - rig.position.y) * Math.min(1, dt * 10);
}
function onMicrogesture(hand, gesture, injected = false) {
  const intent = THUMB[hand]?.[gesture] || gesture;
  log('input:microgesture', { hand, gesture, intent, thumb: thumbSummary(hand, performance.now()) });
  if (hud.thumbSource.value !== 'meta' && !injected) return;   // the headset's labels are logged for comparison; the client's own reading drives
  onThumbIntent(hand, intent, injected ? 'injected' : 'meta');
}
const OPPOSITE = { push: 'brake', brake: 'push', 'turn-left': 'turn-right', 'turn-right': 'turn-left' };
const RETURN_MS = 900;                                  // a stroke's way back, read by the recogniser as the opposite swipe
let lastIntent = null;                                  // { hand, intent, at }
function onThumbIntent(hand, intent, source) {
  if (intent === 'none') return;                                             // an across swipe: logged, not a command
  const which = hud.locoHand.value;
  if (which === 'off' || (which !== 'both' && which !== hand)) { say('status.thumb', { hand: () => T('status.hand.' + hand), intent: () => (STRINGS.en['status.intent.' + intent] ? T('status.intent.' + intent) : intent) }, { hold: 1200 }); return; }
  // The wearer slides out slowly and snaps back fast; the headset reports the snap as the opposite swipe
  // (21 Oct, Quest 3S: push 11:36:09, brake 11:36:10, and so on). The way back is not a command.
  const now = performance.now();
  if (source !== 'ours' && lastIntent && lastIntent.hand === hand && OPPOSITE[lastIntent.intent] === intent && now - lastIntent.at < RETURN_MS) {
    log('input:ignored', { hand, intent, reason: 'return stroke', afterMs: Math.round(now - lastIntent.at) }); return;
  }
  lastIntent = { hand, intent, at: now };
  if (hud.locoMode.value === 'scooter') {
    if (intent === 'push') kick(1);
    else if (intent === 'brake') kick(-1);
    else if (intent === 'turn-left' || intent === 'turn-right') acrossTurn(intent);
    return;
  }
  if (intent === 'push') stepRig(1);
  else if (intent === 'brake') stepRig(-1);
  else if (intent === 'turn-left') turnRig(TURN_DEG);
  else if (intent === 'turn-right') turnRig(-TURN_DEG);
}
const MICRO = { 5: 'swipe-left', 6: 'swipe-right', 7: 'swipe-forward', 8: 'swipe-backward', 9: 'tap-thumb' };
// What the labels mean on the hand (Meta's definition, confirmed on the wearer's left hand 21 Oct): on the
// LEFT hand, thumb sliding along the index finger toward the fingertip = swipe-right, toward the knuckle
// = swipe-left; mirrored on the right hand. forward / backward are swipes ACROSS the finger.
// Only the along-finger swipes are read reliably (Quest 3S, 21 Oct: a 2 cm across stroke came back as
// an along label, a 4 cm one as forward, and the slow return as backward, so turning right and left
// cancelled: "this turning business is not working, we need a different technique"). So each hand has
// one axis, along its own index finger: the LEFT thumb is speed (to the tip = push, to the knuckle =
// brake or back up), the RIGHT thumb is heading (to the tip = turn right, to the knuckle = turn left).
// Across swipes are logged and do nothing.
const THUMB = {
  left: { 'swipe-right': 'push', 'swipe-left': 'brake', 'swipe-forward': 'none', 'swipe-backward': 'none', 'tap-thumb': 'brake' },
  right: { 'swipe-left': 'turn-right', 'swipe-right': 'turn-left', 'swipe-forward': 'none', 'swipe-backward': 'none', 'tap-thumb': 'none' },
};
const microDown = { left: new Set(), right: new Set() };
// What the thumb actually did: for each hand, the thumb tip in the index finger's frame, sampled every
// frame and kept for 400 ms, attached to each reported gesture. `along` is metres along the index
// finger from its proximal joint toward the tip (positive = toward the tip), `off` the distance from
// that axis. Logged so a worn session shows which motions the recogniser turned into which labels.
const thumbTrail = { left: [], right: [] };
const thumbSeen = { left: 0, right: 0 };               // when the hand's joints last became visible: a hand that just (re)appeared is not read for 300 ms
const THUMB_SETTLE_MS = 300, THUMB_JUMP_M = 0.03;      // and a jump of 3 cm between frames is a tracking glitch, not a thumb
const _ia = new THREE.Vector3(), _ib = new THREE.Vector3(), _tt = new THREE.Vector3(), _ax = new THREE.Vector3();
const _pk = new THREE.Vector3(), _pn = new THREE.Vector3();   // pinky direction, palm normal (sampleThumb)
function sampleThumb(now) {
  for (const side of ['left', 'right']) {
    const j = xrHands[side]?.joints; const buf = thumbTrail[side];
    if (!j || !j['thumb-tip']?.visible || !j['index-finger-tip']?.visible || !j['index-finger-phalanx-proximal']?.visible) { buf.length = 0; thumbSeen[side] = 0; continue; }
    if (!thumbSeen[side]) thumbSeen[side] = now;
    if (now - thumbSeen[side] < THUMB_SETTLE_MS) { buf.length = 0; continue; }
    j['index-finger-phalanx-proximal'].getWorldPosition(_ia); j['index-finger-tip'].getWorldPosition(_ib); j['thumb-tip'].getWorldPosition(_tt);
    _ax.copy(_ib).sub(_ia); const len = _ax.length() || 1; _ax.divideScalar(len);
    _tt.sub(_ia); const along = _tt.dot(_ax); const off = Math.sqrt(Math.max(0, _tt.lengthSq() - along * along));
    // across: the thumb's offset normal to the palm plane (finger axis × pinky direction), so a swipe
    // over the finger and a swipe along it can be told apart in the log (21 Oct: "it gets confused
    // between turning and going forward"). Positive = out of the back of the hand.
    let across = 0;
    if (j['pinky-finger-metacarpal']?.visible) { j['pinky-finger-metacarpal'].getWorldPosition(_pk); _pk.sub(_ia); _pn.crossVectors(_ax, _pk).normalize(); across = _tt.dot(_pn); }
    if (buf.length && Math.abs(along - buf[buf.length - 1][1]) > THUMB_JUMP_M) { buf.length = 0; thumbSeen[side] = now; slide[side].reset(); continue; }   // a glitch: start over
    buf.push([now, along, off, across]);
    while (buf.length && now - buf[0][0] > 1100) buf.shift();   // a little over a second: the stats line takes the last second
  }
}
// Our own detector (21 Oct): Meta's recogniser fired on about one in four of the wearer's slides, and the
// slides it did label matched the along-axis sign, so the geometry is enough. A slide is the thumb tip
// moving along the index finger by SLIDE_M within SLIDE_MS while staying within SLIDE_OFF_M of the
// finger's axis; toward the tip = push, toward the knuckle = brake. One event per slide (SLIDE_GAP_MS).
// The raw trace: both hands' joints (world), head and body, 20 Hz, posted every second while presenting.
// On by default for now: this is the data the detectors and the simulated visitor are built from. Turn it
// off with the control action `trace {on:false}`. Nothing here carries audio or text.
const TRACE_HZ = 20;
const tracer = { on: new URLSearchParams(location.search).get('trace') !== '0', frames: [], last: 0, lastPost: 0, posted: 0, failed: 0 };
const _tp = new THREE.Vector3(), _tq = new THREE.Quaternion();
function traceTick(now) {
  if (!tracer.on || !renderer.xr.isPresenting || !project) return;
  if (now - tracer.last < 1000 / TRACE_HZ) return;
  tracer.last = now;
  const cam = renderer.xr.getCamera();
  const one = (side) => { const j = xrHands[side]?.joints; if (!j || !j.wrist?.visible) return null; const out = new Array(JOINTS.length * 3); for (let i = 0; i < JOINTS.length; i++) { const jj = j[JOINTS[i]]; if (!jj) return null; jj.getWorldPosition(_tp); out[3 * i] = +_tp.x.toFixed(3); out[3 * i + 1] = +_tp.y.toFixed(3); out[3 * i + 2] = +_tp.z.toFixed(3); } return out; };
  tracer.frames.push({ t: Math.round(now), head: [+cam.position.x.toFixed(3), +cam.position.y.toFixed(3), +cam.position.z.toFixed(3), +cam.quaternion.x.toFixed(4), +cam.quaternion.y.toFixed(4), +cam.quaternion.z.toFixed(4), +cam.quaternion.w.toFixed(4)], rig: [+rig.position.x.toFixed(3), +rig.position.y.toFixed(3), +rig.position.z.toFixed(3), +rig.rotation.y.toFixed(4)], l: one('left'), r: one('right'), push: +push.toFixed(2) });
  if (now - tracer.lastPost >= 1000 && tracer.frames.length) {
    tracer.lastPost = now;
    const frames = tracer.frames; tracer.frames = [];
    fetch(`/api/projects/${project.id}/traces`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session: log.session, frames }), keepalive: true })
      .then((r) => { if (r.ok) tracer.posted += frames.length; else tracer.failed += frames.length; }).catch(() => { tracer.failed += frames.length; });
  }
}
// The detector itself is shared/thumb-slide.js (pure, unit-tested on traces from worn sessions).
const slide = { left: new SlideDetector(), right: new SlideDetector() };
function detectSlides(now) {
  for (const side of ['left', 'right']) {
    const buf = thumbTrail[side];
    if (!buf.length) { slide[side].reset(); continue; }
    const last = buf[buf.length - 1];
    if (last[0] !== now) continue;                                              // no fresh sample this frame
    const intent = slide[side].sample(now, last[1], last[2]);
    if (!intent) continue;
    log('input:thumb', { hand: side, intent, along: +last[1].toFixed(3), off: +last[2].toFixed(3), source: 'ours' });
    if (hud.thumbSource.value === 'ours') onThumbIntent(side, intent, 'ours');
  }
}
function thumbSummary(side, now) {
  const buf = thumbTrail[side]; if (buf.length < 2) return undefined;
  const a0 = buf[0][1], a1 = buf[buf.length - 1][1];
  return { ms: Math.round(now - buf[0][0]), along: +(a1 - a0).toFixed(3), across: +((buf[buf.length - 1][3] || 0) - (buf[0][3] || 0)).toFixed(3), from: +a0.toFixed(3), off: +(buf.reduce((m, s) => m + s[2], 0) / buf.length).toFixed(3), pts: buf.filter((_, i) => i % 3 === 0).map((s) => [Math.round(s[0] - buf[0][0]), +s[1].toFixed(3), +s[2].toFixed(3)]) };
}
const queuedMicro = [];
function pollMicrogestures() {
  const now = performance.now();
  sampleThumb(now); detectSlides(now);
  while (queuedMicro.length) { const [h, g] = queuedMicro.shift(); onMicrogesture(h, g, true); }   // from the dev handle, handled inside the frame like the real ones
  const session = renderer.xr.getSession(); if (!session) return;
  for (const src of session.inputSources) {
    if (!src.hand || !src.gamepad) continue;
    const down = microDown[src.handedness]; if (!down) continue;
    src.gamepad.buttons.forEach((b, i) => {
      if (!MICRO[i]) return;
      if (b.pressed && !down.has(i)) { down.add(i); onMicrogesture(src.handedness, MICRO[i]); }
      else if (!b.pressed && down.has(i)) down.delete(i);
    });
  }
}
const handTrace = new HandTrace(() => xrHands);
// how the ghost hands are drawn: a setting, persisted, and overridable from the URL (?ghost=solid&trail=1) so a headset can switch without the laptop
const urlq = new URLSearchParams(location.search);
hud.ghostStyle.value = urlq.get('ghost') || ls.get('glossy.ghostStyle', 'skeleton');
hud.ghostTrail.checked = urlq.has('trail') ? urlq.get('trail') !== '0' : ls.get('glossy.ghostTrail', '0') === '1';
const ghost = new GhostHands(scene, { style: hud.ghostStyle.value, trail: hud.ghostTrail.checked });
hud.ghostStyle.addEventListener('change', () => { ghost.setStyle(hud.ghostStyle.value); ls.set('glossy.ghostStyle', ghost.style); log('setting', { ghost: ghost.style }); });
hud.ghostTrail.addEventListener('change', () => { ghost.trail = hud.ghostTrail.checked; ls.set('glossy.ghostTrail', ghost.trail ? '1' : '0'); log('setting', { trail: ghost.trail }); });
const viewpoint = new Viewpoint(scene);                     // the author's head and gaze, replayed with the clip
let playStartedAt = 0;
// Voice start: speech above VOICE_START for VOICE_START_MS begins a clip; a pause below VOICE_STOP for VOICE_STOP_MS ends it
const VOICE_START = 0.1, VOICE_START_MS = 250, VOICE_STOP = 0.06, VOICE_STOP_MS = 1200, VOICE_MIN_MS = 600;
let voiceAbove = 0, voiceQuiet = 0, voiceArmed = true;   // armed: a quiet moment has passed since the last clip, so speech may start a new one
function voiceStart(now) {
  if (!renderer.xr.isPresenting || !handsPresent() || !hud.voiceStart.checked || !levelNode) return;
  if (recordMode() !== 'voice') return;                                                       // the wrist microphone or the pinch is the arming now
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
  if (starting || saving) return;
  if (lvl < VOICE_STOP) voiceArmed = true;                    // speech that simply continues after a clip ended does not start the next one
  if (!voiceArmed) { voiceAbove = 0; return; }
  if (lvl > VOICE_START) { if (!voiceAbove) voiceAbove = now; else if (now - voiceAbove > VOICE_START_MS) { voiceAbove = 0; voiceQuiet = 0; voiceArmed = false; beginRecording(camera, { voice: true }); } }
  else voiceAbove = 0;
}

// Always recording (the default with hands in a headset, 15 Dec 2026). Once a headset session has hands tracked,
// two things run on the microphone. The whole session is recorded and sent to the server in pieces (SessionAudio),
// so nothing that was said is lost. And the page cuts live notes out of what it hears: a clip recorder is always
// running, a voice makes its clip a note, and a pause of SESSION_PAUSE_MS ends the note and saves it on the thing
// the head rested on while the person spoke. Nobody has to do anything to record. This replaced the wrist
// microphone as the default because a raise that the headset missed lost the words for good; here a wrong guess
// leaves a note on the wrong thing, which can be put right afterwards.
//
// While no voice has come, the running clip is only a head start for the next note (so its first word is whole): it
// is thrown away and begun again out of silence (at the latest after SESSION_LISTEN_MAX_MS), and the page shows and logs nothing about it. listening()
// is that state. To the rest of the page a listening recorder is not a recording: hints show, notes can be played,
// a question can be read aloud. It stands down while a note plays or the page speaks, so those are not taken for
// the visitor.
const SESSION_ROLL_MS = 2500, SESSION_PAUSE_MS = 2000, SESSION_MAX_MS = 90_000, SESSION_SILENT = 0.02, SESSION_SILENT_MS = 600, SESSION_VOICED_MS = 180, SESSION_DIP_MS = 350, SESSION_VOICE_WINDOW_MS = 1500, SESSION_LISTEN_MAX_MS = 8000, MIC_RETRY_MS = 5000, SESSION_FLOOR_RISE_S = 10, SESSION_STEADY_MS = 1200;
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
function sessionCapture(now) {
  // May anything be recorded at all: a headset session, this mode, a project, a name and the consent box. Without
  // them a note that is running is ended and saved, a listening clip is dropped, and the session recording stops.
  const may = renderer.xr.isPresenting && recordMode() === 'session' && !!project && !!hud.author.value.trim() && hud.consent.checked;
  if (!may) {
    sess.hands = false;
    if (listening()) dropListening(); else if (recOpts.via === 'session' && recorder.isRecording) { releaseAt = now; endRecording('off'); }
    sessionAudio.stop();
    return;
  }
  // It begins when hands are tracked and then goes on for the session: a headset
  // that stops reporting the hands for a while must not stop the recording.
  // Controllers picked up in place of hands take it back: their trigger records, and a listening clip would be in its way.
  if (handsPresent()) sess.hands = true;
  else if ([...(renderer.xr.getSession()?.inputSources || [])].some((src) => !src.hand && src.gamepad)) sess.hands = false;
  if (!sess.hands) { if (listening()) dropListening(); return; }
  if (listening() && recOpts.projectId !== project.id) { dropListening(); return; }   // a clip begun in another project: its note would be thrown away
  const others = !!playingId || ('speechSynthesis' in window && (speechSynthesis.speaking || speechSynthesis.pending)) || !!messaging || sess.hold;   // sound that is not the visitor telling something
  if (!recorder.isRecording) {
    if (starting || recorder.stopping || others) return;
    if (micState === 'blocked') { if (now - (sess.retryAt || 0) < MIC_RETRY_MS) return; sess.retryAt = now; }   // a refused microphone is asked for again now and then, not given up for the session
    sess.spokeAt = sess.above = sess.quiet = sess.silent = sess.voiced = sess.low = sess.last = 0;
    beginRecording(camera, { via: 'session', anchor: aimPoint(camera) });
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
    if (sess.voiced > SESSION_VOICED_MS) {
      sess.spokeAt = sess.above; sess.quiet = 0;              // a voice: from here this clip is a note
      log('record:start', { source: 'session', layer: hud.layer.value, presenting: true, hands: handsPresent(), leadMs: Math.round(sess.spokeAt - recorder.startedAt) });
      cursor.visible = true; hud.rec.classList.add('on');
      recStatusBase = dwell.lead ? T('status.talkingAbout', { object: dwell.lead }) : T('status.talking'); recSecs = -1;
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
  if (lvl < vStop) { if (!sess.quiet) sess.quiet = now; else if (now - sess.quiet > SESSION_PAUSE_MS) { releaseAt = now; endRecording('pause'); return; } }
  else sess.quiet = 0;
  if (now - sess.spokeAt > SESSION_MAX_MS) { releaseAt = now; endRecording('cap'); }
}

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

// ---- network ---------------------------------------------------------------

const net = connect({
  onAll: (all) => {
    clearMarkers(); all.forEach(addMarker);
    setStatus(markers.size ? '' : T(VISITOR ? 'status.emptyVisitor' : 'status.empty'), { hold: markers.size ? 0 : 6000 });
    if (focusId && markers.has(focusId)) { focusMarker(focusId); if (assetsReady) focusId = null; }   // opened from the review page: stand in front of that clip (again once the assets have framed the view)
  },
  onNew: (a) => a.project === project?.id && addMarker(a),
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
      case 'trace': tracer.on = a.on !== false; setStatus(tracer.on ? 'tracing hands and head' : 'tracing off', { hold: 1500 }); break;
    }
  },
  onDeleted: (d) => { removeMarker(d); renderList(); },
  onUpdated: (a) => {                 // transcript, period, reply count or parent changed for an existing marker
    const m = markers.get(a.id);
    if (!m || a.project !== project?.id) return;
    if (m.record.parent && !a.parent) { m.mesh.position.set(a.anchor.x, a.anchor.y, a.anchor.z); m.mesh.userData.reply = false; }   // parent erased: now a root
    m.record = a;
    recolour(m);                     // period or age may have changed
    applyLayerFilter();
    m.mesh.visible = inTime(a);
    renderList();
    if (hoverId === a.id) { hoverId = null; updateHover(); }
  },
  onProjectUpdated: async (p) => {
    refreshProjectList();
    if (p.id !== project?.id) return;
    const key = (x) => JSON.stringify((x.assets || []).map((a) => [a.id, a.url, a.visible, a.options]));
    const changed = key(p) !== key(project);
    const settingsChanged = p.language !== project.language || p.uiLanguage !== project.uiLanguage || !!p.cloudFallback !== !!project.cloudFallback || JSON.stringify(p.script) !== JSON.stringify(project.script);
    project = p;
    if (settingsChanged) projectToHud();
    if (changed) await showAssets(p);
    else { for (const a of p.assets || []) { const e = loaded.get(a.id); if (e) e.asset = a; } renderAssets(); }
  },
  onProjectsChanged: refreshProjectList,
  onStatus: (s) => { say('status.' + s); if (s === 'connected' && project) net.join(project.id); },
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
  visibleIds: () => [...markers.values()].filter((m) => m.mesh.visible).map((m) => m.record.id),
  fullIds: () => [...markers.values()].filter((m) => m.mesh.visible && m.mesh.userData.full !== false).map((m) => m.record.id),
  nearestId: () => { camera.getWorldPosition(tmpV); let best = null, bd = Infinity; for (const m of markers.values()) { if (!m.mesh.visible) continue; const d = m.mesh.position.distanceTo(tmpV); if (d < bd) { bd = d; best = m.record.id; } } return best; },
  get pending() { return pendingMarkers.size; },
  get interview() { return { on: hud.interview.checked, index: qIndex, question: currentQuestion()?.text || null, total: questions().length }; },
  autoFit, frameAll, applyTransform, aimPoint, aimMarker, floorBelow, spawnInside, focusMarker, play, endRecording,
  ghost, viewpoint: { get visible() { return viewpoint.visible; }, get headShown() { return viewpoint.headShown; }, get position() { return viewpoint.position; }, get forward() { return viewpoint.forward; } }, xrHands, get handsPresent() { return handsPresent(); }, log, microgesture: (hand, gesture) => queuedMicro.push([hand, gesture]),
  chat: { begin: beginMessage, end: endMessage, toggle: toggleMessage, get listening() { return !!messaging; }, get messages() { return chatPanel.messages; }, panel: chatPanel },
  wristMic, tracer,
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
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.1);

  if (!renderer.xr.isPresenting && captured()) {
    const speed = (keys.has('ShiftLeft') ? 4 : 1.8) * dt;
    if (hud.walk.checked) {
      // walk: WASD on the ground plane, slide along walls, follow the floor
      const fwd = new THREE.Vector3(); camera.getWorldDirection(fwd); fwd.y = 0; fwd.normalize();
      const right = new THREE.Vector3().crossVectors(fwd, camera.up).normalize();
      const move = new THREE.Vector3();
      if (keys.has('KeyW')) move.add(fwd); if (keys.has('KeyS')) move.sub(fwd);
      if (keys.has('KeyD')) move.add(right); if (keys.has('KeyA')) move.sub(right);
      if (move.lengthSq() > 0) walkMove(move.normalize().multiplyScalar(speed));
      const floor = floorBelow(camera.position);
      if (floor !== null) {
        const target = floor + EYE_HEIGHT;
        camera.position.y += (target - camera.position.y) * Math.min(1, dt * 12);
      }
    } else {
      // fly: the original free movement
      if (keys.has('KeyW')) lock.moveForward(speed);
      if (keys.has('KeyS')) lock.moveForward(-speed);
      if (keys.has('KeyA')) lock.moveRight(-speed);
      if (keys.has('KeyD')) lock.moveRight(speed);
      if (keys.has('KeyE')) camera.position.y += speed;
      if (keys.has('KeyQ')) camera.position.y -= speed;
    }
  }

  handTrace.tick();                                          // hand joints into the clip at HAND_HZ, from the frames they were posed in
  if (recorder.isRecording && anchorSource) {
    const aim = aimPoint(anchorSource); cursor.position.copy(aim.point);
    if (headNote(recOpts.via) && !recOpts.parent && dwellSample(aim, levelNode ? measureLevel() : 1, performance.now()) && !listening()) {   // the panel names the thing the note is now about
      recStatusBase = T('status.talkingAbout', { object: dwell.lead }); recSecs = -1;
    }
  }
  else if (anchorSource && !starting && !recorder.isRecording && recOpts.via === 'session' && !sess.spokeAt) resetRecordingUi();   // only listening: nothing was lost, and sessionCapture asks for the microphone again
  else if (anchorSource && !starting && !recorder.isRecording) { log('record:end', { reason: 'track-ended', source: recOpts.via }); resetRecordingUi(); say('status.micStoppedNothingSaved', {}, { hold: 3000 }); }   // the track ended under us (a hold, or the hover text replaces it in the same frame)
  updateHover();
  scaleMarkers();
  updateLevel();
  updateXrPanel();
  renderHint();

  // approach: the nearest visible marker within PLAY_DISTANCE is previewed; it
  // plays only with autoplay on (once per approach, active layer only)
  camera.getWorldPosition(near);
  let bestId = null, bestD = PLAY_DISTANCE;
  for (const { mesh, sound, record } of markers.values()) {
    if (!mesh.visible) continue;
    const d = mesh.position.distanceTo(near);
    if (d < bestD) { bestD = d; bestId = record.id; }
    if (hud.autoplay.checked && record.layer === hud.layer.value && sound.buffer) {
      if (d < PLAY_DISTANCE && !sound.isPlaying && !mesh.userData.played) { mesh.userData.played = true; play(record.id); }
      if (d > PLAY_DISTANCE * 1.5) mesh.userData.played = false;
    }
  }
  setNear(bestId);
  voiceStart(performance.now());
  sessionCapture(performance.now());
  updateMessage(performance.now());
  if (renderer.xr.isPresenting) { let h = false; for (const c of xrControllers) if (aimChat(c)) { h = true; break; } chatPanel.hot = h; }
  if (ghost.visible) ghost.update(performance.now() - playStartedAt);
  if (viewpoint.visible) viewpoint.update(performance.now() - playStartedAt, near);   // `near` is the listener's head, filled above

  // once a second while presenting or recording: frame rate, hand tracking coverage, microphone level
  stats.frame(); stats.level(recorder.isRecording ? level : levelNode ? measureLevel() : 0);   // the page's level is only kept while recording; the log wants it whenever the microphone is open
  for (const [side, key] of [['l', 'left'], ['r', 'right']]) { const h = xrHands[key]; stats.hand(side, !!h, !!h?.joints?.wrist?.visible); }
  pollMicrogestures();
  updateGlide();
  updateCruise(dt);
  updateSticks(dt, performance.now());
  updateWristMic(performance.now());
  traceTick(performance.now());
  if (stats.due) { const line = stats.take(); if (renderer.xr.isPresenting || noteRunning()) log('stats', { presenting: renderer.xr.isPresenting, recording: recorder.isRecording, ...line, thumb: thumbTrail.left.length ? thumbTrail.left.filter((s, i, a) => i === a.length - 1 || i % Math.max(1, Math.round(a.length / 15)) === 0).map((s) => [Math.round(s[1] * 1000), Math.round(s[2] * 1000)]) : undefined }); }   // thumb: the left thumb tip along / off the index finger, mm, ~15 Hz over the last second, while a hand is seen

  renderer.render(scene, camera);
});

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});
