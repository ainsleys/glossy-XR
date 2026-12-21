// One command that measures the emulated headset and writes a dated report. It starts the headset driver
// (test/embodied/driver.mjs) with a model, runs the playback measurements (playback-baseline.mjs), aims at named objects
// and speaks, speaks a few sentences from one pose, plays a travel sequence and reads the comfort proxies
// (comfort-rules.mjs), stops the driver, and with --suite runs the Playwright suite. Each step writes its own JSON file in the
// out folder; summary.json holds the numbers and summary.md sets them beside the previous run's, so that drift shows.
//
//   node test/embodied/nightly.mjs --site <site.json> --out <folder> [--previous <folder>] [--skip a,b] [--suite]
//
// Steps, in order: driver, playback, thin, speech, travel, actor, quit, suite. --skip takes any of them by name. With the driver
// step skipped, the other steps talk to a driver that is already running on the site's ports. Travel comes last among
// the measurements because it carries the wearer away (about 2 m on a real site) and the driver has no way back to the
// start: thin and speech aim from where the wearer stands, so they run from the start position, as a hand measurement
// does. Each step's JSON, and summary.json under steps, records the rig's place and heading when the step began
// (`rigAtStart`: x, y, z in metres and heading in degrees), or null when no driver answered then.
//
// The site file holds everything that belongs to one model or one installation, so this script names no objects, models
// or places. Its paths may start with ~ or hold ${VAR} or ${VAR:-default}; a relative path is read from the site file's
// folder. Fields (only `model` is required):
//   model         the model file the driver loads (--model)
//   gestures      a gesture library for the driver (--gestures); without one the travel step is skipped
//   ports         { driver, api, vite }, by default 3480, 3390, 5480
//   gl            "metal" (the default) or "swiftshader"
//   loco          the page's travel mode for the driver (--loco): "scooter" (the driver's default, which the gesture
//                 library's swipes drive) or "hold" (the page's own default, the thumb read as a held position)
//   posture       "standing" (the default) or "seated": the driver's body (--posture)
//   pinchClips    recorded pinch clips for playback-baseline.mjs --pinch-clips
//   playbackTasks playback-baseline.mjs --tasks, by default "A"
//   distances     playback-baseline.mjs --distances, as a list of metres or a comma-separated string
//   travel        a list of steps: { "look": { "yaw": n, "pitch": n } } or { "gesture": "<name>", "wait": ms }
//   actor         { goals: [{ id, kind: back | forward | turn-right | turn-left | away, rig: { x, y, z, yaw }, look: { yaw, pitch } }], budget, seconds }
//                 goals in a wearer's words for an actor who does not know the controls (naive-actor.mjs); its attempts are
//                 clips of the gesture library named <hand>-thumb-toward-tip and so on; each goal may start from a rig pose
//   thin          { targets: { name: [x, y, z] }, large: {...}, walls: {...}, offsetsDeg: [...], sentence: "..." }
//   speech        { sentences: [...], pose: { yaw, pitch } }
//
// It is a measurement, not a test: the exit code is 0 when every step ran and 2 when one could not run, whatever was
// measured. The driver has no route that puts the wearer back at the start, so the travel step notes where the rig stood
// before it began, and measures comfort over its own part of the session's trace only.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { comfort, framesOf } from './comfort-rules.mjs';
import { run as runActor } from './naive-actor.mjs';

const REPO = fileURLToPath(new URL('../../', import.meta.url));
export const STEPS = ['driver', 'playback', 'thin', 'speech', 'travel', 'actor', 'quit', 'suite'];

/** The rig's place and heading from /checker/state, whose page.rig is [x, z, turn in radians, y]. */
export function rigOf(state) {
  const r = state?.page?.rig; if (!Array.isArray(r)) return null;
  const m = (v) => Math.round(v * 1000) / 1000;
  return { x: m(r[0]), y: m(r[3] ?? 0), z: m(r[1]), headingDeg: Math.round(((r[2] * 180 / Math.PI) % 360) * 10) / 10 };
}
const DEFAULT_PORTS = { driver: 3480, api: 3390, vite: 5480 };
const DEFAULT_OFFSETS = [0, 3, -3, 6, -6, 9, -9];
const DEFAULT_SENTENCE = 'This one has a small mark on it.';
const MARK = 'FELL';   // the last column of a row whose value fell, for grep

// ---- pure parts (unit tested in test/unit/nightly.test.mjs) ----------------------------------------------------------

