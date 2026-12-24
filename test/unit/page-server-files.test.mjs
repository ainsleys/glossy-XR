// node --test: the page server (vite.config.js) hands out the page's own files,
// the shared code and the installed packages, and nothing else of the checkout.
// It runs on a copy with marked files, so no real data folder is touched.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'vite';

const ROOT = path.resolve(import.meta.dirname, '../..');
const MARK = 'PRIVATE-MARKER-0123456789-ABCDEFGHIJ';
const MARK_BASE64 = [0, 1, 2].map((n) => Buffer.from('x'.repeat(n) + MARK).toString('base64').slice(4, 40));   // ?inline answers in base64
// what a visitor must not get, each as a file whose content holds the marker
const PRIVATE = {
  'data/glossy.db': MARK, 'data/audio/clip.m4a': MARK, 'data/page.html': `<p>${MARK}</p>`, 'data/drawing.svg': `<svg><text>${MARK}</text></svg>`,
  'recordings/glossy.db': MARK,   // the folder GLOSSY_DATA names in this test
  'server/db.js': `export default '${MARK}';`, 'scripts/tool.mjs': `export default '${MARK}';`, 'docs/notes.md': MARK, 'README.md': MARK,
  'test/fixtures/clip.wav': MARK, 'test/fixtures/scenes.mjs': `export default '${MARK}';`,
  'package.json': JSON.stringify({ type: 'module', description: MARK }), 'package-lock.json': JSON.stringify({ name: MARK }),
  '.env': `KEY=${MARK}`, '.env.local': `KEY=${MARK}`, 'client/.env': `KEY=${MARK}`,
};
let dir, server, port;
const envBefore = process.env.GLOSSY_DATA, folderBefore = process.cwd();

const start = () => createServer({
  configFile: path.join(dir, 'vite.config.js'), cacheDir: path.join(dir, '.cache'), logLevel: 'silent',
  server: { port: 0, strictPort: false, host: '127.0.0.1' },
});
// http.request sends the path as it is written; fetch would tidy ../ away before it is sent
const get = (url, headers = {}) => new Promise((resolve, reject) => {
  http.request({ host: '127.0.0.1', port, path: url, headers }, (res) => {
    const parts = [];
    res.on('data', (d) => parts.push(d)).on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'] || '', body: Buffer.concat(parts).toString('latin1') }));
  }).on('error', reject).end();
});
const holdsMark = (body) => body.includes(MARK) || MARK_BASE64.some((s) => body.includes(s));

before(async () => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'glossy-page-server-')));
  for (const part of ['client', 'shared', 'vite.config.js']) fs.cpSync(path.join(ROOT, part), path.join(dir, part), { recursive: true });
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'junction');
  for (const [file, content] of Object.entries(PRIVATE)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), content);
  }
  process.env.GLOSSY_DATA = path.join(dir, 'recordings');
  process.chdir(dir);   // as npm does: the page server is started from the checkout's folder
  server = await start();
  await server.listen();
  port = server.httpServer.address().port;
});
after(async () => {
  await server?.close();
  process.chdir(folderBefore);
  if (envBefore === undefined) delete process.env.GLOSSY_DATA; else process.env.GLOSSY_DATA = envBefore;
  fs.rmSync(dir, { recursive: true, force: true });
});

// Vite also lets a file through once a module that imports it was asked for, so this comes before any other request:
// a page that was open while the page server restarted asks for the shared code first.
test('shared code answers before the page itself was asked for', async () => {
  const res = await get(`/@fs${dir}/shared/strings.js`);
  assert.equal(res.status, 200);
  assert.match(res.body, /export/);
});

test('the page, its modules, the shared code and the installed packages answer', async () => {
  for (const url of ['/', '/review.html']) {
    const page = await get(url);
    assert.equal(page.status, 200, url);
    assert.match(page.body, /<script type="module"/, url);
  }
  const main = await get('/src/main.js');
  assert.equal(main.status, 200);
  assert.match(main.type, /javascript/);
  // the addresses the page really asks for are the ones the page server wrote into the module
  const asked = [...main.body.matchAll(/from\s*"([^"]+)"/g)].map((m) => m[1]);
  assert.ok(asked.some((u) => u.endsWith('/shared/strings.js')), 'main.js imports shared code');
  assert.ok(asked.some((u) => /\/deps\/three\.js/.test(u)), 'main.js imports three');
  for (const url of [...new Set(asked)]) {
    const res = await get(url);
    assert.equal(res.status, 200, url);
    assert.match(res.type, /javascript/, url);
  }
  const three = await get(`/@fs${fs.realpathSync(path.join(ROOT, 'node_modules'))}/three/build/three.module.js`);
  assert.equal(three.status, 200, 'a file of an installed package, by its real path');
  assert.match(three.type, /javascript/);
  assert.equal((await get('/decoders/draco/draco_decoder.wasm')).status, 200, 'a file from client/public');
});

test('a file outside those folders is refused by its full address', async () => {
  for (const file of Object.keys(PRIVATE)) {
    for (const query of ['', '?raw', '?import&raw', '?url', '?inline']) {
      const res = await get(`/@fs${dir}/${file}${query}`);
      assert.equal(res.status, 403, file + query);
      assert.ok(!holdsMark(res.body), file + query);
    }
  }
});

test('no other spelling of the address gets the file', async () => {
  const letters = (s) => s.replace(/[a-z]/gi, (c) => `%${c.charCodeAt(0).toString(16)}`);
  const slashes = (s) => s.replaceAll('/', '%2f');
  const client = `/@fs${dir}/client`;
  const leaks = [];
  for (const file of Object.keys(PRIVATE)) {
    const full = `${dir}/${file}`;
    const spellings = [
      `/@fs/${full}`, `/@id/${full}`, `/@id/@fs${full}`, `/@id/file://${full}`, `/@id/__x00__${full}`, full, `/${file}`,
      `/../${file}`, `/%2e%2e/${file}`, `/..%2f${slashes(file)}`, `/@id/../${file}`,
      `${client}/../${file}`, `${client}/%2e%2e/${file}`, `${client}/..%2f${slashes(file)}`, `${client}/..%5c${file.replaceAll('/', '%5c')}`,
      `/@fs${dir}/node_modules/../${file}`, `/@fs${dir}/.cache/deps/../../${file}`,
      `/@fs${dir}/${letters(file)}`, `/@fs${dir}/${file.toUpperCase()}`, `/@fs${full.toUpperCase()}`,   // the last two name the same file where letter case is ignored
      `/@fs${full}/`, `/@fs${full}.`, `/@fs${full}%20`, `/@fs${full}%00`,
    ];
    for (const url of spellings) {
      for (const query of ['', '?raw', '?import', '?import&raw', '?%72aw', '?inline', '?import&url&inline', '?.svg?import&raw', '?worker&inline']) {
        if (holdsMark((await get(url + query)).body)) leaks.push(url.replaceAll(dir, '') + query);
      }
      if (holdsMark((await get(url, { 'sec-fetch-dest': 'script' })).body)) leaks.push(`${url.replaceAll(dir, '')} as a script`);
    }
  }
  assert.deepEqual(leaks, []);
});

test('the page server does not start when the data folder is inside a folder it hands out', async () => {
  const kept = process.env.GLOSSY_DATA;
  try {
    for (const inside of ['client/public/data', 'shared/data', 'node_modules/data']) {
      process.env.GLOSSY_DATA = path.join(dir, inside);
      await assert.rejects(async () => { await (await start()).close(); }, /GLOSSY_DATA is inside/, inside);
    }
  } finally { process.env.GLOSSY_DATA = kept; }
});
