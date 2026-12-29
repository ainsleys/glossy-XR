// node --test: server/proposals.js without a server. The check of a proposals file names the field and the remark of
// every fault the format refuses, and the review an action makes holds what the action says.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkProposals, reviewOf, statsOf } from '../../server/proposals.js';

const remark = (id = 'r1', over = {}, proposal = {}) => ({
  id, t0: 1000, t1: 3000, text: 'the lamp is broken',
  proposal: { kind: 'note', keep: true, object: 'lamp', ranked: ['lamp', 'table'], confidence: 0.7, ...proposal }, ...over,
});
const file = (over = {}, remarks = [remark('r1'), remark('r2')]) => ({
  schema: 'glossy-xr/proposals/0', project: 'p1', session: 's1', audio: { file: 's1-0.webm', t0: 500 }, remarks, ...over,
});
const without = (o, key) => { const c = structuredClone(o); delete c[key]; return c; };
/** The faults of a file whose second remark is `r`. */
const second = (r) => checkProposals(file({}, [remark('r1'), r]), 'p1');

test('a good file has no faults, with keys the format does not have, and for each of the five kinds', () => {
  assert.deepEqual(checkProposals(file({ extra: 1, made_by: { pipeline: 'x' } }, [remark('r1', { other: 2 })]), 'p1'), []);
  for (const kind of ['note', 'placement', 'aside', 'to_other', 'fragment']) assert.deepEqual(second(remark('r2', {}, { kind })), []);
  assert.deepEqual(second(remark('r2', {}, { object: null, ranked: [] })), []);
});

test('another project, another schema, no session and no audio are refused by name', () => {
  assert.deepEqual(checkProposals(file(), 'p2'), ['project is not this project']);
  assert.deepEqual(checkProposals(file({ schema: 'glossy-xr/proposals/1' }), 'p1'), ['schema must be glossy-xr/proposals/0']);
  assert.deepEqual(checkProposals(without(file(), 'session'), 'p1'), ['session is missing']);
  assert.deepEqual(checkProposals(without(file(), 'audio'), 'p1'), ['audio.file is missing', 'audio.t0 is missing']);
  assert.deepEqual(checkProposals(file({ audio: { file: 's1-0.webm' } }), 'p1'), ['audio.t0 is missing']);
  assert.deepEqual(checkProposals(file({ audio: { t0: 0 } }), 'p1'), ['audio.file is missing']);
  assert.deepEqual(checkProposals(without(file(), 'remarks'), 'p1'), ['remarks must be a list']);
  assert.equal(checkProposals([], 'p1').length, 1);
});

test('audio may be a list of recordings, and each is checked by its place', () => {
  const part = { file: 's1-1.webm', t0: 9000 };
  assert.deepEqual(checkProposals(file({ audio: [{ file: 's1-0.webm', t0: 500 }, part] }), 'p1'), []);
  assert.deepEqual(checkProposals(file({ audio: [] }), 'p1'), ['audio must hold at least one recording']);
  assert.deepEqual(checkProposals(file({ audio: [part, { t0: 1 }] }), 'p1'), ['audio[1].file is missing']);
  assert.deepEqual(checkProposals(file({ audio: [{ file: 's1-0.webm', t0: '5' }, part] }), 'p1'), ['audio[0].t0 must be a number']);
});

for (const key of ['t0', 't1', 'text']) test(`a remark without ${key} is refused, and the fault names the remark and the field`, () => {
  assert.deepEqual(second(without(remark('r2'), key)), [`remark 2 (r2): ${key} is missing`]);
});
test('a remark without an id is refused by its place in the file', () => {
  assert.deepEqual(second(without(remark('r2'), 'id')), ['remark 2: id is missing']);
});
test('a remark without a proposal, a kind or a keep is refused', () => {
  assert.deepEqual(second(without(remark('r2'), 'proposal')), ['remark 2 (r2): proposal is missing']);
  for (const key of ['kind', 'keep']) assert.deepEqual(second({ ...remark('r2'), proposal: without(remark().proposal, key) }), [`remark 2 (r2): proposal.${key} is missing`]);
});
test('a kind that is not one of the five is refused', () => {
  assert.deepEqual(second(remark('r2', {}, { kind: 'question' })), ['remark 2 (r2): proposal.kind must be one of note, placement, aside, to_other, fragment']);
});
test('a value of the wrong type, a stretch that ends before it begins and an id used twice are refused', () => {
  assert.deepEqual(second(remark('r2', { t0: '1000' })), ['remark 2 (r2): t0 must be a number from 0 to 10000000000']);
  assert.deepEqual(second(remark('r2', { t1: 10 })), ['remark 2 (r2): t1 must not be before t0']);
  assert.deepEqual(second(remark('r2', {}, { keep: 'yes' })), ['remark 2 (r2): proposal.keep must be true or false']);
  assert.deepEqual(second(remark('r2', {}, { relation: 5 })), ['remark 2 (r2): proposal.relation must be text or null']);
  assert.deepEqual(second(remark('r2', { blind: 'yes' })), ['remark 2 (r2): blind must be true or false']);
  assert.deepEqual(second(remark('r1')), ['remark 2 (r1): id is used twice in this file']);
});

