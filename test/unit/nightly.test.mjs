// The pure parts of the nightly measurement (test/embodied/nightly.mjs): the table that sets a run beside the previous
// one and marks what fell, the choice of the previous run's folder, path expansion in a site file, and the reading of
// Playwright's summary.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildTable, choosePrevious, expandPath, flagKey, parseSuite, rigOf, STEPS } from '../embodied/nightly.mjs';

const base = () => ({
  date: '2026-12-16T02:00:00.000Z', frameRate: 90, frameRateIdle: 89.5,
  tallies: { 'thin targets': { value: 10, of: 14 }, 'speech: one note per sentence': { value: 2, of: 2 } },
  numbers: { 'travel metres': 3.2 },
  comfortFlags: ['carried artificially 30% of the time (over 25%)'],
  suite: { passed: 110, failed: 1, skipped: 2, flaky: 0, failedTitles: ['[chromium] › a.spec.js:1:1 › one'] },
  steps: { driver: { ok: true, seconds: 41 } },
});
const rowOf = (table, name) => table.split('\n').find((l) => l.startsWith(`| ${name} |`));
const marked = (row) => row.trim().endsWith('| FELL |');

test('a fallen tally is marked, a risen one is not', () => {
  const prev = base(), cur = base();
  cur.tallies['thin targets'] = { value: 8, of: 14 };
  cur.tallies['speech: one note per sentence'] = { value: 2, of: 2 };
  let t = buildTable(cur, prev);
  assert.ok(marked(rowOf(t, 'thin targets')), rowOf(t, 'thin targets'));
  assert.match(rowOf(t, 'thin targets'), /\| 8\/14 \| 10\/14 \| -2 \|/);
  assert.ok(!marked(rowOf(t, 'speech: one note per sentence')));
  cur.tallies['thin targets'] = { value: 12, of: 14 };
  t = buildTable(cur, prev);
  assert.ok(!marked(rowOf(t, 'thin targets')));
  assert.match(rowOf(t, 'thin targets'), /\| \+2 \|/);
});

test('a new comfort flag is marked; the same rule with other numbers is not new', () => {
  const prev = base(), cur = base();
  cur.comfortFlags = ['carried artificially 41% of the time (over 25%)'];
  assert.ok(!marked(rowOf(buildTable(cur, prev), 'comfort flags')));
  cur.comfortFlags.push('7 jolts, 22.0 a minute (over 20)');
  assert.ok(marked(rowOf(buildTable(cur, prev), 'comfort flags')));
  cur.comfortFlags = [];
  assert.ok(!marked(rowOf(buildTable(cur, prev), 'comfort flags')), 'a flag that went away is not a fall');
});

test('a new suite failure is marked, one fewer is not', () => {
  const prev = base(), cur = base();
  cur.suite = { ...cur.suite, failedTitles: ['[chromium] › b.spec.js:2:1 › two'] };
  assert.ok(marked(rowOf(buildTable(cur, prev), 'suite failures')), 'same count, a different test failed');
  cur.suite = { ...cur.suite, failed: 0, failedTitles: [] };
  assert.ok(!marked(rowOf(buildTable(cur, prev), 'suite failures')));
});

test('numbers are shown with their change and never marked; no previous run leaves the column empty', () => {
  const prev = base(), cur = base();
  cur.frameRate = 70;
  const t = buildTable(cur, prev);
  assert.match(rowOf(t, 'frame rate (self-check)'), /\| 70 \| 90 \| -20 \|  \|$/);
  const alone = buildTable(cur, null);
  assert.match(rowOf(alone, 'thin targets'), /\| 10\/14 \| - \|  \|  \|$/);
  assert.ok(!alone.includes('FELL'));
});

test('a measure the previous run had and this one lacks gets a row, marked', () => {
  const prev = base(), cur = base();
  delete cur.tallies['thin targets'];
  const row = rowOf(buildTable(cur, prev), 'thin targets');
  assert.match(row, /\| - \| 10\/14 \|/);
  assert.ok(marked(row), row);
  cur.tallies['new measure'] = { value: 1, of: 2 };
  assert.ok(!marked(rowOf(buildTable(cur, prev), 'new measure')), 'a measure new in this run is not a fall');
});

