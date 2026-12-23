#!/usr/bin/env node
// Can someone install this from the README alone? The script clones the repository into an empty folder, runs the
// commands under "Run it" in that clone's own README exactly as they are written, makes a project in the page and
// checks that the room is drawn. It then does the same with the production command. It prints one line per step and
// ends in "INSTALL PASS" or "INSTALL FAIL: <step>: <why>".
//
//   node scripts/install-test.mjs                         the commit this checkout stands on
//   node scripts/install-test.mjs --ref <commit|branch>   another commit of this repository
//   node scripts/install-test.mjs --from <url|folder>     another repository, such as the public address
//   node scripts/install-test.mjs --readme <file>         follow this README in place of the clone's (to try a wording, or to see the test fail)
//   node scripts/install-test.mjs --keep                  leave the folder in place afterwards
//   node scripts/install-test.mjs --npm-cache <folder>    let npm keep its downloads there, for many runs in a row (scripts/install-test-cases.mjs)
//
// Exit code: 0 pass, 1 fail, 2 when the test itself could not run (no browser for it, no git) or was stopped.
//
// What it does not take from this machine: the clone gets an empty home folder, so npm starts with no cache and no
// settings; variables that git, npm, Node or this project read are dropped; and the PATH holds only Node, npm, git,
// ffmpeg and the system's own folders, so a tool that someone installed with `npm install -g` is not found (unless npm
// itself is installed into the system's folders). The browser that looks at the page belongs to the checkout the
// script runs from.
//
// What differs from a newcomer's first try. The code is the commit under test: the README's own clone command is only run
// to see that it works and brings this project. The ports are free ones, so a server that is already running is
// left alone: that the usual ports fit together, and are the ones the README names, is checked apart from that. Node is
// this machine's: that it is new enough is checked, and the oldest version the README allows is not tried.

import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** A step that failed: which one, and why. */
export class StepError extends Error { constructor(step, why) { super(`${step}: ${why}`); this.step = step; this.why = why; } }

// ---- reading the README --------------------------------------------------------

