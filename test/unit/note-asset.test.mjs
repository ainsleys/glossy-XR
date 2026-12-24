// node --test: a note stores the asset it was left on, and moves with it. Run against a database without a server.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../../server/db.js';
import { applyWords } from '../../server/words.js';

let dir, db, p, wall, lamp;
const T = (o) => ({ scale: 1, rotX: 0, rotY: 0, rotZ: 0, x: 0, y: 0, z: 0, pointSize: 0.01, ...o });
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glossy-notes-'));
  db = openDb(dir); p = db.projects.create({ name: 'notes' }).id;
  const make = (name, t) => db.assets.create(p, { url: `/models/${p}/${name}`, type: 'obj', name, transform: T(t) }).id;
  wall = make('wall.obj', { z: -3 }); lamp = make('lamp.obj', { x: 1, z: -2 });
});
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const note = (o) => db.annotations.create(p, { author: 'A', x: 0, y: 1, z: 0, audioUrl: '/audio/a.webm', durationMs: 500, consent: true, transcriptStatus: 'pending', ...o }).id;
const say = (id, transcript) => { db.annotations.setTranscript(p, id, { transcript, status: 'done', meta: { words: [], language: 'en' } }); applyWords(db, p, id); };
const anchor = (id) => db.annotations.get(p, id).anchor;
const near = (a, x, y, z) => { for (const [k, v] of Object.entries({ x, y, z })) assert.ok(Math.abs(a[k] - v) < 1e-9, `${k}: ${a[k]} is not ${v}`); };
/** A note on the wall, with the lamp near the head ray, moved to the lamp by its words. */
const onLamp = () => {
  const id = note({ x: 0.5, y: 1, z: -3, objectId: 'wall', objectSize: 6, objectBackground: true, assetId: wall, nearObjects: [{ objectId: 'lamp', assetId: lamp, angle: 12, x: 1, y: 1.5, z: -2, size: 0.4 }] });
  say(id, 'The lamp is broken.');
  return id;
};

test('a note the words moved lies on the asset they named, and keeps the asset it was saved on', () => {
  const a = anchor(onLamp());
  assert.equal(a.objectId, 'lamp'); assert.equal(a.assetId, lamp); assert.equal(a.original.assetId, wall);
});

test('the note goes with the asset it is on now, and the saved place with the asset it was saved on', () => {
  const id = onLamp();
  db.assets.update(p, lamp, { transform: T({ x: 2, z: -2 }) });
  near(anchor(id), 2, 1.5, -2); near(anchor(id).original, 0.5, 1, -3);
  db.assets.update(p, wall, { transform: T({ z: -4, rotY: 90 }) });
  near(anchor(id), 2, 1.5, -2); near(anchor(id).original, 0, 1, -4.5);
});

test('put back where it was saved, the note is on the right spot of the moved asset, and moves with that one again', () => {
  const id = onLamp();
  db.assets.update(p, wall, { transform: T({ z: -4, rotY: 90 }) });
  say(id, 'Nothing named here.');
  assert.equal(anchor(id).original, undefined); assert.equal(anchor(id).assetId, wall);
  near(anchor(id), 0, 1, -4.5);
  db.assets.update(p, wall, { transform: T({ z: -3 }) });
  near(anchor(id), 0.5, 1, -3);
});

test('words that come after the asset they name has moved place the note where that asset is now', () => {
  const id = note({ x: 0.5, y: 1, z: -3, objectId: 'wall', objectBackground: true, assetId: wall, nearObjects: [{ objectId: 'lamp', assetId: lamp, angle: 12, x: 1, y: 1.5, z: -2 }] });
  db.assets.update(p, lamp, { transform: T({ x: -1, z: -2 }) });
  say(id, 'The lamp is broken.');
  near(anchor(id), -1, 1.5, -2);
});

test('only the notes of the moved asset are named as changed', () => {
  const a = note({ assetId: lamp }), b = note({ assetId: wall }), c = note({});
  const moved = [];
  db.assets.update(p, lamp, { transform: T({ x: 5, z: -2 }) }, moved);
  assert.deepEqual(moved, [a]);
  near(anchor(a), 4, 1, 0); near(anchor(b), 0, 1, 0); near(anchor(c), 0, 1, 0);
  db.assets.update(p, lamp, { visible: false, name: 'x' }, moved);
  assert.deepEqual(moved, [a]);
});

test('an asset that was never placed carries no note when it is placed first', () => {
  const fresh = db.assets.create(p, { url: '/models/x/f.obj', type: 'obj', name: 'f.obj' }).id, id = note({ assetId: fresh });
  db.assets.update(p, fresh, { transform: T({ x: 3 }) });
  near(anchor(id), 0, 1, 0);
  db.assets.update(p, fresh, { transform: T({ x: 4 }) });
  near(anchor(id), 1, 1, 0);
});

test('a removed asset leaves its notes stored, in place and marked, and the others unmarked', () => {
  const a = note({ assetId: lamp }), b = note({ assetId: wall }), c = note({});
  db.assets.remove(p, lamp);
  assert.deepEqual(db.annotations.list(p).map((r) => [r.id, r.anchor.assetId, r.anchor.itemGone]).sort(), [[a, lamp, true], [b, wall, undefined], [c, undefined, undefined]].sort());
  near(anchor(a), 0, 1, 0);
});

test('a database from before the column opens with its notes unchanged, and no move touches them', () => {
  const id = note({ x: 1, y: 1, z: -2, objectId: 'lamp' }), was = db.annotations.get(p, id);
  db.close();
  const raw = new DatabaseSync(path.join(dir, 'glossy.db'));
  raw.exec('ALTER TABLE annotations DROP COLUMN asset_id'); raw.close();
  db = openDb(dir);
  assert.deepEqual(db.annotations.get(p, id), was);
  db.assets.update(p, lamp, { transform: T({ x: 9 }) });
  assert.deepEqual(db.annotations.get(p, id), was);
});