test('the previous folder: --previous when given, else the newest sibling with a summary.json', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nightly-test-'));
  try {
    const mk = (name, date, site = 'sites/a.json') => { const d = path.join(root, name); fs.mkdirSync(d); if (date) fs.writeFileSync(path.join(d, 'summary.json'), JSON.stringify({ date, site })); return d; };
    const out = mk('2026-12-18');
    assert.equal(choosePrevious(out), null);
    const older = mk('2026-12-15', '2026-12-15T02:00:00Z');
    const newer = mk('a-later-run', '2026-12-17T02:00:00Z');
    mk('2026-12-17-empty');                                      // no summary.json: not a run
    assert.equal(choosePrevious(out), newer);
    assert.equal(choosePrevious(out, older), older);
    fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify({ date: '2026-12-19T00:00:00Z' }));
    assert.equal(choosePrevious(out), newer, 'the out folder itself is never its own previous run');
    const otherSite = mk('newest-other-site', '2026-12-17T09:00:00Z', 'sites/b.json');
    assert.equal(choosePrevious(out, null, 'sites/a.json'), newer, 'a run of another site is not a previous run');
    assert.equal(choosePrevious(out, null, 'sites/b.json'), otherSite);
    assert.equal(choosePrevious(out, null, 'sites/c.json'), null);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('site paths: ~, ${VAR}, ${VAR:-default}, and relative to the site file', () => {
  const env = { SCENE: '/scenes/a' };
  assert.equal(expandPath('${SCENE}/m.obj', '/site', env), '/scenes/a/m.obj');
  assert.equal(expandPath('${NOPE:-/fallback}/m.obj', '/site', env), '/fallback/m.obj');
  assert.equal(expandPath('${NOPE:-~/x}/m.obj', '/site', env), path.join(os.homedir(), 'x/m.obj'));
  assert.equal(expandPath('clips.json', '/site', env), '/site/clips.json');
  assert.equal(expandPath(undefined, '/site', env), null);
  assert.equal(flagKey('7 jolts, 22.0 a minute (over 20)'), '# jolts, # a minute (over #)');
});

// Playwright 1.64's summary as the list reporter prints it: formatTestHeader puts each title after four spaces, then a
// space and a run of ─ out to 100 columns (none when the title is longer), in colour unless the output is not a terminal.
const header = (t) => { const text = `    ${t} `; return `\x1b[31m${text}\x1b[2m${'─'.repeat(Math.max(0, 100 - text.length))}\x1b[22m\x1b[39m`; };
const sample = (titles) => ['  ✓  1 [chromium] › test/a.spec.js:3:1 › fine (2.1s)', '',
  '  2 failed', ...titles.map(header),
  '  1 interrupted', header('[chromium] › test/e.spec.js:7:3 › cut short'),
  '  1 flaky', header('[chromium] › test/d.spec.js:1:1 › wobbles'),
  '  3 skipped', '  1 did not run', '  105 passed (6.2m)'].join('\n');

test("Playwright's summary: counts, and failed titles without the rule of ─ or the line and column", () => {
  const s = parseSuite(sample(['[chromium] › test/b.spec.js:9:1 › breaks', '[chromium-tr] › test/turkish.spec.js:40:5 › a group › also breaks']));
  assert.deepEqual([s.passed, s.failed, s.interrupted, s.skipped, s.flaky], [105, 2, 1, 4, 1]);
  assert.deepEqual(s.failedTitles, ['[chromium] › test/b.spec.js › breaks', '[chromium-tr] › test/turkish.spec.js › a group › also breaks']);
  assert.deepEqual(s.interruptedTitles, ['[chromium] › test/e.spec.js › cut short']);
  assert.equal(s.line, '2 failed, 1 interrupted, 1 flaky, 3 skipped, 1 did not run, 105 passed (6.2m)');
});

test('a test that still fails after an edit above it moved its line is not a new failure', () => {
  const was = parseSuite(sample(['[chromium] › test/b.spec.js:9:1 › breaks', '[chromium] › test/c.spec.js:4:1 › also']));
  const now = parseSuite(sample(['[chromium] › test/b.spec.js:31:1 › breaks', '[chromium] › test/c.spec.js:4:1 › also']));
  const prev = { suite: was }, cur = { suite: now };
  assert.ok(!marked(rowOf(buildTable(cur, prev), 'suite failures')));
});

test('the steps run travel last among the measurements, after the steps that aim from the start position', () => {
  assert.deepEqual(STEPS, ['driver', 'playback', 'thin', 'speech', 'travel', 'actor', 'quit', 'suite']);
  for (const aiming of ['thin', 'speech']) assert.ok(STEPS.indexOf(aiming) < STEPS.indexOf('travel'), `${aiming} before travel`);
});

test("the rig's place and heading from the checker's page.rig, which is [x, z, turn in radians, y]", () => {
  assert.deepEqual(rigOf({ page: { rig: [1.23456, -2, Math.PI / 2, 0.003] } }), { x: 1.235, y: 0.003, z: -2, headingDeg: 90 });
  assert.deepEqual(rigOf({ page: { rig: [0, 0, 0] } }), { x: 0, y: 0, z: 0, headingDeg: 0 });
  assert.equal(rigOf(null), null);
  assert.equal(rigOf({ page: {} }), null);
});

test('the rig recorded per step makes no rows of its own in the table', () => {
  const cur = base(); cur.steps.driver.rigAtStart = null; cur.steps.thin = { ok: true, seconds: 120, rigAtStart: { x: 0, y: 0, z: 0, headingDeg: 0 } };
  const t = buildTable(cur, null);
  assert.ok(!/rig/i.test(t), t);
  assert.ok(rowOf(t, 'seconds: thin'));
});
