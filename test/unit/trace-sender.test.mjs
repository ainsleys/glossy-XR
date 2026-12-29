import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TraceSender } from '../../client/src/trace-sender.js';

/** A sender whose server answers with `answer.now` (a status, or an Error for no answer); it holds what the server stored and what was logged. */
function rig() {
  const answer = { now: 202 }, stored = [], sends = [], logged = [];
  const sender = new TraceSender({
    session: () => 's1', log: (kind, data) => logged.push({ kind, ...data }),
    fetchImpl: async (url, how) => {
      const { session, frames } = JSON.parse(how.body);
      sends.push({ url, session, n: frames.length, bytes: how.body.length, keepalive: !!how.keepalive });
      if (answer.now instanceof Error) throw answer.now;
      if (answer.now < 300) stored.push(...frames.map((f) => f.t));
      return { ok: answer.now < 300, status: answer.now };
    },
  });
  let t = 0;
  /** `seconds` of the page: 20 frames gathered in each, then a send. */
  const run = async (seconds, project = 'p1') => { for (let s = 0; s < seconds; s++) { for (let i = 0; i < 20; i++) sender.add(project, { t: (t += 50) }); await sender.tick(t); } };
  return { sender, answer, stored, sends, logged, run, tick: () => sender.tick(t += 1000) };
}
const upTo = (n) => Array.from({ length: n }, (_, i) => (i + 1) * 50);

