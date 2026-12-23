// node --test: malformed Socket.IO messages against the running server. Each
// test sends messages that a client of this page never sends, then checks that
// the same server process still answers over HTTP and over the socket.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { io } from 'socket.io-client';
import { openDb } from '../../server/db.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }).on('error', reject);
});

let dir, server, base, projectId, noteId, stderr, sockets;

// a server for each test, so one that a message stops does not fail the tests after it
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glossy-socket-'));
  const db = openDb(dir);
  projectId = db.projects.create({ name: 'sockets' }).id;
  noteId = db.annotations.create(projectId, { author: 'Guest', x: 0, y: 1, z: 0, audioUrl: '/audio/a.webm', durationMs: 500, consent: true, transcriptStatus: 'done' }).id;
  db.close();
  sockets = [];
  stderr = '';
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], {
    env: { ...process.env, PORT: String(port), GLOSSY_DATA: dir, GLOSSY_TRANSCRIBE: 'none', NODE_ENV: 'test' }, stdio: ['ignore', 'ignore', 'pipe'],
  });
  server.stderr.on('data', (d) => { stderr += d; });
  for (let i = 0; i < 100 && server.exitCode === null; i++) {
    try { if ((await fetch(`${base}/api/health`)).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`server did not answer on port ${port}:\n${stderr}`);
});

afterEach(() => {
  for (const s of sockets) s.close();
  server?.kill();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** The next `event` on a socket; rejects when the connection drops or nothing comes within 5 s. */
const next = (socket, event, what = event) => new Promise((resolve, reject) => {
  const done = (settle, v) => { clearTimeout(timer); socket.off(event, got); socket.off('disconnect', lost); settle(v); };
  const got = (v) => done(resolve, v);
  const lost = () => done(reject, new Error(`${what}: the server dropped the connection\n${stderr}`));
  const timer = setTimeout(() => done(reject, new Error(`${what}: no ${event} within 5 s\n${stderr}`)), 5000);
  socket.on(event, got);
  socket.on('disconnect', lost);
});

async function connect() {
  const socket = io(base, { transports: ['websocket'], reconnection: false });
  sockets.push(socket);
  await next(socket, 'connect');
  return socket;
}

/** A well-formed join, answered with the project's stored annotations. */
async function join(socket) {
  const all = next(socket, 'annotation:all', 'well-formed join');
  socket.emit('join', { project: projectId });
  assert.deepEqual((await all).map((a) => a.id), [noteId]);
}

/** The lines the server logged about socket messages. Node may write warnings of its own to stderr; those are left out. */
const socketLines = () => stderr.match(/^socket .*$/gm) || [];

/** The process that was started is still running and serves the HTTP API. */
async function stillServes() {
  const res = await fetch(`${base}/api/projects/${projectId}`);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).id, projectId);
  assert.equal(server.exitCode, null);
}

test('join refuses a project value that is not a known project id, and the server goes on', async () => {
  const socket = await connect();
  const refused = [
    ['no message', []], ['null', [null]], ['text', ['x']], ['no project', [{}]],
    ['null project', [{ project: null }]], ['number', [{ project: 5 }]], ['true', [{ project: true }]],
    ['object', [{ project: { a: 1 } }]], ['empty object', [{ project: {} }]], ['list', [{ project: ['a'] }]], ['bytes', [{ project: Buffer.from('a') }]],
  ];
  for (const [what, args] of refused) {
    const answer = next(socket, 'error:project', `join with ${what}`);
    socket.emit('join', ...args);
    assert.deepEqual(await answer, { project: null }, `join with ${what}`);
  }
  const answer = next(socket, 'error:project', 'join with an unknown id');
  socket.emit('join', { project: 'no-such-id' });
  assert.deepEqual(await answer, { project: 'no-such-id' });
  assert.deepEqual(socketLines(), [], 'the handler refused each one itself, without an exception');
  await stillServes();
  await join(socket);
});

test('an exception inside a socket handler is logged with the event name, and the server goes on', async () => {
  const sender = await connect(), other = await connect();
  await join(sender);
  await join(other);
  // Nested too deeply for the server to encode again when it relays the message. Written to the
  // connection as text, because the client library cannot encode it either. '2' marks an event.
  const depth = 200_000;
  sender.io.engine.write(`2["presence",{"a":${'['.repeat(depth)}${']'.repeat(depth)}}]`);
  // the same connection still relays a well-formed message to the others in the project
  const relayed = next(other, 'presence', 'presence after the exception');
  sender.emit('presence', { x: 1 });
  assert.deepEqual(await relayed, { id: sender.id, x: 1 });
  for (let i = 0; i < 50 && !socketLines().length; i++) await new Promise((r) => setTimeout(r, 20));   // the log line comes through a pipe of its own
  assert.equal(socketLines().length, 1, `one line about the exception:\n${stderr}`);
  assert.match(socketLines()[0], /^socket presence: /, 'the line names the event');
  await stillServes();
  await join(await connect());
});

test('presence that is not a plain object is not relayed, and a well-formed one after it is', async () => {
  const sender = await connect(), other = await connect();
  await join(sender);
  await join(other);
  const ignored = [['no message', []], ['null', [null]], ['text', ['abc']], ['empty text', ['']], ['number', [5]], ['true', [true]], ['list', [['a', 'b']]], ['bytes', [Buffer.from('abc')]]];
  for (const [what, args] of ignored) {
    // messages on one connection keep their order, so a relay of the first one would arrive before the second
    const first = next(other, 'presence', `presence after ${what}`);
    sender.emit('presence', ...args);
    sender.emit('presence', { after: what });
    assert.deepEqual(await first, { id: sender.id, after: what }, `presence with ${what}`);
  }
  assert.deepEqual(socketLines(), [], 'the handler ignored each one itself, without an exception');
  await stillServes();
});

test('a relayed presence carries the id of the socket that sent it, also when the message names another', async () => {
  const sender = await connect(), other = await connect();
  await join(sender);
  await join(other);
  const relayed = next(other, 'presence');
  sender.emit('presence', { id: other.id, x: 1 });
  assert.deepEqual(await relayed, { id: sender.id, x: 1 });
});

test('a join without notes puts the client in the room and sends no list; a plain join sends it', async () => {
  const socket = await connect();
  let lists = 0; socket.on('annotation:all', () => { lists++; });
  socket.emit('join', { project: projectId, notes: false });
  await new Promise((r) => setTimeout(r, 200));
  const said = next(socket, 'control');
  await fetch(`${base}/api/projects/${projectId}/control`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'say', args: { text: 'hello' } }) });
  assert.equal((await said).args.text, 'hello');
  assert.equal(lists, 0);
  await join(socket);
  assert.equal(lists, 1);
});
