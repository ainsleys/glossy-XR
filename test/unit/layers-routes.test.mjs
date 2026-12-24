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
  const bad = [undefined, null, [], 'x', {}, { name: '' }, { name: '  ' }, { name: 5 }, { name: null }, { name: long }, { name: 'a\0b' }, { name: 'a', names: 'b' }, { name: 'a', names: [] }, { name: 'a', names: { turkish: 'b' } }, { name: 'a', names: { TR: 'b' } }, { name: 'a', names: { 'pt-br': 'b' } }, { name: 'a', names: { 'pt_BR': 'b' } }, { name: 'a', names: { 'zh-hans': 'b' } }, { name: 'a', names: { 'pt-BR-': 'b' } },
    { name: 'a', names: { tr: '' } }, { name: 'a', names: { tr: 5 } }, { name: 'a', names: { tr: long } }, { name: 'a', names: Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`a${String.fromCharCode(97 + i)}`, 'b'])) },
    { name: 'a', sort: 1.5 }, { name: 'a', sort: '1' }, { name: 'a', sort: null }, { name: 'a', sort: 1e9 + 1 }, { name: 'a', sort: Number.MAX_SAFE_INTEGER }];
  const own = { timeLayers: [5, 'soon', [], { from: { a: 1 } }, { form: '1950' }, { from: 'x'.repeat(61) }, { label: true }, { to: 'a\0' }].map((period) => ({ name: 'a', period })), perspectives: [{ name: 'a', description: 5 }, { name: 'a', description: 'x'.repeat(2001) }] };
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