/** A path from the site file: ~ and ${VAR} or ${VAR:-default} expanded, then read from `base` when relative. */
export function expandPath(p, base, env = process.env) {
  if (p == null) return null;
  let s = String(p).replace(/\$\{(\w+)(?::-([^}]*))?\}/g, (_, name, dflt) => env[name] || dflt || '');
  if (s === '~' || s.startsWith('~/')) s = path.join(os.homedir(), s.slice(1));
  return path.resolve(base, s);
}

/** A comfort flag with its numbers taken out, so the same rule passed in two runs gives the same key. */
export const flagKey = (flag) => String(flag).replace(/-?\d+(\.\d+)?/g, '#');

/**
 * The folder of the previous run: `explicit` when given, otherwise the newest sibling of `out` whose summary.json is
 * for the same site (newest by the summary's own date, then by the file's time). Null when there is none. A site of
 * null takes a summary of any site.
 */
export function choosePrevious(out, explicit = null, site = null) {
  if (explicit) return path.resolve(explicit);
  const me = path.resolve(out), parent = path.dirname(me);
  let names; try { names = fs.readdirSync(parent); } catch { return null; }
  const found = [];
  for (const name of names) {
    const dir = path.join(parent, name), file = path.join(dir, 'summary.json');
    if (dir === me || !fs.existsSync(file)) continue;
    let s; try { s = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { continue; }
    if (site != null && s.site !== site) continue;
    const date = Date.parse(s.date) || 0;
    found.push({ dir, date, mtime: fs.statSync(file).mtimeMs });
  }
  found.sort((a, b) => b.date - a.date || b.mtime - a.mtime);
  return found[0]?.dir ?? null;
}

/** The rows of the table, in order, from one summary: { name, kind: tally | number | flags | failures, value }. */
export function measuresOf(s) {
  if (!s) return [];
  const rows = [];
  if (s.frameRate !== undefined) rows.push({ name: 'frame rate (self-check)', kind: 'number', value: s.frameRate });
  if (s.frameRateIdle !== undefined) rows.push({ name: 'frame rate (idle)', kind: 'number', value: s.frameRateIdle });
  for (const [name, t] of Object.entries(s.tallies || {})) rows.push({ name, kind: 'tally', value: t });
  for (const [name, n] of Object.entries(s.numbers || {})) rows.push({ name, kind: 'number', value: n });
  if (s.comfortFlags) rows.push({ name: 'comfort flags', kind: 'flags', value: s.comfortFlags });
  if (s.suite) {
    for (const k of ['passed', 'failed', 'interrupted', 'skipped', 'flaky']) if (s.suite[k] != null) rows.push({ name: `suite ${k}`, kind: 'number', value: s.suite[k] });
    rows.push({ name: 'suite failures', kind: 'failures', value: s.suite.failedTitles || [] });
  }
  for (const [name, st] of Object.entries(s.steps || {})) if (st.seconds != null && !st.skipped) rows.push({ name: `seconds: ${name}`, kind: 'number', value: st.seconds });
  return rows;
}

const round = (v) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v);
const show = (row) => {
  if (!row || row.value == null) return '-';
  if (row.kind === 'tally') return `${row.value.value}/${row.value.of}`;
  if (row.kind === 'flags' || row.kind === 'failures') return String(row.value.length);
  return String(round(row.value));
};
const ratio = (t) => (t.of > 0 ? t.value / t.of : t.value);

/**
 * Whether a row fell against the previous run: a tally lower, a comfort flag that is new, a suite failure that is new, or
 * a row the previous run had and this one does not (a step that stopped part way, or did not run).
 */
export function fell(row, prev) {
  if (prev && prev.value != null && (!row || row.value == null)) return true;
  if (!row || !prev || row.value == null || prev.value == null) return false;
  if (row.kind === 'tally') return ratio(row.value) < ratio(prev.value) - 1e-9 || (row.value.of === prev.value.of && row.value.value < prev.value.value);
  if (row.kind === 'flags') { const was = new Set(prev.value.map(flagKey)); return row.value.some((f) => !was.has(flagKey(f))); }
  if (row.kind === 'failures') { const was = new Set(prev.value); return row.value.some((t) => !was.has(t)); }
  return false;
}

