// Playback: the notes in the scene and playing them. Markers and their colours, the time filter and
// period bands, marker scaling and bunches, the commit cue, play and stop, erase, hover, the near marker (main.js finds it),
// the idle status line, the annotation list, and aiming and picking (the aim cone). Moved out of
// main.js; main.js adds the marker group to the scene and calls the update functions from its loop.
//
// This file and main.js import each other. That works only while nothing here reads an import from main.js
// or from capture.js, playback.js, panel.js or travel.js while the file loads: use them inside functions only.

import * as THREE from 'three';
import { unclearReason, langName, cloudBadge } from '../../shared/text.js';
import { plural } from '../../shared/strings.js';
import { GENERIC_NAME } from '../../shared/name-words.js';   // exporters' names such as mesh_0 and Object_12, which say nothing about the thing
import { carry, isPlaced } from '../../shared/transform.js';
import { describeHands } from './hands.js';
import { annotations as annotationsApi } from './api.js';
import { MARKER_RADIUS, PLAY_DISTANCE, NEAR_VIEW_DEG, NEAR_KEEP_DEG, BLOOM_MS, FRESH_MS, FRESH_SIZE, DELETE_ARM_MS, MAX_FULL, OLD_AFTER_DAYS } from './config.js';
import { LANG, T, say, setStatus, statusLine, esc, fmtDur, whenOf, linksOf, describeRecord } from './panel.js';
import { recOpts, starting, noteRunning, endRecording, setReleaseAt, messaging, spoken } from './capture.js';
import {
  scene, camera, renderer, listener, hud, log, VISITOR, project, loaded, room, assetsRoot, xrControllers, crosshair,
  captured, handsPresent, recordMode, ghost, viewpoint, DERIVED,
} from './main.js';

// ---- annotations in the scene ---------------------------------------------

const markers = new Map();           // id -> { mesh, sound, record }
const markerGroup = new THREE.Group();

const audioLoader = new THREE.AudioLoader();
// Colour says when. A period's midpoint maps from amber (the project's earliest
// year) to blue (its latest); timeless clips are grey; clips older than
// OLD_AFTER_DAYS are desaturated. The stage is text in the operator's list, not a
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
const RING_OUT = 1.8;                             // the ring's outer edge, in radii of the ball
const RING_GEO = new THREE.RingGeometry(MARKER_RADIUS * 1.5, MARKER_RADIUS * RING_OUT, 28);
const RING_MAT = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false, fog: false });
let fullDistance = 4.5;                           // set from the scene's size in updateFullDistance()
// How far a marker may be and still draw in full: half the scene's diagonal,
// so a 6 m room and a 40 m courtyard both thin by distance.
function updateFullDistance() {
  const box = new THREE.Box3();
  for (const e of loaded.values()) if (e.model && e.group.visible && e.model.imageMode !== 'sphere') box.union(e.model.box.clone().applyMatrix4(e.group.matrixWorld));
  if (box.isEmpty()) box.set(new THREE.Vector3(-3, 0, -3), new THREE.Vector3(3, 3, 3));   // the default room
  fullDistance = Math.max(3, 0.5 * box.getSize(new THREE.Vector3()).length());
}

// ---- notes on a model --------------------------------------------------------
// A note keeps its place on the model it was left on (anchor.assetId). The server moves the stored anchor when the
// model's stored transform changes. A model may be drawn elsewhere than it is stored, while the person at this page moves
// it and has not saved. So each record's anchor is turned into the place on the model as drawn when the record arrives. A
// new note is sent with the transforms its points were measured against (drawnTransforms), and the server turns them into
// the stored place. An entry has `stored`, the transform last heard; `drawnAt`, the one its notes are placed by; and
// `shownAt`, the one drawn, which it has also while nothing is stored yet.
function toDrawn(record) {
  const e = loaded.get(record.anchor.assetId);
  if (e?.drawnAt) Object.assign(record.anchor, carry(record.anchor, e.stored, e.drawnAt));
  return record;
}
/** The transforms at which these assets are drawn now, by id. */
const drawnTransforms = (ids) => Object.fromEntries(ids.filter((id) => loaded.get(id)?.shownAt).map((id) => [id, { ...loaded.get(id).shownAt }]));
/**
 * The server's message about a new note came, and the page has the note already from the answer to its own upload. That
 * answer may have overtaken the message about a model's move, and then the note was carried once too often. The messages
 * keep the server's order, so the place in this one is right.
 */
