// Proposed notes in the room (?derived=1). A pipeline outside the tool reads a recorded session and proposes notes; the
// server keeps them (docs/SCHEMA.md, "Proposals"). With this switch the page draws the kept ones in a headset session, each
// on what it is about, so that a wearer can look at one and answer aloud while the page records as usual. The page then
// draws no spoken note, neither an earlier one nor the one being spoken (`shown` in playback.js, placeProvisional in
// capture.js). Without the switch nothing here runs.
//
// A mark is a flat diamond that faces the wearer, in a colour that no spoken note has. It is in no list that the page aims
// at, so a pinch on it does nothing. A line joins the things that one proposal is about together, with a small round mark
// (a bead) in the middle of each piece. The words of a proposal show on one card, beside the one mark the head rests on. When
// the head leaves a mark, the session log gets the remark's id and how long the head was on it. When a remark of the wearer
// with a voice in it is saved, the log gets the proposal whose card was up while it was spoken, and the marks of that one
// turn dark with a white tick: it is answered, until that note is erased or withdrawn.
//
// This file and main.js import each other. That works only while nothing here reads an import from main.js
// or from capture.js, playback.js, panel.js or travel.js while the file loads: use them inside functions only.

import * as THREE from 'three';
import { PLACE } from '../../shared/side-arrows.js';
import { proposals as proposalsApi } from './api.js';
import { markers, thingNamed, belongsTo, aimTargets, objectIndex } from './playback.js';
import { bodyFacing } from './travel.js';
import { headsetWorn } from './headset-off.js';
import { xrPanel } from './panel.js';
import { DERIVED, renderer, project, loaded, log } from './main.js';

// Sizes are degrees as seen from the head, so that a mark reads the same at 1.5 m and at 3.5 m.
const MARK_DEG = 0.9, MAIN = 1.5, EDGE = 1.4;      // from the middle of a mark to its corner; the main thing of several is MAIN times as large; the dark edge reaches EDGE times as far
const BEAD = 0.5;                                  // the small round mark on the line between several things, against the mark of one
const GROWN = 1.25;                               // the marks of the proposal the head is on, whose edge turns white
const GAP_DEG = 4;                                // a mark without a point stands at least this far from every other: a head can choose between them
const REST_DEG = 5, KEEP_DEG = 7, SWITCH_DEG = 1.5;   // the head is on the nearest mark within REST; it stays on it out to KEEP, unless another is nearer by SWITCH
const SHOW_MS = 150, LOOK_MS = 300;                // the card comes after this long, so that a head passing by brings up none; a look is logged from this long
const ENTRY_MS = 1500;                             // the card of a mark that was straight ahead when the session began comes only after this long: nobody chose to look at it yet
const GAP_MS = 1000;                              // no frame for longer than this: the headset slept or was away, and the look ended with the frame before
const PX = 40;                                     // pixels of a text to one degree
const LABEL = { font: '600 28px system-ui, sans-serif', row: 36, wide: 12, rows: 3 };   // capitals of about 0.5 degrees
const CARD = { font: '57px system-ui, sans-serif', row: 74, wide: 26, rows: 10 };       // capitals of about 1.0 degree; so wide that it fits between a side arrow and a mark in the middle of the view
const LINE_M = 0.0035, LINE_EDGE_M = 0.0065;       // half the width of a line between marks, metres
const COLOR = 0xff5ad9, TEXT_COLOR = '#ff9be8';

const rad = THREE.MathUtils.degToRad, deg = THREE.MathUtils.radToDeg;
const group = new THREE.Group(); group.name = 'derived-notes'; group.visible = false;
// Lines and names are over the scene and under the aim mark (996), the panels (998 to 1000) and the side arrows (1001). The
// marks are over the panels, so that the status panel hides none of them, and the card is over the marks that it covers.
const ORDER = { line: 980, label: 985, mark: 1000.1, tick: 1000.3, card: 1000.5 };
const flat = (color, opacity = 1) => new THREE.MeshBasicMaterial({ color, opacity, transparent: true, depthTest: false, depthWrite: false, fog: false });
const FILL = flat(COLOR), DONE = flat(0x3c4450), DARK = flat(0x000000, 0.8), LIGHT = flat(0xffffff);   // DONE: of an answered proposal, whose marks also have a white tick
const FULL_GEO = new THREE.CircleGeometry(1, 4), HOLLOW_GEO = new THREE.RingGeometry(0.6, 1, 4), EDGE_GEO = new THREE.CircleGeometry(EDGE, 4);
const BEAD_GEO = new THREE.CircleGeometry(1, 20), BEAD_EDGE_GEO = new THREE.CircleGeometry(EDGE, 20);
const TICK_GEO = new THREE.ShapeGeometry(new THREE.Shape([[-0.5, 0.02], [-0.35, 0.17], [-0.12, -0.06], [0.34, 0.4], [0.49, 0.25], [-0.12, -0.36]].map(([x, y]) => new THREE.Vector2(x, y))));
const LINE_GEO = new THREE.CylinderGeometry(1, 1, 1, 8).rotateX(Math.PI / 2);   // one metre along z, and as thick as its scale says

