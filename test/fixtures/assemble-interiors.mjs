// Two detailed, textured test interiors assembled from Poly Haven models (all CC0), each written as one GLB whose
// furniture and objects are separate meshes with meaningful names.
//
//   node test/fixtures/fetch-polyhaven.mjs --assets ~/xr-annotation/test-assets/polyhaven      (once: the downloads)
//   node test/fixtures/assemble-interiors.mjs --assets ~/xr-annotation/test-assets/polyhaven \
//        --out ~/xr-annotation/test-assets/interiors [--only parlour|atelier]
//   node test/fixtures/assemble-interiors.mjs --check ~/xr-annotation/test-assets/interiors/parlour ...   (reads a GLB back)
//
// For each room it writes <out>/<room>/<room>.glb, objects.json and README.md. The rooms are `parlour` (5 by 4 m, about
// 30 objects) and `atelier` (a cluttered workroom 6 by 5 m, about 50 objects). The plans below say which model goes
// where; the sizes and centres in objects.json are measured from the placed geometry, not taken from the plans.
//
// How the page reads a model decides the rules here (client/src/loaders.js, client/src/playback.js objectIndex):
//   - Metres, y up, the floor at y = 0, the room centred on x = 0, z = 0 and under 12 m across, so the page neither moves
//     nor scales it.
//   - The page names what a ray hits by the nearest object up the tree that has a name (namedNode). three.js's
//     GLTFLoader gives every mesh a name: the node's name when the node holds a mesh with one primitive, otherwise the
//     glTF mesh's own name or "mesh_<n>". A mesh named "mesh_3" stops the walk up the tree, and the page then treats the
//     hit as unnamed. So each placed object here is exactly one node, named for the object, holding a mesh with exactly
//     one primitive and nothing else. The model's own nodes, meshes and transforms are baked into that one primitive,
//     and none of the model's names survive. A model with several sets of textures gets one material whose textures are
//     an atlas of the originals side by side (buildMaterial). Glass and flame parts (alpha BLEND, or transmission) are
//     left out, since an atlas cannot hold them.
//   - An object whose box spans more than half of the model's extent on two or more axes is background. The floor, the
//     ceiling and each of the four walls are drawn to be such objects, and the build checks that nothing else is.
//   - Names are lower-case words joined by hyphens; near-identical objects are numbered (dining-chair-1 to -4).
//
// objects.json: { scene, generator, date, triangles, bounds: [min, max], objects: [ { name, kind, centre, size, on,
// inFrontOf, source } ] }. `on` is what the object rests on or hangs from (the floor, a table, a wall, the ceiling), null
// for the shell. `inFrontOf` names the object it stands before, or null. `source` is the Poly Haven id, or "shell" for
// the floor, ceiling, walls, the rug and the plank, which are drawn here with a Poly Haven texture.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GENERIC_NAME } from '../../shared/name-words.js';
import { KINDS } from './make-interiors.mjs';

export const GENERATOR = 'test/fixtures/assemble-interiors.mjs';
export const GENERATOR_DATE = '2026-12-17';
export const ROOMS = ['parlour', 'atelier'];
export const BACKGROUND_SHARE = 0.5;   // as in client/src/playback.js
export const NAME_RE = /^[a-z]+(-[a-z0-9]+)*$/;
const DOOR_H = 2.1;

// ---- the plans ---------------------------------------------------------------------------------------------------------
// Each object: name, kind (from make-interiors KINDS), and either `asset` (a Poly Haven id) with optional `parts` (the
// names of the model's nodes to take; all of them when absent), or `shape` for a textured quad or box drawn here. `at` is
// where the middle of the bottom of the placed object's box goes. at[1] may be 'on', to rest it on the object named by
// `on`, found by casting rays down onto that object's geometry from `from` metres (just above its top when absent),
// 'top', to stand it on the top of that object's box (a crate on the rim of another), or 'ceiling', to hang it there. `rot` is [x, y, z] in degrees,
// turned about x, then z, then y. Poly Haven models
// face +z, so a turn of 180 about y faces north (-z), 90 faces east (+x), -90 faces west. `against` names a wall: the
// coordinate across that wall is then set so that the object's box stands `gap` metres (0.03 by default) from it.
// `front` { of, gap } sets that coordinate so the object stands `gap` metres out from the front of the object `of`,
// which must itself stand against a wall. `scale` fixes a model drawn at the wrong scale.

