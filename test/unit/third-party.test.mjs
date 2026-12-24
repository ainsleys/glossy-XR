// node --test: THIRD-PARTY.md against package.json and package-lock.json. Every direct dependency and dev dependency
// has one row in the register's table of packages, with the version that the lock file installs, and no row is left
// over from a package that is gone, and with the licence that the package states. Every decoder build has its licence
// texts beside it, unchanged. No other file is served from client/public, and the code fetches from no address that is not
// listed here. The built page carries the licence texts of the packages in it. The licence script lists every package of
// the lock file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { licenceOfText, packageOf, packages } from '../../scripts/third-party.mjs';

const read = (f) => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8');
const pkg = JSON.parse(read('package.json')), lock = JSON.parse(read('package-lock.json')).packages;
const list = (dir) => fs.readdirSync(dir).filter((f) => f !== '.DS_Store');   // Finder writes such files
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
  const files = list(folder).filter((d) => d !== 'LICENSES').flatMap((d) => list(new URL(`${d}/`, folder)).map((f) => `${d}/${f}`));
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
  const files = list(new URL('../', folder)).flatMap((d) => list(new URL(`../${d}/`, folder)).map((f) => (d === 'LICENSES' ? f : `../${d}/${f}`)));
  const now = Object.fromEntries(files.filter((f) => !['README.md', 'SHA256SUMS'].includes(f)).map((f) => [f, crypto.createHash('sha256').update(fs.readFileSync(new URL(f, folder))).digest('hex')]));
  assert.deepEqual(now, sums);
});