let remarks = null, asked = 0;                     // the project's proposals; null until they were read
let notes = [];                                    // what is drawn: { id, text, name, marks: [{ thing, at, size, hollow, mesh }], beads: [{ at, size, mesh }], lines, stems, targets, label }
let builtFrom = null;                              // the list and the arrangement of the models that `notes` was made from
let rest = null;                                   // the head is on a mark: { note, at, since, last }, page times of the first and the latest frame of it, shown: that of the first frame with its card, and entry: it was on it when the marks came up
let entry = true;                                  // the marks of this headset session have not been up for a frame yet
let card = null;                                   // the card that shows: { note, at, x, y, above, mesh, w, h, rows }; above: where the status panel was to be when it was made
const looks = [], LOOKS_MAX = 1000;                // the looks with a card that are over, { id, shown, last }, for answerTo: a remark is paired when it ends
const answered = new Map();                        // the proposals that saved remarks answered, for as long as the page is open: by keyOf, the ids of the notes those were saved as
const keyOf = (id) => `${project.id} ${id}`;       // a remark's id is unique in its project only
/** Whether a proposal has an answer: a note that answers it is there, and was not withdrawn. */
const isAnswered = (id) => [...(answered.get(keyOf(id)) || [])].some((note) => markers.get(note)?.record.consent);
const missed = new Set();                       // the things named in proposals that are not in the scene, and the proposals that name no thing, each logged once

/** Reads the open project's proposals again. `opened`: another one is being opened, and the log still writes to the one before, where a look that ends here belongs. */
async function readDerived({ opened = false } = {}) {
  if (!DERIVED) return;
  if (opened) { leave(); looks.length = 0; clear(); remarks = null; missed.clear(); }
  if (!project) return;
  const mine = ++asked, { id } = project;
  try {
    const list = await proposalsApi.list(id);
    if (mine === asked && project?.id === id) remarks = list;
  } catch (e) { console.warn('proposals not read', e); }   // asked again with the next connection or headset session
}

function clear() {
  dropCard();
  for (const n of notes) dropBoard(n.label);
  group.clear(); notes = []; builtFrom = null;
}

const isText = (v) => typeof v === 'string', isTexts = (v) => Array.isArray(v) && v.every(isText);
const isPoint = (q) => isText(q?.on) && Array.isArray(q.at) && q.at.length === 3 && q.at.every(Number.isFinite);
/** The keys of a proposal that are read here, and the shape each must have. */
const SHAPE = { object: isText, objects: isTexts, points: (v) => Array.isArray(v) && v.length <= 2 && v.every(isPoint), part: isText, absent: isText };
/** Whether a stored remark has the shape that is read here. The database may hold one from before the server checked these keys. */
const isReadable = (r) => isText(r?.text) && !!r.proposal && Object.entries(SHAPE).every(([k, ok]) => (r.proposal[k] ?? null) === null || ok(r.proposal[k]));

/**
 * What a stored remark is drawn with, { id, text, p }, or null when it is not drawn. Until a person has reviewed it, that is
 * its proposal when the pipeline would keep it; a blind remark is judged before anybody sees its proposal, so it waits for
 * its first review. After a review it is what the person made of it. When they named another thing, what the proposal says
 * more closely (the places, the part, what was absent) was about the wrong one and goes. When they said that it is about a
 * spot, or about something that is not there, they named no thing: it stays where the proposal has it, at its points or on
 * its thing.
 */
