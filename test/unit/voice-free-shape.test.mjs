// node --test: the forms without the voice and without movement (server/voice-free.js) keep the shape of the full file, and
// nothing goes out unread. Each project here holds one kind of trouble: authors named like a key or a number, names in other
// spellings, data of a program in shapes that nobody expects, notes that were withdrawn or erased.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createVoiceFree } from '../../server/voice-free.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OBJ = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n';
const FREE = 'voice=0', STILL = 'voice=0&movement=0';
let dir, server, base;
before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glossy-voice-free-shape-'));
  const port = await new Promise((resolve, reject) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }).on('error', reject); });
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], { env: { ...process.env, PORT: String(port), GLOSSY_DATA: dir, GLOSSY_TRANSCRIBE: 'none', NODE_ENV: 'test' }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 100 && !up && server.exitCode === null; i++) { up = await fetch(`${base}/api/health`).then((r) => r.ok, () => false); if (!up) await new Promise((r) => setTimeout(r, 100)); }
  assert.ok(up, 'the server answers');
});
after(() => { server?.kill(); if (dir) fs.rmSync(dir, { recursive: true, force: true }); });

/** A fresh project and what a page or a program can do with it. */
async function room(name = 'room') {
  const send = async (method, at, body) => {
    const form = body instanceof FormData, res = await fetch(`${base}/api/projects${at}`, { method, headers: body && !form ? { 'content-type': 'application/json' } : {}, body: form ? body : body && JSON.stringify(body) });
    const text = await res.text(); assert.ok(res.ok, `${method} ${at}: ${res.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
  const id = (await send('POST', '', { name })).id, on = (method, at, body) => send(method, `/${id}${at}`, body);
  const fields = (o) => { const fd = new FormData(); for (const [k, v] of Object.entries(o)) if (v[0] instanceof Blob) fd.append(k, v[0], v[1]); else fd.append(k, typeof v === 'string' ? v : JSON.stringify(v)); return fd; };
  const text = async (at, query) => { const r = await fetch(`${base}/api/projects/${id}${at}${query ? (at.includes('?') ? '&' : '?') + query : ''}`); assert.equal(r.status, 200, `${at} ${query}`); return r.text(); };
  return {
    id, on, text,
    get: async (at, query) => { const t = await text(at, query); return /jsonl|ndjson|labels|\/traces\//.test(at) ? t.split('\n').filter(Boolean).map((l) => JSON.parse(l)) : JSON.parse(t); },
    note: (author, more = {}) => on('POST', '/annotations', fields({ audio: [new Blob([new Uint8Array(64)], { type: 'audio/webm' }), 'c.webm'], author, x: '1.5', y: '2.5', z: '3.5', consent: 'true', durationMs: '1200', ...more })),
    asset: (file, more = {}, body = OBJ) => on('POST', '/assets', fields({ model: [new Blob([body]), file], transform: { x: 1, y: 2, z: 3 }, ...more })),
    log: (session, events) => on('POST', '/events', { session, events: events.map(([kind, data], i) => ({ t: 1000 + i, at: '2030-01-01T08:00:00.000Z', kind, data })) }),
    remarks: (session, remarks, more = {}) => on('POST', '/proposals', { schema: 'glossy-xr/proposals/0', project: id, session, audio: { file: `${session}-0.webm`, t0: 0 }, ...more, remarks: remarks.map((r) => ({ t0: 1000, t1: 2000, text: 'a remark', ...r, proposal: { kind: 'note', keep: true, object: 'lamp', ...r.proposal } })) }),
  };
}
const FILES = ['/export', '/export?format=edm', '/events', '/events?format=ndjson', '/sessions', '/steps', '/steps.jsonl', '/chat', '/proposals/labels', '/traces', '/traces/s1'];
const kindOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'list' : typeof v);

/**
 * Walks a reduced value beside the full one. A key may only be missing when `may` names it; every key that is there was
 * there, with a value of the same kind; numbers and yes-or-no values are the same. Lists of things with an id (or a number
 * `n`) are laid side by side by it. Returns what differs, as readable lines.
 */
function differs(full, less, may, at = '$', out = []) {
  if (kindOf(full) !== kindOf(less)) { out.push(`${at}: ${kindOf(full)} became ${kindOf(less)}`); return out; }
  if (['number', 'boolean'].includes(kindOf(full))) { if (full !== less) out.push(`${at}: ${full} became ${less}`); return out; }
  if (kindOf(full) === 'list') {
    const key = ['id', '@id', 'n', 'remark'].find((k) => full.length && full.every((v) => v && typeof v === 'object' && k in v));
    if (key && full.length !== less.length) full = less.map((l) => full.find((f) => f[key] === l[key]));
    if (full.length !== less.length) out.push(`${at}: ${full.length} became ${less.length}`); else less.forEach((v, i) => differs(full[i], v, may, `${at}[${key ? less[i][key] : i}]`, out));
    return out;
  }
  if (kindOf(full) === 'object') {
    for (const k of Object.keys(less)) if (!Object.hasOwn(full, k)) out.push(`${at}.${k}: is new`); else differs(full[k], less[k], may, `${at}.${k}`, out);
    for (const k of Object.keys(full)) if (!Object.hasOwn(less, k) && !may.includes(k)) out.push(`${at}.${k}: is gone`);
  }
  return out;
}

const SHORT = ['x', 't', 'n', 'id', 'true', 'null', '1', 'Ann', 'Ann Bee', 'pos', String(new Date().getFullYear()), 'edited'];   // names that are also a key, a number, a part of a time or of another name
test('a name can never change a key, a number or the shape of a file', async () => {
  const r = await room();
  const hands = { joints: ['wrist'], rate: 20, frames: [{ t: 0, l: [1, 1, 1], r: null }, { t: 50, l: null, r: null }, { t: 100, l: [1, 1, 1], r: null }] }, notes = [];
  const lamp = await r.asset('lamp 1.obj', { name: 'x lamp', step: { request: 'r1', on: 'id', relation: 'n', knew: { x: 1, t: 2, id: 'a1', near: ['x'], pos: [1, 2] } } });
  for (const name of SHORT) notes.push(await r.note(name, { objectId: `${name} chair`, assetId: lamp.id, stage: `${name} stage`, period: { from: '1950', label: `${name} years` }, pose: [{ t: 0, p: [1, 2, 3], q: [0, 0, 0, 1] }], hands, prompt: 'x or t?', levels: { mean: 0.1, peak: 0.2, floor: 0 }, parent: notes[0]?.id ?? '' }));
  await r.on('PATCH', `/annotations/${notes[1].id}`, { links: [{ kind: 'image', asset: 'none', url: 'https://example.org/x.png', title: 't' }] });
  await r.on('PATCH', '', { script: { questions: [{ id: 'x', text: 'what is x?', tr: 'x ne?', n: 4 }], id: 'x', t: 3 } });
  await r.on('PATCH', `/assets/${lamp.id}`, { transform: { x: 4, y: 2, z: 3, rotY: 90 }, step: { who: 'person', knew: { n: 1 } } });
  await r.log('s1', [['session:start', { ua: 'x 1', visitor: false, viewport: [100, 200], href: '/?id=x&t=1' }], ['record:saved', { id: notes[0].id, durationMs: 1200, objectId: 'x' }], ['stats', { presenting: true, fps: 72, x: 1, hands: { l: { seen: 1, of: 2 } } }], ['error', { message: 'null is 1' }], ['move', { kind: 'step', by: 1, dir: [1, 0] }]]);
  await r.on('POST', '/steps/header', { session: 's1', clock: 'page', t: 1, id: 'x' });
  await r.on('POST', '/steps', { kind: 'heard', who: 'person', t: 5, text: 'x', n1: 3, knew: { true: true, null: null, 1: 2 } }); await r.on('POST', '/steps', { kind: 'end' });
  await r.on('POST', '/chat', { text: 'x', session: 's1' });
  await r.on('POST', '/traces', { session: 's1', frames: [{ t: 1, head: [0, 1.6, 0, 0, 0, 0, 1], rig: [0, 0, 0, 0], l: null, r: Array(75).fill(0.5), lray: null, rray: [0, 0, 0, 1, 0, 0], push: 0 }] });
  await r.remarks('s1', SHORT.map((name, i) => ({ id: `${name}-${i}`, words: [{ w: name, t: 1, t1: 2 }], x: 1, n: name, proposal: { ranked: ['x', 'lamp'] } })), { made_by: { pipeline: '1', cut: 'x', t: 1 } });
  for (const p of await r.get('/proposals')) await r.on('PATCH', `/proposals/${encodeURIComponent(p.id)}`, { action: 'edit', rev: p.rev, text: 'other words', by: SHORT[3], seconds: 1 });

  const SOUND = ['audio', 'audioUrl', 'levels', 'level', 'clip'], EDM = ['edm:isShownBy'];
  const MOVEMENT = ['pose', 'poseSource', 'hands', 'knew', 'glossy:gesture', 'x', 't', 'n', 'n1', 'dir', 'clock', 'id'];   // `x`, `t`, `n` and `id` only where they are a program's own: the places are compared below
  for (const file of FILES) for (const query of [FREE, STILL]) {
    if (file.startsWith('/traces') && query === STILL) continue;
    let full = await r.get(file), less = await r.get(file, query);
    if (/ndjson|labels/.test(file)) { assert.ok(less[0].form); less = less.slice(1); }                 // the head has a line of its own
    else if (Array.isArray(full) && !Array.isArray(less)) less = less[{ '/events': 'events', '/sessions': 'sessions', '/chat': 'messages' }[file]];
    if (file.includes('edm')) {
      const drop = ['dcterms:provenance', 'glossy:form'], strip = (n) => Object.fromEntries(Object.entries(n).filter(([k]) => !drop.includes(k)));
      full = full['@graph'].filter((n) => !n['ebucore:duration']).map(strip); less = less['@graph'].map(strip); assert.equal(less.length, full.length);
    }
    if (file === '/steps.jsonl') { assert.equal(less[0].form.length > 0, true); delete less[0].form; }
    for (const k of ['form', 'schema', 'exportedAt', 'withheldForConsent', 'proposalsWithheld']) if (!Array.isArray(less) && !(k in full)) delete less[k]; else if (!Array.isArray(less)) { delete less[k]; delete full[k]; }
    if (!Array.isArray(less) && typeof less.project === 'string') delete less.project;
    // the codes stand in ids that a program chose; the lists are in the same order, so they are laid side by side by place
    const idless = (v) => (Array.isArray(v) ? v.map(idless) : v && typeof v === 'object' && !v['@id'] ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, idless(x)])) : v);
    if (query === STILL && /events/.test(file)) full = full.filter((e) => e.kind !== 'move');
    assert.deepEqual(differs(idless(full), idless(less), [...SOUND, ...EDM, ...(query === STILL ? MOVEMENT : [])]), [], `${file} ${query}`);
  }
  // the places, keys and numbers in full, at both levels
  for (const query of [FREE, STILL]) {
    const doc = await r.get('/export', query), was = await r.get('/export');
    assert.deepEqual(doc.contributions.map((c) => c.attribution), SHORT.map((_n, i) => `P${i + 1}`));
    assert.deepEqual(doc.contributions.map(({ anchor: { objectId, ...a } }) => a), was.contributions.map(({ anchor: { objectId, ...a } }) => a));
    assert.deepEqual(doc.contributions.map((c) => c.id), notes.map((n) => n.id)); assert.deepEqual(doc.contributions.map((c) => c.timestamp), was.contributions.map((c) => c.timestamp));
    assert.equal(doc.contributions[0].anchor.objectId, 'P1 chair'); assert.equal(doc.contributions[8].anchor.objectId, 'P9 chair'); assert.equal(doc.contributions[7].anchor.objectId, 'P8 chair');
    assert.deepEqual(doc.project.assets[0].transform, was.project.assets[0].transform); assert.equal(doc.project.script.questions[0].text, 'what is x?'); assert.equal(doc.project.script.questions[0].tr, 'x ne?');
    assert.deepEqual(doc.proposals.map((p) => [p.t0, p.review.at, p.kind, p.proposal.kind]), was.proposals.map((p) => [p.t0, p.review.at, p.kind, p.proposal.kind]));
    assert.deepEqual(doc.proposals.map((p) => p.state), SHORT.map(() => 'edited'));
    const anchors = (g) => g['@graph'].filter((n) => n['glossy:anchor']).map((n) => { const { objectId, ...a } = n['glossy:anchor']; return a; });
    assert.deepEqual(anchors(await r.get('/export?format=edm', query)), anchors(await r.get('/export?format=edm')));
    const steps = (await r.get('/steps', query)).steps, before = (await r.get('/steps')).steps, bare = ({ n, t, at, kind, who, item, before, after }) => ({ n, t, at, kind, who, item, pos: [before?.pos, after?.pos, after?.rot, after?.scale] });
    assert.deepEqual(steps.map(bare), before.map(bare));
  }
});

test('a log line keeps every key that its kind is described with, but for those named here', async () => {
  // Every key of the line in the list at the top of client/src/session-log.js: one that is added there fails here until it is in a line below.
  const lines = {
    'model:load': { asset: 'a1', type: 'obj', fetch: 1, parse: 2, index: 3, prepare: 95, draw: 4, total: 105, gap: 6, bytes: 7, vertices: 8, triangles: 9, meshes: 1, textures: 2, texture_max: 1024 },
    'record:blocked': { reason: 'still stopping', via: 'pinch', error: 'none', held: true },
    'record:late-start': { source: 'pinch', waitedMs: 180 },
    'log:lost': { events: 100, error: 'HTTP 503' },
  }, gone = { 'record:late-start': ['waitedMs'] };                 // without movement: how long a hand held on
  const told = fs.readFileSync(path.join(ROOT, 'client/src/session-log.js'), 'utf8').split('\n');
  for (const [kind, data] of Object.entries(lines)) {
    const keys = told.find((l) => l.startsWith(`//   ${kind} `)).match(/\{([^}]*)\}/)[1].replace(/'[^']*'/g, '').split(',').map((k) => /\w+/.exec(k)[0]);
    assert.deepEqual(Object.keys(data).sort(), keys.sort(), `${kind}: the keys in client/src/session-log.js`);
  }
  const r = await room(); await r.log('s1', Object.entries(lines));
  for (const query of [FREE, STILL]) {
    const { events } = await r.get('/events', query);
    assert.deepEqual(events.map((e) => [e.kind, e.data]), Object.entries(lines).map(([kind, data]) => [kind, Object.fromEntries(Object.entries(data).filter(([k]) => query === FREE || !gone[kind]?.includes(k)))]), query);
  }
});