function placeAgain(record) {
  const m = markers.get(record.id);
  if (!m) return;
  m.record.anchor = toDrawn(record).anchor;
  if (!m.mesh.userData.bunch && !m.mesh.userData.reply) m.mesh.position.copy(record.anchor);
}
/** A model was given another transform: its notes go along in the same frame, not when the server's records come. */
function moveNotes(assetId, from, to) {
  if (!isPlaced(from) || !isPlaced(to)) return;
  for (const { mesh, record } of markers.values()) {
    if (record.anchor.assetId !== assetId) continue;
    const { x, y, z } = record.anchor, p = carry(record.anchor, from, to);
    Object.assign(record.anchor, p);
    if (mesh.userData.bunch) { mesh.position.x += p.x - x; mesh.position.y += p.y - y; mesh.position.z += p.z - z; }   // drawn a little off its anchor
    else if (!mesh.userData.reply) mesh.position.copy(p);     // a reply stands above its parent, and follows it
  }
  frameNo = 0;                                              // bunches are formed again in the next frame, from the new places
}
/** Whether the model a note is on is in the project and shown. A note on no model has nothing to go with. */
function onShownItem(record) {
  const id = record.anchor.assetId;
  return !id || !!loaded.get(id)?.group.visible;
}
/** Whether the page draws proposed notes now (derived.js). Beside them it draws no spoken note; it still has them all. */
const drawsProposals = () => DERIVED && renderer.xr.isPresenting;
const shown = (record) => !drawsProposals() && inTime(record) && onShownItem(record);
/** Models came, went, or were shown or hidden: their notes with them. */
function refreshNotes() {
  applyLayerFilter();
  if (playingId && !markers.get(playingId)?.mesh.visible) stopAll('hidden');
  frameNo = 0;
  renderList();
}

function addMarker(record) {
  if (markers.has(record.id)) return;
  toDrawn(record);
  const mesh = new THREE.Mesh(
    new THREE.SphereGeometry(MARKER_RADIUS, 20, 14),
    new THREE.MeshStandardMaterial({ color: markerColor(record), emissive: markerColor(record), emissiveIntensity: 0.35, fog: false }),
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
    const active = VISITOR || record.stage === hud.layer.value;   // layers are an operator's working view; a visitor sees every clip alike
    mesh.material.opacity = active ? 1 : 0.25;
    mesh.material.transparent = true;
    mesh.userData.baseScale = active ? 1 : 0.7;
    mesh.userData.layerActive = active;
    mesh.visible = shown(record);
  }
  updateYearBounds();
}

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
    m.mesh.visible = shown(m.record);
    if (!m.mesh.visible && m.sound.isPlaying) { m.sound.stop(); if (playingId === m.record.id) stopAll(); }
  }
  updateYearBounds();
  renderList();
  if (!hud.timeAll.checked) say('status.yearView', { year: hud.year.value, n: [...markers.values()].filter((m) => m.mesh.visible).length, total: markers.size });
}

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
  const sources = renderer.xr.isPresenting ? xrControllers.filter(playsNotes) : captured() ? [camera] : [];   // only the ray that plays opens a bunch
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
      const full = fullSet.has(m.record.id) || m.mesh.userData.playing || m.mesh.userData.hover || !!m.mesh.userData.freshAt || m.dist < PLAY_DISTANCE * 1.5;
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
    if (mesh.userData.freshAt) growFresh(mesh, now);
    else if (mesh.userData.bloomUntil) {                                   // commit cue: swell and settle
      const left = (mesh.userData.bloomUntil - now) / BLOOM_MS;
      if (left <= 0) { delete mesh.userData.bloomUntil; if (!mesh.userData.playing && !mesh.userData.hover) mesh.material.emissiveIntensity = mesh.userData.near ? 0.6 : 0.35; }
      else mesh.scale.multiplyScalar(1 + 1.2 * Math.sin((1 - left) * Math.PI));
    }
  }
}