function drawnAs({ id, text, state, blind, revealed, review: r, proposal: p }) {
  if (state === 'proposed') return p.keep && !(blind && !revealed) ? { id, text, p } : null;
  if (state === 'rejected' || !r?.keep) return null;
  const same = r.object === (p.object?.trim() || null) || ['absent', 'region'].includes(r.target);
  return { id, text: r.text, p: same ? p : { object: r.object } };
}

// ---- where the marks go --------------------------------------------------------

/** The places a proposal speaks of: { thing, at?, main?, hollow? }. A place without `at` is somewhere on the thing. Every one of its points is a place, also where two are on one thing or one is on none of the several things. */
function placesOf(p) {
  const points = p.points || [], several = [...new Set(p.objects)];
  if (!several.length) return points.length || !p.object ? points.map(({ on, at }) => ({ thing: on, at })) : [{ thing: p.object }];
  const on = (thing) => points.filter((q) => q.on === thing);
  return [...several.flatMap((thing) => (on(thing).length ? on(thing) : [{ on: thing }])), ...points.filter((q) => !several.includes(q.on))]
    .map(({ on: thing, at }) => ({ thing, at, main: !!p.main_told && thing === p.object, hollow: !!p.main_told && thing !== p.object }));
}

const caster = new THREE.Raycaster(); caster.far = 30; caster.firstHitOnly = true; caster.params.Points.threshold = 0.03;
const STEPS = 5, STEPS_WIDE = 7, STEEP_DEG = 35, TOP = 0.25;
/**
 * A place on a thing for a mark that has no point: the spot nearest the middle of the thing that the wearer sees from the
 * chair and that is `free` of other marks. Rays go from the head to points spread over the thing's box, those nearest the
 * middle first, and one counts when it meets the thing before anything else. The middle of a floor is under the wearer, so
 * for a wall, a floor or a ceiling the search begins no steeper than STEEP_DEG and then the way the body faces. A thing that
 * is hidden from the chair gets its mark at the top middle of its box.
 *
 * The middle of a table is the air or the bar between its legs. So a thing whose top is below the eye has its mark on top:
 * the rays go to the upper side of its box, and one counts when it meets the uppermost TOP of the thing. When no spot there
 * is free, one in the upper half of the thing is taken, and when none is free there either, the spot on top.
 */
function spotOn(thing, { eye, forward }, free) {
  const { box } = thing, middle = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3());
  const toward = middle.clone().sub(eye), pitch = deg(Math.atan2(toward.y, Math.hypot(toward.x, toward.z)));
  if (box.containsPoint(eye)) toward.copy(forward);
  else if (thing.background && Math.abs(pitch) > STEEP_DEG) toward.copy(forward).setY(Math.sign(pitch) * Math.tan(rad(STEEP_DEG)));
  const steps = (length) => (length < 0.02 ? 1 : thing.background ? STEPS_WIDE : STEPS), [nx, ny, nz] = size.toArray().map(steps);
  const targets = aimTargets(), all = Array.from({ length: ny }, (_, j) => box.min.y + (j + 0.5) / ny * size.y);
  /** Rays to points at these heights in the box, those nearest `to` first. Of the spots on the thing not under `least`: the first that is free, and the first of all. */
  const search = (heights, to, least = -Infinity) => {
    const points = [];
    for (let i = 0; i < nx; i++) for (const y of heights) for (let k = 0; k < nz; k++) points.push(new THREE.Vector3(box.min.x + (i + 0.5) / nx * size.x, y, box.min.z + (k + 0.5) / nz * size.z));
    let seen = null;
    for (const { dir } of points.map((p) => p.sub(eye).normalize()).map((dir) => ({ dir, off: dir.angleTo(to) })).sort((a, b) => a.off - b.off)) {
      caster.set(eye, dir);
      const hit = caster.intersectObjects(targets, true).find((h) => h.object.type !== 'GridHelper');
      if (!hit || hit.point.y < least || !thing.nodes.some((node) => belongsTo(hit.object, node))) continue;
      if (free(hit.point)) return { open: hit.point.clone(), seen };
      seen ||= hit.point.clone();
    }
    return { open: null, seen };
  };
  if (!thing.background && box.max.y < eye.y) {
    const top = search([box.max.y], middle.clone().setY(box.max.y).sub(eye), box.max.y - Math.max(0.01, TOP * size.y));
    const spot = top.open || search(all, toward, middle.y).open || top.seen;
    if (spot) return spot;
  }
  const { open, seen } = search(all, toward);
  return open || seen || middle.setY(box.max.y);
}