test('what a proposal is about is stored whole; without the voice the speaker\'s words stay as words and the pipeline\'s own texts lose names, and without movement its points and those texts go', async () => {
  const r = await room(), who = 'Kwibert Zaal'; await r.note(who);
  const about = { object: 'lamp', objects: ['lamp', 'rug'], main_told: true, points: [{ on: 'lamp', at: [6.1237, 0.5, -2] }, { on: 'rug', at: [1, 0, -2] }], part: `the side of ${who}`, absent: `the chair of ${who}`, why: `${who} looked at the lamp`, guess: `whether ${who} meant the rug`, carries_on: `${who}-1` };
  await r.note('Bo');                                                         // two letters: an id keeps them, a text does not
  await r.remarks('s1', [{ id: `${who}-1` }, { id: 'r2', proposal: about }, { id: 'Bo-3' }, { id: 'r4', proposal: { carries_on: 'Bo-3' } }]);
  const full = { kind: 'note', keep: true, ...about }, of = (doc) => doc.find((p) => p.id === 'r2').proposal;
  assert.deepEqual(of(await r.get('/proposals')), full);
  assert.deepEqual(of((await r.get('/export')).proposals), full);
  const free = (await r.get('/export', FREE)).proposals, still = (await r.get('/export', STILL)).proposals;
  assert.deepEqual(of(free), { ...full, why: 'P1 looked at the lamp', guess: 'whether P1 meant the rug', carries_on: 'P1-1' });
  for (const list of [free, still]) for (const p of list.filter((x) => x.proposal.carries_on)) assert.ok(list.some((x) => x.id === p.proposal.carries_on), p.id);   // it still points at the remark
  const { points, why, guess, ...stays } = full;
  assert.deepEqual(of(still), { ...stays, carries_on: 'P1-1' });
});

