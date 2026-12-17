// Four furnished interiors drawn from boxes and cylinders, written as OBJ files with a sidecar MTL, for tests that need
// a model whose objects are separate named meshes and whose true contents are known.
//
//   node test/fixtures/make-interiors.mjs --out <folder>
//
// It writes <folder>/<name>/ for each of studio, flat, workshop and scan, each holding <name>.obj, <name>.mtl,
// objects.json and README.md. The output is the same on every run: nothing here is random, and the date in the READMEs
// is the generator's own (GENERATOR_DATE), not the day it ran.
//
// These scenes are a unit-test fixture (test/unit/make-interiors.test.mjs), not a stand-in for a furnished room: the
// shapes are primitives. The layout of each scene and the objects.json format are meant to be reused when real
// low-polygon furniture models are placed instead of primitives.
//
// How the page reads a model decides the rules here (client/src/loaders.js, client/src/playback.js objectIndex):
//   - Metres, y up, the floor at y = 0. The page moves a model so that the middle of its box is at x = 0, z = 0 and its
//     lowest point at y = 0, and scales any model larger than 12 m. Every scene here is built centred on x = 0, z = 0,
//     with nothing below the floor and under 12 m across, so the page's coordinates are the file's coordinates.
//   - Each object is its own `o <name>` group with its own faces and one `usemtl` of a plain colour.
//   - An object whose box spans more than half of the whole model's extent on two or more axes is background
//     (BACKGROUND_SHARE). Every wall, the floor and the ceiling are drawn to be such objects. The inner wall pieces of
//     the flat are shorter and so are not background, which is a known hard case.
//   - Names are lower-case words joined by hyphens. A name that matches GENERIC_NAME (shared/name-words.js) is treated
//     by the page as no name at all; the scan scene uses such names on purpose.
//
// objects.json: { scene, bounds: [min, max], objects: [ { name, kind, centre, size, on, surfacePoint, ... } ] }.
// `on` is the object this one rests on or sits inside (the tray in the brazier, a jar on the windowsill, a frame on its
// wall, furniture on the floor), or null for the walls, floor, ceiling and doors. `inFrontOf` names the object an
// in-front object stands before. In the scan scene each object also has `group`, the OBJ group it ended up in.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GENERIC_NAME } from '../../shared/name-words.js';

export const GENERATOR_DATE = '2026-12-17';
export const SCENES = ['studio', 'flat', 'workshop', 'scan'];
export const KINDS = ['wall', 'floor', 'ceiling', 'furniture', 'thin', 'small-on', 'in-front', 'row', 'container', 'rug', 'door', 'other'];
const H = 2.7;           // ceiling height in every scene
const SIDES = 16;        // sides of the polygon a cylinder or ring is drawn from

// ---- primitives ------------------------------------------------------------------------------------------------------
// Each adds vertices and faces to a part list. Faces are wound counter-clockwise seen from outside, so the outward side
// is the front side three.js draws and its raycaster hits.

const r4 = (v) => Math.round(v * 1e4) / 1e4;

class Shape {
  constructor() { this.v = []; this.f = []; }
  vert(p) { this.v.push(p.map(r4)); return this.v.length - 1; }
  /** An axis-aligned box from corner to corner. */
  box(x0, y0, z0, x1, y1, z1) {
    const b = this.v.length;
    for (let i = 0; i < 8; i++) this.vert([i & 1 ? x1 : x0, i & 2 ? y1 : y0, i & 4 ? z1 : z0]);
    for (const q of [[0, 4, 6, 2], [1, 3, 7, 5], [0, 1, 5, 4], [2, 6, 7, 3], [0, 2, 3, 1], [4, 5, 7, 6]]) this.f.push(q.map((i) => b + i));
    return this;
  }
  /** A box by the middle of its base, its width (x), height (y) and depth (z). */
  boxAt(cx, y0, cz, w, h, d) { return this.box(cx - w / 2, y0, cz - d / 2, cx + w / 2, y0 + h, cz + d / 2); }
  /** A closed cylinder whose base is centred on (x, y, z), r in radius and h long along `axis` (y unless 'x' or 'z'). */
  cyl(x, y, z, r, h, axis = 'y') { return this.ring(x, y, z, r, 0, h, axis); }
  /**
   * A ring (a tube whose wall runs from radius ri to r) or, when ri is 0, a closed cylinder, with its base centred on
   * (x, y, z). It is drawn about the y axis and turned onto `axis` by a rotation, so the winding stays outward.
   */
  ring(x, y, z, r, ri, h, axis = 'y') {
    const turn = axis === 'x' ? ([a, b, c]) => [b, -a, c] : axis === 'z' ? ([a, b, c]) => [a, -c, b] : (p) => p;
    const at = (rad, k, up) => {
      const t = (2 * Math.PI * k) / SIDES, p = turn([rad * Math.cos(t), up, rad * Math.sin(t)]);
      return this.vert([x + p[0], y + p[1], z + p[2]]);
    };
    const B = [], T = [], b = [], t = [];
    for (let k = 0; k < SIDES; k++) { B.push(at(r, k, 0)); T.push(at(r, k, h)); if (ri > 0) { b.push(at(ri, k, 0)); t.push(at(ri, k, h)); } }
    for (let k = 0; k < SIDES; k++) {
      const n = (k + 1) % SIDES;
      this.f.push([B[k], T[k], T[n], B[n]]);
      if (ri > 0) {
        this.f.push([b[k], b[n], t[n], t[k]]);
        this.f.push([T[k], t[k], t[n], T[n]]);
        this.f.push([B[k], B[n], b[n], b[k]]);
      }
    }
    if (ri === 0) { this.f.push([...T].reverse()); this.f.push([...B]); }
    return this;
  }
  /** A flat rectangle at height y facing up (the floor) or down (the ceiling). */
  plane(x0, z0, x1, z1, y, up) {
    const q = [this.vert([x0, y, z0]), this.vert([x0, y, z1]), this.vert([x1, y, z1]), this.vert([x1, y, z0])];
    this.f.push(up ? q : q.reverse());
    return this;
  }
  /** The vertices added since `from`, turned by `deg` about the z axis through `pivot` (a plank leaning on a wall). */
  tiltZ(from, deg, pivot) {
    const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
    for (let i = from; i < this.v.length; i++) {
      const [x, y, z] = this.v[i], dx = x - pivot[0], dy = y - pivot[1];
      this.v[i] = [pivot[0] + dx * c - dy * s, pivot[1] + dx * s + dy * c, z].map(r4);
    }
    return this;
  }
}


