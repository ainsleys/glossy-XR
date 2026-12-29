// Panel: what the page says to the person. The interface language and T(), the status line (say,
// setStatus), the text helpers that describe a clip, the in-headset panel and chat board, and the
// hint lines. Moved out of main.js. The two boards are added to the camera in main.js.
//
// This file and main.js import each other. That works only while nothing here reads an import from main.js
// or from capture.js, playback.js, panel.js or travel.js while the file loads: use them inside functions only.

import * as THREE from 'three';
import { unclearReason } from '../../shared/text.js';
import { t, num, plural, LANGS } from '../../shared/strings.js';
import { recorder, micState, noteRunning, listening, sess, starting, level, messaging, talkHeld, recordingLacks, notRecording } from './capture.js';
import { endedForHeadsetOff, headsetWorn } from './headset-off.js';
import { hoverId, nearId, playingId, refreshIdleStatus } from './playback.js';
import { derivedMarksDrawn } from './derived.js';
import {
  hud, renderer, camera, VISITOR, DERIVED, captured, recordMode, handsPresent, questions, currentQuestion, qIndex, project,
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
// A line that reports a failure (ERROR_KEYS) clears the held line, so a "saved" line does not stay above "save failed" or
// "microphone stopped; nothing saved". The held line is also forgotten when the language changes, a project opens or the
// headset session ends (forgetHeld).
let panelHeld = null;   // { text, failed, at, until }
const PANEL_READ_MS = 2500;
// The colour of a line that says that nothing is recorded, or that something failed: a green line is taken for a save.
const WARN_COLOR = '#ffb52e';
let statusFailed = false;   // the status line tells of a failure: it is one of ERROR_KEYS, or was set with `failed`
// The keys whose line says that something failed, was refused or was not kept, or that the page may no longer record. It is
// drawn in WARN_COLOR. A line without a key that says so is set with `failed`.
const ERROR_KEYS = new Set(['consent.reset', 'status.disconnected', 'status.micBlocked', 'status.micBlockedShort', 'status.micEnded', 'status.micStoppedNothingSaved', 'status.noProject', 'status.noName', 'status.noConsent', 'status.saveFailed', 'status.projectChanged', 'status.nothingHeard', 'status.messageFailed']);
// The words of a note the wearer just saved. The panel shows them under the note's "saved" line as soon as the transcript
// comes, from any distance and for WORDS_MS, whatever the status line says meanwhile. awaited: notes saved here whose
// transcript has not come: id -> { said, the line shown at the save; savedLine, the same line for any object; at }. The
// server may have moved the note to a thing that its words name, so the line is written again with the thing the note is on
// now. A transcript later than WORDS_WAIT_MS is not news any more. ownWords: the words to show, { id, said, saved, text,
// until }, each for its whole time, one note after the other. They are forgotten where the held line is.
const WORDS_MS = 5000, WORDS_WAIT_MS = 60_000;
const awaited = new Map(), ownWords = [];
function awaitWords(id, said, savedLine) { if (renderer.xr.isPresenting) awaited.set(id, { said, savedLine, at: performance.now() }); }
function wordsCame(record) {
  const a = awaited.get(record.id), text = spokenText(record);
  if (!a || !text) return;
  awaited.delete(record.id);
  if (performance.now() - a.at < WORDS_WAIT_MS) ownWords.push({ id: record.id, said: a.said, saved: a.savedLine(record.anchor.objectId), text: '“' + snippet(text) + '”', until: 0 });
}
/** The words to show now, or null. Their time begins when they are first asked for. */
function wordsNow() {
  const now = performance.now();
  while (ownWords.length && ownWords[0].until && now >= ownWords[0].until) ownWords.shift();
  if (ownWords.length && !ownWords[0].until) ownWords[0].until = now + WORDS_MS;
  return ownWords[0] || null;
}
function forgetHeld() { panelHeld = null; awaited.clear(); ownWords.length = 0; }
const setStatus = (t, { hold = 0, idle = false, failed = false } = {}) => {
  if (idle && performance.now() < statusHeldUntil) return false;
  hud.status.textContent = t; statusLine = null;
  statusFailed = failed; hud.status.style.color = failed ? WARN_COLOR : '';
  statusHeldUntil = hold ? performance.now() + hold : 0;
  if (hold && t) panelHeld = { text: t, failed, at: performance.now(), until: performance.now() + Math.max(hold, PANEL_READ_MS) };
  if (hold) setTimeout(refreshIdleStatus, hold + 20);   // then let hover or approach text take over
  return true;
};
const say = (key, vars, opts) => { const failed = ERROR_KEYS.has(key); if (failed) { panelHeld = null; ownWords.length = 0; } if (setStatus(T(key, fill(vars)), { ...opts, failed })) statusLine = { key, vars }; };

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
// One line about a clip for the status row: author · when · stage (unless default) · length · first words.
const linksOf = (r) => { const n = (r.links || []).length; return n ? T(plural((r.links || []).every((l) => l.kind === 'image') ? 'list.photos' : 'list.attachments', n), { n }) : ''; };
const spokenText = (r) => (r.transcript && !unclearReason(r.transcript) ? r.transcript : '');   // older records may hold a loop the guard now catches
const describeRecord = (r) => [r.author, whenOf(r), r.stage !== 'default' ? r.stage : '', fmtDur(r.durationMs), linksOf(r), r.hands ? T('list.gesture') : '', spokenText(r) ? '“' + snippet(spokenText(r)) + '”' : ''].filter(Boolean).join(' · ');

// ---- in-headset panel --------------------------------------------------------
// The HUD does not exist in the headset. A small canvas panel fixed below the
// line of sight carries the current question and the status line (recording,
// saved, the near clip's preview) so a guest in a Quest has the same cues as a
// desktop user. It is redrawn only when its text changes and hidden when empty.
// The microphone's level is not text: it moves many times a second while a note runs, and each redraw sends the whole
// picture to the graphics chip again. So the level is a small plane of its own in front of the picture, and moving it
// sends nothing.
// When the head looks down at a table or the floor, the thing looked at is in the lower half of the view and a panel
// below the line of sight sat on it (16 Dec 2026). So once the head pitches down past PANEL_UP_DEG the panel moves to
// the same distance above the line of sight, and it comes back below once the head rises past PANEL_DOWN_DEG. The
// two thresholds differ so that a head held near one of them does not make the panel flap. The move is an ease over
// PANEL_EASE_MS, not a jump.
const PANEL_Y = 0.22, PANEL_TILT = 0.25, PANEL_UP_DEG = 25, PANEL_DOWN_DEG = 15, PANEL_EASE_MS = 150;
const xrPanel = (() => {
  const canvas = document.createElement('canvas'); canvas.width = 1024; canvas.height = 384;
  const ctx = canvas.getContext('2d');
  const tex = new THREE.CanvasTexture(canvas); tex.colorSpace = THREE.SRGBColorSpace;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.1875), new THREE.MeshBasicMaterial({ fog: false, map: tex, transparent: true, depthTest: false, depthWrite: false }));
  mesh.position.set(0, -PANEL_Y, -0.9); mesh.rotation.x = -PANEL_TILT; mesh.renderOrder = 999; mesh.visible = false;
  // The level bar, in the picture's own pixels: BAR.left from the side, its top BAR.up above the end of the dark background.
  const BAR = { left: 40, width: canvas.width - 80, up: 22, high: 6 }, M = 0.5 / canvas.width;   // M: metres in one pixel
  const bar = new THREE.Mesh(new THREE.PlaneGeometry(BAR.width * M, BAR.high * M).translate(BAR.width * M / 2, 0, 0), new THREE.MeshBasicMaterial({ fog: false, color: '#ff6b6b', transparent: true, depthTest: false, depthWrite: false }));
  bar.position.x = (BAR.left - canvas.width / 2) * M; bar.renderOrder = 1000; bar.visible = false; bar.name = 'level-bar';
  mesh.add(bar);
  let shown = '';
  // above: whether the panel is to be above the line of sight. mix: where it is on its way, 0 below and 1 above.
  let above = false, mix = 0, placedAt = 0;
  const fwd = new THREE.Vector3(), quat = new THREE.Quaternion();
  const upAt = -Math.sin(THREE.MathUtils.degToRad(PANEL_UP_DEG)), downAt = -Math.sin(THREE.MathUtils.degToRad(PANEL_DOWN_DEG));
  // Once a frame while in the headset: the head's pitch from the camera's forward vector, then a step of the ease.
  // keepBelow holds the panel below the line of sight, where the chat board above it leaves room.
  function place(camera, keepBelow = false) {
    const now = performance.now(), dt = placedAt ? Math.min(100, now - placedAt) : 0; placedAt = now;
    fwd.set(0, 0, -1).applyQuaternion(camera.getWorldQuaternion(quat));
    if (keepBelow) above = false;
    else if (!above && fwd.y < upAt) above = true;
    else if (above && fwd.y > downAt) above = false;
    mix = THREE.MathUtils.clamp(mix + (above ? 1 : -1) * dt / PANEL_EASE_MS, 0, 1);
    const k = THREE.MathUtils.smoothstep(mix, 0, 1);
    mesh.position.y = THREE.MathUtils.lerp(-PANEL_Y, PANEL_Y, k);
    mesh.rotation.x = THREE.MathUtils.lerp(-PANEL_TILT, PANEL_TILT, k);
  }
  const wrap = (text, max) => { const lines = []; let cur = ''; for (const w of String(text).split(/\s+/)) { const t = cur ? cur + ' ' + w : w; if (cur && ctx.measureText(t).width > max) { lines.push(cur); cur = w; } else cur = t; } if (cur) lines.push(cur); return lines; };
  // status: { notice, held, current, sign }. notice says that nothing is being recorded, and why: it is the first line, in
  // letters as large as the question's, in WARN_COLOR, and it never goes for want
  // of room. held is a line said with a hold time that the current line has replaced; it is drawn
  // first, in the status colour even while a note records, and takes at most HELD_ROWS rows. heldFailed and failed: the
  // held or the current line tells of a failure, and is drawn in WARN_COLOR, also while a note records. sign is a small grey row
  // after the status, such as the listening sign. When there is no room for everything, rows go in this order: the sign,
  // the hint (a whole line at a time from the end), the held line, the question. The current status line never goes.
  // drawn: the rows last drawn, as { kind, l }, so a test reads what is on the panel and not only what was asked for.
  // saved and words: the "saved" line of a note the wearer just left, and under it the words the page heard. They are the
  // last to go for want of room.
  const HELD_ROWS = 2;
  let drawn = [];
  // signTarget: where the sign row is drawn, in canvas pixels from the top, while it carries the unread-message sign
  // (signKeep). Only then is the row a pick target (aimSign in capture.js). signHot draws it brighter.
  let signTarget = null;
  function draw(question, { notice = '', saved = '', words = '', held = '', heldFailed = false, current = '', failed = false, sign = '', signKeep = false, signHot = false } = {}, hint = '', recording = false, level = 0) {
    bar.visible = recording && level > 0;
    if (bar.visible) bar.scale.x = Math.min(1, level);
    const key = [question, notice, saved, words, held, current, sign, signKeep ? 'K' : '', signHot ? 'H' : '', hint, recording ? 'R' : '', heldFailed ? 'h' : '', failed ? 'f' : ''].join('\n');
    if (key === shown) return;
    shown = key;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    signTarget = null;
    if (!question && !notice && !words && !held && !current && !sign && !hint) { drawn = []; mesh.visible = false; tex.needsUpdate = true; return; }
    // The lines stack from the top and the dark background is drawn only behind them, so one line of status covers one
    // line's worth of the view (14 Dec 2026: the panel hid the thing being talked about). Every text wraps, so no line
    // is cut at the side edge.
    const W = canvas.width - 80;
    const lines = (text, font, max = Infinity) => { ctx.font = font; return text ? wrap(text, W).slice(0, max) : []; };
    const Q = '600 46px system-ui, sans-serif', S = '40px system-ui, sans-serif', G = '34px system-ui, sans-serif', H = '30px system-ui, sans-serif';
    const parts = {
      notice: lines(notice, Q).map((l) => ({ kind: 'notice', l, font: Q, color: WARN_COLOR, h: 56 })),
      question: lines(question, Q, 3).map((l) => ({ kind: 'question', l, font: Q, color: '#fff', h: 56 })),
      saved: lines(saved, S, HELD_ROWS).map((l) => ({ kind: 'held', l, font: S, color: '#9f9', h: 50 })),
      words: lines(words, S, 2).map((l) => ({ kind: 'words', l, font: S, color: '#fff', h: 50 })),
      held: lines(held, S, HELD_ROWS).map((l) => ({ kind: 'held', l, font: S, color: heldFailed ? WARN_COLOR : '#9f9', h: 50 })),
      current: lines(current, S).map((l) => ({ kind: 'status', l, font: S, color: failed ? WARN_COLOR : recording ? '#ff6b6b' : '#9f9', h: 50 })),
      sign: lines(sign, G, 1).map((l) => ({ kind: 'sign', l, font: G, color: signHot ? '#fff' : signKeep ? '#9fd3ff' : '#8a9bb0', h: 46 })),
      hint: lines(hint, H, 3).map((l) => ({ kind: 'hint', l, font: H, color: '#9ab', h: 38 })),
    };
    const pad = 44 + (recording ? 16 : 0);
    const high = () => Object.values(parts).flat().reduce((n, r) => n + r.h, 0) + (parts.hint.length ? 12 : 0) + pad;
    // The listening sign goes first. The unread-message sign goes last, after the question: it is the only way back to a
    // reply that has hidden.
    for (const k of signKeep ? ['hint', 'held', 'question', 'saved', 'words', 'sign'] : ['sign', 'hint', 'held', 'question', 'saved', 'words']) while (parts[k].length && high() > canvas.height) parts[k].pop();
    while (parts.current.length > 1 && high() > canvas.height) parts.current.pop();   // a status line taller than the whole panel: its end goes
    const rows = [...parts.notice, ...parts.question, ...parts.saved, ...parts.words, ...parts.held, ...parts.current, ...parts.sign];
    const all = parts.hint.length ? [...rows, { gap: 12 }, ...parts.hint] : rows;
    drawn = all.filter((r) => !r.gap).map(({ kind, l }) => (kind === 'sign' && signKeep ? { kind, l, target: true, hot: signHot } : { kind, l }));
    const height = Math.min(canvas.height, all.reduce((n, r) => n + (r.h || r.gap), 0) + pad);
    ctx.fillStyle = recording ? 'rgba(70,0,0,0.7)' : 'rgba(0,0,0,0.62)';
    ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(0, 0, canvas.width, height, 28); else ctx.rect(0, 0, canvas.width, height); ctx.fill();
    let y = 22;
    for (const r of all) {
      if (r.gap) { y += r.gap; continue; }
      if (r.kind === 'sign' && signKeep) {
        signTarget = { top: y, bottom: y + r.h };
        if (signHot) { ctx.fillStyle = 'rgba(159,211,255,0.25)'; ctx.fillRect(24, y + 2, canvas.width - 48, r.h - 4); }
      }
      y += r.h; ctx.font = r.font; ctx.fillStyle = r.color; ctx.fillText(r.l, 40, y - r.h * 0.22);
    }
    if (recording) {                                         // the track that the level bar moves on
      ctx.fillStyle = 'rgba(255,255,255,0.15)'; ctx.fillRect(BAR.left, height - BAR.up, BAR.width, BAR.high);
      bar.position.y = (canvas.height / 2 - (height - BAR.up + BAR.high / 2)) * M;
    }
    tex.needsUpdate = true; mesh.visible = true;
  }
  // rows: what is drawn, by kind, each kind's rows joined with a space (the text as wrapped back together).
  const byKind = () => Object.fromEntries(['notice', 'question', 'held', 'words', 'status', 'sign', 'hint'].map((k) => [k, drawn.filter((r) => r.kind === k).map((r) => r.l).join(' ')]));
  return { mesh, bar, draw, place, get above() { return above; }, height: canvas.height, get signTarget() { return signTarget && { ...signTarget }; }, get text() { return shown; }, get rows() { return drawn.map((r) => ({ ...r })); }, get drawn() { return byKind(); }, get held() { return panelHeld && { ...panelHeld }; } };
})();
// The chat panel: a second board in the headset, above the status panel,
// carrying the conversation with the laptop. A pinch on it starts a
// spoken message; a pause, or another pinch, sends it. The laptop's lines
// arrive over the socket (POST /api/projects/:id/chat) and appear here.
// It hangs at eye level in front of everything, so it is shown only while a message records or is on its way, and for a
// time after the last message or reply arrived or the wearer opened it (shownAt and showMs, set by showChat). The time is
// CHAT_SHOW_MS, or CHAT_MS_PER_WORD for each word of the newest line if that is longer. Then the panel hides.
// unread counts the replies from the laptop since the wearer last opened the panel. While the panel is hidden and unread
// is above 0, the status panel shows a sign in its sign row. Aiming the right ray at that row and pinching opens the
// panel again (aimSign and openChat in capture.js).
const CHAT_SHOW_MS = 8000, CHAT_MS_PER_WORD = 350;
const chatPanel = (() => {
  const canvas = document.createElement('canvas'); canvas.width = 1024; canvas.height = 716;
  const ctx = canvas.getContext('2d');
  const tex = new THREE.CanvasTexture(canvas); tex.colorSpace = THREE.SRGBColorSpace;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.35), new THREE.MeshBasicMaterial({ fog: false, map: tex, transparent: true, depthTest: false, depthWrite: false }));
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
  // shownAt starts at minus infinity, not 0: a page clock under CHAT_SHOW_MS (the first eight seconds, which a fast headset reaches with a
  // reply already in) would otherwise count as "shown just now" and put the panel up over a playing note (17 Dec 2026, under Metal).
  return { mesh, messages, draw, shownAt: -Infinity, showMs: CHAT_SHOW_MS, unread: 0, signHot: false, get hot() { return hot; }, set hot(v) { hot = v; } };
})();