const PARLOUR = {
  name: 'parlour', size: [5, 4], height: 2.7,
  door: { wall: 'wall-south', from: 1.3, to: 2.2 },
  textures: { floor: 'herringbone_parquet', wall: 'beige_wall_001', ceiling: 'white_stucco' },
  objects: [
    { name: 'rug', kind: 'rug', shape: { quad: [2.2, 1.5], texture: 'quatrefoil_jacquard_fabric' }, at: [0, 0.004, -0.45], on: 'floor' },
    { name: 'sofa', kind: 'furniture', asset: 'Sofa_01', at: [0, 0, 0], against: 'wall-north', on: 'floor' },
    { name: 'pillow-1', kind: 'small-on', asset: 'throw_pillows_01', parts: ['throw_pillows_01_pillow01'], at: [-0.42, 'on', -1.6], on: 'sofa', from: 0.5 },
    { name: 'pillow-2', kind: 'small-on', asset: 'throw_pillows_01', parts: ['throw_pillows_01_pillow02'], at: [0.42, 'on', -1.6], on: 'sofa', from: 0.5 },
    { name: 'coffee-table', kind: 'furniture', asset: 'modern_coffee_table_01', rot: [0, 90, 0], at: [0, 0.004, -0.55], on: 'rug' },
    { name: 'teapot', kind: 'small-on', asset: 'tea_set_01', parts: ['tea_set_01_teapot_01', 'tea_set_01_teapot_01_lid'], at: [0.3, 'on', -0.55], on: 'coffee-table' },
    { name: 'teacup-1', kind: 'small-on', asset: 'tea_set_01', parts: ['tea_set_01_cup_small_01'], at: [-0.12, 'on', -0.45], on: 'coffee-table' },
    { name: 'teacup-2', kind: 'small-on', asset: 'tea_set_01', parts: ['tea_set_01_cup_small_02'], at: [-0.32, 'on', -0.66], on: 'coffee-table' },
    { name: 'sugar-bowl', kind: 'small-on', asset: 'tea_set_01', parts: ['tea_set_01_sugar_cup_01', 'tea_set_01_sugar_cup_01_lid'], at: [0.02, 'on', -0.68], on: 'coffee-table' },
    { name: 'armchair-1', kind: 'furniture', asset: 'ArmChair_01', rot: [0, 144, 0], at: [-1.0, 0, 0.75], on: 'floor' },
    { name: 'armchair-2', kind: 'furniture', asset: 'ArmChair_01', rot: [0, -144, 0], at: [1.0, 0, 0.75], on: 'floor' },
    { name: 'mirror', kind: 'thin', asset: 'ornate_mirror_01', at: [0, 1.2, 0], against: 'wall-north', gap: 0.005, on: 'wall-north' },
    { name: 'picture-1', kind: 'thin', asset: 'hanging_picture_frame_01', rot: [0, 90, 0], at: [0, 1.15, -0.75], against: 'wall-west', gap: 0.005, on: 'wall-west' },
    { name: 'picture-2', kind: 'thin', asset: 'hanging_picture_frame_02', rot: [0, -90, 0], at: [0, 1.6, -0.9], against: 'wall-east', gap: 0.005, on: 'wall-east' },
    { name: 'cabinet', kind: 'furniture', asset: 'painted_wooden_cabinet', rot: [0, -90, 0], at: [0, 0, -0.9], against: 'wall-east', on: 'floor' },
    { name: 'vase', kind: 'small-on', asset: 'ceramic_vase_01', at: [2.2, 'on', -1.25], on: 'cabinet' },
    { name: 'lamp', kind: 'in-front', asset: 'vintage_oil_lamp', at: [0, 0, -0.9], front: { of: 'cabinet', gap: 0.4 }, on: 'floor', inFrontOf: 'cabinet' },
    ...[-2.05, -1.5, -0.95, -0.4].map((x, i) => ({ name: `dining-chair-${i + 1}`, kind: 'row', asset: 'dining_chair_02', rot: [0, 180, 0], at: [x, 0, 0], against: 'wall-south', on: 'floor' })),
    { name: 'shelf', kind: 'furniture', asset: 'Shelf_01', rot: [0, 90, 0], at: [0, 0, 0.45], against: 'wall-west', on: 'floor' },
    ...[0.13, 0.33, 0.53, 0.73].map((z, i) => ({ name: `brass-vase-${i + 1}`, kind: 'row', asset: 'brass_vase_03', at: [-2.34, 'on', z], on: 'shelf', from: 1.25 })),
    { name: 'basket', kind: 'container', asset: 'wicker_basket_02', parts: ['wicker_basket_02_base'], at: [1.95, 0, 0.55], on: 'floor' },
    { name: 'plant', kind: 'other', asset: 'potted_plant_02', at: [-2.05, 0, 0], against: 'wall-north', on: 'floor' },
    { name: 'side-table', kind: 'furniture', asset: 'side_table_01', at: [-1.25, 0, 0], against: 'wall-north', on: 'floor' },
    { name: 'small-plant', kind: 'small-on', asset: 'potted_plant_04', at: [-1.25, 'on', -1.75], on: 'side-table' },
    { name: 'wall-clock', kind: 'thin', asset: 'wall_clock', rot: [0, 180, 0], at: [-1.22, 1.75, 0], against: 'wall-south', gap: 0.005, on: 'wall-south' },
    { name: 'chandelier', kind: 'other', asset: 'Chandelier_01', at: [0, 'ceiling', -0.45], on: 'ceiling' },
  ],
  hardCases: [
    'small on large: teapot, teacup-1, teacup-2 and sugar-bowl on the coffee-table (which stands on the rug); pillow-1 and pillow-2 on the sofa; vase on the cabinet; small-plant on the side-table',
    'thin, on walls: mirror (wall-north, above the sofa), picture-1 (wall-west), picture-2 (wall-east, above the cabinet), wall-clock (wall-south); each 2 to 5 cm deep',
    'in front of: lamp, standing 0.4 m in front of the cabinet',
    'a row of four identical chairs along a wall: dining-chair-1 to dining-chair-4 (wall-south)',
    'a row of similar small things on a shelf: brass-vase-1 to brass-vase-4 on one board of the shelf',
    'an open container at floor level: basket (its lid left off)',
    'a rug as a thin textured quad 4 mm above the floor: rug',
    'a plant on the floor in the north-west corner: plant; a chandelier hanging from the ceiling: chandelier',
  ],
};

