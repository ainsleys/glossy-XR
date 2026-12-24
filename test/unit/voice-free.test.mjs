// node --test: the voice-free form (?voice=0, server/voice-free.js) of everything the server gives out. One project holds a
// voice in every place that can hold one, under made-up names that nothing else could contain; each file is then searched
// as text for them. What must stay is asserted too, and that without the option every file still has all of it.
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
const FIRST = 'Zyxwulf Qarrabi', SECOND = 'Ühtrød Vöxnil', GONE = 'Mirobelk Tanzuk', REVIEWER = 'Oskbrand Jelu', GUEST = 'Fennwick Ödrup', ELSEWHERE = 'Brisolde Kwat';
const NAMES = [FIRST, SECOND, GONE, REVIEWER, GUEST, ELSEWHERE];
const SESSION = 'zqsessa1', SESSION_GONE = 'zqsessb2', TRACED = 'zqsessc3';
const LEVELS = { mean: 0.31713, peak: 0.82919, floor: 0.02717 };
const at = (min) => new Date(Date.UTC(2030, 0, 1, 8, min)).toISOString();

let dir, server, base, pid, otherPid, notes, model, recordings;
const files = {};                                                             // what each address gave: { full, free }, as text

async function get(at) { const res = await fetch(base + at); return { status: res.status, type: res.headers.get('content-type') || '', disposition: res.headers.get('content-disposition') || '', text: await res.text() }; }
async function send(method, at, body) {
  const res = await fetch(`${base}/api/projects/${pid}${at}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const text = await res.text();
  assert.ok(res.ok, `${method} ${at}: ${res.status} ${text}`);
  return text && JSON.parse(text);
}
const lines = (text) => text.trimEnd().split('\n').map((l) => JSON.parse(l));
const free = (what) => JSON.parse(files[what].free.text), full = (what) => JSON.parse(files[what].full.text);

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glossy-voice-free-'));
  const db = openDb(dir);
  pid = db.projects.create({ name: `The house of ${FIRST}` }).id;
  otherPid = db.projects.create({ name: 'annex' }).id;
  db.projects.update(pid, { script: { questions: [{ id: 'q1', text: 'What was here?', audio: '/audio/zqquestion.webm' }], askedBy: REVIEWER } });
  const note = (project, id, author, min, more = {}) => db.annotations.create(project, {
    id, author, createdAt: at(min), x: 1.5, y: 0.9, z: -1.25, objectId: 'stove', layer: 'draft', audioUrl: `/audio/${id}.webm`, durationMs: 1200, consent: true, levels: LEVELS,
    pose: [{ t: 0, p: [0.4, 1.6, 0.6], q: [0, 0, 0, 1] }], poseSource: 'xr', transcriptStatus: 'done', ...more });
  // the second author speaks first, so the codes cannot follow the alphabet or the order of the rows
  const root = note(pid, 'zqnote-root', FIRST, 5, { period: { from: '1950', to: '1965', label: `years of ${SECOND}` }, layer: `${FIRST} draft`, prompt: 'What was here?', mode: 'interview' });
  const early = note(pid, 'zqnote-early', SECOND, 1);
  const reply = note(pid, 'zqnote-reply', SECOND, 7, { parent: root.id });
  const gone = note(pid, 'zqnote-gone', GONE, 3);
  const orphan = note(pid, 'zqnote-orphan', FIRST, 9, { parent: gone.id });
  note(otherPid, 'zqnote-other', ELSEWHERE, 0); note(otherPid, 'zqnote-other2', FIRST, 2);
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
  await send('POST', '/traces', { session: TRACED, frames: [{ t: 1, head: [0, 1.6, 0, 0, 0, 0, 1], rig: [0, 0, 0, 0], l: null, r: null, lray: null, rray: null, push: 0 }] });

  // proposals of both sessions, one of each reviewed
  for (const session of [SESSION, SESSION_GONE]) {
    const text = session === SESSION ? 'the lamp is broken' : 'secretly withdrawn sentence';
    await send('POST', '/proposals', { schema: 'glossy-xr/proposals/0', project: pid, session, audio: { file: `${session}-0.webm`, t0: 0 }, made_by: { pipeline: 'p1', run_by: REVIEWER },
      remarks: [1, 2].map((n) => ({ id: `${session}-r${n}`, t0: 1000, t1: 2000, text, words: [{ w: 'lamp', t: 1000, level: 0.5 }], levels: LEVELS, speaker: FIRST, proposal: { kind: 'note', keep: true, object: 'lamp' } })) });
  }
  for (const p of JSON.parse((await get(`/api/projects/${pid}/proposals`)).text)) {
    assert.ok(p.clip, 'the remark has a clip in the full form');
    if (p.id.endsWith('r1')) await send('PATCH', `/proposals/${p.id}`, { action: 'edit', rev: p.rev, text: 'the lamp was broken', by: REVIEWER, seconds: 3 });
  }

  // a session of steps: a model named after a person is added, moved, and removed and kept
  await send('POST', '/steps/header', { session: SESSION, wearer: FIRST, audio: `${SESSION}-0.webm`, clock: 'page' });
  const fd = new FormData(); fd.append('model', new Blob(['v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n']), `lamp of ${SECOND}.obj`); fd.append('transform', JSON.stringify({ x: 1 }));
  model = await (await fetch(`${base}/api/projects/${pid}/assets`, { method: 'POST', body: fd })).json();
  const stays = new FormData(); stays.append('model', new Blob(['v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n']), `chair ${FIRST}.obj`); stays.append('transform', JSON.stringify({ x: 2 }));
  assert.equal((await fetch(`${base}/api/projects/${pid}/assets`, { method: 'POST', body: stays })).status, 201);
  await send('POST', '/steps', { kind: 'heard', who: 'person', t: 1500, text: 'move the lamp please', knew: { speaker: FIRST, clip: '/audio/zqchat.ogg', heard_at: 'zqheard.wav', near: ['stove'] } });
  await send('PATCH', `/assets/${model.id}`, { transform: { x: 3 }, step: { request: 'r1', on: `the chair of ${FIRST}`, relation: 'beside' } });
  await send('DELETE', `/assets/${model.id}`, { step: { request: 'r2' } });

  recordings = [...Object.values(notes).map((n) => n.audioUrl), '/audio/zqchat.ogg', '/audio/zqspeech.m4a', '/audio/zqquestion.webm', `${SESSION}-0.webm`, `${SESSION_GONE}-0.webm`];
  const p = `/api/projects/${pid}`;
  for (const [what, address] of Object.entries({
    project: `${p}/export`, all: '/api/export', edm: `${p}/export?format=edm`, log: `${p}/events?format=ndjson`, events: `${p}/events`, sessions: `${p}/sessions`,
    steps: `${p}/steps`, session: `${p}/steps.jsonl`, chat: `${p}/chat`, labels: `${p}/proposals/labels`, traces: `${p}/traces`, trace: `${p}/traces/${TRACED}`,
  })) files[what] = { full: await get(address), free: await get(address + (address.includes('?') ? '&' : '?') + 'voice=0') };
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
  assert.equal(doc.form, 'voice-free'); assert.equal(doc.schema, 'glossy-xr/project/voice-free/0.1'); assert.equal(Object.keys(doc)[0], 'form');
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
    attribution: 'P2', layer: 'P2 draft', period: { from: '1950', to: '1965', label: 'years of P1' }, links: [{ kind: 'image', url: 'https://example.org/stove.png', title: 'photo by P1' }] });
  assert.deepEqual(c.anchor, { x: 1.5, y: 0.9, z: -1.25, objectId: 'stove' }); assert.equal(c.words.length, 5); assert.equal(c.pose.length, 1);
  assert.equal(doc.project.name, 'The house of P2'); assert.deepEqual(doc.project.script.questions, [{ id: 'q1', text: 'What was here?' }]);
  assert.deepEqual(doc.proposals.map((p) => [p.id, p.text, p.words, p.speaker, p.review?.by ?? null, p.review?.text ?? null]), [
    [`${SESSION}-r1`, 'the lamp is broken', [{ w: 'lamp', t: 1000 }], 'P2', 'P4', 'the lamp was broken'], [`${SESSION}-r2`, 'the lamp is broken', [{ w: 'lamp', t: 1000 }], 'P2', null, null]]);
});

test('one person has one code in the whole file of all projects', () => {
  const doc = free('all');
  assert.equal(doc.form, 'voice-free'); assert.equal(doc.schema, 'glossy-xr/all/voice-free/0.1');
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
  const [head, ...events] = lines(files.log.free.text);
  assert.equal(head.form, 'voice-free'); assert.equal(head.project, pid);
  assert.deepEqual(events.map((e) => e.kind), ['session:start', 'project:open', 'stats', 'error', 'record:saved', 'session:start', 'xr:end']);
  assert.equal(events[0].data.href, `/?project=${pid}&who=P2&talk=1`); assert.equal(events[5].data.href, '/?who=P5');   // after the withdrawn author and the reviewer
  assert.deepEqual(events[2].data, { presenting: true, fps: 72 }); assert.equal(events[3].data.message, 'could not load (recording) for P1');
  assert.deepEqual(events[4], full('events').find((e) => e.kind === 'record:saved' && e.data.id === notes.root.id));
  assert.deepEqual(free('events').events, events); assert.equal(free('events').form, 'voice-free');
  const { sessions, form } = free('sessions');
  assert.equal(form, 'voice-free'); assert.equal(sessions.find((s) => s.session === SESSION).href, `/?project=${pid}&who=P2&talk=1`);
});

test('the steps keep what happened to the room, a removed model included', () => {
  const { form, steps, last } = free('steps');
  assert.equal(form, 'voice-free'); assert.equal(last, 5);
  assert.deepEqual(steps.map((s) => [s.n, s.kind]), [[1, 'add'], [2, 'add'], [3, 'heard'], [4, 'move'], [5, 'remove']]);
  assert.equal(steps[2].text, 'move the lamp please'); assert.deepEqual(steps[2].knew, { speaker: 'P2', heard_at: '(recording)', near: ['stove'] });
  assert.equal(steps[3].item, model.id); assert.equal(steps[3].after.on, 'the chair of P2'); assert.deepEqual(steps[4].before.pos, [3, 0, 0]);
  const [header, ...rest] = lines(files.session.free.text);
  assert.deepEqual(header, { form: 'voice-free', session: SESSION, wearer: 'P2', clock: 'page' }); assert.deepEqual(rest, steps);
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
  assert.deepEqual(Object.keys(doc), ['exportedAt', 'schema', 'project', 'contributions', 'proposals']); assert.equal(doc.schema, 'glossy-xr/project/0.4');
  assert.deepEqual(doc.project, JSON.parse((await get(`/api/projects/${pid}`)).text)); assert.deepEqual(doc.proposals, proposals);
  assert.deepEqual(doc.contributions, list.map((a) => ({ id: a.id, attribution: a.author, timestamp: a.createdAt, anchor: a.anchor, period: a.period, parent: a.parent, mode: a.mode, prompt: a.prompt, layer: a.layer,
    consent: a.consent, cloudConsent: a.cloudConsent, audio: a.audioUrl, durationMs: a.durationMs, language: a.transcription.language ?? null, transcript: a.transcript, words: a.transcription.words, pose: a.pose, poseSource: a.poseSource, hands: a.hands, levels: a.levels, links: a.links })));
  assert.equal(doc.contributions.length, 5);
  assert.deepEqual(Object.keys(full('all')), ['exportedAt', 'schema', 'projects']); assert.deepEqual(Object.keys(full('all').projects[0]), ['project', 'contributions', 'proposals']);
  const graph = full('edm')['@graph'], resource = graph.find((n) => n['@id'] === base + notes.root.audioUrl);
  assert.equal(resource['dc:format'], 'audio/webm'); assert.equal(resource['dc:creator'], FIRST); assert.equal(graph[0]['glossy:form'], undefined);
  assert.equal(graph.find((n) => n['@id'].endsWith(`${notes.root.id}#aggregation`))['edm:isShownBy'], base + notes.root.audioUrl);
  assert.ok(Array.isArray(full('events')) && Array.isArray(full('sessions')) && Array.isArray(full('chat')));
  assert.deepEqual(lines(files.log.full.text), full('events')); assert.equal(full('events').length, 10);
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
  for (const v of ['voice=1', 'voice=', 'voice=no', 'voice=0&voice=0']) assert.equal((await get(`/api/projects/${pid}/export?${v}`)).status, 400, v);
});