/** Makes every mark, line and label anew, for a wearer whose head is at `eye`. */
function build(seat) {
  clear();
  const { eye } = seat, taken = [], placed = [];
  /** Whether a mark can stand there: apart from the others, and not where a side arrow comes up, which would be drawn over it. */
  const free = (at) => {
    const dir = at.clone().sub(eye), place = { ...seenAt(at, seat), w: 2 * MARK_DEG * EDGE, h: 2 * MARK_DEG * EDGE };
    return !ARROWS.some((o) => covers(place, o)) && taken.every((t) => deg(dir.angleTo(t)) >= GAP_DEG);
  };
  const take = (at) => {                                    // a place that another mark has: this one stands above it
    const step = at.distanceTo(eye) * Math.tan(rad(GAP_DEG)) / 2;
    for (let i = 0; i < 40 && !free(at); i++) at.y += step;
    taken.push(at.clone().sub(eye)); return at;
  };
  for (const { id, text, p } of remarks.filter(isReadable).map(drawnAs).filter(Boolean)) {
    const spots = [], places = placesOf(p);
    for (const place of places) {
      const thing = thingNamed(place.thing);
      if (thing) { spots.push({ ...place, on: thing }); continue; }
      const key = JSON.stringify([id, place.thing]);
      if (!missed.has(key)) { missed.add(key); log('derived:unknown-thing', { id, thing: place.thing }); }
    }
    if (!places.length && !missed.has(id)) { missed.add(id); log('derived:no-place', { id }); }
    const several = !!p.objects?.length && spots.length > 1;
    if (spots.length) placed.push({ id, text, name: (p.absent || p.part || '').trim(), absent: !!p.absent, several, stretch: !p.objects?.length && spots.length === 2, spots });
  }
  // A thing has one mark for itself. A proposal about several things draws none on a thing that has the mark of another
  // proposal: its line runs to that one (`of`). But it draws its own where it has a point, and on the thing that its words
  // single out. The proposals about one thing go first, those about a part of it after those about the whole. The mark of
  // something that is not there says nothing of the thing it stood at.
  const owner = new Map();
  for (const n of placed.toSorted((a, b) => a.several - b.several || !!a.name - !!b.name)) {
    for (const s of n.spots) if (n.several && !s.at && !s.main && owner.has(s.thing)) s.of = owner.get(s.thing); else if (!n.absent && !owner.has(s.thing)) owner.set(s.thing, s);
  }
  // The marks that have a point first. They stand at it, also when that is close to another one's: the place is what the
  // wearer is asked about. The others keep clear of them.
  const own = placed.toSorted((a, b) => a.several - b.several).flatMap((n) => n.spots).filter((s) => !s.of);
  for (const s of own) if (s.at) { s.at = new THREE.Vector3(...s.at); taken.push(s.at.clone().sub(eye)); }
  for (const s of own) if (!s.at) s.at = take(spotOn(s.on, seat, free));
  for (const { spots, several, stretch, absent, ...n } of placed) {
    const marks = spots.filter((s) => !s.of).map(({ thing, at, main, hollow = false }) => ({ thing, at, size: main ? MAIN : 1, hollow, mesh: drawMark(at, hollow ? HOLLOW_GEO : FULL_GEO) }));
    const ends = spots.map((s) => (s.of || s).at), middles = ends.slice(1).map((b, i) => ends[i].clone().lerp(b, 0.5));
    const lines = middles.map((_, i) => drawLine(ends[i], ends[i + 1]));
    // The middle of a line is a place of the proposal too. A stretch needs no more. The line between several things may run
    // between marks that are all of other proposals, so it has a small mark there, which stands above it when there is no room.
    const beads = several ? middles.map((m) => take(m.clone())).map((at) => ({ at, size: BEAD, mesh: drawMark(at, BEAD_GEO, 'derived-bead') })) : [];
    const stems = beads.flatMap(({ at }, i) => (at.distanceTo(middles[i]) > 1e-3 ? [drawLine(middles[i], at)] : []));
    const middle = stretch ? middles[0] : null;
    notes.push({ ...n, marks, beads, lines, stems, middle, targets: [...marks, ...beads].map((m) => m.at).concat(middle || []), label: null });
  }
  for (const n of notes) if (n.name) n.label = drawLabel(n, seat);
}

