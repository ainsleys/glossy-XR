// node --test: time layers and perspectives in the store (server/layers.js, server/db.js), without a server.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../../server/db.js';
import { toEdm } from '../../server/edm.js';
import { PER_PROJECT } from '../../server/layers.js';

let dir, db, p;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glossy-layers-')); db = openDb(dir); p = db.projects.create({ name: 'layers' }).id; });
afterEach(() => { try { db.close(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });
const note = (o = {}) => db.annotations.create(p, { author: 'A', x: 0, y: 1, z: 0, audioUrl: '/audio/a.webm', durationMs: 500, consent: true, ...o }).id;
const asset = (o = {}) => db.assets.create(p, { url: `/models/${p}/a.obj`, type: 'obj', name: 'a.obj', ...o }).id;
const raw = (fn) => { const d = new DatabaseSync(path.join(dir, 'glossy.db')); try { return fn(d); } finally { d.close(); } };

test('a time layer and a perspective are stored with their fields, in order, and keep their id through every change', () => {
  const evening = db.timeLayers.create(p, { name: 'Evening', sort: 5 }), later = db.timeLayers.create(p, { name: 'Night' });
  const morning = db.timeLayers.create(p, { name: 'Morning', names: { tr: 'Sabah' }, period: { from: '1950', label: 'early' }, sort: 1 });
  assert.match(morning.id, /^[0-9a-f]{8}$/);
  assert.deepEqual(morning, { id: morning.id, project: p, name: 'Morning', names: { tr: 'Sabah' }, period: { from: '1950', label: 'early' }, sort: 1 });
  assert.deepEqual([evening.names, evening.period, later.sort], [null, null, 6]);          // without a sort it comes last
  assert.deepEqual(db.timeLayers.list(p).map((l) => l.name), ['Morning', 'Evening', 'Night']);
  assert.deepEqual(db.timeLayers.update(p, morning.id, { name: 'Dawn', sort: 9, names: null }), { ...morning, name: 'Dawn', sort: 9, names: null });
  assert.deepEqual(db.timeLayers.list(p).map((l) => l.id), [evening.id, later.id, morning.id]);
  const view = db.perspectives.create(p, { name: 'Kitchen', names: { tr: 'Mutfak' }, description: 'who cooked' });
  assert.deepEqual(view, { id: view.id, project: p, name: 'Kitchen', names: { tr: 'Mutfak' }, description: 'who cooked', sort: 0 });
  assert.equal(db.perspectives.update(p, 'nothere', { name: 'x' }), null); assert.equal(db.perspectives.get(p, morning.id), null);
  const other = db.projects.create({ name: 'other' }).id;
  assert.equal(db.timeLayers.get(other, morning.id), null); assert.deepEqual(db.timeLayers.list(other), []);   // one project's layers are not another's
  db.close(); db = openDb(dir);
  assert.equal(db.timeLayers.get(p, morning.id).name, 'Dawn');
  db.projects.markDeleted(p); db.projects.forget(p);
  assert.equal(raw((d) => d.prepare('SELECT (SELECT COUNT(*) FROM time_layers) + (SELECT COUNT(*) FROM perspectives) AS n').get().n), 0);
});

test('layers with one sort that were made at the same moment stay in the order of making, in the lists, the project and both exports', () => {
  const names = Array.from({ length: 12 }, (_, i) => `${i}`), real = Date.prototype.toISOString;
  for (const [groups, key, at] of [[db.timeLayers, 'timeLayers', 'time-layers'], [db.perspectives, 'perspectives', 'perspectives']]) {
    Date.prototype.toISOString = () => '2030-01-01T00:00:00.000Z';                       // one moment for all of them
    try { for (const name of names) groups.create(p, { name, sort: 7 }); } finally { Date.prototype.toISOString = real; }
    assert.deepEqual(groups.list(p).map((g) => g.name), names);
    const middle = groups.list(p)[5]; groups.update(p, middle.id, { sort: 1 }); groups.update(p, middle.id, { sort: 7 }); assert.deepEqual(groups.list(p).map((g) => g.name), names);   // away and back
    groups.remove(p, groups.list(p)[11].id); groups.create(p, { name: '11', sort: 7 }); raw((d) => d.exec('VACUUM')); assert.deepEqual(groups.list(p).map((g) => g.name), names);
    const project = db.projects.get(p); assert.deepEqual(project[key].map((g) => g.name), names); assert.deepEqual(db.projects.list().find((x) => x.id === p)[key].map((g) => g.name), names);
    const graph = toEdm(project, [], { base: 'http://h.example', provider: 'x', rights: 'y' })['@graph'];
    assert.deepEqual(graph.filter((n) => n['@id'].includes(`/${at}/`)).map((n) => n['skos:prefLabel']), names);
    const asSet = graph.filter((n) => n['@id'].includes(`/${at}/`)).reverse().sort((a, b) => a['glossy:position'] - b['glossy:position']); assert.deepEqual(asSet.map((n) => n['skos:prefLabel']), names);   // for a reader that keeps no order of the list
  }
});

test('a list, the empty list and null are three stored values, on a note and on an asset, for both kinds', () => {
  const l = db.timeLayers.create(p, { name: 'Morning' }).id, v = db.perspectives.create(p, { name: 'Kitchen' }).id;
  for (const [make, store, table] of [[note, db.annotations, 'annotations'], [asset, db.assets, 'assets']]) {
    const unsaid = make(), always = make({ timeLayers: [], perspectives: [] }), some = make({ timeLayers: [l], perspectives: [v] });
    const read = (id) => { const r = store.get(p, id); return [r.timeLayers, r.perspectives]; };
    assert.deepEqual([unsaid, always, some].map(read), [[null, null], [[], []], [[l], [v]]]);
    assert.deepEqual(raw((d) => [unsaid, always, some].map((id) => Object.values(d.prepare(`SELECT time_layers, perspectives FROM ${table} WHERE id = ?`).get(id)))), [[null, null], ['[]', '[]'], [`["${l}"]`, `["${v}"]`]]);
    store.update(p, unsaid, { timeLayers: [] }); assert.deepEqual(read(unsaid), [[], null]);
    store.update(p, always, { perspectives: null }); assert.deepEqual(read(always), [[], null]);
    store.update(p, some, { visible: true, consent: true }); assert.deepEqual(read(some), [[l], [v]]);       // a change of something else leaves them
  }
});

test('a layer or a perspective that a note, an asset or a removed and kept asset uses is not deleted, and the uses are counted', () => {
  for (const [groups, key] of [[db.timeLayers, 'timeLayers'], [db.perspectives, 'perspectives']]) {
    const used = groups.create(p, { name: 'used' }).id, free = groups.create(p, { name: 'free' }).id;
    note({ [key]: [used] }); const n = note({ [key]: [free, used] }); const a = asset({ [key]: [used] }), kept = asset({ [key]: [used] }); db.assets.remove(p, kept);
    assert.deepEqual(groups.remove(p, used), { deleted: false, uses: { notes: 2, assets: 1, removedAssets: 1 } }); assert.ok(groups.get(p, used));
    for (const x of db.annotations.list(p)) db.annotations.update(p, x.id, { [key]: null }); db.assets.update(p, a, { [key]: [] });
    assert.deepEqual(groups.remove(p, used), { deleted: false, uses: { notes: 0, assets: 0, removedAssets: 1 } });   // it may come back with its list
    db.assets.purge(p, kept);
    assert.deepEqual(groups.remove(p, used), { deleted: true, uses: { notes: 0, assets: 0, removedAssets: 0 } }); assert.equal(groups.get(p, used), null);
    assert.equal(groups.remove(p, used), null); assert.equal(groups.remove(p, free).deleted, true); assert.ok(db.annotations.get(p, n));
  }
});

test('a project holds so many layers and no more', () => {
  for (let i = 0; i < PER_PROJECT; i++) db.timeLayers.create(p, { name: `${i}` });
  assert.throws(() => db.timeLayers.create(p, { name: 'one more' }), /at most 200/); assert.equal(db.timeLayers.list(p).length, PER_PROJECT);
});

test('a database from before layers opens with every row of every table as it was, through two starts', () => {
  const s = { who: 'agent', request: null, knew: {} }, a = db.steps.add(p, { url: `/models/${p}/u/a.obj`, type: 'obj', name: 'a.obj', transform: { x: 1 } }, s).asset;
  const n = note({ assetId: a.id, stage: 'a word of my own', period: { from: '1950' }, transcript: 'hello' }); note({ parent: n });
  db.steps.change(p, a.id, { transform: { x: 2 } }, s); db.chat.add(p, { role: 'visitor', text: 'hi' }); db.events.add(p, 's1', [{ t: 1, at: '2030-01-01T00:00:00.000Z', kind: 'stats', data: { fps: 72 } }]);
  db.steps.remove(p, asset(), s); db.close();
  raw((d) => d.exec(`DROP TABLE time_layers; DROP TABLE perspectives; DROP TABLE past_ties; ${['annotations', 'assets'].flatMap((t) => ['time_layers', 'perspectives'].map((c) => `ALTER TABLE ${t} DROP COLUMN ${c};`)).join(' ')} ALTER TABLE annotations DROP COLUMN updated_at; ALTER TABLE assets DROP COLUMN note_id;`));
  const { rows, was } = raw((d) => {
    const tables = d.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).all().map((t) => t.name);
    const cols = tables.map((t) => [t, d.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name).join(', ')]);
    const rows = (d) => cols.map(([t, c]) => [t, d.prepare(`SELECT ${c} FROM ${t}`).all().map((r) => ({ ...r }))]);
    return { rows, was: rows(d) };
  });
  assert.ok(was.length >= 8); assert.ok(was.filter(([, r]) => r.length).length >= 6);
  for (let i = 0; i < 2; i++) { openDb(dir).close(); assert.deepEqual(raw(rows), was); }
  db = openDb(dir);
  assert.deepEqual([...db.annotations.list(p), ...db.assets.list(p)].map((r) => [r.timeLayers, r.perspectives]), [[null, null], [null, null], [null, null]]); assert.equal(db.assets.list(p)[0].noteId, null);
  assert.equal(db.annotations.get(p, n).stage, 'a word of my own');
  assert.deepEqual(db.timeLayers.list(p), []); assert.deepEqual(db.annotations.list(p).map((r) => r.updatedAt), [null, null]);
});

