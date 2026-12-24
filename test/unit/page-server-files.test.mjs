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
import { copyPage } from '../fixtures/page-copy.mjs';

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
let dir, server, port, forbidden;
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
  }).on('error', reject).setTimeout(10000, function () { this.destroy(new Error(`no answer to ${url}`)); }).end();
});
const holdsMark = (body) => body.includes(MARK) || MARK_BASE64.some((s) => body.includes(s));

before(async () => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'glossy-page-server-')));
  const config = await copyPage(dir);
  for (const [file, content] of Object.entries(PRIVATE)) {
    if (config.includes(file)) continue;
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), content);
  }
  // the page server runs the config and what it imports, and must not hand them out either
  const own = config.filter((file) => /\.[cm]?[jt]s$/.test(file) && !/^(client|shared)\//.test(file));
  for (const file of own) fs.appendFileSync(path.join(dir, file), `\n// ${MARK}\n`);
  forbidden = [...new Set([...Object.keys(PRIVATE), ...own])];
  process.env.GLOSSY_DATA = path.join(dir, 'recordings');
  process.chdir(dir);   // as npm does: the page server is started from the checkout's folder
  server = await start();
  await server.listen();
  port = server.httpServer.address().port;
});
after(async () => {
  process.chdir(folderBefore);
  // Closing waits for every request that Vite still works on, so one that hangs would keep it, and the folder, for ever.
  let timer;
  await Promise.race([server?.close(), new Promise((resolve) => { timer = setTimeout(resolve, 5000); })]);
  clearTimeout(timer);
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
  for (const file of forbidden) {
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
  for (const file of forbidden) {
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

// Vite reads a file in several loaders, each for some endings or some words after the ?, and not all of them check first.
test('no loader gives back a byte of a forbidden file, or its size', async () => {
  const kinds = {
    'plain.wasm': (m) => m,   // not wasm: the compiler's error text would name the first bytes
    'real.wasm': (m) => {   // imports and exports a function whose name is the marker
      const name = [m.length, ...Buffer.from(m)], section = (id, bytes) => [id, bytes.length, ...bytes];
      return Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...section(1, [1, 0x60, 0, 0]), ...section(2, [1, ...name, ...name, 0, 0]), ...section(7, [1, ...name, 0, 0])]);
    },
    'code.js': (m) => `export default '${m}';`, 'broken.js': (m) => `const ${m.replaceAll('-', '_')} = = ;`, 'code.ts': (m) => `export default '${m}';`,
    'values.json': (m) => `{"a":"${m}"}`, 'broken.json': (m) => `${m} {`, 'style.css': (m) => `.a{content:'${m}'}`, 'style.module.css': (m) => `.${m}{color:red}`,
    'drawing.svg': (m) => `<svg>${m}</svg>`, 'page.html': (m) => `<script type="module">'${m}'</script>`, 'code.js.map': (m) => `{"version":3,"sources":["${m}"],"names":[],"mappings":""}`,
    'clip.m4a': (m) => m, 'glossy.db': (m) => m, 'photo.png': (m) => m,
  };
  const folder = path.join(dir, 'recordings/kinds');
  fs.mkdirSync(folder);
  const write = (mark) => { for (const [name, content] of Object.entries(kinds)) fs.writeFileSync(path.join(folder, name), content(mark)); };
  const queries = ['?import', '?import&raw', '?import&url', '?import&inline', '?import&url&inline', '?import&worker', '?import&worker&inline', '?import&worker&url', '?import&sharedworker', '?init', '?import&init', '?import&vite-wasm-instance', '?import&direct', '?import&v=12345678', '?import&html-proxy&index=0.js'];
  const told = [];
  const ask = async () => {
    const answers = {};
    for (const name of Object.keys(kinds)) {
      const file = `recordings/kinds/${name}`;
      // the second is a name relative to the folder the page server was started in
      for (const url of [`/@fs${dir}/${file}`, `/@id/${file}`, `/@id/${dir}/client/../${file}`, `/@fs${dir}/.cache/deps/../../${file}`, `/../${file}`]) {
        for (const query of queries) {
          const res = await get(url + query);
          if (holdsMark(res.body) || res.body.includes('PRIV') || res.body.includes('50 52 49 56')) told.push(`${res.status} ${url.replaceAll(dir, '')}${query}`);
          answers[url + query] = `${res.status} ${res.type} ${res.body}`;
        }
      }
    }
    return answers;
  };
  write(MARK);
  const short = await ask();
  write(MARK + 'X'.repeat(50));
  const long = await ask();
  assert.deepEqual(told, []);
  assert.deepEqual(Object.keys(short).filter((url) => short[url] !== long[url]), [], 'a longer file gives the same answer');
  for (const name of ['plain.wasm', 'real.wasm']) assert.equal((await get(`/@fs${dir}/recordings/kinds/${name}?import`)).status, 403, name);
});

test('the wasm files of the page and of the packages still load', async () => {
  const packages = `/@fs${fs.realpathSync(path.join(ROOT, 'node_modules'))}/three/examples/jsm/libs`;
  for (const url of ['/decoders/draco/draco_decoder.wasm', '/decoders/basis/basis_transcoder.wasm', `${packages}/draco/draco_decoder.wasm`]) {
    const res = await get(url);
    assert.equal(res.status, 200, url);
    assert.ok(res.body.startsWith('\0asm'), url);
  }
  const init = await get(`${packages}/draco/draco_decoder.wasm?import&init`);   // a module that loads the file
  assert.equal(init.status, 200);
  assert.match(init.type, /javascript/);
});

test('the page server does not start when the data folder is inside a folder that is handed out', async () => {
  const kept = process.env.GLOSSY_DATA;
  try {
    fs.symlinkSync(path.join(dir, 'client'), path.join(dir, 'link'), 'junction');
    for (const inside of ['client/public/data', 'shared/data', 'node_modules/data', 'client', 'link/new', 'link/new/deeper', 'dist', 'dist/data']) {
      process.env.GLOSSY_DATA = path.join(dir, inside);
      await assert.rejects(async () => { await (await start()).close(); }, /GLOSSY_DATA is inside/, inside);
    }
    for (const beside of ['client-data', 'dist-data', 'new/deeper']) {
      process.env.GLOSSY_DATA = path.join(dir, beside);
      await (await start()).close();
    }
  } finally { process.env.GLOSSY_DATA = kept; }
});
