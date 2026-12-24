// node --test: a deleted project leaves nothing (server/project-files.js, DELETE /api/projects/:id). Two projects are
// filled with one of everything the server stores; one is deleted. The checks read every table by the database's own list
// of tables, the whole data folder, and every address that answered before. Then: what is under way while the project is
// deleted, a deletion that fails half way, files that two projects name, and ids and names that point elsewhere.
//
// `say` and `ffmpeg` are small scripts here, which copy their input and can be held back, and the transcriber is a server
// of this test, so the test needs no installed program and decides what happens first.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { io } from 'socket.io-client';
import { openDb } from '../../server/db.js';
import { createModelFiles } from '../../server/models.js';
import { createProjectFiles } from '../../server/project-files.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const top = fs.mkdtempSync(path.join(os.tmpdir(), 'glossy-delete-')), dir = path.join(top, 'data'), bin = path.join(top, 'bin');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, fn) { for (let i = 0; i < 500; i++) { const v = await fn(); if (v) return v; await sleep(20); } assert.fail(`waited in vain: ${what}`); }

// A program is held back while the file `hold-<what>` is there, and leaves `at-<what>` when it has come that far.
const hold = (what) => { fs.writeFileSync(path.join(top, `hold-${what}`), ''); fs.rmSync(path.join(top, `at-${what}`), { force: true }); };
const release = (what) => fs.rmSync(path.join(top, `hold-${what}`), { force: true });
const reached = (what) => until(`${what} runs`, () => fs.existsSync(path.join(top, `at-${what}`)));
const WAIT = (what) => `: > "${top}/at-${what}"; while [ -e "${top}/hold-${what}" ]; do sleep 0.02; done`;
const SAY = `#!/bin/sh
[ "$1" = "-v" ] && exit 0
for last; do :; done
while [ "$1" != "-o" ]; do shift; done
printf %s "$last" > "$2"
${WAIT('say')}
`;
const FFMPEG = `#!/bin/sh
[ "$1" = "-version" ] && exit 0
case "$*" in *pipe:1*) ${WAIT('probe')}; echo out_time_us=60000000; exit 0;; esac
for last; do :; done
while [ "$1" != "-i" ]; do shift; done
cat "$2" > "$last" || exit 1
case "$last" in *.tmp) ${WAIT('cut')};; esac
exit 0
`;