test('the words of a note, and a place that the words give it or take back, are changes of the note', () => {
  const id = note({ transcriptStatus: 'pending', objectId: 'wall' }), at = () => db.annotations.get(p, id).updatedAt, clear = () => raw((d) => d.exec('UPDATE annotations SET updated_at = NULL'));
  assert.equal(at(), null);
  for (const change of [() => db.annotations.setTranscript(p, id, { transcript: 'the lamp', status: 'done' }), () => db.annotations.moveAnchor(p, id, { x: 1, y: 1, z: 1, objectId: 'lamp' }), () => db.annotations.restoreAnchor(p, id)]) { change(); assert.ok(at(), String(change)); clear(); }
});

test('a read-only store has the layers and writes nothing; an older database is refused', () => {
  const l = db.timeLayers.create(p, { name: 'Morning' }); db.close();
  raw((d) => d.exec('PRAGMA journal_mode = DELETE'));
  const file = path.join(dir, 'glossy.db'), before = fs.readFileSync(file);
  db = openDb(dir, { readOnly: true });
  assert.deepEqual(db.timeLayers.list(p), [l]); assert.throws(() => db.timeLayers.create(p, { name: 'x' }), /readonly/); db.close();
  assert.ok(before.equals(fs.readFileSync(file)));
  raw((d) => d.exec('ALTER TABLE annotations DROP COLUMN time_layers'));
  const older = fs.readFileSync(file);
  assert.throws(() => openDb(dir, { readOnly: true }), /no column named time_layers/); assert.ok(older.equals(fs.readFileSync(file)));
});