const ATELIER = {
  name: 'atelier', size: [6, 5], height: 2.7,
  door: { wall: 'wall-west', from: 1.2, to: 2.1 },
  textures: { floor: 'old_wood_floor', wall: 'worn_plaster_wall', ceiling: 'grey_plaster' },
  objects: [
    // north wall: the workbench and what is on it
    { name: 'workbench', kind: 'furniture', asset: 'painted_wooden_table', at: [0, 0, 0], against: 'wall-north', on: 'floor' },
    ...[-0.95, -0.87, -0.79].map((x, i) => ({ name: `screwdriver-${i + 1}`, kind: 'row', asset: 'screwdriver', rot: [90, 0, 0], at: [x, 'on', -1.75], on: 'workbench' })),
    { name: 'hammer', kind: 'small-on', asset: 'cross_pein_hammer', rot: [90, 0, 0], at: [-0.62, 'on', -1.75], on: 'workbench' },
    { name: 'pliers', kind: 'small-on', asset: 'pliers', rot: [90, 0, 0], at: [-0.45, 'on', -1.72], on: 'workbench' },
    { name: 'wrench', kind: 'small-on', asset: 'adjustable_wrench', rot: [90, 0, 0], at: [-0.3, 'on', -1.75], on: 'workbench' },
    ...[0.2, 0.31, 0.42, 0.53].map((x, i) => ({ name: `tin-${i + 1}`, kind: 'row', asset: 'cleaner_tin_01', at: [x, 'on', -2.3], on: 'workbench' })),
    { name: 'hand-plane', kind: 'small-on', asset: 'hand_plane_no4', rot: [0, 90, 0], at: [0.0, 'on', -1.75], on: 'workbench' },
    { name: 'measuring-tape', kind: 'small-on', asset: 'measuring_tape_01', at: [0.3, 'on', -1.7], on: 'workbench' },
    { name: 'drill', kind: 'small-on', asset: 'Drill_01', at: [0.62, 'on', -1.75], on: 'workbench' },
    { name: 'desk-lamp', kind: 'small-on', asset: 'desk_lamp_arm_01', rot: [0, 90, 0], at: [1.0, 'on', -2.25], on: 'workbench' },
    ...[-0.7, 0, 0.7].map((x, i) => ({ name: `stool-${i + 1}`, kind: 'in-front', asset: 'wooden_stool_01', at: [x, 0, 0], front: { of: 'workbench', gap: 0.15 }, on: 'floor', inFrontOf: 'workbench' })),
    { name: 'picture-1', kind: 'thin', asset: 'hanging_picture_frame_02', at: [-0.7, 1.45, 0], against: 'wall-north', gap: 0.005, on: 'wall-north' },
    { name: 'mirror', kind: 'thin', asset: 'ornate_mirror_01', at: [0.95, 1.3, 0], against: 'wall-north', gap: 0.005, on: 'wall-north' },
    // east wall: steel shelves with boxes and bottles, and a tool cart in front of them
    { name: 'steel-shelves', kind: 'furniture', asset: 'steel_frame_shelves_01', scale: 0.1, rot: [0, -90, 0], at: [0, 0, -0.75], against: 'wall-east', on: 'floor' },
    { name: 'box-1', kind: 'row', asset: 'cardboard_box_01', at: [2.68, 'on', -1.03], on: 'steel-shelves', from: 0.5 },
    { name: 'box-2', kind: 'row', asset: 'cardboard_box_01', at: [2.68, 'on', -0.47], on: 'steel-shelves', from: 0.5 },
    ...[-1.1, -1.0, -0.9].map((z, i) => ({ name: `bottle-${i + 1}`, kind: 'row', asset: 'multi_cleaner_bottle', at: [2.7, 'on', z], on: 'steel-shelves', from: 1.3 })),
    { name: 'spray-can-1', kind: 'small-on', asset: 'spray_paint_bottles', parts: ['spray_paint_bottles'], at: [2.7, 'on', -0.55], on: 'steel-shelves', from: 1.3 },
    { name: 'spray-can-2', kind: 'small-on', asset: 'spray_paint_bottles', parts: ['spray_paint_bottles_dirty'], at: [2.7, 'on', -0.42], on: 'steel-shelves', from: 1.3 },
    { name: 'tool-cart', kind: 'in-front', asset: 'tool_cart', rot: [0, -90, 0], at: [0, 0, -0.75], front: { of: 'steel-shelves', gap: 0.35 }, on: 'floor', inFrontOf: 'steel-shelves' },
    { name: 'picture-2', kind: 'thin', asset: 'hanging_picture_frame_01', rot: [0, -90, 0], at: [0, 1.15, 1.35], against: 'wall-east', gap: 0.005, on: 'wall-east' },
    { name: 'bucket-1', kind: 'container', asset: 'wooden_bucket_01', at: [0, 0, 0.45], against: 'wall-east', on: 'floor' },
    { name: 'plastic-crate-1', kind: 'container', asset: 'plastic_crate_02', at: [2.55, 0, 0], against: 'wall-north', on: 'floor' },
    { name: 'plastic-crate-2', kind: 'container', asset: 'plastic_crate_02', rot: [0, 8, 0], at: [2.55, 'top', -2.27], on: 'plastic-crate-1' },
    // south wall: bookshelf with pots, a chalkboard in front of it, a ladder leaning on the wall
    { name: 'bookshelf', kind: 'furniture', asset: 'wooden_bookshelf_worn', rot: [0, 180, 0], at: [0.9, 0, 0], against: 'wall-south', on: 'floor' },
    ...[0.48, 0.78, 1.08].map((x, i) => ({ name: `pot-${i + 1}`, kind: 'row', asset: 'planter_pot_clay', at: [x, 'on', 2.2], on: 'bookshelf', from: 1.0 })),
    { name: 'jug', kind: 'small-on', asset: 'jug_01', at: [0.6, 'on', 2.2], on: 'bookshelf', from: 1.5 },
    { name: 'bowl', kind: 'container', asset: 'wooden_bowl_02', at: [1.0, 'on', 2.2], on: 'bookshelf', from: 1.5 },
    { name: 'oil-can', kind: 'small-on', asset: 'small_oil_can_01', at: [1.3, 'on', 2.2], on: 'bookshelf', from: 1.5 },
    { name: 'chalkboard', kind: 'in-front', asset: 'standing_chalkboard_01', rot: [0, 90, 0], at: [1.25, 0, 0], front: { of: 'bookshelf', gap: 0.3 }, on: 'floor', inFrontOf: 'bookshelf' },
    { name: 'ladder', kind: 'thin', asset: 'ladder_sectioned_01', rot: [14, 0, 0], at: [-0.95, 0, 0], against: 'wall-south', gap: 0.01, on: 'wall-south' },
    // west wall: a door, a small table, a plank leaning on the wall, a painting
    { name: 'small-table', kind: 'furniture', asset: 'small_wooden_table_01', rot: [0, 90, 0], at: [0, 0, -0.2], against: 'wall-west', on: 'floor' },
    { name: 'toolbox', kind: 'small-on', asset: 'metal_toolbox', rot: [0, 90, 0], at: [-2.75, 'on', -0.35], on: 'small-table' },
    { name: 'watering-can', kind: 'small-on', asset: 'watering_can_metal_01', rot: [0, 120, 0], at: [-2.75, 'on', 0.07], on: 'small-table' },
    { name: 'painting', kind: 'thin', asset: 'fancy_picture_frame_01', rot: [0, 90, 0], at: [0, 1.3, -0.2], against: 'wall-west', gap: 0.005, on: 'wall-west' },
    { name: 'plank', kind: 'thin', shape: { box: [0.24, 2.2, 0.025], texture: 'plywood' }, rot: [-12, 90, 0], at: [0, 0, -1.6], against: 'wall-west', gap: 0.01, on: 'wall-west' },
    // floor: buckets and crates
    { name: 'bucket-2', kind: 'container', asset: 'wooden_bucket_01', rot: [0, 40, 0], at: [-2.45, 0, -2.0], on: 'floor' },
    { name: 'wooden-crate', kind: 'container', asset: 'wooden_crate_01', parts: ['wooden_crate_01', 'wooden_crate_01_latch'], at: [-2.0, 0, 0], against: 'wall-south', on: 'floor' },
    { name: 'tin-5', kind: 'small-on', asset: 'cleaner_tin_01', at: [-1.85, 'on', 2.25], on: 'wooden-crate' },
  ],
  hardCases: [
    'near-identical items in rows on the workbench: screwdriver-1 to screwdriver-3 lying 8 cm apart, tin-1 to tin-4 standing 11 cm apart; tin-5 is the same model inside the wooden-crate',
    'small on large: hammer, pliers, wrench, hand-plane, measuring-tape, drill and desk-lamp on the workbench; box-1, box-2, bottle-1 to bottle-3, spray-can-1 and spray-can-2 on boards of the steel-shelves; pot-1 to pot-3, jug, bowl and oil-can on boards of the bookshelf; toolbox and watering-can on the small-table; plastic-crate-2 stacked on plastic-crate-1',
    'in front of: stool-1 to stool-3 in front of the workbench; tool-cart in front of the steel-shelves; chalkboard in front of the bookshelf',
    'thin, on walls: picture-1 and mirror (wall-north, the mirror partly behind the desk-lamp), picture-2 (wall-east), painting (wall-west)',
    'leaning on a wall: ladder (wall-south, 14 degrees), plank (wall-west, 12 degrees, a textured box drawn here)',
    'open containers at floor level: bucket-1, bucket-2, wooden-crate (its lid left off), plastic-crate-1 (with plastic-crate-2 on it)',
  ],
};

export const PLANS = { parlour: PARLOUR, atelier: ATELIER };
export const MODEL_IDS = [...new Set(ROOMS.flatMap((r) => PLANS[r].objects.filter((o) => o.asset).map((o) => o.asset)))];
export const TEXTURE_IDS = [...new Set(ROOMS.flatMap((r) => [...Object.values(PLANS[r].textures), ...PLANS[r].objects.filter((o) => o.shape).map((o) => o.shape.texture)]))];

// ---- pure parts (unit tested in test/unit/assemble-interiors.test.mjs) --------------------------------------------------

const D2R = Math.PI / 180;
const qmul = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const axisQ = (axis, deg) => { const h = (deg * D2R) / 2, q = [0, 0, 0, Math.cos(h)]; q[axis] = Math.sin(h); return q; };

/** The turn `rot` = [x, y, z] degrees as a quaternion [x, y, z, w]: about x first, then z, then y (world axes). */
export function rotationOf(rot = [0, 0, 0]) {
  return qmul(axisQ(1, rot[1] || 0), qmul(axisQ(2, rot[2] || 0), axisQ(0, rot[0] || 0)));
}

/** Point `p` turned by quaternion `q`. */
export function rotate(q, p) {
  const [x, y, z, w] = q;
  const ix = w * p[0] + y * p[2] - z * p[1], iy = w * p[1] + z * p[0] - x * p[2], iz = w * p[2] + x * p[1] - y * p[0], iw = -x * p[0] - y * p[1] - z * p[2];
  return [ix * w - iw * x - iy * z + iz * y, iy * w - iw * y - iz * x + ix * z, iz * w - iw * z - ix * y + iy * x];
}

/** The box { min, max } of a list of points. */
export function boxOf(points) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const p of points) for (let i = 0; i < 3; i++) { if (p[i] < min[i]) min[i] = p[i]; if (p[i] > max[i]) max[i] = p[i]; }
  return { min, max };
}

/**
 * The node transform that puts a model, whose own points are `points`, at `at` turned by `rot`: the middle of the bottom
 * of the turned points' box lands on `at`. Returns { rotation, translation, box }, `box` being the placed box.
 */
