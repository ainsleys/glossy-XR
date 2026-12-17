// The generated interiors (test/fixtures/make-interiors.mjs): each scene is built into a temporary folder by the
// command itself, then its OBJ is read back and set against its objects.json, under the rules the page uses to load a
// model and to judge an object background (client/src/playback.js objectIndex).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GENERIC_NAME } from '../../shared/name-words.js';

const GENERATOR = fileURLToPath(new URL('../fixtures/make-interiors.mjs', import.meta.url));
const SCENES = ['studio', 'flat', 'workshop', 'scan'];
const BACKGROUND_SHARE = 0.5;      // as in client/src/playback.js
const MAX_TRIANGLES = 20000;
const CM = 0.01;

const out = fs.mkdtempSync(path.join(os.tmpdir(), 'interiors-'));
execFileSync('node', [GENERATOR, '--out', out]);
test.after(() => fs.rmSync(out, { recursive: true, force: true }));

/** The OBJ's groups: name, the vertices its faces use, its triangle count and signed volume, and its materials. */
function readObj(file) {
  const verts = [], groups = new Map();
  let g = null;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const [tag, ...rest] = line.trim().split(/\s+/);
    if (tag === 'v') verts.push(rest.map(Number));
    else if (tag === 'o') {
      const name = rest.join(' ');
      assert.ok(!groups.has(name), `the OBJ has two groups named ${name}`);
      g = { name, used: new Set(), tris: 0, volume: 0, normals: [], materials: [] };
      groups.set(name, g);
    } else if (tag === 'usemtl') g.materials.push(rest[0]);
    else if (tag === 'f') {
      const idx = rest.map((t) => Number(t.split('/')[0]) - 1);
      idx.forEach((i) => g.used.add(i));
      for (let k = 1; k + 1 < idx.length; k++) {
        const [a, b, c] = [verts[idx[0]], verts[idx[k]], verts[idx[k + 1]]];
        g.volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
        g.normals.push((b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]));       // the y part of (b-a) x (c-a)
        g.tris++;
      }
    }
  }
  for (const grp of groups.values()) {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const i of grp.used) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], verts[i][k]); max[k] = Math.max(max[k], verts[i][k]); }
    grp.min = min; grp.max = max;
  }
  return { verts, groups };
}
const load = (name) => ({
  obj: readObj(path.join(out, name, `${name}.obj`)),
  json: JSON.parse(fs.readFileSync(path.join(out, name, 'objects.json'), 'utf8')),
  mtl: fs.readFileSync(path.join(out, name, `${name}.mtl`), 'utf8'),
});
const near = (a, b, tol = CM) => a.every((v, i) => Math.abs(v - b[i]) <= tol);
const spans = (size, extent) => size.filter((s, i) => s > BACKGROUND_SHARE * extent[i]).length;