// Addresses that the code can fetch: those in its strings. Comments do not count, nor does a host that can never be a
// third party: this machine, a private network, and the names and address ranges reserved for examples. A host counts
// only when the string holds all of it. One that a placeholder or a variable cuts off or goes on with is reported in the
// test's output as built from parts, and does not fail.
const FETCHED = ['api.openai.com', 'api.polyhaven.com', 'cdn.jsdelivr.net'];               // in the register, under what is fetched
const NAMES = ['creativecommons.org', 'github.com', 'polyhaven.com', 'purl.org', 'www.ebu.ch', 'www.europeana.eu', 'www.openarchives.org', 'www.w3.org'];   // names in a data format, or links that are only written out
const RESERVED = /^(.+\.)?(example\.(org|com|net)|example|test|localhost|invalid)$/;
const RANGES = new net.BlockList();
for (const [at, bits] of [['0.0.0.0', 32], ['127.0.0.0', 8], ['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['169.254.0.0', 16], ['192.0.2.0', 24], ['198.51.100.0', 24], ['203.0.113.0', 24]]) RANGES.addSubnet(at, bits, 'ipv4');
for (const [at, bits] of [['::', 128], ['::1', 128], ['fe80::', 10], ['fc00::', 7], ['2001:db8::', 32], ['3fff::', 20]]) RANGES.addSubnet(at, bits, 'ipv6');
for (const { address, family } of Object.values(os.networkInterfaces()).flat()) RANGES.addAddress(address.split('%')[0], family.toLowerCase());
const never = (host) => { const kind = net.isIP(host); return kind ? RANGES.check(host, `ipv${kind}`) : RESERVED.test(host); };
const vite = fs.existsSync(new URL('../../node_modules/vite', import.meta.url)) ? await import('vite') : null, skip = vite ? false : 'the packages are not installed';

const PART = '\0';                                                        // stands for a part of a string that only a run can tell
/** The text of a string expression, with its unknown parts as PART; null for any other expression. */
function textOf(n) {
  if (n.type === 'ParenthesizedExpression') return textOf(n.expression);
  if (n.type === 'Literal') return typeof n.value === 'string' ? n.value : null;
  if (n.type === 'TemplateLiteral') return n.quasis.map((q, i) => (i ? textOf(n.expressions[i - 1]) ?? PART : '') + (q.value.cooked ?? q.value.raw)).join('');
  if (n.type !== 'BinaryExpression' || n.operator !== '+') return null;
  const sides = [textOf(n.left), textOf(n.right)];
  return sides.every((t) => t === null) ? null : sides.map((t) => t ?? PART).join('');
}

/** Of a script's strings, or a page outside its comments: `hosts`, whole, neither listed nor of no concern; `parts`, the addresses whose host is not whole. */
function addresses(file, code) {
  const texts = [], hosts = new Set(), parts = new Set();
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    const text = n.type ? textOf(n) : null;
    if (text !== null) texts.push(text);
    // the pieces of a string that was read as one are not read again alone; what stands in its placeholders is
    const inner = (m) => (m.type === 'ParenthesizedExpression' ? inner(m.expression) : m.type === 'TemplateLiteral' ? m.expressions.forEach(inner) : m.type === 'BinaryExpression' && m.operator === '+' ? [m.left, m.right].forEach(inner) : m.type === 'Literal' ? null : walk(m));
    if (text !== null) inner(n); else for (const v of Object.values(n)) walk(v);
  };
  if (/\.m?js$/.test(file)) walk(vite.parseAst(code)); else texts.push(code.replace(/<!--[\s\S]*?-->|\/\*[\s\S]*?\*\//g, ''));
  for (const text of texts) for (const [whole, authority] of text.matchAll(/(?:https?|wss?):\/\/([^\s/?#"'`<>\\(),;|]*)/gi)) {
    // the host, then the end, a port (which may be a part), or the full stop of a sentence
    const host = /^(?:[^@]*@)?(?:\[([0-9a-f:.]+)\]|([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?))(?::[\d\0]+|\.)?$/i.exec(authority);
    const name = (host?.[1] ?? host?.[2])?.toLowerCase();
    if (name) { if (!never(name) && ![...FETCHED, ...NAMES].includes(name)) hosts.add(name); } else if (authority.includes(PART)) parts.add(whole.replaceAll(PART, '…'));
  }
  return { hosts: [...hosts], parts: [...parts] };
}

test('the code fetches from no address that is not in the register', { skip }, (t) => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const files = [...fs.readdirSync(root).filter((f) => /\.config\.m?js$/.test(f)), ...['client', 'server', 'shared', 'scripts', 'test'].flatMap((d) => fs.readdirSync(path.join(root, d), { recursive: true }).map((f) => path.join(d, f)))]
    .filter((f) => /\.(m?js|html|css)$/.test(f) && !f.startsWith(path.join('client', 'public')));
  assert.ok(files.length > 50, 'the files were not found');
  const all = files.map((f) => [f, addresses(f, read(f))]), found = all.flatMap(([f, { hosts }]) => hosts.map((h) => `${f}: ${h}`));
  for (const [f, { parts }] of all) for (const p of parts) if (p !== 'http://…' && p !== 'https://…') t.diagnostic(`built from parts, not checked: ${f}: ${p}`);
  assert.deepEqual(found, [], 'a new address: put what is fetched from it in THIRD-PARTY.md and its host in FETCHED, or in NAMES if nothing is fetched');
  const register = read('THIRD-PARTY.md');
  for (const word of ['OpenAI', 'Poly Haven', 'cdn.jsdelivr.net']) assert.ok(register.includes(word), word);
  const model = /GLOSSY_WHISPER_MODEL \|\| '([^']+)'/.exec(read('server/transcribe.js'))?.[1];
  assert.ok(model && register.includes(model), `the default speech model ${model} is not in the register`);
});

test('a new address in a string is found; one in a comment, on a private network, reserved for examples or built from parts is not', { skip }, () => {
  const other = ['https:', '//cdn.new-host.io/a.js'].join('');              // joined at run time, so that the test above does not find it here
  const newHosts = (file, code) => addresses(file, code).hosts;
  assert.deepEqual(newHosts('a.js', `fetch('${other}')`), ['cdn.new-host.io']);
  assert.deepEqual(newHosts('a.mjs', `const u = \`${other}?v=\${1}\`;`), ['cdn.new-host.io']);
  assert.deepEqual(newHosts('a.html', `<script src="${other}"></script>`), ['cdn.new-host.io']);
  assert.deepEqual(newHosts('a.js', `// see ${other}\n/* and ${other} */ const quote = /["'\`]/;`), []);
  assert.deepEqual(newHosts('a.html', `<!-- ${other} -->`), []);
  assert.deepEqual(newHosts('a.js', "fetch('http://127.0.0.1:3000'); fetch('http://localhost:1'); fetch('https://example.org/a'); fetch('https://cdn.jsdelivr.net/a')"), []);
  const at = (host) => newHosts('a.js', `fetch('https://${host}/a')`);
  for (const host of ['192.0.2.7:5173', '198.51.100.1', '203.0.113.9', '10.1.2.3', '172.16.0.1', '192.168.1.5', '127.0.0.2', '[::1]:3000', '[fe80::1]', '[2001:db8::1]', 'a.example', 'b.test', 'c.invalid', 'd.localhost:80', 'www.example.com', 'example.net']) assert.deepEqual(at(host), [], host);
  for (const host of ['192.0.3.7', '172.32.0.1', '8.8.8.8', '2606:4700::1111', 'example.org.new-host.io', 'notexample.com', 'user@cdn.new-host.io:8443']) assert.equal(at(host.includes('::') ? `[${host}]` : host).length, 1, host);
  // a host that the string does not hold whole is a part, never a new host by the piece that is there
  const start = other.replace('/a.js', '');
  for (const code of [`\`https:${'//'}n\${i}.example\``, `\`${start}\${path}\``, `'${start}' + path`, `'${start.replace('cdn.new-host.io', 'n')}' + i + '.io/a'`, `\`https:${'//'}\${host}/a\``]) {
    const got = addresses('a.js', `f(${code})`);
    assert.deepEqual([got.hosts, got.parts.length], [[], 1], code);
  }
  assert.deepEqual(addresses('a.js', `f(\`https:${'//'}AGENT: \${words}\`)`), { hosts: [], parts: [] });   // no address: a colon and no port
  // whole hosts beside parts are still found
  for (const code of [`\`${start}:\${port}/a\``, `'${start}/' + path`, `'https:' + '//cdn.new-host.io/a'`, `\`\${f('${other}')}\``, `'x' + (y ? '${other}' : '')`]) assert.deepEqual(newHosts('a.js', `f(${code})`), ['cdn.new-host.io'], code);
});

test('client/public holds the decoders and nothing else', () => {
  assert.deepEqual(list(new URL('../../client/public/', import.meta.url)), ['decoders']);
});

test('the built page carries the licence text of every package in it', { skip }, async () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const { output } = await vite.build({ configFile: path.join(root, 'vite.config.js'), root: path.join(root, 'client'), logLevel: 'error', build: { write: false } });
  const inside = new Set(output.flatMap((o) => (o.type === 'chunk' ? Object.keys(o.modules) : o.originalFileNames)).map(packageOf).filter(Boolean));
  assert.ok(inside.has('three') && inside.has('socket.io-client'), 'the build shows no packages, so there is nothing to check');
  const notices = String(output.find((o) => o.fileName === 'THIRD-PARTY-NOTICES.txt')?.source ?? '');
  for (const name of inside) {
    const dir = path.join(root, 'node_modules', name), texts = fs.readdirSync(dir).filter((f) => /^licen[cs]e/i.test(f)).map((f) => fs.readFileSync(path.join(dir, f), 'utf8').split('\n# Licenses of bundled')[0].trim());
    assert.ok(notices.includes(`${name} ${JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version} (`), `${name} is not in the notices`);
    assert.ok(texts.length && texts.every((t) => notices.includes(t)), `${name}: the text of its licence file is not in the notices`);
  }
  // comments inside the modules used: a bundled project's notice, a "(c) year" without the word copyright, and an import
  for (const line of ['by Arseny Kapoulkine', '(c) 2005 Elsevier Inc.', 'imported from https://github.com/galkn/parseuri', 'Steven Levithan']) assert.ok(notices.includes(line), `not in the notices: ${line}`);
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