function change(row, prev) {
  if (!row || !prev || row.value == null || prev.value == null) return '';
  const signed = (d) => (d > 0 ? `+${round(d)}` : d < 0 ? String(round(d)) : '0');
  if (row.kind === 'tally') return signed(row.value.value - prev.value.value) + (row.value.of !== prev.value.of ? ` (of ${prev.value.of} to ${row.value.of})` : '');
  if (row.kind === 'flags' || row.kind === 'failures') return signed(row.value.length - prev.value.length);
  if (typeof row.value === 'number' && typeof prev.value === 'number') return signed(row.value - prev.value);
  return '';
}

/** summary.md's table: one row per measure in this run or the previous one, with FELL in the last column where it fell. */
export function buildTable(cur, prev) {
  const a = measuresOf(cur), b = measuresOf(prev), byName = new Map(b.map((r) => [r.name, r]));
  const names = [...a.map((r) => r.name), ...b.map((r) => r.name).filter((n) => !a.some((r) => r.name === n))];
  const mine = new Map(a.map((r) => [r.name, r]));
  const lines = ['| measure | this run | previous run | change | fell |', '| --- | --- | --- | --- | --- |'];
  for (const name of names) {
    const r = mine.get(name), p = byName.get(name);
    lines.push(`| ${name} | ${show(r)} | ${prev ? show(p) : '-'} | ${change(r, p)} | ${fell(r, p) ? MARK : ''} |`);
  }
  return lines.join('\n');
}

/**
 * A test's title as Playwright's summary prints it, made stable across runs. Playwright (1.64, formatTestHeader) prints
 * "[project] › file:line:col › title", then a space and a run of ─ out to 100 columns. The run of ─ and the line and
 * column go, so that an edit above a test that still fails does not read as a new failure.
 */
export const testKey = (line) => line.replace(/\s*─+\s*$/, '').trim().replace(/^((?:\[[^\]]+\] › )?[^ ]+?):\d+:\d+( › )/, '$1$2');

/** The counts and the failed and interrupted test titles from Playwright's list reporter output. */
export function parseSuite(text) {
  const lines = text.split('\n').map((l) => l.replace(/\x1b\[[0-9;]*m/g, ''));
  const out = { line: null, passed: 0, failed: 0, interrupted: 0, skipped: 0, flaky: 0, failedTitles: [], interruptedTitles: [] };
  const counts = [];
  let list = null;   // the titles that the lines under a count belong to, if any
  for (const l of lines) {
    const m = /^\s+(\d+) (passed|failed|interrupted|skipped|flaky|did not run)\b/.exec(l);
    if (m) {
      counts.push(l.trim()); const k = m[2] === 'did not run' ? 'skipped' : m[2]; out[k] += Number(m[1]);
      list = m[2] === 'failed' ? out.failedTitles : m[2] === 'interrupted' ? out.interruptedTitles : m[2] === 'flaky' ? [] : null;
      continue;
    }
    if (list && /^\s+\[[^\]]+\] › /.test(l)) list.push(testKey(l));
    else if (l.trim()) list = null;
  }
  out.line = counts.length ? counts.join(', ') : null;
  return out;
}

// ---- the run -----------------------------------------------------------------------------------------------------------

const arg = (name, dflt) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : dflt; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rad = Math.PI / 180;
const rotY = (v, a) => { const c = Math.cos(a), s = Math.sin(a); return [v[0] * c + v[2] * s, v[1], -v[0] * s + v[2] * c]; };
const wrap = (d) => ((d + 180) % 360 + 360) % 360 - 180;