for (const name of SCENES) {
  test(`${name}: every file is written`, () => {
    for (const f of [`${name}.obj`, `${name}.mtl`, 'objects.json', 'README.md']) assert.ok(fs.existsSync(path.join(out, name, f)), f);
    assert.match(fs.readFileSync(path.join(out, name, 'README.md'), 'utf8'), /make-interiors\.mjs/);
  });

  test(`${name}: every object has an OBJ group with faces, and its box matches objects.json within 1 cm`, () => {
    const { obj, json } = load(name);
    const groupOf = (o) => (name === 'scan' ? o.group : o.name);
    for (const o of json.objects) {
      const g = obj.groups.get(groupOf(o));
      assert.ok(g, `${o.name} has no group ${groupOf(o)}`);
      assert.ok(g.tris > 0, `${groupOf(o)} has no faces`);
    }
    // In the scan, objects merged into one group are checked together: the union of their boxes is the group's box.
    const byGroup = new Map();
    for (const o of json.objects) { const k = groupOf(o); if (!byGroup.has(k)) byGroup.set(k, []); byGroup.get(k).push(o); }
    for (const [k, members] of byGroup) {
      const g = obj.groups.get(k);
      const min = [0, 1, 2].map((i) => Math.min(...members.map((o) => o.centre[i] - o.size[i] / 2)));
      const max = [0, 1, 2].map((i) => Math.max(...members.map((o) => o.centre[i] + o.size[i] / 2)));
      assert.ok(near(g.min, min) && near(g.max, max), `${k}: OBJ box ${g.min} .. ${g.max}, objects.json ${min} .. ${max}`);
    }
    assert.equal(obj.groups.size, byGroup.size, 'the OBJ has groups objects.json does not name');
  });

  test(`${name}: walls, floor and ceiling are background, nothing else is, and the model sits where the page puts it`, () => {
    const { obj, json } = load(name);
    const [bmin, bmax] = json.bounds, extent = bmax.map((v, i) => v - bmin[i]);
    // the page moves a model so its box is centred on x = 0, z = 0 with its lowest point at y = 0, and scales one over 12 m
    assert.ok(Math.abs(bmin[0] + bmax[0]) < 1e-6 && Math.abs(bmin[2] + bmax[2]) < 1e-6 && bmin[1] === 0, `bounds ${JSON.stringify(json.bounds)}`);
    assert.ok(Math.max(...extent) <= 12, 'over 12 m across: the page would scale it');
    const all = [...obj.groups.values()];
    assert.ok(near([Math.min(...all.map((g) => g.min[0])), Math.min(...all.map((g) => g.min[1])), Math.min(...all.map((g) => g.min[2]))], bmin, 1e-6));
    for (const o of json.objects) {
      const n = spans(o.size, extent);
      if (['wall', 'floor', 'ceiling'].includes(o.kind) && !o.name.startsWith('partition-') && !o.name.startsWith('lintel-')) assert.ok(n >= 2, `${o.name} spans more than half on ${n} axes`);
      else assert.ok(n < 2, `${o.name} would be background (${n} axes)`);
    }
    if (name === 'flat') {
      const inner = json.objects.filter((o) => /^(partition|lintel)-/.test(o.name));
      assert.ok(inner.length >= 4, 'the flat has its inner wall pieces');
      for (const o of inner) assert.equal(o.kind, 'wall');
    }
  });

  test(`${name}: faces point outward, names are unique and well formed, parents exist, under ${MAX_TRIANGLES} triangles`, () => {
    const { obj, json, mtl } = load(name);
    const tris = [...obj.groups.values()].reduce((n, g) => n + g.tris, 0);
    assert.ok(tris < MAX_TRIANGLES, `${tris} triangles`);
    assert.equal(tris, json.triangles);
    const names = json.objects.map((o) => o.name);
    assert.equal(new Set(names).size, names.length, 'two objects have the same name');
    const kinds = new Set(['wall', 'floor', 'ceiling', 'furniture', 'thin', 'small-on', 'in-front', 'row', 'container', 'rug', 'door', 'other']);
    for (const o of json.objects) {
      assert.match(o.name, /^[a-z]+(-[a-z0-9]+)*$/, `${o.name} is lower-case words joined by hyphens`);
      assert.ok(kinds.has(o.kind), `${o.name}: kind ${o.kind}`);
      if (o.on !== null) assert.ok(names.includes(o.on), `${o.name} is on ${o.on}, which is not in the scene`);
      if (o.inFrontOf) assert.ok(names.includes(o.inFrontOf), `${o.name} is in front of ${o.inFrontOf}`);
      assert.equal(o.surfacePoint.length, 3);
      for (let i = 0; i < 3; i++) assert.ok(o.surfacePoint[i] >= o.centre[i] - o.size[i] / 2 - 1e-3 && o.surfacePoint[i] <= o.centre[i] + o.size[i] / 2 + 1e-3, `${o.name}: surface point outside its box`);
    }
    if (name !== 'scan') {
      for (const g of obj.groups.values()) assert.equal(g.materials.length, 1, `${g.name} has one usemtl`);
      const colours = [...mtl.matchAll(/^Kd (.+)$/gm)].map((m) => m[1]);
      assert.equal(new Set(colours).size, colours.length, 'each object has its own colour');
    }
    for (const g of obj.groups.values()) {
      if (g.name === 'floor') assert.ok(g.normals.every((y) => y > 0), 'the floor faces up');
      else if (g.name === 'ceiling') assert.ok(g.normals.every((y) => y < 0), 'the ceiling faces down');
      else assert.ok(g.volume > 0, `${g.name}: faces wound inward (signed volume ${g.volume})`);
    }
  });
}

