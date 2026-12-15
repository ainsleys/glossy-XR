// Panel: what the page says to the person. The interface language and T(), the status line (say,
// setStatus), the text helpers that describe a clip, the in-headset panel and chat board, and the
// hint lines. Moved out of main.js. The two boards are added to the camera in main.js.
//
// This file and main.js import each other. That works only while nothing here reads an import from main.js
// or from capture.js, playback.js, panel.js or travel.js while the file loads: use them inside functions only.

import * as THREE from 'three';
import { unclearReason } from '../../shared/text.js';
import { t, num, plural, LANGS } from '../../shared/strings.js';
import { recorder, micState, noteRunning, listening, sess, starting, level, messaging } from './capture.js';
import { hoverId, nearId, refreshIdleStatus } from './playback.js';
import {
  hud, renderer, VISITOR, captured, recordMode, handsPresent, questions, currentQuestion, qIndex, project,
} from './main.js';

// Interface language for what a contributor reads (shared/strings.js): ?lang=
// for this page if given (a kiosk, a test), else the project's uiLanguage, else
// English. Operator panels stay English. Every contributor string goes through T().
const langQuery = new URLSearchParams(location.search).get('lang');
const LANG_OVERRIDE = LANGS.includes(langQuery) ? langQuery : null;
let LANG = LANG_OVERRIDE || 'en';
const T = (key, vars) => t(key, vars, LANG);

// Fixed page text a contributor reads: elements marked data-t (text), data-t-title
// and data-t-placeholder in index.html take their string from the table.
function applyHtmlStrings() {
  document.documentElement.lang = LANG; document.title = T('html.title');
  for (const el of document.querySelectorAll('[data-t]')) el.textContent = T(el.dataset.t);
  for (const el of document.querySelectorAll('[data-t-title]')) el.title = T(el.dataset.tTitle);
  for (const el of document.querySelectorAll('[data-t-placeholder]')) el.placeholder = T(el.dataset.tPlaceholder);
}

// Status line. A message with `hold` stays on screen for that long against
// idle refreshes (hover and approach text), so "saved" is actually seen even
// when the new marker sits under the crosshair. Explicit messages always win.
let statusHeldUntil = 0;
// statusLine: the key and variables of a line said through say(), so a change of
// interface language can redraw it in place. Variables may be functions, read at
// each drawing ("click" in the new language). A literal line clears it.
let statusLine = null;
const fill = (vars = {}) => Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, typeof v === 'function' ? v() : v]));
// panelHeld: the last line said with `hold`, kept on the headset panel for its hold time above whatever the status line
// says next. The line of a running note is rewritten every second and used to cover a message such as "blocked" or a
// microphone error before it could be read (15 Dec 2026).
// A held line stays there for at least PANEL_READ_MS: a pinch or trigger note's "saved" line is held 2 s, and the hover
// label of the new mark under the ray then replaced it before it could be read in a headset.
let panelHeld = null;   // { text, until }
const PANEL_READ_MS = 2500;
const setStatus = (t, { hold = 0, idle = false } = {}) => {
  if (idle && performance.now() < statusHeldUntil) return false;
  hud.status.textContent = t; statusLine = null;
  statusHeldUntil = hold ? performance.now() + hold : 0;
  if (hold && t) panelHeld = { text: t, until: performance.now() + Math.max(hold, PANEL_READ_MS) };
  if (hold) setTimeout(refreshIdleStatus, hold + 20);   // then let hover or approach text take over
  return true;
};
const say = (key, vars, opts) => { if (key === 'status.inTheWay') learned.blocked = true; if (setStatus(T(key, fill(vars)), opts)) statusLine = { key, vars }; };   // blocked: the hint for going back follows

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
  let shown = '';
  const wrap = (text, max) => { const lines = []; let cur = ''; for (const w of String(text).split(/\s+/)) { const t = cur ? cur + ' ' + w : w; if (cur && ctx.measureText(t).width > max) { lines.push(cur); cur = w; } else cur = t; } if (cur) lines.push(cur); return lines; };
  // statusText may hold more than one line, separated by '\n': a held line first, then the current status line.
  // sign: a short line drawn in grey in place of the status when there is no status, such as the listening sign.
  function draw(question, statusText, hint, recording, level = 0, sign = '') {
    if (statusText) sign = '';
    const key = [question, statusText || sign, hint, recording ? 'R' : '', recording ? Math.round(level * 10) : ''].join('\n');
    if (key === shown) return;
    shown = key;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!question && !statusText && !sign && !hint) { mesh.visible = false; tex.needsUpdate = true; return; }
    // The lines stack from the top and the dark background is drawn only behind them, so one line of status covers one
    // line's worth of the view (14 Dec 2026: the panel hid the thing being talked about). Every text wraps, so no line
    // is cut at the side edge. When there is no room for all of it the hint gives way, a whole line at a time from the end.
    const W = canvas.width - 80, rows = [];
    ctx.font = '600 46px system-ui, sans-serif'; if (question) for (const l of wrap(question, W).slice(0, 3)) rows.push({ l, font: '600 46px system-ui, sans-serif', color: '#fff', h: 56 });
    ctx.font = '40px system-ui, sans-serif'; if (statusText) for (const l of statusText.split('\n').flatMap((part) => wrap(part, W))) rows.push({ l, font: '40px system-ui, sans-serif', color: recording ? '#ff6b6b' : '#9f9', h: 50 });
    if (sign) rows.push({ l: sign, font: '34px system-ui, sans-serif', color: '#8a9bb0', h: 46 });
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

