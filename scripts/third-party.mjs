// Prints every npm package that package-lock.json names, with its version and the licence it states.
//
//   node scripts/third-party.mjs          the full list, as a Markdown table
//   node scripts/third-party.mjs --odd    only the packages to look at by hand
//
// Run it after `npm ci`. For an installed package the licence is the one in the package's own package.json. npm installs
// the builds for one kind of machine only, so for the others the licence comes from package-lock.json and the row says
// so. The script also reads each package's licence file and compares it with the stated licence. It knows a few common
// licence texts by their wording; a text it does not know is reported, not guessed. It does not look inside a package
// for code that the package has bundled from elsewhere. `noticesPlugin` below is used by vite.config.js: it writes the
// licence texts of the packages in a built page into that page's folder. THIRD-PARTY.md is the register that this list belongs to.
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

// the older ways to write the field: {type} and a list of {type}. A list does not say whether it means "or" or "and".
const named = (l) => (Array.isArray(l) ? l.map(named).filter(Boolean).join(', ') : typeof l === 'object' && l ? l.type : l) || null;

const licenceFiles = (dir, names = /^(licen[cs]e|copying)/i) => fs.readdirSync(dir).filter((f) => names.test(f) && fs.statSync(path.join(dir, f)).isFile());

// a comment that names a copyright, a licence or the place that the code was imported from
const CREDIT = /copyright|\(c\)\s*\d{4}|@license|licensed under|terms of .{0,20}licen[cs]e|\(MIT licen[cs]e\)|imported from https?:/i;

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
      const files = licenceFiles(dir);
      if (!files.length) notes.push('no licence file');
      const texts = files.map((f) => licenceOfText(fs.readFileSync(path.join(dir, f), 'utf8')));
      if (files.length && (texts.every((t) => !t) || texts.some((t) => t && !licence?.includes(t)))) notes.push(`licence file ${files.join(', ')} reads as ${texts.map((t) => t ?? 'a text this script does not know').join(', ')}`);
    } else if (!licence) notes.push('not installed here, and package-lock.json names no licence');
    rows.push({ name, version: entry.version, licence, installed, notes });
  }
  return rows.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.version < b.version ? -1 : 1));
}

// The package that a module of a build comes from. Vite and Rolldown add small modules of their own, whose names start
// with a zero byte; the project's own modules give null.
export function packageOf(id) {
  if (id.startsWith('\0')) return /^\0(vite|rolldown)\//.exec(id)?.[1] ?? null;
  return /^.*node_modules\/(?:@[^/]+\/)?[^/]+/.exec(id)?.[0].split('node_modules/').pop() ?? null;
}

/**
 * A Vite plugin for the build only. It writes THIRD-PARTY-NOTICES.txt into the built page: for each package with code or
 * files in the build, its name, version, stated licence and its licence and notice files, and the comments in the modules used
 * that name a copyright, a licence or the place the code was imported from, which the build itself drops.
 */
export function noticesPlugin(root = ROOT) {
  return {
    name: 'third-party-notices', apply: 'build',
    generateBundle(_options, bundle) {
      const found = new Map();                                             // package -> its folder and the comments in its modules
      const add = (id) => {
        const name = packageOf(id); if (!name) return;
        const at = id.lastIndexOf(`node_modules/${name}`), own = !id.startsWith('\0');
        const dir = own ? path.resolve(root, 'client', id.slice(0, at), 'node_modules', name) : path.join(root, 'node_modules', name);
        if (!found.has(dir)) found.set(dir, { name, comments: new Set() });
        const file = own && path.resolve(root, 'client', id.split('?')[0]);
        if (!file || !/\.[cm]?js$/.test(file) || !fs.existsSync(file)) return;
        for (const [c] of fs.readFileSync(file, 'utf8').matchAll(/\/\*[\s\S]*?\*\/|(?:^[ \t]*\/\/.*(?:\n|$))+/gm)) {
          if (c.length < 4000 && CREDIT.test(c)) found.get(dir).comments.add(c.trim());
        }
      };
      for (const out of Object.values(bundle)) for (const id of out.type === 'chunk' ? Object.keys(out.modules) : out.originalFileNames ?? []) add(id);
      const parts = [...found].sort((a, b) => (a[1].name < b[1].name ? -1 : 1)).map(([dir, { name, comments }]) => {
        const own = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
        // Vite's file goes on with the licences of what the Vite program bundles, none of which is in the page
        const texts = licenceFiles(dir, /^(licen[cs]e|copying|notice)/i).map((f) => fs.readFileSync(path.join(dir, f), 'utf8').split('\n# Licenses of bundled dependencies')[0].trim());
        return [`${name} ${own.version} (${named(own.license) ?? named(own.licenses) ?? 'no licence stated'})`, ...(texts.length ? texts : ['The package holds no licence file.']), ...comments].join('\n\n');
      });
      const line = `\n\n${'='.repeat(80)}\n\n`;
      this.emitFile({ type: 'asset', fileName: 'THIRD-PARTY-NOTICES.txt', source: ['Third-party packages with code or files in this page, and their licence texts.\nThe texts for the Draco and Basis Universal decoder builds are in decoders/LICENSES/.', ...parts].join(line) + '\n' });
    },
  };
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