test('one that is used is not deleted: 409 with the counts', async () => {
  const r = await room();
  for (const [at, key] of KINDS) {
    const id = await r.make(at, 'used'), n = (await r.note({ [key]: [id] })).body, a = (await r.upload({ [key]: [id] })).body, gone = (await r.upload({ [key]: [id] })).body;
    await r.on('DELETE', `/assets/${gone.id}`);                                   // removed and kept
    const refused = await r.on('DELETE', `${at}/${id}`);
    assert.equal(refused.status, 409); const { error, ...counts } = refused.body; assert.match(error, /in use/); assert.deepEqual(counts, { notes: 1, assets: 1, removedAssets: 1 });
    assert.equal((await r.on('GET', `${at}/${id}`)).status, 200);
    await r.on('PATCH', `/annotations/${n.id}`, { [key]: null }); await r.on('PATCH', `/assets/${a.id}`, { [key]: null });
    assert.equal((await r.on('DELETE', `${at}/${id}`)).status, 409);
    await r.on('DELETE', `/assets/${gone.id}?purge=1`);
    assert.equal((await r.on('DELETE', `${at}/${id}`)).status, 204);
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

const values = (x) => [x.timeLayers, x.perspectives];
test('a list, the empty list and null stay three values in the routes, when a thing is made and when it is changed', async () => {
  const r = await room(), l = await r.make('/time-layers', 'Morning'), l2 = await r.make('/time-layers', 'Evening'), v = await r.make('/perspectives', 'Kitchen');
  for (const [make, at] of [[r.note, '/annotations'], [r.upload, '/assets']]) {
    const read = async (id) => values((await r.on('GET', at)).body.find((x) => x.id === id));
    for (const [sent, want] of [[{}, [null, null]], [{ timeLayers: 'null', perspectives: 'null' }, [null, null]], [{ timeLayers: [], perspectives: [] }, [[], []]], [{ timeLayers: [l2, l, l2], perspectives: [v] }, [[l2, l], [v]]], [{ timeLayers: [] }, [[], null]]]) {
      const { status, body } = await make(sent);
      assert.equal(status, 201); assert.deepEqual(values(body), want, JSON.stringify(sent)); assert.deepEqual(await read(body.id), want);
    }
    const { id } = (await make()).body;
    for (const [sent, want] of [[{ timeLayers: [l] }, [[l], null]], [{ perspectives: [] }, [[l], []]], [{ timeLayers: [] }, [[], []]], [{ timeLayers: null }, [null, []]], [{ timeLayers: [l, l2], perspectives: [v] }, [[l, l2], [v]]], [{}, [[l, l2], [v]]], [{ perspectives: null }, [[l, l2], null]]]) {
      const { status, body } = await r.on('PATCH', `${at}/${id}`, sent);
      assert.equal(status, 200); assert.deepEqual(values(body), want, JSON.stringify(sent)); assert.deepEqual(await read(id), want);
    }
  }
});

test('a note that arrives with a label that cannot be used is saved without it, and the server says so', async () => {
  const r = await room(), other = await room(), l = await r.make('/time-layers', 'Morning'), foreign = await other.make('/time-layers', 'Morning');
  const many = []; for (let i = 0; i < 51; i++) many.push(await r.make('/perspectives', `${i}`));
  for (const [sent, want, said] of [
    [{ timeLayers: [l, 'gone1234'] }, [[l], null], /timeLayers: 1 of its ids left out: "gone1234"/], [{ timeLayers: [foreign] }, [null, null], new RegExp(`left out: "${foreign}"`)],   // null and not []: nobody said "always"
    [{ timeLayers: '{oops', perspectives: '5' }, [null, null], /perspectives: it is no list of ids/], [{ timeLayers: [5, null, [l]] }, [null, null], /3 of its ids left out/], [{ perspectives: many }, [null, many.slice(0, 50)], /perspectives: 1 of its ids left out/],
  ]) {
    logged = '';
    const { status, body } = await r.note(sent);
    assert.equal(status, 201); assert.deepEqual(values(body), want); assert.ok(fs.existsSync(path.join(dir, body.audioUrl)));
    for (let i = 0; i < 20 && !said.test(logged); i++) await new Promise((d) => setTimeout(d, 25));
    assert.match(logged, said);
  }
});

test('a list that is nested thousands deep costs a note nothing and gives a change a plain refusal', async () => {
  const r = await room(), deep = '['.repeat(20000) + ']'.repeat(20000), made = await r.note({ timeLayers: deep });
  assert.equal(made.status, 201); assert.deepEqual(values(made.body), [null, null]);
  assert.equal((await r.upload({ timeLayers: deep })).status, 400); assert.equal((await r.on('PATCH', `/annotations/${made.body.id}`, { timeLayers: deep })).status, 400);
});

test('an asset that arrives, and any change, with a label that cannot be used is refused, and nothing is stored', async () => {
  const r = await room(), l = await r.make('/time-layers', 'Morning'), n = (await r.note({ timeLayers: [l] })).body, a = (await r.upload({ timeLayers: [l] })).body;
  const many = []; for (let i = 0; i < 51; i++) many.push(await r.make('/perspectives', `${i}`));
  const folders = () => fs.readdirSync(path.join(dir, 'models', r.id)).length, was = folders();
  for (const bad of [{ timeLayers: [l, 'gone1234'] }, { perspectives: [l] }, { timeLayers: '{oops' }, { timeLayers: '5' }, { timeLayers: { 0: l } }, { timeLayers: [5] }, { timeLayers: [null] }, { perspectives: many }]) {
    const said = JSON.stringify(bad).slice(0, 60), up = await r.upload(bad);
    assert.equal(up.status, 400, said); assert.match(up.body.error, /timeLayers|perspectives/);
    for (const at of [`/annotations/${n.id}`, `/assets/${a.id}`]) assert.equal((await r.on('PATCH', at, { ...bad, period: { from: '1900' }, name: 'changed' })).status, 400, `${at} ${said}`);
  }
  for (let i = 0; i < 40 && folders() > was; i++) await new Promise((d) => setTimeout(d, 50));   // the folder of a refused upload goes just after the answer
  assert.equal(folders(), was);
  const [note] = await r.notes(), assets = await r.assets();
  assert.deepEqual([values(note), note.period, assets.length, values(assets[0]), assets[0].name], [[[l], null], null, 1, [[l], null], 'a.obj']);
  assert.equal((await r.on('PATCH', `/assets/${a.id}`, { perspectives: many.slice(1) })).status, 200);
});

test('a note tells when it last changed: nothing at first, then with each change of it, and not with a request that changes nothing', async () => {
  const r = await room(), l = await r.make('/time-layers', 'Morning'), a = (await r.upload()).body, n = (await r.note({ assetId: a.id })).body, still = (await r.note()).body, reply = (await r.note({ parent: still.id })).body;
  assert.equal(n.updatedAt, null);
  const at = async (id = n.id) => (await r.notes()).find((x) => x.id === id).updatedAt;
  let last = '';
  const moves = async (what, fn) => { await new Promise((d) => setTimeout(d, 5)); const before = new Date().toISOString(); await fn(); const now = await at(); assert.ok(now >= before && now > last, `${what}: ${last} then ${now}`); last = now; };
  const patch = (body) => r.on('PATCH', `/annotations/${n.id}`, body);
  for (const body of [{ layer: 'draft' }, { period: { from: '1950' } }, { consent: false }, { links: [{ url: 'https://example.org/' }] }, { language: 'tr' }, { timeLayers: [l] }, { timeLayers: [] }, { timeLayers: null }, { perspectives: [] }]) await moves(JSON.stringify(body), () => patch(body));
  await moves('its model moves', () => r.on('PATCH', `/assets/${a.id}`, { transform: { x: 3 } }));
  await moves('that move is taken back', () => r.on('POST', '/steps/undo', {}));
  for (const body of [{}, { layer: 'draft' }, { period: { from: '1950' } }, { consent: false }, { language: 'tr' }, { perspectives: [] }]) { await patch(body); assert.equal(await at(), last, JSON.stringify(body)); }
  assert.equal(await at(still.id), null); assert.equal(await at(reply.id), null);
  await r.on('DELETE', `/annotations/${still.id}`); assert.ok(await at(reply.id));   // it is no reply any more
});

test('a photograph is tied to its note at the upload or later, loses the tie when the note is erased, and pages hear of it', async () => {
  const r = await room(), n = (await r.note()).body, other = (await r.note()).body, foreign = (await (await room()).note()).body, tie = async (id) => (await r.assets()).find((a) => a.id === id).noteId;
  const a = (await r.upload({ noteId: n.id })).body, b = (await r.upload()).body, c = (await r.upload({ noteId: other.id })).body, kept = (await r.upload({ noteId: n.id })).body;
  assert.deepEqual([a.noteId, b.noteId, await tie(a.id), await tie(b.id)], [n.id, null, n.id, null]);
  assert.equal((await r.on('PATCH', `/assets/${b.id}`, { noteId: n.id })).body.noteId, n.id); await r.on('PATCH', `/assets/${b.id}`, { name: 'b' }); assert.equal(await tie(b.id), n.id);
  assert.equal((await r.on('PATCH', `/assets/${b.id}`, { noteId: null })).body.noteId, null); await r.on('PATCH', `/assets/${b.id}`, { noteId: n.id });
  for (const bad of ['gone', foreign.id, 5, [n.id], '']) assert.equal((await r.on('PATCH', `/assets/${b.id}`, { noteId: bad })).status, 400, JSON.stringify(bad));
  assert.equal((await r.upload({ noteId: 'gone' })).status, 400); assert.equal((await r.assets()).length, 4);
  for (const none of ['', 'null']) { const made = (await r.upload({ noteId: none })); assert.deepEqual([made.status, made.body.noteId], [201, null]); await r.on('DELETE', `/assets/${made.body.id}?purge=1`); }
  await r.on('DELETE', `/assets/${kept.id}`);
  const socket = io(base, { transports: ['websocket'] }), got = [];
  try {
    await new Promise((done) => { socket.on('annotation:all', done); socket.on('connect', () => socket.emit('join', { project: r.id })); });
    socket.on('project:updated', (p) => p.id === r.id && got.push(p.assets.map((x) => x.noteId)));
    assert.equal((await r.on('DELETE', `/annotations/${n.id}`)).status, 204);
    for (let i = 0; i < 50 && !got.length; i++) await new Promise((d) => setTimeout(d, 50));
    assert.deepEqual(got, [[null, null, other.id]]);
  } finally { socket.close(); }
  assert.deepEqual([await tie(a.id), await tie(b.id), await tie(c.id)], [null, null, other.id]);
  await r.on('POST', '/steps/undo', {}); assert.equal(await tie(kept.id), null);        // it comes back, and its note does not
});

test('the reduced exports leave out an asset of a withdrawn note, and do not name that note where another note keeps the asset', async () => {
  const r = await room(), n = (await r.note()).body, stays = (await r.note()).body, shared = (await r.upload({ noteId: n.id })).body; await r.upload({ noteId: stays.id }); await r.upload({ noteId: n.id });
  await r.on('PATCH', `/annotations/${stays.id}`, { links: [{ kind: 'url', asset: shared.id, url: shared.url }] });
  await r.on('PATCH', `/annotations/${n.id}`, { consent: false });
  const ties = async (query) => (await r.on('GET', `/export${query}`)).body.project.assets.map((a) => a.noteId);
  assert.deepEqual([await ties(''), await ties('?voice=0'), await ties('?voice=0&movement=0')], [[n.id, stays.id, n.id], [null, stays.id], [null, stays.id]]);
});

test('the length of a new note is kept in whole milliseconds, and one that makes no sense is null', async () => {
  const r = await room();
  for (const [sent, want] of [['1234.5', 1235], ['900', 900], ['', null], ['soon', null], ['-5', null], ['1e999', null], ['0', null]]) assert.equal((await r.note({ durationMs: sent })).body.durationMs, want, sent);
});

test('a name may be given by script and region, a period by numbers, and a layer after the last possible one can be sent back as it is', async () => {
  const r = await room(), names = { tr: 'Sabah', 'zh-Hans': 'x', 'pt-BR': 'Manh\u00e3', 'es-419': 'y', 'zh-Hant-TW': 'z' };
  assert.deepEqual((await r.on('POST', '/time-layers', { name: 'Morning', names, period: { from: 1950, to: '1960', label: null } })).body.names, names);
  assert.deepEqual((await r.on('GET', '/time-layers')).body[0].period, { from: '1950', to: '1960' });
  await r.make('/time-layers', 'last', { sort: 1e9 }); const after = (await r.on('POST', '/time-layers', { name: 'after' })).body;
  assert.equal(after.sort, 1e9); assert.equal((await r.on('PATCH', `/time-layers/${after.id}`, after)).status, 200); assert.deepEqual((await r.on('GET', '/time-layers')).body.map((g) => g.name), ['Morning', 'last', 'after']);
});
