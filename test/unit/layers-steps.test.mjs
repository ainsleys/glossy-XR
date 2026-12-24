// node --test: the time layers and perspectives of an asset in the numbered steps, and what an undo does with them (server/steps.js).
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../../server/db.js';
import { createVoiceFree } from '../../server/voice-free.js';

let dir, db, p, l, l2, v;
const meta = { who: 'agent', request: null, knew: {} }, T = (x) => ({ scale: 1, rotX: 0, rotY: 0, rotZ: 0, x, y: 0, z: 0, pointSize: 0.01 });
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glossy-layer-steps-')); db = openDb(dir); p = db.projects.create({ name: 'steps' }).id;
  l = db.timeLayers.create(p, { name: 'Morning' }).id; l2 = db.timeLayers.create(p, { name: 'Evening' }).id; v = db.perspectives.create(p, { name: 'Kitchen' }).id;
});
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const add = (o = {}) => db.steps.add(p, { url: `/models/${p}/u/a.obj`, type: 'obj', name: 'a.obj', transform: T(1), ...o }, meta).asset.id;
const change = (id, patch, m = meta) => db.steps.change(p, id, patch, m).step;
const undo = (undoes) => db.steps.undo(p, undoes ? { undoes } : {}).step;
const lists = (s) => s && [s.timeLayers, s.perspectives];
const now = (id) => lists(db.assets.get(p, id));

test('every step has both lists before and after, null when there are none, and a change of a list alone is a move', () => {
  const a = add({ timeLayers: [l], perspectives: [] }), b = add();
  change(a, { transform: T(2) }); change(a, { timeLayers: [l, l2] }); change(a, { perspectives: null }); change(a, { visible: false }); change(a, { visible: true, timeLayers: [] }); db.steps.remove(p, a, meta); change(b, { transform: T(2) });
  const steps = db.steps.list(p).steps;
  for (const s of steps) for (const state of [s.before, s.after]) if (state) assert.deepEqual(Object.keys(state), ['name', 'on', 'relation', 'pos', 'rot', 'scale', 'visible', 'timeLayers', 'perspectives']);
  assert.deepEqual(steps.map((s) => [s.kind, lists(s.before), lists(s.after)]), [
    ['add', null, [[l], []]], ['add', null, [null, null]], ['move', [[l], []], [[l], []]], ['move', [[l], []], [[l, l2], []]], ['move', [[l, l2], []], [[l, l2], null]],
    ['hide', [[l, l2], null], [[l, l2], null]], ['move', [[l, l2], null], [[], null]], ['remove', [[], null], null], ['move', [null, null], [null, null]]]);
});

test('the same groups in another order are no change; null, the empty list and a list are changes of each other', () => {
  const a = add({ timeLayers: [l, l2] });
  assert.equal(change(a, { timeLayers: [l2, l] }), null); assert.deepEqual(now(a), [[l, l2], null]);
  for (const to of [[], null, [], [l], null, [l, l2], [l]]) { assert.equal(change(a, { timeLayers: to }).kind, 'move'); assert.deepEqual(now(a), [to, null]); assert.equal(change(a, { timeLayers: to }), null); }
});

test('an undo brings back the lists of the state it goes back to, and an undo of that undo the later ones', () => {
  const a = add({ timeLayers: [l], perspectives: [v] });
  change(a, { timeLayers: [], perspectives: null }); assert.deepEqual(now(a), [[], null]);
  const back = undo(); assert.deepEqual(now(a), [[l], [v]]); assert.deepEqual([lists(back.before), lists(back.after)], [[[], null], [[l], [v]]]);
  undo(back.n); assert.deepEqual(now(a), [[], null]);
  db.steps.remove(p, a, meta); undo(); assert.deepEqual(now(a), [[], null]);
});

test('an undo to a state from before the lists leaves the lists alone, and brings back its place', () => {
  const a = add(); change(a, { transform: T(2) }); change(a, { visible: false }); db.close();
  const raw = new DatabaseSync(path.join(dir, 'glossy.db'));                          // as an earlier version of the server wrote them
  raw.exec(`UPDATE steps SET before = json_remove(before, '$.timeLayers', '$.perspectives'), after = json_remove(after, '$.timeLayers', '$.perspectives')`); raw.close();
  db = openDb(dir);
  assert.ok(!('timeLayers' in db.steps.list(p).steps[1].before));
  db.assets.update(p, a, { timeLayers: [l], perspectives: [] });
  undo(); undo();
  assert.equal(db.assets.get(p, a).transform.x, 1); assert.equal(db.assets.get(p, a).visible, true); assert.deepEqual(now(a), [[l], []]);
});

test('an undo to a layer that was deleted since leaves it out, and says null and not "always" when none is left', () => {
  const a = add({ timeLayers: [l, l2], perspectives: [v] });
  change(a, { timeLayers: [l2], perspectives: [] }); assert.ok(db.timeLayers.remove(p, l).deleted); assert.ok(db.perspectives.remove(p, v).deleted);
  undo(); assert.deepEqual(now(a), [[l2], null]);
});

test('the steps of both reduced forms keep the lists, and take nothing but ids under their names', () => {
  add({ timeLayers: [l], perspectives: [] });
  const [step] = db.steps.list(p).steps, sent = { n: 9, kind: 'say', after: { timeLayers: ['abc', { ray: [0.61803] }, 0.61803], perspectives: { ray: [0.61803] } }, state: [{ timeLayers: null, perspectives: [[0.61803]] }] };
  for (const still of [false, true]) {
    const vf = createVoiceFree({ notes: [], still }), out = vf.step(sent);
    assert.deepEqual(vf.step(step).after, step.after); assert.deepEqual(lists(vf.step(step).after), [[l], []]);
    assert.deepEqual([out.after, out.state], [{ timeLayers: ['abc'], perspectives: null }, [{ timeLayers: null, perspectives: [] }]]);
  }
});
