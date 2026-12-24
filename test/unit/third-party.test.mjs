// node --test: THIRD-PARTY.md against package.json and package-lock.json. Every direct dependency and dev dependency
// has one row in the register's table of packages, with the version that the lock file installs, and no row is left
// over from a package that is gone. Every decoder build has its licence texts beside it. The licence script lists every package of the lock file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { licenceOfText, packages } from '../../scripts/third-party.mjs';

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
