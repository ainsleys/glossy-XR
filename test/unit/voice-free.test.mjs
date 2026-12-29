// node --test: the voice-free form (?voice=0, server/voice-free.js) of everything the server gives out, and the one that
// also has no movement (?voice=0&movement=0). One project holds a voice and a movement in every place that can hold one,
// under made-up names and numbers that nothing else could contain; each file is then searched as text for them. What must
// stay is asserted too, and that without the option every file still has all of it.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openDb } from '../../server/db.js';
import { createVoiceFree } from '../../server/voice-free.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FIRST = 'Zyxwulf Qarrabi', SECOND = 'Ühtrød Vöxnil', GONE = 'Mirobelk Tanzuk', REVIEWER = 'Oskbrand Jelu', GUEST = 'Fennwick Ödrup', ELSEWHERE = 'Brisolde Kwat', ERASED = 'Quillon Vashtirep';
const NAMES = [FIRST, SECOND, GONE, REVIEWER, GUEST, ELSEWHERE, ERASED];
const SESSION = 'zqsessa1', SESSION_GONE = 'zqsessb2', TRACED = 'zqsessc3';
const MOVED = 'zqsessd4';
const HEAD = 7.07113, HAND = 3.33771, THUMB = 0.04417, WALK = 2.71931, GAZE = 0.61803, TRACE = 8.88127, AIMED = 5.55113;   // each marks one kind of movement
const LEVELS = { mean: 0.31713, peak: 0.82919, floor: 0.02717 };
const at = (min) => new Date(Date.UTC(2030, 0, 1, 8, min)).toISOString();

let dir, server, base, pid, otherPid, notes, model, recordings, photo, lonePhoto, lost, kept;
const files = {};                                                             // what each address gave: { full, free, still }, as text