// ---- a scene: named objects, each a Shape, with what objects.json says about it ----------------------------------------

class Scene {
  constructor(name) { this.name = name; this.objects = []; }
  /** Adds an object; `opts` holds on, face ('top', 'front' or 'bottom'), inFrontOf, against. Returns its Shape. */
  add(name, kind, opts = {}) {
    if (!KINDS.includes(kind)) throw new Error(`unknown kind ${kind}`);
    if (this.objects.some((o) => o.name === name)) throw new Error(`two objects named ${name}`);
    const shape = new Shape();
    this.objects.push({ name, kind, shape, on: opts.on ?? null, face: opts.face || 'top', inFrontOf: opts.inFrontOf, against: opts.against });
    return shape;
  }
}

const boxOf = (verts) => {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const p of verts) for (let i = 0; i < 3; i++) { min[i] = Math.min(min[i], p[i]); max[i] = Math.max(max[i], p[i]); }
  return { min, max };
};

/** A point on the object's top face, its bottom face, or its front: the side of its box that faces the room's middle. */
function surfacePoint(o, min, max) {
  const c = min.map((v, i) => (v + max[i]) / 2);
  if (o.face === 'bottom') return [c[0], min[1], c[2]];
  if (o.face !== 'front') return [c[0], max[1], c[2]];
  const axis = max[0] - min[0] < max[2] - min[2] ? 0 : 2;             // the thinner horizontal side is the front's normal
  const p = [...c];
  p[axis] = Math.abs(min[axis]) < Math.abs(max[axis]) ? min[axis] : max[axis];
  return p;
}

// ---- colours: a plain colour per object, stepped round the hue circle so neighbours differ ------------------------------

function hsl(h, s, l) {
  const k = (n) => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
  return [0, 8, 4].map((n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1))));
}
function colourOf(o, i) {
  if (o.kind === 'wall') return hsl(40 + 9 * i, 0.12, 0.78);
  if (o.kind === 'floor') return hsl(28, 0.35, 0.42);
  if (o.kind === 'ceiling') return hsl(50, 0.05, 0.93);
  return hsl((i * 137.508) % 360, 0.5, 0.52);
}

// ---- the scenes ----------------------------------------------------------------------------------------------------

/** Four walls outside the interior x0..x1, z0..z1, 0.1 m thick, overlapping at the corners; `holes` cut openings. */
function walls(S, x0, z0, x1, z1, holes = {}) {
  const T = 0.1;
  const run = (name, along, a0, a1, fixed0, fixed1) => {
    const s = S.add(name, 'wall', { face: 'front' });
    const cuts = (holes[name] || []).slice().sort((p, q) => p[0] - q[0]);
    const piece = (b0, b1, y0, y1) => along === 'x' ? s.box(b0, y0, fixed0, b1, y1, fixed1) : s.box(fixed0, y0, b0, fixed1, y1, b1);
    let at = a0;
    for (const [c0, c1, y0, y1] of cuts) {                     // an opening from c0 to c1 along the wall, y0 to y1 high
      piece(at, c0, 0, H);
      if (y0 > 0) piece(c0, c1, 0, y0);
      if (y1 < H) piece(c0, c1, y1, H);
      at = c1;
    }
    piece(at, a1, 0, H);
  };
  run('wall-north', 'x', x0 - T, x1 + T, z0 - T, z0);
  run('wall-south', 'x', x0 - T, x1 + T, z1, z1 + T);
  run('wall-east', 'z', z0, z1, x1, x1 + T);
  run('wall-west', 'z', z0, z1, x0 - T, x0);
  S.add('floor', 'floor').plane(x0, z0, x1, z1, 0, true);
  S.add('ceiling', 'ceiling', { face: 'bottom' }).plane(x0, z0, x1, z1, H, false);
}

