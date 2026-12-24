// node --test: the time layers and perspectives of an asset in the numbered steps, and what an undo does with them (server/steps.js).
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../../server/db.js';
import { createModelFiles } from '../../server/models.js';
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

test('the steps of both reduced forms keep the lists whole; without movement nothing but ids comes in under their names', () => {
  const a = add({ timeLayers: [l], perspectives: [] }); add({ transform: {}, timeLayers: null, perspectives: [v] }); const { step: end } = db.steps.post(p, { kind: 'end' });
  const [step] = db.steps.list(p).steps, ray = { ray: [0.61803] }, sent = { ...step, after: { ...step.after, timeLayers: ['abc', ray, 0.61803], perspectives: ray }, state: [{ name: 'x', timeLayers: ['abc'], perspectives: [[0.61803]] }] };
  // authors who are called like a layer and like a perspective: an id is never changed
  const notes = [l, v].map((author, i) => ({ id: `n${i}`, project: p, author, createdAt: `${i}`, consent: true, anchor: {} }));
  for (const still of [false, true]) {
    const vf = createVoiceFree({ notes, assets: db.assets.all(p), steps: db.steps.list(p).steps, still });
    assert.deepEqual(vf.step(step).after, step.after); assert.deepEqual(lists(vf.step(step).after), [[l], []]); assert.ok(a);
    assert.deepEqual(vf.step(end).state.map(lists), [[[l], []], [null, [v]]]);                      // the second has no place, and keeps its lists
    assert.deepEqual(lists(vf.note({ ...notes[0], timeLayers: [l], perspectives: [v] })), [[l], [v]]);
    if (!still) continue;
    const out = vf.step(sent); assert.ok(!JSON.stringify(out).includes('0.61803')); assert.deepEqual(out.state, [{ name: 'x', timeLayers: ['abc'] }]); assert.ok(!('timeLayers' in out.after));
  }
});

test('a change that gives an asset its first place and other lists at once is taken back by itself, and a change before it not past it', () => {
  const a = add({ transform: {}, timeLayers: [l] }), both = change(a, { transform: T(3), timeLayers: [l2], perspectives: [v] });
  undo(both.n); assert.deepEqual(now(a), [[l], null]); assert.equal(db.assets.get(p, a).transform.x, 3);       // it had no place to go back to
  assert.equal(undo().kind, 'undo'); assert.ok(!db.assets.get(p, a));
  const b = add({ transform: {} }), first = change(b, { timeLayers: [l] }), then = change(b, { transform: T(3), timeLayers: [l2] });
  assert.throws(() => undo(first.n), new RegExp(`step ${then.n} changed the same thing later`)); assert.deepEqual(now(b), [[l2], null]);
  undo(); assert.deepEqual(now(b), [[l], null]); undo(); assert.deepEqual(now(b), [null, null]);
  const c = add({ transform: {} }), on = change(c, { transform: T(3) }, { ...meta, on: 'table' }), d = add({ transform: {} }), hid = change(d, { transform: T(3), visible: false });
  undo(on.n); assert.equal(db.assets.get(p, c).on, null); undo(hid.n); assert.equal(db.assets.get(p, d).visible, true);
  const e = add({ transform: {} }), fit = change(e, { transform: T(3) });                                    // a placing and nothing else still goes with the adding
  assert.throws(() => undo(fit.n), /first placing/); undo(); assert.ok(!db.assets.get(p, e));
});