async function get(at) { const res = await fetch(base + at); return { status: res.status, type: res.headers.get('content-type') || '', disposition: res.headers.get('content-disposition') || '', text: await res.text() }; }
async function send(method, at, body) {
  const res = await fetch(`${base}/api/projects/${pid}${at}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const text = await res.text();
  assert.ok(res.ok, `${method} ${at}: ${res.status} ${text}`);
  return text && JSON.parse(text);
}
const lines = (text) => text.trimEnd().split('\n').map((l) => JSON.parse(l));
const free = (what) => JSON.parse(files[what].free.text), full = (what) => JSON.parse(files[what].full.text), still = (what) => JSON.parse(files[what].still.text);

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glossy-voice-free-'));
  const db = openDb(dir);
  pid = db.projects.create({ name: `The house of ${FIRST}` }).id;
  otherPid = db.projects.create({ name: 'annex' }).id;
  db.projects.update(pid, { script: { questions: [{ id: 'q1', text: 'What was here?', audio: '/audio/zqquestion.webm' }], askedBy: REVIEWER } });
  const note = (project, id, author, min, more = {}) => db.annotations.create(project, {
    id, author, createdAt: at(min), x: 1.5, y: 0.9, z: -1.25, objectId: 'stove', stage: 'draft', audioUrl: `/audio/${id}.webm`, durationMs: 1200, consent: true, levels: LEVELS,
    pose: [{ t: 0, p: [HEAD, 1.6, 0.6], q: [0, 0, 0, 1] }], poseSource: 'xr', transcriptStatus: 'done', ...more });
  // the second author speaks first, so the codes cannot follow the alphabet or the order of the rows
  const root = note(pid, 'zqnote-root', FIRST, 5, { period: { from: '1950', to: '1965', label: `years of ${SECOND}` }, stage: `${FIRST} draft`, prompt: 'What was here?', mode: 'interview' });
  const early = note(pid, 'zqnote-early', SECOND, 1, { x: AIMED, objectId: 'wall', hands: { joints: ['wrist'], rate: 20, frames: [{ t: 0, l: [HAND, 1, 1], r: null }], filled: { l: 0, r: 0, gaps: 0, maxGapMs: 1000 } } });
  db.annotations.moveAnchor(pid, early.id, { x: 1.5, y: 0.9, z: -1.25, objectId: 'window' });
  const reply = note(pid, 'zqnote-reply', SECOND, 7, { parent: root.id });
  const gone = note(pid, 'zqnote-gone', GONE, 3);
  const orphan = note(pid, 'zqnote-orphan', FIRST, 9, { parent: gone.id });
  note(otherPid, 'zqnote-other', ELSEWHERE, 0); note(otherPid, 'zqnote-other2', FIRST, 2);
  note(pid, 'zqnote-erased', ERASED, 11);
  notes = { root, early, reply, gone, orphan };
  const said = (id, transcript) => db.annotations.setTranscript(pid, id, { transcript, status: 'done', meta: { words: transcript.split(' ').map((w, i) => ({ w, s: i, e: i + 0.5 })), language: 'en', detected: true, backend: 'local', model: 'whisper' } });
  said(root.id, 'the iron stove stood here'); said(early.id, 'a window once'); said(reply.id, 'it was moved later'); said(gone.id, 'secretly withdrawn sentence'); said(orphan.id, 'an answer that stays');
  db.annotations.update(pid, gone.id, { consent: false });
  db.annotations.update(pid, root.id, { links: [
    { kind: 'image', url: 'https://example.org/stove.png', title: `photo by ${SECOND}` },
    { kind: 'url', url: `/audio/${root.id}.webm`, title: 'the clip' }, { kind: 'url', url: 'https://example.org/zqtalk.mp3', title: 'a talk' }] });
  const spoken = db.chat.add(pid, { session: SESSION, role: 'visitor', audioUrl: '/audio/zqchat.ogg', status: 'pending', t0: 1000, t1: 2500 });
  db.chat.setText(spoken.id, { text: 'move the lamp please', status: 'done' });
  db.chat.add(pid, { role: 'operator', text: 'it is moved', audioUrl: '/audio/zqspeech.m4a' });
  db.close();

  const port = await new Promise((resolve, reject) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }).on('error', reject); });
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], { env: { ...process.env, PORT: String(port), GLOSSY_DATA: dir, GLOSSY_TRANSCRIBE: 'none', NODE_ENV: 'test' }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 100 && !up && server.exitCode === null; i++) { up = await fetch(`${base}/api/health`).then((r) => r.ok, () => false); if (!up) await new Promise((r) => setTimeout(r, 100)); }
  assert.ok(up, 'the server answers');

  // the recording of a whole session, long enough that a remark's sound can be cut from it
  const sound = path.join(dir, 'made.webm');
  execFileSync(process.env.FFMPEG || 'ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=300:duration=4', '-c:a', 'libopus', sound]);
  for (const s of [SESSION, SESSION_GONE]) assert.equal((await fetch(`${base}/api/projects/${pid}/session-audio/${s}?part=0&seq=0&t0=0&wall=1&mime=audio/webm`, { method: 'POST', headers: { 'content-type': 'audio/webm' }, body: fs.readFileSync(sound) })).status, 202);

  // the log of a page that was opened with a name in its address, and of one that recorded the note withdrawn later
  const log = (session, events) => send('POST', '/events', { session, events: events.map(([kind, data], i) => ({ t: 1000 + i, at: at(10 + i), kind, data })) });
  await log(SESSION, [
    ['session:start', { ua: 'a browser', visitor: false, viewport: [100, 100], href: `/?project=${pid}&name=${encodeURIComponent(FIRST)}&talk=1` }],
    ['project:open', { id: pid, name: `The house of ${FIRST}`, assets: 1 }],
    ['session:voice-sample', { t0: 1, t1: 2, ...LEVELS }],
    ['stats', { presenting: true, fps: 72, level: 0.82919 }],
    ['error', { message: `could not load ${base}/audio/${root.id}.webm for ${SECOND}` }],
    ['record:saved', { id: root.id, durationMs: 1200, objectId: 'stove' }],
  ]);
  await log(TRACED, [['session:start', { ua: 'a browser', href: `/?name=${encodeURIComponent(GUEST).replace(/%20/g, '+')}` }]]);
  await log(SESSION_GONE, [['record:saved', { id: gone.id, durationMs: 1200 }], ['play:start', { id: gone.id }], ['xr:end', {}]]);
  await log(MOVED, [
    ['input:connected', { kind: 'hand', handedness: 'left' }], ['input:select', { hand: 'left', did: 'record' }], ['input:thumb', { hand: 'left', along: THUMB }], ['input:hold', { hand: 'right', off: THUMB }],
    ['input:microgesture', { hand: 'left', thumb: { along: THUMB } }], ['move', { kind: 'step', by: WALK, gaze: [GAZE, 0] }], ['pinch', { hand: 'left', onMs: WALK }], ['record:start-unseen', { d: WALK }], ['xr:ended-by-page', PAUSE],
    ['a-kind:of-later', { wrist: WALK }], ['setting', { holdOnsetMs: { turn: WALK }, recordMode: 'pinch' }], ['control', { action: 'say', args: { at: GAZE } }],
    ['record:start', { source: 'pinch', question: { gaze: GAZE }, hands: { l: WALK } }], ['record:end', { reason: 'release', durationMs: 1200, reach: WALK, about: { rested: { stove: GAZE } } }],
    ['stats', { fps: 72, hands: { l: { seen: WALK, of: 72 } }, thumb: [[THUMB, 1]] }]]);
  await send('POST', '/traces', { session: TRACED, frames: [{ t: 1, head: [TRACE, 1.6, 0, 0, 0, 0, 1], rig: [0, 0, 0, 0], l: null, r: null, lray: null, rray: null, push: 0 }] });

  // proposals of both sessions, one of each reviewed
  for (const session of [SESSION, SESSION_GONE]) {
    const text = session === SESSION ? 'the lamp is broken' : 'secretly withdrawn sentence';
    await send('POST', '/proposals', { schema: 'glossy-xr/proposals/0', project: pid, session, audio: { file: `${session}-0.webm`, t0: 0 }, made_by: { pipeline: 'p1', run_by: REVIEWER, reach: WALK },
      remarks: [1, 2].map((n) => ({ id: `${session}-r${n}`, t0: 1000, t1: 2000, text, head: { ray: [GAZE] }, words: [{ w: 'lamp', t: 1000, level: 0.5, yaw: GAZE }], levels: LEVELS, speaker: FIRST, proposal: { kind: 'note', keep: true, object: 'lamp', aim: [GAZE] } })) });
  }
  for (const p of JSON.parse((await get(`/api/projects/${pid}/proposals`)).text)) {
    assert.ok(p.clip, 'the remark has a clip in the full form');
    if (p.id.endsWith('r1')) await send('PATCH', `/proposals/${p.id}`, { action: 'edit', rev: p.rev, text: 'the lamp was broken', by: REVIEWER, seconds: 3 });
  }

  // a session of steps: a model named after a person is added, moved, and removed and kept
  await send('POST', '/steps/header', { session: SESSION, wearer: FIRST, audio: `${SESSION}-0.webm`, clock: 'page', eyes: HEAD });
  const fd = new FormData(); fd.append('model', new Blob(['v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n']), `lamp of ${SECOND}.obj`); fd.append('transform', JSON.stringify({ x: 1 }));
  model = await (await fetch(`${base}/api/projects/${pid}/assets`, { method: 'POST', body: fd })).json();
  const stays = new FormData(); stays.append('model', new Blob(['v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n']), `chair ${FIRST}.obj`); stays.append('transform', JSON.stringify({ x: 2 }));
  assert.equal((await fetch(`${base}/api/projects/${pid}/assets`, { method: 'POST', body: stays })).status, 201);
  await send('POST', '/steps', { kind: 'heard', who: 'person', t: 1500, text: 'move the lamp please', knew: { speaker: FIRST, clip: '/audio/zqchat.ogg', heard_at: 'zqheard.wav', near: ['stove'], ray: [GAZE] }, before: { head: [HEAD] } });
  await send('PATCH', `/assets/${model.id}`, { transform: { x: 3 }, step: { request: 'r1', on: `the chair of ${FIRST}`, relation: 'beside' } });
  await send('DELETE', `/assets/${model.id}`, { step: { request: 'r2' } });

  // photographs attached as the review page does it (attachPhoto in client/src/review.js): the author goes into the asset's
  // name. One file is named after a person too; the note of another was erased since; a third was removed and is kept.
  const attach = async (n, file) => {
    const fd = new FormData(); fd.append('model', new Blob([new Uint8Array(8)]), file); fd.append('mode', 'plane'); fd.append('transform', JSON.stringify({ scale: 0.5, x: 1 })); fd.append('step', JSON.stringify({ who: 'person' }));
    const asset = await (await fetch(`${base}/api/projects/${pid}/assets`, { method: 'POST', body: fd })).json();
    await send('PATCH', `/assets/${asset.id}`, { name: `${file} (${n.author})` });
    await send('PATCH', `/annotations/${n.id}`, { links: [...n.links, { kind: 'image', asset: asset.id, url: asset.url, title: file }] });
    return { ...asset, name: `${file} (${n.author})` };
  };
  const list = JSON.parse((await get(`/api/projects/${pid}/annotations`)).text), of = (id) => list.find((n) => n.id === id);
  photo = await attach(of(notes.reply.id), `${FIRST} 1.jpg`);
  lonePhoto = await attach(of('zqnote-erased'), 'IMG 7.png');
  assert.equal((await fetch(`${base}/api/projects/${pid}/annotations/zqnote-erased`, { method: 'DELETE' })).status, 204);
  lost = await attach(of(notes.orphan.id), `${SECOND} attic.png`);
  await send('PATCH', `/assets/${lost.id}`, { transform: { x: 4 } }); await send('DELETE', `/assets/${lost.id}`, {});
  await send('POST', '/steps', { kind: 'end' });                             // `lost` is deleted for good here
  kept = await attach(of(notes.orphan.id), 'plan.png');                      // this one is removed and kept, under a name without an ending
  await send('PATCH', `/annotations/${notes.orphan.id}`, { links: [{ kind: 'image', asset: lost.id, url: lost.url, title: `${SECOND} attic.png` }] });
  await send('PATCH', `/assets/${kept.id}`, { name: `plan by ${ERASED}` }); await send('PATCH', `/assets/${kept.id}`, { transform: { x: 5 } }); await send('DELETE', `/assets/${kept.id}`, {});

  recordings = [...Object.values(notes).map((n) => n.audioUrl), '/audio/zqchat.ogg', '/audio/zqspeech.m4a', '/audio/zqquestion.webm', `${SESSION}-0.webm`, `${SESSION_GONE}-0.webm`];
  const p = `/api/projects/${pid}`;
  for (const [what, address] of Object.entries({
    project: `${p}/export`, all: '/api/export', edm: `${p}/export?format=edm`, log: `${p}/events?format=ndjson`, events: `${p}/events`, sessions: `${p}/sessions`,
    steps: `${p}/steps`, session: `${p}/steps.jsonl`, chat: `${p}/chat`, labels: `${p}/proposals/labels`, traces: `${p}/traces`, trace: `${p}/traces/${TRACED}`,
  })) files[what] = { full: await get(address), free: await get(address + (address.includes('?') ? '&' : '?') + 'voice=0'), still: await get(address + (address.includes('?') ? '&' : '?') + 'voice=0&movement=0') };
});
after(() => { server?.kill(); if (dir) fs.rmSync(dir, { recursive: true, force: true }); });

/** Everything of a voice or a person that a text holds. */
function found(text) {
  const plain = text.normalize('NFC').toLowerCase(), hits = [];
  const has = (what) => { if (plain.includes(what.normalize('NFC').toLowerCase())) hits.push(what); };
  for (const r of recordings) { has(r); has(path.basename(r)); }
  for (const n of NAMES) for (const part of n.split(' ')) { has(part); has(encodeURIComponent(part)); has(part.replace(/[^\w.\-]+/g, '_')); }
  for (const s of ['/audio', 'session-audio', '.webm', '.ogg', '.oga', '.m4a', '.mp3', '.wav', '.opus', '"levels"', '"level"', '"audio"', '"audioUrl"', '"clip"', '"mean"', '"peak"', 'name=', 'withdrawn sentence', notes.gone.id, ...Object.values(LEVELS).map(String)]) has(s);
  return hits;
}

const PAUSE = { why: 'gap', gapMs: WALK, visibility: 'visible' };              // what a line about a pause holds
const MARKS = { HEAD, HAND, THUMB, WALK, GAZE, TRACE, AIMED };
/** Every movement that a text holds: the marked numbers, and the keys that carry a movement. */
function moved(text) {
  const keys = ['pose', 'poseSource', 'hands', 'original', 'nearObjects', 'thumb', 'along', 'across', 'off', 'gaze', 'yaw', 'ray', 'head', 'rig', 'knew', 'about', 'holdOnsetMs', 'glossy:gesture', 'handedness'];
  return [...Object.keys(MARKS).filter((k) => text.includes(String(MARKS[k]))), ...keys.filter((k) => new RegExp(`"${k}" ?:`).test(text))];
}

test('no file without movement holds a sample of a head or a hand, nor anything of a voice; with the voice alone gone the movement is still there', () => {
  // from the other side: what the voice-free form of the same address still has
  const there = { project: ['HEAD', 'HAND', 'GAZE', 'WALK', 'AIMED', 'pose', 'hands', 'original'], all: ['HEAD', 'HAND'], edm: ['glossy:gesture'], log: ['THUMB', 'WALK', 'GAZE', 'gaze', 'handedness'], events: ['THUMB', 'WALK', 'GAZE', 'holdOnsetMs'],
    steps: ['GAZE', 'HEAD', 'knew'], session: ['GAZE', 'HEAD'], traces: [], trace: ['TRACE', 'head'], sessions: [], chat: [], labels: [] };
  for (const [what, { free, still }] of Object.entries(files)) {
    const has = moved(free.text);
    for (const mark of there[what]) assert.ok(has.includes(mark), `${what} without the voice still has ${mark}; it has ${has.join(', ')}`);
    if (['traces', 'trace'].includes(what)) { assert.equal(still.status, 400); assert.match(JSON.parse(still.text).error, /movement of a body/); continue; }
    assert.equal(still.status, 200, what);
    assert.deepEqual(moved(still.text), [], what); assert.deepEqual(found(still.text), [], what);
    assert.match(still.text.slice(Math.max(0, still.text.indexOf('"@graph"'))).slice(0, 300), /voice-and-movement-free/, `${what} says at its head which form it is`);
  }
});

test('without movement a note still has its place, its words, who and when', () => {
  const doc = still('project');
  assert.equal(doc.schema, 'glossy-xr/project/voice-and-movement-free/0.2'); assert.match(files.project.still.disposition, /voice-and-movement-free\.json"/);
  const less = free('project').contributions.map(({ pose, poseSource, hands, anchor: { original, by, ...place }, ...c }) => ({ ...c, anchor: { ...place, ...(by ? { by } : {}) } }));
  assert.deepEqual(doc.contributions, less); assert.equal(doc.contributions.length, 4);
  assert.deepEqual(doc.contributions[0].anchor, { x: 1.5, y: 0.9, z: -1.25, objectId: 'window', by: 'words' }); assert.equal(doc.contributions[1].transcript, 'the iron stove stood here');
  assert.deepEqual(doc.project, free('project').project);
  assert.deepEqual(doc.proposals[0].words, [{ w: 'lamp', t: 1000 }]); assert.deepEqual(doc.proposals[0].proposal, { kind: 'note', keep: true, object: 'lamp' }); assert.deepEqual(doc.proposals[0].madeBy, { pipeline: 'p1', run_by: 'P4' });
  assert.equal(doc.proposals[0].text, 'the lamp is broken'); assert.equal(doc.proposals[0].review.by, 'P4');
  const graph = still('edm')['@graph'], cho = graph.find((n) => n['@id'].endsWith(notes.early.id));
  assert.equal(graph[0]['glossy:nativeRecord'], `${base}/api/projects/${pid}/export?voice=0&movement=0`); assert.deepEqual(cho['glossy:anchor'], { x: 1.5, y: 0.9, z: -1.25, objectId: 'window' });
  assert.match(cho['dcterms:provenance'], /^Recorded in Glossy XR at the scene anchor; the movement of head and hands is left out\. Transcribed by/);
});

test('without movement the log, the steps, the chat and the labels keep what was no movement', () => {
  const [head, ...events] = lines(files.log.still.text);
  assert.equal(head.form, 'voice-and-movement-free'); assert.deepEqual(still('events').events, events);
  const of = (session) => events.filter((e) => e.session === session).map((e) => [e.kind, e.data]);
  assert.deepEqual(free('events').events.find((e) => e.kind === 'xr:ended-by-page').data, PAUSE);   // without the voice alone it stays whole
  assert.deepEqual(of(MOVED), [['setting', { recordMode: 'pinch' }], ['control', { action: 'say' }], ['record:start', { source: 'pinch' }], ['record:end', { reason: 'release', durationMs: 1200 }], ['stats', { fps: 72 }]]);
  assert.deepEqual(of(SESSION), free('events').events.filter((e) => e.session === SESSION).map((e) => [e.kind, e.data]));
  const steps = still('steps').steps;
  assert.deepEqual(steps, free('steps').steps.map(({ knew, ...s }) => (s.kind === 'heard' ? { ...s, before: null } : s))); assert.deepEqual(steps[4].before.pos, [3, 0, 0]);
  assert.deepEqual(lines(files.session.still.text), [{ form: 'voice-and-movement-free', session: SESSION }, ...steps.slice(0, 11)]);
  assert.deepEqual(still('chat').messages, free('chat').messages); assert.deepEqual(lines(files.labels.still.text).slice(1), lines(files.labels.free.text).slice(1)); assert.deepEqual(still('sessions').sessions, free('sessions').sessions);
});

const src = path.join(ROOT, 'client/src'), kinds = new Set(fs.readdirSync(src).filter((f) => f.endsWith('.js')).flatMap((f) => [...fs.readFileSync(path.join(src, f), 'utf8').matchAll(/\blog\('([a-z:-]+)'/g)].map((m) => m[1])));
test('every kind the page logs is either listed as no movement or named here as one', () => {
  const vf = createVoiceFree({ notes: [], still: true }), gone = [...kinds].filter((kind) => !vf.events([{ kind, data: null }]).length).sort();
  assert.ok(kinds.size > 40);
  assert.deepEqual(gone, ['derived:answer', 'derived:look', 'input:connected', 'input:disconnected', 'input:hold', 'input:ignored', 'input:microgesture', 'input:select', 'input:thumb', 'move', 'pinch', 'record:paused', 'record:resumed', 'record:start-unseen', 'session:voice-sample', 'xr:ended-by-page']);
});

test('a kind that the page logs stays whole, also when people are called like the words in it', () => {
  const notes = [...new Set([...kinds].flatMap((kind) => kind.split(/[:-]/)))].map((author, i) => ({ id: `n${i}`, project: 'p', author, consent: true, createdAt: '2030-01-01T00:00:00.000Z' }));
  const vf = createVoiceFree({ notes }), told = [...kinds].filter((kind) => kind !== 'session:voice-sample');   // that one goes with the voice
  assert.deepEqual(vf.events(told.map((kind) => ({ kind, data: null }))).map((e) => e.kind), told);
});

test('the line that pairs a remark with a proposal stays whole without the voice, goes with a withdrawn note, and goes without movement', () => {
  const note = (id, consent) => ({ id, project: 'p', author: 'Answer', consent, createdAt: '2030-01-01T00:00:00.000Z' });
  const notes = [note('aaaaaaaa-0000-4000-8000-000000000001', true), note('bbbbbbbb-0000-4000-8000-000000000002', false)];
  const list = notes.map((n, i) => ({ kind: 'derived:answer', session: 's', data: { id: `madeup01-${i}`, note: n.id, ms: 1200 } }));
  const sessionOf = () => 's';
  assert.deepEqual(createVoiceFree({ notes, sessionOf }).events(list).map((e) => [e.kind, e.data]), [['derived:answer', list[0].data]]);
  assert.deepEqual(createVoiceFree({ notes, sessionOf, still: true }).events(list), []);
});

test('no voice-free file holds an address of a recording, a loudness, a name or a withdrawn note', () => {
  for (const [what, { free }] of Object.entries(files)) {
    assert.equal(free.status, 200, what);
    assert.deepEqual(found(free.text), [], what);
  }
});

test('the search finds the voice in the full form of each file that has one, so an empty result means something', () => {
  for (const [what, want] of Object.entries({
    project: [FIRST.split(' ')[0], notes.root.audioUrl, '"levels"', '"clip"', notes.gone.id], all: [ELSEWHERE.split(' ')[0], '"levels"'], edm: [notes.root.audioUrl, FIRST.split(' ')[0]],
    log: ['name=', '"peak"', '"level"', notes.gone.id], events: ['name='], sessions: ['name='], steps: ['zqchat.ogg', FIRST.split(' ')[0]], session: [`${SESSION}-0.webm`, FIRST.split(' ')[0]],
    chat: ['/audio/zqchat.ogg'], labels: [REVIEWER.split(' ')[0]],
  })) {
    const hits = found(files[what].full.text);
    for (const w of want) assert.ok(hits.includes(w), `${what} holds ${w} in its full form; found ${hits.join(', ')}`);
  }
});

test('the project export keeps who (as a code), when, where, the period and the words', () => {
  const doc = free('project');
  assert.equal(doc.form, 'voice-free'); assert.equal(doc.schema, 'glossy-xr/project/voice-free/0.2'); assert.equal(Object.keys(doc)[0], 'form');
  assert.match(files.project.free.disposition, /voice-free\.json"/);
  assert.equal(doc.withheldForConsent, 1); assert.equal(doc.proposalsWithheld, 2);
  assert.deepEqual(doc.contributions.map((c) => [c.id, c.attribution, c.timestamp, c.parent, c.transcript]), [
    [notes.early.id, 'P1', at(1), null, 'a window once'],
    [notes.root.id, 'P2', at(5), null, 'the iron stove stood here'],
    [notes.reply.id, 'P1', at(7), notes.root.id, 'it was moved later'],
    [notes.orphan.id, 'P2', at(9), null, 'an answer that stays'],                 // the note it replied to was withdrawn
  ]);
  const c = doc.contributions[1], was = full('project').contributions.find((x) => x.id === notes.root.id);
  assert.deepEqual(c, { ...Object.fromEntries(Object.entries(was).filter(([k]) => !['audio', 'levels'].includes(k))),
    attribution: 'P2', stage: 'P2 draft', period: { from: '1950', to: '1965', label: 'years of P1' }, links: [{ kind: 'image', url: 'https://example.org/stove.png', title: 'photo by P1' }] });
  assert.deepEqual(c.anchor, { x: 1.5, y: 0.9, z: -1.25, objectId: 'stove' }); assert.equal(c.words.length, 5); assert.equal(c.pose.length, 1);
  assert.equal(doc.project.name, 'The house of P2'); assert.deepEqual(doc.project.script.questions, [{ id: 'q1', text: 'What was here?' }]);
  assert.deepEqual(doc.proposals.map((p) => [p.id, p.text, p.words, p.speaker, p.review?.by ?? null, p.review?.text ?? null]), [
    [`${SESSION}-r1`, 'the lamp is broken', [{ w: 'lamp', t: 1000, yaw: GAZE }], 'P2', 'P4', 'the lamp was broken'], [`${SESSION}-r2`, 'the lamp is broken', [{ w: 'lamp', t: 1000, yaw: GAZE }], 'P2', null, null]]);
});

test('a photograph attached to a note goes by its id, and so does an address that holds a name', () => {
  assert.ok(photo.url.includes('Zyxwulf_Qarrabi_1.jpg')); assert.ok(files.project.full.text.includes(photo.name) && files.project.full.text.includes(lonePhoto.name));   // so the names are there to be lost
  for (const doc of [free('project'), still('project')]) {
    const [, attached, lone] = doc.project.assets, there = `/models/${pid}/${photo.id}.jpg`;
    assert.deepEqual([attached.id, attached.name, attached.url, attached.transform.scale], [photo.id, `${photo.id}.jpg`, there, 0.5]);
    assert.deepEqual([lone.id, lone.name, lone.url], [lonePhoto.id, `${lonePhoto.id}.png`, lonePhoto.url]);   // the author is known nowhere else any more
    assert.deepEqual(doc.contributions.find((c) => c.id === notes.reply.id).links, [{ kind: 'image', asset: photo.id, url: there, title: `${photo.id}.jpg` }]);
    assert.deepEqual(doc.contributions.find((c) => c.id === notes.orphan.id).links, [{ kind: 'image', asset: lost.id, url: `/models/${pid}/${lost.id}.png`, title: `${lost.id}.png` }]);   // removed since
  }
  for (const graph of [free('edm')['@graph'], still('edm')['@graph']]) {
    assert.deepEqual(graph.filter((n) => n['@id'] === `${base}/models/${pid}/${photo.id}.jpg`).map((n) => n['dc:title']), [`${photo.id}.jpg`, `${photo.id}.jpg`]);   // as a thing of the room and as a link
    assert.deepEqual(graph.find((n) => n['@id'].endsWith(`${notes.reply.id}#aggregation`))['edm:hasView'], [`${base}/models/${pid}/${photo.id}.jpg`]);
  }
  for (const steps of [free('steps').steps, still('steps').steps]) {
    assert.deepEqual(steps.filter((s) => [photo.id, lonePhoto.id, lost.id].includes(s.item)).map((s) => [s.kind, (s.after || s.before).name]), [['add', `${photo.id}.jpg`], ['add', `${lonePhoto.id}.png`], ['add', `${lost.id}.png`], ['move', `${lost.id}.png`], ['remove', `${lost.id}.png`]]);
    assert.deepEqual(steps.filter((s) => s.item === kept.id).map((s) => [s.kind, (s.after || s.before).name]), [['add', `${kept.id}.png`], ['move', `${kept.id}.png`], ['remove', `${kept.id}.png`]]);
    assert.deepEqual(steps.find((s) => s.kind === 'end').state.map((s) => s.name), ['chair P2.obj', `${photo.id}.jpg`, `${lonePhoto.id}.png`]);
  }
});