export function placeTransform(points, rot, at) {
  const rotation = rotationOf(rot);
  const b = boxOf(points.map((p) => rotate(rotation, p)));
  const bottom = [(b.min[0] + b.max[0]) / 2, b.min[1], (b.min[2] + b.max[2]) / 2];
  const translation = [at[0] - bottom[0], at[1] - bottom[1], at[2] - bottom[2]];
  return { rotation, translation, box: { min: b.min.map((v, i) => v + translation[i]), max: b.max.map((v, i) => v + translation[i]) } };
}

/** For each wall, the axis across it and the sign of the wall's side of the room. */
export const WALL_SIDES = { 'wall-north': { axis: 2, sign: -1 }, 'wall-south': { axis: 2, sign: 1 }, 'wall-west': { axis: 0, sign: -1 }, 'wall-east': { axis: 0, sign: 1 } };

/**
 * `at` with the coordinate across `wall` set so that a box `size` long on that axis stands `gap` from the wall. The room
 * is centred on the origin and `half` = [half its width, half its depth].
 */
export function againstWall(at, wall, size, gap, half) {
  const s = WALL_SIDES[wall];
  if (!s) throw new Error(`no wall named ${wall}`);
  const out = [...at], h = s.axis === 0 ? half[0] : half[1];
  out[s.axis] = s.sign * (h - gap - size[s.axis] / 2);
  return out;
}

/** `at` with the coordinate across `wall` set so that a box `size` long stands `gap` out from the room side of `targetBox`. */
export function inFront(at, wall, size, gap, targetBox) {
  const s = WALL_SIDES[wall];
  const out = [...at];
  out[s.axis] = s.sign > 0 ? targetBox.min[s.axis] - gap - size[s.axis] / 2 : targetBox.max[s.axis] + gap + size[s.axis] / 2;
  return out;
}

/** Whether an object whose box is `size` is background in a model of extent `extent`, by the page's rule. */
export function isBackground(size, extent, share = BACKGROUND_SHARE) {
  return size.filter((s, i) => s > share * extent[i]).length >= 2;
}

/** Problems with a list of object names: not lower-case hyphenated words, generic, or used twice. Empty when fine. */
export function nameProblems(names) {
  const problems = [], seen = new Set();
  for (const n of names) {
    if (!NAME_RE.test(n)) problems.push(`${n}: not lower-case words joined by hyphens`);
    if (GENERIC_NAME.test(n)) problems.push(`${n}: a generic name the page ignores`);
    if (seen.has(n)) problems.push(`${n}: used twice`);
    seen.add(n);
  }
  return problems;
}

/**
 * The room shell as quads: floor, ceiling and four walls, each { name, kind, quads: [{ corners: [4 points], normal }] },
 * every quad wound to face into the room. The wall named in `room.door` has an opening from `from` to `to` (world x for
 * the north and south walls, world z for the east and west walls), DOOR_H high. That wall is drawn as the pieces either
 * side of the opening and the lintel above it, one object that still spans the whole wall.
 */
export function planShell(room) {
  const [W, Dp] = room.size, H = room.height, x0 = -W / 2, x1 = W / 2, z0 = -Dp / 2, z1 = Dp / 2;
  // rectangles [c0, y0, c1, y1] along the wall's axis, mapped to 3D by `at`; `flip` reverses the winding
  const wall = (name, c0, c1, at, flip, normal) => {
    const d = room.door && room.door.wall === name ? room.door : null;
    const rects = d ? [[c0, 0, d.from, H], [d.to, 0, c1, H], [d.from, DOOR_H, d.to, H]] : [[c0, 0, c1, H]];
    const quads = rects.map(([a0, b0, a1, b1]) => {
      const corners = [at(a0, b0), at(a1, b0), at(a1, b1), at(a0, b1)];
      return { corners: flip ? [corners[1], corners[0], corners[3], corners[2]] : corners, normal };
    });
    return { name, kind: 'wall', quads };
  };
  return [
    { name: 'floor', kind: 'floor', quads: [{ corners: [[x0, 0, z1], [x1, 0, z1], [x1, 0, z0], [x0, 0, z0]], normal: [0, 1, 0] }] },
    { name: 'ceiling', kind: 'ceiling', quads: [{ corners: [[x0, H, z0], [x1, H, z0], [x1, H, z1], [x0, H, z1]], normal: [0, -1, 0] }] },
    wall('wall-north', x0, x1, (c, y) => [c, y, z0], false, [0, 0, 1]),
    wall('wall-south', x0, x1, (c, y) => [c, y, z1], true, [0, 0, -1]),
    wall('wall-west', z0, z1, (c, y) => [x0, y, c], true, [1, 0, 0]),
    wall('wall-east', z0, z1, (c, y) => [x1, y, c], false, [-1, 0, 0]),
  ];
}

/** objects.json's content from a room and its placed objects ({ name, kind, box, on, inFrontOf, source }). */
export function objectsJson(room, placed, triangles) {
  const r3 = (v) => Math.round(v * 1000) / 1000 || 0;
  const all = boxOf(placed.flatMap((o) => [o.box.min, o.box.max]));
  return {
    scene: room.name, generator: GENERATOR, date: GENERATOR_DATE, triangles,
    bounds: [all.min.map(r3), all.max.map(r3)],
    objects: placed.map((o) => ({
      name: o.name, kind: o.kind,
      centre: o.box.min.map((v, i) => r3((v + o.box.max[i]) / 2)),
      size: o.box.min.map((v, i) => r3(o.box.max[i] - v)),
      on: o.on ?? null, inFrontOf: o.inFrontOf ?? null, source: o.source,
    })),
  };
}

/** Problems with an objects.json: its fields, kinds and names, `on` and `inFrontOf` naming objects, the background rule. */
export function objectsJsonProblems(j) {
  const p = [];
  for (const k of ['scene', 'generator', 'date', 'triangles', 'bounds', 'objects']) if (!(k in j)) p.push(`no ${k}`);
  if (!Array.isArray(j.objects) || !Array.isArray(j.bounds)) return p;
  const names = new Set(j.objects.map((o) => o.name));
  p.push(...nameProblems(j.objects.map((o) => o.name)));
  const extent = j.bounds[1].map((v, i) => v - j.bounds[0][i]);
  for (const o of j.objects) {
    for (const k of ['name', 'kind', 'centre', 'size', 'on', 'inFrontOf', 'source']) if (!(k in o)) p.push(`${o.name}: no ${k}`);
    if (!KINDS.includes(o.kind)) p.push(`${o.name}: unknown kind ${o.kind}`);
    if (o.on != null && !names.has(o.on)) p.push(`${o.name}: on ${o.on}, which is not an object`);
    if (o.inFrontOf != null && !names.has(o.inFrontOf)) p.push(`${o.name}: in front of ${o.inFrontOf}, which is not an object`);
    const shell = ['wall', 'floor', 'ceiling'].includes(o.kind);
    if (Array.isArray(o.size) && isBackground(o.size, extent) !== shell) p.push(`${o.name}: ${shell ? 'is part of the shell but not background' : 'is background but not part of the shell'}`);
  }
  return p;
}