// What this visitor has already done once (turn: a turn; back: a move backward; play: a note played with a pinch), and
// blocked: travel has been stopped by something in the way. Reset by forgetLearned when the name changes or the headset session starts.
const learned = { note: false, travel: false, turn: false, back: false, play: false, blocked: false };
function forgetLearned() { for (const k of Object.keys(learned)) learned[k] = false; }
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
  // One tip at a time, at the moment it is useful, until the visitor has done the thing once: playing when a note is
  // near or aimed at, going back once travel has been blocked, turning once the visitor has travelled. It comes before
  // the other hints, because the panel keeps three lines of hint and drops the rest. Only the headset's own thumb
  // reading turns with the right thumb (thumbSource 'meta'); the page's own reading takes either thumb for going and braking.
  const loco = hud.locoHand.value;
  const tip = q || !hands ? ''
    : !learned.play && (hoverId || nearId) ? 'hint.play'
    : learned.blocked && !learned.back && (loco === 'both' || loco === 'left') ? 'hint.back'
    : learned.travel && !learned.turn && hud.thumbSource.value === 'meta' && (loco === 'both' || loco === 'right') ? 'hint.turn' : '';
  if (tip) hint = T(tip) + (hint ? ' · ' + hint : '');
  if (noteRunning()) hint = '';
  if (micState !== 'ready' && !noteRunning()) hint = T(micState === 'blocked' ? 'hint.micBlocked' : micState === 'ended' ? 'hint.micEnded' : 'hint.micNotAllowed');
  else if (!hud.consent.checked && !noteRunning()) hint = T('hint.consentNeeded');   // an open microphone, but the box was unticked when the label changed
  const status = hud.status.textContent, held = panelHeld && performance.now() < panelHeld.until && panelHeld.text !== status ? panelHeld.text : '';
  xrPanel.draw(question, [held, status].filter(Boolean).join('\n'), hint, hud.rec.classList.contains('on'), level, listeningSign() ? T('status.alwaysListening') : '');
}

// The sign that the always-on recording is listening: shown while it may record and nobody is speaking. The listening
// clip is thrown away and begun again every few seconds, and for a moment between the two listening() is false: the sign
// stays for LISTEN_GRACE_MS after listening() was last true, so it does not go off and on at each new clip.
const LISTEN_GRACE_MS = 1500;
let listenSeenAt = 0;
function listeningSign() {
  const may = renderer.xr.isPresenting && recordMode() === 'session' && !!project && !!hud.author.value.trim() && hud.consent.checked && micState === 'ready' && sess.hands;   // the conditions sessionCapture records under
  if (!may || noteRunning() || messaging) { listenSeenAt = 0; return false; }
  if (listening()) listenSeenAt = performance.now();
  return !!listenSeenAt && performance.now() - listenSeenAt < LISTEN_GRACE_MS;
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

// setLang() in main.js switches the interface language and clears the drawn hint through these (main.js cannot assign them).
function setLANG(lang) { LANG = lang; }
function forgetHint() { shownHint = null; }

export {
  LANG_OVERRIDE, LANG, T, applyHtmlStrings, setLANG, forgetHint,
  statusLine, fill, setStatus, say, esc, fmtDur, whenOf, linksOf, describeRecord,
  xrPanel, chatPanel, learned, forgetLearned, updateXrPanel, renderHint,
};
