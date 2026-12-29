// node --test: the session log (client/src/session-log.js) when its sends fail, with the few things of a page that it uses.
// The tests read what a made-up server stored. The times at which the log tries again are run by the test's own clock.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

const heard = {}, beacons = [];
let takes = () => true;                                          // whether the browser takes a beacon
const stand = {
  addEventListener: (kind, fn) => { heard[kind] = fn; }, location: { pathname: '/', search: '' }, innerWidth: 800, innerHeight: 600,
  navigator: { userAgent: 'a browser', sendBeacon: (url, blob) => { if (!takes(blob)) return false; beacons.push({ url, blob }); return true; } },
};
const had = Object.fromEntries(Object.keys(stand).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
before(() => { for (const [k, value] of Object.entries(stand)) Object.defineProperty(globalThis, k, { value, configurable: true, writable: true }); });
after(() => { for (const [k, d] of Object.entries(had)) if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; });
const { createSessionLog } = await import('../../client/src/session-log.js');

/** A log with its project open, whose server answers with `answer.now`: a status, an Error for no answer, 'hangs' for none until the page ends the send, or 'late' for a batch that is stored and whose answer is lost. */
function rig(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  beacons.length = 0; takes = () => true;
  const answer = { now: 202 }, stored = [], sends = [];
  const log = createSessionLog({ fetchImpl: async (url, how) => {
    const { events } = JSON.parse(how.body), project = url.split('/')[3];
    sends.push({ n: events.length, bytes: Buffer.byteLength(how.body) });
    if (answer.now === 'hangs') await new Promise((_, end) => { how.signal?.addEventListener('abort', () => end(how.signal.reason)); });
    if (answer.now instanceof Error) throw answer.now;
    if (answer.now === 'late' || answer.now < 300) stored.push(...events.map((e) => ({ project, kind: e.kind, data: e.data })));
    if (answer.now === 'late') throw new Error('timed out');
    return { ok: answer.now < 300, status: answer.now };
  } });
  log.setProject('p1');
  /** `ms` of the page: what is due is sent and answered. */
  const pass = async (ms) => { for (let i = 0; i < ms; i += 500) { t.mock.timers.tick(500); await new Promise((r) => setImmediate(r)); } };
  const lines = (from, to) => { for (let i = from; i <= to; i++) log('stats', { i }); };
  return { log, answer, stored, sends, pass, lines, order: () => stored.filter((e) => e.kind === 'stats').map((e) => e.data.i) };
}
const upTo = (n, from = 1) => Array.from({ length: n - from + 1 }, (_, i) => from + i);
const lastLines = async () => (await Promise.all(beacons.map((b) => b.blob.text()))).flatMap((b) => JSON.parse(b).events);

test('the lines of sends that failed are stored later, in order, each once, and with no other line', async (t) => {
  for (const fault of [503, new Error('no network')]) {
    const r = rig(t);
    r.lines(1, 3); await r.pass(2500);
    r.answer.now = fault;
    r.log('record:paused', { why: 'gap' }); r.log('xr:ended-by-page', { why: 'gap' }); await r.pass(2500);
    r.lines(4, 6); await r.pass(4000);
    assert.equal(r.stored.length, 3);
    r.answer.now = 202; await r.pass(2500);                      // nobody logs or asks for it: the log tries again by itself
    assert.deepEqual(r.stored.map((e) => e.data.i ?? e.kind), [1, 2, 3, 'record:paused', 'xr:ended-by-page', 4, 5, 6]);
    t.mock.timers.reset();
  }
});
test('while sends fail there is one try every two seconds, however many lines are logged', async (t) => {
  const r = rig(t);
  r.answer.now = 503;
  for (let i = 0; i < 20; i++) { r.lines(10 * i, 10 * i + 9); await r.pass(500); }
  assert.ok(r.sends.length >= 3 && r.sends.length <= 6, `${r.sends.length} sends in 10 s`);
});
test('beyond 1200 lines that wait the oldest are given up, and one line says how many and why', async (t) => {
  const r = rig(t);
  r.answer.now = 503; r.lines(1, 1450); await r.pass(4500);
  r.answer.now = 202; await r.pass(4500);
  assert.deepEqual(r.order(), upTo(1450, 301));
  assert.deepEqual(r.stored.filter((e) => e.kind === 'log:lost').map((e) => e.data), [{ events: 300, error: 'HTTP 503' }]);
  assert.equal(r.log.dropped, 300);
});
test('lines that the server refuses are given up, the next ones go on, and one line says so', async (t) => {
  const r = rig(t);
  r.answer.now = 404; r.lines(1, 3); await r.pass(2500); r.lines(4, 5); await r.pass(2500);
  r.answer.now = 202; r.lines(6, 7); await r.pass(5000);
  assert.deepEqual(r.stored.map((e) => e.data), [{ i: 6 }, { i: 7 }, { events: 5, error: 'HTTP 404' }]);
});
test('a batch that waited goes to the project it was written in', async (t) => {
  const r = rig(t);
  r.answer.now = 503; r.lines(1, 2); await r.pass(2500);
  r.answer.now = 202; r.log.setProject('p2'); r.lines(3, 3); await r.pass(2500);
  assert.deepEqual(r.stored.map((e) => [e.project, e.data.i]), [['p1', 1], ['p1', 2], ['p2', 3]]);
});
/** What the server stored, as "project line" in the order in which it did. */
const byProject = (stored) => stored.map((e) => `${e.project} ${e.data?.i ?? e.kind}`);
test('lines that wait while sends fail are stored in the project that was open when they were written, also those that no send had tried before another was opened', async (t) => {
  const r = rig(t);
  r.answer.now = 503; r.lines(1, 400); await r.pass(2500);         // the first try takes 200 of them
  r.log('derived:look', { id: 'a', ms: 500 });
  r.log.setProject('p2'); r.lines(401, 402); await r.pass(2500);
  r.answer.now = 202; await r.pass(5000);
  assert.deepEqual(byProject(r.stored), [...upTo(400).map((i) => `p1 ${i}`), 'p1 derived:look', 'p2 401', 'p2 402']);
});
test('a look written while a send is under way, just before another project is opened, is stored in the project it was made in', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const stored = [], waiting = [];
  const log = createSessionLog({ fetchImpl: (url, how) => new Promise((done) => {
    waiting.push(() => { stored.push(...JSON.parse(how.body).events.map((e) => ({ ...e, project: url.split('/')[3] }))); done({ ok: true, status: 202 }); });
  }) });
  log('session:start');                                            // no project is open yet: it goes to the first one
  log.setProject('p1'); await new Promise((done) => setImmediate(done));
  assert.equal(waiting.length, 1);
  log('derived:look', { id: 'a', ms: 500 });
  log.setProject('p2'); log('project:open', { id: 'p2' });
  t.mock.timers.tick(2000);
  while (waiting.length) { waiting.shift()(); for (let i = 0; i < 3; i++) await new Promise((done) => setImmediate(done)); }
  assert.deepEqual(byProject(stored), ['p1 session:start', 'p1 derived:look', 'p2 project:open']);
});
test('no send is larger than the browser allows, so a backlog of long lines goes too', async (t) => {
  const r = rig(t);
  r.answer.now = 503; for (let i = 1; i <= 300; i++) r.log('stats', { i, thumb: 'ç'.repeat(400) });
  await r.pass(2500); r.answer.now = 202; await r.pass(2500);
  assert.deepEqual(r.order(), upTo(300));
  assert.ok(Math.max(...r.sends.map((s) => s.bytes)) < 64 * 1024, JSON.stringify(r.sends.map((s) => s.bytes)));
});
test('a send that hangs is ended after 8 s: its lines are sent again, and those written meanwhile after them', async (t) => {
  t.mock.method(AbortSignal, 'timeout', (ms) => { const end = new AbortController(); setTimeout(() => end.abort(new Error('timed out')), ms); return end.signal; });   // by the test's clock
  const r = rig(t);
  r.answer.now = 'hangs'; r.lines(1, 2); await r.pass(2500);
  assert.equal(r.sends.length, 1);
  r.answer.now = 202; r.lines(3, 60); await r.pass(5000);
  assert.deepEqual([r.sends.length, r.stored], [1, []]);           // still that one, 7.5 s from the first line and 5.5 s from the send
  await r.pass(5500);
  assert.deepEqual(r.order(), upTo(60));
  assert.equal(r.log.pending, 0);
});
test('a batch that was stored and whose answer was lost stands in the log twice, as docs/SCHEMA.md says', async (t) => {
  const r = rig(t);
  r.answer.now = 'late'; r.lines(1, 2); await r.pass(2500);
  r.answer.now = 202; await r.pass(2500);
  assert.deepEqual(r.order(), [1, 2, 1, 2]);
});
test('a page that goes away sends the lines of failed sends too, before the later ones, as far as the size allows, and says what was given up', async (t) => {
  const r = rig(t);
  r.answer.now = 503; r.lines(1, 3); await r.pass(2500); r.lines(4, 4);
  heard.pagehide();
  await new Promise((done) => setImmediate(done));
  assert.deepEqual((await lastLines()).map((e) => e.data?.i ?? e.kind), [1, 2, 3, 4, 'session:end']);
  t.mock.timers.reset();
  const s = rig(t);
  s.answer.now = 404; s.lines(1, 2); await s.pass(2500); s.lines(3, 3);
  heard.pagehide();
  await new Promise((done) => setImmediate(done));
  assert.deepEqual((await lastLines()).map((e) => [e.kind, e.data]), [['stats', { i: 3 }], ['log:lost', { events: 2, error: 'HTTP 404' }], ['session:end', undefined]]);
  t.mock.timers.reset();
  const q = rig(t);
  q.answer.now = 404; q.lines(1, 2); await q.pass(2500);
  q.answer.now = 503; q.lines(3, 1100); await q.pass(2500);
  heard.pagehide();
  await new Promise((done) => setImmediate(done));
  const last = await lastLines(), size = beacons.reduce((n, b) => n + b.blob.size, 0);
  assert.ok(size < 64 * 1024 && size > 50_000, `${size} bytes`);
  assert.deepEqual(last.map((e) => e.data.i), upTo(last.length + 2, 3));
});
test('a page that goes away while a send is under way sends what waits at once, inside its pagehide handler', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  beacons.length = 0; takes = () => true;
  const under = [], log = createSessionLog({ fetchImpl: (_url, how) => { under.push(...JSON.parse(how.body).events); return new Promise(() => {}); } });   // never answers
  log.setProject('p1');
  log('stats', { i: 1 }); t.mock.timers.tick(2000);
  assert.deepEqual(under.map((e) => e.data.i), [1]);
  log('stats', { i: 2 }); log('stats', { i: 3 });
  heard.pagehide();
  assert.equal(beacons.length, 1);                               // nothing was awaited: after the handler the page may be gone
  assert.deepEqual((await lastLines()).map((e) => e.data?.i ?? e.kind), [2, 3, 'session:end']);
});
test('a beacon that the browser does not take leaves its lines waiting', async (t) => {
  const r = rig(t);
  r.answer.now = 503; r.lines(1, 3); await r.pass(2500);
  takes = () => false; heard.pagehide(); await new Promise((done) => setImmediate(done));
  r.answer.now = 202; r.lines(4, 4); await r.pass(2500);          // the browser kept the page and shows it again
  assert.deepEqual(r.order(), [1, 2, 3, 4]);
});
