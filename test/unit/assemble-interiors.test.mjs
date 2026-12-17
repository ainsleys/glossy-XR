// The pure parts of the interior assembler (test/fixtures/assemble-interiors.mjs), with no network and no downloaded
// models: where a plan's placement puts a model, the naming rules, the background rule on the planned shell, the shape
// of objects.json, and that a model's own node names do not survive into the placed geometry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PLANS, ROOMS, rotationOf, rotate, placeTransform, againstWall, inFront, isBackground, nameProblems, planShell,
  objectsJson, objectsJsonProblems, surfaceBelow, collectGeometry, boxOf, BACKGROUND_SHARE, gltfCore,
} from '../fixtures/assemble-interiors.mjs';
import { GENERIC_NAME } from '../../shared/name-words.js';

const close = (a, b, tol = 1e-6) => a.every((v, i) => Math.abs(v - b[i]) <= tol);
// a unit box from (-0.5, 0, -0.5) to (0.5, 1, 0.5) and a long thin one along z, as corner points
const corners = (min, max) => [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [i & 1 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 4 ? max[2] : min[2]]);

test('a turn about y of 90 degrees takes +z to +x, and the order is x, then z, then y', () => {
  assert.ok(close(rotate(rotationOf([0, 90, 0]), [0, 0, 1]), [1, 0, 0]));
  assert.ok(close(rotate(rotationOf([0, 180, 0]), [0, 0, 1]), [0, 0, -1]));
  // a tilt of 14 degrees about x leans the top toward +z
  assert.ok(close(rotate(rotationOf([14, 0, 0]), [0, 1, 0]), [0, Math.cos(14 * Math.PI / 180), Math.sin(14 * Math.PI / 180)]));
  // tilt about x first, then yaw: the lean turns with the yaw (a plank leaning on the west wall)
  assert.ok(close(rotate(rotationOf([-12, 90, 0]), [0, 1, 0]), [-Math.sin(12 * Math.PI / 180), Math.cos(12 * Math.PI / 180), 0]));
});

test('placeTransform puts the middle of the bottom of the turned box on `at`', () => {
  const pts = corners([1, 2, 3], [1.4, 2.5, 4]);          // a box away from its origin: 0.4 by 0.5 by 1
  const t = placeTransform(pts, [0, 90, 0], [-1, 0.75, 2]);
  assert.ok(close(t.box.min, [-1.5, 0.75, 1.8]) && close(t.box.max, [-0.5, 1.25, 2.2]), JSON.stringify(t.box));
  // the transform itself, applied to the points, gives that box
  const placed = boxOf(pts.map((p) => rotate(t.rotation, p).map((c, i) => c + t.translation[i])));
  assert.ok(close(placed.min, t.box.min) && close(placed.max, t.box.max));
});

test('against a wall and in front of another object', () => {
  const half = [2.5, 2];
  assert.ok(close(againstWall([0, 0, 0], 'wall-north', [1.6, 0.8, 0.6], 0.05, half), [0, 0, -2 + 0.05 + 0.3]));
  assert.ok(close(againstWall([0, 0, 1], 'wall-east', [0.6, 1, 1.2], 0.03, half), [2.5 - 0.03 - 0.3, 0, 1]));
  // a lamp 0.22 across, 0.4 m out from a cabinet whose room side is at x = 1.84 on the east wall
  assert.ok(close(inFront([0, 0, -0.9], 'wall-east', [0.22, 0.5, 0.22], 0.4, { min: [1.84, 0, -1.5], max: [2.47, 1.2, -0.3] }), [1.84 - 0.4 - 0.11, 0, -0.9]));
  assert.throws(() => againstWall([0, 0, 0], 'wall-up', [1, 1, 1], 0, half));
});

test('surfaceBelow finds the highest surface under a height', () => {
  // two horizontal boards of two triangles each, at 0.5 and 1.0, over x and z from -1 to 1
  const board = (y) => [-1, y, -1, 1, y, -1, 1, y, 1, -1, y, -1, 1, y, 1, -1, y, 1];
  const tris = new Float32Array([...board(0.5), ...board(1.0)]);
  assert.equal(surfaceBelow(tris, 0.2, 0.3, 2), 1.0);
  assert.equal(surfaceBelow(tris, 0.2, 0.3, 0.9), 0.5);
  assert.equal(surfaceBelow(tris, 0.2, 0.3, 0.4), -Infinity);
  assert.equal(surfaceBelow(tris, 3, 0, 2), -Infinity);
});