/** A table: a top `t` thick at height h, four square legs. */
function table(s, x0, z0, x1, z1, h, y0 = 0, t = 0.04, leg = 0.05) {
  s.box(x0, y0 + h - t, z0, x1, y0 + h, z1);
  for (const [x, z] of [[x0, z0], [x1 - leg, z0], [x0, z1 - leg], [x1 - leg, z1 - leg]]) s.box(x, y0, z, x + leg, y0 + h - t, z + leg);
  return s;
}
/** A chair with its back on the side `back` ('-z', '+z', '-x', '+x'). */
function chair(s, cx, cz, back, y0 = 0, w = 0.44) {
  table(s, cx - w / 2, cz - w / 2, cx + w / 2, cz + w / 2, 0.46, y0, 0.04, 0.04);
  const b = 0.04, x0 = cx - w / 2, x1 = cx + w / 2, z0 = cz - w / 2, z1 = cz + w / 2;
  const [bx0, bz0, bx1, bz1] = { '-z': [x0, z0, x1, z0 + b], '+z': [x0, z1 - b, x1, z1], '-x': [x0, z0, x0 + b, z1], '+x': [x1 - b, z0, x1, z1] }[back];
  s.box(bx0, y0 + 0.46, bz0, bx1, y0 + 0.92, bz1);
  return s;
}
/** Shelving against a wall: two sides, a back and `n` boards, from x0..x1 (width), z0..z1 (depth), h high. */
function bookcase(s, x0, z0, x1, z1, h, n = 5, t = 0.03) {
  s.box(x0, 0, z0, x0 + t, h, z1); s.box(x1 - t, 0, z0, x1, h, z1);
  const backAtZ0 = Math.abs(z0) > Math.abs(z1);
  if (backAtZ0) s.box(x0 + t, 0, z0, x1 - t, h, z0 + 0.02); else s.box(x0 + t, 0, z1 - 0.02, x1 - t, h, z1);
  for (let i = 0; i < n; i++) { const y = (i * (h - t)) / (n - 1); s.box(x0 + t, y, z0, x1 - t, y + t, z1); }
  return s;
}
/** A standing lamp: base, pole, shade; `poleH` is where the pole ends inside the shade. */
function lamp(s, cx, cz, y0 = 0, poleH = 1.4, baseR = 0.15, shadeR = 0.18, shadeH = 0.25) {
  s.cyl(cx, y0, cz, baseR, 0.03);
  s.boxAt(cx, y0 + 0.03, cz, 0.03, poleH - 0.03, 0.03);
  s.ring(cx, y0 + poleH - 0.05, cz, shadeR, shadeR - 0.01, shadeH);
  return s;
}
/** A jug or mug: a body and a handle on its +x side. */
function jug(s, cx, y0, cz, r, h) { s.cyl(cx, y0, cz, r, h); s.box(cx + r - 0.005, y0 + h * 0.25, cz - 0.008, cx + r + 0.025, y0 + h * 0.8, cz + 0.008); return s; }