/** The highest point at or below `fromY` where a vertical line at (x, z) meets one of `tris` (flat [ax, ay, az, bx, ...]), or -Infinity. */
export function surfaceBelow(tris, x, z, fromY) {
  let best = -Infinity;
  for (let i = 0; i < tris.length; i += 9) {
    const ax = tris[i], az = tris[i + 2], bx = tris[i + 3], bz = tris[i + 5], cx = tris[i + 6], cz = tris[i + 8];
    const d = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
    if (Math.abs(d) < 1e-12) continue;
    const l1 = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / d, l2 = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / d, l3 = 1 - l1 - l2;
    if (l1 < 0 || l2 < 0 || l3 < 0) continue;
    const y = l1 * tris[i + 1] + l2 * tris[i + 4] + l3 * tris[i + 7];
    if (y <= fromY + 1e-6 && y > best) best = y;
  }
  return best;
}

// ---- reading a model: its geometry, baked into its own coordinates ------------------------------------------------------

const mat4mul = (a, b) => { const o = new Array(16).fill(0); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k]; return o; };
const xform = (m, p) => [m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12], m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13], m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]];
/** A normal turned by the inverse transpose of the upper 3 by 3 of `m`, made unit length. */
const xformNormal = (m, n) => {
  const a = m[0], b = m[4], c = m[8], d = m[1], e = m[5], f = m[9], g = m[2], h = m[6], i = m[10];
  const v = [
    (e * i - f * h) * n[0] - (d * i - f * g) * n[1] + (d * h - e * g) * n[2],
    -(b * i - c * h) * n[0] + (a * i - c * g) * n[1] - (a * h - b * g) * n[2],
    (b * f - c * e) * n[0] - (a * f - c * d) * n[1] + (a * e - b * d) * n[2],
  ];
  const l = Math.hypot(...v) || 1;
  return v.map((x) => x / l);
};

/**
 * The geometry of a model (a gltf-transform Document), or of the nodes named in `parts` and everything under them, in the
 * model's own coordinates with every node transform applied and `scale` on top, as groups by material:
 * { groups: [{ material, positions, normals, uvs, indices }], dropped }. Primitives whose material is see-through (alpha
 * BLEND, or transmission) are left out and counted in `dropped`, unless nothing else is left. No names are kept.
 */
export function collectGeometry(doc, parts = null, scale = 1, keepSeeThrough = false) {
  const scene = doc.getRoot().getDefaultScene() || doc.getRoot().listScenes()[0];
  const wanted = parts ? new Set(parts) : null;
  const found = new Set();
  const groups = new Map();
  let dropped = 0;
  const visit = (node, parent, taken) => {
    const m = mat4mul(parent, node.getMatrix());
    if (wanted?.has(node.getName())) found.add(node.getName());
    const take = taken || !wanted || wanted.has(node.getName());
    const mesh = node.getMesh();
    if (mesh && take) {
      for (const prim of mesh.listPrimitives()) {
        const mat = prim.getMaterial();
        const seeThrough = mat && (mat.getAlphaMode() === 'BLEND' || mat.getExtension('KHR_materials_transmission'));
        if (seeThrough && !keepSeeThrough) { dropped++; continue; }
        const pos = prim.getAttribute('POSITION'), nor = prim.getAttribute('NORMAL'), uv = prim.getAttribute('TEXCOORD_0'), idx = prim.getIndices();
        let g = groups.get(mat);
        if (!g) { g = { material: mat, positions: [], normals: [], uvs: [], indices: [] }; groups.set(mat, g); }
        const base = g.positions.length, v = [], n = [], t = [];
        for (let i = 0; i < pos.getCount(); i++) {
          g.positions.push(xform(m, pos.getElement(i, v)).map((c) => c * scale));
          g.normals.push(nor ? xformNormal(m, nor.getElement(i, n)) : [0, 1, 0]);
          g.uvs.push(uv ? [...uv.getElement(i, t)] : [0.5, 0.5]);
        }
        const count = idx ? idx.getCount() : pos.getCount();
        for (let i = 0; i < count; i++) g.indices.push(base + (idx ? idx.getScalar(i) : i));
      }
    }
    for (const child of node.listChildren()) visit(child, m, take && !!wanted);
  };
  const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  for (const node of scene.listChildren()) visit(node, I, false);
  if (wanted) for (const w of wanted) if (!found.has(w)) throw new Error(`the model has no node named ${w}`);
  // a model that is see-through all over (a crate whose holes are in its texture's alpha) is kept whole
  if (!groups.size && dropped && !keepSeeThrough) return collectGeometry(doc, parts, scale, true);
  return { groups: [...groups.values()], dropped };
}

// ---- writing: libraries loaded only when a room is built ---------------------------------------------------------------

let L = null;   // gltf-transform and sharp, so that the pure parts above load without them
async function libs() {
  if (!L) {
    const [core, ext, fn, sharp] = await Promise.all([import('@gltf-transform/core'), import('@gltf-transform/extensions'), import('@gltf-transform/functions'), import('sharp')]);
    L = { ...core, ALL_EXTENSIONS: ext.ALL_EXTENSIONS, dedup: fn.dedup, prune: fn.prune, sharp: sharp.default };
  }
  return L;
}

/** gltf-transform's core module, for a test that builds a small model in memory. */
export const gltfCore = () => import('@gltf-transform/core');

const CELL = 1024;   // one material's cell in an atlas: the 1k textures as they come

/** A key for a material's set of textures, so that materials sharing one set (differing only in factors) share a cell. */
const texKey = (m) => (m ? [m.getBaseColorTexture(), m.getNormalTexture(), m.getMetallicRoughnessTexture()].map((t) => (t ? t.getURI() || t.getName() || 'unnamed' : '-')).join('|') : 'none');

async function rawCell(tex, fill) {
  if (!tex) { const b = Buffer.alloc(CELL * CELL * 3); for (let i = 0; i < b.length; i += 3) b.set(fill, i); return b; }
  return L.sharp(Buffer.from(tex.getImage())).resize(CELL, CELL, { fit: 'fill' }).removeAlpha().toColourspace('srgb').raw().toBuffer();
}

/**
 * One material in `out` for a placed model. With one set of textures it is a copy of the model's material (images shared
 * across models through `texCache`). With several sets it is an atlas: each set gets a CELL by CELL cell in one image per
 * map (colour, normal, roughness and metal), the factors are baked into the cells, and each group's UVs are moved into
 * its cell. Returns { material, uvOf }, where uvOf(group) maps that group's UVs.
 */