test('one person has one code in the whole file of all projects', () => {
  const doc = free('all');
  assert.equal(doc.form, 'voice-free'); assert.equal(doc.schema, 'glossy-xr/all/voice-free/0.2');
  const of = (id) => doc.projects.find((p) => p.project.id === id);
  assert.deepEqual(of(otherPid).contributions.map((c) => c.attribution), ['P1', 'P3']);           // the first contribution of all is in this project
  assert.deepEqual(of(pid).contributions.map((c) => c.attribution), ['P2', 'P3', 'P2', 'P3']);
  assert.equal(of(pid).withheldForConsent, 1); assert.equal(of(otherPid).withheldForConsent, 0);
});

test('the EDM records hold the words, the place, the time and a code, and no web resource for a recording', () => {
  const graph = free('edm')['@graph'], cho = graph.find((n) => n['@id'] === `${base}/api/projects/${pid}/annotations/${notes.root.id}`);
  assert.equal(graph[0]['glossy:form'], 'voice-free'); assert.equal(graph[0]['glossy:withheldForConsent'], 1);
  assert.equal(graph[0]['glossy:nativeRecord'], `${base}/api/projects/${pid}/export?voice=0`); assert.equal(cho['glossy:nativeRecord'], graph[0]['glossy:nativeRecord']);
  assert.equal(cho['dc:creator'], 'P2'); assert.equal(cho['dcterms:created'], at(5)); assert.equal(cho['edm:type'], 'TEXT');
  assert.deepEqual(cho['dc:description'], { '@value': 'the iron stove stood here', '@language': 'en' });
  assert.deepEqual(cho['glossy:anchor'], { x: 1.5, y: 0.9, z: -1.25, objectId: 'stove' });
  assert.match(cho['dcterms:provenance'], /Transcribed by whisper .* The recording is not in this file\.$/);
  assert.equal(graph.find((n) => n['@id'] === cho['dcterms:temporal'])['edm:begin'], '1950');
  assert.equal(graph.filter((n) => n['ebucore:duration']).length, 0);
  assert.deepEqual(Object.keys(graph.find((n) => n['@id'] === `${cho['@id']}#aggregation`)).filter((k) => k === 'edm:isShownBy'), []);
  assert.equal(graph.filter((n) => n['@id'].includes('/annotations/') && n['@type'] === 'edm:ProvidedCHO').length, 4);
});