function buildStudio(name = 'studio') {
  const S = new Scene(name);
  // Interior 5 by 4 m, x -2.5..2.5, z -2..2; the door opening is in the south wall.
  walls(S, -2.5, -2, 2.5, 2, { 'wall-south': [[1.0, 1.9, 0, 2.1]] });
  S.add('door', 'door', { face: 'front' }).box(1.86, 0, 1.15, 1.9, 2.05, 2.0);            // the leaf, open into the room
  S.add('rug', 'rug', { on: 'floor' }).box(-1.3, 0, -0.5, 0.5, 0.03, 0.9);
  table(S.add('table', 'furniture', { on: 'floor' }), 0.7, -0.6, 1.9, 0.2, 0.75);
  S.add('pot', 'small-on', { on: 'table' }).cyl(1.3, 0.75, -0.2, 0.1, 0.16);
  bookcase(S.add('bookcase', 'furniture', { on: 'floor' }), 0.2, -2.0, 1.2, -1.65, 2.0);
  chair(S.add('chair', 'in-front', { on: 'floor', inFrontOf: 'bookcase' }), 0.7, -1.03, '-z');
  S.add('long-shelf', 'furniture', { on: 'wall-north' }).box(-1.8, 1.2, -2.0, -0.2, 1.23, -1.75);
  [0.2, 0.2, 0.21, 0.2].forEach((h, i) => jug(S.add(`jug-${i + 1}`, 'row', { on: 'long-shelf' }), -1.5 + i * 0.18, 1.23, -1.875, 0.06, h));
  S.add('wall-shelf', 'furniture', { on: 'wall-east' }).box(2.25, 1.3, 0.7, 2.5, 1.33, 1.6);
  const k = S.add('kettle', 'small-on', { on: 'wall-shelf' });
  k.cyl(2.375, 1.33, 1.15, 0.09, 0.18); k.box(2.22, 1.38, 1.14, 2.29, 1.42, 1.16); k.box(2.36, 1.51, 1.08, 2.39, 1.55, 1.22);
  const cup = S.add('cupboard', 'furniture', { on: 'floor' });
  cup.box(-2.5, 0, -1.2, -2.0, 1.8, -0.2); cup.box(-2.0, 0.9, -0.75, -1.98, 1.1, -0.73); cup.box(-2.0, 0.9, -0.67, -1.98, 1.1, -0.65);
  lamp(S.add('lamp', 'in-front', { on: 'floor', inFrontOf: 'cupboard' }), -1.6, -0.7);
  S.add('picture-frame-left', 'thin', { on: 'wall-west', face: 'front' }).box(-2.5, 1.1, 0.7, -2.48, 1.9, 1.3);
  S.add('picture-frame-right', 'thin', { on: 'wall-east', face: 'front' }).box(2.48, 1.3, -1.4, 2.5, 1.9, -0.6);
  S.add('mirror', 'thin', { on: 'wall-south', face: 'front' }).box(-1.5, 0.9, 1.98, -0.9, 1.8, 2.0);
  S.add('brazier', 'container', { on: 'floor' }).ring(-1.6, 0, 1.4, 0.3, 0.27, 0.3);         // open, at floor level
  S.add('tray', 'small-on', { on: 'brazier' }).cyl(-1.6, 0.12, 1.4, 0.25, 0.02);
  return S;
}

