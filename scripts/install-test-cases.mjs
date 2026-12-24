#!/usr/bin/env node
// Does the install test fail when it should? Each case breaks one thing, in the README or in the code, on a commit of
// its own in a throwaway clone, runs scripts/install-test.mjs on it, and checks that the test names the step that is
// broken. It ends in "CASES PASS" or "CASES FAIL", with exit code 0 or 1.
//
//   node scripts/install-test-cases.mjs                    all cases, four at a time
//   node scripts/install-test-cases.mjs <word>…            the cases whose name holds one of the words
//   node scripts/install-test-cases.mjs --readme <file>    start from this README in place of the last commit's
//   node scripts/install-test-cases.mjs --jobs <n>         n at a time
//
// The cases share npm's downloads, so all but the first few install from disk.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const words = process.argv.slice(2), option = (name) => { const i = words.indexOf(`--${name}`); return i < 0 ? null : words.splice(i, 2)[1]; };
const readme = option('readme'), jobs = Number(option('jobs') || 4);

/** Replace one piece of a file; the case is wrong itself when the piece is not there. */
const edit = (file, from, to) => (dir) => {
  const at = path.join(dir, file), old = fs.readFileSync(at, 'utf8'), text = old.replace(from, to);
  if (text === old) throw new Error(`${file} has no ${from}`);
  fs.writeFileSync(at, text);
};
const without = (...names) => (dir) => {
  for (const file of ['package.json', 'package-lock.json']) {
    const at = path.join(dir, file), json = JSON.parse(fs.readFileSync(at, 'utf8')), root = json.packages?.[''] || json;
    for (const n of names) { delete root.dependencies?.[n]; delete root.devDependencies?.[n]; if (json.packages) delete json.packages[`node_modules/${n}`]; }
    fs.writeFileSync(at, JSON.stringify(json, null, 2));
  }
};
const R = 'README.md';

// name, what is broken, what the test must say; the one that takes longest first
const CASES = [
  ['page-ignores-the-address', edit('client/src/main.js', "new URLSearchParams(location.search).get('project')", 'null'), /FAIL: page: a project did not open by its address/],
  ['nothing-broken', () => {}, /^INSTALL PASS/m],
  ['readme-no-clone-step', edit(R, /^git clone .*\n/m, ''), /FAIL: README: no "git clone" step/],
  ['readme-clone-address', edit(R, /^(git clone) \S+(\/[^/\s]+)$/m, '$1 file:///no/such/place$2'), /FAIL: git clone file:.*: it fails as it is written/],
  ['readme-clone-option', edit(R, /^git clone /m, 'git clone --branch no-such-branch '), /FAIL: git clone --branch .*: it fails as it is written[^]*no-such-branch/],
  ['readme-address-of-another', edit(R, /^(git clone) \S+(\/[^/\s]+)$/m, '$1 file://OTHER$2'), /FAIL: git clone file:.*: the address holds "another-project"/, { otherProject: true }],
  ['readme-folder-case', edit(R, /^cd (.*)$/m, (m, f) => `cd ${f.toLowerCase()}`), /FAIL: cd .*: there is no folder/],
  ['readme-no-cd-step', edit(R, /^cd .*\n/m, ''), /FAIL: npm install: exit code[^]*package\.json/],
  ['readme-no-install-step', edit(R, /^npm install\n/m, ''), /FAIL: npm run dev: the command ended[^]*concurrently: (command )?not found/],
  ['readme-start-command', edit(R, /^npm run dev /m, 'npm run develop '), /FAIL: npm run develop: the command ended[^]*Missing script: "develop"/],
  ['readme-page-port', edit(R, 'page on http://localhost:5173', 'page on http://localhost:5174'), /FAIL: ports: the README says "http:.*5174" for the page/],
  ['readme-api-port', edit(R, 'API on :3000', 'server on :3001'), /FAIL: ports: the README says "server on :3001" for the server/],
  ['readme-port-in-a-sentence', edit(R, 'Then open http://localhost:5173', 'Then open http://localhost:5174'), /FAIL: ports: the README says "http:.*5174" for the page/],
  ['readme-production-command', edit(R, 'npm run build && npm start', 'npm run build && npm run serve'), /FAIL: npm run build && npm run serve: the command ended[^]*Missing script: "serve"/],
  ['readme-node-version', edit(R, 'Node 22.13 or newer', 'Node 22.12 or newer'), /FAIL: Node: the README asks for 22.12 or newer and package.json for >=22.13/],
  ['server-port', edit('server/index.js', 'process.env.PORT || 3000', 'process.env.PORT || 3001'), /FAIL: ports: the server listens on port 3001 and the page looks for it on 3000/],
  ['page-draws-nothing', edit('client/src/main.js', 'renderer.render(scene, camera);', ''), /FAIL: page: the canvas stayed one flat colour/],
  ['page-package-missing', without('three-mesh-bvh'), /FAIL: page: the page did not start: .*three-mesh-bvh/],
  // the tool is on this machine's PATH, as after `npm install -g`, and not in the clone
  ['tool-only-on-this-machine', without('concurrently'), /FAIL: npm run dev: the command ended[^]*concurrently: (command )?not found/, { globalTools: true }],
  // with no --from, on the checkout that the script is in; and run from a git hook, where git points every git command at that checkout
  ['own-checkout-from-a-hook', () => {}, /^INSTALL PASS/m, { own: [], gitDir: true }],
  // its last commit is whole, and the branch asked for is not
  ['own-checkout-another-branch', () => {}, /^Installing [^]*FAIL: README: no "git clone" step/, { own: ['--ref', 'broken'], broken: edit(R, /^git clone .*\n/m, '') }],
  ['stopped-while-installing', () => {}, /ok +cd /, { stopAt: / ok +cd / }],
  ['output-cut-off', () => {}, null, { cutAt: /INSTALL|ok +cd / }],
  ['stopped-while-serving', () => {}, /ok +usual ports/, { stopAt: / ok +usual ports/ }],
];