async function main() {
  const siteFile = arg('site'), outArg = arg('out');
  if (!siteFile || !outArg) { console.error('usage: node test/embodied/nightly.mjs --site <site.json> --out <folder> [--previous <folder>] [--skip a,b] [--suite]'); process.exit(2); }
  const skip = new Set((arg('skip', '') || '').split(',').filter(Boolean));
  for (const s of skip) if (!STEPS.includes(s)) { console.error(`--skip: no step "${s}" (steps: ${STEPS.join(', ')})`); process.exit(2); }
  if (!process.argv.includes('--suite')) skip.add('suite');
  const OUT = path.resolve(outArg);
  fs.mkdirSync(OUT, { recursive: true });
  const siteBase = path.dirname(path.resolve(siteFile));
  const site = JSON.parse(fs.readFileSync(siteFile, 'utf8'));
  const P = { ...DEFAULT_PORTS, ...(site.ports || {}) };
  const model = expandPath(site.model, siteBase), gestures = expandPath(site.gestures, siteBase), clips = expandPath(site.pinchClips, siteBase);
  if (!model) { console.error('the site file has no model'); process.exit(2); }
  const BASE = `http://127.0.0.1:${P.driver}`, API = `http://127.0.0.1:${P.api}`;

  const call = async (p, body, { method, timeout = 120_000 } = {}) => {
    const res = await fetch(BASE + p, { method: method || (body === undefined ? 'GET' : 'POST'), ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), signal: AbortSignal.timeout(timeout) });
    if (!res.ok) throw new Error(`${p}: ${res.status} ${await res.text()}`);
    return res.json();
  };
  const state = () => call('/checker/state');
  const act = (cmd) => call('/act', cmd);
  const projectId = async () => { const ps = await (await fetch(`${API}/api/projects`)).json(); return (ps.find((p) => p.name === 'embodied') || ps[ps.length - 1]).id; };
  // The session's trace as frames, from the driver's API server: the page posts it once a second.
  const traceNow = async () => {
    const s = await state(), id = await projectId();
    const r = await fetch(`${API}/api/projects/${id}/traces/${s.page.logSession}`);
    return r.ok ? framesOf(await r.text()) : [];
  };

  // The site as a name that is the same from run to run: its path in the repo when it is there, else its path from home.
  const siteAbs = path.resolve(siteFile), inRepo = !path.relative(REPO, siteAbs).startsWith('..');
  const siteName = inRepo ? path.relative(REPO, siteAbs) : siteAbs.replace(os.homedir(), '~');
  const summary = { date: new Date().toISOString(), commit: null, site: siteName, model: path.basename(model), posture: site.posture || 'standing', tallies: {}, numbers: {}, steps: {} };
  try { summary.commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).trim(); } catch {}
  const write = (name, obj) => fs.writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify(obj, null, 2) + '\n');
  let failedToRun = false, stopRun = false;
  let driver = null, driverExit = null;
  // The driver goes with this program, however it ends: a driver left behind would hold the ports for the next run.
  process.on('exit', () => { if (driver && driverExit == null) driver.kill('SIGTERM'); for (const c of children) c.kill('SIGTERM'); });
  // Stopped from outside (Ctrl-C, or a scheduler's SIGTERM): no further step starts, a program a step was running is
  // stopped, and the driver this run started is asked to quit and killed if it has not gone within 10 s. A driver this
  // run did not start is left alone.
  let stopping = false, stopped = null;
  const onSignal = (sig) => { if (!stopping) stopped = stopDriver(sig); return stopped; };
  const stopDriver = async (sig) => {
    stopping = true; stopRun = true;
    console.error(`nightly: ${sig}; stopping the driver`);
    for (const c of children) c.kill('SIGTERM');
    if (driver && driverExit == null) {
      try { await call('/quit', undefined, { method: 'POST', timeout: 5000 }); } catch {}
      const gone = await Promise.race([new Promise((r) => (driverExit != null ? r(true) : driver.on('exit', () => r(true)))), sleep(10_000).then(() => false)]);
      if (!gone) driver.kill('SIGKILL');
    }
    // The run then writes its summary with the steps left marked as not run, and ends with exit code 2; if it has not
    // ended within 15 s, it ends here.
    setTimeout(() => process.exit(2), 15_000).unref();
  };
  process.on('SIGINT', () => onSignal('SIGINT'));
  process.on('SIGTERM', () => onSignal('SIGTERM'));

  // Runs one step: times it, writes its file, and records it in the summary. A step that throws failed to run. The step
  // is given its record `d` and `save`: it puts its rows in `d` as it measures them and calls `save` to write them, so
  // what was measured before a failure is kept in its file.
  const step = async (name, fn) => {
    if (skip.has(name)) { summary.steps[name] = { skipped: true }; write(name, { step: name, skipped: true }); return; }
    if (stopping || (stopRun && name !== 'quit')) { summary.steps[name] = { skipped: true, why: 'the run stopped' }; write(name, { step: name, skipped: true, why: 'the run stopped' }); return; }
    // where the wearer stands as the step begins; no driver yet (the driver step) or none any more (suite) gives null
    let rigAtStart = null; try { rigAtStart = rigOf(await call('/checker/state', undefined, { timeout: 10_000 })); } catch {}
    const t0 = Date.now(), d = {}; let data = d, ok = true, error;
    const save = () => write(name, { step: name, running: true, rigAtStart, ...d });
    console.log(`step ${name}`);
    try { data = Object.assign(d, (await fn(d, save)) || {}); } catch (e) { ok = false; error = String(e?.message || e); failedToRun = true; console.error(`step ${name} failed to run: ${error}`); }
    const seconds = Math.round((Date.now() - t0) / 100) / 10;
    summary.steps[name] = { ok, seconds, rigAtStart, ...(data.skipped ? { skipped: true, why: data.why } : {}), ...(error ? { error } : {}) };
    write(name, { step: name, ok, seconds, rigAtStart, ...(error ? { error } : {}), ...data });
  };

  // 1. driver: start it and wait for its ready line; a failed self-check (exit 1) stops the run.
  await step('driver', async () => {
    const args = ['test/embodied/driver.mjs', '--port', String(P.driver), '--api-port', String(P.api), '--vite-port', String(P.vite), '--gl', site.gl || 'metal', '--model', model, '--out', path.join(OUT, 'frames')];
    if (gestures) args.push('--gestures', gestures);
    if (site.loco) args.push('--loco', String(site.loco));
    if (site.posture) args.push('--posture', String(site.posture));
    const log = fs.createWriteStream(path.join(OUT, 'driver.log'));
    driver = spawn('node', args, { cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'] });
    let text = '';
    const exited = new Promise((r) => driver.on('exit', (code) => { driverExit = code; r(code); }));
    const ready = new Promise((resolve) => {
      const onData = (d) => { log.write(d); text += d; if (/headset driver ready/.test(text)) resolve(text.split('\n').find((l) => l.includes('headset driver ready'))); };
      driver.stdout.on('data', onData); driver.stderr.on('data', onData);
    });
    const line = await Promise.race([ready, exited.then((code) => ({ exitCode: code })), sleep(300_000).then(() => ({ timeout: true }))]);
    if (typeof line !== 'string') {
      stopRun = true;
      const tail = text.trim().split('\n').slice(-20);
      if (line.exitCode === 1 && /self-check FAILED/.test(text)) { write('self-check', { ok: false, exitCode: 1, log: tail }); summary.selfCheck = { ok: false }; throw new Error('the driver\'s self-check failed (exit 1); the run stops'); }
      throw new Error(line.timeout ? 'the driver did not say it was ready within 300 s' : `the driver exited with code ${line.exitCode} before it was ready: ${tail.slice(-3).join(' / ')}`);
    }
    const s = await state();
    write('self-check', s.selfCheck);
    summary.selfCheck = { ok: s.selfCheck.ok };
    summary.frameRate = s.selfCheck.hz;
    const gs = Object.values(s.selfCheck.gestures || {}).filter((g) => g.ok != null);
    if (gs.length) summary.tallies['self-check gestures registered'] = { value: gs.filter((g) => g.ok).length, of: gs.length };
    // The rate with nothing happening, since a self-check without gestures measures none: two readings 3 s apart.
    await sleep(3000); const s2 = await state();
    summary.frameRateIdle = s2.page.hz;
    return { readyLine: line, args: args.slice(1), selfCheck: s.selfCheck, frameRateIdle: s2.page.hz };
  });

  // 2. playback: playback-baseline.mjs against the driver; its JSON is kept whole, and task A's tallies summed.
  await step('playback', async () => {
    const args = ['test/embodied/playback-baseline.mjs', '--port', String(P.driver), '--api-port', String(P.api), '--tasks', String(site.playbackTasks || 'A')];
    if (clips) args.push('--pinch-clips', clips);
    if (site.distances) args.push('--distances', Array.isArray(site.distances) ? site.distances.join(',') : String(site.distances));
    const { code, stdout, stderr } = await run('node', args, { cwd: REPO });
    fs.writeFileSync(path.join(OUT, 'playback.log'), stderr);
    if (code !== 0) throw new Error(`playback-baseline.mjs exited with code ${code}: ${stderr.trim().split('\n').slice(-3).join(' / ')}`);
    const result = JSON.parse(stdout);
    const sum = (rows, key) => Object.values(rows || {}).reduce((t, r) => ({ value: t.value + r[key], of: t.of + r.tries }), { value: 0, of: 0 });
    const A = result.A?.summary;
    const tallies = {};
    if (A) {
      tallies['playback scripted: this note played'] = sum(A.scripted, 'thisNoteStarted');
      tallies['playback scripted: label on note'] = sum(A.scripted, 'labelOnNote');
      if (clips) {
        tallies['playback recorded: this note played'] = sum(A.recorded, 'thisNoteStarted');
        tallies['playback recorded: label on note'] = sum(A.recorded, 'labelOnNote');
      }
    }
    Object.assign(summary.tallies, tallies);
    if (result.A?.error) throw new Error(`task A did not run: ${result.A.error.split('\n')[0]}`);
    return { tallies, result };
  });

  // 3. thin: turn the head to each target plus each yaw offset, speak, and read the new note's object.
  const aimAndSpeak = async (target, offsetDeg, sentence) => {
    const s = await state(), rig = s.page.rig, h = s.page.head, rigYaw = rig[2];
    const off = rotY([h.x, h.y, h.z], rigYaw), eye = [rig[0] + off[0], (rig[3] ?? 0) + off[1], rig[1] + off[2]];
    const d = [target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]];
    const yaw = wrap(Math.atan2(-d[0], -d[2]) / rad - rigYaw / rad + offsetDeg), pitch = Math.atan2(d[1], Math.hypot(d[0], d[2])) / rad;
    const look = { yaw: Math.round(yaw * 10) / 10, pitch: Math.round(pitch * 10) / 10 };
    return { look, ...(await speakAt(look, sentence)) };
  };
  const speakAt = async (look, sentence) => {
    const ids = new Set((await state()).annotations.map((a) => a.id));
    await act({ look, wait: 800 });
    await act({ say: sentence, wait: 4000 });
    let fresh = [];
    for (let i = 0; i < 6; i++) { fresh = (await state()).annotations.filter((a) => !ids.has(a.id)); if (fresh.length) break; await sleep(500); }
    await sleep(500); fresh = (await state()).annotations.filter((a) => !ids.has(a.id));
    return { notes: fresh.map((a) => ({ objectId: a.objectId ?? null, at: a.at && a.at.map((v) => Math.round(v * 100) / 100), ms: a.ms, transcript: a.transcript })) };
  };
  await step('thin', async (d, save) => {
    const T = site.thin;
    if (!T) return { skipped: true, why: 'the site has no thin targets' };
    const offsets = T.offsetsDeg || DEFAULT_OFFSETS, sentence = T.sentence || DEFAULT_SENTENCE;
    for (const group of ['targets', 'large', 'walls']) {
      if (!T[group] || !Object.keys(T[group]).length) continue;
      const rows = [], tally = { value: 0, of: 0 };
      d[group] = { tally, rows }; summary.tallies[`thin ${group}`] = tally;
      for (const [name, at] of Object.entries(T[group])) {
        const mine = { value: 0, of: 0 }; summary.tallies[`thin ${group}: ${name}`] = mine;
        for (const o of offsets) {
          const r = await aimAndSpeak(at, o, sentence);
          const ok = r.notes.length === 1 && r.notes[0].objectId === name;
          rows.push({ target: name, offsetDeg: o, look: r.look, named: r.notes.map((n) => n.objectId), at: r.notes.map((n) => n.at), ms: r.notes.map((n) => n.ms), notes: r.notes.length, ok });
          mine.of++; tally.of++; if (ok) { mine.value++; tally.value++; }
          save();
          console.log(`  ${ok ? 'ok  ' : 'miss'} ${group} ${name} ${o >= 0 ? '+' : ''}${o}°: ${r.notes.length} note(s) on ${r.notes.map((n) => n.objectId).join(', ') || 'nothing'}`);
        }
      }
    }
  });

  // 4. speech: each sentence from one pose; the count of notes made.
  await step('speech', async (d, save) => {
    const S = site.speech;
    if (!S?.sentences?.length) return { skipped: true, why: 'the site has no speech sentences' };
    const one = { value: 0, of: 0 };
    Object.assign(d, { pose: S.pose || { yaw: 0, pitch: -10 }, oneNote: one, notes: 0, rows: [] });
    summary.tallies['speech: one note per sentence'] = one;
    for (const sentence of S.sentences) {
      const r = await speakAt(d.pose, sentence);
      d.rows.push({ sentence, notes: r.notes.length, named: r.notes.map((n) => n.objectId), transcripts: r.notes.map((n) => n.transcript) });
      one.of++; if (r.notes.length === 1) one.value++; d.notes += r.notes.length; summary.numbers['speech notes made'] = d.notes;
      save();
    }
  });

  // 5. travel (last among the measurements, since the driver has no way back to the start): the site's steps over /act, then the comfort proxies over this step's part of the trace.
  await step('travel', async (d, save) => {
    if (!site.travel?.length) return { skipped: true, why: 'the site has no travel steps' };
    if (site.travel.some((s) => s.gesture) && !gestures) return { skipped: true, why: 'the travel steps use gestures and the site has no gesture library' };
    // The window is the travel itself. The page posts its trace about once a second, so the trace's newest time lags the
    // page's clock by up to a second. To start the window close to the first step, the trace is read until a new post
    // arrives, and the first step goes out at once: its start is that post's newest time. Its end is the start plus the
    // time on this machine's clock until the last step's reply came back, which is when that step's wait ended (and the
    // driver took its frame, a fraction of a second). Nothing up to the self-check's end (selfCheck.until) is ever counted,
    // which matters with --skip driver, when this run did not see the driver start.
    const s0 = await state(), rigStart = s0.page.rig, until = s0.selfCheck?.until ?? 0;
    const newest = async () => (await traceNow()).at(-1)?.t ?? null;
    let last = await newest(), fresh = null;
    for (const w0 = Date.now(); Date.now() - w0 < 5000;) { await sleep(100); const t = await newest(); if (t != null && t !== last) { fresh = t; break; } last = t; }
    const wallStart = Date.now(), tStart = Math.max(fresh ?? until, until);
    d.rigStart = rigStart; d.window = { from: tStart, fromSource: fresh != null ? 'trace' : 'selfCheck.until' }; d.replies = [];
    for (const st of site.travel) {
      const cmd = st.gesture ? { gesture: st.gesture, wait: st.wait ?? 600 } : { look: st.look, wait: st.wait ?? 400 };
      const r = await act(cmd); d.replies.push({ step: st, did: r.did }); save();
    }
    const tEnd = fresh != null ? tStart + (Date.now() - wallStart) : Infinity;
    d.window.to = Number.isFinite(tEnd) ? tEnd : null;
    let trace = await traceNow();
    for (const w0 = Date.now(); Number.isFinite(tEnd) && (trace.at(-1)?.t ?? 0) < tEnd && Date.now() - w0 < 5000;) { await sleep(200); trace = await traceNow(); }
    const s1 = await state();
    const frames = trace.filter((f) => f.t >= tStart && f.t <= tEnd);
    d.window.seconds = frames.length > 1 ? +((frames.at(-1).t - frames[0].t) / 1000).toFixed(2) : 0;
    const window = frames.length > 1 ? comfort(frames) : null;
    let metres = 0; for (let i = 1; i < frames.length; i++) metres += Math.hypot(frames[i].rig[0] - frames[i - 1].rig[0], frames[i].rig[2] - frames[i - 1].rig[2]);
    metres = Math.round(metres * 1000) / 1000;
    const net = Math.round(Math.hypot(s1.page.rig[0] - rigStart[0], s1.page.rig[1] - rigStart[1]) * 1000) / 1000;
    summary.comfort = window; summary.comfortFlags = window?.flags ?? [];
    summary.numbers['travel metres'] = metres;
    summary.numbers['travel net metres'] = net;
    if (window) {
      Object.assign(summary.numbers, { 'comfort moving seconds': window.moving.seconds, 'comfort longest bout s': window.moving.longestS, 'comfort jolts': window.jolts,
        'comfort smooth turns': window.turns.smooth, 'comfort snap turns': window.turns.snaps, 'comfort bumps': window.bumps, 'comfort sideways s': window.sideways, 'comfort backward s': window.backward });
    }
    // `comfort` is over this step's frames; `comfortSession` is the driver's own reading over the whole session so far.
    return { rigEnd: s1.page.rig, metres, netMetres: net, frames: frames.length, comfort: window, comfortSession: s1.comfort };
  });

  // 5b. actor: goals in a wearer's words, tried by an actor who does not know the controls, with the site's gesture library as
  // its repertoire. It comes after travel because each goal places the rig itself. Reports how many goals were reached and
  // at which attempt backing up first worked: the controllability half of the measurement, beside travel's comfort half.
  await step('actor', async (d, save) => {
    if (!site.actor?.goals?.length) return { skipped: true, why: 'the site has no actor goals' };
    if (!gestures) return { skipped: true, why: 'the actor needs the site\'s gesture library as its repertoire' };
    d.lines = [];
    const report = await runActor({ driver: `http://127.0.0.1:${ports.driver}`, goals: site.actor.goals, budget: site.actor.budget ?? 12, seconds: site.actor.seconds ?? 60, log: (l) => { d.lines.push(l); save(); } });
    if (report.skipped) return { skipped: true, why: report.skipped };
    const backs = report.goals.filter((g) => g.kind === 'back');
    summary.tallies['actor goals reached'] = { value: report.goals.filter((g) => g.reached).length, of: report.goals.length };
    Object.assign(summary.numbers, { 'actor attempts': report.goals.reduce((m, g) => m + g.attempts.length, 0), 'actor wrong-way metres': +report.goals.reduce((m, g) => m + g.wrongWayMetres, 0).toFixed(2),
      'actor back-up first success attempt': backs.length ? backs[0].firstSuccessAt : null });   // null: never, or no back-up goal
    summary.actor = { gates: report.gates, goals: report.goals.map((g) => ({ id: g.id, reached: g.reached, attempts: g.attempts.length, firstSuccessAt: g.firstSuccessAt, wrongWayMetres: g.wrongWayMetres, statusLines: g.statusLines })) };
    return report;
  });

  // 6. quit: always, even after a failure, when this run started the driver or was told a driver is running.
  await step('quit', async () => {
    if (driver && driverExit != null) return { skipped: true, why: `the driver had already exited with code ${driverExit}` };
    let reply = null;
    try { reply = await call('/quit', undefined, { method: 'POST', timeout: 15_000 }); } catch (e) { if (!driver) throw e; }
    if (driver) {
      const gone = await Promise.race([new Promise((r) => (driverExit != null ? r(true) : driver.on('exit', () => r(true)))), sleep(30_000).then(() => false)]);
      if (!gone) { driver.kill('SIGTERM'); throw new Error('the driver did not exit within 30 s of /quit; sent SIGTERM'); }
    }
    return { reply, exitCode: driverExit };
  });

  // 7. suite (only with --suite): the Playwright suite from the repo, with the caller's environment.
  await step('suite', async () => {
    const { code, stdout, stderr } = await run('npx', ['playwright', 'test', '--reporter=list'], { cwd: REPO });
    fs.writeFileSync(path.join(OUT, 'suite.log'), stdout + stderr);
    const parsed = parseSuite(stdout + '\n' + stderr);
    summary.suite = parsed;
    return { exitCode: code, ...parsed };
  });

  // summary.json and summary.md
  if (arg('previous') && !fs.existsSync(path.join(path.resolve(arg('previous')), 'summary.json'))) console.error(`nightly: warning: --previous ${arg('previous')} holds no summary.json, so there is no previous run to compare with`);
  const prevDir = choosePrevious(OUT, arg('previous'), summary.site);
  let prev = null;
  if (prevDir) { try { prev = JSON.parse(fs.readFileSync(path.join(prevDir, 'summary.json'), 'utf8')); } catch { prev = null; } }
  summary.previous = prevDir && prev ? path.basename(prevDir) : null;
  summary.exitCode = failedToRun ? 2 : 0;
  write('summary', summary);
  const md = [`# Emulated headset run ${summary.date}`, '', `commit ${summary.commit ?? '-'}, site ${summary.site}, previous run ${summary.previous ?? '-'}${prev ? ` (commit ${prev.commit ?? '-'}, ${prev.date})` : ''}`, '',
    buildTable(summary, prev), '', `steps: ${Object.entries(summary.steps).map(([k, v]) => `${k} ${v.skipped ? 'skipped' : v.ok ? 'ran' : 'FAILED TO RUN'}`).join(', ')}`, ''].join('\n');
  fs.writeFileSync(path.join(OUT, 'summary.md'), md);
  console.log(md);
  if (stopping) await stopped;   // a signal came: the driver is stopped before this program ends
  process.exit(summary.exitCode);
}

/** The programs the steps are running now, so that a signal to this one stops them too. */
const children = new Set();
/** Runs a program to its end and gives back its exit code and output. */
function run(cmd, args, opts) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'] });
    children.add(p); p.on('exit', () => children.delete(p));
    let stdout = '', stderr = '';
    p.stdout.on('data', (d) => { stdout += d; });
    p.stderr.on('data', (d) => { stderr += d; process.stderr.write(d); });
    p.on('exit', (code) => resolve({ code, stdout, stderr }));
    p.on('error', (e) => resolve({ code: -1, stdout, stderr: stderr + String(e) }));
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e?.stack || e); process.exit(2); });
}