function buildFlat() {
  const S = new Scene('flat');
  // Interior 10 by 6 m, x -5..5, z -3..3. The living room is west of x -0.7, the corridor (1.2 m) between x -0.6 and
  // 0.6, the bedroom north-east and the kitchen south-east; the kitchen is open to the corridor.
  walls(S, -5, -3, 5, 3);
  const P = (name, ...b) => S.add(name, 'wall', { face: 'front' }).box(...b);
  P('partition-living-north', -0.7, 0, -3, -0.6, H, -0.45);
  P('partition-living-south', -0.7, 0, 0.45, -0.6, H, 3);
  P('lintel-living', -0.7, 2.1, -0.45, -0.6, H, 0.45);
  P('partition-bedroom-north', 0.6, 0, -3, 0.7, H, -1.95);
  P('partition-bedroom-south', 0.6, 0, -1.05, 0.7, H, 0);
  P('lintel-bedroom', 0.6, 2.1, -1.95, 0.7, H, -1.05);
  P('partition-kitchen', 0.7, 0, -0.05, 5, H, 0.05);
  // living room
  const sofa = S.add('sofa', 'furniture', { on: 'floor' });
  sofa.box(-5, 0, -1.2, -4.1, 0.4, 1.2); sofa.box(-5, 0.4, -1.2, -4.8, 0.75, 1.2);
  sofa.box(-4.8, 0.4, -1.2, -4.1, 0.55, -1.05); sofa.box(-4.8, 0.4, 1.05, -4.1, 0.55, 1.2);
  S.add('cushion-1', 'small-on', { on: 'sofa' }).box(-4.78, 0.4, -1.02, -4.3, 0.52, -0.52);
  S.add('cushion-2', 'small-on', { on: 'sofa' }).box(-4.78, 0.4, 0.55, -4.3, 0.52, 1.03);
  S.add('guitar-case', 'thin', { on: 'sofa' }).box(-4.74, 0.4, -0.47, -4.36, 0.52, 0.5);
  S.add('mirror', 'thin', { on: 'wall-west', face: 'front' }).box(-5, 1.1, -0.4, -4.98, 1.9, 0.4);
  S.add('rug-living', 'rug', { on: 'floor' }).box(-4.0, 0, -1.3, -2.6, 0.03, 1.3);
  table(S.add('coffee-table', 'furniture', { on: 'rug-living' }), -3.8, -0.6, -3.0, 0.6, 0.42, 0.03);
  S.add('vase', 'small-on', { on: 'coffee-table' }).cyl(-3.4, 0.45, 0.2, 0.06, 0.25);
  bookcase(S.add('bookcase', 'furniture', { on: 'floor' }), -3.5, -3, -2.3, -2.65, 2.0);
  const arm = S.add('armchair', 'in-front', { on: 'floor', inFrontOf: 'bookcase' });
  arm.box(-3.3, 0, -2.25, -2.5, 0.42, -1.5); arm.box(-3.3, 0.42, -2.25, -2.5, 0.9, -2.1);
  arm.box(-3.3, 0.42, -2.1, -3.18, 0.6, -1.5); arm.box(-2.62, 0.42, -2.1, -2.5, 0.6, -1.5);
  lamp(S.add('floor-lamp', 'thin', { on: 'floor' }), -4.6, -1.6);
  S.add('picture-frame-living', 'thin', { on: 'wall-north', face: 'front' }).box(-1.9, 1.2, -3, -1.3, 1.8, -2.98);
  // corridor
  const rack = S.add('coat-rack', 'thin', { on: 'floor' });
  rack.cyl(0.3, 0, -2.6, 0.2, 0.03); rack.cyl(0.3, 0.03, -2.6, 0.02, 1.75); rack.box(0.1, 1.65, -2.61, 0.5, 1.67, -2.59);
  const um = S.add('umbrella-stand', 'container', { on: 'floor' });
  um.ring(-0.35, 0, -2.4, 0.12, 0.11, 0.5); um.cyl(-0.35, 0, -2.4, 0.11, 0.01);
  S.add('picture-frame-corridor', 'thin', { on: 'partition-living-north', face: 'front' }).box(-0.6, 1.2, -2.2, -0.58, 1.8, -1.4);
  // kitchen
  S.add('counter', 'furniture', { on: 'floor' }).box(4.4, 0, 0.6, 5, 0.9, 2.6);
  const kt = S.add('kettle', 'small-on', { on: 'counter' });
  kt.cyl(4.7, 0.9, 1.0, 0.09, 0.18); kt.box(4.55, 0.95, 0.99, 4.62, 0.99, 1.01);
  S.add('kitchen-shelf', 'furniture', { on: 'wall-south' }).box(2.4, 1.4, 2.75, 3.8, 1.43, 3);
  for (let i = 0; i < 4; i++) jug(S.add(`mug-${i + 1}`, 'row', { on: 'kitchen-shelf' }), 2.7 + i * 0.2, 1.43, 2.875, 0.045, 0.1);
  table(S.add('kitchen-table', 'furniture', { on: 'floor' }), 1.8, 0.9, 3.0, 1.8, 0.75);
  const bowl = S.add('fruit-bowl', 'container', { on: 'kitchen-table' });
  bowl.ring(2.4, 0.75, 1.35, 0.13, 0.11, 0.08); bowl.cyl(2.4, 0.75, 1.35, 0.11, 0.01);
  chair(S.add('kitchen-chair', 'in-front', { on: 'floor', inFrontOf: 'kitchen-table' }), 2.4, 2.2, '+z');
  const bin = S.add('bin', 'container', { on: 'floor' });
  bin.ring(1.1, 0, 2.6, 0.18, 0.17, 0.45); bin.cyl(1.1, 0, 2.6, 0.17, 0.01);
  // bedroom
  const bed = S.add('bed', 'furniture', { on: 'floor' });
  bed.box(3.0, 0, -2.6, 4.94, 0.45, -1.0); bed.box(4.94, 0, -2.6, 5, 1.0, -1.0);
  S.add('pillow-1', 'small-on', { on: 'bed' }).box(4.4, 0.45, -2.5, 4.85, 0.57, -1.85);
  S.add('pillow-2', 'small-on', { on: 'bed' }).box(4.4, 0.45, -1.75, 4.85, 0.57, -1.1);
  S.add('bedside-table', 'furniture', { on: 'floor' }).box(4.55, 0, -3, 5, 0.55, -2.62);
  lamp(S.add('bedside-lamp', 'small-on', { on: 'bedside-table' }), 4.78, -2.81, 0.55, 0.35, 0.07, 0.1, 0.15);
  S.add('wardrobe', 'furniture', { on: 'floor' }).box(1.2, 0, -3, 2.4, 2.1, -2.4);
  chair(S.add('bedroom-chair', 'in-front', { on: 'floor', inFrontOf: 'wardrobe' }), 1.8, -1.78, '+z');
  S.add('picture-frame-bedroom', 'thin', { on: 'partition-kitchen', face: 'front' }).box(2.6, 1.3, -0.07, 3.4, 1.9, -0.05);
  S.add('rug-bedroom', 'rug', { on: 'floor' }).box(1.0, 0, -1.5, 2.8, 0.03, -0.4);
  const bk = S.add('laundry-basket', 'container', { on: 'floor' });
  bk.ring(3.4, 0, -0.5, 0.22, 0.2, 0.5); bk.cyl(3.4, 0, -0.5, 0.2, 0.01);
  return S;
}