// A note the wearer just saved must be found at a glance from a chair, also on a thing across the room, where a mark of the
// usual size is a grey dot. So for FRESH_MS it is drawn larger and bright, and then it settles to the look of any other
// note. This takes the place of the short swell of bloom(), which is over before the eye comes to it; the glow that bloom()
// gives stays until the note settles.
const FRESH_IN_MS = 200, FRESH_OUT_MS = 800;
function freshNote(id) { const m = markers.get(id); if (m) m.mesh.userData.freshAt = performance.now(); }
function growFresh(mesh, now) {
  const u = mesh.userData, age = now - u.freshAt;
  if (age >= FRESH_MS) { delete u.freshAt; delete u.bloomUntil; mesh.material.emissiveIntensity = u.playing || u.hover ? 1.0 : u.near ? 0.6 : 0.35; return; }
  const k = THREE.MathUtils.smoothstep(age, 0, FRESH_IN_MS) * (1 - THREE.MathUtils.smoothstep(age, FRESH_MS - FRESH_OUT_MS, FRESH_MS));
  mesh.scale.multiplyScalar(1 + (FRESH_SIZE - 1) * k);
}
/** Whether a mark of this radius at `point` would cover or touch a fresh note, as seen from the head. */
const _eye = new THREE.Vector3(), _toPoint = new THREE.Vector3(), _toFresh = new THREE.Vector3();
function onFreshNote(point, radius) {
  camera.getWorldPosition(_eye); _toPoint.copy(point).sub(_eye);
  for (const { mesh } of markers.values()) {
    if (!mesh.userData.freshAt || !mesh.visible) continue;
    _toFresh.copy(mesh.position).sub(_eye);
    const wide = Math.atan2(radius, _toPoint.length()) + Math.atan2(mesh.scale.x * MARKER_RADIUS * RING_OUT, _toFresh.length());
    if (_toPoint.angleTo(_toFresh) < wide) return true;
  }
  return false;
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
const PLAYING_KEYS = new Set(['status.playing', 'status.playingOn', 'status.hoverStop']);   // status lines about the note that is playing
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
  if (messaging) return;                                     // a message to the laptop is recording: a note would play into it. It is sent first.
  if (spoken.sound || spoken.loading) return;                // a spoken reply (talk mode) is playing or about to: a note would play over it
  if (recOpts.via === 'session' && noteRunning()) { setReleaseAt(performance.now()); endRecording('playback'); }   // the always-on note ends here, so the played clip is not recorded into it
  if (listener.context.state === 'suspended') listener.context.resume();
  if (playingId === id) { stopAll('click'); say('status.stopped'); return; }   // click the playing marker again to stop
  stopAll('other');
  m.sound.onEnded = () => { m.sound.isPlaying = false; ghost.hide(); viewpoint.hide(); if (playingId === id) { log('play:stop', { id, reason: 'ended' }); playingId = null; m.mesh.userData.playing = false; m.mesh.material.emissiveIntensity = 0.35; renderList(); if (PLAYING_KEYS.has(statusLine?.key)) refreshIdleStatus(); } };   // the "playing" line goes with the sound; any other line stays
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
  if (VISITOR) return say('status.eraseAskHost');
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
  } catch (e) { setStatus('delete failed: ' + e.message, { failed: true }); }
}