/** The text under a `## heading`, up to the next one of the same level. */
export function section(readme, heading) {
  const lines = readme.split('\n'), at = lines.findIndex((l) => l.trim() === `## ${heading}`);
  if (at < 0) return null;
  const end = lines.findIndex((l, i) => i > at && /^## /.test(l));
  return lines.slice(at + 1, end < 0 ? undefined : end).join('\n');
}

/** The commands of the first `sh` block of a text, one by one (`a && b` is two), without their comments; and the address its comments give. */
export function shellBlock(text) {
  const m = /^```(?:sh|bash|shell)\n([\s\S]*?)^```/m.exec(text || '');
  if (!m) return null;
  const commands = m[1].split('\n').map((l) => l.replace(/(^|\s)#.*$/, '')).flatMap((l) => l.split('&&')).map((c) => c.trim()).filter(Boolean);
  return { commands, url: /(?<!\bAPI (?:server )?(?:on|at) `?)https?:\/\/localhost:\d+[^\s`,)]*/i.exec(m[1])?.[0] || null };
}

/** The address and the folder of a `git clone` command. */
export function cloneOf(command) {
  const words = command.split(/\s+/).slice(2), at = words.findIndex((w) => /:\/\/|^git@|\.git$/.test(w));
  if (at < 0) return null;
  return { url: words[at], folder: words[at + 1] || words[at].split(/[/:]/).at(-1).replace(/\.git$/, '') };
}

/** Every local address and port that a text names, and whose it must be: the page's, the server's, or one of the two when the words do not say. */
function portsIn(text, whose = null) {
  const found = [], take = (of) => (m, port = '') => { found.push({ text: m.replace(/[.:;`]+$/, ''), port, of: whose || of(m) }); return ' '; };
  text.replace(/\bAPI (?:server )?(?:on|at) `?https?:\/\/[^\s:/]+:(\d+)[^\s`'",)]*/gi, take(() => 'server'))
    .replace(/https?:\/\/(?:localhost|127\.0\.0\.1|<[^>\s]+>)(?::(\d+))?[^\s`'",)]*/g, take((m) => (/\/\/[^/]+\/api\b/.test(m) ? 'server' : 'page')))
    .replace(/\b(?:API|server) (?:on|at) (?:port )?`?:?(\d{2,5})\b/gi, take(() => 'server'))
    .replace(/(?:(?<!\d):|\bport )(\d{4,5})\b/gi, take(() => null));
  return found;
}
/** What is wrong with a port that the README names, given the ports that the page and the server use when nobody chooses; or null. */
export function wrongPort(named, usual) {
  const p = named.find((n) => (n.of ? n.port !== usual[n.of] : n.port !== usual.page && n.port !== usual.server));
  return p ? `the README says "${p.text}"${p.of ? ` for the ${p.of}` : ''}; the page is on port ${usual.page} and the server on ${usual.server}` : null;
}

/** What the README asks a newcomer to do. Throws a StepError when it leaves out something they need. */
export function readSteps(readme) {
  const run = section(readme, 'Run it');
  if (run === null) throw new StepError('README', 'no section "## Run it"');
  const block = shellBlock(run);
  if (!block?.commands.length) throw new StepError('README', 'no commands under "Run it"');
  if (!block.url) throw new StepError('README', 'the commands under "Run it" give no address to open');
  const clone = block.commands.find((c) => /^git clone\b/.test(c));
  if (!clone) throw new StepError('README', 'no "git clone" step under "Run it": it does not say how to get the code');
  if (!cloneOf(clone)) throw new StepError('README', `no address in "${clone}"`);
  if (/^ssh:|^[^/]+@[^/]+:/.test(cloneOf(clone).url)) throw new StepError('README', `"${clone}" works only with a key that a newcomer does not have; give the https address`);
  const node = /Node (\d+)(?:\.(\d+))? or newer/.exec(run);
  if (!node) throw new StepError('README', 'it does not say which version of Node is needed ("Node X or newer")');
  const production = /\*\*Production:?\*\*:?\s*`([^`]+)`/.exec(run);
  if (!production) throw new StepError('README', 'no production command under "Run it" ("**Production:** `...`")');
  const [last] = run.slice(production.index).split(/\n\s*\n/);   // the paragraph about production, where one process serves the page too
  return {
    setup: block.commands.slice(0, -1), start: block.commands.at(-1), url: block.url, node: node[2] ? `${node[1]}.${node[2]}` : node[1],
    production: production[1], ports: [...portsIn(run.replace(last, '')), ...portsIn(last, 'server')],
  };
}

/** Whether a Node version such as "24.1.0" is at least "22.13". */
export const nodeIsEnough = (version, wanted) => { const [a, b] = version.split('.').map(Number), [major, minor = 0] = wanted.split('.').map(Number); return a > major || (a === major && b >= minor); };

/** The environment the clone's commands get: this machine's, less what git, npm, Node or this project would read from it. */
export function cleanEnv(env, home, bin) {
  const out = {};
  for (const [k, v] of Object.entries(env)) if (!/^(GIT_|npm_|NPM_|NODE_|GLOSSY_|OPENAI_|PLAYWRIGHT_|VITE_|XDG_|INIT_CWD$|SSH_AUTH_SOCK$|HTTPS$|PORT$|API_PORT$|CI$)/.test(k)) out[k] = v;
  return { ...out, PATH: [bin, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':'), HOME: home, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1' };
}
/** Where a program is on this machine's PATH, or null. */
function which(name) { for (const p of (process.env.PATH || '').split(path.delimiter)) { const f = path.join(p, name); try { fs.accessSync(f, fs.constants.X_OK); if (fs.statSync(f).isFile()) return f; } catch {} } return null; }

// ---- running the steps -----------------------------------------------------------

const args = {};
for (let i = 2; i < process.argv.length; i++) { const a = process.argv[i]; if (!a.startsWith('--')) continue; const next = process.argv[i + 1]; args[a.slice(2)] = next && !next.startsWith('--') ? (i++, next) : true; }

const freePort = () => new Promise((ok, no) => { const s = net.createServer(); s.once('error', no); s.listen(0, () => { const { port } = s.address(); s.close(() => ok(port)); }); });
const tail = (text, n = 12) => text.trim().split('\n').slice(-n).map((l) => `      ${l}`).join('\n');
const groups = new Set();
let stopped = false;   // by Ctrl-C or a signal
/** End a command and everything it started: they share a process group that this script made. */
async function end(child) {
  if (!groups.has(child)) return;
  groups.delete(child);
  const alive = () => { try { process.kill(-child.pid, 0); return true; } catch { return false; } };
  for (const signal of ['SIGTERM', 'SIGKILL']) {
    if (!alive()) return;
    try { process.kill(-child.pid, signal); } catch {}
    for (let i = 0; i < 50 && alive(); i++) await new Promise((r) => setTimeout(r, 100));
  }
}
function start(command, { cwd, env }) {
  if (stopped) throw new Error('stopped');
  const child = spawn('/bin/sh', ['-c', command], { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  groups.add(child);
  child.text = ''; child.done = null;
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { child.text += d; });
  child.finished = new Promise((ok) => { child.on('error', (e) => { child.text += e.message; ok(child.done = 1); }); child.on('close', (code, signal) => ok(child.done = code ?? signal)); });
  return child;
}
/** Run a command to its end. Resolves with what it printed; a StepError when it fails or takes longer than `ms`. */
async function runToEnd(step, command, where, ms = 15 * 60_000) {
  const child = start(command, where);
  let timer; const late = new Promise((ok) => { timer = setTimeout(() => ok('late'), ms); });
  const code = await Promise.race([child.finished, late]);
  clearTimeout(timer); await end(child);
  if (code !== 0) throw new StepError(step, `${code === 'late' ? `not finished after ${ms / 60_000} minutes` : `exit code ${code}`}\n${tail(child.text)}`);
  return child.text;
}
async function untilAnswers(step, child, url, ms = 90_000) {
  const began = Date.now();
  while (Date.now() - began < ms) {
    if (child.done !== null) throw new StepError(step, `the command ended (${child.done}) before ${url} answered\n${tail(child.text)}`);
    try { if ((await fetch(url, { signal: AbortSignal.timeout(2000) })).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new StepError(step, `${url} did not answer in ${ms / 1000} s\n${tail(child.text)}`);
}

/** The ports used when nobody chooses: the page's and the ones it looks for the server on, from Vite's settings; the server's, from the port it asks for. Asking is stopped before the port is taken. */
async function usualPorts({ cwd, env, top }) {
  const spy = path.join(top, 'spy.mjs');
  fs.writeFileSync(spy, `import net from 'node:net'; net.Server.prototype.listen = function (a) { console.log('listens=' + (a?.port ?? a)); process.exit(0); };`);
  const [vite, server] = await Promise.all([
    runToEnd('ports', `node -e "import('vite').then((v) => v.resolveConfig({}, 'serve')).then((c) => console.log('config=' + JSON.stringify({ page: c.server.port, proxy: Object.values(c.server.proxy || {}).map((p) => new URL(p.target || p).port) })))"`, { cwd, env }),
    runToEnd('ports', 'npm run server', { cwd, env: { ...env, GLOSSY_DATA: path.join(top, 'spy-data'), GLOSSY_TRANSCRIBE: 'none', NODE_OPTIONS: `--import ${pathToFileURL(spy).href}` } }, 60_000),
  ]);
  const { page, proxy } = JSON.parse(/config=(.*)/.exec(vite)[1]);
  return { page: String(page), proxy, server: /listens=(\d+)/.exec(server)?.[1] };
}

/** Make two projects in the page the way a person does, open each by its address, and check that the room is drawn. Two, because the page opens some project whatever the address says. */
async function useThePage(step, browser, url, api, dataDir) {
  let name;
  const context = await browser.newContext({ viewport: { width: 1000, height: 700 } });
  try {
    const page = await context.newPage(), errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('dialog', (d) => d.accept(name));                 // "Project name"
    const chosen = () => page.waitForFunction((n) => { const s = document.querySelector('#project'); return s?.selectedOptions[0]?.textContent.startsWith(n) && s.value; }, name, { timeout: 30_000 }).then((h) => h.jsonValue());
    await page.goto(url);
    const made = [];
    for (name of [`${step}-one`, `${step}-two`]) {
      // Vite covers the page with its own message when a file or a package is missing: say that, not that a click failed.
      const covered = () => page.evaluate(() => document.querySelector('vite-error-overlay')?.shadowRoot.querySelector('.message')?.textContent.trim().split('\n')[0] || null);
      const why = await Promise.race([page.click('#newProject', { timeout: 30_000 }).then(() => null, (e) => e.message.split('\n')[0]), page.waitForSelector('vite-error-overlay', { state: 'attached', timeout: 30_000 }).then(covered, () => null)]);
      if (why) throw new StepError(step, `the page did not start: ${why}`);
      made.push([name, await chosen().catch(() => { throw new StepError(step, `the page did not open the new project${errors.length ? `; page error: ${errors[0]}` : ''}`); })]);
    }
    const stored = await (await fetch(`${api}/api/projects`)).json();
    for (const [n, id] of made) if (!stored.some((p) => p.id === id && p.name === n)) throw new StepError(step, 'a new project is not in the server\'s list');
    if (!fs.existsSync(path.join(dataDir, 'glossy.db'))) throw new StepError(step, 'the clone has no database, so another server answered');
    for (const [n, id] of made) {
      name = n;
      await page.goto(`${new URL(url).origin}/?project=${id}`);
      if (await chosen().catch(() => null) !== id) throw new StepError(step, 'a project did not open by its address');
    }
    // The room, without the page's controls over it: an empty canvas is one flat colour.
    await page.addStyleTag({ content: 'body *:not(canvas) { visibility: hidden !important; } canvas { visibility: visible !important; }' });
    const { default: sharp } = await import('sharp');
    let spread = 0;
    for (let i = 0; i < 40 && spread < 5; i++) {
      if (i) await page.waitForTimeout(250);
      spread = Math.max(...(await sharp(await page.locator('canvas').first().screenshot()).stats()).channels.slice(0, 3).map((c) => c.stdev));
    }
    if (spread < 5) throw new StepError(step, 'the canvas stayed one flat colour: no room was drawn');
    if (errors.length) throw new StepError(step, `page error: ${errors[0]}`);
  } finally { await context.close(); }
}

async function main() {
  const began = Date.now();
  let at = Date.now();
  const ok = (what) => { console.log(`  ok    ${what}  (${((Date.now() - at) / 1000).toFixed(1)} s)`); at = Date.now(); };
  const note = (what) => console.log(`  note  ${what}`);

  let chromium;
  try { ({ chromium } = await import('@playwright/test')); } catch { console.error('This checkout has no Playwright to look at the page with: run npm install in it.'); return 2; }
  const gitPath = which('git'), npmPath = [path.join(path.dirname(process.execPath), 'npm'), which('npm')].find((f) => f && fs.existsSync(f));
  if (!gitPath || !npmPath) { console.error(`This machine has no ${gitPath ? 'npm' : 'git'}.`); return 2; }

  const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'glossy-install-')));
  const home = path.join(top, 'home'), work = path.join(top, 'work'), bin = path.join(top, 'bin'), tmp = path.join(top, 'tmp');
  for (const d of [home, work, bin, tmp]) fs.mkdirSync(d);
  // A script that calls the program, not a link to it: npm from a version manager looks for its own files beside itself.
  for (const [name, file] of [['node', process.execPath], ['npm', npmPath], ['npx', path.join(path.dirname(npmPath), 'npx')], ['git', gitPath], ['ffmpeg', which('ffmpeg')]]) if (file && fs.existsSync(file)) fs.writeFileSync(path.join(bin, name), `#!/bin/sh\nexec '${file.replaceAll("'", `'\\''`)}' "$@"\n`, { mode: 0o755 });
  // Playwright's own handlers would end this process on Ctrl-C before the clone and its commands are cleared away
  const opening = chromium.launch({ handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  let stopping = null;
  const stop = () => (stopping ??= (async () => {
    for (const c of [...groups]) await end(c);
    await opening.then((b) => b.close()).catch(() => {});
    if (args.keep) console.log(`  kept  ${top}`); else fs.rmSync(top, { recursive: true, force: true, maxRetries: 5 });
  })());
  const giveUp = () => { stopped = true; stop().finally(() => process.exit(2)); };
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, giveUp);   // not `once`: npm passes a Ctrl-C on a second time
  for (const s of ['uncaughtException', 'unhandledRejection']) process.on(s, (e) => { console.error(e); giveUp(); });
  for (const s of [process.stdout, process.stderr]) s.on('error', () => {});   // whoever read the output has gone (`| head`): carry on to the end and clear away
  let browser;
  try { browser = await opening; }
  catch (e) { console.error(`The test's own browser did not start: ${e.message.split('\n')[0]}\nInstall it with: npx playwright install chromium`); await stop(); return 2; }

  try {
    const env = { ...cleanEnv(process.env, home, bin), TMPDIR: tmp };   // npm and Node leave files in the temporary folder
    if (args['npm-cache']) env.npm_config_cache = path.resolve(args['npm-cache']);
    // The README is read from the commit under test before anything is cloned, because its first step is the clone. git
    // runs with the clean environment too: with GIT_DIR set, as in a hook, it would work on another repository than the one it is pointed at.
    const git = (...a) => execFileSync(gitPath, a, { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const from = args.from || ROOT, source = path.join(top, 'source.git');
    let commit = null;
    if (!args.from) { try { commit = git('-C', ROOT, 'rev-parse', '--verify', `${args.ref || 'HEAD'}^{commit}`); } catch { throw new StepError('clone', `no commit ${args.ref || 'HEAD'} in this repository`); } }
    try { git('clone', '--quiet', '--bare', from, source); if (commit) git('-C', source, 'fetch', '--quiet', ROOT, commit); } catch (e) { throw new StepError('clone', `git could not clone ${from}\n${tail(String(e.stderr || e.message))}`); }
    if (!commit) { try { commit = git('-C', source, 'rev-parse', '--verify', `${args.ref || 'HEAD'}^{commit}`); } catch { throw new StepError('clone', `no commit ${args.ref || 'HEAD'} in ${from}`); } }
    git('-C', source, 'update-ref', 'refs/heads/install-test', commit); git('-C', source, 'symbolic-ref', 'HEAD', 'refs/heads/install-test');
    console.log(`Installing ${commit.slice(0, 7)} from ${args.from || 'this repository'}, following ${args.readme || 'its README'}`);
    const steps = readSteps(args.readme ? fs.readFileSync(args.readme, 'utf8') : git('-C', source, 'show', `${commit}:README.md`));
    if (!nodeIsEnough(process.versions.node, steps.node)) throw new StepError('Node', `this is ${process.versions.node} and the README asks for ${steps.node} or newer`);
    const project = JSON.parse(git('-C', source, 'show', `${commit}:package.json`)), engines = project.engines?.node;
    if (engines !== `>=${steps.node}`) throw new StepError('Node', `the README asks for ${steps.node} or newer and package.json for ${engines || 'no version'}`);
    ok(`README read: ${[...steps.setup, steps.start].join(' ; ')}`);

    let cwd = work;
    for (const command of steps.setup) {
      if (/^git clone\b/.test(command)) {
        // As the README writes it, but light: the latest commit, without the files but for the one that is read.
        const published = path.join(top, 'published'); fs.mkdirSync(published);
        await runToEnd(command, command.replace(/^git clone/, 'git clone --quiet --bare --depth 1 --filter=blob:none'), { cwd: published, env }, 2 * 60_000).catch((e) => { throw new StepError(command, `it fails as it is written: ${e.why || e.message}`); });
        let name;
        try { name = JSON.parse(git('-C', path.join(published, fs.readdirSync(published)[0]), 'show', 'HEAD:package.json')).name; } catch {}
        if (name !== project.name) throw new StepError(command, `the address holds ${name ? `"${name}"` : 'something else'}, not "${project.name}"`);
        await runToEnd(command, `git clone --quiet '${source}' '${cloneOf(command).folder}'`, { cwd, env });
        ok(`${command}  (the address holds this project; the code is the commit under test)`);
      } else if (command.startsWith('cd ')) {
        // name by name, with their case: the disk of a Mac or a Windows machine opens "glossy" for "Glossy", that of Linux does not
        for (const name of command.slice(3).trim().split('/').filter((n) => n && n !== '.')) {
          if (!fs.readdirSync(cwd).includes(name)) throw new StepError(command, `there is no folder "${name}" at this point; there is ${fs.readdirSync(cwd).map((f) => `"${f}"`).join(', ') || 'nothing'}`);
          cwd = path.join(cwd, name);
        }
        ok(command);
      } else {
        const text = await runToEnd(command, command, { cwd, env });
        ok(command);
        for (const l of new Set(text.split('\n').filter((x) => /^npm (warn|error)/i.test(x)))) note(l);
      }
    }

    // The page's address is the README's, moved to a free port.
    const readmeUrl = new URL(steps.url);
    const apiPort = await freePort(), pagePort = await freePort();
    const url = steps.url.replace(`:${readmeUrl.port}`, `:${pagePort}`), api = `http://localhost:${apiPort}`, dataDir = path.join(cwd, 'data');
    const dev = start(steps.start, { cwd, env: { ...env, PORT: apiPort, API_PORT: apiPort, VITE_PORT: pagePort } });
    await untilAnswers(steps.start, dev, `${api}/api/health`); await untilAnswers(steps.start, dev, url);
    ok(`${steps.start}: answers, on port ${pagePort} for the test`);

    // The usual ports, which the test moved: the page must be served where the README says, and look for its server where the server listens.
    const usual = await usualPorts({ cwd, env, top });
    if (!usual.server) throw new StepError('ports', 'the server ended before it opened a port');
    if (usual.proxy.some((p) => p !== usual.server)) throw new StepError('ports', `the server listens on port ${usual.server} and the page looks for it on ${[...new Set(usual.proxy)].join(' and ')}`);
    const wrong = wrongPort(steps.ports, usual);
    if (wrong) throw new StepError('ports', wrong);
    ok(`usual ports: page ${usual.page}, server ${usual.server}, as in the README`);

    await useThePage('page', browser, url, api, dataDir);
    ok('page: made two projects, opened each by its address, the room is drawn');
    await end(dev);

    const port = await freePort(), site = `http://localhost:${port}`;
    const server = start(steps.production, { cwd, env: { ...env, PORT: port } });
    await untilAnswers(steps.production, server, `${site}/`, 5 * 60_000);
    ok(`${steps.production}: answers, on port ${port} for the test`);
    await useThePage('production', browser, `${site}/`, site, dataDir);
    ok('production page: made two projects, opened each by its address, the room is drawn');
    await end(server);

    console.log(`INSTALL PASS  ${commit.slice(0, 7)}  ${Math.round((Date.now() - began) / 1000)} s`);
    return 0;
  } catch (e) {
    await new Promise((ok) => setTimeout(ok, 50));            // a Ctrl-C that came while git ran is only heard now
    if (stopped) return 2;
    console.log(`INSTALL FAIL: ${e instanceof StepError ? e.message : e.stack}`);
    return 1;
  } finally { await stop(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) process.exit(await main());
