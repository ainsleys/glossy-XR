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
//
// Exit code: 0 pass, 1 fail, 2 when the test itself could not run (no browser for it, no git).
//
// What it does not take from this machine: the clone gets an empty home folder, so npm starts with no cache and no
// settings; variables that npm, Node or this project read are dropped; and folders named node_modules leave the PATH, so
// a tool that the install did not bring is not found. Node, npm, git and ffmpeg are this machine's own, as the README
// asks for them. The browser that looks at the page belongs to the checkout the script runs from.
//
// The ports are free ones, so a server that is already running is left alone. The README's address is still checked:
// its port must be the one the clone would use by default.

import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** A step that failed: which one, and why. */
export class StepError extends Error { constructor(step, why) { super(`${step}: ${why}`); this.step = step; } }

// ---- reading the README --------------------------------------------------------

/** The text under a `## heading`, up to the next one of the same level. */
export function section(readme, heading) {
  const lines = readme.split('\n'), at = lines.findIndex((l) => l.trim() === `## ${heading}`);
  if (at < 0) return null;
  const end = lines.findIndex((l, i) => i > at && /^## /.test(l));
  return lines.slice(at + 1, end < 0 ? undefined : end).join('\n');
}

/** The commands of the first `sh` block of a text, without their comments, and the first address its comments give. */
export function shellBlock(text) {
  const m = /^```(?:sh|bash|shell)\n([\s\S]*?)^```/m.exec(text || '');
  if (!m) return null;
  const commands = m[1].split('\n').map((l) => l.replace(/(^|\s)#.*$/, '').trim()).filter(Boolean);
  return { commands, url: /https?:\/\/localhost:\d+[^\s,)]*/.exec(m[1])?.[0] || null };
}

/** What the README asks a newcomer to do. Throws a StepError when it leaves out something they need. */
export function readSteps(readme) {
  const run = section(readme, 'Run it');
  if (run === null) throw new StepError('README', 'no section "## Run it"');
  const block = shellBlock(run);
  if (!block?.commands.length) throw new StepError('README', 'no commands under "Run it"');
  if (!block.url) throw new StepError('README', 'the commands under "Run it" give no address to open');
  if (!block.commands.some((c) => c.startsWith('git clone '))) throw new StepError('README', 'no "git clone" step under "Run it": it does not say how to get the code');
  const node = /Node (\d+)(?:\.(\d+))? or newer/.exec(run);
  if (!node) throw new StepError('README', 'it does not say which version of Node is needed ("Node X or newer")');
  const production = /\*\*Production:\*\*\s*`([^`]+)`/.exec(run);
  return { setup: block.commands.slice(0, -1), start: block.commands.at(-1), url: block.url, node: [Number(node[1]), Number(node[2] || 0)], production: production?.[1] || null };
}

/** Whether a Node version such as "24.1.0" is at least [major, minor]. */
export const nodeIsEnough = (version, [major, minor]) => { const [a, b] = version.split('.').map(Number); return a > major || (a === major && b >= minor); };

/** The environment the clone's commands get: this machine's, less what npm, Node or this project would read from it. */
export function cleanEnv(env, home) {
  const out = {};
  for (const [k, v] of Object.entries(env)) if (!/^(npm_|NPM_|NODE_|GLOSSY_|OPENAI_|PLAYWRIGHT_|VITE_|INIT_CWD$|HTTPS$|PORT$|API_PORT$|CI$)/.test(k)) out[k] = v;
  out.PATH = (env.PATH || '').split(path.delimiter).filter((p) => !p.split(path.sep).includes('node_modules')).join(path.delimiter);
  out.HOME = home;
  return out;
}

// ---- running the steps -----------------------------------------------------------

const args = {};
for (let i = 2; i < process.argv.length; i++) { const a = process.argv[i]; if (!a.startsWith('--')) continue; const next = process.argv[i + 1]; args[a.slice(2)] = next && !next.startsWith('--') ? (i++, next) : true; }

const freePort = () => new Promise((ok, no) => { const s = net.createServer(); s.once('error', no); s.listen(0, () => { const { port } = s.address(); s.close(() => ok(port)); }); });
const tail = (text, n = 12) => text.trim().split('\n').slice(-n).map((l) => `      ${l}`).join('\n');
const groups = new Set();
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

/** Make a project in the page the way a person does, open it by its address, and check that the room is drawn. */
async function useThePage(step, browser, url, api, dataDir) {
  const name = `install-test-${step}`;
  const context = await browser.newContext({ viewport: { width: 1000, height: 700 } });
  try {
    const page = await context.newPage(), errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('dialog', (d) => d.accept(name));                 // "Project name"
    await page.goto(url);
    // Vite covers the page with its own message when a file or a package is missing: say that, not that a click failed.
    const covered = () => page.evaluate(() => document.querySelector('vite-error-overlay')?.shadowRoot.querySelector('.message')?.textContent.trim().split('\n')[0] || null);
    const button = await Promise.race([page.click('#newProject', { timeout: 30_000 }).then(() => null, (e) => e.message.split('\n')[0]), page.waitForSelector('vite-error-overlay', { state: 'attached', timeout: 30_000 }).then(covered, () => null)]);
    if (button) throw new StepError(step, `the page did not start: ${button}`);
    const chosen = () => page.waitForFunction((n) => { const s = document.querySelector('#project'); return s?.selectedOptions[0]?.textContent.startsWith(n) && s.value; }, name, { timeout: 30_000 }).then((h) => h.jsonValue());
    const id = await chosen().catch(() => { throw new StepError(step, `the page did not open the new project${errors.length ? `; page error: ${errors[0]}` : ''}`); });
    const stored = await (await fetch(`${api}/api/projects`)).json();
    if (!stored.some((p) => p.id === id && p.name === name)) throw new StepError(step, 'the new project is not in the server\'s list');
    if (!fs.existsSync(path.join(dataDir, 'glossy.db'))) throw new StepError(step, 'the clone has no database, so another server answered');
    await page.goto(`${new URL(url).origin}/?project=${id}`);
    if (await chosen().catch(() => null) !== id) throw new StepError(step, 'the project did not open by its address');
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
  let browser;
  try { browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }); }
  catch (e) { console.error(`The test's own browser did not start: ${e.message.split('\n')[0]}\nInstall it with: npx playwright install chromium`); return 2; }

  const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'glossy-install-')));
  const home = path.join(top, 'home'), work = path.join(top, 'work');
  fs.mkdirSync(home); fs.mkdirSync(work);
  const stop = async () => { for (const c of [...groups]) await end(c); await browser.close().catch(() => {}); if (args.keep) console.log(`  kept  ${top}`); else fs.rmSync(top, { recursive: true, force: true, maxRetries: 5 }); };
  for (const s of ['SIGINT', 'SIGTERM']) process.once(s, () => stop().finally(() => process.exit(2)));

  try {
    // The README is read from the commit under test before anything is cloned, because its first step is the clone.
    const git = (...a) => execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const from = args.from || ROOT, source = path.join(top, 'source.git');
    try { git('clone', '--quiet', '--bare', from, source); } catch (e) { throw new StepError('clone', `git could not clone ${from}\n${tail(String(e.stderr || e.message))}`); }
    const wanted = args.ref || (args.from ? 'HEAD' : git('-C', ROOT, 'rev-parse', 'HEAD'));
    let commit; try { commit = git('-C', source, 'rev-parse', '--verify', `${wanted}^{commit}`); } catch { throw new StepError('clone', `no commit ${wanted} in ${from}`); }
    git('-C', source, 'update-ref', 'refs/heads/install-test', commit); git('-C', source, 'symbolic-ref', 'HEAD', 'refs/heads/install-test');
    console.log(`Installing ${commit.slice(0, 7)} from ${args.from || 'this repository'}, following ${args.readme || 'its README'}`);
    const steps = readSteps(args.readme ? fs.readFileSync(args.readme, 'utf8') : git('-C', source, 'show', `${commit}:README.md`));
    if (!nodeIsEnough(process.versions.node, steps.node)) throw new StepError('Node', `this is ${process.versions.node} and the README asks for ${steps.node.join('.')} or newer`);
    ok(`README read: ${[...steps.setup, steps.start].join(' ; ')}`);

    const env = cleanEnv(process.env, home);
    let cwd = work;
    for (const command of steps.setup) {
      if (command.startsWith('git clone ')) {
        // the README's address stands for the repository under test; the folder is the one git would make from it
        const [url, folder] = command.slice('git clone '.length).trim().split(/\s+/);
        const name = folder || path.basename(url).replace(/\.git$/, '');
        await runToEnd(command, `git clone --quiet '${source}' '${name}'`, { cwd, env });
        ok(command);
      } else if (command.startsWith('cd ')) {
        const next = path.resolve(cwd, command.slice(3).trim());
        if (!fs.existsSync(next)) throw new StepError(command, 'there is no such folder at this point');
        cwd = next; ok(command);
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
    // Its port in the README must be the one the clone uses when nobody moves it.
    const usual = (await runToEnd('default port', `node -e "import('vite').then((v) => v.resolveConfig({}, 'serve')).then((c) => console.log('port=' + c.server.port))"`, { cwd, env })).match(/port=(\d+)/)?.[1];
    if (usual !== readmeUrl.port) throw new StepError('address', `the README says ${steps.url} and the page is served on port ${usual}`);
    ok(`${steps.start}: ${steps.url} answers (moved to port ${pagePort} for the test)`);
    await useThePage('page', browser, url, api, dataDir);
    ok('page: made a project, opened it by its address, the room is drawn');
    await end(dev);

    if (steps.production) {
      const port = await freePort(), site = `http://localhost:${port}`;
      const server = start(steps.production, { cwd, env: { ...env, PORT: port } });
      await untilAnswers(steps.production, server, `${site}/`, 5 * 60_000);
      ok(`${steps.production}: answers`);
      await useThePage('production', browser, `${site}/`, site, dataDir);
      ok('production page: made a project, opened it by its address, the room is drawn');
      await end(server);
    } else note('the README gives no production command');

    console.log(`INSTALL PASS  ${commit.slice(0, 7)}  ${Math.round((Date.now() - began) / 1000)} s`);
    return 0;
  } catch (e) {
    console.log(`INSTALL FAIL: ${e instanceof StepError ? e.message : e.stack}`);
    return 1;
  } finally { await stop(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) process.exit(await main());