test('an id and what points to it stay whole, also for an author who is called like one', async () => {
  const r = await room(), chair = await r.asset('chair.obj'), note = await r.note('Ann Bee'), blocks = [chair.id, chair.url.split('/')[3], r.id, ...note.id.split('-')], sid = 'fade1234';
  for (const name of [...blocks, sid]) await r.note(name);
  await r.on('PATCH', `/annotations/${note.id}`, { links: [{ kind: 'document', asset: chair.id, url: chair.url, title: 'chair' }, { kind: 'url', url: `/?project=${r.id}&focus=${note.id}` }] });
  await r.on('PATCH', `/assets/${chair.id}`, { transform: { x: 3 }, step: { knew: { note: note.id, near: [chair.id] } } });
  await r.log(sid, [['session:start', { ua: 'b', href: `/?project=${r.id}` }], ['record:saved', { id: note.id, durationMs: 1 }], ['play:start', { id: note.id }], ['model:load', { asset: chair.id, type: 'obj' }], ['error', { message: `lost ${note.id}` }]]);
  await r.remarks(sid, [{ id: `${sid}-1` }]); await r.on('POST', '/steps/header', { session: sid }); await r.on('POST', '/chat', { text: 'x', session: sid });
  for (const query of [FREE, STILL]) {
    const doc = await r.get('/export', query), { events } = await r.get('/events', query), { steps } = await r.get('/steps', query);
    assert.deepEqual(doc.contributions[0].links.map((l) => [l.asset, l.url]), [[chair.id, chair.url], [undefined, `/?project=${r.id}&focus=${note.id}`]]); assert.equal(doc.project.assets[0].url, chair.url);
    assert.deepEqual(events.map((e) => [e.session, e.data.id ?? e.data.asset ?? e.data.message ?? e.data.href]), [[sid, `/?project=${r.id}`], [sid, note.id], [sid, note.id], [sid, chair.id], [sid, `lost ${note.id}`]]);
    assert.deepEqual(steps.map((s) => s.item), [chair.id, chair.id]); if (query === FREE) assert.deepEqual(steps[1].knew, { note: note.id, near: [chair.id] });
    assert.deepEqual([doc.proposals[0].id, doc.proposals[0].session, (await r.get('/chat', query)).messages[0].session, (await r.get('/steps.jsonl', query))[0].session], [`${sid}-1`, sid, sid, sid]);
    assert.deepEqual(doc.contributions.map((c) => c.attribution), [...blocks, sid].reduce((l, _n, i) => [...l, `P${i + 2}`], ['P1']));
  }
  await r.on('PATCH', `/annotations/${note.id}`, { stage: `${blocks[4]} stage` }); assert.equal((await r.get('/export', FREE)).contributions[0].stage, 'P6 stage');   // outside an id the name still goes
});