test('the session log says who by a code and keeps what happened', () => {
  const [head, ...every] = lines(files.log.free.text), events = every.filter((e) => e.session !== MOVED);
  assert.equal(head.form, 'voice-free'); assert.equal(head.project, pid);
  assert.deepEqual(events.map((e) => e.kind), ['session:start', 'project:open', 'stats', 'error', 'record:saved', 'session:start', 'xr:end']);
  assert.equal(events[0].data.href, `/?project=${pid}&who=P2&talk=1`); assert.equal(events[5].data.href, '/?who=P5');   // after the withdrawn author and the reviewer
  assert.deepEqual(events[2].data, { presenting: true, fps: 72 }); assert.equal(events[3].data.message, 'could not load (recording) for P1');
  assert.deepEqual(events[4], full('events').find((e) => e.kind === 'record:saved' && e.data.id === notes.root.id));
  assert.deepEqual(free('events').events, every); assert.equal(every.length, events.length + 15); assert.equal(free('events').form, 'voice-free');
  const { sessions, form } = free('sessions');
  assert.equal(form, 'voice-free'); assert.equal(sessions.find((s) => s.session === SESSION).href, `/?project=${pid}&who=P2&talk=1`);
});

test('the steps keep what happened to the room, a removed model included', () => {
  const { form, steps, last } = free('steps');
  assert.equal(form, 'voice-free'); assert.equal(last, 14);
  assert.deepEqual(steps.slice(0, 5).map((s) => [s.n, s.kind]), [[1, 'add'], [2, 'add'], [3, 'heard'], [4, 'move'], [5, 'remove']]);
  assert.equal(steps[2].text, 'move the lamp please'); assert.deepEqual(steps[2].knew, { speaker: 'P2', heard_at: '(recording)', near: ['stove'], ray: [GAZE] });
  assert.equal(steps[3].item, model.id); assert.equal(steps[3].after.on, 'the chair of P2'); assert.deepEqual(steps[4].before.pos, [3, 0, 0]);
  const [header, ...rest] = lines(files.session.free.text);
  assert.deepEqual(header, { form: 'voice-free', session: SESSION, wearer: 'P2', clock: 'page', eyes: HEAD }); assert.deepEqual(rest, steps.slice(0, 11));   // up to the session's end
  assert.ok(files.steps.full.text.includes(ERASED));
});