const spot = (on = 'lamp', at = [1, 0.5, -2]) => ({ on, at });
test('a file that says more closely what each remark is about has no faults', () => {
  const about = [
    { objects: ['lamp', 'table', 'rug'], main_told: true }, { objects: ['table', 'lamp'], main_told: false }, { points: [spot()] },
    { part: 'the upper half', points: [spot()], why: 'it says upper', guess: 'which side' }, { object: 'wall', absent: 'clock', points: [spot('wall')] },
    { object: 'wall', absent: 'long shelf', points: [spot('wall'), spot('floor', [0, 0, 0])] }, { object: 'wall', absent: 'clock' }, { carries_on: 'r0' },
    { objects: null, main_told: null, points: null, part: null, absent: null, why: null, guess: null, carries_on: null },
    { objects: Array.from({ length: 20 }, (_, i) => (i ? `t${i}` : 'lamp')), part: 'x'.repeat(200), absent: 'x'.repeat(200), why: 'x'.repeat(500), guess: 'x'.repeat(200), shape: 'a key of its own' },
  ];
  assert.deepEqual(checkProposals(file({}, about.map((p, i) => remark(`r${i}`, {}, p))), 'p1'), []);
});
for (const [what, proposal, fault] of [
  ['objects that is no list', { objects: 'lamp' }, 'proposal.objects must be a list of 2 to 20 object ids'],
  ['objects with one thing', { objects: ['lamp'] }, 'proposal.objects must be a list of 2 to 20 object ids'],
  ['objects with 21 things', { objects: Array.from({ length: 21 }, (_, i) => (i ? `t${i}` : 'lamp')) }, 'proposal.objects must be a list of 2 to 20 object ids'],
  ['objects with a number in it', { objects: ['lamp', 5] }, 'proposal.objects must be a list of 2 to 20 object ids'],
  ['an object that is not among the objects', { objects: ['table', 'rug'] }, 'proposal.object must be one of proposal.objects'],
  ['objects without an object', { object: null, objects: ['table', 'rug'] }, 'proposal.object must be one of proposal.objects'],
  ['main_told that is no yes or no', { objects: ['lamp', 'rug'], main_told: 'lamp' }, 'proposal.main_told must be true or false'],
  ['points that is no list', { points: spot() }, 'proposal.points must be a list of 1 or 2 points'],
  ['points without a point', { points: [] }, 'proposal.points must be a list of 1 or 2 points'],
  ['three points', { points: [spot(), spot(), spot()] }, 'proposal.points must be a list of 1 or 2 points'],
  ['a point that is nothing', { points: [spot(), null] }, 'proposal.points[1] must have an object id on and three numbers at'],
  ['a point on nothing', { points: [{ at: [1, 2, 3] }] }, 'proposal.points[0] must have an object id on and three numbers at'],
  ['a point without a place', { points: [{ on: 'lamp' }] }, 'proposal.points[0] must have an object id on and three numbers at'],
  ['a place of two numbers', { points: [spot('lamp', [1, 2])] }, 'proposal.points[0] must have an object id on and three numbers at'],
  ['a place with a text in it', { points: [spot('lamp', [1, 2, '3'])] }, 'proposal.points[0] must have an object id on and three numbers at'],
  ...[['part', 200], ['absent', 200], ['why', 500], ['guess', 200]].flatMap(([k, most]) => [
    [`${k} that is no text`, { [k]: 5 }, `proposal.${k} must be text of at most ${most} characters`],
    [`${k} that is too long`, { [k]: 'x'.repeat(most + 1) }, `proposal.${k} must be text of at most ${most} characters`],
  ]),
  ['a remark that carries on one the file does not have', { carries_on: 'r9' }, 'proposal.carries_on must be the id of a remark of this file'],
  ['carries_on that is no text', { carries_on: 1 }, 'proposal.carries_on must be the id of a remark of this file'],
]) test(`refused: ${what}`, () => assert.deepEqual(second(remark('r2', {}, proposal)), [`remark 2 (r2): ${fault}`]));