test('a known name goes in every spelling: letters taken apart, any letter case, a file name read in another encoding', async () => {
  const r = await room(), people = ['Åsa Törnö', 'Işıl Çağlar', 'İnci Özgüş', 'Weiß', 'Zoë'];
  const spelt = (n) => [n, n.normalize('NFD'), n.toUpperCase(), n.toLowerCase(), n.toLocaleUpperCase('tr'), n.toLocaleLowerCase('tr'), n.toLocaleUpperCase('tr').normalize('NFD')];
  await r.log('s1', people.flatMap((n) => spelt(n).map((s) => ['error', { message: `of ${s}, and ${s}'s` }])));
  for (const n of people) {
    await r.note(n, { stage: `of ${n}`.normalize('NFD') });
    for (const file of [`rug ${n}.obj`, `rug ${n} 2.obj`, `rug ${n.normalize('NFD')}.obj`, `rug ${n.toLocaleUpperCase('tr')}.obj`]) await r.asset(file);
    await r.asset(`film ${n}.webm`, {}, 'x');
  }
  await r.note('IŞIL ÇAĞLAR'); await r.note('inci özgüş');                     // the same people again
  const plain = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').replace(/[Iıİ]/g, 'i').replace(/ß/g, 'ss').toLowerCase();
  const parts = [...new Set(people.flatMap((n) => plain(n).split(' ')))];
  for (const query of [FREE, STILL]) {
    const doc = await r.get('/export', query);
    assert.deepEqual(doc.contributions.map((c) => c.attribution), ['P1', 'P2', 'P3', 'P4', 'P5', 'P2', 'P3']);
    assert.deepEqual(doc.contributions.slice(0, 5).map((c) => c.stage), ['of P1', 'of P2', 'of P3', 'of P4', 'of P5']);
    assert.deepEqual(doc.project.assets.map((a) => a.name), people.flatMap((_n, i) => [`rug P${i + 1}.obj`, `rug P${i + 1} 2.obj`, `rug P${i + 1}.obj`, `rug P${i + 1}.obj`, `film P${i + 1}.webm`]));
    for (const a of doc.project.assets) assert.match(a.url, new RegExp(`^/models/${r.id}/${a.id}\\.(obj|webm)$`));      // each file name held a name
    for (const file of ['/export', '/export?format=edm', '/steps', '/events']) {
      const text = await r.text(file, query);
      for (const form of [text, Buffer.from(text, 'latin1').toString('utf8'), text.replace(/[\w%.-]*%[0-9a-f]{2}[\w%.-]*/gi, (m) => { try { return decodeURIComponent(m); } catch { return m; } })]) assert.deepEqual(parts.filter((p) => plain(form).includes(p)), [], `${file} ${query}`);
    }
  }
  const { events } = await r.get('/events', FREE); assert.deepEqual([...new Set(events.map((e) => e.data.message))], people.map((_n, i) => `of P${i + 1}, and P${i + 1}'s`));
});

test('nothing goes out unread: options, lists where an object belongs, and values below a listed key', async () => {
  const r = await room(), who = 'Kwibert Zaal', MARK = 6.1237, note = await r.note(who), a = await r.asset('chair.obj');
  await r.on('PATCH', `/assets/${a.id}`, { options: { mode: 'sphere', note: `made by ${who}`, audio: '/audio/optrecording.webm', level: 0.829, gaze: [MARK] } });
  await r.log('s1', [['session:start', { ua: 'b', viewport: { head: [MARK] }, started: `${who}`, form: 'full' }], ['stats', [[MARK]]], ['setting', [MARK, who]], ['stats', { fps: [MARK] }], ['record:end', MARK], ['error', `by ${who}`], [who, { x: MARK }]]);
  await r.on('POST', '/steps', { kind: 'heard', before: { pos: { head: [MARK] }, on: { gaze: MARK }, visible: [MARK] }, after: { pos: [MARK, 1], rot: [1, 2, MARK, 4] }, state: [{ pos: { head: MARK } }, [MARK], MARK], text: { ray: MARK }, closes: [MARK] });
  await r.on('POST', '/steps', { kind: 'say', after: { name: 'somebody', pos: [MARK, 1, 2] } });          // a place, but whose
  await r.on('POST', '/steps', { kind: who, knew: { type: who, state: '/audio/typed.webm', kind: who, action: '/audio/typed.webm', [who]: 1, text: 'see /audio/typed.webm' } });
  await r.remarks('s1', [{ id: 'r1', words: [{ w: 'a', t: 1, t1: { ray: [MARK] } }], blind: true }], { made_by: [{ ray: [MARK], by: who }] });
  await r.on('PATCH', '', { script: { questions: [{ id: 'q1', text: 'What was here?', askedBy: who, at: { ray: MARK } }], notes: [{ ray: MARK }] } });
  await r.on('POST', '/traces', { session: 's1', frames: [{ t: 1, head: [0, 1, 2, 0, 0, 0, 1], who, audio: '/audio/typed.webm', rig: who }, [who]] });
  for (const query of [FREE, STILL]) for (const file of FILES) {
    if (query === STILL && file.startsWith('/traces')) continue;
    if (file === '/steps.jsonl') continue;                                      // no header here
    const text = await r.text(file, query);
    assert.ok(!/kwibert|optrecording|typed|\.webm|(?<!\d)0\.829/i.test(text), `${file} ${query}: ${text}`);
    if (query === STILL) assert.ok(!text.includes(String(MARK)), `${file} has the marked movement: ${text}`);
  }
  for (const query of [FREE, STILL]) assert.deepEqual((await r.get('/export', query)).project.assets[0].options, { mode: 'sphere' });
  const { events } = await r.get('/events', STILL); assert.deepEqual(events.map((e) => e.data), [{ ua: 'b' }, null, null, {}, null, null]);
  const { steps } = await r.get('/steps', STILL), mine = steps.find((s) => s.kind === 'heard'); assert.deepEqual([mine.before, mine.after, mine.state], [null, null, [{}, null, null]]);
  const doc = await r.get('/export', STILL); assert.deepEqual([doc.proposals[0].words, doc.proposals[0].madeBy], [[{ w: 'a', t: 1 }], null]);
  assert.equal((await r.get('/sessions', FREE)).sessions[0].started, '2030-01-01T08:00:00.000Z');   // what the server says of a session stands
  assert.equal(doc.contributions[0].id, note.id); assert.deepEqual(doc.project.script.questions, [{ id: 'q1', text: 'What was here?', askedBy: 'P1' }]);
});