const THUMB_MODES = new Set(['hold', 'scooter', 'steps']);   // the values of the setting locoMode in which a thumb on the index finger moves or turns the wearer
// What this visitor has already done once (turn: a turn; back: a move backward; play: a note played with a pinch), and
// blocked: travel forward has been stopped by something in the way (set in travel.js), and chime: the save chime has
// played once, with the line that says what it means (capture.js). Reset by forgetLearned when the name changes or the headset session starts.
const learned = { note: false, travel: false, turn: false, back: false, play: false, blocked: false, chime: false };
function forgetLearned() { for (const k of Object.keys(learned)) learned[k] = false; }
function updateXrPanel() {
  if (!renderer.xr.isPresenting) { if (xrPanel.mesh.visible) xrPanel.draw(''); chatPanel.mesh.visible = false; return; }
  const sending = chatPanel.messages.some((m) => m.role === 'visitor' && m.status === 'pending' && m.mine);
  chatPanel.mesh.visible = !!messaging || sending || (chatPanel.messages.length > 0 && performance.now() - chatPanel.shownAt < chatPanel.showMs);
  if (!chatPanel.mesh.visible) chatPanel.hot = false;
  xrPanel.place(camera, chatPanel.mesh.visible);   // the chat board hangs just above the line of sight, where the panel would go
  if (chatPanel.mesh.visible) chatPanel.draw(messaging ? 'listening' : sending ? 'transcribing' : 'idle', chatPanel.hot);
  const qs = questions(), q = currentQuestion();
  const question = q ? `${qIndex + 1}/${qs.length} · ${q.text}` : qs.length && qIndex >= qs.length ? T('hint.allAnswered') : '';
  // The always-on recording also runs with no hand in view, and never while only controllers are held (sess.hands in
  // sessionCapture). The hints for hands stand then too: without this a question would say to hold a trigger.
  const hands = handsPresent() || (recordMode() === 'session' && sess.hands);
  const act = T(hands ? (recordMode() === 'session' ? 'hint.answerSession' : recordMode() === 'mic' ? 'hint.answerMic' : recordMode() === 'voice' && hud.voiceStart.checked ? 'hint.answerVoice' : 'hint.answerPinch') : 'hint.answerTrigger');
  // While nothing is recorded no line may say or imply that words are kept, so the hints that ask for speech wait. With
  // controllers the trigger does record, during a pause too, and its hint stays.
  const off = notRecording(), mute = !!off && off !== 'controller';
  const deaf = recordMode() === 'voice' && !headsetWorn();   // speech begins no note during a pause, so the line that says to speak to open the microphone waits too
  let hint = mute ? '' : q ? (VISITOR && !hands ? T('hint.squeezeThen', { act }) : act) : hands ? T(recordMode() === 'session' ? (!DERIVED ? 'hint.leaveSession' : derivedMarksDrawn() ? 'hint.leaveDerived' : 'hint.leaveDerivedNoMarks') : recordMode() === 'mic' ? 'hint.leaveMic' : recordMode() === 'voice' && hud.voiceStart.checked ? 'hint.leaveVoice' : 'hint.leavePinch') : '';
  // In a pass over proposed notes (derived.js) no spoken note is drawn, so the hint there does not say that one is kept on a thing.
  // It speaks of a pink mark only while marks are drawn: there may be no proposals, none to keep, or none read yet.
  // A hint is for the first time. Once this visitor has left a note, or has travelled, that sentence goes, and the
  // panel is then empty unless something is happening. While a note is being recorded there is no hint at all.
  if (!q && hands && (recordMode() === 'mic' || recordMode() === 'session') && learned.note) hint = '';
  // A hint about the thumb shows only in a way of moving that the thumb drives (THUMB_MODES), never in one this list does
  // not know. With the arrows nothing is asked of the thumb, and the line about the arrows stands in the same place.
  const moving = hud.locoMode.value, thumbs = THUMB_MODES.has(moving);
  const holdMode = moving === 'hold', loco0 = hud.locoHand.value;
  const holdMoves = loco0 === 'both' || loco0 === 'right', holdTurns = loco0 === 'both' || loco0 === 'left';   // hold mode: the right thumb moves, the left turns
  if (!q && hands && thumbs && loco0 !== 'off' && !learned.travel && (!holdMode || holdMoves)) hint += (hint ? ' · ' : '') + T(holdMode ? 'hint.holdTravel' : 'hint.travel');   // nothing else in the headset says how to go further than the play area
  if (!q && hands && moving === 'arrows' && !learned.turn) hint += (hint ? ' · ' : '') + T('hint.arrowTurn');
  // One tip at a time, at the moment it is useful, until the visitor has done the thing once: playing when a note is
  // near or aimed at, going back once travel forward has been blocked, turning once the visitor has travelled. A tip is
  // shown alone in the hint rows, so no other hint is cut off in the middle by it. Which thumb does what depends on who
  // reads the thumb (travel.js): the headset's reading (thumbSource 'meta') goes and backs up with the left thumb only
  // and turns with the right; the page's own reading ('ours') goes and backs up with either thumb and does not turn.
  const loco = hud.locoHand.value, meta = hud.thumbSource.value === 'meta';
  const backHand = loco === 'both' || loco === 'left' ? 'left' : loco === 'right' && !meta ? 'right' : '';
  const tip = q || !hands ? ''
    : !learned.play && (hoverId || nearId) ? T('hint.play')
    : !thumbs ? ''
    : holdMode ? (learned.blocked && !learned.back && holdMoves ? T('hint.holdBack') : (learned.travel || !holdMoves) && !learned.turn && holdTurns ? T('hint.holdTurn') : '')   // with only the left hand set to act there is no travel to wait for
    : learned.blocked && !learned.back && backHand ? T('hint.back', { hand: T('status.hand.' + backHand) })
    : learned.travel && !learned.turn && meta && (loco === 'both' || loco === 'right') ? T('hint.turn') : '';
  if (tip) hint = tip;
  if (noteRunning()) hint = '';
  if (mute || (deaf && micState === 'ended')) { /* the notice says what is missing */ }
  else if (micState !== 'ready' && !noteRunning()) hint = T(micState === 'blocked' ? 'hint.micBlocked' : micState === 'ended' ? 'hint.micEnded' : 'hint.micNotAllowed');
  else if (!hud.consent.checked && !noteRunning()) hint = T('hint.consentNeeded');   // an open microphone, but the box was unticked when the label changed
  let current = hud.status.textContent, held = panelHeld && performance.now() < panelHeld.until && panelHeld.text !== current ? panelHeld.text : '';
  // The words of a note just saved, under its "saved" line, which takes the place of the line shown at the save. A label of
  // that same note (near or aimed at) carries the words already, so then the label stands without them. It does not name the
  // thing the note is on, so when the words have moved the note the "saved" line stays above the label. The hints wait meanwhile.
  let own = wordsNow();
  if (own && ['status.near', 'status.hoverPlay'].includes(statusLine?.key) && (hoverId || nearId) === own.id) own = own.saved === own.said ? null : { ...own, text: '' };
  if (own) { hint = ''; if (current === own.said) current = ''; if (held === own.said) held = ''; }
  // The sign row: the unread-message sign while it shows, else the listening sign.
  const unread = !chatPanel.mesh.visible && chatPanel.unread > 0 ? T(plural('status.chatUnread', chatPanel.unread), { n: chatPanel.unread }) : '';
  const listen = listeningSign() ? T('status.alwaysListening') : '';
  xrPanel.draw(question, { notice: off ? T('notRecording.' + off) : '', saved: own?.saved, words: own?.text, held, heldFailed: !!panelHeld?.failed, current, failed: statusFailed, sign: unread || listen, signKeep: !!unread, signHot: !!unread && chatPanel.signHot }, hint, hud.rec.classList.contains('on'), level);
}

