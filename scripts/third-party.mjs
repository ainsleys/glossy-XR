// Prints every npm package that package-lock.json names, with its version and the licence it states.
//
//   node scripts/third-party.mjs          the full list, as a Markdown table
//   node scripts/third-party.mjs --odd    only the packages to look at by hand
//
// Run it after `npm ci`. For an installed package the licence is the one in the package's own package.json. npm installs
// the builds for one kind of machine only, so for the others the licence comes from package-lock.json and the row says
// so. The script also reads each package's licence file and compares it with the stated licence. It knows a few common
// licence texts by their wording; a text it does not know is reported, not guessed. It does not look inside a package
// for code that the package has bundled from elsewhere. THIRD-PARTY.md is the register that this list belongs to.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// The wording that tells each text from the others. A file that holds several texts (a package's own licence, then those
// of the code it bundles) counts as the one that comes first; ISC stands before 0BSD because their first words are the same.
const TEXTS = [
  ['Apache-2.0', /Apache License,?\s+Version 2\.0/i],
  ['MPL-2.0', /Mozilla Public License,? (?:Version|v\.) ?2\.0/i],
  ['LGPL-3.0-or-later', /GNU LESSER GENERAL PUBLIC LICENSE/i],
  ['BSD-3-Clause', /Redistribution and use in source and binary forms[\s\S]*(?:Neither the name|may not be used to endorse|names of its contributors)/i],
  ['BSD-2-Clause', /Redistribution and use in source and binary forms/i],
  ['MIT', /Permission is hereby granted, free of charge, to any person obtaining/i],
  ['ISC', /Permission to use, copy, modify, and(?:\/or)? distribute this software for any purpose with or without fee is hereby granted, provided/i],
  ['0BSD', /Permission to use, copy, modify, and(?:\/or)? distribute this software for any purpose with or without fee is hereby granted/i],
];
export function licenceOfText(text) {
  const flat = text.replace(/\s+/g, ' ');
  return TEXTS.map(([id, re]) => [id, flat.search(re)]).filter(([, at]) => at >= 0).sort((a, b) => a[1] - b[1])[0]?.[0] ?? null;
}

// the older ways to write the field: {type} and a list of {type}
const named = (l) => (Array.isArray(l) ? l.map(named).filter(Boolean).join(' OR ') : typeof l === 'object' && l ? l.type : l) || null;

/** One row for each package in the lock file: {name, version, licence, installed, notes[]}. */
export function packages(root = ROOT) {
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  const rows = [];
  for (const [place, entry] of Object.entries(lock.packages)) {
    if (!place) continue;                                                  // the project itself
    const dir = path.join(root, place), notes = [];
    const name = entry.name ?? place.slice(place.lastIndexOf('node_modules/') + 'node_modules/'.length);
    const installed = fs.existsSync(path.join(dir, 'package.json'));
    let licence = named(entry.license);
    if (installed) {
      const own = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
      licence = named(own.license) ?? named(own.licenses);
      if (own.version !== entry.version) notes.push(`installed version is ${own.version}`);
      if (typeof own.license !== 'string') notes.push(own.licenses || own.license ? 'licence field in an old form' : 'no licence field');
      if (entry.license && named(entry.license) !== licence) notes.push(`package-lock.json says ${named(entry.license)}`);
      const files = fs.readdirSync(dir).filter((f) => /^(licen[cs]e|copying)/i.test(f) && fs.statSync(path.join(dir, f)).isFile());
      if (!files.length) notes.push('no licence file');
      const texts = files.map((f) => licenceOfText(fs.readFileSync(path.join(dir, f), 'utf8')));
      if (files.length && !texts.some((t) => t && licence?.includes(t))) notes.push(`licence file ${files.join(', ')} reads as ${texts.map((t) => t ?? 'a text this script does not know').join(', ')}`);
    } else if (!licence) notes.push('not installed here, and package-lock.json names no licence');
    rows.push({ name, version: entry.version, licence, installed, notes });
  }
  return rows.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.version < b.version ? -1 : 1));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const all = packages(), odd = all.filter((r) => r.notes.length), rows = process.argv.includes('--odd') ? odd : all;
  if (!all.some((r) => r.installed)) { console.error('No package is installed here: run npm ci first.'); process.exit(1); }
  console.log('| Package | Version | Licence | Read from | To look at |\n|---|---|---|---|---|');
  for (const r of rows) console.log(`| ${r.name} | ${r.version} | ${r.licence ?? 'not stated'} | ${r.installed ? 'the package' : 'package-lock.json'} | ${r.notes.join('; ')} |`);
  const counts = {};
  for (const r of all) counts[r.licence ?? 'not stated'] = (counts[r.licence ?? 'not stated'] || 0) + 1;
  console.log(`\n${all.length} packages, ${all.filter((r) => r.installed).length} installed on this machine, ${odd.length} to look at.`);
  for (const [l, n] of Object.entries(counts).sort((a, b) => b[1] - a[1])) console.log(`- ${l}: ${n}`);
}