test('without movement a place in a step is the room\'s own, whatever kind of step it stands in and wherever in it', async () => {
  const r = await room(), M = [6.1237, 7.2348, 8.3459], chair = await r.asset('chair.obj');
  await r.on('PATCH', `/assets/${chair.id}`, { transform: { x: 4, y: 5, z: 6, rotY: 30, scale: 2 } });
  const marked = { name: 'chair.obj', pos: M, rot: M, scale: M[0], visible: true }, bare = { name: 'chair.obj', visible: true }, real = { name: 'chair.obj', on: null, relation: null, pos: [4, 5, 6], rot: [0, 30, 0], scale: 2, visible: true };
  const kinds = ['heard', 'say', 'ask', 'confirm', 'end', 'a-kind-of-its-own'];
  for (const kind of kinds) await r.on('POST', '/steps', { kind, before: marked, after: marked, state: [marked, { ...marked, pos: [4, 5, 6] }, { ...real, gaze: M, height: M[0] }] });
  await r.on('POST', '/steps', { kind: 'end' });
  const steps = (await r.get('/steps', STILL)).steps, mine = steps.slice(2, -1);
  assert.deepEqual(mine.map((s) => [s.kind, s.before, s.after, s.state]), kinds.map((kind) => [kind, null, null, [bare, bare, real]]));
  const own = { ...real, timeLayers: null, perspectives: null };                   // what the server writes has both lists
  assert.deepEqual(steps.at(-1).state, [own]); assert.deepEqual(steps[1].after, own);
  assert.ok(!M.some((n) => JSON.stringify(steps).includes(String(n))));
  assert.deepEqual((await r.get('/steps', FREE)).steps[2].before, marked);       // with movement a program's word stays
});

test('the place of a withdrawn note\'s photograph stays out after the photograph was deleted for good', async () => {
  const r = await room(), note = await r.note('Wil Drawn');
  const photo = await r.asset('attic.png', { mode: 'plane', transform: { x: 77.125, y: 1, z: 1 } }, 'x'), shelf = await r.asset('shelf.png', { mode: 'plane', transform: { x: 5, y: 1, z: 1 } }, 'x');
  await r.on('PATCH', `/annotations/${note.id}`, { links: [{ kind: 'image', asset: photo.id, url: photo.url, title: 'attic.png' }] });
  for (const name of ['attic.png (Wil Drawn)', 'a name in between', 'the last name']) { await r.on('PATCH', `/assets/${photo.id}`, { name }); await r.on('POST', '/steps', { kind: 'end' }); }
  await r.on('PATCH', `/annotations/${note.id}`, { consent: false });
  const clean = async (when) => { for (const query of [FREE, STILL]) {
    const { steps } = await r.get('/steps', query); assert.ok(!/77\.125|attic|in between|last name/.test(JSON.stringify(steps)), `${when} ${query}`);
    assert.deepEqual(steps.filter((s) => s.kind === 'end').map((s) => s.state.map((x) => [x.name, x.pos])), Array(3).fill([[`${shelf.id}.png`, [5, 1, 1]]]), `${when} ${query}`);
  } };
  await clean('before'); await r.on('DELETE', `/assets/${photo.id}?purge=1`); await clean('after');
  // two photographs in one place: the one that stays keeps its line, and the other is known by its name
  const q = await room(), gone = await q.note('Wil Drawn'), there = { mode: 'plane', transform: { x: 9, y: 1, z: 1 } }, one = await q.asset('one.png', there, 'x'), two = await q.asset('two.png', there, 'x');
  await q.on('PATCH', `/annotations/${gone.id}`, { links: [{ kind: 'image', asset: one.id, url: one.url }] }); await q.on('POST', '/steps', { kind: 'end' });
  await q.on('PATCH', `/annotations/${gone.id}`, { consent: false }); await q.on('DELETE', `/assets/${one.id}?purge=1`);
  for (const query of [FREE, STILL]) assert.deepEqual((await q.get('/steps', query)).steps.find((s) => s.kind === 'end').state.map((x) => x.name), [`${two.id}.png`]);
});

test('a photograph with the noteId of a withdrawn note goes with its place, also when its link was taken off before; one without a noteId can stay', async () => {
  const r = await room(), note = await r.note('Wil Drawn'), stays = await r.note('Ann Other');
  await r.on('POST', '/steps/header', { session: 's1' });
  const at = (x, more) => ({ mode: 'plane', transform: { x, y: 1, z: 1 }, ...more });
  const tied = await r.asset('attic.png', at(77.125, { noteId: note.id }), 'x'), loose = await r.asset('cellar.png', at(66.125), 'x'), shared = await r.asset('porch.png', at(55.125, { noteId: note.id }), 'x'), other = await r.asset('stable.png', at(44.125, { noteId: stays.id }), 'x');
  const removed = await r.asset('loft.png', at(33.125, { noteId: note.id }), 'x'), link = (a) => ({ kind: 'image', asset: a.id, url: a.url, title: 'x' });
  await r.on('PATCH', `/annotations/${note.id}`, { links: [link(tied), link(loose)] }); await r.on('PATCH', `/annotations/${stays.id}`, { links: [link(shared)] });
  await r.on('POST', '/steps', { kind: 'end' }); await r.on('DELETE', `/assets/${removed.id}`);
  await r.on('PATCH', `/annotations/${note.id}`, { links: [] });
  const there = async (query) => (await r.get('/export', query)).project.assets.map((a) => [a.id, a.noteId]);
  for (const query of [FREE, STILL]) assert.equal((await there(query)).length, 4, 'nothing is withdrawn yet');
  await r.on('PATCH', `/annotations/${note.id}`, { consent: false });
  for (const query of [FREE, STILL]) {
    assert.deepEqual(await there(query), [[loose.id, null], [shared.id, null], [other.id, stays.id]], query);
    for (const file of FILES.filter((f) => !f.startsWith('/traces'))) { const t = await r.text(file, query); for (const gone of [tied.id, 'attic', '77.125', removed.id, 'loft', '33.125']) assert.ok(!t.includes(gone), `${file} ${query} holds ${gone}`); }
    const { steps } = await r.get('/steps', query);
    assert.deepEqual(steps.filter((s) => s.kind === 'add').map((s) => s.after?.pos[0] ?? null), [null, 66.125, 55.125, 44.125, null]); assert.deepEqual(steps.find((s) => s.kind === 'end').state.map((x) => x.pos[0]), [66.125, 55.125, 44.125]);
  }
  assert.equal((await there()).length, 4);                                       // the full form has them all
});