// The sign that the always-on recording is listening: shown while it may record and nobody is speaking, on its own row
// under the status (a hover or near label does not remove it). The listening clip is thrown away and begun again every few
// seconds, and for a moment between the two listening() is false: the sign stays for LISTEN_GRACE_MS after listening() was
// last true, so it does not go off and on at each new clip. 3 s, because under load a restart has taken longer than 1.5 s.
// When the page stops listening on purpose (a note plays, the page speaks, a message records) the sign goes at once.
const LISTEN_GRACE_MS = 3000;
let listenSeenAt = 0;
function listeningSign() {
  const may = renderer.xr.isPresenting && recordMode() === 'session' && !!project && !!hud.author.value.trim() && hud.consent.checked && micState === 'ready' && sess.hands;   // the conditions sessionCapture records under
  const others = !!playingId || ('speechSynthesis' in window && (speechSynthesis.speaking || speechSynthesis.pending)) || !!messaging || sess.hold || talkHeld(performance.now());   // as in sessionCapture
  if (!may || noteRunning() || others) { listenSeenAt = 0; return false; }
  if (listening()) listenSeenAt = performance.now();
  return !!listenSeenAt && performance.now() - listenSeenAt < LISTEN_GRACE_MS;
}

// The one-line key hint under the status, changing with state. Empty in the
// headset, where the panel carries its own hints.
let shownHint = null;
function renderHint() {
  renderEnterNote();
  let h = '';
  if (renderer.xr.isPresenting) h = '';
  else if (recorder.isRecording || starting) h = T('hint.release');
  else if (!captured()) h = T('hint.capture');
  else if (hoverId) h = T(VISITOR ? 'hint.hoverVisitor' : 'hint.hover');
  else h = T('hint.idle');
  if (h !== shownHint) { shownHint = h; hud.hint.textContent = h; }
}