// ---- drawing -------------------------------------------------------------------

function drawMark(at, shape, name = 'derived-mark') {
  const mesh = new THREE.Mesh(shape, FILL), edge = new THREE.Mesh(shape === BEAD_GEO ? BEAD_EDGE_GEO : EDGE_GEO, DARK);
  mesh.name = name; mesh.position.copy(at); mesh.renderOrder = ORDER.mark + 0.1; edge.renderOrder = ORDER.mark;
  const tick = new THREE.Mesh(TICK_GEO, LIGHT); tick.renderOrder = ORDER.tick; tick.visible = false;
  Object.assign(mesh.userData, { edge, tick }); mesh.add(edge, tick); group.add(mesh);
  return mesh;
}
function drawLine(a, b) {
  const mesh = new THREE.Mesh(LINE_GEO, FILL), edge = new THREE.Mesh(LINE_GEO, DARK), length = Math.max(1e-3, a.distanceTo(b));
  mesh.name = 'derived-line'; mesh.renderOrder = ORDER.line + 1; edge.renderOrder = ORDER.line;
  mesh.position.copy(a).lerp(b, 0.5); mesh.lookAt(b); mesh.scale.set(LINE_M, LINE_M, length);
  edge.scale.set(LINE_EDGE_M / LINE_M, LINE_EDGE_M / LINE_M, 1);
  mesh.add(edge); group.add(mesh);
  return mesh;
}

const pen = document.createElement('canvas').getContext('2d');
/**
 * The longest beginning of `s` that fits, at least one character and never half of a character pair. The length that is
 * tried doubles until it is too wide, and then the bound is halved: a few measurements of about a row, however long `s` is.
 */
function beginning(s, fits) {
  let n = 1, over = 16;                                     // n fits, or is the least there is; over does not, or is past the end
  while (over < s.length && fits(s.slice(0, over))) { n = over; over *= 2; }
  if (over >= s.length) over = s.length + 1;                // all of it may fit
  while (over - n > 1) { const mid = (n + over) >> 1; if (fits(s.slice(0, mid))) n = mid; else over = mid; }
  if (s.codePointAt(n - 1) > 0xffff) n += n > 1 ? -1 : 1;     // between the halves of a pair
  return s.slice(0, n);
}
/** `text` in rows of at most `wide` degrees and at most `most` of them; the last ends in … when there is more. */
function rowsOf(text, { font, wide, rows: most }) {
  pen.font = font;
  const max = wide * PX, fits = (s) => pen.measureText(s).width <= max, rows = [];
  let row = '';
  for (let word of text.split(/\s+/).filter(Boolean)) {
    if (rows.length > most) break;                          // the rest is not shown
    const longer = row ? `${row} ${word}` : word;
    if (beginning(longer, fits) === longer) { row = longer; continue; }
    if (row) rows.push(row);
    for (let part; rows.length <= most && (part = beginning(word, fits)) !== word; word = word.slice(part.length)) rows.push(part);   // a word wider than a whole row
    row = word;
  }
  if (row) rows.push(row);
  if (rows.length <= most) return rows;
  return [...rows.slice(0, most - 1), `${beginning(rows[most - 1], (s) => fits(`${s}…`)).trimEnd()}…`];
}
/** A dark board with these rows of text, { mesh, w, h, rows }: its size is in degrees, and `rows` is what was drawn on it. */
function board(name, parts, order) {
  const all = parts.flatMap(({ rows, look, color }) => rows.map((text) => ({ text, look, color }))), pad = 14;
  const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d');
  canvas.width = Math.ceil(Math.max(...all.map(({ text, look }) => { pen.font = look.font; return pen.measureText(text).width; }))) + 2 * pad;
  canvas.height = all.reduce((n, r) => n + r.look.row, 0) + 2 * pad;
  ctx.fillStyle = 'rgba(0,0,0,0.8)'; ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(0, 0, canvas.width, canvas.height, 14); else ctx.rect(0, 0, canvas.width, canvas.height); ctx.fill();
  const rows = [];
  let y = pad;
  for (const { text, look, color } of all) { y += look.row; ctx.font = look.font; ctx.fillStyle = color; ctx.fillText(text, pad, y - look.row * 0.26); rows.push(text); }
  const map = new THREE.CanvasTexture(canvas); map.colorSpace = THREE.SRGBColorSpace;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map, transparent: true, depthTest: false, depthWrite: false, fog: false }));
  mesh.name = name; mesh.renderOrder = order; group.add(mesh);
  return { mesh, w: canvas.width / PX, h: canvas.height / PX, rows };
}
function dropBoard(b) { if (!b) return; group.remove(b.mesh); b.mesh.material.map.dispose(); b.mesh.material.dispose(); b.mesh.geometry.dispose(); }