test('a video or a model with the noteId of a withdrawn note goes like an image does; one that the note only links to stays, and so does another thing of the same name', async () => {
  const r = await room(), note = await r.note('Wil Drawn'), at = (x, more) => ({ transform: { x, y: 1, z: 1 }, ...more }), link = (a) => ({ kind: 'url', asset: a.id, url: a.url, title: 'x' });
  await r.on('POST', '/steps/header', { session: 's1' });
  const film = await r.asset('film.webm', at(77.125, { noteId: note.id }), 'x'), jug = await r.asset('jug.obj', at(66.125, { noteId: note.id })), other = await r.asset('jug.obj', at(55.125)), linked = await r.asset('shelf.obj', at(44.125));
  await r.on('PATCH', `/annotations/${note.id}`, { links: [link(film), link(linked)] }); await r.on('POST', '/steps', { kind: 'end' });
  await r.on('PATCH', `/annotations/${note.id}`, { consent: false });
  for (const query of [FREE, STILL]) {
    assert.deepEqual((await r.get('/export', query)).project.assets.map((a) => a.id), [other.id, linked.id], query);
    for (const file of FILES.filter((f) => !f.startsWith('/traces'))) { const t = await r.text(file, query); for (const gone of [film.id, 'film.webm', '77.125', jug.id, '66.125']) assert.ok(!t.includes(gone), `${file} ${query} holds ${gone}`); }
    assert.deepEqual((await r.get('/steps', query)).steps.find((s) => s.kind === 'end').state.map((x) => [x.name, x.pos[0]]), [['jug.obj', 55.125], ['shelf.obj', 44.125]], query);
  }
});

test('what belonged to a withdrawn note stays out of the steps after it was deleted for good, by an end or at once, before the withdrawal or after', async () => {
  for (const order of ['withdrawn first', 'deleted first']) for (const how of ['end', 'purge']) {
    const r = await room(), note = await r.note('Wil Drawn'), stays = await r.note('Ann Other'), at = (x, more) => ({ transform: { x, y: 1, z: 1 }, ...more });
    await r.on('POST', '/steps/header', { session: 's1' });
    const things = [await r.asset('attic.png', at(77.125, { noteId: note.id }), 'x'), await r.asset('jug.obj', at(66.125, { noteId: note.id })), await r.asset('stable.png', at(44.125, { noteId: stays.id }), 'x')];
    await r.on('POST', '/steps', { kind: 'say' });
    const withdraw = () => r.on('PATCH', `/annotations/${note.id}`, { consent: false });
    if (order === 'withdrawn first') await withdraw();
    for (const t of things) await r.on('DELETE', `/assets/${t.id}${how === 'purge' ? '?purge=1' : ''}`);
    if (how === 'end') await r.on('POST', '/steps', { kind: 'end' });
    if (order === 'deleted first') await withdraw();
    assert.deepEqual((await r.get('/export')).project.assets, []);
    for (const query of [FREE, STILL]) {
      for (const file of FILES.filter((f) => !f.startsWith('/traces'))) { const t = await r.text(file, query); for (const gone of [things[0].id, 'attic', '77.125', things[1].id, 'jug', '66.125']) assert.ok(!t.includes(gone), `${order}, ${how}: ${file} ${query} holds ${gone}`); }
      assert.deepEqual((await r.get('/steps', query)).steps.filter((s) => s.kind === 'add').map((s) => s.after?.pos[0] ?? null), [null, null, 44.125], `${order}, ${how}, ${query}`);
    }
    const all = await r.get('/steps'); assert.equal(all.steps[0].after.pos[0], 77.125);                        // everything is still in the full form, in the shape it had
    for (const s of all.steps) assert.ok(Object.keys(s).every((k) => ['n', 't', 'at', 'kind', 'who', 'request', 'item', 'before', 'after', 'undoes', 'knew', 'state', 'cleared'].includes(k)), Object.keys(s).join(' '));
    for (const file of ['/steps', '/steps.jsonl', '/assets']) { const t = await r.text(file); assert.ok(!t.includes(note.id) && !/tie/i.test(t), `${file} says nothing of the tie`); }
  }
});

test('nothing that stays points by id at a thing that went with a withdrawn note', async () => {
  const r = await room(), note = await r.note('Wil Drawn'), at = (x, more) => ({ transform: { x, y: 1, z: 1 }, ...more });
  await r.on('POST', '/steps/header', { session: 's1' });
  const shelf = await r.asset('shelf.obj', at(66.125, { noteId: note.id })), lamp = await r.asset('lamp.obj', at(55.125));
  const near = [{ objectId: 'jug', assetId: shelf.id, angle: 5, x: 1, y: 2, z: 3 }, { objectId: 'bulb', assetId: lamp.id, angle: 9, x: 4, y: 5, z: 6 }];
  const on = await r.note('Ann Other', { objectId: 'zzshelf', assetId: shelf.id, nearObjects: near }), beside = await r.note('Ann Other', { objectId: 'bulb', assetId: lamp.id });
  const reply = await r.note('Ann Other', { parent: on.id, assetId: shelf.id });
  // everything else that can name a thing by its id (a link of a note that stays would keep the thing in the file): what a thing goes with, a program's step, a remark, the log
  await r.on('PATCH', `/annotations/${on.id}`, { links: [{ kind: 'url', asset: lamp.id, url: lamp.url, title: 'the lamp' }] });
  await r.on('PATCH', `/assets/${lamp.id}`, { transform: { x: 54.125, y: 1, z: 1 }, step: { on: shelf.id, relation: `on ${shelf.id}`, request: 'r1', knew: { near: [shelf.id] } } });
  await r.on('POST', '/steps', { kind: 'say', text: `by ${shelf.id}`, item: shelf.id }); await r.on('POST', '/steps', { kind: 'confirm', text: 'x', item: lamp.id, thing: { is: shelf.id } });
  await r.remarks('s1', [{ id: 'r1', proposal: { asset: shelf.id, object: shelf.id } }]); await r.log('s1', [['model:load', { asset: shelf.id }], ['model:load', { asset: lamp.id }], ['xr:end', {}]]);
  await r.on('PATCH', `/annotations/${note.id}`, { consent: false });
  const nothing = async (when) => { for (const query of [FREE, STILL]) {
    for (const file of FILES.filter((f) => !f.startsWith('/traces'))) { const t = await r.text(file, query), i = t.indexOf(shelf.id); assert.equal(i, -1, `${when}: ${file} ${query} points at the shelf: …${t.slice(Math.max(0, i - 90), i + 60)}`); }
    const notes = (await r.get('/export', query)).contributions, graph = (await r.get('/export?format=edm', query))['@graph'];
    for (const [id, want] of [[on.id, { x: 1.5, y: 2.5, z: 3.5, itemGone: true }], [reply.id, { x: 1.5, y: 2.5, z: 3.5, itemGone: true }]]) {
      assert.deepEqual(notes.find((n) => n.id === id).anchor, want, when); assert.deepEqual(graph.find((n) => n['@id'].endsWith(`/annotations/${id}`))['glossy:anchor'], want, when);
    }
    for (const t of [notes, graph]) assert.ok(!JSON.stringify(t).includes('zzshelf'), when);
    assert.deepEqual([on, beside].map((n) => graph.find((g) => g['@id'].endsWith(`/annotations/${n.id}`))['dcterms:spatial']), ['room', 'room, on bulb'], when);
    assert.deepEqual(notes.find((n) => n.id === beside.id).anchor.assetId, lamp.id); assert.deepEqual(notes.find((n) => n.id === on.id).links.map((l) => l.asset), [lamp.id]);
  } };
  await nothing('withdrawn'); await r.on('DELETE', `/assets/${shelf.id}?purge=1`); await nothing('and deleted for good');
  assert.equal((await r.get('/export')).contributions.find((n) => n.id === on.id).anchor.assetId, shelf.id);          // the full form has it
  // the place before the words moved a note, and the near objects, which only the record has
  const vf = createVoiceFree({ sessionOf: () => 's', notes: [{ id: 'gone-note', project: 'p', author: 'A', createdAt: '1', consent: false, anchor: {} }], assets: [{ id: 'a-shelf', project: 'p', name: 's', url: '/models/p/s.obj', noteId: 'gone-note' }] });
  const n = vf.note({ id: 'n', project: 'p', author: 'B', createdAt: '2', consent: true, links: [], anchor: { x: 1, y: 1, z: 1, assetId: 'a-lamp', original: { x: 2, y: 2, z: 2, objectId: 'jug', assetId: 'a-shelf' } }, nearObjects: [{ objectId: 'jug', assetId: 'a-shelf', x: 3 }, { objectId: 'bulb', assetId: 'a-lamp', x: 4 }, { objectId: 'wall', x: 5 }] });
  assert.deepEqual([n.anchor, n.nearObjects], [{ x: 1, y: 1, z: 1, assetId: 'a-lamp', original: { x: 2, y: 2, z: 2, itemGone: true } }, [{ x: 3, itemGone: true }, { objectId: 'bulb', assetId: 'a-lamp', x: 4 }, { objectId: 'wall', x: 5 }]]);
});