test('a words entry without a text w or a number t is refused by its place', () => {
  const good = { w: 'the', t: 1000 };
  assert.deepEqual(second(remark('r2', { words: [good, { ...good, t1: 1200 }] })), []);
  for (const bad of [null, 'the', { t: 1000 }, { w: 5, t: 1000 }, { w: 'the' }, { w: 'the', t: '1000' }]) assert.deepEqual(second(remark('r2', { words: [good, bad] })), ['remark 2 (r2): words[1] must have a text w and a number t']);
});
test('a file over a limit is refused, and one at the limit is not', () => {
  const many = (n) => Array.from({ length: n }, (_, i) => remark(`r${i}`));
  assert.deepEqual(checkProposals(file({}, many(5000)), 'p1'), []);
  assert.deepEqual(checkProposals(file({}, many(5001)), 'p1'), ['remarks must be at most 5000']);
  assert.deepEqual(checkProposals(file({ made_by: { note: 'x'.repeat(8 * 1024 - 11) } }), 'p1'), []);       // 11 characters of JSON around it
  assert.deepEqual(checkProposals(file({ made_by: { note: 'x'.repeat(8 * 1024 - 10) } }), 'p1'), ['made_by must be at most 8 KB as JSON']);
  const words = (n) => Array.from({ length: n }, () => ({ w: 'a', t: 1000 }));
  assert.deepEqual(second(remark('r2', { words: words(2000), text: 'x'.repeat(20000) })), []);
  assert.deepEqual(second(remark('r2', { words: words(2001) })), ['remark 2 (r2): words must be a list of at most 2000']);
  assert.deepEqual(second(remark('r2', { text: 'x'.repeat(20001) })), ['remark 2 (r2): text must be text of at most 20000 characters']);
});

test('what is copied into every row is small, and an id is a name that can be stored and addressed', () => {
  const part = (i) => ({ file: `s1-${i}.webm`, t0: i });
  const NAME = 'well-formed text of at most 200 characters';
  assert.deepEqual(checkProposals(file({ session: 'x'.repeat(200), audio: Array.from({ length: 100 }, (_, i) => part(i)) }), 'p1'), []);
  assert.deepEqual(checkProposals(file({ session: 'x'.repeat(201) }), 'p1'), [`session must be ${NAME}`]);
  assert.deepEqual(checkProposals(file({ audio: Array.from({ length: 101 }, (_, i) => part(i)) }), 'p1'), ['audio must hold at most 100 recordings']);
  assert.deepEqual(checkProposals(file({ audio: { file: 'x'.repeat(201), t0: 0 } }), 'p1'), [`audio.file must be a file name, ${NAME}`]);
  for (const id of ['\ud800', 'a\u0000b', '..', 'x'.repeat(201)]) assert.match(second(remark(id))[0], /id must be well-formed text/);
  assert.deepEqual(second(remark('lamp \u{1f4a1}/?#%')), []);
});
test('times are on the page clock, and a remark is at most ten minutes long', () => {
  assert.deepEqual(second(remark('r2', { t0: 0, t1: 600000 })), []);
  assert.deepEqual(second(remark('r2', { t0: 0, t1: 600001 })), ['remark 2 (r2): t1 must be at most 600000 ms after t0']);
  assert.deepEqual(second(remark('r2', { t0: -1 })), ['remark 2 (r2): t0 must be a number from 0 to 10000000000']);
  assert.deepEqual(second(remark('r2', { t1: 1e300 })), ['remark 2 (r2): t1 must be a number from 0 to 10000000000']);
});

test('an edit is refused for a target, an object, a kind or a time that cannot be stored', () => {
  const cur = { ...remark(), state: 'proposed', review: null };
  const bad = (body) => reviewOf(cur, body).error;
  assert.match(bad({ action: 'keep' }), /^action/);
  assert.match(bad({ action: 'edit' }), /^edit needs/);
  assert.match(bad({ action: 'edit', target: 'room' }), /^target/);
  assert.match(bad({ action: 'edit', target: 'object' }), /^object is required/);
  assert.match(bad({ action: 'edit', kind: 'question' }), /^kind/);
  assert.match(bad({ action: 'accept', seconds: -1 }), /^seconds/);
  assert.match(bad({ action: 'accept', by: 5 }), /^by/);
  assert.match(bad({ action: 'accept', opened_at: 'soon' }), /^opened_at/);
});

test('the median is the middle time, or the mean of the middle two, and null without times', () => {
  const p = (seconds) => ({ ...remark(), state: 'rejected', review: { seconds } });
  assert.equal(statsOf([p(9), p(1), p(4)]).medianSeconds, 4);
  assert.equal(statsOf([p(9), p(1), p(4), p(5), p(null)]).medianSeconds, 4.5);
  assert.equal(statsOf([p(null)]).medianSeconds, null);
});