const UP = new THREE.Vector3(0, 1, 0), _to = new THREE.Vector3(), _right = new THREE.Vector3(), _up = new THREE.Vector3();
/** Stands a board beside the point `at`: its middle `x` degrees to the right and `y` up, as seen from `eye`, facing it. */
function stand({ mesh, w, h }, at, x, y, eye) {
  const d = _to.copy(at).sub(eye).length(), size = d * rad(1);
  _right.crossVectors(_to, UP).normalize(); _up.crossVectors(_right, _to).normalize();
  mesh.position.copy(at).addScaledVector(_right, x * size).addScaledVector(_up, y * size);
  mesh.scale.set(w * size, h * size, 1); mesh.lookAt(eye);
}
/** Where a point is in the view from the chair, degrees to the right of the body's forward and up. */
function seenAt(at, { eye, forward }) {
  _to.copy(at).sub(eye);
  const turn = deg(Math.atan2(_to.x, -_to.z) - Math.atan2(forward.x, -forward.z));
  return { x: turn - 360 * Math.round(turn / 360), y: deg(Math.atan2(_to.y, Math.hypot(_to.x, _to.z))) };
}
const covers = (a, b) => Math.abs(a.x - b.x) < (a.w + b.w) / 2 && Math.abs(a.y - b.y) < (a.h + b.h) / 2;
/** What a text should not cover, as the wearer has it before them now: the marks and the names, { id, x, y, w, h, label? } in degrees. */
const inTheWay = (seat) => notes.flatMap((n) => [
  ...[...n.marks, ...n.beads].map((m) => ({ id: n.id, ...seenAt(m.at, seat), w: 2 * MARK_DEG * EDGE * m.size, h: 2 * MARK_DEG * EDGE * m.size })),
  ...(n.label ? [n.label].map(({ at, x, y, w, h }) => { const here = seenAt(at, seat); return { id: n.id, label: true, x: here.x + x, y: here.y + y, w, h }; }) : []),
]);
/** The small name that stays beside a mark: right of it, or left, above or below when something stands there. Of a stretch, by its middle. */
function drawLabel(n, seat) {
  const b = board('derived-label', [{ rows: rowsOf(n.name, LABEL), look: LABEL, color: TEXT_COLOR }], ORDER.label);
  const off = MARK_DEG * EDGE + 0.4, right = [off + b.w / 2, 0], left = [-off - b.w / 2, 0], above = [0, off + b.h / 2], below = [0, -off - b.h / 2];
  const at = n.middle || n.targets[0], here = seenAt(at, seat);
  const ways = n.middle ? [above, below, right, left] : [right, left, above, below];
  const others = inTheWay(seat), [x, y] = ways.find(([x, y]) => !others.some((o) => covers({ x: here.x + x, y: here.y + y, w: b.w, h: b.h }, o))) || ways[0];
  return { ...b, at, x, y };
}

function dropCard() {
  if (!card) return;
  if (card.note.label) card.note.label.mesh.visible = true;
  dropBoard(card); card = null;
}
// Where the side arrows can stand (shared/side-arrows.js), with some room around them.
const ARROWS = [-PLACE.aside, PLACE.aside].map((x) => ({ x, y: 0, w: 8, h: 7 }));
/**
 * The card with a proposal's words, beside the mark the head is on. It grows away from the status panel, whose first line may
 * say that nothing is recorded: upward from the mark, or downward when the panel is above the line of sight. When the panel
 * goes to the other side while a card is up, the card is made again there (updateDerived). It
 * stands over the mark, or to its right or left when it covers less there: first of all no side arrow, then no other mark
 * of the same proposal, then as few other marks and names as can be. A label of that mark moves onto the card.
 *
 * With an upright head the card keeps off that first line. The panel tilts with the head and the card does not. So with the
 * head tilted to one side, a card that stands beside its mark can cover a part of the line: for a card of ten rows, with the
 * head 7 degrees above the mark, 28% of it at a tilt of 10 degrees and 43% at 20 (by calculation, not seen in a headset).
 */