test('frames of sends that failed are stored later, in order, each once', async () => {
  for (const fault of [503, new Error('no network')]) {
    const r = rig();
    await r.run(2); r.answer.now = fault; await r.run(6); r.answer.now = 202; await r.run(4);
    assert.deepEqual(r.stored, upTo(240));
    assert.deepEqual(r.logged, [{ kind: 'trace:failed', frames: 120, error: fault.message || 'HTTP 503' }]);
  }
});
test('no send is made while one is under way, and an ordinary one does not ask for keepalive', async () => {
  const r = rig();
  r.sender.fetchImpl = () => { r.sends.push(1); return new Promise(() => {}); };
  for (let i = 0; i < 5; i++) { r.sender.add('p1', { t: i }); r.tick(); }
  assert.equal(r.sends.length, 1);
  const q = rig();
  await q.run(1);
  assert.equal(q.sends[0].keepalive, false);
});
test('a minute of frames waits; beyond it the oldest are given up and logged', async () => {
  const r = rig();
  r.answer.now = 503; await r.run(62); r.answer.now = 202;
  for (let i = 0; i < 20; i++) await r.tick();
  const lost = r.logged.filter((l) => l.kind === 'trace:lost').reduce((n, l) => n + l.frames, 0);
  assert.equal(lost, 100);
  assert.equal(r.sender.lost, 100);
  assert.deepEqual(r.stored, upTo(1240).slice(100));
});
test('frames that the server refuses are given up, and the next ones go on', async () => {
  const r = rig();
  r.answer.now = 404; await r.run(1); r.answer.now = 202; await r.run(1);
  assert.deepEqual(r.stored, upTo(40).slice(20));
  assert.deepEqual(r.logged.map((l) => l.kind).sort(), ['trace:failed', 'trace:lost']);
});
test('frames that waited go to the project they were made in', async () => {
  const r = rig();
  r.answer.now = 503; await r.run(1, 'p1'); r.answer.now = 202; await r.run(2, 'p2');
  assert.deepEqual(r.sends.slice(1).map((s) => [s.url, s.n]), [['/api/projects/p1/traces', 20], ['/api/projects/p2/traces', 40]]);
});
test('the last send of a page asks for keepalive and fits in what the browser allows', async () => {
  const r = rig(), hands = Array(150).fill(-1.234);
  for (let t = 0; t < 200; t++) r.sender.add('p1', { t, hands });
  await r.sender.last();
  assert.equal(r.sends.length, 1);
  assert.equal(r.sends[0].keepalive, true);
  assert.ok(r.sends[0].bytes < 64 * 1024 && r.sends[0].n > 20, JSON.stringify(r.sends[0]));
  assert.equal(r.stored[0], 0);
});
/** A sender with an ordinary send of 20 frames under way, whose answer comes when the test gives it, and `waits` frames behind it. The keepalive sends are answered at once. */
function underWay(waits) {
  const r = rig(), answered = r.sender.fetchImpl;
  let answer;
  r.sender.fetchImpl = (url, how) => (how.keepalive ? answered(url, how) : new Promise((yes) => { answer = (status) => yes({ ok: status < 300, status }); }));
  const ordinary = r.run(1);
  for (let i = 0; i < waits; i++) r.sender.add('p1', { t: 1050 + 50 * i });
  return { ...r, answer: async (status) => { answer(status); await ordinary; }, down: (fault) => { r.answer.now = fault; } };
}
test('the last send carries the frames of a send that is under way too, before those that wait', async () => {
  const r = underWay(5);
  await r.sender.last();
  assert.deepEqual(r.stored, upTo(25));
  assert.deepEqual(r.sends.map((s) => [s.n, s.keepalive]), [[25, true]]);
  await r.sender.last();                                         // hidden, and then gone: the same frames do not go a third time
  assert.equal(r.sends.length, 1);
});
test('the last send with a send under way fits in what the browser allows, the oldest frames first, and the rest waits', async () => {
  const r = underWay(0), hands = Array(150).fill(-1.234);
  for (let i = 0; i < 100; i++) r.sender.add('p1', { t: 1050 + 50 * i, hands });
  await r.sender.last();
  assert.equal(r.sends.length, 1);
  assert.ok(r.sends[0].bytes < 64 * 1024 && r.sends[0].n > 40, JSON.stringify(r.sends[0]));
  assert.deepEqual(r.stored, upTo(r.sends[0].n));
  assert.equal(r.sender.waiting.length, 120 - r.sends[0].n);
});
test('when the send under way and the last send both fail, each frame waits once', async () => {
  const r = underWay(5);
  r.down(503);
  await r.sender.last(); await r.answer(503);
  assert.deepEqual(r.sender.waiting.map((w) => w.frame.t).sort((a, b) => a - b), upTo(25));
});
test('a last send that the browser refuses while a send is under way: the next last send carries the frames under way again', async () => {
  const r = underWay(5);
  r.down(new Error('refused by the browser'));
  await r.sender.last();                                         // hidden
  r.sender.add('p1', { t: 1300 });
  r.down(202);
  await r.sender.last();                                         // and then gone: the ordinary send is dropped with the page
  assert.deepEqual(r.stored, upTo(26));
  assert.deepEqual(r.sends.map((s) => [s.n, s.keepalive]), [[25, true], [26, true]]);
});
test('a last send that is refused only after the send under way was stored: its frames do not go again', async () => {
  const r = underWay(5), answered = r.sender.fetchImpl;
  let refuse;
  r.sender.fetchImpl = () => new Promise((_, no) => { refuse = no; });
  const last = r.sender.last();
  await r.answer(202);                                           // the 20 frames under way are stored
  refuse(new Error('refused by the browser')); await last;
  r.sender.fetchImpl = answered;
  await r.sender.last();
  assert.deepEqual(r.stored, upTo(25).slice(20));
});
test('the last send takes the frames of every project, each to its own', async () => {
  const r = rig();
  for (const [project, t] of [['p1', 50], ['p1', 100], ['p2', 150]]) r.sender.add(project, { t });
  await r.sender.last();
  assert.deepEqual(r.sends.map((s) => [s.url, s.n, s.keepalive]), [['/api/projects/p1/traces', 2, true], ['/api/projects/p2/traces', 1, true]]);
  assert.equal(r.sender.waiting.length, 0);
});
