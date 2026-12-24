// node --test: deleting a model's files for good (server/models.js), when something goes wrong in between. A row that is
// marked says what is still to be deleted; nothing is deleted because of what lies on the disk.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../../server/db.js';
import { createModelFiles } from '../../server/models.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const meta = { who: 'agent', request: null, knew: {} };
let dir, db, p, children = [];
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glossy-files-')); db = openDb(dir); p = db.projects.create({ name: 'files' }).id; });
afterEach(() => { for (const c of children.splice(0)) c.kill('SIGKILL'); db?.close(); db = null; fs.rmSync(dir, { recursive: true, force: true }); });

const at = (...rest) => path.join(dir, 'models', p, ...rest);
/** An asset with a file in an upload's folder of its own, or, without `upload`, beside the others as before. */
function put(file, { upload, text = 'v 0 0 0\n' } = {}) {
  fs.mkdirSync(at(upload || '.'), { recursive: true }); fs.writeFileSync(at(upload || '.', file), text);
  return db.steps.add(p, { url: ['/models', p, upload, file].filter(Boolean).join('/'), type: 'obj', name: file }, meta).asset;
}
const files = (o = {}) => { const said = []; return Object.assign(createModelFiles({ dir: path.join(dir, 'models'), assets: db.assets, warn: (t) => said.push(t), ...o }), { said }); };
const held = (f, url) => f.heldBack(url.replace('/models', ''));

test('a deletion that fails leaves the row marked, the file unanswered and the asset gone for everybody; the next run finishes it', async () => {
  const a = put('photo.obj', { upload: 'aaaaaaaa' }), b = put('other.obj', { upload: 'bbbbbbbb' });
  let fail = true;
  const f = files({ rm: async (...x) => { if (fail && x[0].includes('aaaaaaaa')) throw new Error('disk busy'); return fsp.rm(...x); } });
  db.steps.remove(p, a.id, meta, { purge: true }); db.steps.remove(p, b.id, meta, { purge: true });
  await f.finish();
  assert.deepEqual([fs.existsSync(at('aaaaaaaa')), fs.existsSync(at('bbbbbbbb'))], [true, false]);   // one that fails does not keep the other
  assert.match(f.said.join(), /photo\.obj is not deleted yet \(disk busy\)/);
  assert.deepEqual([held(f, a.url), db.assets.clearing().map((x) => x.id), db.assets.list(p), db.assets.getKept(p, a.id)], [true, [a.id], [], undefined]);
  assert.throws(() => db.steps.undo(p, { undoes: 3 }), /deleted for good/);
  fail = false; await f.finish();
  assert.deepEqual([fs.existsSync(at('aaaaaaaa')), db.assets.clearing(), db.assets.all(p)], [false, [], []]);
});

test('a file in an upload\'s folder answers only while an asset in the room uses it, also when no row knows it', () => {
  const a = put('photo.obj', { upload: 'aaaaaaaa' }), f = files();
  fs.mkdirSync(at('cccccccc')); fs.writeFileSync(at('cccccccc', 'stray.obj'), 'v 0 0 0\n');
  assert.equal(held(f, a.url), false); assert.equal(held(f, a.url.replace('photo.obj', 'photo.mtl')), false);
  assert.equal(held(f, `/models/${p}/cccccccc/stray.obj`), true);
  db.steps.remove(p, a.id, meta); assert.equal(held(f, a.url), true);
  db.steps.undo(p, {}); assert.equal(held(f, a.url), false);
});

test('a stray file is never deleted, because no row says so', async () => {
  fs.mkdirSync(at('cccccccc'), { recursive: true }); fs.writeFileSync(at('cccccccc', 'stray.obj'), 'x'); fs.writeFileSync(at('loose.png'), 'x');
  await files().finish();
  assert.ok(fs.existsSync(at('cccccccc', 'stray.obj')) && fs.existsSync(at('loose.png')));
});

test('a file from before upload folders is deleted by its name as written, and nothing beside it', async () => {
  const asked = [], f = files({ rm: async (x, o) => { asked.push([path.relative(dir, x), !!o.recursive]); } });
  const a = put('Room.gltf', { text: JSON.stringify({ buffers: [{ uri: 'Room.bin' }], images: [{ uri: 'Wood.PNG' }] }) }), b = put('Desk.obj'); fs.writeFileSync(at('Desk.mtl'), 'map_Kd Skin.png\n');
  for (const x of [a, b]) db.steps.remove(p, x.id, meta, { purge: true });
  await f.finish();
  assert.deepEqual(asked, [[`models/${p}/Room.gltf`, false], [`models/${p}/Desk.obj`, false]]);
});