function buildWorkshop() {
  const S = new Scene('workshop');
  // Interior 6 by 5 m, x -3..3, z -2.5..2.5. A window in the north wall, a door opening in the west wall.
  walls(S, -3, -2.5, 3, 2.5, { 'wall-north': [[-2.2, -0.8, 1.0, 2.0]], 'wall-west': [[1.3, 2.2, 0, 2.1]] });
  S.add('windowsill', 'furniture', { on: 'wall-north' }).box(-2.3, 0.96, -2.5, -0.7, 1.0, -2.25);
  for (let i = 0; i < 4; i++) S.add(`jar-${i + 1}`, 'small-on', { on: 'windowsill' }).cyl(-2.0 + i * 0.25, 1.0, -2.375, 0.045, 0.13);
  const bench = table(S.add('workbench', 'furniture', { on: 'floor' }), -2.0, 1.8, 1.6, 2.5, 0.9, 0, 0.05, 0.07);
  bench.box(-1.93, 0.2, 1.87, 1.53, 0.23, 2.43);                                              // the lower shelf
  for (let i = 0; i < 6; i++) {
    const s = S.add(`chisel-${i + 1}`, 'row', { on: 'workbench' }), x = -1.7 + i * 0.09;
    s.box(x, 0.9, 1.95, x + 0.025, 0.915, 2.1); s.box(x - 0.005, 0.9, 2.1, x + 0.03, 0.93, 2.22);
  }
  for (let i = 0; i < 3; i++) {
    const s = S.add(`mallet-${i + 1}`, 'row', { on: 'workbench' }), x = -1.0 + i * 0.22;
    s.box(x, 0.9, 1.95, x + 0.03, 0.93, 2.25); s.box(x - 0.04, 0.9, 2.25, x + 0.07, 0.98, 2.35);
  }
  S.add('vice', 'small-on', { on: 'workbench' }).box(1.1, 0.9, 1.85, 1.4, 1.05, 2.0);
  const drill = S.add('drill', 'small-on', { on: 'workbench' });
  drill.box(0.2, 0.9, 2.1, 0.26, 1.05, 2.16); drill.box(0.15, 1.05, 2.1, 0.4, 1.11, 2.16);
  const can = S.add('oil-can', 'small-on', { on: 'workbench' });
  can.cyl(0.75, 0.9, 2.2, 0.04, 0.12); can.box(0.62, 1.0, 2.195, 0.71, 1.01, 2.205);
  const stool = S.add('stool', 'in-front', { on: 'floor', inFrontOf: 'workbench' });
  stool.cyl(-0.5, 0.6, 1.3, 0.17, 0.04);
  for (const [dx, dz] of [[0.1, 0], [-0.05, 0.087], [-0.05, -0.087]]) stool.boxAt(-0.5 + dx, 0, 1.3 + dz, 0.03, 0.6, 0.03);
  const frame = S.add('shelf-frame', 'furniture', { on: 'floor' });
  for (const [x, z] of [[2.6, -1.5], [2.96, -1.5], [2.6, 0.46], [2.96, 0.46]]) frame.box(x, 0, z, x + 0.04, 2.0, z + 0.04);
  [0.4, 1.0, 1.6].forEach((y, i) => S.add(`shelf-${i + 1}`, 'furniture', { on: 'shelf-frame' }).box(2.6, y, -1.5, 3.0, y + 0.03, 0.5));
  const boxes = [[1, -1.4, -1.0, 0.3], [1, -0.8, -0.4, 0.25], [1, -0.2, 0.3, 0.28], [2, -1.4, -0.9, 0.3], [2, -0.7, -0.3, 0.22],
    [2, -0.1, 0.4, 0.3], [3, -1.3, -0.7, 0.26], [3, -0.4, 0.2, 0.3]];
  boxes.forEach(([shelf, z0, z1, h], i) => { const y = [0.43, 1.03, 1.63][shelf - 1]; S.add(`box-${i + 1}`, 'small-on', { on: `shelf-${shelf}` }).box(2.65, y, z0, 2.95, y + h, z1); });
  S.add('pipe', 'thin', { on: 'wall-west' }).cyl(-2.95, 2.3, -2.4, 0.02, 4.8, 'z');
  const plank = S.add('plank', 'thin', { on: 'floor', against: 'wall-west' });
  const lean = 12, len = 2.2, px = -3 + 0.005 + len * Math.sin((lean * Math.PI) / 180);
  plank.box(px, 0, -1.2, px + 0.025, len, -1.0).tiltZ(0, lean, [px, 0]);
  S.add('frame-1', 'thin', { on: 'wall-west', face: 'front' }).box(-3, 1.3, 0.05, -2.98, 1.7, 0.55);
  S.add('frame-2', 'thin', { on: 'wall-south', face: 'front' }).box(-0.3, 1.5, 2.48, 0.3, 1.9, 2.5);
  S.add('frame-3', 'thin', { on: 'wall-north', face: 'front' }).box(1.2, 1.4, -2.5, 1.8, 1.8, -2.48);
  const bucket = S.add('bucket', 'container', { on: 'floor' });
  bucket.ring(-2.4, 0, 0.8, 0.15, 0.14, 0.3); bucket.cyl(-2.4, 0, 0.8, 0.14, 0.01);
  for (const [i, z] of [[1, -1.3], [2, -0.5]]) {
    const s = S.add(`sawhorse-${i}`, 'furniture', { on: 'floor' });
    s.box(0.6, 0.65, z - 0.04, 1.6, 0.72, z + 0.04);
    for (const x of [0.65, 1.5]) s.box(x, 0, z - 0.03, x + 0.05, 0.65, z + 0.03);
  }
  S.add('panel', 'furniture', { on: 'sawhorse-1' }).box(0.5, 0.72, -1.45, 1.7, 0.745, -0.35);
  const tb = S.add('toolbox', 'other', { on: 'floor' });
  tb.box(-1.8, 0, -1.7, -1.3, 0.25, -1.45); tb.box(-1.6, 0.25, -1.59, -1.5, 0.3, -1.56);
  const pend = S.add('pendant-lamp', 'other', { on: 'ceiling' });
  pend.cyl(-0.2, 1.8, 2.0, 0.008, H - 1.8); pend.ring(-0.2, 1.6, 2.0, 0.2, 0.19, 0.22);
  return S;
}