// Hover: the marker under the crosshair (desktop) or under the ray of the hand or controller that plays (XR).
// A left select starts a message (main.js), with hands and with controllers alike, so the left ray gives no play
// label and opens no bunch (layoutBunches). Its aim memory is still kept up to date.
const playsNotes = (source) => source.userData.handedness !== 'left';
// Closing thumb and finger moves the hand, and the ray with it: a mark that was aimed at steadily could lose the pinch
// to its neighbour or to nothing in the last moment (14 Dec 2026). So each hand's ray has its own short memory, written
// by the hover pass once a frame: the mark the ray is on and since when, and the mark it last left and when. The memory
// is used only where a pinch cannot start a recording (hands, with the wrist microphone or the voice as the way to
// record); with controllers, or with the pinch as the way to record, the pinch acts on what the ray is on now.
// A ray that has rested on a mark for SETTLE_MS is there on purpose; a slip during the pinch takes a frame or two (12 ms,
// measured 17 Dec 2026). The select arrives before the frame's hover pass, so a slip in the same frame is one the memory
// has not seen: the ray reads off the mark while the memory still has it on (in the emulated headset two of six replays
// of one real pinch missed this way). A mark the ray left for nothing keeps the pinch for HOLD_MS; one it left for a
// neighbour, only for a slip's time, since the neighbour may be where the wearer went on purpose.
const aimMemory = new Map();                            // controller -> { id, since, seen, was: { id, left } }
const SETTLE_MS = 100, HOLD_MS = 250;
function rememberAim(source, now) {
  let h = aimMemory.get(source); if (!h) aimMemory.set(source, h = { id: null, since: now, seen: now, was: null });
  const id = aimMarker(source);
  if (id !== h.id) { if (h.id && now - h.since >= SETTLE_MS) h.was = { id: h.id, left: now }; h.id = id; h.since = now; }
  h.seen = now;
  return id;
}
function pickForPinch(source) {
  const now = performance.now(), hit = aimMarker(source), h = aimMemory.get(source);
  const live = (id) => !!id && !!markers.get(id)?.mesh.visible;   // a mark hidden by the time filter is not a target
  // The log says what the pinch saw: the mark under the ray now, the one the memory has the ray on and for how long, the
  // one it last left and how long ago, and which the pinch took, so a missed pinch in a trace can be read without guessing.
  const taken = (id, why) => { log('pinch', { hand: source.userData.handedness, hit, on: h?.id ?? null, onMs: h ? Math.round(now - h.since) : null, was: h?.was?.id ?? null, leftMs: h?.was ? Math.round(now - h.was.left) : null, hands: handsPresent(), mode: recordMode(), took: id, why }); return id; };
  if (!handsPresent() || recordMode() === 'pinch' || !h || now - h.seen > HOLD_MS) return taken(hit, 'now');   // no memory, or a stale one (frames stalled)
  const w = h.was;
  if (hit && hit === h.id) {   // the ray is on the mark the hover pass last saw it on (on nothing, as both, is not a match: the mark just left still counts below)
    if (hit && w && live(w.id) && now - w.left < SETTLE_MS) return taken(w.id, 'held');   // onto this neighbour a moment ago, off a mark held on purpose: a slip
    return taken(hit, 'now');
  }
  // The ray moved since the hover pass last looked, a frame ago: off the mark the memory has it on, or onto a mark.
  if (live(h.id) && now - h.since >= SETTLE_MS) return taken(h.id, 'left this frame');   // the mark it rested on, left in this frame, onto nothing or onto a neighbour
  if (w && live(w.id) && w.id !== hit && now - w.left < (hit ? SETTLE_MS : HOLD_MS)) return taken(w.id, 'held');   // left a held mark a moment ago, for nothing or, within a slip's time, for a neighbour
  return taken(hit, 'now');
}
let hoverId = null;
function updateHover() {
  let id = null;
  if (renderer.xr.isPresenting) { const now = performance.now(); for (const c of xrControllers) { const hit = rememberAim(c, now); if (hit && !id && playsNotes(c)) id = hit; } }
  else if (captured()) id = aimMarker(camera);
  if (id === hoverId) return;
  const prev = markers.get(hoverId);
  if (prev) { prev.mesh.userData.hover = false; prev.mesh.material.emissiveIntensity = prev.mesh.userData.playing || prev.mesh.userData.bloomUntil ? 1.0 : 0.35; }   // bloomUntil: just saved, and bright until it settles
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
// In the headset, whether a point is within NEAR_VIEW_DEG of the head's forward direction, seen from `head`. A note
// behind the wearer is not "near": its label would ask for a pinch at something the wearer cannot see. The note that is
// near already (`kept`) stays near out to NEAR_KEEP_DEG, so the label does not come and go at the edge. On the flat page
// every direction counts, as before: there the near label only previews the note.
const NEAR_VIEW_COS = Math.cos(THREE.MathUtils.degToRad(NEAR_VIEW_DEG)), NEAR_KEEP_COS = Math.cos(THREE.MathUtils.degToRad(NEAR_KEEP_DEG));
const _look = new THREE.Vector3(), _toNote = new THREE.Vector3();
function inView(point, head, kept = false) {
  if (!renderer.xr.isPresenting) return true;
  camera.getWorldDirection(_look);
  _toNote.copy(point).sub(head);
  const d = _toNote.length();
  return d < 1e-6 || _toNote.dot(_look) / d >= (kept ? NEAR_KEEP_COS : NEAR_VIEW_COS);
}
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
    li.className = (record.id === playingId ? 'playing ' : '') + (VISITOR || record.stage === hud.layer.value ? '' : 'dim ') + (record.id === hotId ? 'hot ' : '') + (record.parent && markers.has(record.parent) ? 'reply' : '');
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
    li.innerHTML = `<button class="play" title="${esc(T('list.play'))}">${record.id === playingId ? '■' : '▶'}</button><span class="sw" style="background:${sw}" title="${esc(when)}"></span><span class="who" title="${esc(T('list.turnTo'))}">${esc(record.author)}</span><span class="meta" title="${esc([when, record.anchor.objectId ? T('list.onObject', { object: record.anchor.objectId }) : ''].filter(Boolean).join(' · '))}">${record.stage !== 'default' ? esc(record.stage) + ' · ' : ''}${record.period ? '' : esc(when) + ' · '}${fmtDur(record.durationMs)}${photos ? ' · ' + photos : ''}</span>${badges}<button class="del${armed ? ' armed' : ''}" title="${armed ? 'click again to erase' : 'erase (asks twice)'}">${armed ? 'erase?' : '✕'}</button>${prompt}${text}${note}`;
    li.querySelector('.play').addEventListener('click', () => play(record.id));
    li.querySelector('.who').addEventListener('click', () => focusMarker(record.id));
    li.querySelector('.del').addEventListener('click', () => armDelete(record.id, 'click ✕ again to erase this clip'));
    li.querySelector('.retry')?.addEventListener('click', () => annotationsApi.transcribe(project.id, record.id).catch((e) => setStatus('retry failed: ' + e.message, { failed: true })));
    li.querySelector('.asHeard')?.addEventListener('click', () => annotationsApi.transcribe(project.id, record.id, { language: tr.heard }).then(() => setStatus('transcribing again as ' + langName(tr.heard))).catch((e) => setStatus('retry failed: ' + e.message, { failed: true })));
    li.addEventListener('mouseenter', () => { const m = markers.get(record.id); if (m) m.mesh.material.emissiveIntensity = 0.9; });
    li.addEventListener('mouseleave', () => { const m = markers.get(record.id); if (m && !m.mesh.userData.playing) m.mesh.material.emissiveIntensity = 0.35; });
    ul.appendChild(li);
  }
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
/** The models and the stand-in room, as the aim rays test them. */
function aimTargets(meshesOnly = false) {
  const targets = [];
  for (const e of loaded.values()) {
    if (!e.model || !e.group.visible || e.model.kind === 'splat') continue;
    if (meshesOnly && e.model.kind === 'points') continue;
    if (e.model.kind === 'points' && e.model.count > 3_000_000) continue;   // brute-force raycast on huge clouds stalls the frame
    targets.push(e.model.object);
  }
  if (room.visible) targets.push(room);
  return targets;
}
/** The nearest hit of raycaster's ray on the scene, or null. */
function aimHit() {
  const targets = aimTargets();
  let hit = targets.length ? raycaster.intersectObjects(targets, true).find((h) => h.object.type !== 'GridHelper') || null : null;
  // Gaussian splats: our own cone test against sampled centres; keep whichever hit is nearest
  for (const e of loaded.values()) {
    if (!e.model?.hitTest || !e.group.visible) continue;
    const p = e.model.hitTest(raycaster.ray);
    if (!p) continue;
    const d = p.distanceTo(raycaster.ray.origin);
    if (!hit || d < hit.distance) hit = { point: p, object: e.model.object, distance: d };
  }
  return hit;
}
/** The object that names a mesh: the mesh itself, or its nearest named ancestor. */
function namedNode(o) {
  while (!o.name && o.parent && o.parent !== scene) o = o.parent;
  return o;
}
/** The id of the asset an object belongs to; undefined for the default room. */
function assetOf(o) {
  while (o && o.parent !== assetsRoot) o = o.parent;
  if (o) for (const [id, e] of loaded) if (e.group === o) return id;
}
/**
 * The name of the thing an object belongs to, as a note has it in `objectId`: the mesh's own name, unless it is a generic
 * exporter name (mesh_0, Object_12, node3…), in which case the asset's name.
 */
