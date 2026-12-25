// node --test: a note's `stage`, which was called `layer` before: the stored words stay, both names are taken in a
// request, and the record, both exports and the page say `stage`.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../../server/db.js';
import { annotations as pageApi } from '../../client/src/api.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'), WORDS = ['default', 'final', '1950s, the mill', 'x'.repeat(120)];
let dir, server, base, pid, logged = '';
before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glossy-stage-'));
  const db = openDb(dir); pid = db.projects.create({ name: 'stage' }).id;
  WORDS.forEach((_, i) => db.annotations.create(pid, { id: `old${i}`, createdAt: `2030-01-01T00:00:0${i}.000Z`, author: 'A', x: 0, y: 0, z: 0, audioUrl: `/audio/old${i}.webm`, consent: true, transcript: 'x' })); db.close();
  const raw = new DatabaseSync(path.join(dir, 'glossy.db')); WORDS.forEach((w, i) => raw.prepare('UPDATE annotations SET layer = ? WHERE id = ?').run(w, `old${i}`)); raw.close();   // as an earlier version stored them
  const port = await new Promise((resolve, reject) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }).on('error', reject); });
  base = `http://127.0.0.1:${port}/api`;
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], { env: { ...process.env, PORT: String(port), GLOSSY_DATA: dir, GLOSSY_TRANSCRIBE: 'none', NODE_ENV: 'test' }, stdio: ['ignore', 'ignore', 'pipe'] });
  server.stderr.on('data', (d) => { logged += d; });
  let up = false;
  for (let i = 0; i < 100 && !up && server.exitCode === null; i++) { up = await fetch(`${base}/health`).then((r) => r.ok, () => false); if (!up) await new Promise((r) => setTimeout(r, 100)); }
  assert.ok(up, 'the server answers');
});
after(() => { server?.kill(); if (dir) fs.rmSync(dir, { recursive: true, force: true }); });
const get = async (at) => (await fetch(`${base}/projects/${pid}${at}`)).json();
const make = async (fields) => {
  const fd = new FormData(); fd.append('audio', new Blob([new Uint8Array(64)], { type: 'audio/webm' }), 'c.webm');
  for (const [k, v] of Object.entries({ x: 0, y: 1, z: 0, author: 'A', consent: 'true', ...fields })) fd.append(k, String(v));
  const res = await fetch(`${base}/projects/${pid}/annotations`, { method: 'POST', body: fd }); return { status: res.status, body: await res.json() };
};
const patch = async (id, body) => { const res = await fetch(`${base}/projects/${pid}/annotations/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: res.status, body: await res.json() }; };

test('the words stored under the older name are the stage in the record and in both exports, as they are, and `layer` is gone from all three', async () => {
  const record = await get('/annotations'), native = await get('/export'), edm = (await get('/export?format=edm'))['@graph'].filter((n) => n['glossy:mode']);
  assert.deepEqual([record, native.contributions, edm].map((l, i) => l.map((x) => x[i === 2 ? 'glossy:stage' : 'stage'])), [WORDS, WORDS, WORDS]);
  for (const l of [record, native.contributions, edm]) for (const x of l) assert.ok(!('layer' in x) && !('glossy:layer' in x));
  assert.equal(native.schema, 'glossy-xr/project/0.5'); assert.equal((await (await fetch(`${base}/export`)).json()).schema, 'glossy-xr/all/0.5');
  assert.equal((await get('/export?voice=0')).schema, 'glossy-xr/project/voice-free/0.2'); assert.equal((await get('/export?voice=0&movement=0')).schema, 'glossy-xr/project/voice-and-movement-free/0.2');
  assert.equal((await get('/events?voice=0')).schema, 'glossy-xr/events/voice-free/0.1');                      // nothing was renamed there
});

test('a request may say stage or layer, or both alike; a change that says two different things is refused', async () => {
  for (const [sent, want] of [[{}, 'default'], [{ stage: 'draft' }, 'draft'], [{ layer: 'review' }, 'review'], [{ stage: 'my own' , layer: ' my own ' }, 'my own'], [{ stage: '' }, 'default']]) {
    const made = await make(sent); assert.deepEqual([made.status, made.body.stage], [201, want], JSON.stringify(sent));
    const changed = await patch('old1', sent); assert.deepEqual([changed.status, changed.body.stage], [200, 'stage' in sent || 'layer' in sent ? want : 'final'], JSON.stringify(sent));
    await patch('old1', { stage: 'final' });
  }
  const changed = await patch('old1', { stage: 'draft', layer: 'review', language: 'tr' });
  assert.equal(changed.status, 400); assert.match(changed.body.error, /stage and layer are two names of one field/);
  const one = (await get('/annotations')).find((x) => x.id === 'old1'); assert.deepEqual([one.stage, one.language], ['final', null]);
});

test('a new note is never lost for the form of its stage: the recording is kept, one word is taken, and the server says what it left', async () => {
  for (const [sent, want, said] of [[{ stage: 'draft', layer: 'final' }, 'draft', /stage and layer differ: "draft" is taken, "final" is not/], [{ stage: '', layer: 'draft' }, 'draft'], [{ stage: ' ', layer: '' }, 'default'], [{ 'stage[a]': 'x' }, 'default', /stage: it is no text/], [{ 'stage[a]': 'x', layer: 'review' }, 'review', /stage: it is no text/], [{ stage: 'draft', 'layer[a]': 'x' }, 'draft', /layer: it is no text/], [{ stage: 'y'.repeat(500) }, 'y'.repeat(120)]]) {
    logged = ''; const { status, body } = await make(sent), what = JSON.stringify(sent).slice(0, 60);
    assert.equal(status, 201, what); assert.equal(body.stage, want, what); assert.ok(fs.existsSync(path.join(dir, body.audioUrl)));
    if (said) { for (let i = 0; i < 20 && !said.test(logged); i++) await new Promise((d) => setTimeout(d, 25)); assert.match(logged, said); }
  }
});

test('a new note is never lost for the form of its period: it is saved without one, and the server says so; a change is refused', async () => {
  for (const sent of [{ period: 'soon' }, { period: '5' }, { period: '{from:1950}' }, { 'period[from][a]': 'x' }]) {
    logged = ''; const { status, body } = await make({ ...sent, stage: 'draft' }), what = JSON.stringify(sent);
    assert.deepEqual([status, body.period, body.stage], [201, null, 'draft'], what); assert.ok(fs.existsSync(path.join(dir, body.audioUrl)), what);
    for (let i = 0; i < 20 && !/period/.test(logged); i++) await new Promise((d) => setTimeout(d, 25)); assert.match(logged, /period: it cannot be read, and the note is saved without one/, what);
  }
  assert.deepEqual((await make({ period: '{"from":"1950"}' })).body.period, { from: '1950' });
  for (const period of ['soon', 5]) { const r = await patch('old1', { period }); assert.equal(r.status, 400); assert.match(r.body.error, /^period: /); }
});

test('a new note is never lost for its parent, its pose or its hands: it is saved without them, and the server says so', async () => {
  const pose = [{ t: 0, p: [1, 1.6, 0], q: [0, 0, 0, 1] }], hands = { joints: ['wrist'], rate: 20, frames: [{ t: 0, l: [1, 1, 1], r: null }] };
  const parent = (await make({})).body; assert.equal((await fetch(`${base}/projects/${pid}/annotations/${parent.id}`, { method: 'DELETE' })).status, 204);
  const whole = { stage: 'draft', pose: JSON.stringify(pose), hands: JSON.stringify(hands) }, of = (b) => [b.stage, b.parent, b.pose.length, b.poseSource, b.hands?.frames.length ?? null];
  for (const [sent, want, said] of [
    [{ parent: parent.id }, ['draft', null, 1, 'desktop', 1], new RegExp(`parent: there is no note "${parent.id}", and the reply is saved as a note of its own`)],
    ...['[{"t":0,"p":[1,2],"q":[0,0,0,1]}]', '{oops', '5', '[{"p":["a",1,1],"q":[0,0,0,1]}]'].map((pose) => [{ pose }, ['draft', null, 0, null, 1], /pose: it cannot be read, and the note is saved without one/]),
    ...['{oops', '5', '{"joints":["wrist"]}', '{"joints":["wrist"],"frames":[{"l":[1]}]}'].map((hands) => [{ hands }, ['draft', null, 1, 'desktop', null], /hands: they cannot be read, and the note is saved without them/]),
  ]) {
    logged = ''; const { status, body } = await make({ ...whole, ...sent }), what = JSON.stringify(sent);
    assert.equal(status, 201, what); assert.deepEqual(of(body), want, what); assert.ok(fs.existsSync(path.join(dir, body.audioUrl)), what);
    assert.deepEqual((await get('/annotations')).find((n) => n.id === body.id), body, what);
    for (let i = 0; i < 20 && !said.test(logged); i++) await new Promise((d) => setTimeout(d, 25)); assert.match(logged, said, what);
  }
  const root = (await make({})).body; assert.equal((await make({ parent: root.id })).body.parent, root.id);         // a parent that is there stays one
  const sounds = () => fs.readdirSync(path.join(dir, 'audio')).length, was = sounds();
  for (const bad of [{ x: 'here' }, { author: ' ' }, { consent: 'false' }]) assert.equal((await make(bad)).status, 400, JSON.stringify(bad));   // what a note cannot be without
  for (let i = 0; i < 40 && sounds() > was; i++) await new Promise((d) => setTimeout(d, 50)); assert.equal(sounds(), was);
});

test('the page sends a new note\'s stage under the new name', async () => {
  const real = globalThis.fetch; let sent;
  globalThis.fetch = async (_at, o) => { sent = o.body; return new Response('{}', { status: 201 }); };
  try { await pageApi.create({ project: 'p', blob: new Blob(['x']), anchor: { x: 0, y: 0, z: 0 }, author: 'A', stage: 'draft', consent: true }); } finally { globalThis.fetch = real; }
  assert.equal(sent.get('stage'), 'draft'); assert.equal(sent.has('layer'), false);
});

test('nothing in the page reads the older name from a record', () => {
  const src = path.join(ROOT, 'client/src');
  for (const f of fs.readdirSync(src).filter((n) => n.endsWith('.js'))) assert.doesNotMatch(fs.readFileSync(path.join(src, f), 'utf8'), /\b(record|r|a)\.layer\b/, f);
});