test('a texture that a live old model uses stays when another old model that uses it is deleted for good', async () => {
  put('live.gltf', { text: JSON.stringify({ images: [{ uri: '100%.png' }, { uri: 'shared2.png' }] }) });
  const gone = put('gone.gltf', { text: JSON.stringify({ images: [{ uri: 'shared2.png' }] }) }), f = files();
  fs.writeFileSync(at('shared2.png'), 'x');
  db.steps.remove(p, gone.id, meta); assert.equal(held(f, `/models/${p}/shared2.png`), false);
  db.steps.remove(p, gone.id, meta, { purge: true }); await f.finish();
  assert.deepEqual(fs.readdirSync(at()).sort(), ['live.gltf', 'shared2.png']); assert.equal(held(f, `/models/${p}/shared2.png`), false);
});

test('an old address that several assets share is held back and deleted only when the last one that is not marked has gone', async () => {
  const [a, b, c] = [1, 2, 3].map(() => put('same.obj')), f = files(), there = () => fs.existsSync(at('same.obj'));
  db.steps.remove(p, a.id, meta, { purge: true }); await f.finish(); assert.deepEqual([there(), held(f, a.url)], [true, false]);   // b and c are in the room
  db.steps.remove(p, b.id, meta); db.steps.remove(p, c.id, meta, { purge: true }); await f.finish();
  assert.deepEqual([there(), held(f, a.url)], [true, true]);   // b can still come back
  db.steps.undo(p, { undoes: 5 }); assert.deepEqual([there(), held(f, a.url)], [true, false]);
  db.steps.remove(p, b.id, meta, { purge: true }); await f.finish(); assert.equal(there(), false);
});

test('two assets on one file that are deleted at the same moment leave nothing behind', async () => {
  const slow = files({ rm: async (...x) => { await new Promise((r) => setTimeout(r, 2)); return fsp.rm(...x); } });
  let most = 0, now = 0;
  const counted = files({ rm: async (...x) => { most = Math.max(most, ++now); await new Promise((r) => setTimeout(r, 1)); await fsp.rm(...x); now--; } });
  for (const [i, f] of [...Array(20).keys()].map((i) => [i, i % 2 ? slow : counted])) {
    const pair = [put(`both${i}.obj`), put(`both${i}.obj`)];
    const marked = pair.map((a) => db.steps.remove(p, a.id, meta, { purge: true }).asset);   // both, before either is finished
    await Promise.all(marked.map((a) => f.finish([a])));
    assert.equal(fs.existsSync(at(`both${i}.obj`)), false, `pair ${i}`);
  }
  assert.deepEqual([db.assets.all(p), most], [[], 1]);      // one deletion at a time
});

test('when the list of marked assets cannot be read once, later purges and the next hourly run still do their work', async () => {
  const [a, b] = ['aaaaaaaa', 'bbbbbbbb'].map((upload) => put('photo.obj', { upload }));
  let busy = true;
  const f = files({ assets: { ...db.assets, clearing: () => { if (busy) { busy = false; throw new Error('database is busy'); } return db.assets.clearing(); } } });
  db.steps.remove(p, a.id, meta, { purge: true });
  await f.finish();                                         // the hourly run: it does not fail, or the server would end
  assert.match(f.said.join(), /deleting is put off \(database is busy\)/);
  assert.deepEqual([fs.existsSync(at('aaaaaaaa')), held(f, a.url)], [true, true]);
  await f.finish([db.steps.remove(p, b.id, meta, { purge: true }).asset]);   // a purge, with a list of its own
  assert.deepEqual([fs.existsSync(at('aaaaaaaa')), fs.existsSync(at('bbbbbbbb'))], [true, false]);
  await f.finish();                                         // the next hourly run
  assert.deepEqual([fs.existsSync(at('aaaaaaaa')), db.assets.all(p)], [false, []]);
});

test('a row whose address is none of an uploaded file deletes nothing and stops nothing', async () => {
  const good = put('photo.obj', { upload: 'aaaaaaaa' }), beside = path.join(dir, 'models', 'old.obj'), f = files(), other = db.projects.create({ name: 'other' }).id;
  fs.writeFileSync(beside, 'x'); fs.mkdirSync(path.join(dir, 'models', other)); fs.writeFileSync(path.join(dir, 'models', other, 'theirs.obj'), 'x');
  for (const url of ['/models/old.obj', 'u', '', '/models/../glossy.db', `/models/${p}/..`, `/models/${p}/../${other}/theirs.obj`, `/models/${other}/theirs.obj`, `/models/${p}/not-an-upload/a.obj`]) db.steps.remove(p, db.steps.add(p, { url, type: 'obj', name: 'odd' }, meta).asset.id, meta, { purge: true });
  db.steps.remove(p, good.id, meta, { purge: true });
  await f.finish();
  assert.deepEqual([db.assets.clearing(), f.said], [[], []]);
  assert.ok(fs.existsSync(beside) && fs.existsSync(path.join(dir, 'glossy.db')) && fs.existsSync(path.join(dir, 'models', other, 'theirs.obj')));
  assert.equal(fs.existsSync(at('aaaaaaaa')), false);
});