function objectIdOf(o) {
  const { name } = namedNode(o);
  if (name && !GENERIC_NAME.test(name)) return name;
  let g = o; while (g && g.parent !== assetsRoot) g = g.parent;
  return g?.name ? g.name.replace(/\.[^.]+$/, '') : name || undefined;    // asset file name without extension
}
function aimResult(hit, source) {
  if (hit) return { point: hit.point.clone(), objectId: objectIdOf(hit.object), assetId: assetOf(hit.object) };
  const ahead = source === camera ? FALLBACK_AHEAD.camera : FALLBACK_AHEAD.controller;
  return { point: raycaster.ray.at(ahead, new THREE.Vector3()), objectId: undefined };
}
function aimPoint(source) {
  aimRay(source);
  return aimResult(aimHit(), source);
}

// ---- what the head is aimed at while a person speaks --------------------------
// The head's centre ray often passes beside a thin object (a pipe, a vase, a lamp) and hits the wall behind it, and
// the note went to the wall. In 9 worn clips that name an object, the named object's nearest part was within 10
// degrees of the head ray in 7 and within 5 degrees in 5; 4 degrees was too narrow. So when the centre ray hits
// background or nothing, an object whose nearest part is within ABOUT_CONE of the ray, and which is not hidden behind
// something nearer, is what the head is aimed at. Only the head's aim for a note uses this: hand rays, placement,
// the cursor and picking use aimPoint as it is.
const ABOUT_CONE = THREE.MathUtils.degToRad(10);
// Objects that came within NEAR_CONE of the head ray during a note are sent with it. The server moves the note to one
// of them when the transcript names it (shared/name-words.js).
const NEAR_CONE = THREE.MathUtils.degToRad(30);
// The cone is for things that are thin as seen from the head, which the centre ray misses easily. A large thing is
// easy to hit, so the cone leaves it alone: the second-largest side of its box must look narrower than THIN_DEG from
// the head. In a furnished room (15 Dec 2026) a 1.3 m by 1.15 m piece of furniture 3.2 m away (20 degrees) took
// notes about the bare wall above it. A frame 0.6 m by 1.3 m at 3.2 m (11 degrees) and a lamp 0.24 m wide stay in.
// The 30 degree list for the words keeps every object.
const THIN_DEG = THREE.MathUtils.degToRad(15);
// The object may lie up to BEYOND_M beyond the point where the centre ray met background. A thin thing standing in a
// corner, with the head aimed to its side, has the side wall nearer than itself (15 Dec 2026, a furnished room), and
// an object that had to be nearer than the centre hit lost the note to that wall. Something hidden behind a wall is
// still left out: the ray toward the object must meet nothing nearer than the object.
const BEYOND_M = 1;
// "Background" is decided by size: an object whose box spans more than BACKGROUND_SHARE of the scene's extent on two
// axes or more (a wall, a floor, a whole scan in one mesh). In the stand-in room these are the floor and the walls.
const BACKGROUND_SHARE = 0.5;