test('names: lower-case hyphenated words, none generic, none twice, in every plan', () => {
  assert.deepEqual(nameProblems(['sofa', 'dining-chair-3', 'teacup-2', 'wall-north']), []);
  assert.equal(nameProblems(['Armchair']).length, 1);
  assert.equal(nameProblems(['armchair_1']).length, 1);
  assert.equal(nameProblems(['mesh_1']).length, 2);   // not hyphenated, and generic
  assert.equal(nameProblems(['sofa', 'sofa']).length, 1);
  for (const r of ROOMS) {
    const names = [...planShell(PLANS[r]).map((s) => s.name), ...PLANS[r].objects.map((o) => o.name)];
    assert.deepEqual(nameProblems(names), [], r);
    for (const n of names) assert.ok(!GENERIC_NAME.test(n), n);
  }
});

test('the room sizes asked for: parlour about 30 objects, atelier 45 or more, both under 12 m', () => {
  assert.ok(PLANS.parlour.objects.length >= 28, `parlour has ${PLANS.parlour.objects.length}`);
  assert.ok(PLANS.atelier.objects.length >= 45, `atelier has ${PLANS.atelier.objects.length}`);
  for (const r of ROOMS) assert.ok(Math.hypot(...PLANS[r].size) < 12, r);
});

test('the planned shell: floor, ceiling and four walls, each background; quads face into the room', () => {
  for (const r of ROOMS) {
    const room = PLANS[r], shell = planShell(room);
    assert.deepEqual(shell.map((s) => s.name), ['floor', 'ceiling', 'wall-north', 'wall-south', 'wall-west', 'wall-east']);
    const extent = [room.size[0], room.height, room.size[1]];
    for (const s of shell) {
      const b = boxOf(s.quads.flatMap((q) => q.corners)), size = b.max.map((v, i) => v - b.min[i]);
      assert.ok(isBackground(size, extent), `${r} ${s.name} is not background: ${size}`);
      for (const q of s.quads) {
        const [a, bb, c] = q.corners, u = bb.map((v, i) => v - a[i]), w = c.map((v, i) => v - a[i]);
        const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
        assert.ok(n[0] * q.normal[0] + n[1] * q.normal[1] + n[2] * q.normal[2] > 0, `${r} ${s.name}: a quad wound against its normal`);
        // the normal points from the quad toward the middle of the room
        const mid = [0, room.height / 2, 0], toMid = mid.map((v, i) => v - a[i]);
        assert.ok(toMid[0] * q.normal[0] + toMid[1] * q.normal[1] + toMid[2] * q.normal[2] > 0, `${r} ${s.name}: faces out of the room`);
      }
    }
    // the door wall is three pieces with a gap between the first two
    const door = shell.find((s) => s.name === room.door.wall);
    assert.equal(door.quads.length, 3);
  }
  // a piece of wall shorter than half the room on every axis but height is not background
  assert.ok(!isBackground([2.0, 2.7, 0], [5, 2.7, 4]));
  assert.equal(BACKGROUND_SHARE, 0.5);
});

