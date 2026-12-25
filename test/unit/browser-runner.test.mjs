// node --test: the browser runner loads the browser tests only. A unit test that it loads would run inside its process
// and could change that process's folder or environment under the browser tests. Listing starts no browser and no server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '../..');
const LOADED = 'UNIT-TEST-LOADED-BY-THE-BROWSER-RUNNER';

// The listing below sets this variable for the runner. If the runner loads this file, the file says so and stops there:
// without that it would start a listing of its own, and that one the next.
if (process.env.GLOSSY_TEST_LISTING) console.log(LOADED);
else test('the browser runner loads every browser test and no unit test', () => {
  // the runner's config writes the fake microphone's sound into the temporary folder, where a browser run may be reading it
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'glossy-listing-'));
  try {
    const run = spawnSync(process.execPath, [path.join(ROOT, 'node_modules/@playwright/test/cli.js'), 'test', '--list', '--reporter=list'], {
      cwd: ROOT, encoding: 'utf8', timeout: 60000, env: { ...process.env, GLOSSY_TEST_LISTING: '1', NODE_TEST_CONTEXT: undefined, TMPDIR: tmp, TEMP: tmp, TMP: tmp },
    });
    const output = run.stdout + run.stderr;
    assert.equal(run.status, 0, output);
    assert.ok(!output.includes(LOADED), 'the runner loads this file');
    assert.doesNotMatch(output, /^(TAP version|# Subtest|\s*(ok|not ok) \d|[✔✖ℹ▶] )/m, 'no unit test runs while it lists');
    const listed = new Set([...output.matchAll(/^\s*\[[^\]]+\] › (.+?):\d+:\d+ › /gm)].map((m) => path.basename(m[1])));
    const specs = fs.readdirSync(path.join(ROOT, 'test')).filter((f) => f.endsWith('.spec.js'));
    assert.deepEqual([...listed].sort(), specs.sort(), 'the files with listed tests are the browser tests');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