// Each named object's world box, computed once per arrangement of the models and kept until a model is added,
// removed, shown, hidden or moved (`key` holds what that is compared against). The key holds each asset's group and
// model object themselves: opening another project and coming back builds new ones with the same ids, matrices and
// visibility, and an index of the old, disposed ones kept the cone from running and the sizes from being sent.
const objects = { key: [], list: [], byNode: new Map() };
function objectIndex() {
  const key = [room.visible ? 1 : 0];
  for (const [id, e] of loaded) { key.push(id, e.group, e.model?.object ?? null, e.group.visible ? 1 : 0); key.push(...e.group.matrixWorld.elements); }
  if (key.length === objects.key.length && key.every((v, i) => v === objects.key[i])) return objects;
  objects.key = key; objects.list = []; objects.byNode.clear();
  const roots = [];
  for (const e of loaded.values()) if (e.model?.kind === 'mesh' && e.group.visible && e.model.imageMode !== 'sphere') roots.push(e.model.object);
  if (room.visible) roots.push(room);
  const extent = new THREE.Box3(), mb = new THREE.Box3();
  for (const r of roots) {
    r.updateWorldMatrix(true, true);
    r.traverse((o) => {
      if (!o.isMesh || !o.geometry?.attributes?.position) return;
      // Instanced and skinned meshes: the geometry's box is one instance, or the mesh at rest. Their own box covers
      // every instance, or the pose.
      let local;
      if (o.isInstancedMesh || o.isSkinnedMesh) { o.computeBoundingBox(); local = o.boundingBox; }
      else { if (!o.geometry.boundingBox) o.geometry.computeBoundingBox(); local = o.geometry.boundingBox; }
      // A mesh with no vertices has an empty box, and its angles would be NaN: it is left out.
      if (!local || local.isEmpty() || ![local.min.x, local.min.y, local.min.z, local.max.x, local.max.y, local.max.z].every(Number.isFinite)) return;
      const node = namedNode(o);
      let entry = objects.byNode.get(node);
      if (!entry) { entry = { node, name: node.name, box: new THREE.Box3(), sphere: new THREE.Sphere() }; objects.byNode.set(node, entry); objects.list.push(entry); }
      mb.copy(local).applyMatrix4(o.matrixWorld);
      entry.box.union(mb); extent.union(mb);
    });
  }
  const size = extent.getSize(new THREE.Vector3()), s = new THREE.Vector3();
  for (const e of objects.list) {
    e.box.getSize(s);
    e.background = (s.x > BACKGROUND_SHARE * size.x) + (s.y > BACKGROUND_SHARE * size.y) + (s.z > BACKGROUND_SHARE * size.z) >= 2;
    e.candidate = !e.background && !!e.name && !GENERIC_NAME.test(e.name);
    e.box.getBoundingSphere(e.sphere);
  }
  return objects;
}

/** The thing that notes would name `id`: { box, nodes, background }, or null when nothing that is shown has that name. A splat or a point cloud is one thing, without nodes. */
function thingNamed(id) {
  const parts = objectIndex().list.filter((e) => objectIdOf(e.node) === id);
  if (parts.length) return { box: parts.reduce((b, e) => b.union(e.box), new THREE.Box3()), nodes: parts.map((e) => e.node), background: parts.some((e) => e.background) };
  for (const e of loaded.values()) if (e.model && e.model.kind !== 'mesh' && e.group.visible && e.group.name.replace(/\.[^.]+$/, '') === id) return { box: e.model.box.clone().applyMatrix4(e.group.matrixWorld), nodes: [], background: false };
  return null;
}