async function buildMaterial(out, groups, name, texCache) {
  const sets = [...new Map(groups.map((g) => [texKey(g.material), g.material])).entries()];
  if (!sets.length) throw new Error(`${name}: no geometry left to draw`);
  const texture = (tex) => {
    const bytes = Buffer.from(tex.getImage());
    const key = `${bytes.length}:${bytes.subarray(0, 256).toString('hex')}:${bytes.subarray(-256).toString('hex')}`;
    if (!texCache.has(key)) texCache.set(key, out.createTexture().setImage(bytes).setMimeType(tex.getMimeType()));
    return texCache.get(key);
  };
  const mat = out.createMaterial(name).setDoubleSided(groups.some((g) => g.material?.getDoubleSided()));
  if (sets.length === 1) {
    const src = sets[0][1];
    if (src) {
      mat.setBaseColorFactor(src.getBaseColorFactor()).setMetallicFactor(src.getMetallicFactor()).setRoughnessFactor(src.getRoughnessFactor())
        .setAlphaMode(src.getAlphaMode()).setAlphaCutoff(src.getAlphaCutoff());
      if (src.getBaseColorTexture()) mat.setBaseColorTexture(texture(src.getBaseColorTexture()));
      if (src.getNormalTexture()) mat.setNormalTexture(texture(src.getNormalTexture())).setNormalScale(src.getNormalScale());
      if (src.getMetallicRoughnessTexture()) mat.setMetallicRoughnessTexture(texture(src.getMetallicRoughnessTexture()));
      if (src.getOcclusionTexture()) mat.setOcclusionTexture(texture(src.getOcclusionTexture()));
    }
    return { material: mat, uvOf: () => (uv) => uv };
  }
  const cols = Math.ceil(Math.sqrt(sets.length)), rows = Math.ceil(sets.length / cols);
  const W = cols * CELL, H = rows * CELL;
  const maps = { colour: Buffer.alloc(W * H * 3), normal: Buffer.alloc(W * H * 3), 'roughness-metal': Buffer.alloc(W * H * 3) };
  const toSrgb = (c) => Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055));
  const put = (dst, cell, k) => { const cx = (k % cols) * CELL, cy = Math.floor(k / cols) * CELL; for (let y = 0; y < CELL; y++) cell.copy(dst, ((cy + y) * W + cx) * 3, y * CELL * 3, (y + 1) * CELL * 3); };
  for (let k = 0; k < sets.length; k++) {
    const m = sets[k][1];
    const f = m ? m.getBaseColorFactor() : [1, 1, 1, 1];
    const colour = await rawCell(m?.getBaseColorTexture(), f.slice(0, 3).map(toSrgb));
    if (m?.getBaseColorTexture() && f.slice(0, 3).some((c) => c !== 1)) for (let i = 0; i < colour.length; i++) colour[i] = Math.min(255, Math.round(colour[i] * f[i % 3] ** (1 / 2.2)));
    put(maps.colour, colour, k);
    put(maps.normal, await rawCell(m?.getNormalTexture(), [128, 128, 255]), k);
    const rf = m ? m.getRoughnessFactor() : 1, mf = m ? m.getMetallicFactor() : 0;
    const mr = await rawCell(m?.getMetallicRoughnessTexture(), [255, 255, 255]);
    for (let i = 0; i < mr.length; i += 3) { mr[i] = 255; mr[i + 1] = Math.round(mr[i + 1] * rf); mr[i + 2] = Math.round(mr[i + 2] * mf); }
    put(maps['roughness-metal'], mr, k);
  }
  const tex = async (label) => out.createTexture(`${name}-${label}`).setMimeType('image/jpeg')
    .setImage(await L.sharp(maps[label], { raw: { width: W, height: H, channels: 3 } }).jpeg({ quality: 88 }).toBuffer());
  mat.setBaseColorTexture(await tex('colour')).setNormalTexture(await tex('normal')).setMetallicRoughnessTexture(await tex('roughness-metal'));
  const cellOf = new Map(sets.map(([key], k) => [key, k]));
  const inset = 2 / CELL;   // keeps each cell's UVs off its edges, so texture filtering does not reach the neighbour
  return {
    material: mat,
    uvOf: (g) => {
      const k = cellOf.get(texKey(g.material)), cx = k % cols, cy = Math.floor(k / cols);
      return ([u, v]) => {
        const cu = Math.min(1, Math.max(0, u)), cv = Math.min(1, Math.max(0, v));
        return [(cx + inset + cu * (1 - 2 * inset)) / cols, (cy + inset + cv * (1 - 2 * inset)) / rows];
      };
    },
  };
}

/** One primitive in `out` from geometry groups, all on one material. Returns { prim, points, indices, tris }. */
async function buildPrimitive(out, buffer, groups, material, uvOf) {
  const n = groups.reduce((s, g) => s + g.positions.length, 0), m = groups.reduce((s, g) => s + g.indices.length, 0);
  const P = new Float32Array(n * 3), N = new Float32Array(n * 3), T = new Float32Array(n * 2), I = new Uint32Array(m);
  const points = [];
  let v = 0, t = 0;
  for (const g of groups) {
    const map = uvOf(g), base = v;
    for (let i = 0; i < g.positions.length; i++, v++) {
      P.set(g.positions[i], v * 3); N.set(g.normals[i], v * 3); T.set(map(g.uvs[i]), v * 2);
      points.push(g.positions[i]);
    }
    for (const i of g.indices) I[t++] = base + i;
  }
  const acc = (arr, type) => out.createAccessor().setArray(arr).setType(type).setBuffer(buffer);
  const prim = out.createPrimitive().setMode(L.Primitive.Mode.TRIANGLES).setMaterial(material)
    .setAttribute('POSITION', acc(P, 'VEC3')).setAttribute('NORMAL', acc(N, 'VEC3')).setAttribute('TEXCOORD_0', acc(T, 'VEC2'))
    .setIndices(acc(n < 65536 ? Uint16Array.from(I) : I, 'SCALAR'));
  return { prim, points, indices: I, tris: m / 3 };
}

// ---- the shell and the drawn shapes ------------------------------------------------------------------------------------

