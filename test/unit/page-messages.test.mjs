// node --test: what a page does with the server's messages before its own functions see them (connect in client/src/api.js).
// Both pages, the room and the review page, take their messages through it. The server here is the real library with made-up messages.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { Server } from 'socket.io';

const server = http.createServer().listen(0, '127.0.0.1');
await once(server, 'listening');
const io = new Server(server), had = Object.getOwnPropertyDescriptor(globalThis, 'location');
let socket;
after(async () => { socket?.close(); await io.close(); if (had) Object.defineProperty(globalThis, 'location', had); else delete globalThis.location; });

test('an update without a project does not reach the page, and the next one does, with the step that it is about', async () => {
  const { port } = server.address();
  Object.defineProperty(globalThis, 'location', { value: { protocol: 'http:', hostname: '127.0.0.1', port: String(port), host: `127.0.0.1:${port}` }, configurable: true });   // where the page was loaded from
  const { connect } = await import('../../client/src/api.js');
  const got = [], none = () => {}, step = { n: 3, item: 'a1', hides: false };
  const done = new Promise((resolve) => {
    io.on('connection', (s) => { s.emit('project:updated', null); s.emit('project:updated'); s.emit('project:updated', { id: 'p1' }, step); s.emit('project:updated', { id: 'p2' }); });
    socket = connect({ onAll: none, onNew: none, onDeleted: none, onUpdated: none, onProjectsChanged: none, onProjectUpdated: (p, s) => { got.push([p, s]); if (p?.id === 'p2') resolve(); } }).socket;
  });
  await done;
  assert.deepEqual(got, [[{ id: 'p1' }, step], [{ id: 'p2' }, undefined]]);
});