const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'glossy-cases-')));
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
const git = (dir, ...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=cases', '-c', 'user.email=cases@localhost', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const running = new Set();
let stopping = false;
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, async () => {
  stopping = true;
  for (const c of running) c.kill('SIGTERM');                 // each clears its own folder away
  await Promise.all([...running].map((c) => new Promise((ok) => c.on('close', ok))));
  fs.rmSync(top, { recursive: true, force: true }); process.exit(2);
});

const ps = (columns) => execFileSync('ps', ['-axo', columns], { encoding: 'utf8', maxBuffer: 1 << 28 }).trim().split('\n').map((l) => l.trim().split(/\s+/));
/** Add to `groups` the process groups of everything that `pid` has started. The install test gives each of its commands a group, and what a command starts stays in it when its parent has gone. */
function noteGroups(pid, groups) {
  const all = ps('pid=,ppid=,pgid='), below = new Set([String(pid)]);
  for (let n = 0; n < below.size;) { n = below.size; for (const [p, parent] of all) if (below.has(parent)) below.add(p); }
  const own = all.find(([p]) => p === String(process.pid))?.[2];
  for (const [p, , group] of all) if (below.has(p) && group !== own) groups.add(group);
}
const alive = (groups) => ps('pgid=,pid=,command=').filter(([group]) => groups.has(group)).map(([, ...words]) => words.join(' ').slice(0, 100)).filter((p) => !p.includes('<defunct>'));   // a program that has ended may stay listed until its parent asks for its exit code