test('the studio holds the hard cases it claims', () => {
  const { json } = load('studio');
  const by = Object.fromEntries(json.objects.map((o) => [o.name, o]));
  for (const n of ['jug-1', 'jug-2', 'jug-3', 'jug-4']) assert.equal(by[n].kind, 'row');
  assert.equal(by.pot.on, 'table'); assert.equal(by.kettle.on, 'wall-shelf'); assert.equal(by.tray.on, 'brazier');
  assert.equal(by.lamp.inFrontOf, 'cupboard'); assert.equal(by.chair.inFrontOf, 'bookcase');
  assert.ok(Math.abs(by.brazier.size[1] - 0.3) < CM && by.brazier.kind === 'container');
  assert.ok(Math.abs(by.rug.size[1] - 0.03) < 1e-3);
  for (const n of ['picture-frame-left', 'picture-frame-right', 'mirror']) assert.ok(Math.min(...by[n].size) <= 0.021, `${n} is about 2 cm thick`);
});

test('the workshop has forty objects or more, with its rows', () => {
  const { json } = load('workshop');
  assert.ok(json.objects.length >= 40, `${json.objects.length} objects`);
  const names = new Set(json.objects.map((o) => o.name));
  for (const n of ['chisel-1', 'chisel-6', 'mallet-1', 'mallet-3', 'stool', 'bucket', 'pipe', 'plank', 'windowsill']) assert.ok(names.has(n), n);
  assert.ok(json.objects.filter((o) => o.on === 'windowsill').length >= 3, 'jars on the windowsill');
});

test('the scan has the merged groups and generic names it claims', () => {
  const studio = load('studio').json, { obj, json } = load('scan');
  assert.deepEqual(json.objects.map((o) => [o.name, o.kind, o.on]), studio.objects.map((o) => [o.name, o.kind, o.on]), 'true names and kinds kept');
  const groupOf = Object.fromEntries(json.objects.map((o) => [o.name, o.group]));
  assert.equal(groupOf.table, groupOf.pot, 'the table and its pot are one group');
  assert.equal(new Set(['jug-1', 'jug-2', 'jug-3', 'jug-4'].map((n) => groupOf[n])).size, 1, 'the four jugs are one group');
  const groups = [...obj.groups.keys()];
  const sensible = groups.filter((g) => !GENERIC_NAME.test(g));
  const structural = json.objects.filter((o) => ['wall', 'floor', 'ceiling'].includes(o.kind)).map((o) => o.name);
  assert.deepEqual(sensible.filter((g) => !structural.includes(g)).length, 3, `three objects keep a name: ${sensible}`);
  for (const s of structural) assert.equal(groupOf[s], s);
  const genericObjects = json.objects.filter((o) => GENERIC_NAME.test(o.group)).length;
  assert.ok(genericObjects > json.objects.length / 2, `most objects end up under a generic name (${genericObjects} of ${json.objects.length})`);
  const merged = new Set(json.objects.map((o) => o.group).filter((g, i, a) => a.indexOf(g) !== i));
  assert.ok(merged.size >= 2, `merged groups: ${[...merged]}`);
  for (const g of merged) assert.match(g, GENERIC_NAME);
});

test('the build is the same on every run', () => {
  const again = fs.mkdtempSync(path.join(os.tmpdir(), 'interiors-again-'));
  try {
    execFileSync('node', [GENERATOR, '--out', again]);
    for (const name of SCENES) for (const f of [`${name}.obj`, `${name}.mtl`, 'objects.json', 'README.md']) {
      assert.equal(fs.readFileSync(path.join(again, name, f), 'utf8'), fs.readFileSync(path.join(out, name, f), 'utf8'), `${name}/${f}`);
    }
  } finally { fs.rmSync(again, { recursive: true, force: true }); }
});