test('the log line of a note that stays does not name the thing it was left on when that thing went with a withdrawn note', async () => {
  const r = await room(), note = await r.note('Wil Drawn'), attic = await r.asset('zzattic.obj', { noteId: note.id }), lamp = await r.asset('lamp.obj');
  const on = await r.note('Ann Other', { objectId: 'zzattic', assetId: attic.id }), beside = await r.note('Ann Other', { objectId: 'lamp of Ann Other', assetId: lamp.id });   // a mesh without a name is called after the file
  await r.log('s1', [[on, 'zzattic'], [beside, 'lamp of Ann Other']].map(([n, objectId]) => ['record:saved', { id: n.id, source: 'pinch', durationMs: 1200, objectId }]));
  await r.log('s2', [['record:saved', { id: note.id, objectId: 'zzattic' }]]);
  await r.on('PATCH', `/annotations/${note.id}`, { consent: false });
  for (const when of ['withdrawn', 'and deleted for good']) {
    for (const query of [FREE, STILL]) {
      for (const file of FILES.filter((f) => /events|sessions/.test(f))) assert.ok(!(await r.text(file, query)).includes('zzattic'), `${when}: ${file} ${query}`);
      assert.deepEqual((await r.get('/events', query)).events.map((e) => e.data), [{ id: on.id, source: 'pinch', durationMs: 1200 }, { id: beside.id, source: 'pinch', durationMs: 1200, objectId: 'lamp of P1' }], `${when} ${query}`);
    }
    if (when === 'withdrawn') await r.on('DELETE', `/assets/${attic.id}?purge=1`);
  }
  assert.equal((await r.get('/events'))[0].data.objectId, 'zzattic');
  // the line says where the note was saved, also when its words moved it to another thing since
  const at = (assetId, original) => ({ x: 1, y: 1, z: 1, assetId, ...(original ? { original: { x: 2, y: 2, z: 2, assetId: original } } : {}) }), n = (id, more) => ({ id, project: 'p', author: 'B', createdAt: '2', consent: true, links: [], ...more });
  const vf = createVoiceFree({ sessionOf: () => 's', assets: [{ id: 'a-attic', project: 'p', name: 'zzattic.obj', url: '/models/p/z.obj', noteId: 'gone-note' }], notes: [n('gone-note', { consent: false, anchor: {} }), n('note-from', { anchor: at('a-lamp', 'a-attic') }), n('note-to', { anchor: at('a-attic', 'a-lamp') })] });
  assert.deepEqual(vf.events(['note-from', 'note-to'].map((id) => ({ kind: 'record:saved', session: 's', data: { id, objectId: 'x' } }))).map((e) => e.data), [{ id: 'note-from' }, { id: 'note-to', objectId: 'x' }]);
});

test('a header cannot say which form a file is', async () => {
  const r = await room();
  for (const form of ['voice-free', 'everything']) await r.on('POST', '/steps/header', { form, session: 's', wearer: 'Real Person', n: 1, at: 'x', kind: 'end' });
  await r.on('POST', '/steps', { kind: 'end' });
  const full = await r.get('/steps.jsonl'), free = await r.get('/steps.jsonl', FREE), still = await r.get('/steps.jsonl', STILL);
  assert.deepEqual(full.map((l) => [l.form, l.form_as_sent]), [[undefined, 'voice-free'], [undefined, 'everything'], [undefined, undefined]]); assert.equal(full[0].wearer, 'Real Person');
  assert.deepEqual(free.map((l) => l.form), ['voice-free', undefined, undefined]); assert.deepEqual(still.map((l) => l.form), ['voice-and-movement-free', undefined, undefined]);
  assert.equal(Object.keys(free[0])[0], 'form'); assert.deepEqual(still[0], { form: 'voice-and-movement-free', session: 's' });
});