test('random changes of assets with and without a place, and random undos: each undo takes back what the asset is in now, and gives exactly the state before it', () => {
  let seed = 11; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648, pick = (list) => list[Math.floor(rnd() * list.length)];
  let undos = 0, combined = 0;
  for (let run = 0; run < 25; run++) {
    const L = [l, l2], V = [v], items = [], was = new Map(), then = new Map();            // step -> [asset, state before it]; step -> state after it
    const snap = (id) => { const a = db.assets.get(p, id); return !a ? null : { x: a.transform.x ?? null, visible: a.visible, on: a.on, lists: lists(a) }; };
    for (let i = 0; i < 3; i++) { const { asset, step } = db.steps.add(p, { url: `/models/${p}/u/a.obj`, type: 'obj', name: 'a.obj', transform: rnd() < 0.7 ? {} : T(0) }, meta); items.push(asset.id); was.set(step.n, [asset.id, null]); then.set(step.n, snap(asset.id)); }
    for (let i = 0; i < 70; i++) {
      const id = pick(items), before = snap(id), all = Object.fromEntries(items.map((k) => [k, snap(k)]));
      if (before && rnd() < 0.55) {
        const patch = {}, m = { ...meta };
        if (rnd() < 0.4) patch.timeLayers = pick([null, [], [pick(L)], L]);
        if (rnd() < 0.3) patch.perspectives = pick([null, [], V]);
        if (rnd() < 0.4) patch.transform = T(1 + Math.floor(rnd() * 4));
        if (rnd() < 0.2) patch.visible = rnd() < 0.5;
        if (rnd() < 0.2) m.on = pick([null, 'table', 'shelf']);
        const step = change(id, patch, m);
        if (step) { was.set(step.n, [id, before]); then.set(step.n, snap(id)); if (before.x === null && patch.transform && Object.keys(patch).length > 1) combined++; } else assert.deepEqual(snap(id), before);
      } else if (before && rnd() < 0.1) { const { step } = db.steps.remove(p, id, meta); was.set(step.n, [id, before]); then.set(step.n, null); }
      else {
        let step; try { step = undo(rnd() < 0.4 ? pick([...was.keys()]) : undefined); } catch (e) { assert.equal(e.status, 409, e.message); assert.deepEqual(Object.fromEntries(items.map((k) => [k, snap(k)])), all); continue; }
        if (!was.has(step.undoes)) continue;                                                             // from an earlier run
        const [of, want] = was.get(step.undoes), got = snap(of), left = then.get(step.undoes); undos++;
        assert.deepEqual(all[of], left && { ...left, x: left.x ?? all[of]?.x }, `run ${run}, step ${step.n} takes back ${step.undoes}, and nothing after that still stands`);
        assert.deepEqual(got, want && { ...want, x: want.x ?? got.x }, `run ${run}, step ${step.n} takes back ${step.undoes}`);   // a state without a place leaves the place
        for (const k of items) if (k !== of) assert.deepEqual(snap(k), all[k]);
        was.set(step.n, [of, all[of]]); then.set(step.n, got);
      }
    }
  }
  assert.ok(undos > 300 && combined > 15, `${undos} undos, ${combined} first placings with something else`);
});

test('the clearing after a day leaves the tie of an asset to its note where only the reduced forms read it, until the note is erased', async () => {
  const note = (id) => db.annotations.create(p, { id, author: 'A', x: 0, y: 1, z: 0, audioUrl: `/audio/${id}.webm`, durationMs: 5, consent: true }).id, gone = note('note-gone'), stays = note('note-stays');
  const a = add({ transform: T(77), noteId: gone }), b = add({ transform: T(66), noteId: stays }), c = add({ transform: T(55) });
  for (const id of [a, b, c]) db.steps.remove(p, id, meta);
  db.annotations.update(p, gone, { consent: false });
  const files = createModelFiles({ dir, assets: db.assets, rm: async () => {} });
  const seen = (still) => { const vf = createVoiceFree({ notes: db.annotations.list(p), assets: db.assets.all(p), pastTies: db.assets.pastTies(p), steps: db.steps.list(p).steps, sessionOf: () => 's', still }); return db.steps.list(p).steps.map(vf.step).filter((s) => s.kind === 'add').map((s) => s.after?.pos[0] ?? null); };
  const steps = db.steps.list(p);
  for (const when of ['before', 'after']) {
    for (const still of [false, true]) assert.deepEqual(seen(still), [null, 66, 55], `${when} the clearing`);
    if (when === 'before') { db.steps.clearOld(Date.now() + 25 * 60 * 60 * 1000); await files.finish(); assert.deepEqual(db.assets.all(p), []); }
  }
  assert.deepEqual(db.steps.list(p), steps);                                    // no step changed, and none has a new key
  assert.deepEqual(db.assets.pastTies(p), [{ id: a, noteId: gone }, { id: b, noteId: stays }]);
  db.annotations.remove(p, gone); assert.deepEqual(db.assets.pastTies(p), [{ id: b, noteId: stays }]);
  db.projects.markDeleted(p); db.projects.forget(p); assert.deepEqual(db.assets.pastTies(p), []);
});