let base, server, stub, port;
const sockets = [];           // closed at the end also when a test fails: an open one tries to connect again for ever
const connect = () => { const s = io(base, { transports: ['websocket'] }); sockets.push(s); return s; };
const heard = [];             // what the transcriber was sent
let answer = Promise.resolve();   // it answers when this is done
async function start(args = []) {
  server = spawn(process.execPath, [...args, '--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], {
    env: { ...process.env, TMPDIR: top, PORT: String(port), GLOSSY_DATA: dir, NODE_ENV: 'test', PATH: `${bin}:${process.env.PATH}`, FFMPEG: path.join(bin, 'ffmpeg'), GLOSSY_TTS_VOICE: '',
      GLOSSY_TRANSCRIBE: 'openai', GLOSSY_TRANSCRIBE_FALLBACK: '', OPENAI_API_KEY: 'made-up', OPENAI_BASE_URL: `http://127.0.0.1:${stub.address().port}` }, stdio: 'ignore',
  });
  await until('the server answers', () => fetch(`${base}/api/health`).then((r) => r.ok, () => false));
}
async function stop(signal) { if (!server || server.exitCode !== null || server.signalCode) return; const gone = once(server, 'exit'); server.kill(signal); await gone; }
before(async () => {
  fs.mkdirSync(bin); fs.mkdirSync(dir);
  fs.writeFileSync(path.join(bin, 'say'), SAY, { mode: 0o755 }); fs.writeFileSync(path.join(bin, 'ffmpeg'), FFMPEG, { mode: 0o755 });
  stub = http.createServer(async (req, res) => {
    const parts = []; for await (const c of req) parts.push(c);
    heard.push(Buffer.concat(parts).toString()); await answer;
    res.setHeader('content-type', 'application/json'); res.end('{"text":"a chair by the wall","language":"english","words":[]}');
  }).listen(0, '127.0.0.1');
  await once(stub, 'listening');
  port = await new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  base = `http://127.0.0.1:${port}`;
  await start();
});
after(async () => {
  try { for (const s of sockets) s.close(); await stop('SIGKILL'); stub?.closeAllConnections(); stub?.close(); }
  finally { fs.rmSync(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }   // a script that was held back may still write its last file
});

// ---- helpers -------------------------------------------------------------------------------------------------------

const send = async (method, url, body, want = [200, 201, 202]) => {
  const res = await fetch(base + url, { method, ...(body instanceof FormData || Buffer.isBuffer(body) ? { body } : body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  if (want) assert.ok(want.includes(res.status), `${method} ${url}: ${res.status}`);
  return res.status === 204 ? null : res.json();
};
const form = (fields, files) => { const fd = new FormData(); for (const [k, v] of Object.entries(fields)) fd.append(k, v); for (const [k, text, name, type] of files) fd.append(k, new Blob([text], { type }), name); return fd; };
const sound = (text) => [['audio', text, 'clip', 'audio/webm']];
const NOTE = { x: 1, y: 1, z: 1, author: 'Tester', consent: 'true' };
const newProject = async (name) => (await send('POST', '/api/projects', { name })).id;
const status = async (url) => { const r = await fetch(base + url); await r.arrayBuffer(); return r.status; };
const read = (file) => { try { return fs.readFileSync(file, 'latin1'); } catch (e) { if (e.code === 'ENOENT') return ''; throw e; } };   // the server may delete it just now
/** Every file and folder under the data folder but the database, as path from there -> content (null for a folder). */
const tree = () => Object.fromEntries(fs.readdirSync(dir, { recursive: true, withFileTypes: true })
  .map((e) => { const file = path.join(e.parentPath, e.name); return [path.relative(dir, file), e.isFile() ? read(file) : null]; }).filter(([p]) => !p.startsWith('glossy.db')));
/** Every row of every table, by the database's own list of tables. */
function tables() {
  const db = new DatabaseSync(path.join(dir, 'glossy.db'), { readOnly: true, timeout: 5000 });
  try { return Object.fromEntries(db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name <> 'sqlite_sequence'`).all().map(({ name }) => [name, db.prepare(`SELECT * FROM "${name}"`).all()])); } finally { db.close(); }
}
const rowsWith = (text) => Object.entries(tables()).flatMap(([name, rows]) => rows.filter((r) => JSON.stringify(r).includes(text)).map((r) => `${name} ${JSON.stringify(r).slice(0, 120)}`));
const filesWith = (text) => Object.entries(tree()).filter(([p, content]) => p.includes(text) || content?.includes(text)).map(([p]) => p);
const rowsOf = (id) => Object.fromEntries(Object.entries(tables()).map(([name, rows]) => [name, rows.filter((r) => r.project_id === id || (name === 'projects' && r.id === id))]));
const settled = (id) => until('nothing is waiting for the transcriber', () => { const t = rowsOf(id); return !t.annotations.some((a) => a.transcript_status === 'pending') && !t.chat.some((c) => c.status === 'pending' || (c.role === 'operator' && !c.audio_url)); });

const remark = (id, t0) => ({ id, t0, t1: t0 + 1000, text: 'the lamp', proposal: { kind: 'note', keep: true, object: 'lamp', ranked: ['lamp'], confidence: 0.7 } });
/** One of everything. Every file holds `mark`, and so does a text of every kind of row. Returns the project's id and the addresses that answer for it. */
async function fill(mark) {
  const id = await newProject(`${mark} project`), p = `/api/projects/${id}`, session = `s-${mark}`;
  const note = await send('POST', `${p}/annotations`, form({ ...NOTE, author: mark }, sound(`${mark} note`)));
  const reply = await send('POST', `${p}/annotations`, form({ ...NOTE, author: mark, parent: note.id }, [['audio', `${mark} reply`, 'clip', 'audio/ogg']]));
  const spoken = await send('POST', `${p}/chat/audio`, form({ session }, sound(`${mark} spoken message`)));
  await send('POST', `${p}/chat`, { text: `${mark} operator`, speak: true, session });
  const obj = (n) => form({ name: mark, transform: '{"x":1}' }, [['model', `# ${mark} ${n}\nv 0 0 0\n`, `${mark}.obj`], ['files', `# ${mark} material\n`, `${mark}.mtl`]]);
  const kept = await send('POST', `${p}/assets`, obj('in the room')), removed = await send('POST', `${p}/assets`, obj('removed and kept')), marked = await send('POST', `${p}/assets`, obj('to be cleared'));
  await send('DELETE', `${p}/assets/${removed.id}`);
  // a time layer and a perspective with a note and an asset in them, and an asset of the note that was deleted for good, whose tie to the note is kept
  const layer = await send('POST', `${p}/time-layers`, { name: `${mark} layer`, names: { tr: mark }, period: { label: mark } }), view = await send('POST', `${p}/perspectives`, { name: `${mark} view`, description: mark });
  for (const at of [`annotations/${note.id}`, `assets/${kept.id}`]) await send('PATCH', `${p}/${at}`, { timeLayers: [layer.id], perspectives: [view.id] });
  const purged = await send('POST', `${p}/assets`, obj('deleted for good')); await send('PATCH', `${p}/assets/${purged.id}`, { noteId: note.id }); await send('DELETE', `${p}/assets/${purged.id}?purge=1`);
  // from before uploads had folders, and one whose clearing was interrupted: no route makes these any more
  fs.writeFileSync(path.join(dir, 'models', id, 'old.obj'), `# ${mark} old\n`); fs.writeFileSync(path.join(dir, 'models', id, 'old.png'), `${mark} old texture`);
  const db = new DatabaseSync(path.join(dir, 'glossy.db'), { timeout: 5000 });
  db.prepare(`INSERT INTO assets (id, project_id, url, type, name, transform, created_at) VALUES (?, ?, ?, 'obj', ?, '{}', '2026-01-01')`).run(`old-${mark}`, id, `/models/${id}/old.obj`, mark);
  db.prepare(`UPDATE assets SET removed_at = '2026-01-01', clearing_at = '2026-01-01' WHERE id = ?`).run(marked.id);
  db.close();
  await send('POST', `${p}/events`, { session, events: [{ t: 0, kind: 'session:start', data: { mark } }] });
  await send('POST', `${p}/traces`, { session, frames: [{ t: 0, mark }] });
  for (const part of [0, 1]) await send('POST', `${p}/session-audio/${session}?part=${part}&seq=0`, Buffer.from(`${mark} recording ${part}`));
  fs.writeFileSync(path.join(dir, 'session-audio', id, `${session}-2.json.tmp`), `{"mark":"${mark}"}`);   // the server was stopped while it wrote this
  await send('POST', `${p}/steps/header`, { session, mark }); await send('POST', `${p}/steps`, { kind: 'heard', text: mark });
  await send('POST', `${p}/proposals`, { schema: 'glossy-xr/proposals/0', project: id, session, audio: { file: `${session}-0.webm`, t0: 0 }, remarks: [remark(`${mark}-r1`, 5000), remark(`${mark}-r2`, 9000)] });
  const list = await send('GET', `${p}/proposals`);
  await send('PATCH', `${p}/proposals/${mark}-r1`, { action: 'accept', rev: list[0].rev, target: 'object', object: 'lamp', kind: 'note', keep: true, by: mark });
  assert.equal(await status(list[0].clip.url), 200);           // cut now
  fs.writeFileSync(path.join(dir, 'proposal-audio', id, 'half.tmp'), `${mark} half a cut`);
  await settled(id);
  const chat = await send('GET', `${p}/chat`);
  const urls = ['', '/annotations', '/assets', '/chat', '/events', '/sessions', '/traces', `/traces/${session}`, '/session-audio', `/session-audio/${session}-0.webm`, `/session-audio/${session}-1.webm`,
    '/proposals', '/proposals/files', '/proposals/stats', '/proposals/labels', `/proposals/${mark}-r1/audio`, '/steps', '/steps.jsonl', '/export', '/export?format=edm', '/export?voice=0', '/export?voice=0&movement=0', '/time-layers', `/time-layers/${layer.id}`, '/perspectives', `/perspectives/${view.id}`].map((u) => p + u);
  urls.push(note.audioUrl, reply.audioUrl, spoken.audioUrl, chat.find((c) => c.role === 'operator').audioUrl, kept.url, kept.url.replace('.obj', '.mtl'), `/models/${id}/old.obj`, `/models/${id}/old.png`);
  return { id, urls, note, session };
}
/** A request whose body comes in two pieces. Resolves once the server's route has begun; `finish` sends the rest. */
async function slowly(url, headers, first, rest) {
  const req = http.request(base + url, { method: 'POST', headers: { ...headers, expect: '100-continue', 'content-length': Buffer.byteLength(first) + Buffer.byteLength(rest) } });
  const answered = once(req, 'response').then(([res]) => { res.resume(); return res.statusCode; });
  req.flushHeaders(); await once(req, 'continue');
  await new Promise((r) => req.write(first, r));
  return { finish: () => { req.end(rest); return answered; } };
}
const multipart = (parts) => parts.map(([head, text]) => `--cut\r\nContent-Disposition: form-data; ${head}\r\n\r\n${text}`).join('\r\n');
const file = (field, name, type) => `name="${field}"; filename="${name}"\r\nContent-Type: ${type}`;

// ---- tests ---------------------------------------------------------------------------------------------------------

test('a deleted project leaves no row, no file and no address, and another project keeps all of its own', async () => {
  const a = await fill('zebrafirst'), b = await fill('zebrasecond');
  fs.writeFileSync(path.join(dir, 'annotations.json.imported'), JSON.stringify([{ id: a.note.id, author: 'zebrafirst', audioUrl: a.note.audioUrl }]));   // as after the import of the oldest store
  // The made-up project must hold something of every kind. A table or a folder that is added later fails here until it is in `fill`.
  const had = rowsOf(a.id);
  assert.deepEqual(Object.keys(had).filter((t) => !had[t].length), [], 'a table without a row of the made-up project');
  const files = filesWith('zebrafirst');
  for (const folder of ['audio', 'models', 'session-audio', 'traces', 'proposal-audio']) assert.ok(files.some((f) => f.startsWith(`${folder}/`)), folder);
  assert.deepEqual(fs.readdirSync(dir).filter((n) => !n.startsWith('glossy.db')).sort(), ['annotations.json.imported', 'audio', 'models', 'proposal-audio', 'session-audio', 'traces']);
  assert.equal(files.filter((f) => f.startsWith('audio/')).length, 4);
  for (const u of [...a.urls, ...b.urls]) assert.equal(await status(u), 200, u);
  const rowsB = rowsOf(b.id), filesB = Object.fromEntries(Object.entries(tree()).filter(([p]) => filesWith('zebrasecond').includes(p)));

  assert.equal((await fetch(`${base}/api/projects/${a.id}`, { method: 'DELETE' })).status, 204);

  for (const text of [a.id, 'zebrafirst']) { assert.deepEqual(rowsWith(text), [], text); assert.deepEqual(filesWith(text), [], text); }
  for (const f of files) assert.equal(fs.existsSync(path.join(dir, f)), false, f);
  // nor are its texts left in the free space of the database, or in the log beside it
  for (const f of fs.readdirSync(dir).filter((n) => n.startsWith('glossy.db'))) assert.equal(fs.readFileSync(path.join(dir, f)).includes('zebrafirst'), false, f);
  for (const u of a.urls) assert.equal(await status(u), 404, u);
  assert.ok(!(await send('GET', '/api/projects')).some((p) => p.id === a.id)); assert.doesNotMatch(JSON.stringify(await send('GET', '/api/export')), /zebrafirst/);
  const socket = connect(), refused = once(socket, 'error:project');
  socket.emit('join', { project: a.id }); assert.deepEqual(await refused, [{ project: a.id }]); socket.close();
  assert.equal((await fetch(`${base}/api/projects/${a.id}`, { method: 'DELETE' })).status, 404);

  assert.deepEqual(rowsOf(b.id), rowsB);
  const now = tree(); for (const [p, content] of Object.entries(filesB)) assert.equal(now[p], content, p);
  for (const u of b.urls) assert.equal(await status(u), 200, u);

  // what a page that is still open goes on to send
  const p = `/api/projects/${a.id}`, before = tree();
  for (const [url, body] of [['/events', { session: a.session, events: [{ t: 1, kind: 'x' }] }], ['/traces', { session: a.session, frames: [{ t: 1 }] }], [`/session-audio/${a.session}?part=0&seq=1`, Buffer.from('more')], [`/session-audio/${a.session}?part=5&seq=0`, Buffer.from('new part')],
    ['/annotations', form(NOTE, sound('late'))], ['/chat/audio', form({}, sound('late'))], ['/chat', { text: 'late', speak: true }], ['/assets', form({}, [['model', 'v 0 0 0\n', 'late.obj']])], ['/steps', { kind: 'end' }], ['/steps/header', {}], ['/control', { action: 'stop' }], ['/time-layers', { name: 'late' }], ['/perspectives', { name: 'late' }]]) {
    assert.equal((await fetch(`${base}${p}${url}`, { method: 'POST', body: body instanceof FormData || Buffer.isBuffer(body) ? body : JSON.stringify(body), headers: body instanceof FormData || Buffer.isBuffer(body) ? {} : { 'content-type': 'application/json' } })).status, 404, url);
  }
  assert.deepEqual(tree(), before); assert.deepEqual(rowsWith(a.id), []);
});

test('uploads that are under way when the project is deleted are refused, and leave no file and no folder', async () => {
  const before = tree(), id = await newProject('under way'), p = `/api/projects/${id}`, type = { 'content-type': 'multipart/form-data; boundary=cut' };
  const fields = Object.entries(NOTE).map(([k, v]) => [`name="${k}"`, v]), count = () => Object.keys(tree()).length;
  let n = count();
  const begun = [];
  for (const url of ['/annotations', '/chat/audio']) {
    begun.push([url, await slowly(p + url, type, multipart([...fields, [file('audio', 'clip', 'audio/webm'), 'first half ']]), 'second half\r\n--cut--\r\n')]);
    await until(`${url} is being stored`, () => count() === n + 1); n++;
  }
  begun.push(['/assets', await slowly(`${p}/assets`, type, multipart([[file('model', 'a.obj', 'text/plain'), 'v 0 0 0\n']]), `\r\n${multipart([[file('files', 'a.mtl', 'text/plain'), 'late']])}\r\n--cut--\r\n`)]);
  await until('the model is being stored', () => fs.existsSync(path.join(dir, 'models', id)));
  // this one comes to its first file only after the project is gone
  begun.push(['/assets, no file yet', await slowly(`${p}/assets`, type, multipart([['name="name"', 'late']]), `\r\n${multipart([[file('model', 'b.obj', 'text/plain'), 'v 0 0 0\n']])}\r\n--cut--\r\n`)]);
  begun.push(['/session-audio', await slowly(`${p}/session-audio/s1?part=0&seq=0`, { 'content-type': 'application/octet-stream' }, 'first half ', 'second half')]);
  assert.equal((await fetch(base + p, { method: 'DELETE' })).status, 204);
  for (const [url, req] of begun) assert.equal(await req.finish(), 404, url);
  assert.deepEqual(tree(), before); assert.deepEqual(rowsWith(id), []);
});

test('a sound that is being cut, spoken or transcribed when the project is deleted leaves nothing behind', async () => {
  const mark = 'zebrabusy', before = tree();
  const filled = async (name) => {
    const id = await newProject(mark), p = `/api/projects/${id}`;
    await send('POST', `${p}/session-audio/${name}?part=0&seq=0`, Buffer.from(`${mark} recording`));
    await send('POST', `${p}/proposals`, { schema: 'glossy-xr/proposals/0', project: id, session: name, audio: { file: `${name}-0.webm`, t0: 0 }, remarks: [remark('r1', 5000)] });
    return p;
  };
  const gone = async (p) => assert.equal((await fetch(base + p, { method: 'DELETE' })).status, 204);

  for (const stage of ['probe', 'cut']) {                         // while the recording is measured, before the folder is made; and while the cut is written
    const p = await filled(`s-${stage}`);
    hold(stage); const asked = status(`${p}/proposals/r1/audio`); await reached(stage);
    await gone(p); release(stage);
    assert.equal(await asked, 404, stage); assert.deepEqual(tree(), before, stage);
  }

  const id = await newProject(mark), p = `/api/projects/${id}`, socket = connect(), chat = [];
  const joined = once(socket, 'annotation:all'); socket.on('chat', (m) => chat.push(m)); socket.emit('join', { project: id }); await joined;
  hold('say'); await send('POST', `${p}/chat`, { text: `${mark} operator`, speak: true }); await reached('say');
  let go; answer = new Promise((r) => { go = r; }); const n = heard.length;
  await send('POST', `${p}/chat/audio`, form({}, sound(`${mark} message at work`))); await until('the transcriber is at work', () => heard.length === n + 1);
  await send('POST', `${p}/annotations`, form(NOTE, sound(`${mark} note in the queue`)));
  const other = await newProject('other'), note = await send('POST', `/api/projects/${other}/annotations`, form(NOTE, sound('after it in the queue')));
  await gone(p); go(); release('say');
  await settled(other);                                             // so the queue went on past the deleted ones
  assert.equal(heard.slice(n).filter((t) => t.includes(mark)).length, 1, 'the queued note was still sent to the transcriber');
  await until('the spoken line is deleted again', () => !filesWith(mark).length); await sleep(200);
  assert.deepEqual(filesWith(mark), []); assert.deepEqual(rowsWith(id), []); assert.deepEqual(rowsWith(mark), []);
  assert.ok(chat.length === 2 && chat.every(Boolean), 'a message about nothing was sent to the pages');
  socket.close();
  assert.equal((await send('GET', `/api/projects/${other}/annotations`))[0].id, note.id);
});

test('a list, an export or a review that waits for the length of a recording when the project is deleted gives nothing of it out', async () => {
  const mark = 'zebrawaits', stays = 'zebrastays', other = await newProject(stays), socket = connect(), said = [];
  socket.on('proposal:updated', (p) => said.push(p));
  const review = (rev) => ['PATCH', '/proposals/r1', { action: 'accept', rev, target: 'object', object: 'lamp', kind: 'note', keep: true, by: mark }];
  let n = 0;
  for (const [what, ask] of Object.entries({
    'the export': () => ['GET', '/export'], 'the export without the voice': () => ['GET', '/export?voice=0'], 'the list of proposals': () => ['GET', '/proposals'],
    'a review': review, 'a review of an old record': (rev) => review(rev - 1), 'the export of all projects': () => null, 'the export of all projects without the voice': () => null,
  })) {
    const id = await newProject(`${mark} project`), p = `/api/projects/${id}`, session = `wait-${n++}`;   // a length is read once for each recording, so each has its own
    const joined = once(socket, 'annotation:all'); socket.emit('join', { project: id }); await joined;
    await send('POST', `${p}/session-audio/${session}?part=0&seq=0`, Buffer.from(`${mark} recording`));
    hold('probe');
    try {
      await send('POST', `${p}/proposals`, { schema: 'glossy-xr/proposals/0', project: id, session, audio: { file: `${session}-0.webm`, t0: 0 }, remarks: [{ ...remark('r1', 5000), text: mark }] });
      const db = new DatabaseSync(path.join(dir, 'glossy.db'), { readOnly: true, timeout: 5000 }), { rev } = db.prepare('SELECT rev FROM proposals WHERE project_id = ?').get(id); db.close();   // the list would wait
      const [method, at, body] = ask(rev) ?? ['GET', null], url = at ? p + at : what.endsWith('voice') ? '/api/export?voice=0' : '/api/export';
      let answered = false;
      const asked = fetch(base + url, { method, ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) }).then(async (r) => { answered = true; return { status: r.status, file: r.headers.get('content-disposition'), text: await r.text() }; });
      await reached('probe');
      assert.equal((await fetch(base + p, { method: 'DELETE' })).status, 204); assert.equal(answered, false, what);
      release('probe');
      const { status, file, text } = await asked;
      assert.ok(!text.includes(mark) && !text.includes(id), `${what} gave out the deleted project: ${status}`);
      if (at) assert.deepEqual([status, file, JSON.parse(text)], [404, null, { error: 'project not found' }], what);
      else { assert.equal(status, 200, what); assert.ok(text.includes(other), what); }                      // the others are still in it
    } finally { release('probe'); }
  }
  const last = once(socket, 'project:updated'); await send('PATCH', `/api/projects/${other}`, { name: stays }); await last;
  assert.deepEqual(said, []); socket.close();
});

test('erasing a note while its project is deleted tells the pages nothing about a project or a note that is gone', async () => {
  const socket = connect(), said = [];
  for (const kind of ['project:updated', 'annotation:updated']) socket.on(kind, (p) => said.push([kind, p]));
  for (let i = 0; i < 20; i++) {
    const id = await newProject('erased and deleted'), p = `/api/projects/${id}`, note = await send('POST', `${p}/annotations`, form(NOTE, sound('a note')));
    await send('POST', `${p}/annotations`, form({ ...NOTE, parent: note.id }, sound('a reply')));
    await send('POST', `${p}/assets`, form({ noteId: note.id }, [['model', 'v 0 0 0\n', 'photo.obj']]));
    const joined = once(socket, 'annotation:all'); socket.emit('join', { project: id }); await joined;
    const gone = once(socket, 'project:deleted');
    const [erased, deleted] = await Promise.all([`${p}/annotations/${note.id}`, p].map((url) => fetch(base + url, { method: 'DELETE' }).then((r) => r.status)));
    assert.ok([204, 404].includes(erased) && deleted === 204, `${erased} ${deleted}`); await gone;
  }
  // a reply that is erased at the same moment as its note is gone too, in a project that stays
  for (let i = 0; i < 20; i++) {
    const p = `/api/projects/${await newProject('erased together')}`, note = await send('POST', `${p}/annotations`, form(NOTE, sound('a note'))), reply = await send('POST', `${p}/annotations`, form({ ...NOTE, parent: note.id }, sound('a reply')));
    const joined = once(socket, 'annotation:all'); socket.emit('join', { project: note.project }); await joined;
    for (const r of await Promise.all([note, reply].map((n) => fetch(`${base}${p}/annotations/${n.id}`, { method: 'DELETE' })))) assert.equal(r.status, 204);
  }
  const other = await newProject('still there'), last = until('the last message', () => said.some(([, p]) => p?.id === other));   // messages keep their order, so nothing is on its way after this one
  await send('PATCH', `/api/projects/${other}`, { name: 'still here' }); await last;
  assert.deepEqual(said.filter(([, p]) => !p), []);
  socket.close();
});

test('when some files cannot be deleted the answer says so, nothing of the project answers, and the next start finishes it', { skip: process.getuid?.() === 0 && 'root can delete everything' }, async () => {
  const mark = 'zebrastuck', id = await newProject(mark), p = `/api/projects/${id}`;
  const asset = await send('POST', `${p}/assets`, form({}, [['model', `# ${mark}\n`, 'a.obj']]));
  await send('POST', `${p}/traces`, { session: 's1', frames: [{ mark }] });
  // the whole file of this upload is there before the deletion, and a last field comes after it, while the project's rows still stand
  const late = await slowly(`${p}/assets`, { 'content-type': 'multipart/form-data; boundary=cut' }, multipart([[file('model', 'late.obj', 'text/plain'), 'v 0 0 0\n'], ['name="mode"', 'pl']]), 'ane\r\n--cut--\r\n');
  await until('the late model is stored', () => Object.keys(tree()).some((f) => f.endsWith('late.obj')));
  const stuck = path.join(dir, 'traces', id); fs.chmodSync(stuck, 0o500);
  try {
    const res = await fetch(base + p, { method: 'DELETE' });
    assert.equal(res.status, 500); assert.match((await res.json()).error, /tries again/);
    assert.ok(fs.existsSync(path.join(dir, asset.url)));             // still on the disk, so the 404 is the server's word
    for (const u of [p, asset.url, asset.url.toUpperCase().replace('/MODELS', '/models'), `${p}/traces/s1`]) assert.equal(await status(u), 404, u);
    assert.ok(!(await send('GET', '/api/projects')).some((x) => x.id === id));
    assert.equal(await late.finish(), 404); assert.equal(rowsOf(id).assets.length, 1, 'a row was added to a deleted project');
    assert.equal((await fetch(`${base}${p}/traces`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"session":"s2","frames":[{}]}' })).status, 404);
  } finally { fs.chmodSync(stuck, 0o700); }
  await stop(); await start();
  await until('the rest is deleted', () => !rowsWith(id).length);
  assert.deepEqual(filesWith(id), []); assert.deepEqual(filesWith(mark), []);
});

test('a read of the database that fails ends the server neither at the start nor in the hourly run', async () => {
  // Loaded before the server: the hour is made short, and the reads that fail are the first two of the marked projects.
  const failing = path.join(top, 'failing.mjs'), said = path.join(top, 'failed-reads');
  fs.writeFileSync(failing, `import fs from 'node:fs'; import { DatabaseSync } from 'node:sqlite';
    const prepare = DatabaseSync.prototype.prepare, every = globalThis.setInterval; let n = 0;
    globalThis.setInterval = (fn, ms, ...rest) => every(fn, ms === 3600000 ? 300 : ms, ...rest);
    DatabaseSync.prototype.prepare = function (sql) {
      const st = prepare.call(this, sql);
      if (/^SELECT id FROM projects WHERE deleted_at IS NOT NULL/.test(sql)) { const all = st.all.bind(st); st.all = (...a) => { if (n++ < 2) { fs.appendFileSync(${JSON.stringify(said)}, 'x'); throw new Error('disk I/O error'); } return all(...a); }; }
      return st;
    };`);
  const id = await newProject('zebraread'); await send('POST', `/api/projects/${id}/traces`, { session: 's1', frames: [{}] });
  await stop();
  const db = openDb(dir); db.projects.markDeleted(id); db.close();   // as after a stop in the middle of a deletion
  await start(['--import', failing]);
  await until('the deletion is finished', () => !rowsWith(id).length);
  assert.equal(fs.readFileSync(said, 'utf8'), 'xx'); assert.deepEqual(filesWith(id), []);   // failed at the start and in the first hourly run, done in the next
  await stop(); await start();
});

test('an id in the address cannot lead out of the data folder', async () => {
  const outside = path.join(top, 'outside'); fs.writeFileSync(outside, 'x'); const before = tree();
  for (const id of ['..%2F..', '..%2Foutside', '.%2E', '%00', '%2F', 'audio', '*', '%25']) assert.equal((await fetch(`${base}/api/projects/${id}`, { method: 'DELETE' })).status, 404, id);
  assert.ok(fs.existsSync(outside)); assert.deepEqual(tree(), before);
});

test('another program that reads the database puts off emptying its log, without a wait and without failing the deletion', () => apart(async ({ db, files, project, note, said }) => {
  const at = db.projects.create({ name: 'zebralog' }).id, wal = () => fs.readFileSync(path.join(db.dir, 'glossy.db-wal'));
  note(at, '/audio/a.webm'); db.projects.markDeleted(at);
  const reader = new DatabaseSync(path.join(db.dir, 'glossy.db'), { readOnly: true });
  try {
    reader.exec('BEGIN'); reader.prepare('SELECT * FROM projects').all();
    const t = performance.now(); assert.equal(await files().finish(), true); assert.ok(performance.now() - t < 2000, 'it waited for the reader');
    assert.match(said.join(), /glossy\.db-wal is in use/); assert.ok(wal().includes('zebralog'));
    reader.exec('COMMIT');
  } finally { reader.close(); }
  assert.equal(await files().finish(), true); assert.equal(wal().length, 0);
  project('still'); assert.ok(db.projects.get('still'));
}));

// ---- without a server: rows that no route makes ----------------------------------------------------------------------

async function apart(fn) {
  const at = fs.mkdtempSync(path.join(top, 'apart-')), db = openDb(at), said = [];
  const put = (...rest) => { const f = path.join(at, ...rest); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x'); };
  const has = (...rest) => fs.existsSync(path.join(at, ...rest));
  const files = (rm = fsp.rm) => { const warn = (t) => said.push(t); return createProjectFiles({ dataDir: at, projects: db.projects, modelFiles: createModelFiles({ dir: path.join(at, 'models'), assets: db.assets, rm, warn }), rm, warn }); };
  const raw = new DatabaseSync(path.join(at, 'glossy.db'));
  const project = (id) => { raw.prepare(`INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, 'x', '', '')`).run(id); return id; };
  const note = (id, audioUrl) => db.annotations.create(id, { author: 'x', x: 0, y: 0, z: 0, audioUrl, consent: true });
  try { await fn({ db: { ...db, dir: at }, put, has, files, project, note, said }); } finally { raw.close(); db.close(); }
}

test('a file that another project names as well stays, until that project is deleted too', () => apart(async ({ db, put, has, files, project, note }) => {
  const [a, b] = [project('aaaa'), project('bbbb')], f = files();
  for (const n of ['own.webm', 'both.webm', 'chat.webm', 'nobody.webm']) put('audio', n);
  note(a, '/audio/own.webm'); note(a, '/audio/both.webm'); note(b, '/audio/BOTH.webm');
  db.chat.add(a, { role: 'visitor', audioUrl: '/audio/chat.webm' }); db.chat.add(b, { role: 'visitor', audioUrl: '/audio/chat.webm' });
  for (const n of ['one.obj', 'one.png', 'aaaaaaaa/x.obj', 'bbbbbbbb/x.obj']) put('models', a, ...n.split('/'));
  for (const u of ['one.obj', 'aaaaaaaa/x.obj', 'bbbbbbbb/x.obj']) db.assets.create(a, { url: `/models/${a}/${u}`, type: 'obj', name: 'x' });
  db.assets.create(b, { url: `/models/${a}/aaaaaaaa/x.obj`, type: 'obj', name: 'x' });
  db.projects.markDeleted(a);
  assert.deepEqual(['/own.webm', '/both.webm', '/chat.webm'].map((u) => f.heldBack('audio', u)), [true, false, false]);
  assert.deepEqual([f.heldBack('models', `/${a}/one.obj`), f.heldBack('models', `/${a}/aaaaaaaa/x.obj`), f.heldBack('models', `/${b}/one.obj`)], [true, false, false]);
  let reads = 0; const all = db.projects.liveSounds; db.projects.liveSounds = () => { reads++; return all(); };
  assert.equal(f.heldBack('audio', '/nobody.webm'), false); assert.equal(reads, 0, 'every sound address was read for a file that is not the deleted project\'s');
  db.projects.liveSounds = all;
  assert.equal(await f.finish(), true);
  assert.deepEqual(['own.webm', 'both.webm', 'chat.webm', 'nobody.webm'].map((n) => has('audio', n)), [false, true, true, true]);
  assert.deepEqual(['one.obj', 'one.png', 'aaaaaaaa/x.obj', 'bbbbbbbb'].map((n) => has('models', a, n)), [false, false, true, false]);
  db.projects.markDeleted(b); assert.equal(await f.finish(), true);
  assert.deepEqual([has('audio', 'both.webm'), has('audio', 'chat.webm')], [false, false]);
}));

test('two projects that share a file and are deleted at once leave nothing, and one that fails does not keep the other', () => apart(async ({ db, put, has, files, project, note, said }) => {
  const [a, b] = [project('aaaa'), project('bbbb')]; put('audio', 'both.webm'); put('traces', a, 's.ndjson'); put('traces', b, 's.ndjson');
  note(a, '/audio/both.webm'); note(b, '/audio/both.webm'); db.projects.markDeleted(a); db.projects.markDeleted(b);
  let fail = true;
  const f = files(async (...x) => { if (fail && x[0].includes(`traces${path.sep}aaaa`)) throw new Error('disk busy'); return fsp.rm(...x); });
  assert.equal(await f.finish(), false);
  assert.deepEqual([db.projects.deleting(), has('audio', 'both.webm'), has('traces', a), has('traces', b), db.annotations.list(a).length, db.annotations.list(b).length], [[a], false, true, false, 1, 0]);
  assert.match(said.join(), /aaaa is not deleted completely yet \(disk busy\)/);
  fail = false; assert.equal(await f.finish(), true); assert.deepEqual([db.projects.deleting(), has('traces', a)], [[], false]);
}));

test('an id or an address that is no plain name deletes nothing outside its own place', () => apart(async ({ db, put, has, files, project, note }) => {
  const kept = [['outside.txt'], ['audio', 'other.webm'], ['traces', 'other', 's.ndjson'], ['models', 'other', 'a.obj'], ['session-audio', 'other', 's.webm']];
  for (const k of kept) put(...k);
  const f = files();
  for (const id of ['..', '.', '', '../traces', 'other/..', 'x/../../audio', 'a\\b']) {
    project(id); for (const u of ['/audio/..', '/audio/.', '', '/', '../outside.txt', '/audio/../../outside.txt']) note(id, u);
    db.projects.markDeleted(id); assert.equal(await f.finish(), true, JSON.stringify(id));
    for (const k of kept) assert.ok(has(...k), `${JSON.stringify(id)}: ${k.join('/')}`);
  }
  assert.deepEqual(db.projects.deleting(), []);
}));