test('objects.json: its shape, and the checks it is held to', () => {
  const room = { name: 'tiny', size: [4, 4], height: 2.5 };
  const shell = planShell(room).map((s) => ({ name: s.name, kind: s.kind, box: boxOf(s.quads.flatMap((q) => q.corners)), source: 'shell' }));
  const placed = [...shell,
    { name: 'table', kind: 'furniture', box: { min: [-0.5, 0, -0.3], max: [0.5, 0.75, 0.3] }, on: 'floor', source: 'side_table_01' },
    { name: 'cup', kind: 'small-on', box: { min: [0, 0.75, 0], max: [0.1, 0.85, 0.1] }, on: 'table', source: 'tea_set_01' },
    { name: 'stool', kind: 'in-front', box: { min: [-0.2, 0, 0.5], max: [0.2, 0.45, 0.9] }, on: 'floor', inFrontOf: 'table', source: 'wooden_stool_01' }];
  const j = objectsJson(room, placed, 1234);
  assert.deepEqual(Object.keys(j), ['scene', 'generator', 'date', 'triangles', 'bounds', 'objects']);
  assert.deepEqual(j.bounds, [[-2, 0, -2], [2, 2.5, 2]]);
  assert.deepEqual(Object.keys(j.objects[0]), ['name', 'kind', 'centre', 'size', 'on', 'inFrontOf', 'source']);
  const cup = j.objects.find((o) => o.name === 'cup');
  assert.deepEqual(cup, { name: 'cup', kind: 'small-on', centre: [0.05, 0.8, 0.05], size: [0.1, 0.1, 0.1], on: 'table', inFrontOf: null, source: 'tea_set_01' });
  const stool = j.objects.find((o) => o.name === 'stool');
  assert.equal(stool.inFrontOf, 'table');   // the relation a thin-object measurement reads
  assert.deepEqual(objectsJsonProblems(j), []);
  // each check bites
  const bad = (f) => { const c = structuredClone(j); f(c); return objectsJsonProblems(c); };
  assert.ok(bad((c) => { c.objects[7].on = 'shelf'; }).some((p) => /not an object/.test(p)));
  assert.ok(bad((c) => { c.objects[8].inFrontOf = 'nothing'; }).some((p) => /not an object/.test(p)));
  assert.ok(bad((c) => { c.objects[6].size = [3, 0.75, 3]; }).some((p) => /background but not part of the shell/.test(p)));
  assert.ok(bad((c) => { c.objects[2].size = [1, 2.5, 0]; }).some((p) => /shell but not background/.test(p)));
  assert.ok(bad((c) => { c.objects[6].kind = 'thing'; }).some((p) => /unknown kind/.test(p)));
  assert.ok(bad((c) => { delete c.objects[6].source; }).some((p) => /no source/.test(p)));
  assert.ok(bad((c) => { c.objects[7].name = 'table'; }).some((p) => /used twice/.test(p)));
});

test("a model's own node names and transforms are baked away, and parts can be picked", async () => {
  const { Document } = await gltfCore();
  // a model as an exporter might write it: a named root, named children with their own transforms, two materials
  const doc = new Document();
  const buf = doc.createBuffer();
  const tri = (dx) => doc.createPrimitive()
    .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setBuffer(buf).setArray(new Float32Array([dx, 0, 0, dx + 1, 0, 0, dx, 1, 0])))
    .setIndices(doc.createAccessor().setType('SCALAR').setBuffer(buf).setArray(new Uint16Array([0, 1, 2])));
  const wood = doc.createMaterial('wood'), glass = doc.createMaterial('glass').setAlphaMode('BLEND');
  const seat = doc.createNode('Chair_Seat.001').setMesh(doc.createMesh('Cube.003').addPrimitive(tri(0).setMaterial(wood))).setTranslation([0, 0.5, 0]);
  const pane = doc.createNode('Chair_Glass').setMesh(doc.createMesh('Plane').addPrimitive(tri(0).setMaterial(glass)));
  const leg = doc.createNode('Leg').setMesh(doc.createMesh('Cyl').addPrimitive(tri(5).setMaterial(wood))).setScale([2, 2, 2]);
  const root = doc.createNode('Chair_01').addChild(seat).addChild(pane).addChild(leg).setTranslation([10, 0, 0]);
  doc.createScene().addChild(root);

  const all = collectGeometry(doc);
  assert.equal(all.dropped, 1, 'the see-through pane is left out');
  assert.equal(all.groups.length, 1, 'one group per material that is left');
  const pts = all.groups[0].positions;
  assert.equal(pts.length, 6);
  assert.ok(close(pts[0], [10, 0.5, 0]), 'the seat carries its own and its parent\'s translation');
  assert.ok(close(pts[3], [20, 0, 0]) && close(pts[4], [22, 0, 0]), 'the leg carries its scale');
  // the result carries geometry only: no names come with it
  assert.ok(all.groups.every((g) => Object.keys(g).sort().join() === 'indices,material,normals,positions,uvs'));

  const seatOnly = collectGeometry(doc, ['Chair_Seat.001']);
  assert.equal(seatOnly.groups[0].positions.length, 3);
  assert.throws(() => collectGeometry(doc, ['No_Such_Node']), /no node named/);
  // a model that is see-through all over is kept whole
  const paneOnly = collectGeometry(doc, ['Chair_Glass']);
  assert.equal(paneOnly.groups.length, 1);
  assert.equal(collectGeometry(doc, null, 0.1).groups[0].positions[0][0], 1, 'scale applies on top');
});
