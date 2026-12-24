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

/**
 * Run the report over one session with these events and return its frame rate line. They come a second apart, or `after`
 * seconds after the one before; `slept` is how much further the date moved than the page's clock; `kind` makes an event
 * of another kind. The session is entered at once and ended with the last event, unless `raw`; `listed` is the number of
 * events that the list of sessions gives.
 */
async function frameRateLine(stats, { raw = false, listed = null } = {}) {
  const at = (t) => new Date(Date.UTC(2026, 0, 1) + t).toISOString();
  let t = 0, asleep = 0;
  const all = raw ? stats : [{ kind: 'xr:start', after: 0 }, ...stats, { kind: 'xr:end', after: 0 }];
  const events = [{ t: 0, at: at(0), kind: 'session:start', data: {} }, ...all.map(({ after = 1, slept = 0, kind = 'stats', ...data }) => { t += Math.round(1000 * after); asleep += 1000 * slept; return { t, at: at(t + asleep), kind, data }; })];
  const routes = {
    '/api/projects/p1': { id: 'p1', name: 'room' },
    '/api/projects/p1/sessions': [{ session: 's1', started: at(0), ua: 'test', events: listed ?? events.length }],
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

const start = { kind: 'xr:start' }, end = { kind: 'xr:end' };

test('95 seconds in 100 at 72 or more passes; exactly 72 counts as 72', async () => {
  assert.equal(await frameRateLine([...secs(95, 72), ...secs(5, 71)]), 'frame rate: 95.0% of 100.0 s at 72 frames or more, 5.0 s under: PASS (bar 95%)');
});

test('a share just under the bar fails and is not rounded up to it', async () => {
  // 1899 of 2000 is 94.95%
  assert.equal(await frameRateLine([...secs(1899, 90), ...secs(101, 40)]), 'frame rate: 94.9% of 2000.0 s at 72 frames or more, 101.0 s under: FAIL (bar 95%)');
});

test('readings a little late weigh as long as they took', async () => {
  // 95 s good and 7.45 s slow is 92.7%; counted as readings it would be 95.0%. A reading 1.99 s after the last is late, not a gap
  assert.equal(await frameRateLine([...secs(95, 90), ...Array.from({ length: 5 }, () => vr(40, { after: 1.49 }))]), 'frame rate: 92.7% of 102.5 s at 72 frames or more, 7.5 s under: FAIL (bar 95%)');
  assert.equal(await frameRateLine([...secs(8, 90), vr(40, { after: 1.99 })]), 'frame rate: 80.0% of 10.0 s at 72 frames or more, 2.0 s under: FAIL (bar 95%)');
});

test('time in VR without a reading stops a pass when it could have been slow, however it ends', async () => {
  // a gap of 10 s in the middle, ending slow (a freeze) or well (lost events); at the start; and at the end
  assert.equal(await frameRateLine([...secs(99, 90), vr(3, { after: 10 }), ...secs(20, 90)]), 'frame rate: 99.1% of 120.0 s at 72 frames or more, 1.0 s under: UNSURE (bar 95%); 9.0 s without a reading');
  assert.equal(await frameRateLine([...secs(99, 90), vr(90, { after: 10 })]), 'frame rate: 100.0% of 100.0 s at 72 frames or more, 0.0 s under: UNSURE (bar 95%); 9.0 s without a reading');
  assert.equal(await frameRateLine([vr(90, { after: 10 }), ...secs(99, 90)]), 'frame rate: 100.0% of 100.0 s at 72 frames or more, 0.0 s under: UNSURE (bar 95%); 9.0 s without a reading');
  assert.equal(await frameRateLine([start, ...secs(100, 90), { ...end, after: 10 }], { raw: true }), 'frame rate: 100.0% of 100.0 s at 72 frames or more, 0.0 s under: UNSURE (bar 95%); 10.0 s without a reading');
  assert.equal(await frameRateLine([...secs(100, 90), ...Array.from({ length: 10 }, () => vr(null))]), 'frame rate: 100.0% of 100.0 s at 72 frames or more, 0.0 s under: UNSURE (bar 95%); 10.0 s without a reading');
  // 2 s measured in five minutes
  assert.equal(await frameRateLine([start, ...secs(2, 90), { ...end, after: 298 }], { raw: true }), 'frame rate: 100.0% of 2.0 s at 72 frames or more, 0.0 s under: UNSURE (bar 95%); 298.0 s without a reading');
});

test('time without a reading too short to matter leaves a pass, and never saves a session that fails', async () => {
  assert.equal(await frameRateLine([...secs(299, 90), vr(90, { after: 10 })]), 'frame rate: 100.0% of 300.0 s at 72 frames or more, 0.0 s under: PASS (bar 95%); 9.0 s without a reading');
  assert.equal(await frameRateLine([...secs(90, 90), ...secs(10, 60), vr(90, { after: 10 })]), 'frame rate: 90.0% of 101.0 s at 72 frames or more, 10.0 s under: FAIL (bar 95%); 9.0 s without a reading');
  assert.equal(await frameRateLine(secs(5, 60)), 'frame rate: 0.0% of 5.0 s at 72 frames or more, 5.0 s under: FAIL (bar 95%)');
});

test('sleep is read from the date and is not time in VR; the page\'s own time around it is time without a reading', async () => {
  // hung for 40 s, then taken off and asleep for five minutes: the hang still stops a pass
  assert.equal(await frameRateLine([...secs(99, 90), vr(90, { after: 41, slept: 300 })]), 'frame rate: 100.0% of 100.0 s at 72 frames or more, 0.0 s under: UNSURE (bar 95%); 40.0 s without a reading; the headset slept for 300.0 s');
  // asleep almost at once
  assert.equal(await frameRateLine([...secs(99, 90), vr(90, { after: 4, slept: 6700 })]), 'frame rate: 100.0% of 100.0 s at 72 frames or more, 0.0 s under: PASS (bar 95%); 3.0 s without a reading; the headset slept for 6700.0 s');
  assert.match(await frameRateLine([...secs(99, 90), vr(90, { after: 4, slept: 6 })]), /; the headset slept for 6\.0 s$/);
  // clocks are set right now and then: three seconds is not sleep
  assert.match(await frameRateLine([...secs(99, 90), vr(90, { after: 4, slept: 3 })]), /PASS \(bar 95%\); 3\.0 s without a reading$/);
});

test('only time in VR counts: from entering to leaving, each time', async () => {
  // a reading 0.1 s after entering is mostly of the page before it, and weighs 0.1 s; a last part of a second is no gap
  assert.equal(await frameRateLine([start, vr(20, { after: 0.1 }), ...secs(10, 90), { ...end, after: 0.9 }], { raw: true }), 'frame rate: 99.0% of 10.1 s at 72 frames or more, 0.1 s under: PASS (bar 95%)');
  // left and entered again after 15 s
  assert.equal(await frameRateLine([start, ...secs(9, 90), end, { ...start, after: 15 }, vr(60), end], { raw: true }), 'frame rate: 90.0% of 10.0 s at 72 frames or more, 1.0 s under: FAIL (bar 95%)');
  // entered twice with no leaving logged between: that time is not known
  assert.match(await frameRateLine([start, ...secs(9, 90), { ...start, after: 15 }, ...secs(9, 90), end], { raw: true }), /100\.0% of 18\.0 s .*UNSURE \(bar 95%\); 15\.0 s without a reading; an end of VR is not in the log$/);
  // readings outside VR, which the page logs while a note runs
  assert.equal(await frameRateLine([start, ...secs(9, 90), vr(30), end, ...Array.from({ length: 50 }, () => vr(20, { presenting: false }))], { raw: true }), 'frame rate: 90.0% of 10.0 s at 72 frames or more, 1.0 s under: FAIL (bar 95%)');
  assert.equal(await frameRateLine([vr(20, { presenting: false })], { raw: true }), undefined);
});

test('a session in VR with no reading, a log without the start or the end of VR, and a log cut at the limit do not pass', async () => {
  assert.equal(await frameRateLine([start, { ...end, after: 20 }], { raw: true }), 'frame rate: no reading: UNSURE (bar 95%); 20.0 s without a reading');
  assert.equal(await frameRateLine([start, ...secs(99, 90)], { raw: true }), 'frame rate: 100.0% of 99.0 s at 72 frames or more, 0.0 s under: UNSURE (bar 95%); an end of VR is not in the log');
  assert.match(await frameRateLine([start, ...secs(99, 90), { kind: 'record:end', after: 20 }], { raw: true }), /UNSURE \(bar 95%\); 20\.0 s without a reading; an end of VR is not in the log$/);
  assert.equal(await frameRateLine([start, ...secs(99, 90), { kind: 'session:end' }], { raw: true }), 'frame rate: 100.0% of 99.0 s at 72 frames or more, 0.0 s under: PASS (bar 95%)');
  // the end was lost with a minute of readings, and a note runs at the page afterwards
  assert.match(await frameRateLine([start, ...secs(100, 90), vr(20, { after: 60, presenting: false })], { raw: true }), /UNSURE \(bar 95%\); 60\.0 s without a reading; an end of VR is not in the log$/);
  // the same, and VR entered again later: the time at the page is not time in VR
  assert.match(await frameRateLine([start, ...secs(100, 90), vr(20, { presenting: false }), vr(20, { after: 600, presenting: false }), start, ...secs(10, 90), end], { raw: true }), /under: UNSURE \(bar 95%\); an end of VR is not in the log$/);
  // the start was lost
  assert.equal(await frameRateLine([...secs(100, 90), end], { raw: true }), 'frame rate: 100.0% of 100.0 s at 72 frames or more, 0.0 s under: UNSURE (bar 95%); a start of VR is not in the log');
  // the start was lost with every reading of that stay; a later one is whole
  assert.match(await frameRateLine([{ ...end, after: 70 }, { ...start, after: 5 }, ...secs(100, 90), end], { raw: true }), /under: UNSURE \(bar 95%\); a start of VR is not in the log$/);
  // a page that closes in VR may log the end of the session first
  assert.match(await frameRateLine([start, ...secs(100, 90), { kind: 'session:end' }, { kind: 'input:disconnected', after: 0 }, { ...end, after: 0 }], { raw: true }), /under: PASS \(bar 95%\)$/);
  // a page that closed and was brought back: its next stay in VR has lost its start
  assert.match(await frameRateLine([start, ...secs(100, 90), { kind: 'session:end' }, { ...end, after: 60_000 }], { raw: true }), /UNSURE.*a start of VR is not in the log/);
  assert.match(await frameRateLine(secs(99, 90), { listed: 50_000 }), /UNSURE \(bar 95%\); only the first 102 of 50000 events were read$/);
});
