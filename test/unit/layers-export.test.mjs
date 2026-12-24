// node --test: time layers and perspectives in both exports, native and EDM, in full and in the two reduced forms
// (?voice=0, and with &movement=0), through the running server.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openDb } from '../../server/db.js';
import { createVoiceFree } from '../../server/voice-free.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FORMS = ['', 'voice=0', 'voice=0&movement=0'];
let dir, server, base, pid, layers, views, ids, docs, edms;
const get = async (at) => { const r = await fetch(`${base}/api${at}`); assert.equal(r.status, 200, at); return r.json(); };
before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glossy-layer-export-'));
  const db = openDb(dir); pid = db.projects.create({ name: 'layers' }).id;
  // a layer and a perspective that share a word with an author, and a language whose code is that word too
  const morning = db.timeLayers.create(pid, { name: 'Morning', names: { tr: 'Sabah', ada: 'Ada' }, period: { from: '1950', to: '1959-12-31', label: 'the fifties of Ada' } });
  const evening = db.timeLayers.create(pid, { name: 'Evening', period: { from: 'after the war', to: '1960' }, sort: 9 }), noon = db.timeLayers.create(pid, { name: 'Ada', sort: 5 });
  layers = [morning, noon, evening];
  views = [db.perspectives.create(pid, { name: 'Ada', names: { ada: 'Kitchen' }, description: 'who cooked for Ada' }), db.perspectives.create(pid, { name: 'Stable' })];
  const note = (id, lists, more = {}) => db.annotations.create(pid, { id, author: 'Ada', x: 0, y: 1, z: 0, audioUrl: `/audio/${id}.webm`, durationMs: 1250, consent: true, ...lists, ...more }).id;
  const asset = (name, lists, type = 'obj') => db.assets.create(pid, { url: `/models/${pid}/${name}`, type, name, transform: { x: 1 }, ...lists }).id;
  const some = { timeLayers: [morning.id, evening.id], perspectives: [views[1].id, views[0].id] }, always = { timeLayers: [], perspectives: [] };
  ids = {
    some: note('n-some', some, { period: { from: '1955' } }), always: note('n-always', always), unsaid: note('n-unsaid', {}), one: note('n-one', { timeLayers: [noon.id], perspectives: [views[0].id] }), gone: note('n-gone', some),
    model: asset('some.obj', some), alwaysModel: asset('always.obj', always), unsaidModel: asset('unsaid.obj', {}),
  };
  db.annotations.update(pid, ids.gone, { consent: false });
  db.annotations.update(pid, ids.some, { language: 'en' });
  db.close();
  const port = await new Promise((resolve, reject) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }).on('error', reject); });
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], { env: { ...process.env, PORT: String(port), GLOSSY_DATA: dir, GLOSSY_TRANSCRIBE: 'none', NODE_ENV: 'test' }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 100 && !up && server.exitCode === null; i++) { up = await fetch(`${base}/api/health`).then((r) => r.ok, () => false); if (!up) await new Promise((r) => setTimeout(r, 100)); }
  assert.ok(up, 'the server answers');
  docs = await Promise.all(FORMS.map((f) => get(`/projects/${pid}/export?${f}`)));
  edms = await Promise.all(FORMS.map((f) => get(`/projects/${pid}/export?format=edm&${f}`)));
});
after(() => { server?.kill(); if (dir) fs.rmSync(dir, { recursive: true, force: true }); });

test('native: the project lists its layers and perspectives in every form, whole, with keys and texts as they were given', async () => {
  for (const [i, doc] of docs.entries()) {
    assert.deepEqual(doc.project.timeLayers, layers, FORMS[i]); assert.deepEqual(doc.project.perspectives, views, FORMS[i]);
  }
  for (const f of FORMS) { const all = (await get(`/export?${f}`)).projects[0]; assert.deepEqual([all.project.timeLayers, all.project.perspectives], [layers, views]); assert.deepEqual(all.contributions.find((c) => c.id === ids.always).timeLayers, []); }
});

test('native: a list, the empty list and null stay three values on every note and asset in every form, and a note tells when it changed', () => {
  const of = (x) => [x.timeLayers, x.perspectives], some = [[layers[0].id, layers[2].id], [views[1].id, views[0].id]];
  for (const doc of docs) {
    const note = (id) => doc.contributions.find((c) => c.id === id), asset = (id) => doc.project.assets.find((a) => a.id === id);
    assert.deepEqual([note(ids.some), note(ids.always), note(ids.unsaid)].map(of), [some, [[], []], [null, null]]);
    assert.deepEqual([asset(ids.model), asset(ids.alwaysModel), asset(ids.unsaidModel)].map(of), [some, [[], []], [null, null]]);
    assert.match(note(ids.some).updatedAt, /^\d{4}-.*Z$/); assert.equal(note(ids.unsaid).updatedAt, null);
  }
});

test('without movement a key that is not on the list goes, at every depth of a layer and of a perspective', () => {
  const g = { id: 'a', name: 'Morning', names: { tr: 'Sabah', x: { ray: [1] } }, sort: 0, gaze: [1] }, layer = { ...g, period: { from: '1950', ray: [1] } }, view = { ...g, description: 'd' };
  const p = createVoiceFree({ notes: [], still: true }).project({ name: 'x', script: null, assets: [], timeLayers: [layer], perspectives: [view] }), want = { id: 'a', name: 'Morning', names: { tr: 'Sabah' }, sort: 0 };
  assert.deepEqual([p.timeLayers, p.perspectives], [[{ ...want, period: { from: '1950' } }], [{ ...want, description: 'd' }]]);
});
