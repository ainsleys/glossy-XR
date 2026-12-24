// node --test: time layers and perspectives through the running server: their own routes, and the lists on notes and assets.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { io } from 'socket.io-client';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
let dir, server, base, logged = '';
before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glossy-layer-routes-'));
  const port = await new Promise((resolve, reject) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }).on('error', reject); });
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], { env: { ...process.env, PORT: String(port), GLOSSY_DATA: dir, GLOSSY_TRANSCRIBE: 'none', NODE_ENV: 'test' }, stdio: ['ignore', 'ignore', 'pipe'] });
  server.stderr.on('data', (d) => { logged += d; });
  let up = false;
  for (let i = 0; i < 100 && !up && server.exitCode === null; i++) { up = await fetch(`${base}/api/health`).then((r) => r.ok, () => false); if (!up) await new Promise((r) => setTimeout(r, 100)); }
  assert.ok(up, 'the server answers');
});
after(() => { server?.kill(); if (dir) fs.rmSync(dir, { recursive: true, force: true }); });

const KINDS = [['/time-layers', 'timeLayers'], ['/perspectives', 'perspectives']];
/** A fresh project and requests to it, each answered as { status, body }. */
async function room() {
  const send = async (method, at, body, raw) => {
    const res = await fetch(`${base}/api/projects${at}`, { method, headers: { 'content-type': 'application/json' }, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) }), text = await res.text();
    return { status: res.status, body: text && JSON.parse(text) };
  };
  const id = (await send('POST', '', { name: 'layers' })).body.id, on = (method, at, body, raw) => send(method, `/${id}${at}`, body, raw);
  const form = async (at, fields, field, blob, file) => {
    const fd = new FormData(); fd.append(field, blob, file);
    for (const [k, v] of Object.entries(fields)) fd.append(k, typeof v === 'string' ? v : JSON.stringify(v));
    const res = await fetch(`${base}/api/projects/${id}${at}`, { method: 'POST', body: fd });
    return { status: res.status, body: await res.json() };
  };
  return {
    id, on,
    make: async (at, name, more = {}) => (await on('POST', at, { name, ...more })).body.id,
    note: (fields = {}) => form('/annotations', { x: '0', y: '1', z: '0', author: 'A', consent: 'true', ...fields }, 'audio', new Blob([new Uint8Array(64)], { type: 'audio/webm' }), 'c.webm'),
    upload: (fields = {}) => form('/assets', { transform: { x: 1 }, ...fields }, 'model', new Blob(['v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n']), 'a.obj'),
    notes: async () => (await on('GET', '/annotations')).body, assets: async () => (await on('GET', '/assets')).body,
  };
}

test('layers and perspectives are listed, made, read at an address of their own, changed and deleted', async () => {
  const r = await room();
  for (const [at, key] of KINDS) {
    const own = key === 'timeLayers' ? { period: { from: '1950', to: '1959', label: 'the fifties' } } : { description: 'who cooked here' };
    const { status, body } = await r.on('POST', at, { name: ' Morning ', names: { tr: 'Sabah' }, ...own });
    assert.equal(status, 201); assert.deepEqual(body, { id: body.id, project: r.id, name: 'Morning', names: { tr: 'Sabah' }, ...own, sort: 0 });
    const second = (await r.on('POST', at, { name: 'Evening' })).body;
    assert.deepEqual((await r.on('GET', at)).body, [body, second]); assert.deepEqual((await r.on('GET', `${at}/${body.id}`)).body, body);
    const changed = await r.on('PATCH', `${at}/${body.id}`, { sort: 7, names: null, id: 'mine', project: 'other' });
    assert.equal(changed.status, 200); assert.deepEqual(changed.body, { ...body, sort: 7, names: null });
    assert.deepEqual((await r.on('GET', at)).body.map((g) => g.id), [second.id, body.id]);
    assert.equal((await r.on('DELETE', `${at}/${body.id}`)).status, 204); assert.deepEqual((await r.on('GET', at)).body, [second]);
    for (const [m, b] of [['GET'], ['PATCH', { name: 'x' }], ['DELETE']]) assert.equal((await r.on(m, `${at}/${body.id}`, b)).status, 404, m);
    const other = await room();
    for (const [m, b] of [['GET'], ['PATCH', { name: 'x' }], ['DELETE']]) assert.equal((await other.on(m, `${at}/${second.id}`, b)).status, 404, `${m} from another project`);
    assert.equal((await r.on('GET', `${at}/${second.id}`)).body.name, 'Evening');
    assert.equal((await r.on('GET', `${at}?voice=0`)).status, 400);
  }
  assert.equal((await fetch(`${base}/api/projects/nothere/time-layers`)).status, 404);
});

test('a layer or a perspective that cannot be read is refused with a reason, and nothing is stored', async () => {
  const r = await room(), long = 'x'.repeat(121);
  const bad = [undefined, null, [], 'x', {}, { name: '' }, { name: '  ' }, { name: 5 }, { name: null }, { name: long }, { name: 'a', names: 'b' }, { name: 'a', names: [] }, { name: 'a', names: { turkish: 'b' } }, { name: 'a', names: { TR: 'b' } },
    { name: 'a', names: { tr: '' } }, { name: 'a', names: { tr: 5 } }, { name: 'a', names: { tr: long } }, { name: 'a', names: Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`a${String.fromCharCode(97 + i)}`, 'b'])) },
    { name: 'a', sort: 1.5 }, { name: 'a', sort: '1' }, { name: 'a', sort: null }];
  const own = { timeLayers: [{ name: 'a', period: 5 }, { name: 'a', period: 'soon' }], perspectives: [{ name: 'a', description: 5 }, { name: 'a', description: 'x'.repeat(2001) }] };
  for (const [at, key] of KINDS) {
    const id = await r.make(at, 'stays'), was = (await r.on('GET', `${at}/${id}`)).body;
    for (const body of [...bad, ...own[key]]) {
      const made = await r.on('POST', at, body); assert.equal(made.status, 400, JSON.stringify(body)); assert.ok(made.body.error);
      if (body && !Array.isArray(body) && typeof body === 'object' && Object.keys(body).length) assert.equal((await r.on('PATCH', `${at}/${id}`, body)).status, 400, JSON.stringify(body));
    }
    assert.deepEqual((await r.on('GET', at)).body, [was]);
    assert.equal((await r.on('POST', at, { name: 'x'.repeat(120) })).status, 201);
  }
});

test('the pages of the project are told of every change, with the whole list in its order', async () => {
  const r = await room(), socket = io(base, { transports: ['websocket'] }), got = [];
  try {
    await new Promise((done) => { socket.on('annotation:all', done); socket.on('connect', () => socket.emit('join', { project: r.id })); });
    for (const [, key] of KINDS) socket.on(`${key}:updated`, (m) => got.push([key, m.project, m[key].map((g) => g.name)]));
    const want = [];
    for (const [at, key] of KINDS) {
      const id = await r.make(at, 'a', { sort: 5 }); await r.make(at, 'b', { sort: 1 }); await r.on('PATCH', `${at}/${id}`, { name: 'c' }); await r.on('DELETE', `${at}/${id}`);
      want.push(...[['a'], ['b', 'a'], ['b', 'c'], ['b']].map((names) => [key, r.id, names]));
    }
    for (let i = 0; i < 50 && got.length < want.length; i++) await new Promise((d) => setTimeout(d, 50));
    assert.deepEqual(got, want);
  } finally { socket.close(); }
});