// The line above the enter button on the flat page: that the page ended the last headset session, and what is missing for
// anything to be recorded in the headset. Read once a
// frame from the fields themselves, so it follows each letter typed; the page is written only when the line changes. There
// is no line without an enter button that shows: in a browser with no headset main.js hides the button.
let shownEnterNote = '';
function renderEnterNote() {
  const button = document.getElementById('VRButton'), lacks = recordingLacks() || (micState === 'blocked' ? 'micBlocked' : '');
  const why = [endedForHeadsetOff(), lacks].filter(Boolean);   // that the page ended the last headset session comes first, and stands until the next one
  const line = button && button.style.display !== 'none' && !renderer.xr.isPresenting ? why.map((w) => T('notRecording.page.' + w)).join(' ') : '';
  if (line === shownEnterNote) return;
  shownEnterNote = line; hud.enterNote.textContent = line; hud.enterNote.hidden = !line;
}

// setLang() in main.js switches the interface language and clears the drawn hint through these (main.js cannot assign them).
function setLANG(lang) { LANG = lang; forgetHeld(); }   // a held line in the old language goes
function forgetHint() { shownHint = null; }

export {
  LANG_OVERRIDE, LANG, T, applyHtmlStrings, setLANG, forgetHint,
  statusLine, fill, setStatus, say, esc, fmtDur, whenOf, linksOf, describeRecord,
  xrPanel, chatPanel, CHAT_SHOW_MS, CHAT_MS_PER_WORD, learned, forgetLearned, forgetHeld, awaitWords, wordsCame, updateXrPanel, renderHint,
};
