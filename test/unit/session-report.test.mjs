// The frame rate line of scripts/session-report.mjs: the script is run against a small stand-in for the API that
// serves one session, and the line it prints is read back.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../../scripts/session-report.mjs', import.meta.url));
const run = promisify(execFile);

/** Run the report over one session with these `stats` events and return its frame rate line. They come a second apart, or `after` seconds after the one before; `kind` makes an event of another kind. */
async function frameRateLine(stats) {
  const at = (t) => new Date(Date.UTC(2026, 0, 1) + t).toISOString();
  let t = 0;
  const events = [{ t: 0, at: at(0), kind: 'session:start', data: {} }, ...stats.map(({ after = 1, kind = 'stats', ...data }) => { t += 1000 * after; return { t, at: at(t), kind, data }; })];
  const routes = {
    '/api/projects/p1': { id: 'p1', name: 'room' },
    '/api/projects/p1/sessions': [{ session: 's1', started: at(0), ua: 'test' }],
    '/api/projects/p1/annotations': [],
    '/api/projects/p1/events': events,
  };
  const server = http.createServer((req, res) => { const body = routes[req.url.split('?')[0]]; res.writeHead(body ? 200 : 404, { 'content-type': 'application/json' }); res.end(JSON.stringify(body ?? {})); });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  try {
    const { stdout } = await run(process.execPath, [SCRIPT, '--project', 'p1', '--api', `http://127.0.0.1:${server.address().port}`]);
    return stdout.split('\n').find((l) => l.includes('frame rate:'))?.trim();
  } finally { server.close(); }
}
const vr = (fps, more = {}) => ({ presenting: true, fps, level: 0, hands: {}, ...more });
const secs = (n, fps) => Array.from({ length: n }, () => vr(fps));

test('95 seconds in 100 at 72 or more passes; exactly 72 counts as 72', async () => {
  assert.equal(await frameRateLine([...secs(95, 72), ...secs(5, 71)]), 'frame rate: 95.0% of 100 s at 72 frames or more, 5 s under: PASS (bar 95%)');
});

test('a share just under the bar fails and is not rounded up to it', async () => {
  // 1899 of 2000 is 94.95%
  assert.equal(await frameRateLine([...secs(1899, 90), ...secs(101, 40)]), 'frame rate: 94.9% of 2000 s at 72 frames or more, 101 s under: FAIL (bar 95%)');
});

test('seconds outside the headset do not count, and seconds with no reading are reported', async () => {
  const line = await frameRateLine([...secs(9, 90), vr(30), vr(null), ...Array.from({ length: 50 }, () => vr(20, { presenting: false }))]);
  assert.equal(line, 'frame rate: 90.0% of 10 s at 72 frames or more, 1 s under: FAIL (bar 95%); 1 s without a reading');
});

test('a session with no frame rate at all fails, and one never in the headset has no line', async () => {
  assert.equal(await frameRateLine([vr(null)]), 'frame rate: no reading: FAIL (bar 95%); 1 s without a reading');
  assert.equal(await frameRateLine([vr(20, { presenting: false })]), undefined);
});

test('a freeze counts for as long as it lasted, not as one reading, and a longer one never scores better', async () => {
  // 95 good seconds and five freezes of 10 s: 95 of 145. Leaving the gaps out would make it 100%, so the line does not decide.
  assert.equal(await frameRateLine([...secs(95, 90), ...Array.from({ length: 5 }, () => vr(3, { after: 10 }))]), 'frame rate: 65.5% of 145 s at 72 frames or more, 50 s under: UNSURE (bar 95%); 50 s of it in gaps: a freeze, or the headset was off');
  assert.equal(await frameRateLine([...secs(99, 90), vr(3, { after: 300 })]), 'frame rate: 24.8% of 399 s at 72 frames or more, 300 s under: UNSURE (bar 95%); 300 s of it in gaps: a freeze, or the headset was off');
  // it decides when both ways give the same answer
  assert.match(await frameRateLine([...secs(199, 90), vr(3, { after: 5 })]), /^frame rate: 97\.5% of 204 s .*: PASS \(bar 95%\); 5 s of it in gaps/);
  assert.match(await frameRateLine([...secs(90, 90), ...secs(10, 60), vr(3, { after: 5 })]), /^frame rate: 85\.7% of 105 s .*: FAIL \(bar 95%\); 5 s of it in gaps/);
});

test('readings a little late weigh as long as they took', async () => {
  // 95 s good and 7.45 s slow is 92.7%; counted as readings it would be 95.0%
  assert.equal(await frameRateLine([...secs(95, 90), ...Array.from({ length: 5 }, () => vr(40, { after: 1.49 }))]), 'frame rate: 92.7% of 102 s at 72 frames or more, 7 s under: FAIL (bar 95%)');
});

test('a gap that ends in a good reading is time without a reading', async () => {
  assert.equal(await frameRateLine([...secs(99, 90), vr(90, { after: 300 })]), 'frame rate: 100.0% of 100 s at 72 frames or more, 0 s under: PASS (bar 95%); 299 s without a reading');
});

test('the time from entering VR to the first reading counts, and so does the time from the last one to leaving', async () => {
  const start = { kind: 'xr:start' }, end = (after) => ({ kind: 'xr:end', after });
  // a freeze of 10 s right after entering
  assert.equal(await frameRateLine([start, vr(3, { after: 10 }), ...secs(95, 90)]), 'frame rate: 90.4% of 105 s at 72 frames or more, 10 s under: UNSURE (bar 95%); 10 s of it in gaps: a freeze, or the headset was off');
  // a reading 0.1 s after entering is of the page before it, and weighs 0.1 s
  assert.equal(await frameRateLine([start, vr(20, { after: 0.1 }), ...secs(10, 90)]), 'frame rate: 99.0% of 10 s at 72 frames or more, 0 s under: PASS (bar 95%)');
  assert.equal(await frameRateLine([start, ...secs(10, 90), end(10)]), 'frame rate: 100.0% of 10 s at 72 frames or more, 0 s under: PASS (bar 95%); 10 s without a reading');
  // left and entered again: the time between two headset sessions is neither
  assert.equal(await frameRateLine([start, ...secs(9, 90), end(0), { kind: 'xr:start', after: 15 }, vr(60)]), 'frame rate: 90.0% of 10 s at 72 frames or more, 1 s under: FAIL (bar 95%)');
});
