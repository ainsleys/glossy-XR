// node --test: THIRD-PARTY.md against package.json and package-lock.json. Every direct dependency and dev dependency
// has one row in the register's table of packages, with the version that the lock file installs, and no row is left
// over from a package that is gone, and with the licence that the package states. Every decoder build has its licence
// texts beside it, unchanged. No other file is served from client/public, and the code names no web address that is not
// listed here. The built page carries the licence texts of the packages in it. The licence script lists every package of
// the lock file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { licenceOfText, packageOf, packages } from '../../scripts/third-party.mjs';

const read = (f) => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8');
const pkg = JSON.parse(read('package.json')), lock = JSON.parse(read('package-lock.json')).packages;
const direct = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).sort();

/** The cells of the table under one heading of the register, without the table's own head. */
function table(heading) {
  const section = read('THIRD-PARTY.md').split(`\n${heading}\n`)[1]?.split(/\n#{1,3} /)[0] ?? '';
  return section.split('\n').filter((l) => l.startsWith('| ')).slice(1).map((l) => l.split('|').slice(1, -1).map((c) => c.trim()));
}
const HEADING = '### Named in `package.json`', rows = table(HEADING);

test('the register names every direct package once, and no other', () => {
  assert.ok(rows.length, `THIRD-PARTY.md has no table under "${HEADING}"`);
  assert.deepEqual(rows.map((r) => r[0]).sort(), direct);
});

test('the register names the versions that the lock file installs', () => {
  const wrong = rows.filter(([name, version]) => lock[`node_modules/${name}`]?.version !== version)
    .map(([name, version]) => `${name}: the register says ${version}, package-lock.json says ${lock[`node_modules/${name}`]?.version}`);
  assert.deepEqual(wrong, []);
});

test('the register gives each direct package the licence that the package states', () => {
  const stated = new Map(packages().map((r) => [`${r.name}@${r.version}`, r.licence]));   // from the installed package, or the lock file where it is not installed
  const wrong = rows.filter(([name, version, , licence]) => stated.get(`${name}@${version}`) !== licence)
    .map(([name, version, , licence]) => `${name}: the register says ${licence}, the package says ${stated.get(`${name}@${version}`)}`);
  assert.deepEqual(wrong, []);
});

test('every decoder file is in the register and has its licence texts beside it', () => {
  const folder = new URL('../../client/public/decoders/', import.meta.url), names = (cell) => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
  const files = fs.readdirSync(folder).filter((d) => d !== 'LICENSES').flatMap((d) => fs.readdirSync(new URL(`${d}/`, folder)).map((f) => `${d}/${f}`));
  const listed = table('### The decoder files').map(([file, texts]) => [names(file)[0], names(texts)]);
  assert.deepEqual(listed.map(([file]) => file).sort(), files.sort());
  const text = (name) => { const at = new URL(`LICENSES/${name}`, folder); return fs.existsSync(at) ? fs.readFileSync(at, 'utf8') : ''; };
  const missing = listed.flatMap(([file, texts]) => texts.filter((t) => !text(t).trim()).map((t) => `${file}: LICENSES/${t} is missing or empty`));
  assert.deepEqual(missing, []);
  for (const [file, texts] of listed) assert.ok(texts.some((t) => licenceOfText(text(t))), `${file}: none of its texts is a licence`);
});

test('the decoder files and their licence texts are the ones whose checksums are recorded', () => {
  const folder = new URL('../../client/public/decoders/LICENSES/', import.meta.url);
  const sums = Object.fromEntries(fs.readFileSync(new URL('SHA256SUMS', folder), 'utf8').trim().split('\n').map((l) => l.split(/\s+/).reverse()));
  const files = fs.readdirSync(new URL('../', folder)).flatMap((d) => fs.readdirSync(new URL(`../${d}/`, folder)).map((f) => (d === 'LICENSES' ? f : `../${d}/${f}`)));
  const now = Object.fromEntries(files.filter((f) => !['README.md', 'SHA256SUMS'].includes(f)).map((f) => [f, crypto.createHash('sha256').update(fs.readFileSync(new URL(f, folder))).digest('hex')]));
  assert.deepEqual(now, sums);
});

// Every host in an address in the code: a new one is either a thing that is fetched, which belongs in the register, or
// a name in a data format, which goes in the second list.
test('the code names no web address that is not accounted for', () => {
  const fetched = ['api.openai.com', 'api.polyhaven.com', 'cdn.jsdelivr.net', 'polyhaven.com'];
  const names = ['creativecommons.org', 'github.com', 'localhost', 'purl.org', 'www.ebu.ch', 'www.europeana.eu', 'www.openarchives.org', 'www.w3.org'];
  const root = fileURLToPath(new URL('../../', import.meta.url)), found = new Set();
  const dirs = ['client', 'client/src', 'server', 'shared', 'test/fixtures'];
  const files = ['vite.config.js', ...dirs.flatMap((d) => fs.readdirSync(path.join(root, d)).map((f) => `${d}/${f}`))].filter((f) => /\.(m?js|html|css)$/.test(f));
  for (const f of files) for (const [, host] of read(f).matchAll(/(?:https?|wss?):\/\/([a-z0-9][a-z0-9.-]*[a-z0-9])/gi)) found.add(host);
  assert.deepEqual([...found].sort(), [...fetched, ...names].sort());
  for (const word of ['OpenAI', 'Poly Haven', 'cdn.jsdelivr.net']) assert.ok(read('THIRD-PARTY.md').includes(word), word);
});

test('client/public holds the decoders and nothing else', () => {
  assert.deepEqual(fs.readdirSync(new URL('../../client/public/', import.meta.url)).filter((f) => f !== '.DS_Store'), ['decoders']);
});

test('the built page carries the licence text of every package in it', { skip: fs.existsSync(new URL('../../node_modules/vite', import.meta.url)) ? false : 'the packages are not installed' }, async () => {
  const { build } = await import('vite');
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const { output } = await build({ configFile: path.join(root, 'vite.config.js'), root: path.join(root, 'client'), logLevel: 'error', build: { write: false } });
  const inside = new Set(output.flatMap((o) => (o.type === 'chunk' ? Object.keys(o.modules) : o.originalFileNames)).map(packageOf).filter(Boolean));
  assert.ok(inside.has('three') && inside.has('socket.io-client'), 'the build shows no packages, so there is nothing to check');
  const notices = String(output.find((o) => o.fileName === 'THIRD-PARTY-NOTICES.txt')?.source ?? '');
  for (const name of inside) {
    const dir = path.join(root, 'node_modules', name), text = fs.readdirSync(dir).filter((f) => /^licen[cs]e/i.test(f)).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
    const holder = /^.*copyright (?:\(c\)|©).*$/im.exec(text)?.[0].trim();
    assert.ok(holder && notices.includes(holder), `${name}: its copyright line is not in the notices`);
  }
  assert.ok(notices.includes('Arseny Kapoulkine'), 'the notice inside a module that three bundles is not in the notices');
});

test('the licence script lists every package of the lock file with a licence', () => {
  const all = packages();
  assert.equal(all.length, Object.keys(lock).length - 1);                 // all but the project itself
  assert.deepEqual(all.filter((r) => r.installed && !r.licence).map((r) => r.name), []);
});

test('a licence text is known by its wording, and the first one in a file counts', () => {
  const mit = 'Permission is hereby granted, free of charge, to any person obtaining a copy', apache = 'Apache License\n   Version 2.0, January 2004';
  assert.equal(licenceOfText(mit), 'MIT');
  assert.equal(licenceOfText(`${mit}\n\nBundled code:\n${apache}`), 'MIT');
  assert.equal(licenceOfText('All rights reserved.'), null);
});

test('the script reports a second licence file that contradicts the stated licence', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'glossy-licences-')), dir = path.join(root, 'node_modules/two');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(root, 'package-lock.json'), JSON.stringify({ packages: { '': {}, 'node_modules/two': { version: '1.0.0', license: 'MIT' } } }));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version: '1.0.0', license: 'MIT' }));
  fs.writeFileSync(path.join(dir, 'LICENSE'), 'Permission is hereby granted, free of charge, to any person obtaining a copy');
  assert.deepEqual(packages(root)[0].notes, []);
  fs.writeFileSync(path.join(dir, 'LICENSE-other'), 'GNU LESSER GENERAL PUBLIC LICENSE');
  assert.match(packages(root)[0].notes.join(), /LICENSE-other reads as MIT, LGPL-3\.0-or-later/);
});