test('names: spelling, whole words, and what stays', () => {
  const note = (author, min, more) => ({ id: `n${min}`, project: 'p', author, createdAt: at(min), consent: true, anchor: {}, links: [], ...more });
  const vf = createVoiceFree({ notes: [note('Ada', 2), note('Ada Quill', 1), note(' ADA ', 3), note('Can (guest)', 4)], sessionOf: () => undefined });
  assert.deepEqual(['Ada', 'Ada Quill', 'ada', 'Can (guest)', 'nobody', null, ''].map(vf.code), ['P2', 'P1', 'P2', 'P3', 'P?', null, null]);
  const said = (s) => vf.session({ x: s }).x;
  assert.equal(said("Ada Quill's lamp, ada_lamp.png, Adam, Can (guest)"), "P1's lamp, P2_lamp.png, Adam, P3");
  assert.equal(said('/a?q=%20Ada%20Quill&display_name=Ada+Quill#x'), '/a?q=%20P1&who=P1#x');
  assert.equal(said('/a?name=Stranger'), '/a?who=P?');
  assert.deepEqual(vf.session({ text: 'Ada was here', words: [{ w: 'Ada' }], kind: 'ada' }), { text: 'Ada was here', words: [{ w: 'Ada' }], kind: 'ada' });
  // a video in the room is a model file, not a recording
  const p = vf.project({ name: 'x', script: null, assets: [{ name: 'film.webm', url: '/models/p/1/film.webm' }] });
  assert.equal(p.assets[0].url, '/models/p/1/film.webm'); assert.equal(p.assets[0].name, 'film.webm');
  assert.equal(vf.step({ n: 1, before: null, after: { name: 'film.webm' } }).after.name, 'film.webm');
  assert.equal(vf.note(note('Ada', 5, { links: [{ kind: 'url', url: '/models/p/1/film.webm' }, { kind: 'url', url: '/api/projects/p/proposals/r1/audio' }, { kind: 'image', asset: 'a1' }] })).links.length, 2);
});

test('remarks of a session with a withdrawn note are left out, and all of the project when the log does not tell the session', () => {
  const note = { id: 'n', project: 'p', author: 'Ada', createdAt: at(0), consent: false }, list = [{ id: 1, project: 'p', session: 's1' }, { id: 2, project: 'p', session: 's2' }, { id: 3, project: 'q', session: 's1' }];
  const open = (session, consent = false) => createVoiceFree({ notes: [{ ...note, consent }], sessionOf: () => session }).openProposals(list).map((p) => p.id);
  assert.deepEqual(open('s1'), [2, 3]); assert.deepEqual(open(undefined), [3]); assert.deepEqual(open('s1', true), [1, 2, 3]);
});