// ---- the server ------------------------------------------------------------------

async function serve() {
  const port = await new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], { env: { ...process.env, PORT: String(port), GLOSSY_DATA: dir, GLOSSY_TRANSCRIBE: 'none', NODE_ENV: 'test' }, stdio: 'ignore' }), base = `http://127.0.0.1:${port}`;
  children.push(child);                                     // a test that fails must not leave it running
  for (let i = 0; i < 100 && !(await fetch(`${base}/api/health`).then((r) => r.ok, () => false)); i++) { assert.equal(child.exitCode, null, 'the server ended'); await new Promise((r) => setTimeout(r, 50)); }
  return { base, child, stop: () => new Promise((done) => { child.on('exit', done); child.kill('SIGKILL'); }), get: async (url) => (await fetch(base + url)).status };
}

for (const how of ['purge', 'end', 'a day later']) test(`a server that stops between the mark and the files (${how}): the address does not answer, and the next start deletes files and row`, { skip: process.getuid?.() === 0 && 'a folder cannot be closed to root' }, async () => {
  const a = put('photo.obj', { upload: 'aaaaaaaa' });
  if (how !== 'purge') db.steps.remove(p, a.id, meta);
  db.close(); db = null;
  if (how === 'a day later') { const raw = new DatabaseSync(path.join(dir, 'glossy.db')); raw.exec("UPDATE assets SET removed_at = '2026-01-01T00:00:00.000Z'"); raw.close(); }
  fs.chmodSync(at(), 0o555);                                // its files cannot be deleted: the moment in between, held open
  try {
    let s = await serve();
    if (how === 'purge') { assert.equal(await s.get(a.url), 200); assert.equal((await fetch(`${s.base}/api/projects/${p}/assets/${a.id}?purge=1`, { method: 'DELETE' })).status, 200); }
    if (how === 'end') assert.equal((await fetch(`${s.base}/api/projects/${p}/steps`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"kind":"end"}' })).status, 201);
    assert.equal(await s.get(a.url), 404); assert.ok(fs.existsSync(at('aaaaaaaa', 'photo.obj')));
    await s.stop(); s = await serve();                      // still closed: the row is not lost
    assert.equal(await s.get(a.url), 404); assert.ok(fs.existsSync(at('aaaaaaaa', 'photo.obj')));
    await s.stop(); fs.chmodSync(at(), 0o755); s = await serve();
    for (let i = 0; i < 100 && fs.existsSync(at('aaaaaaaa')); i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(fs.existsSync(at('aaaaaaaa')), false); assert.equal(await s.get(a.url), 404);
    await s.stop();
  } finally { fs.chmodSync(at(), 0o755); }
  db = openDb(dir); assert.deepEqual(db.assets.all(p), []);
});

test('two requests at once that delete two assets on one file leave no file that answers, in every one of many pairs', async () => {
  const pairs = [...Array(20).keys()].map((i) => [put(`pair${i}.obj`), put(`pair${i}.obj`)]);
  db.close(); db = null;
  const s = await serve(), purge = (a) => fetch(`${s.base}/api/projects/${p}/assets/${a.id}?purge=1`, { method: 'DELETE' }).then((r) => r.status);
  for (const pair of pairs) assert.deepEqual(await Promise.all(pair.map(purge)), [200, 200]);
  assert.deepEqual(await Promise.all(pairs.map(([a]) => s.get(a.url))), pairs.map(() => 404));
  assert.deepEqual(fs.readdirSync(at()), []);
  await s.stop();
});

test('rows with unusual addresses end neither the start of the server nor a purge', async () => {
  const old = db.steps.add(p, { url: '/models/old.obj', type: 'obj', name: 'odd' }, meta).asset, u = db.steps.add(p, { url: 'u', type: 'obj', name: 'odd' }, meta).asset;
  db.steps.remove(p, old.id, meta); db.close(); db = null;
  const raw = new DatabaseSync(path.join(dir, 'glossy.db')); raw.exec("UPDATE assets SET removed_at = '2026-01-01T00:00:00.000Z' WHERE removed_at IS NOT NULL"); raw.close();
  const s = await serve();
  await new Promise((r) => setTimeout(r, 200)); assert.equal(s.child.exitCode, null);
  assert.equal((await fetch(`${s.base}/api/projects/${p}/assets/${u.id}?purge=1`, { method: 'DELETE' })).status, 200);
  await s.stop(); db = openDb(dir); assert.deepEqual(db.assets.all(p), []);
});