/** Quads as one geometry group, its UVs the quad's position on its plane over the texture's real size `tile` (metres). */
function quadsGeometry(quads, tile) {
  const g = { material: null, positions: [], normals: [], uvs: [], indices: [] };
  for (const q of quads) {
    const base = g.positions.length;
    const ax = Math.abs(q.normal[1]) > 0.5 ? [0, 2] : Math.abs(q.normal[0]) > 0.5 ? [2, 1] : [0, 1];
    for (const c of q.corners) { g.positions.push(c); g.normals.push(q.normal); g.uvs.push([c[ax[0]] / tile[0], -c[ax[1]] / tile[1]]); }
    g.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return g;
}

/** A box w (x) by h (y) by d (z) standing on y = 0 and centred on x and z, as quads facing out. */
function boxQuads([w, h, d]) {
  const x0 = -w / 2, x1 = w / 2, z0 = -d / 2, z1 = d / 2;
  const q = (corners, normal) => ({ corners, normal });
  return [
    q([[x0, 0, z1], [x1, 0, z1], [x1, h, z1], [x0, h, z1]], [0, 0, 1]), q([[x1, 0, z0], [x0, 0, z0], [x0, h, z0], [x1, h, z0]], [0, 0, -1]),
    q([[x1, 0, z1], [x1, 0, z0], [x1, h, z0], [x1, h, z1]], [1, 0, 0]), q([[x0, 0, z0], [x0, 0, z1], [x0, h, z1], [x0, h, z0]], [-1, 0, 0]),
    q([[x0, h, z1], [x1, h, z1], [x1, h, z0], [x0, h, z0]], [0, 1, 0]), q([[x0, 0, z0], [x1, 0, z0], [x1, 0, z1], [x0, 0, z1]], [0, -1, 0]),
  ];
}

/** The material for a Poly Haven texture (its colour map, repeated), made once per room. */
function textureMaterial(out, assets, id, cache, glow = 0) {
  if (!cache.has(id)) {
    const tex = out.createTexture(id).setImage(fs.readFileSync(path.join(assets, 'textures', id, `${id}_diff_1k.jpg`))).setMimeType('image/jpeg');
    const mat = out.createMaterial(id).setBaseColorTexture(tex).setRoughnessFactor(0.85).setMetallicFactor(0);
    mat.getBaseColorTextureInfo().setWrapS(10497).setWrapT(10497);   // REPEAT
    // The page lights a scene from above (a hemisphere light and a sun), so a ceiling facing down gets only the
    // hemisphere's dark ground colour and looks like the empty background. A little of its own colour as emission
    // makes it read as a ceiling.
    if (glow) { mat.setEmissiveTexture(tex).setEmissiveFactor([glow, glow, glow]); mat.getEmissiveTextureInfo().setWrapS(10497).setWrapT(10497); }
    cache.set(id, mat);
  }
  return cache.get(id);
}

// ---- one room --------------------------------------------------------------------------------------------------------

/** Builds one room. Returns { doc, io, json, log, assetIds }. */
export async function buildRoom(name, assets) {
  const room = PLANS[name];
  if (!room) throw new Error(`no room named ${name}`);
  await libs();
  const io = new L.NodeIO().registerExtensions(L.ALL_EXTENSIONS);
  const out = new L.Document();
  const scene = out.createScene();
  out.getRoot().setDefaultScene(scene);
  const buffer = out.createBuffer();
  const sizes = JSON.parse(fs.readFileSync(path.join(assets, 'textures', 'sizes.json'), 'utf8'));
  const half = [room.size[0] / 2, room.size[1] / 2];
  const texCache = new Map(), shellMats = new Map(), sources = new Map(), units = new Map();
  const placed = [], byName = new Map(), log = [];
  let triangles = 0;

  const shell = planShell(room);
  const problems = nameProblems([...shell.map((s) => s.name), ...room.objects.map((o) => o.name)]);
  if (problems.length) throw new Error(problems.join('; '));

  /** Adds a node for a unit (a mesh in its own coordinates) at a place, and records it. */
  const place = (o, unit, rot, at, source) => {
    const t = placeTransform(unit.points, rot, at);
    scene.addChild(out.createNode(o.name).setMesh(unit.mesh).setRotation(t.rotation).setTranslation(t.translation));
    const tris = new Float32Array(unit.indices.length * 3);
    const pts = unit.points.map((p) => rotate(t.rotation, p).map((c, i) => c + t.translation[i]));
    for (let i = 0; i < unit.indices.length; i++) tris.set(pts[unit.indices[i]], i * 3);
    triangles += unit.indices.length / 3;
    const e = { name: o.name, kind: o.kind, box: t.box, on: o.on ?? null, inFrontOf: o.inFrontOf ?? null, source, tris };
    placed.push(e); byName.set(o.name, e);
  };
  const shapeUnit = (g, material) => {
    const prim = out.createPrimitive().setMaterial(material)
      .setAttribute('POSITION', out.createAccessor().setArray(new Float32Array(g.positions.flat())).setType('VEC3').setBuffer(buffer))
      .setAttribute('NORMAL', out.createAccessor().setArray(new Float32Array(g.normals.flat())).setType('VEC3').setBuffer(buffer))
      .setAttribute('TEXCOORD_0', out.createAccessor().setArray(new Float32Array(g.uvs.flat())).setType('VEC2').setBuffer(buffer))
      .setIndices(out.createAccessor().setArray(new Uint16Array(g.indices)).setType('SCALAR').setBuffer(buffer));
    return { mesh: out.createMesh().addPrimitive(prim), points: g.positions, indices: g.indices };
  };

  // the shell, drawn where it stands (its node has no transform: the bottom of its box is already where it goes)
  for (const s of shell) {
    const unit = shapeUnit(quadsGeometry(s.quads, sizes[room.textures[s.kind]]), textureMaterial(out, assets, room.textures[s.kind], shellMats, s.kind === 'ceiling' ? 0.45 : 0));
    const b = boxOf(unit.points);
    place(s, unit, [0, 0, 0], [(b.min[0] + b.max[0]) / 2, b.min[1], (b.min[2] + b.max[2]) / 2], 'shell');
  }

  // the objects, in plan order: a thing that rests on another comes after it
  for (const o of room.objects) {
    let unit;
    if (o.asset) {
      const key = `${o.asset}|${(o.parts || []).join(',')}|${o.scale || 1}`;
      if (!units.has(key)) {
        if (!sources.has(o.asset)) sources.set(o.asset, await io.read(path.join(assets, 'models', o.asset, `${o.asset}_1k.gltf`)));
        const { groups, dropped } = collectGeometry(sources.get(o.asset), o.parts || null, o.scale || 1);
        const { material, uvOf } = await buildMaterial(out, groups, o.asset, texCache);
        const built = await buildPrimitive(out, buffer, groups, material, uvOf);
        const sets = new Set(groups.map((g) => texKey(g.material))).size;
        units.set(key, { mesh: out.createMesh().addPrimitive(built.prim), points: built.points, indices: built.indices });
        if (sets > 1 || dropped) log.push(`${o.asset}${o.parts ? ` (${o.parts.join(', ')})` : ''}: ${sets} texture set(s)${sets > 1 ? ' joined in an atlas' : ''}${dropped ? `, ${dropped} see-through primitive(s) left out` : ''}`);
      }
      unit = units.get(key);
    } else {
      const s = o.shape;
      const quads = s.quad
        ? [{ corners: [[-s.quad[0] / 2, 0, s.quad[1] / 2], [s.quad[0] / 2, 0, s.quad[1] / 2], [s.quad[0] / 2, 0, -s.quad[1] / 2], [-s.quad[0] / 2, 0, -s.quad[1] / 2]], normal: [0, 1, 0] }]
        : boxQuads(s.box);
      unit = shapeUnit(quadsGeometry(quads, sizes[s.texture]), textureMaterial(out, assets, s.texture, shellMats));
    }
    // where it goes
    const rot = o.rot || [0, 0, 0];
    const turned = boxOf(unit.points.map((p) => rotate(rotationOf(rot), p)));
    const size = turned.max.map((v, i) => v - turned.min[i]);
    let at = [...o.at];
    if (o.against) at = againstWall(at, o.against, size, o.gap ?? 0.03, half);
    if (o.front) {
      const target = byName.get(o.front.of), wall = room.objects.find((p) => p.name === o.front.of)?.against;
      if (!target || !wall) throw new Error(`${o.name}: in front of ${o.front.of}, which is not placed against a wall`);
      at = inFront(at, wall, size, o.front.gap, target.box);
    }
    if (at[1] === 'ceiling') at[1] = room.height - size[1];
    if (at[1] === 'top') at[1] = byName.get(o.on).box.max[1] + 0.001;   // stacked on the rim of an open container
    if (at[1] === 'on') {
      const target = byName.get(o.on);
      if (!target) throw new Error(`${o.name}: on ${o.on}, which is not placed before it`);
      const from = o.from ?? target.box.max[1] + 0.01;
      // rays down at the middle of the object's footprint and toward its corners; it rests on the highest point met
      let top = -Infinity;
      for (const [fx, fz] of [[0, 0], [-0.3, -0.3], [0.3, -0.3], [-0.3, 0.3], [0.3, 0.3]]) top = Math.max(top, surfaceBelow(target.tris, at[0] + fx * size[0], at[2] + fz * size[2], from));
      if (!Number.isFinite(top)) throw new Error(`${o.name}: nothing of ${o.on} below (${at[0]}, ${at[2]}) under ${from} m`);
      at[1] = top + 0.001;
    }
    place(o, unit, rot, at, o.asset || 'shell');
  }

  // checks of the room as built: inside the room, the shell background and nothing else
  const json = objectsJson(room, placed, triangles);
  const jp = objectsJsonProblems(json);
  for (const e of placed) {
    const outside = e.box.min[0] < -half[0] - 1e-3 || e.box.max[0] > half[0] + 1e-3 || e.box.min[2] < -half[1] - 1e-3 || e.box.max[2] > half[1] + 1e-3 || e.box.min[1] < -1e-3 || e.box.max[1] > room.height + 1e-3;
    if (outside) jp.push(`${e.name}: outside the room (${e.box.min.map((v) => v.toFixed(2))} to ${e.box.max.map((v) => v.toFixed(2))})`);
  }
  if (jp.length) throw new Error(`${name}: ${jp.join('; ')}`);

  await out.transform(L.dedup(), L.prune());
  return { doc: out, io, json, log, assetIds: [...sources.keys()] };
}

// ---- the README ------------------------------------------------------------------------------------------------------

function readme(room, json, glbBytes, assetIds, log) {
  const desc = room.name === 'parlour'
    ? `One room ${room.size[0]} by ${room.size[1]} m and ${room.height} m high, furnished as a parlour, with a door opening in the south wall.`
    : `One cluttered workroom ${room.size[0]} by ${room.size[1]} m and ${room.height} m high, with a door opening in the west wall.`;
  const shapes = room.objects.filter((o) => o.shape);
  return [
    `# ${room.name}`, '',
    `Written by ${GENERATOR} (${GENERATOR_DATE}) from Poly Haven models and textures, all CC0. ${desc} ${json.objects.length} objects, 6 of them the floor, ceiling and walls; ${json.triangles} triangles; GLB ${(glbBytes / 1048576).toFixed(1)} MB (${glbBytes} bytes). Metres, y up, the floor at y = 0, centred on x = 0, z = 0.`, '',
    'Every object is one node named for it, holding one mesh with one primitive, so the page names it by that node. The floor, the ceiling and the four walls each span more than half of the model on two axes and so are background; nothing else does. The sizes and centres in objects.json are measured from the placed geometry.', '',
    '## Hard cases', '', ...room.hardCases.map((h) => `- ${h}`), '',
    '## Poly Haven assets', '',
    `Models: ${assetIds.join(', ')}.`, '',
    `Textures (colour maps only): ${[...new Set([...Object.values(room.textures), ...shapes.map((o) => o.shape.texture)])].join(', ')}, for the floor, walls and ceiling${shapes.length ? ` and the ${shapes.map((o) => o.name).join(' and the ')}` : ''}.`, '',
    'Each is at https://polyhaven.com/a/<id> under CC0.', '',
    ...(log.length ? ['## Models changed to fit one primitive per object', '', ...log.map((l) => `- ${l}`), ''] : []),
  ].join('\n');
}

/** Builds and writes each room. Returns [{ name, objects, triangles, bytes, log }]. */
export async function writeRooms(assets, outDir, names = ROOMS) {
  const results = [];
  for (const name of names) {
    const { doc, io, json, log, assetIds } = await buildRoom(name, assets);
    const dir = path.join(outDir, name);
    fs.mkdirSync(dir, { recursive: true });
    const glb = await io.writeBinary(doc);
    fs.writeFileSync(path.join(dir, `${name}.glb`), glb);
    fs.writeFileSync(path.join(dir, 'objects.json'), JSON.stringify(json, null, 2) + '\n');
    fs.writeFileSync(path.join(dir, 'README.md'), readme(PLANS[name], json, glb.byteLength, assetIds, log));
    results.push({ name, objects: json.objects.length, triangles: json.triangles, bytes: glb.byteLength, log });
  }
  return results;
}

/**
 * Reads a written room back and checks it against its objects.json: one top-level node per object, named for it, with
 * one mesh of one primitive and no children; no other node and no named mesh; the triangle count; the bounds (within a
 * millimetre); each object's box (within a millimetre); and every `on` and `inFrontOf` naming an object. Returns
 * { problems, nodes, triangles, bounds }.
 */
export async function checkRoom(dir) {
  await libs();
  const name = path.basename(dir);
  const json = JSON.parse(fs.readFileSync(path.join(dir, 'objects.json'), 'utf8'));
  const doc = await new L.NodeIO().registerExtensions(L.ALL_EXTENSIONS).read(path.join(dir, `${name}.glb`));
  const problems = objectsJsonProblems(json);
  const root = doc.getRoot(), scene = root.getDefaultScene() || root.listScenes()[0];
  const top = scene.listChildren(), byName = new Map(json.objects.map((o) => [o.name, o]));
  if (root.listNodes().length !== top.length) problems.push(`${root.listNodes().length - top.length} nodes are not at the top of the scene`);
  for (const m of root.listMeshes()) if (m.getName()) problems.push(`a mesh is named ${m.getName()}`);
  let triangles = 0;
  const all = [];
  for (const node of top) {
    const o = byName.get(node.getName());
    if (!o) { problems.push(`node ${JSON.stringify(node.getName())} is not in objects.json`); continue; }
    byName.delete(node.getName());
    const prims = node.getMesh()?.listPrimitives() || [];
    if (prims.length !== 1) problems.push(`${o.name}: ${prims.length} primitives`);
    if (node.listChildren().length) problems.push(`${o.name}: has child nodes`);
    const pts = [], m = node.getWorldMatrix(), v = [];
    for (const p of prims) {
      const pos = p.getAttribute('POSITION');
      for (let i = 0; i < pos.getCount(); i++) pts.push(xform(m, pos.getElement(i, v)));
      triangles += (p.getIndices() ? p.getIndices().getCount() : pos.getCount()) / 3;
    }
    const b = boxOf(pts);
    all.push(b.min, b.max);
    const centre = b.min.map((x, i) => (x + b.max[i]) / 2), size = b.min.map((x, i) => b.max[i] - x);
    if (centre.some((c, i) => Math.abs(c - o.centre[i]) > 0.0015) || size.some((c, i) => Math.abs(c - o.size[i]) > 0.0015)) problems.push(`${o.name}: its box in the GLB is not the one in objects.json`);
  }
  for (const n of byName.keys()) problems.push(`${n}: in objects.json but not a node of the GLB`);
  if (triangles !== json.triangles) problems.push(`the GLB has ${triangles} triangles, objects.json says ${json.triangles}`);
  const bounds = boxOf(all);
  if ([...bounds.min, ...bounds.max].some((x, i) => Math.abs(x - [...json.bounds[0], ...json.bounds[1]][i]) > 0.0015)) problems.push(`the GLB's bounds are not those in objects.json`);
  return { problems, nodes: top.length, triangles, bounds };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv.includes('--check')) {
  // node test/fixtures/assemble-interiors.mjs --check <out>/<room> [<out>/<room> ...]
  let bad = 0;
  for (const dir of process.argv.slice(process.argv.indexOf('--check') + 1)) {
    const r = await checkRoom(path.resolve(dir));
    console.log(`${dir}: ${r.nodes} named nodes, ${r.triangles} triangles, bounds ${JSON.stringify([r.bounds.min, r.bounds.max].map((p) => p.map((x) => Math.round(x * 1000) / 1000)))}, ${r.problems.length ? r.problems.length + ' problem(s)' : 'no problems'}`);
    for (const p of r.problems) console.log(`  ${p}`);
    bad += r.problems.length;
  }
  process.exit(bad ? 1 : 0);
} else if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (k) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : null; };
  const assets = arg('assets'), out = arg('out'), only = arg('only');
  if (!assets || !out) { console.error('usage: node test/fixtures/assemble-interiors.mjs --assets <polyhaven folder> --out <folder> [--only parlour|atelier]'); process.exit(1); }
  if (only && !ROOMS.includes(only)) { console.error(`--only takes one of ${ROOMS.join(', ')}`); process.exit(1); }
  for (const r of await writeRooms(path.resolve(assets), path.resolve(out), only ? [only] : ROOMS)) {
    console.log(`${path.join(path.resolve(out), r.name)}: ${r.objects} objects, ${r.triangles} triangles, ${(r.bytes / 1048576).toFixed(1)} MB`);
    for (const l of r.log) console.log(`  ${l}`);
  }
}