test('the chat keeps its words and times, and the labels their answers', () => {
  const chat = free('chat');
  assert.equal(chat.form, 'voice-free');
  assert.deepEqual(chat.messages.map((m) => [m.role, m.text, m.t0, m.t1]), [['visitor', 'move the lamp please', 1000, 2500], ['operator', 'it is moved', null, null]]);
  const [head, ...labels] = lines(files.labels.free.text);
  assert.equal(head.form, 'voice-free'); assert.equal(head.proposalsWithheld, 2);
  assert.deepEqual(labels.map((l) => [l.remark, l.action, l.object, l.text, l.reviewer]), [[`${SESSION}-r1`, 'edited', 'lamp', 'the lamp was broken', 'P4']]);
});

test('the traces hold nothing of a voice, and the option changes nothing there', () => {
  for (const what of ['traces', 'trace']) { assert.equal(files[what].free.text, files[what].full.text); assert.deepEqual(found(files[what].full.text), []); }
  assert.equal(lines(files.trace.full.text).length, 1);
});

test('without the option every file has all of it, as the database holds it', async () => {
  const doc = full('project'), list = JSON.parse((await get(`/api/projects/${pid}/annotations`)).text), proposals = JSON.parse((await get(`/api/projects/${pid}/proposals`)).text);
  assert.deepEqual(Object.keys(doc), ['exportedAt', 'schema', 'project', 'contributions', 'proposals']); assert.equal(doc.schema, 'glossy-xr/project/0.5');
  assert.deepEqual(doc.project, JSON.parse((await get(`/api/projects/${pid}`)).text)); assert.deepEqual(doc.proposals, proposals);
  assert.deepEqual(doc.contributions, list.map((a) => ({ id: a.id, attribution: a.author, timestamp: a.createdAt, updatedAt: a.updatedAt, anchor: a.anchor, period: a.period, timeLayers: a.timeLayers, perspectives: a.perspectives, parent: a.parent, mode: a.mode, prompt: a.prompt, stage: a.stage,
    consent: a.consent, cloudConsent: a.cloudConsent, audio: a.audioUrl, durationMs: a.durationMs, language: a.transcription.language ?? null, transcript: a.transcript, words: a.transcription.words, pose: a.pose, poseSource: a.poseSource, hands: a.hands, levels: a.levels, links: a.links })));
  assert.equal(doc.contributions.length, 5);
  assert.deepEqual(Object.keys(full('all')), ['exportedAt', 'schema', 'projects']); assert.deepEqual(Object.keys(full('all').projects[0]), ['project', 'contributions', 'proposals']);
  const graph = full('edm')['@graph'], resource = graph.find((n) => n['@id'] === base + notes.root.audioUrl);
  assert.equal(resource['dc:format'], 'audio/webm'); assert.equal(resource['dc:creator'], FIRST); assert.equal(graph[0]['glossy:form'], undefined);
  assert.equal(graph.find((n) => n['@id'].endsWith(`${notes.root.id}#aggregation`))['edm:isShownBy'], base + notes.root.audioUrl);
  assert.ok(Array.isArray(full('events')) && Array.isArray(full('sessions')) && Array.isArray(full('chat')));
  assert.deepEqual(lines(files.log.full.text), full('events')); assert.equal(full('events').length, 25);
  assert.deepEqual(Object.keys(full('steps')), ['steps', 'last']); assert.equal(lines(files.session.full.text)[0].wearer, FIRST); assert.equal(lines(files.labels.full.text).length, 2);
});

