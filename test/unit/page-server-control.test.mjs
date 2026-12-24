// node --test: a visitor of the page server cannot make this machine do
// something: open a file in an editor, or stop the page server with a message to
// the live-reload WebSocket. The page server runs in a process of its own, and
// the editor it would start is a program of this test that writes a marker file.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

const ROOT = path.resolve(import.meta.dirname, '../..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let dir, marker, editor, server, port, output = '';

before(async () => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'glossy-page-control-')));
  for (const part of ['client', 'shared', 'vite.config.js']) fs.cpSync(path.join(ROOT, part), path.join(dir, part), { recursive: true });
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'junction');
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  marker = path.join(dir, 'editor-was-started.txt');
  editor = path.join(dir, 'editor.sh');
  fs.writeFileSync(editor, `#!/bin/sh\necho "$@" > '${marker}'\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'run.mjs'), `import { createServer } from 'vite';
const server = await createServer({ cacheDir: '.cache', server: { port: Number(process.argv[2]), host: '127.0.0.1' } });
await server.listen();
console.log('READY');\n`);
  port = await new Promise((resolve, reject) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }).on('error', reject); });
  // LAUNCH_EDITOR is the setting Vite asks first, before it looks for a running editor
  server = spawn(process.execPath, ['run.mjs', String(port)], { cwd: dir, env: { ...process.env, LAUNCH_EDITOR: editor, GLOSSY_DATA: path.join(dir, 'data'), CLAUDECODE: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });   // with CLAUDECODE Vite also takes console lines from the page
  for (const stream of [server.stdout, server.stderr]) stream.on('data', (d) => { output += d; });
  for (let i = 0; i < 200 && !output.includes('READY') && server.exitCode === null; i++) await wait(50);
  assert.match(output, /READY/, 'the page server starts');
});
after(async () => {
  if (server && server.exitCode === null && server.signalCode === null) { server.kill(); await once(server, 'exit'); }
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

const text = async (url) => (await fetch(`http://127.0.0.1:${port}${url}`)).text();
const get = (url) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path: url }, (res) => { res.resume().on('end', () => resolve(res.statusCode)); }).on('error', reject).setTimeout(10000, function () { this.destroy(new Error(`no answer to ${url}`)); });
});

test('the address that opens a file in an editor is refused, and no editor starts', async () => {
  const file = encodeURIComponent(path.join(dir, 'package.json'));
  const answers = {};
  for (const url of [`/__open-in-editor?file=${file}`, `/__open-in-editor/?file=${file}:3:7`, `/__OPEN-IN-EDITOR?file=${file}`, `/__open-in-editor/x?file=${file}`, '/__open-in-editor?file=../package.json', '/__open-in-editor']) answers[url.replace(file, '<file>')] = await get(url);
  for (let i = 0; i < 20 && !fs.existsSync(marker); i++) await wait(50);
  assert.equal(fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : '', '', 'what the editor was started with');
  assert.deepEqual([...new Set(Object.values(answers))], [403], JSON.stringify(answers));
});

test('the live-reload WebSocket still speaks, does nothing it is told, and no message stops the page server', async () => {
  const messages = [
    { event: 'vite:invoke', data: { name: 'getBuiltins', id: 'send:1', data: [] } },
    { event: 'vite:forward-console', data: { type: 'log', data: { level: 'error', message: 'WRITTEN-BY-A-VISITOR' } } },
    { event: 'vite:forward-console' }, { event: 'vite:invoke' }, { event: 'vite:invalidate' },   // each without its data
  ];
  for (const message of messages) {
    const heard = [];
    const socket = new WebSocket(`ws://127.0.0.1:${port}/`, 'vite-hmr');
    socket.onmessage = (m) => heard.push(JSON.parse(m.data).type);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error(`no connection for ${JSON.stringify(message)}`)); });
    socket.send(JSON.stringify({ type: 'custom', ...message }));
    await wait(200);
    assert.equal(server.exitCode, null, `the page server lives after ${JSON.stringify(message)}`);
    assert.deepEqual(heard, ['connected'], `no answer to ${JSON.stringify(message)}`);
    socket.close();
  }
  assert.ok(!output.includes('WRITTEN-BY-A-VISITOR'), 'nothing a visitor sends is written to the log');
  assert.match(await text('/@vite/client'), /forwardConsole = \{"enabled":false/, 'the page is not told to send its console lines');
  assert.equal(await get('/src/main.js'), 200);

  // an edited file still reaches an open page
  const heard = [];
  const socket = new WebSocket(`ws://127.0.0.1:${port}/`, 'vite-hmr');
  socket.onmessage = (m) => heard.push(JSON.parse(m.data).type);
  await new Promise((resolve) => { socket.onopen = resolve; });
  for (let i = 0; i < 40 && !heard.includes('full-reload'); i++) { if (i % 10 === 0) fs.appendFileSync(path.join(dir, 'client/index.html'), '\n<!-- edited -->\n'); await wait(100); }
  socket.close();
  assert.ok(heard.includes('full-reload'), 'an edit reloads the page');
});