// The point of a box nearest a ray (a half-line) in angle as seen from the ray's origin. Each point of the ray has a
// nearest point of the box; the one of those at the smallest angle is found by a ternary search along the part of the
// ray beside the box, in ROUNDS steps. The point nearest in distance is not enough: for a box that reaches away from
// the head, such as the top of a cupboard below the ray, it lay 10.2 degrees off where the box's far edge was 8.0.
const ROUNDS = 12;
const _np = new THREE.Vector3(), _nd = new THREE.Vector3(), _corner = new THREE.Vector3();
function boxAngleAt(ray, box, t, out) {
  box.clampPoint(ray.at(t, _np), out);
  _nd.subVectors(out, ray.origin);
  const len = _nd.length();
  return len < 1e-9 ? 0 : _nd.dot(ray.direction) / len;            // the cosine: larger is nearer in angle
}
function nearestOnBox(ray, box, out) {
  let lo = Infinity, hi = 0;
  for (let i = 0; i < 8; i++) {
    _corner.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z);
    const t = _nd.subVectors(_corner, ray.origin).dot(ray.direction);
    lo = Math.min(lo, t); hi = Math.max(hi, t);
  }
  lo = Math.max(0, lo); hi = Math.max(lo, hi);
  for (let i = 0; i < ROUNDS; i++) {
    const a = lo + (hi - lo) / 3, b = hi - (hi - lo) / 3;
    if (boxAngleAt(ray, box, a, out) < boxAngleAt(ray, box, b, out)) lo = a; else hi = b;
  }
  boxAngleAt(ray, box, (lo + hi) / 2, out);
  return out;
}
/** Angle in radians from the ray to an object's nearest part (its box), and that point; Infinity for a box around the ray's origin. */
function angleTo(ray, e, out) {
  if (e.box.containsPoint(ray.origin)) return Infinity;        // a thing one stands inside is not in front of the head
  const d = _nd.subVectors(e.sphere.center, ray.origin).length();
  if (d > raycaster.far + e.sphere.radius) return Infinity;
  // the whole box is further off than the cone that matters: skip the nearest-point rounds
  const rough = Math.acos(THREE.MathUtils.clamp(_nd.divideScalar(d || 1).dot(ray.direction), -1, 1)) - Math.asin(Math.min(1, e.sphere.radius / (d || 1)));
  if (rough > NEAR_CONE) return Infinity;
  nearestOnBox(ray, e.box, out);
  _nd.subVectors(out, ray.origin);
  const len = _nd.length();
  return len < 1e-6 ? 0 : Math.acos(THREE.MathUtils.clamp(_nd.dot(ray.direction) / len, -1, 1));
}
const coneCaster = new THREE.Raycaster();
coneCaster.far = raycaster.far; coneCaster.params.Points.threshold = raycaster.params.Points.threshold;
const isIn = (o, node) => { for (; o; o = o.parent) if (o === node) return true; return false; };
const _cp = new THREE.Vector3(), _hits = [], _q = new THREE.Vector3(), _c = new THREE.Vector3();
const largest = (box) => { box.getSize(_q); return Math.max(_q.x, _q.y, _q.z); };
/** Whether the object looks thin from `origin`: the second-largest side of its box against its distance, under THIN_DEG. */
function thinFrom(e, origin) {
  e.box.getSize(_q);
  const second = _q.x + _q.y + _q.z - Math.max(_q.x, _q.y, _q.z) - Math.min(_q.x, _q.y, _q.z);
  return 2 * Math.atan2(second / 2, e.sphere.center.distanceTo(origin)) < THIN_DEG;
}

// A point of the object itself near the ray, from `origin`, given `p`, the point of its box nearest the ray. A box is
// often mostly empty: a vase on a wide base, a lamp with a shade, anything slanted. A ray toward `p` then passes the
// object (15 Dec 2026: in a furnished room the cone took the object in 1 of 24 aims, because these rays went on to
// the wall). So rays are cast at the object alone, toward points from `p` to the middle of its box in TRIES steps; at
// the first that hits, BISECT halvings between it and the step before bring the point back toward `p`. Each such ray
// tests one object, not the scene.
const TRIES = 8, BISECT = 3;
function pointOn(e, origin, p) {
  e.box.getCenter(_c);
  const at = (f) => { _q.lerpVectors(p, _c, f); coneCaster.ray.origin.copy(origin); coneCaster.ray.direction.subVectors(_q, origin).normalize(); return coneCaster.intersectObject(e.node, true)[0] || null; };
  let lo = 0, hit = null;
  for (let i = 0; i <= TRIES && !hit; i++) { hit = at(i / TRIES); if (!hit) lo = i / TRIES; else if (i === 0) return hit; }
  if (!hit) return null;
  let hi = lo + 1 / TRIES;
  for (let i = 0; i < BISECT; i++) { const mid = (lo + hi) / 2, h = at(mid); if (h) { hit = h; hi = mid; } else lo = mid; }
  return hit;
}
const angleOf = (ray, point) => _q.subVectors(point, ray.origin).angleTo(ray.direction);

/**
 * What the head is aimed at for deciding what a note is about. `plain` is aimPoint's answer, for the cursor. `about`
 * is the same unless the centre ray hit background or nothing and an object lies within ABOUT_CONE: then it is that
 * object, at a point of it near the ray, with `by: 'cone'`. Both carry `size` (the largest side of the object's box,
 * metres) and `background` when the object is known. With `near` (a Map) every candidate object within NEAR_CONE is
 * kept there with the smallest angle seen, the head ray then and the direction to the object's box.
 */