// The scan scene: the studio's geometry with names as a photogrammetry export might give them. Each studio object goes
// into the group named here; objects that share a group are merged into one `o` group. The walls, floor, ceiling and
// three objects keep their names.
export const SCAN_GROUPS = {
  'wall-north': 'wall-north', 'wall-south': 'wall-south', 'wall-east': 'wall-east', 'wall-west': 'wall-west',
  floor: 'floor', ceiling: 'ceiling', bookcase: 'bookcase', mirror: 'mirror', brazier: 'brazier',
  table: 'mesh_012', pot: 'mesh_012',
  'jug-1': 'Object_3', 'jug-2': 'Object_3', 'jug-3': 'Object_3', 'jug-4': 'Object_3',
  'wall-shelf': 'group7', kettle: 'group7',
  door: 'mesh_004', rug: 'Object_9', 'picture-frame-left': 'mesh_017', 'picture-frame-right': 'node_21',
  'long-shelf': 'geometry-2', cupboard: 'Object_14', lamp: 'mesh_008', chair: 'group12', tray: 'node3',
};

// ---- writing ---------------------------------------------------------------------------------------------------------

const fmt = (v) => String(r4(v) === 0 ? 0 : r4(v));
const round3 = (v) => Math.round(v * 1000) / 1000 || 0;

/** The OBJ, MTL, objects.json and README text of one scene. */
export function buildScene(name) {
  const S = name === 'studio' ? buildStudio() : name === 'flat' ? buildFlat() : name === 'workshop' ? buildWorkshop()
    : name === 'scan' ? buildStudio('scan') : null;
  if (!S) throw new Error(`no scene named ${name}`);
  const scan = name === 'scan';
  for (const o of S.objects) if (o.on && !S.objects.some((p) => p.name === o.on)) throw new Error(`${o.name} is on ${o.on}, which is not in ${name}`);
  if (scan) for (const o of S.objects) if (!SCAN_GROUPS[o.name]) throw new Error(`the scan has no group for ${o.name}`);

  // groups in the order their first object was added; each holds one or more objects
  const groups = new Map();
  S.objects.forEach((o, i) => {
    const g = scan ? SCAN_GROUPS[o.name] : o.name;
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push({ o, i });
  });
  const obj = [`# ${name}: written by test/fixtures/make-interiors.mjs (${GENERATOR_DATE}). Metres, y up, floor at y = 0.`, `mtllib ${name}.mtl`];
  const mtl = [`# materials for ${name}.obj, one plain colour per object`];
  let base = 1, tris = 0;
  for (const [g, members] of groups) {
    obj.push(`o ${g}`);
    for (const { o, i } of members) {
      const mat = scan ? `material_${String(i).padStart(2, '0')}` : o.name;
      mtl.push('', `newmtl ${mat}`, `Kd ${colourOf(o, i).map((c) => c.toFixed(3)).join(' ')}`, 'Ka 0 0 0', 'Ks 0.05 0.05 0.05', 'Ns 10', 'd 1', 'illum 2');
      obj.push(`usemtl ${mat}`);
      for (const p of o.shape.v) obj.push(`v ${p.map(fmt).join(' ')}`);
      for (const f of o.shape.f) { obj.push(`f ${f.map((k) => k + base).join(' ')}`); tris += f.length - 2; }
      base += o.shape.v.length;
    }
  }

  const all = boxOf(S.objects.flatMap((o) => o.shape.v));
  const objects = S.objects.map((o) => {
    const { min, max } = boxOf(o.shape.v);
    const e = {
      name: o.name, kind: o.kind,
      centre: min.map((v, i) => round3((v + max[i]) / 2)), size: min.map((v, i) => round3(max[i] - v)),
      on: o.on, surfacePoint: surfacePoint(o, min, max).map(round3),
    };
    if (o.inFrontOf) e.inFrontOf = o.inFrontOf;
    if (o.against) e.against = o.against;
    if (scan) e.group = SCAN_GROUPS[o.name];
    return e;
  });
  const json = { scene: name, generator: 'test/fixtures/make-interiors.mjs', date: GENERATOR_DATE, triangles: tris, bounds: [all.min.map(round3), all.max.map(round3)], objects };
  return { obj: obj.join('\n') + '\n', mtl: mtl.join('\n') + '\n', json: JSON.stringify(json, null, 2) + '\n', readme: README[name](json) + '\n', triangles: tris };
}