test('an address without a voice-free form refuses the option instead of giving the full form', async () => {
  const source = fs.readFileSync(path.join(ROOT, 'server/index.js'), 'utf8');
  const addresses = [...source.matchAll(/^app\.get\('(\/api[^']*)'/gm)].map((m) => m[1]);
  assert.ok(addresses.length > 20, 'the addresses are read from the server');
  const answered = [];
  for (const a of addresses) {
    const at = a.replace(':id', pid).replace(':pid', `${SESSION}-r1`).replace(':session', TRACED).replace(':file', `${SESSION}-0.webm`);
    const r = await get(`${at}?voice=0`);
    if (r.status === 400) assert.match(JSON.parse(r.text).error, /no voice-free form/); else { answered.push(a.replace('/api/projects/:id', '')); assert.equal(r.status, 200, a); assert.deepEqual(found(r.text), [], a); }
  }
  assert.deepEqual(answered.sort(), ['/api/export', '/chat', '/events', '/export', '/proposals/labels', '/sessions', '/steps', '/steps.jsonl', '/traces', '/traces/:session']);
  for (const v of ['voice=1', 'voice=', 'voice=no', 'voice=0&voice=0', 'movement=0', 'voice=0&movement=1', 'voice=0&movement=', 'voice=1&movement=0']) assert.equal((await get(`/api/projects/${pid}/export?${v}`)).status, 400, v);
  for (const a of addresses) { const r = await get(`${a.replace(':id', pid).replace(':pid', `${SESSION}-r1`).replace(':session', TRACED).replace(':file', `${SESSION}-0.webm`)}?movement=0`); assert.equal(r.status, 400, a); }   // movement alone never gives the full form
});

test('names: spelling, whole words, and what stays', () => {
  const note = (author, min, more) => ({ id: `n${min}`, project: 'p', author, createdAt: at(min), consent: true, anchor: {}, links: [], ...more });
  const vf = createVoiceFree({ notes: [note('Ada', 2), note('Ada Quill', 1), note(' ADA ', 3), note('Can (guest)', 4)], sessionOf: () => undefined });
  assert.deepEqual(['Ada', 'Ada Quill', 'ada', 'Can (guest)', 'nobody', null, ''].map(vf.code), ['P2', 'P1', 'P2', 'P3', 'P?', null, null]);
  const said = (s) => vf.session({ x: s }).x;
  assert.equal(said("Ada Quill's lamp, ada_lamp.png, Adam, Can (guest)"), "P1's lamp, P2_lamp.png, Adam, P3");
  assert.equal(said('/a?q=%20Ada%20Quill&display_name=Ada+Quill#x'), '/a?q=%20P1&who=P1#x');
  assert.equal(said('/a?name=Stranger'), '/a?who=P?');
  assert.deepEqual(vf.session({ text: 'Ada was here', words: [{ w: 'Ada' }], kind: 'ada' }), { text: 'Ada was here', words: [{ w: 'Ada' }], kind: 'P2' });
  // a video in the room is a model file, not a recording
  const p = vf.project({ name: 'x', script: null, assets: [{ name: 'film.webm', url: '/models/p/1/film.webm' }] });
  assert.equal(p.assets[0].url, '/models/p/1/film.webm'); assert.equal(p.assets[0].name, 'film.webm');
  assert.equal(vf.step({ n: 1, kind: 'add', before: null, after: { name: 'film.webm' } }).after.name, 'film.webm');
  assert.equal(vf.step({ n: 1, kind: 'heard', after: { name: 'film.webm' } }).after.name, '(recording)');   // in a program's own step nobody knows that
  // an image that was deleted for good is in the steps only
  const gone = vf.step({ n: 1, kind: 'add', item: 'i9', after: { name: 'a.JPG (Somebody)' }, state: [{ name: 'a.JPG (Somebody)' }] });
  assert.deepEqual([gone.after, gone.state], [{ name: 'i9.jpg' }, [{ name: '(image)' }]]);
  assert.equal(vf.note(note('Ada', 5, { links: [{ kind: 'url', url: '/models/p/1/film.webm' }, { kind: 'url', url: '/api/projects/p/proposals/r1/audio' }, { kind: 'image', asset: 'a1' }] })).links.length, 2);
});

test('remarks of a session with a withdrawn note are left out, and all of the project when the log does not tell the session', () => {
  const note = { id: 'n', project: 'p', author: 'Ada', createdAt: at(0), consent: false }, list = [{ id: 1, project: 'p', session: 's1' }, { id: 2, project: 'p', session: 's2' }, { id: 3, project: 'q', session: 's1' }];
  const open = (session, consent = false) => createVoiceFree({ notes: [{ ...note, consent }], sessionOf: () => session }).openProposals(list).map((p) => p.id);
  assert.deepEqual(open('s1'), [2, 3]); assert.deepEqual(open(undefined), [3]); assert.deepEqual(open('s1', true), [1, 2, 3]);
});