function headAim(source, near) {
  aimRay(source);
  const hit = aimHit();
  const plain = aimResult(hit, source);
  plain.hit = !!hit;                                           // false: the point is only a fixed distance along the ray
  const idx = objectIndex();
  const centre = hit && idx.byNode.get(namedNode(hit.object));
  if (centre) { plain.size = largest(centre.box); if (centre.background) plain.background = true; }
  const open = !hit || !!centre?.background;
  if (!open && !near) return { plain, about: plain };
  const ray = raycaster.ray;
  _hits.length = 0;
  for (const e of idx.list) {
    if (!e.candidate) continue;
    const ang = angleTo(ray, e, _cp);
    if (!(ang <= NEAR_CONE)) continue;                         // written so that a NaN angle is left out too
    if (near) {
      const k = near.get(e.node);
      if (!k || ang < k.angle) near.set(e.node, { name: e.name, node: e.node, assetId: assetOf(e.node), angle: ang, origin: ray.origin.clone(), ray: ray.direction.clone(), p: _cp.clone() });
    }
    if (open && ang <= ABOUT_CONE && thinFrom(e, ray.origin)) _hits.push({ e, ang, p: _cp.clone() });
  }
  if (!_hits.length) return { plain, about: plain };
  _hits.sort((a, b) => a.ang - b.ang);
  // The nearest in angle first, at most three. Each needs a point of the object itself within the cone, and one ray
  // toward that point must reach this object before anything else and before the centre ray's own hit.
  const targets = aimTargets(true);                            // point clouds are left out: their points would hide a thin thing behind them
  for (const { e, p } of _hits.slice(0, 3)) {
    const on = pointOn(e, ray.origin, p);
    if (!on || !(angleOf(ray, on.point) <= ABOUT_CONE)) continue;
    coneCaster.ray.origin.copy(ray.origin);
    coneCaster.ray.direction.subVectors(on.point, ray.origin).normalize();
    // The point may lie on an edge of the object. A ray at the whole scene toward an edge can pass it by a rounding
    // error where the ray at the object alone hit it (15 Dec 2026: a frame on a wall, aimed 9 degrees off its middle,
    // its edge 4.2 degrees off the ray, lost to the wall behind it 1 cm further on). So what counts is that nothing
    // else is nearer than the point.
    const first = coneCaster.intersectObjects(targets, true).find((h) => h.object.type !== 'GridHelper');
    const clear = !first || isIn(first.object, e.node) || first.distance > on.distance - 0.005;
    if (clear && (!hit || on.distance < hit.distance + BEYOND_M)) return { plain, about: { point: on.point.clone(), objectId: e.name, assetId: assetOf(e.node), by: 'cone', size: largest(e.box) } };
  }
  return { plain, about: plain };
}
/**
 * The objects kept in `near` by headAim, as the note sends them, nearest first, at most 20: name; the angle in degrees
 * between the head ray and a point of the object, at the moment its box was nearest the ray; that point; and the
 * largest side of its box in metres. When no ray finds the object, the point and angle are its box's.
 */
function nearObjects(near) {
  objectIndex();                                               // a model may have moved since the last frame
  const out = [];
  for (const k of [...near.values()].sort((a, b) => a.angle - b.angle).slice(0, 20)) {
    const e = objects.byNode.get(k.node);
    const on = e ? pointOn(e, k.origin, k.p) : null;
    const p = on ? on.point : k.p, ray = new THREE.Ray(k.origin, k.ray);
    const deg = THREE.MathUtils.radToDeg(on ? angleOf(ray, p) : k.angle);
    if (!Number.isFinite(deg) || ![p.x, p.y, p.z].every(Number.isFinite)) continue;
    out.push({ objectId: k.name, assetId: k.assetId, angle: +deg.toFixed(1), x: p.x, y: p.y, z: p.z, size: e ? +largest(e.box).toFixed(3) : undefined });
  }
  return out;
}

let playStartedAt = 0;

// main.js clears the drawn period bands (a new interface language) through this, because it cannot assign bindings that
// playback.js owns.
function forgetBands() { shownBands = null; }

export {
  markers, markerGroup, fullDistance, updateFullDistance, addMarker, removeMarker, clearMarkers, updateCount, recolour,
  applyLayerFilter, shown, drawsProposals, toDrawn, drawnTransforms, placeAgain, moveNotes, refreshNotes, updateYearBounds, applyTime, scaleMarkers, tmpV, bloom, freshNote, onFreshNote, playingId, playStartedAt, stopAll, play,
  armDelete, pickForPinch, hoverId, updateHover, nearId, setNear, refreshIdleStatus, focusMarker, renderList,
  forgetBands, raycaster, aimRay, aimMarker, aimPoint, headAim, nearObjects, playsNotes, inView,
  objectIndex, thingNamed, aimTargets, isIn as belongsTo,
};