/** Run the install test on one case. Resolves with its name when the answer is wrong, or null. */
async function run([name, breakIt, expected, how = {}]) {
  const dir = path.join(top, name), tmp = path.join(top, `${name}.tmp`), commit = () => git(dir, 'commit', '--quiet', '--allow-empty', '-a', '--no-verify', '-m', name);
  fs.mkdirSync(tmp);
  git(ROOT, 'clone', '--quiet', ROOT, dir);
  if (readme) fs.copyFileSync(readme, path.join(dir, R));
  breakIt(dir);
  if (how.otherProject) {
    const other = path.join(top, 'other/glossy-XR.git');
    fs.mkdirSync(other, { recursive: true }); fs.writeFileSync(path.join(other, 'package.json'), '{ "name": "another-project" }');
    git(other, 'init', '--quiet'); git(other, 'add', 'package.json'); git(other, 'commit', '--quiet', '-m', 'other');
    edit(R, 'file://OTHER', `file://${path.dirname(other)}`)(dir);
  }
  let script = path.join(ROOT, 'scripts/install-test.mjs');
  if (how.own) { fs.copyFileSync(script, path.join(dir, 'scripts/install-test.mjs')); script = path.join(dir, 'scripts/install-test.mjs'); fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules')); }
  commit();
  if (how.broken) { const at = git(dir, 'rev-parse', '--abbrev-ref', 'HEAD'); git(dir, 'switch', '--quiet', '-c', 'broken'); how.broken(dir); commit(); git(dir, 'switch', '--quiet', at === 'HEAD' ? '-' : at); }
  const tools = path.join(top, 'global-tools');
  if (how.globalTools) { fs.symlinkSync(path.join(ROOT, 'node_modules/.bin'), tools); fs.accessSync(path.join(tools, 'concurrently'), fs.constants.X_OK); }
  const state = () => git(dir, 'for-each-ref') + git(dir, 'status', '--porcelain', '--branch'), before = state();

  const child = spawn(process.execPath, [script, ...(how.own || ['--from', dir]), '--npm-cache', path.join(top, 'npm')], {
    env: { ...env, TMPDIR: tmp, ...(how.globalTools && { PATH: `${tools}${path.delimiter}${env.PATH}` }), ...(how.gitDir && { GIT_DIR: path.join(dir, '.git'), GIT_WORK_TREE: dir }) }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  running.add(child);
  let text = '', sent = false;
  const groups = new Set(), watch = setInterval(() => noteGroups(child.pid, groups), 500);
  const interrupt = () => { noteGroups(child.pid, groups); child.kill('SIGINT'); setTimeout(() => child.kill('SIGINT'), 50); };   // twice, as npm passes it on
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { text += d; if (how.stopAt?.test(text) && !sent) { sent = true; setTimeout(interrupt, 500); } if (how.cutAt?.test(text)) s.destroy(); });
  const code = await new Promise((ok) => child.on('exit', (c, signal) => ok(c ?? signal)));
  running.delete(child); clearInterval(watch);
  if (stopping) return null;
  const wrong = [], want = how.stopAt ? 2 : !expected || /PASS/.test(expected.source) ? 0 : 1;
  if (code !== want) wrong.push(`exit code ${code}, not ${want}`);
  if (expected && !expected.test(text)) wrong.push(`it did not say ${expected}`);
  if (how.stopAt && /INSTALL (PASS|FAIL)/.test(text)) wrong.push('it gave a verdict after it was stopped');
  if (state() !== before) wrong.push('it changed the repository it was pointed at');
  // the browser's own helpers may need a moment to end; a command of the README that still runs now was left running
  const browser = (p) => /chrom/i.test(p), commands = alive(groups).filter((p) => !browser(p));
  for (let i = 0; i < 20 && alive(groups).some(browser); i++) await new Promise((ok) => setTimeout(ok, 100));
  const left = fs.readdirSync(tmp).filter((f) => f.startsWith('glossy-install-')), still = [...commands, ...alive(groups).filter(browser)];
  if ((how.stopAt || how.cutAt) && !groups.size) wrong.push('no program was seen before it was stopped, so what it leaves running is not known');
  if (left.length) wrong.push(`it left ${left.join(', ')} behind`);
  if (still.length) wrong.push(`it left programs running: ${still.join(' | ')}`);
  const verdict = /INSTALL (?:PASS|FAIL).*/.exec(text)?.[0] || (how.cutAt ? 'nobody read the rest' : 'stopped');
  console.log(`  ${wrong.length ? 'WRONG' : 'ok   '}  ${name.padEnd(28)} ${verdict.slice(0, 150)}`);
  if (wrong.length) console.log(`         ${wrong.join('; ')}\n${text.trim().split('\n').slice(-15).map((l) => `         | ${l}`).join('\n')}`);
  return wrong.length ? name : null;
}
/** A case that cannot be set up (the README no longer has the words it changes) is wrong too, and the others go on. */
const tryRun = (c) => run(c).catch((e) => { if (stopping) return null; console.log(`  WRONG  ${c[0].padEnd(28)} the case could not be set up: ${e.message.split('\n')[0]}`); return c[0]; });

const began = Date.now(), queue = CASES.filter(([n]) => !words.length || words.some((w) => n.includes(w))), wrong = [], total = queue.length;
if (!total) { console.error('No case has such a name.'); process.exit(2); }
try {
  await Promise.all(Array.from({ length: jobs }, async () => { while (queue.length && !stopping) { const w = await tryRun(queue.shift()); if (w) wrong.push(w); } }));
} finally { if (!stopping) fs.rmSync(top, { recursive: true, force: true, maxRetries: 5 }); }
if (stopping) await new Promise(() => {});
console.log(`CASES ${wrong.length ? 'FAIL' : 'PASS'}  ${total - wrong.length} of ${total} as expected  ${Math.round((Date.now() - began) / 1000)} s`);
process.exit(wrong.length ? 1 : 0);
