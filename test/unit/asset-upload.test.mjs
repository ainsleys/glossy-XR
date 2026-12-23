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
