// node --test: numbered steps, undo and the log of a session (server/steps.js), through the running server.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { io } from 'socket.io-client';
import { openDb } from '../../server/db.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
let dir, server, base;
before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glossy-steps-'));
  const port = await new Promise((resolve, reject) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }).on('error', reject); });
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], { env: { ...process.env, PORT: String(port), GLOSSY_DATA: dir, GLOSSY_TRANSCRIBE: 'none', NODE_ENV: 'test' }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 100 && !up && server.exitCode === null; i++) { up = await fetch(`${base}/api/health`).then((r) => r.ok, () => false); if (!up) await new Promise((r) => setTimeout(r, 100)); }
  assert.ok(up, 'the server answers');
});
after(() => { server?.kill(); fs.rmSync(dir, { recursive: true, force: true }); });

const OBJ = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n';
/** A fresh project and what a program can ask of it. `send` gives { status, body }. */
async function room() {
  const send = async (method, at, body, raw) => {
    const res = await fetch(`${base}/api/projects${at}`, { method, headers: body === undefined && raw === undefined ? {} : { 'content-type': 'application/json' }, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
    const text = await res.text();
    return { status: res.status, body: /json/.test(res.headers.get('content-type') || '') && !/ndjson/.test(res.headers.get('content-type')) ? JSON.parse(text) : text };
  };
  const id = (await send('POST', '', { name: 'steps' })).body.id;
  const on = (method, at, body, raw) => send(method, `/${id}${at}`, body, raw);
  const upload = async (fields = {}, file = 'a.obj', text = OBJ) => {
    const fd = new FormData(); fd.append('model', new Blob([text]), file);
    for (const [k, v] of Object.entries(fields)) fd.append(k, typeof v === 'string' ? v : JSON.stringify(v));
    const res = await fetch(`${base}/api/projects/${id}/assets`, { method: 'POST', body: fd });
    return { status: res.status, body: await res.json() };
  };
  return {
    id, on, upload,
    add: async (x = 1, fields = {}) => (await upload({ transform: { x }, ...fields })).body,
    patch: (aid, body) => on('PATCH', `/assets/${aid}`, body),
    remove: (aid, body, query = '') => on('DELETE', `/assets/${aid}${query}`, body),
    undo: (body = {}) => on('POST', '/steps/undo', body),
    steps: async (after = 0) => (await on('GET', `/steps?after=${after}`)).body.steps,
    assets: async () => (await on('GET', '/assets')).body,
    note: async (assetId) => {
      const fd = new FormData(); fd.append('audio', new Blob([new Uint8Array(64)], { type: 'audio/webm' }), 'c.webm');
      for (const [k, v] of Object.entries({ x: 1, y: 1, z: 0, author: 'A', consent: 'true', assetId })) fd.append(k, String(v));
      return (await fetch(`${base}/api/projects/${id}/annotations`, { method: 'POST', body: fd })).json();
    },
    notes: async () => (await on('GET', '/annotations')).body,
    lines: async (session) => { const r = await on('GET', `/steps.jsonl${session ? `?session=${session}` : ''}`); return r.status === 200 ? r.body.trimEnd().split('\n').map((l) => JSON.parse(l)) : r; },
  };
}
const numbers = (steps) => steps.map((s) => s.n);
const upTo = (n) => Array.from({ length: n }, (_, i) => i + 1);
const state = (o) => ({ name: 'a.obj', on: null, relation: null, pos: [1, 0, 0], rot: [0, 0, 0], scale: 1, visible: true, timeLayers: null, perspectives: null, ...o });

test('each change of the room is one numbered step with the state before and after, and its answer names the step', async () => {
  const r = await room();
  const a = await r.add(1, { name: 'lamp', step: { request: 'r1', knew: { heard_name: 'table' }, on: 'table', relation: 'on' } });
  assert.equal(a.name, 'lamp'); assert.equal(a.step.n, 1); assert.match(a.step.at, /^\d{4}-.*Z$/);
  const at = (o) => state({ name: 'lamp', on: 'table', relation: 'on', ...o });
  assert.equal((await r.patch(a.id, { transform: { x: 2, y: 0.5, z: -3, rotY: 90, scale: 2 }, visible: false, step: { request: 'r2', closes: 1 } })).body.step.n, 2);
  assert.equal((await r.patch(a.id, { visible: true })).body.step.n, 3);
  assert.equal((await r.patch(a.id, { visible: false, step: { who: 'person' } })).body.step.n, 4);
  const gone = await r.remove(a.id, { step: { request: 'r3' } });
  assert.equal(gone.status, 200); assert.equal(gone.body.step.n, 5);
  const steps = await r.steps(), moved = { pos: [2, 0.5, -3], rot: [0, 90, 0], scale: 2 };
  assert.deepEqual(steps.map(({ at: _, ...s }) => s), [
    { n: 1, t: null, kind: 'add', who: 'agent', request: 'r1', item: a.id, before: null, after: at(), knew: { heard_name: 'table' } },
    { n: 2, t: null, kind: 'move', who: 'agent', request: 'r2', item: a.id, before: at(), after: at({ ...moved, visible: false }), closes: 1, knew: {} },
    { n: 3, t: null, kind: 'show', who: 'agent', request: null, item: a.id, before: at({ ...moved, visible: false }), after: at(moved), knew: {} },
    { n: 4, t: null, kind: 'hide', who: 'person', request: null, item: a.id, before: at(moved), after: at({ ...moved, visible: false }), knew: {} },
    { n: 5, t: null, kind: 'remove', who: 'agent', request: 'r3', item: a.id, before: at({ ...moved, visible: false }), after: null, knew: {} },
  ]);
  assert.deepEqual(await r.assets(), []);
  assert.deepEqual((await r.on('GET', '/steps?after=3')).body, { steps: steps.slice(3), last: 5 });
});

test('what a thing goes with is kept until a step says otherwise, and a new one is a move even at the same place', async () => {
  const r = await room(), a = await r.add(1, { step: { on: 'table', relation: 'on' } });
  await r.patch(a.id, { transform: { x: 2 } });
  await r.patch(a.id, { transform: { x: 2 }, step: { on: 'shelf' } });
  await r.patch(a.id, { step: { relation: 'under' } });
  await r.patch(a.id, { step: { on: null, relation: null } });
  assert.deepEqual((await r.steps()).map((s) => [s.kind, s.after.on, s.after.relation]), [['add', 'table', 'on'], ['move', 'table', 'on'], ['move', 'shelf', 'on'], ['move', 'shelf', 'under'], ['move', null, null]]);
});

test('what does not change the room writes no step: a name, options, order, the same place, and a first fit that came too late', async () => {
  const r = await room(), a = await r.add(1);
  for (const body of [{ name: 'b' }, { options: { mode: 'plane' } }, { sort: 3 }, { transform: { x: 1 } }, { visible: true }, { transform: { x: 9 }, ifUnplaced: true, step: { who: 'page' } }, {}]) {
    const res = await r.patch(a.id, body);
    assert.deepEqual([res.status, res.body.step], [200, null], JSON.stringify(body));
  }
  assert.deepEqual(numbers(await r.steps()), [1]);
});

test('numbers have no gap and no repeat when several programs and a page change the room at once', async () => {
  const r = await room(), things = await Promise.all([1, 2, 3].map((x) => r.add(x)));
  await Promise.all(Array.from({ length: 60 }, (_, i) => {
    const a = things[i % 3];
    return i % 4 === 0 ? r.patch(a.id, { transform: { x: i + 10 } }) : i % 4 === 1 ? r.on('POST', '/steps', { kind: 'say', words: `${i}` }) : i % 4 === 2 ? r.patch(a.id, { transform: { x: i + 10, y: 1 }, step: { who: 'person' } }) : r.on('POST', '/steps', { kind: 'nonsense '.repeat(20) });
  }));
  const steps = await r.steps();
  assert.deepEqual(numbers(steps), upTo(48));
  for (const a of things) {                                 // each thing's states join up: before is the after of its last step
    const own = steps.filter((s) => s.item === a.id);
    for (let i = 1; i < own.length; i++) assert.deepEqual(own[i].before, own[i - 1].after);
  }
});

test('a program\'s own steps are kept as sent, and take a number, a time and the empty keys from the server', async () => {
  const r = await room();
  const heard = { kind: 'heard', who: 'person', request: 'r7', t: 61200.5, words: 'Put a lamp on the table.', t0: 58000, t1: 60900, knew: { resolved: 'table', ms_model: 1900 }, odd: [1, { two: null }] };
  assert.equal((await r.on('POST', '/steps', heard)).status, 201);
  const { body } = await r.on('POST', '/steps', { kind: 'confirm', item: 'x', stays: true, n: 99, at: 'never' });
  assert.equal(body.n, 2); assert.deepEqual(Object.keys(body).sort(), ['at', 'n']);
  const [a, b] = await r.steps();
  assert.deepEqual(a, { n: 1, at: a.at, item: null, before: null, after: null, ...heard });
  assert.deepEqual(b, { n: 2, t: null, at: body.at, kind: 'confirm', who: 'agent', request: null, item: 'x', before: null, after: null, stays: true, knew: {} });
});

test('what cannot be used is refused with a plain reason, and the server goes on', async () => {
  const r = await room(), a = await r.add(1), long = 'x'.repeat(41), big = { knew: { a: 'x'.repeat(8200) } };
  const bad = [
    ['POST', '/steps', []], ['POST', '/steps', {}], ['POST', '/steps', { kind: 5 }], ['POST', '/steps', { kind: 'add' }], ['POST', '/steps', { kind: 'undo' }], ['POST', '/steps', { kind: long }],
    ['POST', '/steps', { kind: 'say', t: 'soon' }], ['POST', '/steps', { kind: 'say', request: long }], ['POST', '/steps', { kind: 'say', knew: 'much' }], ['POST', '/steps', { kind: 'say', ...big }], ['POST', '/steps', { kind: 'say', words: 'x'.repeat(17000) }],
    ['POST', '/steps/header', [1]], ['POST', '/steps/header', { session: 5 }],
    ['POST', '/steps/undo', { undoes: 'one' }], ['POST', '/steps/undo', { undoes: -1 }], ['POST', '/steps/undo', { who: 7 }],
    ['PATCH', `/assets/${a.id}`, { transform: { x: 2 }, step: 'r1' }], ['PATCH', `/assets/${a.id}`, { transform: { x: 2 }, step: { on: 5 } }], ['PATCH', `/assets/${a.id}`, { transform: { x: 2 }, step: { closes: 'x' } }], ['PATCH', `/assets/${a.id}`, { transform: { x: 2 }, step: big }],
    ['DELETE', `/assets/${a.id}`, { step: [] }],
    ['POST', '/steps/1/drawn', {}], ['POST', '/steps/1/drawn', { session: 's', t: 'x' }], ['POST', '/steps/1/drawn', { session: 's', t: -1 }],
  ];
  for (const [method, at, body] of bad) { const res = await r.on(method, at, body); assert.equal(res.status, 400, JSON.stringify([method, at, body]).slice(0, 120)); assert.equal(typeof res.body.error, 'string'); }
  for (const raw of ['{', 'null', '"x"']) assert.equal((await r.on('POST', '/steps', undefined, raw)).status, 400, raw);
  assert.equal((await r.on('GET', '/steps?after=x')).status, 400);
  assert.equal((await r.upload({ step: '{no' })).status, 400);
  assert.equal((await r.on('POST', '/steps/9/drawn', { session: 's', t: 1 })).status, 404);
  assert.equal((await r.on('POST', '/steps/undo', { undoes: 9 })).status, 404);
  assert.deepEqual(numbers(await r.steps()), [1]);          // nothing of it was written, and nothing of it changed the room
  assert.equal((await r.assets())[0].transform.x, 1);
});

test('undo takes back the newest change that stands, then the one before, for every kind; then nothing is left', async () => {
  const r = await room(), a = await r.add(1, { step: { on: 'table' } });
  await r.patch(a.id, { transform: { x: 2, rotX: 5, scale: 3 }, step: { on: 'shelf' } });
  await r.patch(a.id, { visible: false }); await r.patch(a.id, { visible: true }); await r.remove(a.id);
  const now = async () => { const [x] = await r.assets(); return x && [x.transform.x, x.transform.rotX, x.transform.scale, x.on, x.visible]; };
  const want = [[2, 5, 3, 'shelf', true], [2, 5, 3, 'shelf', false], [2, 5, 3, 'shelf', true], [1, 0, 1, 'table', true], undefined];
  for (const [i, w] of want.entries()) {
    const { status, body } = await r.undo({ request: `u${i}` });
    assert.deepEqual([status, body.kind, body.undoes, body.request, body.item], [201, 'undo', 5 - i, `u${i}`, a.id]);
    assert.deepEqual(await now(), w, `after undo ${i + 1}`);
  }
  const steps = await r.steps();
  assert.deepEqual(steps.slice(5).map((s) => [s.before, s.after]), [4, 3, 2, 1, 0].map((i) => [steps[i].after, steps[i].before]));   // each puts back exactly the state before
  const none = await r.undo();
  assert.equal(none.status, 409); assert.match(none.body.error, /nothing is left/);
});

test('an undo is taken back by its own number, also twice over, and the change it took back then stands again', async () => {
  const r = await room(), a = await r.add(1), x = async () => (await r.assets())[0]?.transform.x;
  await r.patch(a.id, { transform: { x: 2 } });
  await r.undo(); assert.equal(await x(), 1);                         // step 3 takes back 2
  await r.undo({ undoes: 3 }); assert.equal(await x(), 2);            // step 4 takes back 3: 2 stands
  await r.undo({ undoes: 4 }); assert.equal(await x(), 1);            // step 5 takes back 4: 3 stands, 2 does not
  assert.equal((await r.undo({ undoes: 2 })).status, 409);
  await r.undo({ undoes: 5 }); assert.equal(await x(), 2);
  assert.equal((await r.undo()).body.undoes, 2); assert.equal(await x(), 1);
  await r.undo(); assert.equal(await x(), undefined);                 // the adding
  assert.equal((await r.undo({ undoes: 8 })).status, 201); assert.equal(await x(), 1);
});

test('a named step is taken back only when no later change of the same thing stands', async () => {
  const r = await room(), a = await r.add(1), b = await r.add(5);
  await r.patch(a.id, { transform: { x: 2 } }); await r.patch(a.id, { transform: { x: 3 } }); await r.patch(b.id, { transform: { x: 6 } });
  await r.on('POST', '/steps', { kind: 'say' });
  const refused = async (undoes, why) => { const { status, body } = await r.undo({ undoes }); assert.equal(status, 409); assert.match(body.error, why); };
  await refused(3, /step 4 changed the same thing later/);
  await refused(6, /no change of the room/);
  assert.equal((await r.undo({ undoes: 4 })).status, 201);            // the other thing's later move does not count
  await refused(4, /taken back already, by step 7/);
  assert.equal((await r.undo({ undoes: 3 })).status, 201);            // nor does a later change that was itself taken back
  await refused(7, /step 8 changed the same thing later/);            // to bring back the second move without the first makes no sense
  assert.deepEqual((await r.assets()).map((x) => x.transform.x), [1, 6]);
  assert.deepEqual(numbers(await r.steps()), upTo(8));                 // a refused undo writes nothing
});

test('the first placing of a thing that came without a place goes with its adding', async () => {
  const r = await room(), a = (await r.upload()).body;
  await r.patch(a.id, { transform: { x: 4 }, ifUnplaced: true, step: { who: 'page' } });
  const [add, fit] = await r.steps();
  assert.deepEqual([add.after.pos, add.after.scale, fit.kind, fit.who, fit.before.pos, fit.after.pos], [null, null, 'move', 'page', null, [4, 0, 0]]);
  assert.equal((await r.undo({ undoes: 2 })).status, 409);
  assert.equal((await r.undo()).body.undoes, 1); assert.deepEqual(await r.assets(), []);
  await r.undo({ undoes: 3 }); assert.equal((await r.assets())[0].transform.x, 4);
});

test('a removed thing keeps its file and its notes, and comes back with them; one deleted for good does not', async () => {
  const r = await room(), a = await r.add(1), n = await r.note(a.id), file = () => fetch(`${base}${a.url}`).then((x) => x.status);
  await r.remove(a.id);
  assert.equal((await r.notes())[0].anchor.itemGone, true); assert.equal(await file(), 404);
  assert.deepEqual((await r.on('GET', '')).body.assets, []);
  assert.equal((await r.patch(a.id, { transform: { x: 3 } })).status, 404);
  await r.undo(); assert.equal(await file(), 200);
  assert.equal((await r.notes())[0].anchor.itemGone, undefined);
  await r.patch(a.id, { transform: { x: 3 } }); assert.equal((await r.notes())[0].anchor.x, 3);
  await r.undo(); assert.equal((await r.notes())[0].anchor.x, 1);      // an undone move takes the note back too
  const gone = await r.remove(a.id, undefined, '?purge=1');
  assert.equal(gone.status, 200); assert.equal(await file(), 404);
  const no = await r.undo({ undoes: (await r.steps()).at(-1).n }); assert.equal(no.status, 409); assert.match(no.body.error, /deleted for good/);
  assert.equal((await r.notes()).length, 1); assert.equal((await r.notes())[0].id, n.id);
  // one that is removed and kept can still be deleted for good; the room does not change, so no step is written
  const b = await r.add(2); await r.remove(b.id); const count = (await r.steps()).length;
  assert.deepEqual((await r.remove(b.id, undefined, '?purge=1')).body, { step: null });
  assert.equal((await r.steps()).length, count); assert.equal((await fetch(`${base}${b.url}`)).status, 404);
});

test('the log of a session, line for line: its header, its steps, later headers of its own at their places, up to its end', async () => {
  const r = await room();
  assert.equal((await r.on('GET', '/steps.jsonl')).status, 404);
  await r.on('POST', '/steps', { kind: 'say', words: 'before any header' });
  const h1 = { schema: 'x/0', session: 's1', z: 1, a: [{ b: null }] }, h2 = { ...h1, instruction: 'second' }, h3 = { session: 's2' };
  await r.on('POST', '/steps/header', h1);
  const a = await r.add(1, { name: 'lamp' });
  await r.patch(a.id, { transform: { x: 2 }, step: { who: 'person' } });
  await r.on('POST', '/steps/header', h2);
  await r.on('POST', '/steps', { kind: 'end', who: 'page' });
  await r.patch(a.id, { transform: { x: 7 } });                       // after the end
  await r.on('POST', '/steps/header', h3);
  await r.on('POST', '/steps', { kind: 'say' });
  const all = await r.steps(), one = await r.lines('s1');
  assert.deepEqual(one, [h1, all[1], all[2], h2, all[3]]);
  assert.deepEqual(all[3].state, [state({ name: 'lamp', pos: [2, 0, 0] })]);
  assert.deepEqual(Object.keys(one[0]), Object.keys(h1));             // the header word for word, its keys in their order
  assert.deepEqual(await r.lines(), [h3, all[5]]);                    // without a name: the newest session
  assert.equal((await r.lines('nosuch')).status, 404);
});

test('an end with a state of its own keeps it', async () => {
  const r = await room(); await r.add(1);
  await r.on('POST', '/steps', { kind: 'end', state: [] });
  assert.deepEqual((await r.steps())[1].state, []);
});

test('the page named by the newest header says when a change was drawn; without a header the first page does', async () => {
  const r = await room(), a = await r.add(1), t = async (n) => (await r.steps())[n - 1].t, drawn = (n, session, ms) => r.on('POST', `/steps/${n}/drawn`, { session, t: ms });
  assert.equal(await t(1), null);
  await drawn(1, 'desk', 100); await drawn(1, 'headset', 200); assert.equal(await t(1), 100);
  await r.on('POST', '/steps/header', { session: 'headset' });
  await r.patch(a.id, { transform: { x: 2 } });
  await drawn(2, 'desk', 300); assert.equal(await t(2), null);
  await drawn(2, 'headset', 400); await drawn(2, 'headset', 500); assert.equal(await t(2), 400);
  await r.on('POST', '/steps', { kind: 'say' }); assert.equal((await drawn(3, 'headset', 600)).status, 404);
});

test('pages hear the number of a change with the project, then the notes, then the step', async () => {
  const r = await room(), a = await r.add(1), n = await r.note(a.id), got = [], socket = io(base, { transports: ['websocket'] });
  try {
    await new Promise((done) => { socket.on('annotation:all', done); socket.on('connect', () => socket.emit('join', { project: r.id })); });
    socket.on('project:updated', (p, step) => p.id === r.id && got.push(['project', step])); socket.on('annotation:updated', (x) => got.push(['note', x.id])); socket.on('step', (s) => got.push(['step', s.n, s.kind]));
    await r.patch(a.id, { transform: { x: 2 } }); await r.patch(a.id, { name: 'b' }); await r.on('POST', '/steps', { kind: 'say' });
    for (let i = 0; i < 50 && got.length < 5; i++) await new Promise((d) => setTimeout(d, 50));
    assert.deepEqual(got, [['project', { n: 2, item: a.id, hides: false }], ['note', n.id], ['step', 2, 'move'], ['project', null], ['step', 3, 'say']]);
  } finally { socket.close(); }
});

test('two uploads with one file name are two files, also their sidecars, and a refused upload leaves none', async () => {
  const r = await room(), one = (await r.upload({}, 'a.obj', `${OBJ}# one\n`)).body, two = (await r.upload({}, 'a.obj', `${OBJ}# two\n`)).body;
  assert.notEqual(one.url, two.url);
  const text = async (a, name = 'a.obj') => (await fetch(`${base}${a.url.replace('a.obj', name)}`)).text();
  const pair = async (colour) => {                          // a model with a sidecar that it names
    const fd = new FormData(); fd.append('model', new Blob([`mtllib a.mtl\n${OBJ}`]), 'a.obj'); fd.append('files', new Blob([`newmtl m\nKd ${colour}\n`]), 'a.mtl');
    return (await fetch(`${base}/api/projects/${r.id}/assets`, { method: 'POST', body: fd })).json();
  };
  const red = await pair('1 0 0'), blue = await pair('0 0 1');
  assert.match(await text(red, 'a.mtl'), /Kd 1 0 0/); assert.match(await text(blue, 'a.mtl'), /Kd 0 0 1/);
  assert.match(await text(one), /# one/); assert.match(await text(two), /# two/);
  await r.remove(one.id, undefined, '?purge=1');
  assert.match(await text(two), /# two/);
  const folders = () => fs.readdirSync(path.join(dir, 'models', r.id)).length, was = folders();
  assert.equal((await r.upload({ transform: 'x' })).status, 400);
  for (let i = 0; i < 20 && folders() > was; i++) await new Promise((d) => setTimeout(d, 50));
  assert.equal(folders(), was);
});

test('a database from before steps opens with every row as it was, also a second time', () => {
  const old = fs.mkdtempSync(path.join(os.tmpdir(), 'glossy-old-')), file = path.join(old, 'glossy.db');
  try {
    let db = openDb(old); const p = db.projects.create({ name: 'old' }).id;
    const a = db.assets.create(p, { url: `/models/${p}/a.obj`, type: 'obj', name: 'a.obj', transform: { scale: 1, rotX: 0, rotY: 0, rotZ: 0, x: 1, y: 0, z: 0, pointSize: 0.01 } });
    db.annotations.create(p, { author: 'A', x: 0, y: 1, z: 0, audioUrl: '/audio/a.webm', durationMs: 5, consent: true, assetId: a.id }); db.chat.add(p, { role: 'visitor', text: 'hello' }); db.close();
    let raw = new DatabaseSync(file);
    raw.exec('DROP TABLE steps; ALTER TABLE assets DROP COLUMN removed_at; ALTER TABLE assets DROP COLUMN clearing_at; ALTER TABLE assets DROP COLUMN on_thing; ALTER TABLE assets DROP COLUMN relation; ALTER TABLE chat DROP COLUMN t0; ALTER TABLE chat DROP COLUMN t1');
    const tables = ['projects', 'assets', 'annotations', 'chat'], cols = Object.fromEntries(tables.map((t) => [t, raw.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name).join(', ')]));
    const rows = () => JSON.stringify(tables.map((t) => raw.prepare(`SELECT ${cols[t]} FROM ${t}`).all())), was = rows(); raw.close();
    for (let i = 0; i < 2; i++) { openDb(old).close(); raw = new DatabaseSync(file); assert.equal(rows(), was); raw.close(); }
    db = openDb(old);
    assert.deepEqual(db.steps.list(p), { steps: [], last: 0 }); assert.equal(db.assets.list(p)[0].url, a.url);
    const { step } = db.steps.change(p, a.id, { transform: { ...a.transform, x: 2 } }, { who: 'agent', request: null, knew: {} });
    assert.equal(step.n, 1); assert.equal(db.steps.undo(p, {}).step.after.pos[0], 1); db.close();
  } finally { fs.rmSync(old, { recursive: true, force: true }); }
});

test('a spoken chat message carries where the voice began and ended; times that make no sense are left out', async () => {
  const r = await room();
  const say = async (fields) => { const fd = new FormData(); fd.append('audio', new Blob([new Uint8Array(64)], { type: 'audio/webm' }), 'm.webm'); for (const [k, v] of Object.entries(fields)) fd.append(k, v); const res = await fetch(`${base}/api/projects/${r.id}/chat/audio`, { method: 'POST', body: fd }); assert.equal(res.status, 202); return res.json(); };
  const row = await say({ t0: '58000', t1: '60900' });
  assert.deepEqual([row.t0, row.t1], [58000, 60900]);
  assert.deepEqual((await r.on('GET', '/chat')).body.map((m) => [m.t0, m.t1]), [[58000, 60900]]);
  for (const f of [{}, { t0: '5' }, { t0: 'x', t1: '9' }, { t0: '9', t1: '5' }, { t0: '-1', t1: '5' }, { t0: '', t1: '5' }]) { const m = await say(f); assert.deepEqual([m.t0, m.t1], [null, null], JSON.stringify(f)); }
});

test('taking back a change from before a thing had its place leaves it the place, and its notes with it', async () => {
  const r = await room(), a = (await r.upload()).body, x = async () => (await r.assets())[0].transform.x;
  await r.patch(a.id, { visible: false });                            // step 2, before the page has fitted it
  await r.patch(a.id, { step: { on: 'table' } });                     // step 3
  await r.undo();                                                     // step 4 takes back 3, still without a place
  await r.patch(a.id, { transform: { x: 4 }, ifUnplaced: true, step: { who: 'page' } });   // step 5, the fit
  await r.note(a.id);                                                 // at x 1
  assert.equal((await r.undo({ undoes: 4 })).status, 201);            // the undo from that time: on the table again
  assert.deepEqual([await x(), (await r.assets())[0].on], [4, 'table']);
  assert.equal((await r.undo()).body.undoes, 3); assert.deepEqual([await x(), (await r.assets())[0].on], [4, null]);
  const { body } = await r.undo();                                    // the hiding
  assert.deepEqual([body.undoes, body.after.pos, body.after.visible], [2, [4, 0, 0], true]);
  assert.equal(await x(), 4);
  await r.patch(a.id, { transform: { x: 9 } });
  assert.equal((await r.notes())[0].anchor.x, 6);                     // the note went along, by 5
});

test('a plain undo passes over what was deleted for good and takes back the change before it', async () => {
  const r = await room(), a = await r.add(1), b = await r.add(5);
  await r.patch(a.id, { transform: { x: 2 } }); await r.patch(b.id, { transform: { x: 6 } }); await r.remove(b.id, undefined, '?purge=1');
  assert.equal((await r.undo()).body.undoes, 3);
  assert.equal((await r.undo()).body.undoes, 1);
  assert.equal((await r.undo()).status, 409);
});

test('a note that arrives for a removed thing is kept with it, and comes back and moves with it', async () => {
  const r = await room(), a = await r.add(1);
  await r.remove(a.id);
  const n = await r.note(a.id);
  assert.deepEqual([n.anchor.assetId, n.anchor.itemGone], [a.id, true]);
  await r.undo(); assert.equal((await r.notes())[0].anchor.itemGone, undefined);
  await r.patch(a.id, { transform: { x: 5 } }); assert.equal((await r.notes())[0].anchor.x, 5);
  // measured where the thing stood before it was moved and removed: carried to where it stood last
  await r.remove(a.id);
  const fd = new FormData(); fd.append('audio', new Blob([new Uint8Array(64)], { type: 'audio/webm' }), 'c.webm');
  for (const [k, v] of Object.entries({ x: 1, y: 2, z: 0, author: 'A', consent: 'true', assetId: a.id, assetTransforms: JSON.stringify({ [a.id]: { x: 1 } }) })) fd.append(k, v);
  assert.equal((await (await fetch(`${base}/api/projects/${r.id}/annotations`, { method: 'POST', body: fd })).json()).anchor.x, 5);
});

test('a step or a header that is nested too deep is refused with a reason, and one at the limit is kept', async () => {
  const r = await room(), deep = (n) => { let v = 1; for (let i = 0; i < n; i++) v = [v]; return v; };
  const far = `${'['.repeat(6000)}1${']'.repeat(6000)}`;       // as text: writing such a value as JSON fails here too
  for (const [at, raw] of [['/steps', `{"kind":"say","x":${far}}`], ['/steps', JSON.stringify({ kind: 'say', x: deep(64) })], ['/steps', JSON.stringify({ kind: 'say', knew: { x: deep(64) } })], ['/steps/header', `{"x":${far}}`], ['/steps/undo', `{"knew":{"x":${far}}}`]]) {
    const { status, body: b } = await r.on('POST', at, undefined, raw); assert.equal(status, 400); assert.match(b.error, /at most 64 deep/);
  }
  assert.equal((await r.on('POST', '/steps', { kind: 'say', x: deep(63) })).status, 201);
  assert.deepEqual((await r.steps())[0].x, deep(63));
  for (const q of ['after=1&after=2', 'after=', 'after=1.5', 'after=1e3', 'after=-1']) assert.equal((await r.on('GET', `/steps?${q}`)).status, 400, q);
  assert.equal((await r.on('GET', '/steps?after[x]=1')).body.steps?.length ?? 1, 1);   // refused, or read as no `after` at all
});

test('who made a step is any short lowercase word, and a program when nothing was sent', async () => {
  const r = await room();
  for (const [who, want] of [[undefined, 'agent'], [null, 'agent'], ['person', 'person'], ['page', 'page'], ['second_agent-2', 'second_agent-2']]) { await r.on('POST', '/steps', { kind: 'say', who }); assert.equal((await r.steps()).at(-1).who, want); }
  for (const who of ['', 'Person', 'two words', 'x'.repeat(21), '2nd', 5, {}]) assert.equal((await r.on('POST', '/steps', { kind: 'say', who })).status, 400, JSON.stringify(who));
});

test('a change whose step cannot be written is not stored either', () => {
  const at = fs.mkdtempSync(path.join(os.tmpdir(), 'glossy-tx-')), meta = { who: 'agent', request: null, knew: {}, on: 'shelf' };
  const db = openDb(at), p = db.projects.create({ name: 'tx' }).id, t = (x) => ({ scale: 1, rotX: 0, rotY: 0, rotZ: 0, x, y: 0, z: 0, pointSize: 0.01 });
  const a = db.steps.add(p, { url: `/models/${p}/u/a.obj`, type: 'obj', name: 'a.obj', transform: t(1) }, { ...meta, on: null }).asset;
  db.annotations.create(p, { author: 'A', x: 1, y: 1, z: 0, audioUrl: '/audio/a.webm', durationMs: 5, consent: true, assetId: a.id });
  const all = () => JSON.stringify([db.assets.list(p), db.annotations.list(p), db.steps.list(p)]), was = all();
  const other = new DatabaseSync(path.join(at, 'glossy.db'));
  other.exec("CREATE TRIGGER full BEFORE INSERT ON steps BEGIN SELECT RAISE(ABORT, 'no room for a step'); END");
  for (const change of [() => db.steps.change(p, a.id, { transform: t(2), visible: false }, meta), () => db.steps.remove(p, a.id, meta), () => db.steps.remove(p, a.id, meta, { purge: true }), () => db.steps.undo(p, {}), () => db.steps.add(p, { url: '/models/x/u/b.obj', type: 'obj', name: 'b.obj' }, meta)]) {
    assert.throws(change, /no room for a step/); assert.equal(all(), was);
  }
  other.exec('DROP TRIGGER full'); other.close();
  assert.equal(db.steps.change(p, a.id, { transform: t(2) }, meta).step.n, 2);   // the number was not used up
  db.close(); fs.rmSync(at, { recursive: true, force: true });
});

// ---- what is removed is kept for a while --------------------------------------

test('while a thing is removed neither its file nor its sidecars answer, under any spelling of the address; a file that a live one uses does', async () => {
  const r = await room(), get = (u) => fetch(`${base}${u}`).then((x) => x.status);
  const fd = new FormData(); fd.append('model', new Blob([OBJ]), 'a.obj'); fd.append('files', new Blob(['newmtl m\n']), 'a.mtl');
  const a = await (await fetch(`${base}/api/projects/${r.id}/assets`, { method: 'POST', body: fd })).json(), mtl = a.url.replace('a.obj', 'a.mtl'), b = await r.add(1);
  assert.deepEqual([await get(a.url), await get(mtl)], [200, 200]);
  await r.remove(a.id);
  for (const u of [a.url, mtl, a.url.replace('a.obj', '%61.obj'), a.url.replace('a.obj', 'A.OBJ'), a.url.replace('/a.obj', '//a.obj'), a.url.replace('a.obj', 'x%2f..%2fa.obj')]) assert.notEqual(await get(u), 200, u);
  assert.equal(await get(b.url), 200);
  await r.undo(); assert.deepEqual([await get(a.url), await get(mtl)], [200, 200]);
});

test('of a model from before uploads had folders only its own file is held back, and deleted; what lies beside it stays and answers', async () => {
  const r = await room(), at = path.join(dir, 'models', r.id), get = (f) => fetch(`${base}/models/${r.id}/${f}`).then((x) => x.status);
  fs.mkdirSync(at, { recursive: true });
  for (const f of ['one.gltf', 'one.bin', 'wood a.png', 'two.gltf']) fs.writeFileSync(path.join(at, f), f === 'one.gltf' ? '{"buffers":[{"uri":"one.bin"}],"images":[{"uri":"wood%20a.png"}]}' : '{}');
  const raw = new DatabaseSync(path.join(dir, 'glossy.db')), id = (f) => `${r.id}-${f}`;
  for (const f of ['one.gltf', 'two.gltf']) raw.prepare("INSERT INTO assets (id, project_id, url, type, name, transform, options, visible, sort, created_at) VALUES (?, ?, ?, 'gltf', ?, '{}', '{}', 1, 0, '2026-01-01T00:00:00Z')").run(id(f), r.id, `/models/${r.id}/${f}`, f);
  raw.close();
  const look = () => Promise.all(['one.gltf', 'One%2EGLTF', 'one.bin', 'wood%20a.png', 'two.gltf'].map(get));
  const [mine, , ...beside] = await look(); assert.deepEqual([mine, beside], [200, [200, 200, 200]]);   // the disk decides whether the other spelling is the same file
  await r.remove(id('one.gltf')); assert.deepEqual(await look(), [404, 404, 200, 200, 200]);
  await r.undo(); assert.equal(await get('one.gltf'), 200);
  await r.remove(id('one.gltf')); await r.on('POST', '/steps', { kind: 'end' });
  assert.deepEqual(fs.readdirSync(at).sort(), ['one.bin', 'two.gltf', 'wood a.png']);
  assert.deepEqual(await look(), [404, 404, 200, 200, 200]);
});

test('an end deletes for good what is removed, says how many, and keeps the notes; such a removal cannot be taken back', async () => {
  const r = await room(), a = await r.add(1, { name: 'gone' }), b = await r.add(2, { name: 'gone too' }), c = await r.add(3, { name: 'here' }), other = await room(), o = await other.add(1), n = await r.note(a.id);
  await r.remove(a.id); await r.remove(b.id); await other.remove(o.id);
  await r.on('POST', '/steps', { kind: 'end', cleared: 99 });
  const steps = await r.steps(), end = steps.at(-1);
  assert.deepEqual([end.cleared, end.state.map((s) => s.name)], [2, ['here']]);
  const folder = (x, p) => fs.existsSync(path.join(dir, 'models', p.id, x.url.split('/')[3]));
  assert.deepEqual([folder(a, r), folder(b, r), folder(c, r), folder(o, other)], [false, false, true, true]);   // the other project's is kept
  const kept = (await r.notes())[0];
  assert.deepEqual([kept.id, kept.anchor.assetId, kept.anchor.itemGone], [n.id, a.id, true]);
  const no = await r.undo({ undoes: steps.find((s) => s.kind === 'remove' && s.item === a.id).n });
  assert.equal(no.status, 409); assert.match(no.body.error, /deleted for good/);
  assert.equal((await r.undo()).body.item, c.id);                     // a plain one passes over them
  assert.equal((await other.undo()).status, 201);
  await other.on('POST', '/steps', { kind: 'end' }); assert.equal((await other.steps()).at(-1).cleared, 0);
});

test('what was removed a day ago is deleted for good, and not before', () => {
  const at = fs.mkdtempSync(path.join(os.tmpdir(), 'glossy-day-')), db = openDb(at), meta = { who: 'agent', request: null, knew: {} }, hour = 3_600_000;
  const p = db.projects.create({ name: 'day' }).id, make = (n) => db.steps.add(p, { url: `/models/${p}/${n}/a.obj`, type: 'obj', name: n }, meta).asset.id, a = make('u1'), b = make('u2');
  db.annotations.create(p, { author: 'A', x: 1, y: 1, z: 0, audioUrl: '/audio/a.webm', durationMs: 5, consent: true, assetId: a });
  db.steps.remove(p, a, meta);
  assert.deepEqual(db.steps.clearOld(Date.now() + 23.9 * hour), []); assert.ok(db.assets.getKept(p, a));
  assert.deepEqual(db.steps.clearOld(Date.now() + 24.1 * hour).map((x) => x.id), [a]);
  assert.equal(db.assets.getKept(p, a), undefined); assert.ok(db.assets.get(p, b));
  assert.equal(db.annotations.list(p)[0].anchor.itemGone, true);
  assert.throws(() => db.steps.undo(p, { undoes: 3 }), /deleted for good/);
  db.close(); fs.rmSync(at, { recursive: true, force: true });
});

test('a server that starts deletes the files of what was removed more than a day before', async () => {
  const at = fs.mkdtempSync(path.join(os.tmpdir(), 'glossy-start-')), db = openDb(at), meta = { who: 'agent', request: null, knew: {} }, p = db.projects.create({ name: 'start' }).id;
  const file = (u) => path.join(at, 'models', p, u, 'a.obj'), make = (u) => { fs.mkdirSync(path.dirname(file(u)), { recursive: true }); fs.writeFileSync(file(u), OBJ); const id = db.steps.add(p, { url: `/models/${p}/${u}/a.obj`, type: 'obj', name: u }, meta).asset.id; db.steps.remove(p, id, meta); return id; };
  const old = make('aaaaaaaa'); make('bbbbbbbb'); db.close();
  const raw = new DatabaseSync(path.join(at, 'glossy.db')); raw.prepare('UPDATE assets SET removed_at = ? WHERE id = ?').run(new Date(Date.now() - 25 * 3_600_000).toISOString(), old); raw.close();
  const port = await new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], { env: { ...process.env, PORT: String(port), GLOSSY_DATA: at, GLOSSY_TRANSCRIBE: 'none', NODE_ENV: 'test' }, stdio: 'ignore' });
  try {
    for (let i = 0; i < 100 && fs.existsSync(file('aaaaaaaa')); i++) await new Promise((d) => setTimeout(d, 50));
    assert.deepEqual([fs.existsSync(file('aaaaaaaa')), fs.existsSync(file('bbbbbbbb'))], [false, true]);
  } finally { child.kill(); fs.rmSync(at, { recursive: true, force: true }); }
});

test('while the files of an end are deleted, other steps are answered at once, and their messages come after that of the end', async () => {
  // On a busy machine the files may be gone before the second request is sent, and then a try shows nothing: the next one has
  // more files. A server that made the second request wait would never answer it first, whatever the number.
  let meanwhile = false;
  for (let files = 4000; !meanwhile && files <= 20000; files += 4000) {
    const r = await room(), socket = io(base, { transports: ['websocket'] }), got = [];
    try {
      await new Promise((done) => { socket.on('annotation:all', done); socket.on('connect', () => socket.emit('join', { project: r.id })); });
      const a = await r.add(1), folder = path.join(dir, 'models', r.id, a.url.split('/')[3]);
      for (let i = 0; i < files; i++) fs.writeFileSync(path.join(folder, `${i}.bin`), '');   // so that deleting it takes a while
      await r.remove(a.id);
      socket.on('step', (s) => s.n > 2 && got.push(s.kind));
      let ended = false; const end = r.on('POST', '/steps', { kind: 'end' }).then(() => { ended = true; });
      while ((await r.steps()).length < 3) await new Promise((d) => setTimeout(d, 1));
      await r.on('POST', '/steps', { kind: 'say' });
      meanwhile = !ended;
      await end;
      for (let i = 0; i < 50 && got.length < 2; i++) await new Promise((d) => setTimeout(d, 20));
      assert.deepEqual(got, ['end', 'say']);
      assert.equal(fs.existsSync(folder), false);
    } finally { socket.close(); }
  }
  assert.ok(meanwhile, 'the second step was answered while the files were being deleted');
});
