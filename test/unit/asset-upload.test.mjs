// node --test: an upload may say where the asset stands. The server cleans and
// stores the position at creation, and refuses one that it cannot read.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
let dir, server, base, assets;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glossy-upload-'));
  const port = await new Promise((resolve, reject) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }).on('error', reject); });
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], {
    env: { ...process.env, PORT: String(port), GLOSSY_DATA: dir, GLOSSY_TRANSCRIBE: 'none', NODE_ENV: 'test' }, stdio: 'ignore',
  });
  let up = false;
  for (let i = 0; i < 100 && !up && server.exitCode === null; i++) {
    up = await fetch(`${base}/api/health`).then((r) => r.ok, () => false);
    if (!up) await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(up, 'the server answers');
  const project = await (await fetch(`${base}/api/projects`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name":"upload"}' })).json();
  assets = `${base}/api/projects/${project.id}/assets`;
});
after(() => { server?.kill(); fs.rmSync(dir, { recursive: true, force: true }); });

const upload = async (transform) => {
  const fd = new FormData();
  fd.append('model', new Blob(['v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n']), 'a.obj');
  if (transform !== undefined) fd.append('transform', transform);
  const res = await fetch(assets, { method: 'POST', body: fd });
  return { status: res.status, body: await res.json() };
};
const list = async () => (await fetch(assets)).json();

test('a transform sent with the upload is stored, cleaned like one sent later', async () => {
  const { status, body } = await upload('{"x":1.5,"y":"0.25","z":-2,"rotY":90,"other":7}');
  assert.equal(status, 201);
  const want = { scale: 1, rotX: 0, rotY: 90, rotZ: 0, x: 1.5, y: 0.25, z: -2, pointSize: 0.01 };
  assert.deepEqual(body.transform, want);
  assert.deepEqual((await list()).find((a) => a.id === body.id).transform, want);
});

test('without the field, or with {}, the asset has no position yet', async () => {
  for (const t of [undefined, '{}']) {
    const { status, body } = await upload(t);
    assert.equal(status, 201);
    assert.deepEqual(body.transform, {});
  }
});

test('a transform that is not a JSON object is refused with a plain error, and no asset is made', async () => {
  const before = (await list()).length;
  for (const t of ['{x:1}', '', '5', 'null', '[1,2,3]']) {
    const { status, body } = await upload(t);
    assert.equal(status, 400, t);
    assert.match(body.error, /^transform must be a JSON object/);
  }
  assert.equal((await list()).length, before);
});

// ---- where the assets were when a note's points were measured ------------------

const T = (o) => ({ scale: 1, rotX: 0, rotY: 0, rotZ: 0, x: 0, y: 0, z: 0, pointSize: 0.01, ...o });
const note = async (fields) => {
  const fd = new FormData();
  fd.append('audio', new Blob([new Uint8Array(64)], { type: 'audio/webm' }), 'clip.webm');
  for (const [k, v] of Object.entries({ x: 1, y: 1, z: 0, author: 'A', layer: 'default', consent: 'true', ...fields })) fd.append(k, String(v));
  const res = await fetch(assets.replace('/assets', '/annotations'), { method: 'POST', body: fd });
  assert.equal(res.status, 201);
  return res.json();
};
const close = (p, x, y, z) => { for (const [k, v] of Object.entries({ x, y, z })) assert.ok(Math.abs(p[k] - v) < 1e-9, `${k}: ${p[k]} is not ${v}`); };

test('a note and its near objects are carried from where their assets were measured to where they are stored', async () => {
  const a = (await upload(JSON.stringify(T({ x: 5, rotY: 90, scale: 2 })))).body, b = (await upload(JSON.stringify(T({ y: 3 })))).body;
  const near = JSON.stringify([{ objectId: 'lamp', assetId: b.id, angle: 3, x: 1, y: 1, z: 1 }, { objectId: 'wall', angle: 5, x: 2, y: 2, z: 2 }]);
  const n = await note({ assetId: a.id, nearObjects: near, assetTransforms: JSON.stringify({ [a.id]: T({}), [b.id]: T({ y: 1 }), nosuch: T({ x: 9 }) }) });
  close(n.anchor, 5, 2, -2);
  close(n.nearObjects[0], 1, 3, 1); close(n.nearObjects[1], 2, 2, 2);
});

test('without the field, or with one that cannot be read, the points are stored as sent', async () => {
  const a = (await upload(JSON.stringify(T({ x: 5 })))).body;
  for (const assetTransforms of [undefined, 'nonsense', 'null', '{}', JSON.stringify({ [a.id]: {} })]) close((await note({ assetId: a.id, ...(assetTransforms === undefined ? {} : { assetTransforms }) })).anchor, 1, 1, 0);
});

const patch = async (id, body) => { const res = await fetch(`${assets}/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: res.status, body: await res.json() }; };

test('a transform sent with ifUnplaced is stored for an asset without a place and ignored for one that has it', async () => {
  const fresh = (await upload()).body;
  assert.equal((await patch(fresh.id, { transform: { x: 1 }, ifUnplaced: true })).body.transform.x, 1);
  const again = await patch(fresh.id, { transform: { x: 2 }, ifUnplaced: true });
  assert.deepEqual([again.status, again.body.transform.x], [200, 1]);
  assert.equal((await patch(fresh.id, { transform: { x: 3 }, name: 'b', ifUnplaced: true })).body.name, 'b');   // the rest of the change is made
  assert.equal((await list()).find((a) => a.id === fresh.id).transform.x, 1);
  assert.equal((await patch('nosuch', { transform: { x: 2 }, ifUnplaced: true })).status, 404);
});

test('a placed asset cannot be made unplaced, which would leave its notes behind', async () => {
  const placed = (await upload('{"x":2}')).body, fresh = (await upload()).body;
  const { status, body } = await patch(placed.id, { transform: {} });
  assert.equal(status, 400); assert.match(body.error, /^transform must have at least one of its keys/);
  assert.equal((await list()).find((a) => a.id === placed.id).transform.x, 2);
  assert.equal((await patch(fresh.id, { transform: {} })).status, 200);
});

test('a transform whose arithmetic overflows never costs the note or a near object: the points stay as sent', async () => {
  const a = (await upload(JSON.stringify(T({ x: 5 })))).body, b = (await upload(JSON.stringify(T({ x: -5, rotY: 90 })))).body;
  const nearObjects = JSON.stringify([{ objectId: 'lamp', assetId: b.id, angle: 3, x: 1, y: 1, z: 1 }]);
  for (const odd of [{ scale: 1e-310, x: 1 }, { x: -1.7e308, z: 1.7e308, rotY: 45, scale: 0.1 }]) {
    const n = await note({ assetId: a.id, nearObjects, assetTransforms: JSON.stringify({ [a.id]: odd, [b.id]: odd }) });
    close(n.anchor, 1, 1, 0); close(n.nearObjects[0], 1, 1, 1);
  }
  // one of the two is odd: the other point is carried
  const n = await note({ assetId: a.id, nearObjects, assetTransforms: JSON.stringify({ [a.id]: T({ x: 1 }), [b.id]: { scale: 1e-310 } }) });
  close(n.anchor, 5, 1, 0); close(n.nearObjects[0], 1, 1, 1);
});

test('an asset with a note on it takes such a transform, and the note keeps a place', async () => {
  const a = (await upload(JSON.stringify(T({ x: 5, scale: 1e-310 })))).body, n = await note({ assetId: a.id });
  assert.equal((await patch(a.id, { transform: T({ x: 6 }) })).status, 200);
  const kept = (await (await fetch(assets.replace('/assets', '/annotations'))).json()).find((r) => r.id === n.id);
  close(kept.anchor, 1, 1, 0);
});