function showCard({ note, at }, seat) {
  dropCard();
  const named = note.label ? [{ rows: rowsOf(note.name, { ...LABEL, wide: CARD.wide }), look: LABEL, color: TEXT_COLOR }] : [];
  const b = board('derived-card', [...named, { rows: rowsOf(note.text, CARD), look: CARD, color: '#fff' }], ORDER.card);
  const off = MARK_DEG * MAIN * EDGE * GROWN + 0.5, up = xrPanel.above ? -1 : 1, here = seenAt(at, seat), beside = up * (b.h / 2 - 1.5);
  const others = inTheWay(seat).filter((o) => !(o.label && o.id === note.id));
  const cost = ([x, y]) => {
    const place = { x: here.x + x, y: here.y + y, w: b.w, h: b.h };
    return 100 * ARROWS.filter((o) => covers(place, o)).length + others.filter((o) => covers(place, o)).reduce((n, o) => n + (o.id === note.id ? 10 : 1), 0);
  };
  const [x, y] = [[0, up * (off + b.h / 2)], [off + b.w / 2, beside], [-off - b.w / 2, beside]].toSorted((p, q) => cost(p) - cost(q))[0];
  card = { note, at, x, y, above: xrPanel.above, ...b };
  if (note.label) note.label.mesh.visible = false;
}

// ---- once a frame ---------------------------------------------------------------

/** The look at a proposal is over. It lasted until the last frame in which the head was on it, whenever the page comes to know. */
function leave() {
  if (rest && rest.last - rest.since >= LOOK_MS) log('derived:look', { id: rest.note.id, ms: Math.round(rest.last - rest.since) });
  if (rest?.shown) { looks.push({ id: rest.note.id, shown: rest.shown, last: rest.last }); if (looks.length > LOOKS_MAX) looks.shift(); }
  rest = null; dropCard();
}
/**
 * The proposal that a remark spoken from page time `from` to `to` answers: the one whose card was up longest meanwhile,
 * { key, id, ms }. Only that time counts: nobody answers words that could not be read yet. Null when no card was up for as
 * long as a look that is logged.
 */
function answerTo(from, to) {
  const on = new Map();
  for (const { id, shown, last } of rest?.shown ? [...looks, { ...rest, id: rest.note.id }] : looks) {
    const ms = Math.min(to, last) - Math.max(from, shown);
    if (ms > 0) on.set(id, (on.get(id) || 0) + ms);
  }
  const [id, ms] = [...on].reduce((a, b) => (b[1] > a[1] ? b : a), [null, 0]);
  return ms >= LOOK_MS ? { key: keyOf(id), id, ms: Math.round(ms) } : null;
}
/** The remark was saved as the note `note`: the session log says which proposal it answers, and that one's marks change. */
function answerSaved(answer, note) {
  if (!answer) return;
  log('derived:answer', { id: answer.id, note, ms: answer.ms });
  answered.set(answer.key, new Set(answered.get(answer.key)).add(note));
}
/** Whether nobody sees the room, although frames may still come. */
const isHidden = () => document.visibilityState === 'hidden' || renderer.xr.getSession()?.visibilityState === 'hidden';
const leaveWhenHidden = () => { if (isHidden()) leave(); };
document.addEventListener('visibilitychange', leaveWhenHidden);
/** The mark the head is on, { note, at }, or null. */
function headOn(eye, look) {
  const off = (at) => deg(_to.copy(at).sub(eye).angleTo(look));
  let best = null, least = REST_DEG;
  for (const note of notes) for (const at of note.targets) { const a = off(at); if (a < least) { least = a; best = { note, at }; } }
  const kept = rest ? off(rest.at) : Infinity;
  return kept < KEEP_DEG && (!best || least > kept - SWITCH_DEG) ? rest : best;
}
const settled = () => (project?.assets || []).every((a) => { const e = loaded.get(a.id); return e && (e.model || e.error); });