const README = {
  studio: (j) => `# studio\n\nWritten by test/fixtures/make-interiors.mjs (${GENERATOR_DATE}), a unit-test fixture drawn from boxes and cylinders, ${j.objects.length} objects and ${j.triangles} triangles. One room 5 by 4 m and 2.7 m high, with a door opening in the south wall and the door leaf standing open inside it. Hard cases: two picture frames and a mirror 2 cm thick on the walls; a pot on the table and a kettle on a wall shelf (small things on larger ones); a lamp standing 0.4 m in front of the cupboard and a chair in front of the bookcase; four near-identical jugs side by side on a shelf (jug-1 to jug-4, jug-3 a centimetre taller); an open brazier on the floor, a hollow ring 0.3 m tall with a tray inside, which travel must not climb into; a rug 3 cm thick. The walls, floor and ceiling each span more than half of the model on two axes and so are background. Every object's true name, kind, box, parent ("on") and a point on its face are in objects.json.`,
  flat: (j) => `# flat\n\nWritten by test/fixtures/make-interiors.mjs (${GENERATOR_DATE}), a unit-test fixture drawn from boxes and cylinders, ${j.objects.length} objects and ${j.triangles} triangles. A flat 10 by 6 m: a living room on the west, a corridor 1.2 m wide in the middle, a bedroom on the north-east and a kitchen on the south-east that is open to the corridor. The living room and the bedroom are joined to the corridor by doorways 0.9 m wide and 2.1 m tall. Hard cases: a long low sofa with two cushions and a guitar case lying on it (a thin thing lying on furniture); a mirror and picture frames on walls; a vase on a coffee table that stands on a rug; an armchair in front of a bookcase, a chair in front of the wardrobe and one at the kitchen table; four mugs in a row on a shelf; a kettle on the counter, a lamp on the bedside table, pillows on the bed; open containers on the floor (umbrella stand, bin, laundry basket) and a fruit bowl on a table. Deliberate: the inner walls are drawn as separate pieces either side of each doorway (partition-*, with a lintel-* above the gap), and each piece spans less than half of the model on every axis but height, so the page does NOT treat them as background. A note aimed at an inner wall can therefore be taken by an object near it, and the head's cone may pick an inner wall piece. This is a known hard case. The outer walls, floor and ceiling are background.`,
  workshop: (j) => `# workshop\n\nWritten by test/fixtures/make-interiors.mjs (${GENERATOR_DATE}), a unit-test fixture drawn from boxes and cylinders, ${j.objects.length} objects and ${j.triangles} triangles. One cluttered room 6 by 5 m with a window in the north wall and a door opening in the west wall. Hard cases: a long bench with tools in rows (chisel-1 to chisel-6, mallet-1 to mallet-3) and a vice, drill and oil can on it; a stool before the bench; shelves on a frame with eight boxes on them; four jars on the windowsill; a thin pipe 4 cm across along the west wall (long on one axis only, so not background); a plank leaning against the west wall at 12 degrees; three hanging frames; a bucket on the floor; a panel lying across two sawhorses; a lamp hanging from the ceiling. The walls, floor and ceiling are background.`,
  scan: (j) => `# scan\n\nWritten by test/fixtures/make-interiors.mjs (${GENERATOR_DATE}), a unit-test fixture drawn from boxes and cylinders, ${j.objects.length} objects in ${new Set(j.objects.map((o) => o.group)).size} OBJ groups and ${j.triangles} triangles. The studio's geometry again (the same builder) with names as a photogrammetry export might give them: most groups have generic names (mesh_012, Object_3, group7 and the like), which the page treats as no name; some objects are merged into one group (the table with its pot, the four jugs, the wall shelf with its kettle); only the walls, floor, ceiling, bookcase, mirror and brazier keep sensible names. objects.json keeps each object's true name and kind with the OBJ group it ended up in ("group"), so a script can score what the page should have named. Materials have generic names too.`,
};

/** Writes every scene into <out>/<name>/. */
export function writeScenes(out, names = SCENES) {
  for (const name of names) {
    const s = buildScene(name), dir = path.join(out, name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${name}.obj`), s.obj);
    fs.writeFileSync(path.join(dir, `${name}.mtl`), s.mtl);
    fs.writeFileSync(path.join(dir, 'objects.json'), s.json);
    fs.writeFileSync(path.join(dir, 'README.md'), s.readme);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--out');
  if (i < 0 || !process.argv[i + 1]) { console.error('usage: node test/fixtures/make-interiors.mjs --out <folder>'); process.exit(1); }
  const out = path.resolve(process.argv[i + 1]);
  writeScenes(out);
  for (const name of SCENES) console.log(`${path.join(out, name)}: ${buildScene(name).triangles} triangles`);
}