test('a recording is found by every ending of a sound or a video, and by the names the server knows', async () => {
  const r = await room(), n = await r.note('Ann Bee'), film = await r.asset('film.webm', {}, 'x');
  await r.remarks('s1', [{ id: 'r1' }], { audio: { file: 'reel-without-ending', t0: 0 } });
  const urls = ['https://example.org/models/talk.mp3', 'https://example.org/models/talk.webm', '/models/talk.wav', 'https://example.org/talk.aiff', 'https://example.org/talk.AIF?x=1', 'https://example.org/talk.wma', 'https://example.org/talk.amr', 'https://example.org/talk.weba', 'https://example.org/talk.mp4', `/audio/${n.id}`, 'reel-without-ending', `/x?u=/audio/${n.id}.webm`];
  await r.on('PATCH', `/annotations/${n.id}`, { links: [...urls.map((url) => ({ kind: 'url', url })), { kind: 'document', asset: film.id, url: film.url, title: 'the film' }, { kind: 'url', url: 'https://example.org/page.html' }] });
  await r.log('s1', urls.map((u) => ['error', { message: `no "${u}" here`, why: { type: u, list: [u] } }]));
  for (const query of [FREE, STILL]) {
    const doc = await r.get('/export', query); assert.deepEqual(doc.contributions[0].links.map((l) => l.url), [film.url, 'https://example.org/page.html']); assert.equal(doc.project.assets[0].name, 'film.webm');
    const text = await r.text('/events', query); for (const u of urls) assert.ok(!text.includes(u.split('/').pop()), u);
  }
});

test('an address of one of the server\'s recordings goes from words too, and a joint\'s name is read', async () => {
  const r = await room(), who = 'Kwibert Zaal', first = await r.note(who), file = path.basename(first.audioUrl), typed = `hear ${first.audioUrl}, ${file}. and s1-0.webm or /audio/erased-one of ${who}, or song.mp3`, left = `hear (recording) (recording) and (recording) or (recording) of ${who}, or song.mp3`;
  const hands = { joints: ['wrist', who], rate: 20, frames: [{ t: 0, l: [1, 1, 1, 2, 2, 2], r: null }] };
  await r.note(who, { prompt: typed, hands }); await r.on('POST', '/chat', { text: typed }); await r.on('PATCH', '', { script: { questions: [{ id: 'q1', text: typed }] } });
  await r.remarks('s1', [{ id: 'r1', text: typed }]); const [p] = await r.get('/proposals'); await r.on('PATCH', '/proposals/r1', { action: 'edit', rev: p.rev, text: `${typed} again` });
  for (const query of [FREE, STILL]) {
    const doc = await r.get('/export', query), graph = (await r.get('/export?format=edm', query))['@graph'];
    assert.deepEqual([doc.contributions[1].prompt, doc.project.script.questions[0].text, doc.proposals[0].text, (await r.get('/chat', query)).messages[0].text], [left, left, left, left]);
    assert.deepEqual([doc.proposals[0].review.text, (await r.get('/proposals/labels', query))[1].text], [`${left} again`, `${left} again`]); assert.equal(graph.find((n) => n['glossy:prompt'])['glossy:prompt'], left);
  }
  assert.deepEqual((await r.get('/export', FREE)).contributions[1].hands.joints, ['wrist', 'P1']);
});

test('the photograph of a withdrawn note goes with it, and the remarks of a session with an erased note are left out', async () => {
  const r = await room();
  const attach = async (n, file) => { const a = await r.asset(file, { mode: 'plane' }, 'x'); await r.on('PATCH', `/assets/${a.id}`, { name: `${file} (${n.author})` }); await r.on('PATCH', `/annotations/${n.id}`, { links: [{ kind: 'image', asset: a.id, url: a.url, title: file }] }); return a; };
  const stays = await r.note('Kay Stays'), gone = await r.note('Wil Drawn'), erased = await r.note('Eva Rased');
  const a = await attach(stays, 'shelf.png'), b = await attach(gone, 'attic.png'), shared = await attach(stays, 'both.png'), chair = await r.asset('chair.obj'), back = await attach(gone, 'removed.png');
  await r.on('PATCH', `/annotations/${stays.id}`, { links: [a, shared].map((x) => ({ kind: 'image', asset: x.id, url: x.url, title: 't' })) });
  await r.on('PATCH', `/annotations/${gone.id}`, { consent: false, links: [b, shared, chair, back].map((x) => ({ kind: x === chair ? 'url' : 'image', asset: x.id, url: x.url, title: 'attic.png' })) });
  await r.on('PATCH', `/assets/${b.id}`, { transform: { x: 77.125, y: 1, z: 1 } }); await r.on('DELETE', `/assets/${back.id}`);
  await r.log('s1', [['record:saved', { id: stays.id }], ['model:load', { asset: b.id }], ['xr:end', {}]]); await r.log('s2', [['record:saved', { id: gone.id }]]); await r.log('s3', [['record:saved', { id: erased.id }], ['play:start', { id: erased.id }]]);
  for (const s of ['s1', 's2', 's3']) await r.remarks(s, [{ id: `${s}-r`, text: `words of ${s}`, speaker: 'Eva Rased' }]);
  await r.on('DELETE', `/annotations/${erased.id}`); await r.on('POST', '/steps/header', { session: 's1' }); await r.on('POST', '/steps', { kind: 'end' });
  for (const query of [FREE, STILL]) {
    const doc = await r.get('/export', query);
    assert.deepEqual(doc.project.assets.map((x) => x.id), [a.id, shared.id, chair.id]); assert.equal(doc.contributions[0].links.length, 2);
    assert.deepEqual(doc.proposals.map((p) => p.text), ['words of s1']); assert.equal(doc.proposalsWithheld, 2); assert.equal(doc.withheldForConsent, 1);
    const { steps } = await r.get('/steps', query); assert.deepEqual(steps.map((s) => s.n), (await r.get('/steps')).steps.map((s) => s.n)); assert.equal(steps.at(-1).state.length, 3);
    for (const file of FILES.filter((f) => !f.startsWith('/traces'))) { const text = await r.text(file, query); for (const word of [b.id, back.id, gone.id, erased.id, 'attic', '77.125', 'words of s2', 'words of s3']) assert.ok(!text.includes(word), `${file} ${query} has ${word}`); }
  }
});

test('a switch in another spelling is refused, so that the full file never goes out for it', async () => {
  const r = await room(), status = async (q) => (await fetch(`${base}/api/projects/${r.id}/export?${q}`)).status;
  for (const q of ['VOICE=0', 'Voice=0&Movement=0', 'voice[]=0', 'voice[0]=0', 'voice%20=0', 'voice=0&MOVEMENT=0', 'voice=0&movement[]=0', 'movement=0', 'voice', 'voice=00', 'voice=0&voice=0', 'voice-=1']) assert.equal(await status(q), 400, q);
  for (const q of ['', 'voices=1', FREE, STILL]) assert.equal(await status(q), 200, q);
});