/** Once a frame, after the play area was faced: builds what is to be drawn, turns it to the wearer, and follows the head. */
function updateDerived(now) {
  if (!DERIVED) return;
  group.visible = renderer.xr.isPresenting;
  if (!group.visible) { if (rest) leave(); if (builtFrom) clear(); entry = true; return; }   // the next session may begin on another chair
  renderer.xr.getSession().addEventListener('visibilitychange', leaveWhenHidden);   // the same listener again is no second one
  if (rest && now - rest.last > GAP_MS) leave();
  const seat = bodyFacing();
  if (!seat) return;
  if (remarks && settled() && (builtFrom?.remarks !== remarks || builtFrom.key !== objectIndex().key)) {
    const held = rest;
    try { build(seat); } catch (e) { console.warn('proposals not drawn', e); }
    builtFrom = { remarks, key: objectIndex().key };        // also when it failed: tried once for a list, not in every frame
    const note = held && notes.find((n) => n.id === held.note.id);
    if (note) rest = { ...held, note, at: note.targets.toSorted((a, b) => a.distanceTo(held.at) - b.distanceTo(held.at))[0] };   // still the same look
    else if (held) leave();
  }
  const { eye, look } = seat, on = headsetWorn() && !isHidden() ? headOn(eye, look) : null;   // a headset that was put down, or shows nothing, looks at nothing
  if (on?.note !== rest?.note) { leave(); if (on) rest = { ...on, since: now, last: now, entry }; }
  else if (on) { if (rest.at !== on.at) rest.entry = false; rest.at = on.at; rest.last = now; }
  if (builtFrom) entry = false;                             // the marks were there to look at: from now on a look is meant
  if (rest && (card?.note !== rest.note || card.at !== rest.at || card.above !== xrPanel.above) && now - rest.since >= (rest.entry ? ENTRY_MS : SHOW_MS)) { showCard(rest, seat); rest.shown ??= now; }   // it goes along when the head goes from one mark of a proposal to another, and out of the way when the status panel moves

  for (const n of notes) {
    const done = isAnswered(n.id);
    for (const { mesh, at, size } of [...n.marks, ...n.beads]) {
      mesh.scale.setScalar(at.distanceTo(eye) * rad(MARK_DEG) * size * (rest?.note === n ? GROWN : 1));
      mesh.lookAt(eye);
      mesh.material = done ? DONE : FILL; mesh.userData.tick.visible = done;
      mesh.userData.edge.material = rest?.note === n ? LIGHT : DARK;
    }
    for (const line of [...n.lines, ...n.stems]) line.material = done ? DONE : FILL;
    if (n.label) stand(n.label, n.label.at, n.label.x, n.label.y, eye);
  }
  if (card) stand(card, card.at, card.x, card.y, eye);
}

/** Whether the head rests on a proposal's mark, or a mark of this radius at `point` would cover or touch one, as seen from the head. */
function onDerivedMark(point, radius) {
  if (rest) return true;
  const seat = group.visible && bodyFacing();
  if (!seat) return false;
  const to = point.clone().sub(seat.eye), wide = deg(Math.atan2(radius, to.length()));
  return notes.some((n) => [...n.marks, ...n.beads].some((m) => deg(to.angleTo(_to.copy(m.at).sub(seat.eye))) < wide + MARK_DEG * EDGE * m.size));
}

/** What is drawn now, read from the scene, for the tests and the console. */
function derivedNow() {
  const drawn = (mesh) => group.visible && mesh.visible && mesh.parent === group, at = (mesh) => mesh.position.toArray();
  return {
    notes: notes.map((n) => ({
      id: n.id, done: [...n.marks, ...n.beads].map(({ mesh }) => mesh.userData.tick.visible && mesh.material === DONE), marks: n.marks.filter((m) => drawn(m.mesh)).map((m) => ({ thing: m.thing, at: at(m.mesh), radius: m.mesh.scale.x, hollow: m.mesh.geometry === HOLLOW_GEO })),
      beads: n.beads.filter((m) => drawn(m.mesh)).map((m) => ({ at: at(m.mesh), radius: m.mesh.scale.x })), lines: n.lines.filter(drawn).length, label: n.label && drawn(n.label.mesh) ? { text: n.label.rows.join(' '), at: at(n.label.mesh) } : null,
    })),
    card: card && drawn(card.mesh) ? { id: card.note.id, rows: [...card.rows], at: at(card.mesh), wide: card.w, high: card.h } : null,
  };
}

export const derivedMarksDrawn = () => group.visible && notes.length > 0;   // marks of proposed notes are drawn now
export { group as derivedGroup, readDerived, updateDerived, onDerivedMark, answerTo, answerSaved, derivedNow };
