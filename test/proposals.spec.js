// Proposals: a file of remarks loaded into a project, reviewed through the API and on the review page, and read back.
// Every check reads what the server stored, what the page drew or what the player played. The remarks and object names
// are made up here, and the session recording is a tone made with ffmpeg.
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { API } from './helpers.js';
import { seedDense } from '../scripts/seed-dense.mjs';

const DATA = path.resolve('.test-data');
const FFMPEG = process.env.FFMPEG || 'ffmpeg', FFPROBE = process.env.FFPROBE || 'ffprobe';
const OBJECTS = ['chair', 'lamp', 'rug', 'shelf', 'table'].map((id, i) => ({ id, centre: [i, 0.5, 0], size: [0.4, 0.8, 0.4] }));

const newProject = async (request, name) => (await request.post(`${API}/api/projects`, { data: { name: `${name}-${Date.now()}` } })).json();
const remark = (id, t0, over = {}, proposal = {}) => ({
  id, t0, t1: t0 + 2000, text: `remark ${id} about the lamp`,
  proposal: { kind: 'note', keep: true, object: 'lamp', ranked: ['lamp', 'table', 'shelf'], confidence: 0.7, ...proposal }, ...over,
});
const fileOf = (project, remarks, over = {}) => ({
  schema: 'glossy-xr/proposals/0', created: '2026-12-01T10:00:00Z', project: project.id, session: 's1', audio: { file: 's1-0.webm', t0: 1000 },
  made_by: { pipeline: 'test-1' }, left_out: [{ from: 60000, to: null, reason: 'silence' }], objects: OBJECTS, remarks, ...over,
});
const url = (project, rest = '') => `${API}/api/projects/${project.id}/proposals${rest}`;
const load = (request, project, file) => request.post(url(project), { data: file });
const loadOk = async (request, project, file) => { const res = await load(request, project, file); expect(res.status(), await res.text()).toBe(201); return res.json(); };
const list = async (request, project, query = '') => (await request.get(url(project, query))).json();
const one = async (request, project, id) => (await list(request, project)).find((p) => p.id === id);
const labels = async (request, project) => (await (await request.get(url(project, '/labels'))).text()).trimEnd().split('\n').filter(Boolean).map((l) => JSON.parse(l));
/** Sends an action with the counter the proposal has now. */
const patch = async (request, project, id, body) => request.patch(url(project, `/${id}`), { data: { rev: (await one(request, project, decodeURIComponent(id)))?.rev, ...body } });
const review = async (request, project, id, body) => { const res = await patch(request, project, id, body); expect(res.status(), await res.text()).toBe(200); return res.json(); };

/** Posts a session recording in two pieces: silence with tones, each [Hz, from, to] in seconds. Written to a pipe, so like the browser's own it holds no length and no index. */
async function postRecording(request, project, { session = 's1', part = 0, t0 = 1000, tones = [[440, 5, 7]], length = 12 } = {}) {
  const sound = tones.map(([hz, from, to]) => `0.5*sin(2*PI*${hz}*t)*between(t,${from},${to})`).join('+');
  const webm = execFileSync(FFMPEG, ['-v', 'error', '-f', 'lavfi', '-i', `aevalsrc='${sound}':s=48000:d=${length}`, '-c:a', 'libopus', '-b:a', '48k', '-f', 'webm', 'pipe:1'], { maxBuffer: 1e8 });
  const half = webm.length >> 1;
  for (const [seq, body] of [webm.subarray(0, half), webm.subarray(half)].entries()) {
    const res = await request.post(`${API}/api/projects/${project.id}/session-audio/${session}?part=${part}&seq=${seq}&t0=${t0}&mime=audio/webm`, { data: body, headers: { 'content-type': 'audio/webm' } });
    expect(res.status()).toBe(202);
  }
}

test('the server stores each remark as proposed, exactly as loaded, in time order', async ({ request }) => {
  const project = await newProject(request, 'load');
  const extra = { words: [{ w: 'remark', t: 9000, t1: 9300 }], moment: { t: 9100, word: 'this' }, head: { p: [0, 1.6, 0], q: [0, 0, 0, 1] }, live_notes: ['n1'] };
  const file = fileOf(project, [remark('b', 9000, extra), remark('a', 3000, {}, { keep: false, kind: 'aside', object: null })]);
  expect(await loadOk(request, project, file)).toEqual({ added: 2, replaced: 0, kept: 0, removed: 0, strays: 0 });
  const got = await list(request, project);
  expect(got.map((p) => p.id)).toEqual(['a', 'b']);                       // by t0, not by place in the file
  expect(got.map((p) => p.state)).toEqual(['proposed', 'proposed']);
  expect(got.map((p) => p.review)).toEqual([null, null]);
  expect(got[1]).toMatchObject(file.remarks[0]);
  expect(got[0]).toMatchObject(file.remarks[1]);
  expect(got[1]).toMatchObject({ session: 's1', project: project.id, audio: file.audio, madeBy: file.made_by, clip: null });
  expect(await list(request, project, '/files')).toMatchObject([{ session: 's1', objects: OBJECTS, leftOut: file.left_out, madeBy: file.made_by }]);
});

test('the server refuses a bad file whole: the good remark before the bad one is not stored', async ({ request }) => {
  const project = await newProject(request, 'refuse');
  const res = await load(request, project, fileOf(project, [remark('a', 1000), remark('b', 2000, {}, { kind: 'question' })]));
  expect(res.status()).toBe(400);
  expect((await res.json()).error).toContain('remark 2 (b): proposal.kind');
  expect((await load(request, project, fileOf({ id: 'other' }, [remark('a', 1000)]))).status()).toBe(400);
  expect(await list(request, project)).toEqual([]);
  // an id that another session of the project uses: the second file is refused, the first stays as it was
  await loadOk(request, project, fileOf(project, [remark('a', 1000)]));
  const clash = await load(request, project, fileOf(project, [remark('c', 500), remark('a', 9000)], { session: 's2' }));
  expect(clash.status()).toBe(409);
  expect((await clash.json()).error).toContain('remark a');
  expect((await list(request, project)).map((p) => [p.id, p.session, p.t0])).toEqual([['a', 's1', 1000]]);
});

test('a file loaded again replaces what is not reviewed and leaves what is', async ({ request }) => {
  const project = await newProject(request, 'again');
  const first = fileOf(project, [remark('a', 1000), remark('b', 4000)]);
  await loadOk(request, project, first);
  await loadOk(request, project, first);
  expect(await list(request, project)).toHaveLength(2);
  const reviewed = await review(request, project, 'a', { action: 'edit', target: 'object', object: 'table' });
  const changed = fileOf(project, [remark('a', 1500, { text: 'new words a' }, { object: 'rug' }), remark('b', 4500, { text: 'new words b' }, { object: 'rug' })], { made_by: { pipeline: 'test-2' } });
  expect(await loadOk(request, project, changed)).toEqual({ added: 0, replaced: 1, kept: 1, removed: 0, strays: 0 });
  const [a, b] = await list(request, project);
  expect(a).toEqual(reviewed);                                            // content, review and maker of the reviewed one are untouched
  expect(a).toMatchObject({ ...first.remarks[0], state: 'edited', madeBy: { pipeline: 'test-1' } });
  expect(b).toMatchObject({ ...changed.remarks[1], state: 'proposed', review: null, madeBy: { pipeline: 'test-2' } });
});

test('a file is its session\'s whole set: what it no longer holds goes, unless it was reviewed', async ({ request }) => {
  const project = await newProject(request, 'set');
  await loadOk(request, project, fileOf(project, [remark('z', 1000)], { session: 's2' }));
  await loadOk(request, project, fileOf(project, [remark('a', 1000), remark('b', 2000), remark('c', 3000)], { made_by: { cut: 'first' } }));
  const reviewed = await review(request, project, 'b', { action: 'edit', target: 'object', object: 'table' });
  expect(reviewed.inFile).toBe(true);
  const next = fileOf(project, [remark('c', 3500), remark('d', 5000)], { made_by: { cut: 'second' } });
  expect(await loadOk(request, project, next)).toEqual({ added: 1, replaced: 1, kept: 0, removed: 1, strays: 1 });
  let got = await list(request, project, '?session=s1');
  expect(got.map((p) => [p.id, p.state, p.inFile])).toEqual([['b', 'edited', false], ['c', 'proposed', true], ['d', 'proposed', true]]);
  expect(got[0]).toEqual({ ...reviewed, inFile: false });
  expect(await labels(request, project)).toMatchObject([{ remark: 'b', action: 'edited', object: 'table', cut: 'first' }]);    // the cut it was loaded from
  expect((await list(request, project, '?session=s2')).map((p) => p.id)).toEqual(['z']);        // another session's set is its own
  // a file that holds it again takes it back, still reviewed; reopened and left out, it goes
  expect(await loadOk(request, project, fileOf(project, [remark('b', 2000)]))).toEqual({ added: 0, replaced: 0, kept: 1, removed: 2, strays: 0 });
  expect(await one(request, project, 'b')).toEqual(reviewed);
  await loadOk(request, project, next);
  await review(request, project, 'b', { action: 'reopen' });
  expect((await loadOk(request, project, next)).removed).toBe(1);
  got = await list(request, project, '?session=s1');
  expect(got.map((p) => p.id)).toEqual(['c', 'd']);
});

test('the list narrows by session and state, and sessions come in the order they began', async ({ request }) => {
  const project = await newProject(request, 'narrow');
  // session s1 began after s2 by the session log, and its page clock starts again from zero
  for (const [session, at] of [['s1', '2026-12-01T12:00:00Z'], ['s2', '2026-12-01T09:00:00Z']]) await request.post(`${API}/api/projects/${project.id}/events`, { data: { session, events: [{ t: 0, at, kind: 'session:start' }] } });
  await loadOk(request, project, fileOf(project, [remark('a', 1000), remark('b', 5000)]));
  await loadOk(request, project, fileOf(project, [remark('c', 3000), remark('d', 9000)], { session: 's2' }));
  await review(request, project, 'a', { action: 'accept' });
  await review(request, project, 'd', { action: 'reject' });
  const ids = async (query) => (await list(request, project, query)).map((p) => p.id);
  expect(await ids('')).toEqual(['c', 'd', 'a', 'b']);
  expect(await ids('?session=s2')).toEqual(['c', 'd']);
  expect(await ids('?state=proposed')).toEqual(['c', 'b']);
  expect(await ids('?session=s1&state=accepted')).toEqual(['a']);
});

test('each action stores its state and review, reopen clears it, and the loaded content never changes', async ({ request }) => {
  const project = await newProject(request, 'actions');
  const file = fileOf(project, [remark('a', 1000), remark('b', 2000, {}, { object: null })]);
  await loadOk(request, project, file);
  const stored = async (id = 'a') => { const p = await one(request, project, id); expect(p).toMatchObject(file.remarks.find((r) => r.id === id)); return p; };
  const before = Date.now();

  await review(request, project, 'a', { action: 'accept', by: ' Tester ', seconds: 4.5, opened_at: '2026-12-02T08:00:00Z' });
  let p = await stored();
  expect(p.state).toBe('accepted');
  expect(p.review).toEqual({ target: 'object', object: 'lamp', text: 'remark a about the lamp', kind: 'note', keep: true, asset: null, relation: null, at: p.review.at, openedAt: '2026-12-02T08:00:00.000Z', by: 'Tester', seconds: 4.5, shownFirst: 'proposal', order: null });
  expect(Date.parse(p.review.at)).toBeGreaterThanOrEqual(before - 1000);
  expect(Date.parse(p.review.at)).toBeLessThanOrEqual(Date.now() + 1000);
  await review(request, project, 'b', { action: 'accept' });
  expect((await stored('b')).review).toMatchObject({ target: 'none', object: null, by: null, seconds: null, openedAt: null });

  await review(request, project, 'a', { action: 'reopen' });
  p = await stored();
  expect([p.state, p.review]).toEqual(['proposed', null]);

  await review(request, project, 'a', { action: 'edit', target: 'object', object: 'table' });
  expect((await stored()).review).toMatchObject({ target: 'object', object: 'table', text: 'remark a about the lamp', kind: 'note', keep: true });
  await review(request, project, 'a', { action: 'edit', text: 'other words', kind: 'placement', keep: false });     // the object of the first edit stays
  p = await stored();
  expect(p.state).toBe('edited');
  expect(p.review).toMatchObject({ target: 'object', object: 'table', text: 'other words', kind: 'placement', keep: false });
  for (const target of ['none', 'region', 'absent', 'tool-talk']) {
    await review(request, project, 'a', { action: 'edit', target, object: 'rug' });                                // the object is cleared for a target that is not one
    expect((await stored()).review).toMatchObject({ target, object: null });
  }
  await review(request, project, 'a', { action: 'edit', object: 'rug' });
  expect((await stored()).review).toMatchObject({ target: 'object', object: 'rug' });
  await review(request, project, 'a', { action: 'edit', object: null });
  expect((await stored()).review).toMatchObject({ target: 'none', object: null });

  const kept = await stored();
  for (const bad of [{ action: 'edit', target: 'object' }, { action: 'edit', kind: 'question' }, { action: 'approve' }]) expect((await patch(request, project, 'a', bad)).status()).toBe(400);
  expect(await stored()).toEqual(kept);                                                                           // a refused action stores nothing
  expect((await patch(request, project, 'zz', { action: 'accept' })).status()).toBe(404);

  await review(request, project, 'a', { action: 'reject', seconds: 2 });
  p = await stored();
  expect(p.state).toBe('rejected');
  expect(p.review).toEqual({ target: null, object: null, kind: null, at: p.review.at, openedAt: null, by: null, seconds: 2, shownFirst: 'proposal', order: null });
});

test('a delete with a reason stores the kind and the target, one without stores neither, and the labels lines say so', async ({ request }) => {
  const project = await newProject(request, 'reasons');
  await loadOk(request, project, fileOf(project, 'abc'.split('').map((id, i) => remark(id, 1000 * i))));
  await review(request, project, 'a', { action: 'reject', kind: 'aside', target: 'tool-talk' });
  await review(request, project, 'b', { action: 'reject' });
  await review(request, project, 'c', { action: 'reject', kind: 'note', target: 'object' });
  expect((await patch(request, project, 'b', { action: 'reject', kind: 'question' })).status()).toBe(400);
  expect((await patch(request, project, 'b', { action: 'reject', target: 'room' })).status()).toBe(400);
  // an object target needs an object: sent, or proposed
  await loadOk(request, project, fileOf(project, [remark('d', 4000, {}, { object: null })]));
  expect((await patch(request, project, 'd', { action: 'reject', kind: 'note', target: 'object' })).status()).toBe(400);
  expect(await one(request, project, 'd')).toMatchObject({ state: 'proposed', review: null });
  await review(request, project, 'd', { action: 'reject', kind: 'note', target: 'object', object: 'rug' });
  const [a, b, c, d] = await list(request, project);
  expect(d.review).toMatchObject({ target: 'object', object: 'rug' });
  expect([a.state, b.state, c.state]).toEqual(['rejected', 'rejected', 'rejected']);
  expect(a.review).toMatchObject({ kind: 'aside', target: 'tool-talk', object: null });
  expect(b.review).toMatchObject({ kind: null, target: null, object: null });
  expect(c.review).toMatchObject({ kind: 'note', target: 'object', object: 'lamp' });       // the object is the proposed one
  expect(await labels(request, project)).toMatchObject([
    { remark: 'a', action: 'deleted', keep: false, kind: 'aside', target: 'tool-talk', object: null, text: null, text_changed: false },
    { remark: 'b', action: 'deleted', keep: false, kind: null, target: null, object: null },
    { remark: 'c', action: 'deleted', keep: false, kind: 'note', target: 'object', object: 'lamp' },
    { remark: 'd', action: 'deleted', keep: false, target: 'object', object: 'rug' },
  ]);
});

test('words that only differ in line breaks or outer spaces are not labelled as a correction', async ({ request }) => {
  const project = await newProject(request, 'plain');
  await loadOk(request, project, fileOf(project, [remark('a', 1000, { text: ' the lamp\r\nis broken ' }), remark('b', 2000, { text: ' the lamp\r\nis broken ' })]));
  await review(request, project, 'a', { action: 'edit', kind: 'aside', text: 'the lamp\nis broken' });
  await review(request, project, 'b', { action: 'edit', text: 'the lamp\nwas broken ' });
  expect((await one(request, project, 'a')).review).toMatchObject({ kind: 'aside', text: ' the lamp\r\nis broken ' });
  expect(await labels(request, project)).toMatchObject([{ remark: 'a', kind: 'aside', text: null, text_changed: false }, { remark: 'b', text: 'the lamp\nwas broken', text_changed: true }]);
});

test('a review with an old counter is refused with the present record, and stores nothing', async ({ request }) => {
  const project = await newProject(request, 'counter');
  const file = fileOf(project, [remark('a', 1000)]);
  const patch = (body) => request.patch(url(project, '/a'), { data: body });
  const rev = async () => (await one(request, project, 'a')).rev;
  await loadOk(request, project, file);
  const loaded = await rev();
  await loadOk(request, project, fileOf(project, [remark('a', 1000, { text: 'new words' })]));
  expect(await rev()).toBe(loaded + 1);
  const res = await patch({ action: 'accept', rev: loaded });
  expect(res.status()).toBe(409);
  const now = await one(request, project, 'a');
  expect((await res.json()).current).toEqual(now);
  expect(now).toMatchObject({ state: 'proposed', review: null, text: 'new words' });
  expect((await patch({ action: 'accept', rev: loaded + 1 })).status()).toBe(200);
  expect(await rev()).toBe(loaded + 2);
  expect((await patch({ action: 'reject', rev: loaded + 1 })).status()).toBe(409);
  expect((await one(request, project, 'a')).state).toBe('accepted');
  expect((await patch({ action: 'reopen', rev: loaded + 2 })).status()).toBe(200);
  expect(await rev()).toBe(loaded + 3);
});

test('every action needs the counter, and without it nothing is stored', async ({ request }) => {
  const project = await newProject(request, 'no-counter');
  await loadOk(request, project, fileOf(project, [remark('a', 1000), remark('b', 2000)]));
  await review(request, project, 'b', { action: 'accept' });
  const before = await list(request, project);
  for (const [id, body] of [['a', { action: 'accept' }], ['a', { action: 'edit', kind: 'aside' }], ['a', { action: 'reject' }], ['b', { action: 'reopen' }], ['a', { action: 'accept', rev: null }], ['a', { action: 'accept', rev: String(before[0].rev) }]]) {
    const res = await request.patch(url(project, `/${id}`), { data: body });
    expect(res.status()).toBe(400);
    expect((await res.json()).error).toContain('rev is missing');
  }
  expect(await list(request, project)).toEqual(before);
});

test('a file over a limit is refused and stores nothing', async ({ request }) => {
  const project = await newProject(request, 'limits');
  const refused = async (file, status, says) => {
    const res = await load(request, project, file);
    expect(res.status()).toBe(status);
    expect((await res.json()).error).toContain(says);
    expect(await list(request, project)).toEqual([]);
    expect(await list(request, project, '/files')).toEqual([]);
  };
  await refused(fileOf(project, [remark('a', 1000)], { made_by: { note: 'x'.repeat(8192) } }), 400, 'made_by');
  await refused(fileOf(project, Array.from({ length: 5001 }, (_, i) => remark(`r${i}`, i))), 400, 'remarks');
  await refused(fileOf(project, [remark('a', 1000), remark('b', 2000, { words: Array.from({ length: 2001 }, () => ({ w: 'a', t: 2000 })) })]), 400, 'remark 2 (b): words');
  await refused(fileOf(project, [remark('a', 1000), remark('b', 2000, { text: 'x'.repeat(20001) })]), 400, 'remark 2 (b): text');
  await refused(fileOf(project, [remark('a', 1000)], { note: 'x'.repeat(8 * 1024 * 1024) }), 413, 'too large');
  // values that would be copied into the row of every remark
  await refused(fileOf(project, [remark('a', 1000)], { audio: Array.from({ length: 4000 }, (_, i) => ({ file: `s1-${i}.webm`, t0: i })) }), 400, 'audio');
  await refused(fileOf(project, [remark('a', 1000)], { session: 'x'.repeat(100000) }), 400, 'session');
  await refused(fileOf(project, [remark('a', 1000), remark('b', 2000, { t1: 1e300 })]), 400, 'remark 2 (b): t1');
  await refused(fileOf(project, [remark('a', 1000), remark('\ud800', 2000)]), 400, 'id');
  await loadOk(request, project, fileOf(project, [remark('a', 1000)], { note: 'x'.repeat(7 * 1024 * 1024) }));       // under the limit of this route, over the one of the others
});

test('each remark keeps only its own recording, and an odd id breaks no route', async ({ request }) => {
  const project = await newProject(request, 'rows');
  const parts = [{ file: 's1-0.webm', t0: 0, note: 'x'.repeat(5000) }, { file: 's1-1.webm', t0: 5000 }];
  const odd = 'lamp \u{1f4a1}/?#%';
  await loadOk(request, project, fileOf(project, [remark('a', 1000), remark(odd, 6000)], { audio: parts }));
  const bare = parts.map(({ file, t0 }) => ({ file, t0 }));
  expect((await list(request, project)).map((p) => [p.id, p.audio])).toEqual([['a', bare[0]], [odd, bare[1]]]);
  expect((await list(request, project, '/files'))[0].audio).toEqual(bare);    // the whole list is stored once, for the session
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path.join(DATA, 'glossy.db'), { readOnly: true });
  const rows = db.prepare('SELECT audio FROM proposals WHERE project_id = ? ORDER BY t0').all(project.id).map((r) => r.audio);
  db.close();
  expect(rows).toEqual(bare.map((p) => JSON.stringify(p)));
  await review(request, project, encodeURIComponent(odd), { action: 'accept' });
  const exported = await (await request.get(`${API}/api/projects/${project.id}/export`)).json();
  expect(exported.proposals.map((p) => [p.id, p.state])).toEqual([['a', 'proposed'], [odd, 'accepted']]);
  const res = await patch(request, project, 'a', { action: 'accept', by: { name: 'x' } });
  expect(res.status()).toBe(400);
  expect(await one(request, project, 'a')).toMatchObject({ state: 'proposed', review: null });
});

test('the item and the where of a placement are reviewed, and the labels lines say which changed', async ({ request }) => {
  const project = await newProject(request, 'placements');
  const placing = { kind: 'placement', object: 'shelf', asset: 'the small lamp', relation: 'above' };
  await loadOk(request, project, fileOf(project, 'abcdef'.split('').map((id, i) => remark(id, 1000 * i, {}, placing))));
  await review(request, project, 'a', { action: 'accept' });
  await review(request, project, 'b', { action: 'edit', relation: 'below' });
  await review(request, project, 'c', { action: 'edit', asset: ' the small lamp ', relation: null });     // outer spaces are not a correction
  await review(request, project, 'd', { action: 'edit', kind: 'note' });
  await review(request, project, 'e', { action: 'reject', kind: 'placement', target: 'object' });
  await review(request, project, 'f', { action: 'edit', kind: 'note' });
  await review(request, project, 'f', { action: 'edit', kind: 'placement' });                             // a placement again, with what was proposed
  expect((await patch(request, project, 'a', { action: 'edit', asset: 5 })).status()).toBe(400);
  const got = Object.fromEntries((await list(request, project)).map((p) => [p.id, p]));
  expect(got.b.state).toBe('edited');
  expect(got.b.review).toMatchObject({ kind: 'placement', object: 'shelf', asset: 'the small lamp', relation: 'below' });
  expect(got.b.proposal).toMatchObject(placing);
  expect(got.d.review).toMatchObject({ kind: 'note', asset: null, relation: null });
  expect((await labels(request, project)).map((l) => [l.remark, l.asset, l.relation, l.asset_changed, l.relation_changed])).toEqual([
    ['a', 'the small lamp', 'above', false, false], ['b', 'the small lamp', 'below', false, true], ['c', 'the small lamp', null, false, true],
    ['d', null, null, false, false], ['e', null, null, false, false], ['f', 'the small lamp', 'above', false, false],
  ]);
  expect(await list(request, project, '/stats')).toMatchObject({ acceptedAsProposed: 1 });
});

test('a blind answer is compared with the proposal, and only the first one can be blind', async ({ request }) => {
  const project = await newProject(request, 'blind');
  const blind = { blind: true };
  await loadOk(request, project, fileOf(project, ['a', 'b', 'c', 'd', 'e', 'g'].map((id, i) => remark(id, 1000 * i, blind)).concat(remark('f', 9000), remark('k', 10000, blind, { keep: false, kind: 'aside', object: null }))));
  const answer = { action: 'edit', target: 'object', object: 'lamp', kind: 'note', keep: true, shown_first: 'blind' };
  for (const missing of ['target', 'kind', 'keep']) expect((await patch(request, project, 'a', { ...answer, [missing]: undefined })).status()).toBe(400);   // nothing is filled in from the proposal
  await review(request, project, 'a', answer);
  await review(request, project, 'b', { ...answer, object: 'table' });
  await review(request, project, 'c', { ...answer, kind: 'aside', keep: false });
  await review(request, project, 'd', { action: 'reject', shown_first: 'blind', kind: 'fragment', target: 'none' });
  await review(request, project, 'e', { action: 'accept', shown_first: 'blind' });       // an accept agrees with a proposal, so it saw one
  await review(request, project, 'f', { ...answer, object: 'table' });                   // not a blind remark
  await review(request, project, 'g', { ...answer, kind: 'placement', object: 'rug' });
  await review(request, project, 'k', { ...answer, target: 'none', object: null, kind: 'aside', keep: false });
  const got = async () => Object.fromEntries((await labels(request, project)).map((l) => [l.remark, l]));
  let l = await got();
  expect(Object.values(l).map((x) => [x.remark, x.action, x.shown_first])).toEqual([
    ['a', 'accepted', 'blind'], ['b', 'edited', 'blind'], ['c', 'deleted', 'blind'], ['d', 'deleted', 'blind'], ['e', 'accepted', 'proposal'], ['g', 'edited', 'blind'], ['f', 'edited', 'proposal'], ['k', 'accepted', 'blind'],
  ]);
  expect(l.b).toMatchObject({ target: 'object', object: 'table', kind: 'note', keep: true });
  expect(l.c).toMatchObject({ target: 'object', object: 'lamp', kind: 'aside', keep: false });
  expect(l.d).toMatchObject({ target: 'none', kind: 'fragment', keep: false });
  expect(l.k).toMatchObject({ target: 'none', object: null, kind: 'aside', keep: false });
  expect((await one(request, project, 'b')).state).toBe('edited');
  expect((await one(request, project, 'c')).state).toBe('rejected');

  await review(request, project, 'a', { action: 'reopen' });
  await review(request, project, 'a', { ...answer, object: 'table' });
  await review(request, project, 'b', { ...answer, object: 'rug' });                     // changed without a reopen: the proposal was seen all the same
  const [a, b] = await list(request, project);
  expect([a.review.shownFirst, a.state, b.review.shownFirst]).toEqual(['proposal', 'edited', 'proposal']);
});

test('a blind delete holds only what was given, never what was proposed', async ({ request }) => {
  const project = await newProject(request, 'blind-delete');
  await loadOk(request, project, fileOf(project, ['a', 'b', 'c'].map((id, i) => remark(id, 1000 * i, { blind: true }))));
  const refused = await patch(request, project, 'a', { action: 'reject', kind: 'note', target: 'object', shown_first: 'blind' });
  expect(refused.status()).toBe(400);
  expect(await one(request, project, 'a')).toMatchObject({ state: 'proposed', review: null, revealed: false });
  await review(request, project, 'a', { action: 'reject', kind: 'note', target: 'object', object: 'rug', shown_first: 'blind' });
  await review(request, project, 'b', { action: 'reject', shown_first: 'blind' });
  await review(request, project, 'c', { action: 'reject', kind: 'note', target: 'object' });     // not sent as blind, so the proposal was seen
  expect((await labels(request, project)).map((l) => [l.remark, l.kind, l.target, l.object, l.shown_first])).toEqual([
    ['a', 'note', 'object', 'rug', 'blind'], ['b', null, null, null, 'blind'], ['c', 'note', 'object', 'lamp', 'proposal'],
  ]);
});

test('an object is stored in the spelling of the file, or as typed when the file has no such object', async ({ request }) => {
  const project = await newProject(request, 'spelling');
  const blind = { blind: true };
  await loadOk(request, project, fileOf(project, [remark('a', 1000, blind), remark('b', 2000, blind), remark('c', 3000), remark('d', 4000), remark('e', 5000, blind, { object: ' lamp ' }), remark('f', 6000)]));
  const answer = { action: 'edit', target: 'object', kind: 'note', keep: true, shown_first: 'blind' };
  await review(request, project, 'a', { ...answer, object: ' Lamp ' });
  await review(request, project, 'b', { ...answer, object: 'TABLE' });
  await review(request, project, 'c', { action: 'edit', object: ' Desk Lamp ' });
  await review(request, project, 'd', { action: 'reject', target: 'object', object: 'RUG ' });
  await review(request, project, 'e', { ...answer, object: 'LAMP' });                    // proposed with spaces around it
  await review(request, project, 'f', { action: 'edit', kind: 'aside', target: 'object', object: 'Lamp' });
  expect((await labels(request, project)).map((l) => [l.remark, l.action, l.object])).toEqual([
    ['a', 'accepted', 'lamp'], ['b', 'edited', 'table'], ['c', 'edited', 'Desk Lamp'], ['d', 'deleted', 'rug'], ['e', 'accepted', 'lamp'], ['f', 'edited', 'lamp'],
  ]);
  expect(await list(request, project, '/stats')).toMatchObject({ objectChanged: 2 });    // b and c
});

test('the first blind answer is kept for good, and the labels line is always that answer', async ({ request }) => {
  const project = await newProject(request, 'kept');
  const blind = { blind: true }, file = fileOf(project, [remark('a', 1000, blind), remark('b', 2000, blind), remark('c', 3000)], { made_by: { cut: 'first' } });
  await loadOk(request, project, file);
  const answer = { action: 'edit', target: 'object', object: 'rug', kind: 'note', keep: true, shown_first: 'blind', order: 'blind-first', by: 'Tester', seconds: 9 };
  const first = (await review(request, project, 'a', answer)).review;
  const kept = async () => { const p = await one(request, project, 'a'); expect(p.blindReview).toEqual(first); return p; };
  const line = async () => (await labels(request, project)).find((l) => l.remark === 'a');
  await kept();
  const before = await line();
  expect(before).toMatchObject({ action: 'edited', object: 'rug', shown_first: 'blind', order: 'blind-first', decided_at: first.at, seconds: 9, reviewer: 'Tester', later: null });

  await review(request, project, 'a', { action: 'reopen' });
  expect(await kept()).toMatchObject({ state: 'proposed', review: null });
  expect(await line()).toEqual(before);
  // a load neither replaces nor removes what has a kept answer
  await loadOk(request, project, fileOf(project, [remark('a', 1500, { ...blind, text: 'new words' }, { object: 'shelf' }), remark('b', 2000, blind), remark('c', 3000)], { made_by: { cut: 'second' } }));
  expect(await kept()).toMatchObject({ ...file.remarks[0], inFile: true });
  expect((await loadOk(request, project, fileOf(project, [remark('b', 2000, blind), remark('c', 3000)]))).strays).toBe(1);
  expect((await kept()).inFile).toBe(false);
  expect(await line()).toEqual(before);

  const again = (await review(request, project, 'a', { ...answer, object: 'table', text: 'other words', by: 'Second' })).review;
  expect((await kept()).review).toEqual(again);
  const later = { action: 'edited', target: 'object', object: 'table', kind: 'note', keep: true, text: 'other words', asset: null, relation: null, decided_at: again.at, reviewer: 'Second' };
  expect(await line()).toEqual({ ...before, later });
  await review(request, project, 'a', { action: 'reject' });
  expect(await line()).toEqual({ ...before, later: { ...(await line()).later, action: 'deleted', object: null, kind: null, keep: false, text: null } });
  await review(request, project, 'a', { action: 'edit', target: 'object', object: 'rug', kind: 'note', keep: true });     // the same as the blind answer
  expect(await line()).toEqual(before);
  await kept();

  // a blind delete is kept too, and a remark that was not blind keeps none
  await review(request, project, 'b', { action: 'reject', shown_first: 'blind' });
  await review(request, project, 'b', { action: 'accept' });
  await review(request, project, 'c', { action: 'accept' });
  expect((await one(request, project, 'c')).blindReview).toBeNull();
  expect((await labels(request, project)).slice(1)).toMatchObject([
    { remark: 'b', action: 'deleted', keep: false, shown_first: 'blind', later: { action: 'accepted', object: 'lamp' } }, { remark: 'c', action: 'accepted', shown_first: 'proposal', later: null },
  ]);
});

test('stats count the states, the accepted, the changed objects and the median time', async ({ request }) => {
  const project = await newProject(request, 'stats');
  await loadOk(request, project, fileOf(project, 'abcdef'.split('').map((id, i) => remark(id, 1000 * i))));
  expect(await list(request, project, '/stats')).toEqual({ total: 6, states: { proposed: 6, accepted: 0, edited: 0, rejected: 0 }, acceptedAsProposed: 0, objectChanged: 0, medianSeconds: null });
  await review(request, project, 'a', { action: 'accept', seconds: 2 });
  await review(request, project, 'b', { action: 'edit', target: 'object', object: 'table', seconds: 10 });
  await review(request, project, 'c', { action: 'edit', text: 'other words', seconds: 30 });       // the object stays
  await review(request, project, 'd', { action: 'edit', target: 'none', seconds: 4 });
  await review(request, project, 'e', { action: 'reject' });
  expect(await list(request, project, '/stats')).toEqual({ total: 6, states: { proposed: 1, accepted: 1, edited: 3, rejected: 1 }, acceptedAsProposed: 1, objectChanged: 2, medianSeconds: 7 });
});

test('the labels route gives one line for each reviewed remark, and the export carries the list', async ({ request }) => {
  const project = await newProject(request, 'labels');
  await loadOk(request, project, fileOf(project, 'abcde'.split('').map((id, i) => remark(id, 1000 * i)), { made_by: { cut: 'cut-1' } }));
  await loadOk(request, project, fileOf(project, [remark('n', 1000, {}, { object: null })], { session: 's2' }));      // no made_by.cut, and no object
  await review(request, project, 'n', { action: 'accept' });
  await review(request, project, 'a', { action: 'accept', by: 'Tester', seconds: 14, opened_at: '2026-12-02T08:00:00Z' });
  await review(request, project, 'b', { action: 'edit', target: 'region', text: 'other words' });
  await review(request, project, 'c', { action: 'reject' });
  await review(request, project, 'd', { action: 'accept' });
  await review(request, project, 'd', { action: 'reopen' });
  const res = await request.get(url(project, '/labels'));
  expect(res.headers()['content-type']).toContain('application/x-ndjson');
  const body = await res.text();
  expect(body.endsWith('\n')).toBe(true);
  const lines = body.trimEnd().split('\n').map((l) => JSON.parse(l));
  const at = Object.fromEntries((await list(request, project)).map((p) => [p.id, p.review?.at]));
  const none = { session: 's1', text: null, text_changed: false, asset: null, relation: null, asset_changed: false, relation_changed: false, shown_first: 'proposal', opened_at: null, seconds: null, reviewer: null, cut: 'cut-1', order: null, later: null };
  expect(lines).toEqual([
    { ...none, remark: 'a', action: 'accepted', target: 'object', object: 'lamp', kind: 'note', keep: true, opened_at: '2026-12-02T08:00:00.000Z', decided_at: at.a, seconds: 14, reviewer: 'Tester' },
    { ...none, remark: 'b', action: 'edited', target: 'region', object: null, kind: 'note', keep: true, text: 'other words', text_changed: true, decided_at: at.b },
    { ...none, remark: 'c', action: 'deleted', target: null, object: null, kind: null, keep: false, decided_at: at.c },
    { ...none, remark: 'n', session: 's2', action: 'accepted', target: 'none', object: null, kind: 'note', keep: true, decided_at: at.n, cut: null },
  ]);

  const exported = await (await request.get(`${API}/api/projects/${project.id}/export`)).json();
  expect(exported.proposals).toHaveLength(6);
  expect(exported.proposals).toEqual(await list(request, project));
  expect(Object.keys(exported).sort()).toEqual(['contributions', 'exportedAt', 'project', 'proposals', 'schema']);
  expect(exported.schema).toBe('glossy-xr/project/0.5');
});

test('the audio of a proposal is its stretch of the session recording, and goes with the project', async ({ request }, testInfo) => {
  const project = await newProject(request, 'audio');
  await postRecording(request, project);
  // the recording began at page time 1000, so its tone (5 s to 7 s) is at 6000 to 8000 on the page clock
  await loadOk(request, project, fileOf(project, [remark('early', 1100), remark('tone', 6000), remark('after', 60000)]));
  await loadOk(request, project, fileOf(project, [remark('lost', 6000)], { session: 's2', audio: { file: 's2-0.webm', t0: 0 } }));
  const fetchClip = async (id) => {
    const res = await request.get(url(project, `/${id}/audio`));
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toContain('audio/mp4');
    const file = testInfo.outputPath(`${id}.m4a`);
    fs.writeFileSync(file, await res.body());
    return file;
  };
  const seconds = (file) => Number(execFileSync(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]).toString());
  // loudness of a stretch of the cut, as a root mean square of its samples
  const loud = (file, from, to) => { const b = execFileSync(FFMPEG, ['-v', 'error', '-ss', String(from), '-i', file, '-t', String(to - from), '-ac', '1', '-ar', '8000', '-f', 'f32le', 'pipe:1']); const s = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + (b.length & ~3))); return Math.sqrt(s.reduce((n, x) => n + x * x, 0) / s.length); };
  const tone = await fetchClip('tone');
  expect(Math.abs(seconds(tone) - 3)).toBeLessThan(0.1);                  // two seconds and half a second on either side
  expect(loud(tone, 0.05, 0.4)).toBeLessThan(0.02);
  expect(loud(tone, 0.6, 2.4)).toBeGreaterThan(0.2);
  expect(loud(tone, 2.6, 2.95)).toBeLessThan(0.02);
  expect(Math.abs(seconds(await fetchClip('early')) - 2.6)).toBeLessThan(0.1);   // the recording has only 0.1 s before this one
  expect((await request.get(url(project, '/lost/audio'))).status()).toBe(404);
  expect((await request.get(url(project, '/after/audio'))).status()).toBe(404);  // the recording ends long before it
  const clips = Object.fromEntries((await list(request, project)).map((p) => [p.id, p.clip]));
  expect(clips.tone).toEqual({ url: `/api/projects/${project.id}/proposals/tone/audio`, t0: 5500 });
  expect(clips.early).not.toBeNull();
  expect(clips.lost).toBeNull();
  expect(clips.after).toBeNull();

  // the cut is kept on disk and used again
  const dir = path.join(DATA, 'proposal-audio', project.id);
  const cuts = () => fs.readdirSync(dir).sort().map((f) => [f, fs.statSync(path.join(dir, f)).mtimeMs]);
  const first = cuts();
  expect(first).toHaveLength(2);
  await fetchClip('tone');
  expect(cuts()).toEqual(first);

  expect((await request.delete(`${API}/api/projects/${project.id}`)).status()).toBe(204);
  expect(fs.existsSync(dir)).toBe(false);
  expect((await request.get(url(project))).status()).toBe(404);
  const { DatabaseSync } = await import('node:sqlite');                   // no route reads the rows of a deleted project, so the test reads the tables
  const db = new DatabaseSync(path.join(DATA, 'glossy.db'), { readOnly: true });
  const rows = ['proposals', 'proposal_files'].map((t) => db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE project_id = ?`).get(project.id).n);
  db.close();
  expect(rows).toEqual([0, 0]);
});

test('a remark of a session in several parts is cut from the part it was spoken in', async ({ request }, testInfo) => {
  const project = await newProject(request, 'parts');
  // two recordings of 8 s, at 0 to 8 s and at 20 to 28 s of the page clock, each with its own tone 3 s in
  await postRecording(request, project, { part: 0, t0: 0, tones: [[440, 3, 5]], length: 8 });
  await postRecording(request, project, { part: 1, t0: 20000, tones: [[1320, 3, 5]], length: 8 });
  const audio = [{ file: 's1-1.webm', t0: 20000 }, { file: 's1-0.webm', t0: 0 }];           // the order in the file does not matter
  await loadOk(request, project, fileOf(project, [remark('a', 3000), remark('b', 23000), remark('gap', 12000)], { audio }));
  const clips = Object.fromEntries((await list(request, project)).map((p) => [p.id, p.clip?.t0 ?? null]));
  expect(clips).toEqual({ a: 2500, b: 22500, gap: null });                 // between the parts nothing was recorded
  // zero crossings of the middle of the cut give its frequency
  const pitch = async (id) => {
    const res = await request.get(url(project, `/${id}/audio`)), out = testInfo.outputPath(`${id}.m4a`);
    expect(res.status()).toBe(200);
    fs.writeFileSync(out, await res.body());
    const b = execFileSync(FFMPEG, ['-v', 'error', '-ss', '1', '-i', out, '-t', '1', '-ac', '1', '-ar', '16000', '-f', 's16le', 'pipe:1']), s = Array.from({ length: b.length >> 1 }, (_, i) => b.readInt16LE(2 * i));
    return s.filter((x, i) => i && x >= 0 && s[i - 1] < 0).length / (s.length / 16000);
  };
  expect(Math.abs((await pitch('a')) - 440)).toBeLessThan(10);
  expect(Math.abs((await pitch('b')) - 1320)).toBeLessThan(20);
  expect((await request.get(url(project, '/gap/audio'))).status()).toBe(404);
});

// ---- the review page --------------------------------------------------------------------------------------------

const card = (page, id) => page.locator(`.proposal[data-id="${id}"]`);
const selected = (page) => page.evaluate(() => window.__review.proposals.selectedId);
const pageErrors = [];
test.afterEach(() => { expect(pageErrors.splice(0)).toEqual([]); });       // any error a page threw fails the test it came from
async function openReview(page, project) {
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto(`/review.html?project=${project.id}`);
  await page.waitForFunction((id) => window.__review?.project?.id === id, project.id);
}
/** Waits until the server has a proposal in a state, and returns its record. */
async function stored(request, project, id, state) {
  await expect.poll(async () => (await one(request, project, id)).state).toBe(state);
  return one(request, project, id);
}

test('page: no list for a project without proposals; a load draws the cards, and a review elsewhere redraws one', async ({ page, request }) => {
  const project = await newProject(request, 'cards');
  await openReview(page, project);
  await expect(page.locator('#clips #empty')).toBeVisible();
  await expect(page.locator('#proposals')).toBeHidden();
  await expect(page.locator('#proposalBar')).toBeHidden();

  await postRecording(request, project);
  await loadOk(request, project, fileOf(project, [remark('b', 65000, { text: 'near <b>this</b>' }, { kind: 'placement', object: null, confidence: undefined }), remark('a', 6000)]));
  await expect(page.locator('#proposals')).toBeVisible();                 // the open page hears of the load
  await expect(page.locator('#clips')).toBeVisible();
  await expect(page.locator('.proposal')).toHaveCount(2);
  expect(await page.locator('.proposal').evaluateAll((els) => els.map((e) => e.dataset.id))).toEqual(['a', 'b']);
  const a = card(page, 'a'), b = card(page, 'b');
  await expect(a.locator('.time')).toHaveText('0:06');
  await expect(a.locator('.text')).toHaveText('remark a about the lamp');
  await expect(a.locator('.kind')).toHaveText('note');
  await expect(a.locator('.object')).toHaveText('lamp');
  await expect(a.locator('.confidence')).toHaveText('70%');
  await expect(b.locator('.time')).toHaveText('1:05');
  await expect(b.locator('.text')).toHaveText('near <b>this</b>');        // drawn as text, not as markup
  await expect(b.locator('.object')).toHaveText('no object');
  await expect(b.locator('.confidence')).toHaveCount(0);
  await expect(page.locator('#proposals .leftOut')).toHaveText('Not transcribed: 1:00 to the end (silence)');

  // the page's wording says nothing of who the person at it is: its text and tooltips, with a form open and with the delete reasons open
  const wording = () => page.evaluate(() => [document.body.innerText, ...[...document.querySelectorAll('[title], [placeholder], [aria-label]')].flatMap((e) => [e.title, e.placeholder, e.getAttribute('aria-label')])].filter(Boolean).join('\n'));
  const roles = /reviewer|curator|owner|expert|annotator|operator|visitor's|participant/i;
  await b.locator('[data-act=edit]').click();
  let said = await wording();
  for (const part of ['still to review', 'keep this remark', 'the words', 'stored with what you accept', 'object name']) expect(said).toContain(part);   // the header, the form, its label, a tooltip, a placeholder
  expect(said).not.toMatch(roles);
  await b.locator('[data-act=cancel]').click();
  await b.locator('[data-act=reject]').click();
  await expect(b.locator('[data-act=skip]')).toBeVisible();
  said = await wording();
  expect(said).toContain('too little to tell');
  expect(said).not.toMatch(roles);
  await b.locator('[data-act=skip]').click();

  await review(request, project, 'a', { action: 'edit', target: 'object', object: 'table' });
  await expect(a.locator('.changes')).toHaveText('about: lamp → table');
  await expect(a.locator('.state')).toHaveText('edited');

  // no play button without the recording
  await loadOk(request, project, fileOf(project, [remark('c', 6000)], { session: 's2', audio: { file: 's2-0.webm', t0: 0 } }));
  await expect(card(page, 'c')).toBeVisible();
  await expect(card(page, 'c').locator('.play')).toHaveCount(0);
  await expect(a.locator('.play')).toHaveCount(1);
});

test('page: accept, edit and reopen by mouse, each read back from the server', async ({ page, request }) => {
  const project = await newProject(request, 'mouse');
  const file = fileOf(project, [remark('a', 1000), remark('b', 4000), remark('c', 8000)]);
  await loadOk(request, project, file);
  await openReview(page, project);
  const a = card(page, 'a'), b = card(page, 'b');
  await expect(page.locator('#proposalCount')).toHaveText('3 of 3 proposals still to review');

  await a.locator('[data-act=accept]').click();
  expect((await stored(request, project, 'a', 'accepted')).review).toMatchObject({ object: 'lamp', kind: 'note' });
  await expect(a.locator('.state')).toHaveText('accepted');
  await expect(a.locator('.changes')).toHaveText('as proposed');
  await expect(page.locator('#proposalCount')).toHaveText('2 of 3 proposals still to review');
  await expect(b).toHaveClass(/sel/);

  // edit in place: a ranked object in one click, another kind, keep off, other words
  await b.locator('[data-act=edit]').click();
  await expect(b.locator('.pick')).toHaveText(['lamp', 'table', 'shelf']);
  await expect(b.locator('[data-field=target]')).toHaveCount(5);
  await expect(b.locator('[data-field=kind]')).toHaveCount(5);
  expect(await b.locator('.objectName').evaluate((e) => [...e.list.options].map((o) => o.value))).toEqual(OBJECTS.map((o) => o.id));
  await b.locator('.pick', { hasText: 'table' }).click();
  await b.locator('[data-field=kind][value=placement]').check();
  await b.locator('.keep').uncheck();
  await b.locator('.words').fill('other words');
  await review(request, project, 'c', { action: 'reject' });              // a change that arrives meanwhile leaves the open form alone
  await expect(card(page, 'c').locator('.state')).toHaveText('deleted');
  await expect(b.locator('.words')).toHaveValue('other words');
  expect((await one(request, project, 'b')).state).toBe('proposed');
  await b.locator('.save').click();
  expect((await stored(request, project, 'b', 'edited')).review).toMatchObject({ target: 'object', object: 'table', kind: 'placement', keep: false, text: 'other words' });
  await expect(b.locator('form')).toHaveCount(0);
  await expect(b.locator('.change')).toHaveText(['about: lamp → table', 'kind: note → placement', 'keep: yes → no', 'words: remark b about the lamp → other words']);

  await b.locator('[data-act=reopen]').click();
  expect(await stored(request, project, 'b', 'proposed')).toMatchObject({ ...file.remarks[1], review: null });
  await expect(b.locator('[data-act=accept]')).toHaveCount(1);

  // an object typed by name, then each of the targets that are not an object
  await b.locator('[data-act=edit]').click();
  await b.locator('.objectName').fill('rug');
  await b.locator('.save').click();
  expect((await stored(request, project, 'b', 'edited')).review).toMatchObject({ target: 'object', object: 'rug', kind: 'note' });
  for (const target of ['none', 'region', 'absent', 'tool-talk']) {
    await b.locator('[data-act=reopen]').click();
    await stored(request, project, 'b', 'proposed');
    await b.locator('[data-act=edit]').click();
    await b.locator(`[data-field=target][value=${target}]`).check();
    await expect(b.locator('.objectName')).toBeHidden();
    await b.locator('.save').click();
    expect((await stored(request, project, 'b', 'edited')).review).toMatchObject({ target, object: null });
  }
  await b.locator('[data-act=reopen]').click();
  await stored(request, project, 'b', 'proposed');
  await b.locator('[data-act=edit]').click();
  await b.locator('[data-act=cancel]').click();
  await expect(b.locator('form')).toHaveCount(0);
  expect((await one(request, project, 'b')).state).toBe('proposed');
});

test('page: delete is stored at one click, and a reason or a skip follows', async ({ page, request }) => {
  const project = await newProject(request, 'delete');
  await loadOk(request, project, fileOf(project, 'abcdef'.split('').map((id, i) => remark(id, 3000 * i, {}, { kind: 'placement' }))));
  await openReview(page, project);
  const a = card(page, 'a');
  await a.locator('[data-act=reject]').click();
  expect((await stored(request, project, 'a', 'rejected')).review).toMatchObject({ kind: null, target: null });
  await expect(a.locator('[data-act=reason]')).toHaveText(['1 talk about the task', '2 talk to someone else', '3 too little to tell', '4 a real remark, not worth keeping']);
  await a.locator('[data-act=reason]').first().click();
  await expect.poll(async () => (await one(request, project, 'a')).review.kind).toBe('aside');
  expect((await one(request, project, 'a')).review).toMatchObject({ kind: 'aside', target: 'tool-talk', object: null });
  await expect(a.locator('.changes')).toHaveText('aside, about talk about the tool');
  expect(await selected(page)).toBe('b');

  // the same by key: the delete, then its reason, without a pause between them
  for (const [id, key, kind, target, object] of [['b', '2', 'to_other', 'none', null], ['c', '3', 'fragment', 'none', null], ['d', '4', 'placement', 'object', 'lamp']]) {
    expect(await selected(page)).toBe(id);
    await page.keyboard.press('d'); await page.keyboard.press(key);
    await expect.poll(async () => (await one(request, project, id)).review?.kind).toBe(kind);
    expect((await one(request, project, id)).review).toMatchObject({ kind, target, object });
  }
  await page.keyboard.press('d');
  await expect(card(page, 'e').locator('[data-act=skip]')).toBeVisible();
  expect(await selected(page)).toBe('e');
  await page.keyboard.press('s');
  expect(await selected(page)).toBe('f');
  expect((await stored(request, project, 'e', 'rejected')).review).toMatchObject({ kind: null, target: null });
  await expect(card(page, 'e').locator('.changes')).toHaveText('no reason given');
  expect((await labels(request, project)).map((l) => [l.remark, l.action, l.keep, l.kind, l.target])).toEqual([
    ['a', 'deleted', false, 'aside', 'tool-talk'], ['b', 'deleted', false, 'to_other', 'none'], ['c', 'deleted', false, 'fragment', 'none'], ['d', 'deleted', false, 'placement', 'object'], ['e', 'deleted', false, null, null],
  ]);
  await a.locator('[data-act=reopen]').click();
  expect((await stored(request, project, 'a', 'proposed')).review).toBeNull();
});

test('page: what the pipeline would not keep is folded, and the filter shows what is still to review', async ({ page, request }) => {
  const project = await newProject(request, 'fold');
  await loadOk(request, project, fileOf(project, [remark('a', 1000), remark('b', 2000, {}, { keep: false }), remark('c', 3000), remark('d', 4000, {}, { keep: false })]));
  await openReview(page, project);
  const count = page.locator('#proposalCount'), fold = page.locator('#proposals summary');
  await expect(fold).toHaveText('2 proposals the pipeline would not keep');
  await expect(card(page, 'a')).toBeVisible();
  await expect(card(page, 'b')).toBeHidden();
  await expect(count).toHaveText('4 of 4 proposals still to review (2 folded)');
  await fold.click();
  await card(page, 'b').locator('[data-act=accept]').click();
  expect((await stored(request, project, 'b', 'accepted')).review.keep).toBe(false);
  await expect(card(page, 'd')).toHaveClass(/sel/);
  await expect(count).toHaveText('3 of 4 proposals still to review (1 folded)');

  await page.locator('#proposalBar [data-filter=open]').click();
  await expect(page.locator('.proposal')).toHaveCount(3);
  await expect(card(page, 'b')).toHaveCount(0);
  await card(page, 'a').locator('[data-act=accept]').click();
  await stored(request, project, 'a', 'accepted');
  await expect(card(page, 'a')).toHaveCount(0);                           // reviewed, so it leaves this view
  await expect(card(page, 'c')).toHaveClass(/sel/);
  await expect(count).toHaveText('2 of 4 proposals still to review (1 folded)');
  await page.locator('#proposalBar [data-filter=all]').click();
  await expect(page.locator('.proposal')).toHaveCount(4);
  // the count stays on screen when the list is scrolled
  await page.setViewportSize({ width: 1280, height: 300 });
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect(count).toBeInViewport();
});

/** The strongest frequency the page's player is putting out, in Hz. The first call routes the player through an analyser. */
const heard = (page) => page.evaluate(async () => {
  const g = (window.__heard ||= (() => { const ctx = new AudioContext({ sampleRate: 48000 }), an = ctx.createAnalyser(); an.fftSize = 8192; an.smoothingTimeConstant = 0; ctx.createMediaElementSource(window.__review.proposals.audio).connect(an).connect(ctx.destination); return { ctx, an }; })());
  await g.ctx.resume();
  const bins = new Float32Array(g.an.frequencyBinCount); g.an.getFloatFrequencyData(bins);
  const top = bins.indexOf(Math.max(...bins));
  return bins[top] > -60 ? Math.round((top * 48000) / 8192) : 0;
});

/** Makes the page's player begin again at the end of a clip, so a clip that stops was stopped by the page, however slow the machine is. */
const playOn = (page) => page.evaluate(() => { window.__review.proposals.audio.loop = true; });
/** Waits until the player puts out a tone. */
const expectTone = (page, hz) => expect.poll(async () => Math.abs((await heard(page)) - hz), { intervals: [50], message: `a tone of ${hz} Hz` }).toBeLessThan(12);

test('page: the keys play, accept, edit and delete, and each card plays its own sound', async ({ page, request }) => {
  const project = await newProject(request, 'keys');
  await postRecording(request, project, { tones: [[440, 5, 7], [880, 9, 11], [1320, 13, 15]], length: 20 });
  const words = [{ w: 'the', t: 6000, t1: 6600 }, { w: 'lamp', t: 6600, t1: 8000 }];
  await loadOk(request, project, fileOf(project, [remark('a', 6000, { text: 'the lamp', words }), remark('b', 10000), remark('c', 14000), remark('d', 17000)]));
  await openReview(page, project);
  await playOn(page);
  const a = card(page, 'a');
  await expect(a.locator('.play')).toHaveText('▶ play');
  await page.keyboard.press('a');                                         // no card is selected yet, so nothing happens
  await a.locator('.text').click();
  await expect(a).toHaveClass(/sel/);
  await page.keyboard.press('Space');
  await expect(a.locator('.play')).toHaveText('■ stop');
  await expectTone(page, 440);
  expect(Math.abs(await page.evaluate(() => window.__review.proposals.audio.duration) - 3)).toBeLessThan(0.1);
  // the word under the playhead lights: the player is stopped and put on each word, so the check has all the time it needs
  await page.keyboard.press('Space');
  await expect(a.locator('.play')).toHaveText('▶ play');
  for (const [at, word] of [[0.8, 'the'], [1.6, 'lamp']]) {               // the clip begins at 5500 on the page clock
    await page.evaluate((t) => { window.__review.proposals.audio.currentTime = t; }, at);
    await expect(a.locator('.w.now')).toHaveText([word]);
  }
  // and it lights as the clip plays, without a jump: the player starts before the first word, and each turn of the loop
  // jumps to the start of the clip, where no word is lit either, so only playing on reaches "lamp"
  await page.evaluate(() => { window.__review.proposals.audio.currentTime = 0.2; });
  await expect(a.locator('.w.now')).toHaveCount(0);
  await page.keyboard.press('Space');
  await expect(a.locator('.play')).toHaveText('■ stop');
  await expect(a.locator('.w.now')).toHaveText(['lamp']);
  await page.keyboard.press('a');
  await stored(request, project, 'a', 'accepted');
  expect(await page.evaluate(() => window.__review.proposals.audio.paused)).toBe(true);

  expect(await selected(page)).toBe('b');
  await page.keyboard.press('Space');
  await expectTone(page, 880);
  await page.keyboard.press('e');
  await expect(card(page, 'b').locator('.objectName')).toBeFocused();
  await page.keyboard.type('desk lamp');                                  // letters and a space that are also keys go into the field
  await page.keyboard.press('Enter');
  expect((await stored(request, project, 'b', 'edited')).review).toMatchObject({ target: 'object', object: 'desk lamp' });
  await expect.poll(() => selected(page)).toBe('c');
  expect((await one(request, project, 'a')).state).toBe('accepted');
  await page.keyboard.press('Space');
  await expectTone(page, 1320);
  await page.keyboard.press('d'); await page.keyboard.press('s');
  await stored(request, project, 'c', 'rejected');
  expect(await selected(page)).toBe('d');
  await page.keyboard.press('Control+a');                                 // the browser's own key, not an accept
  expect((await one(request, project, 'd')).state).toBe('proposed');
  await page.keyboard.press('a');
  await stored(request, project, 'd', 'accepted');
  await expect(page.locator('#proposalCount')).toHaveText('0 of 4 proposals still to review');
  expect(await selected(page)).toBeNull();
});

test('page: the time on a card runs from when it became the selected card', async ({ page, request }) => {
  const project = await newProject(request, 'seconds');
  await loadOk(request, project, fileOf(project, [remark('a', 1000), remark('b', 4000), remark('c', 7000)]));
  await openReview(page, project);
  await expect(card(page, 'c')).toBeVisible();
  const from = Date.now();
  await card(page, 'a').locator('.text').click();
  await page.waitForTimeout(700);
  const moved = Date.now();
  await page.keyboard.press('a');                                         // the selection moves to b, which is never played or clicked
  await page.waitForTimeout(1200);
  await page.keyboard.press('a');
  const a = (await stored(request, project, 'a', 'accepted')).review, b = (await stored(request, project, 'b', 'accepted')).review, now = Date.now();
  expect(a.seconds).toBeGreaterThanOrEqual(0.7);
  expect(a.seconds).toBeLessThanOrEqual((now - from) / 1000 - 1.2);
  expect(b.seconds).toBeGreaterThanOrEqual(1.2);
  expect(b.seconds).toBeLessThanOrEqual((now - moved) / 1000);
  expect(Date.parse(a.openedAt)).toBeGreaterThanOrEqual(from); expect(Date.parse(a.openedAt)).toBeLessThan(moved - 600);
  expect(Date.parse(b.openedAt)).toBeGreaterThanOrEqual(moved); expect(Date.parse(b.openedAt)).toBeLessThanOrEqual(now - 1200);
  expect(await selected(page)).toBe('c');
  await page.keyboard.press('d'); await page.waitForTimeout(400); await page.keyboard.press('1');
  await expect.poll(async () => (await one(request, project, 'c')).review?.kind).toBe('aside');
  expect((await one(request, project, 'c')).review.seconds).toBeGreaterThanOrEqual(0.4);     // up to the reason, not only to the delete
});

test('page: an edit of the kind alone leaves the words as they were loaded', async ({ page, request }) => {
  const project = await newProject(request, 'spaces');
  await loadOk(request, project, fileOf(project, [remark('a', 1000, { text: ' the lamp\r\nis broken ' })]));
  await openReview(page, project);
  const a = card(page, 'a');
  await a.locator('[data-act=edit]').click();
  await a.locator('[data-field=kind][value=aside]').check();
  await a.locator('.save').click();
  expect((await stored(request, project, 'a', 'edited')).review).toMatchObject({ kind: 'aside', text: ' the lamp\r\nis broken ' });
  await expect(a.locator('.change')).toHaveText(['kind: note → aside']);
  expect(await labels(request, project)).toMatchObject([{ remark: 'a', kind: 'aside', text: null, text_changed: false }]);
});

test('page: an edit of a proposal that a load replaced is refused, and keeps the typed words', async ({ page, request }) => {
  const project = await newProject(request, 'replaced');
  await loadOk(request, project, fileOf(project, [remark('a', 1000), remark('b', 4000)]));
  await openReview(page, project);
  const a = card(page, 'a');
  await a.locator('[data-act=edit]').click();
  await a.locator('.words').fill('typed words');
  await loadOk(request, project, fileOf(project, [remark('a', 1000, { text: 'new words' }, { object: 'rug', kind: 'placement' }), remark('b', 4000, { text: 'new b' })]));
  await expect(card(page, 'b').locator('.text')).toHaveText('new b');     // the page has heard of the load
  await a.locator('.save').click();
  await expect(a.locator('.notice')).toHaveText('Not saved: this proposal changed. Save again to store your edit, or cancel.');
  expect(await one(request, project, 'a')).toMatchObject({ state: 'proposed', review: null, text: 'new words' });
  await expect(a.locator('.words')).toHaveValue('typed words');
  await expect(a.locator('.objectName')).toHaveValue('rug');              // what was not touched shows the new proposal
  await expect(a.locator('.head .kind')).toHaveText('placement');
  await a.locator('.save').click();
  expect((await stored(request, project, 'a', 'edited')).review).toMatchObject({ object: 'rug', kind: 'placement', text: 'typed words' });
  await expect(a.locator('.notice')).toHaveText('');
});

test('page: an edit made before another page accepted the proposal does not replace the accept', async ({ page, context, request }) => {
  const project = await newProject(request, 'two-pages');
  await loadOk(request, project, fileOf(project, [remark('a', 1000)]));
  await openReview(page, project);
  const other = await context.newPage();
  await openReview(other, project);
  await other.locator('.proposal [data-act=edit]').click();
  await other.locator('.words').fill('typed words');
  await card(page, 'a').locator('[data-act=accept]').click();
  const accepted = await stored(request, project, 'a', 'accepted');
  await other.locator('.save').click();
  await expect(other.locator('.notice')).toHaveText('Not saved: this proposal was reviewed elsewhere (accepted). Save again to store your edit, or cancel.');
  expect(await one(request, project, 'a')).toEqual(accepted);
  await expect(other.locator('.words')).toHaveValue('typed words');
  await other.locator('[data-act=cancel]').click();
  await expect(other.locator('.proposal .state')).toHaveText('accepted');
});

test('page: a second edit form does not open over unsaved changes', async ({ page, request }) => {
  const project = await newProject(request, 'forms');
  await loadOk(request, project, fileOf(project, 'abcdefghijkl'.split('').map((id, i) => remark(id, 3000 * i))));
  await openReview(page, project);
  const a = card(page, 'a'), l = card(page, 'l');
  await a.locator('[data-act=edit]').click();
  await l.locator('[data-act=edit]').click();                             // nothing was typed, so the form moves
  await expect(l.locator('form')).toHaveCount(1);
  await expect(a.locator('form')).toHaveCount(0);
  await l.locator('[data-act=cancel]').click();
  await a.locator('[data-act=edit]').click();
  await a.locator('.words').fill('typed words');
  for (const by of ['button', 'key']) {
    await l.scrollIntoViewIfNeeded();
    await expect(a).not.toBeInViewport();
    if (by === 'button') await l.locator('[data-act=edit]').click(); else { await l.locator('.text').click(); await page.keyboard.press('e'); }
    await expect(l.locator('form')).toHaveCount(0);
    await expect(a.locator('.notice')).toHaveText('Save or cancel this edit first.');
    await expect(a.locator('.notice')).toBeInViewport();
    await expect(a.locator('.words')).toHaveValue('typed words');
  }
  await a.locator('.save').click();
  expect((await stored(request, project, 'a', 'edited')).review.text).toBe('typed words');
  await l.locator('[data-act=edit]').click();
  await expect(l.locator('form')).toHaveCount(1);
});

test('page: the proposals come before the notes, which can be folded away', async ({ page, request }) => {
  const project = await newProject(request, 'order');
  await loadOk(request, project, fileOf(project, [remark('a', 1000)]));
  await openReview(page, project);
  await expect(card(page, 'a')).toBeVisible();
  const box = (sel) => page.locator(sel).boundingBox();
  await page.setViewportSize({ width: 1024, height: 800 });
  let list = await box('#proposals'), plan = await box('#planBox'), notes = await box('#clips');
  expect(list.y + list.height).toBeLessThanOrEqual(plan.y);
  expect(list.y + list.height).toBeLessThanOrEqual(notes.y);
  await page.setViewportSize({ width: 1400, height: 800 });
  list = await box('#proposals'); plan = await box('#planBox'); notes = await box('#clips');
  expect(list.x + list.width).toBeLessThanOrEqual(plan.x);
  expect(list.x + list.width).toBeLessThanOrEqual(notes.x);
  expect(Math.abs(list.y - notes.y)).toBeLessThan(2);
  await page.locator('#notesFold').click();
  await expect(page.locator('#clips')).toBeHidden();
  await expect(page.locator('#planBox')).toBeHidden();
  await expect(card(page, 'a')).toBeVisible();
  expect((await box('#proposals')).width).toBeGreaterThan(list.width);
  await page.locator('#notesFold').click();
  await expect(page.locator('#clips')).toBeVisible();
});

test('page: a placement shows its item and its where, and a typed name is stored and remembered', async ({ page, request }) => {
  const project = await newProject(request, 'name');
  const placing = { asset: 'the small lamp', relation: 'above' };
  await loadOk(request, project, fileOf(project, [remark('a', 1000, {}, { kind: 'placement', object: 'shelf', ...placing }), remark('b', 2000, {}, placing), remark('c', 3000, {}, { kind: 'placement' }), remark('d', 4000)]));
  await openReview(page, project);
  await expect(card(page, 'a').locator('.placing')).toHaveText('item: the small lamp · where: above');
  await expect(card(page, 'b').locator('.placing')).toHaveCount(0);       // a note
  await expect(card(page, 'c').locator('.placing')).toHaveCount(0);       // a placement without either

  await card(page, 'a').locator('[data-act=accept]').click();
  expect((await stored(request, project, 'a', 'accepted')).review.by).toBeNull();
  await page.getByLabel('name', { exact: true }).fill('Tester');
  await card(page, 'b').locator('[data-act=accept]').click();
  expect((await stored(request, project, 'b', 'accepted')).review.by).toBe('Tester');
  await page.reload();
  await expect(page.getByLabel('name', { exact: true })).toHaveValue('Tester');
  await card(page, 'c').locator('[data-act=reject]').click();
  await stored(request, project, 'c', 'rejected');
  await card(page, 'c').locator('[data-act=reason]').first().click();
  await expect.poll(async () => (await one(request, project, 'c')).review.kind).toBe('aside');
  await card(page, 'd').locator('[data-act=edit]').click();
  await card(page, 'd').locator('.save').click();
  await stored(request, project, 'd', 'edited');
  expect((await labels(request, project)).map((l) => l.reviewer)).toEqual([null, 'Tester', 'Tester', 'Tester']);
});

test('page: a load of 300 remarks arrives as one message, and the page reads the list once', async ({ page, request }) => {
  const project = await newProject(request, 'many');
  const messages = [], reads = [];
  let joined = 0;
  page.on('websocket', (ws) => ws.on('framereceived', ({ payload }) => { const m = /^42\["([^"]*)"/.exec(String(payload)); if (m?.[1] === 'annotation:all') joined++; else if (m?.[1].startsWith('proposal')) messages.push(m[1]); }));
  page.on('request', (r) => { if (new URL(r.url()).pathname === `/api/projects/${project.id}/proposals`) reads.push(r.method()); });
  await openReview(page, project);
  // the page reads the list when it opens the project and again when its socket connects, which may be late; the server
  // answers the join that goes with the last of these, so after that answer no read of its own is still to come
  await expect.poll(() => joined).toBeGreaterThan(0);
  const before = reads.length;
  await loadOk(request, project, fileOf(project, Array.from({ length: 300 }, (_, i) => remark(`r${i}`, 1000 * i))));
  await expect(page.locator('.proposal')).toHaveCount(300);
  await review(request, project, 'r299', { action: 'accept' });           // its message comes after any other the load sent
  await expect(card(page, 'r299').locator('.state')).toHaveText('accepted');
  expect(messages).toEqual(['proposals:loaded', 'proposal:updated']);
  expect(reads.length - before).toBe(1);
});

test('page: a words entry the page cannot read is left out, and the cards are still drawn', async ({ page, request }) => {
  const project = await newProject(request, 'words');
  await loadOk(request, project, fileOf(project, [remark('a', 1000, { text: 'the lamp', words: [{ w: 'the', t: 1000 }, { w: 'lamp', t: 1500 }] }), remark('b', 4000)]));
  // the server no longer stores such entries, so the test puts them into the answer the page gets
  await page.route((u) => u.pathname === `/api/projects/${project.id}/proposals`, async (route) => { const res = await route.fetch(), body = await res.json(); body[0].words.splice(1, 0, null, { w: 7, t: 1200 }, { w: 'x' }); await route.fulfill({ response: res, json: body }); });
  await openReview(page, project);
  await expect(card(page, 'a').locator('.text')).toHaveText('the lamp');
  await expect(card(page, 'a').locator('.w')).toHaveText(['the', 'lamp']);
  await expect(card(page, 'b')).toBeVisible();
});

test('page: the player lets go of a remark whose clip a load changed', async ({ page, request }) => {
  const project = await newProject(request, 'moved');
  await postRecording(request, project, { tones: [[440, 2, 4], [880, 7, 9]] });
  await loadOk(request, project, fileOf(project, [remark('a', 3000)]));
  await openReview(page, project);
  await playOn(page);                                                     // the clip does not end by itself, so only the load can stop it
  const a = card(page, 'a');
  await a.locator('.play').click();
  await expectTone(page, 440);
  await loadOk(request, project, fileOf(project, [remark('a', 8000)]));    // the same remark, now over the other tone
  await expect(a.locator('.time')).toHaveText('0:08');
  await expect(a.locator('.play')).toHaveText('▶ play');
  expect(await page.evaluate(() => window.__review.proposals.audio.paused)).toBe(true);
  await a.locator('.play').click();
  await expectTone(page, 880);
});

test('page: a list that was read before a review and arrives after it does not undo it', async ({ page, request }) => {
  const project = await newProject(request, 'late');
  await loadOk(request, project, fileOf(project, [remark('a', 1000), remark('b', 4000)]));
  await openReview(page, project);
  await expect(card(page, 'b')).toBeVisible();
  // the next answer is held back after the server gave it
  let release, held;
  const gate = new Promise((ok) => { release = ok; }), read = new Promise((ok) => { held = ok; });
  await page.route((u) => u.pathname === `/api/projects/${project.id}/proposals`, async (route) => { const res = await route.fetch(), body = await res.json(); held(); await gate; await route.fulfill({ response: res, json: body }); });
  await loadOk(request, project, fileOf(project, [remark('c', 7000)], { session: 's2' }));
  await read;
  await card(page, 'a').locator('[data-act=accept]').click();
  await stored(request, project, 'a', 'accepted');
  await expect(card(page, 'a').locator('.state')).toHaveText('accepted');
  release();
  await expect(card(page, 'c')).toBeVisible();                            // the late list was used
  await expect(card(page, 'a').locator('.state')).toHaveText('accepted');
  await expect(page.locator('#proposalCount')).toHaveText('2 of 3 proposals still to review');
});

test('page: a reviewed remark the file no longer holds says so, and typed words of a removed one stay until cancelled', async ({ page, request }) => {
  const project = await newProject(request, 'stray');
  await loadOk(request, project, fileOf(project, [remark('a', 1000), remark('b', 2000), remark('c', 3000)]));
  await openReview(page, project);
  const a = card(page, 'a'), b = card(page, 'b');
  await b.locator('[data-act=accept]').click();
  await stored(request, project, 'b', 'accepted');
  await expect(b.locator('.stray')).toHaveCount(0);
  await a.locator('[data-act=edit]').click();
  await a.locator('.words').fill('typed words');
  await loadOk(request, project, fileOf(project, [remark('c', 3000), remark('d', 5000)]));
  await expect(card(page, 'd')).toBeVisible();
  await expect(b.locator('.stray')).toHaveText('The proposals file no longer holds this remark.');
  await expect(b.locator('.state')).toHaveText('accepted');
  await expect(card(page, 'c').locator('.stray')).toHaveCount(0);
  await expect(a.locator('.words')).toHaveValue('typed words');
  await expect(a.locator('.notice')).toContainText('this edit cannot be saved');
  await expect(page.locator('#proposalCount')).toHaveText('2 of 3 proposals still to review');
  await a.locator('.save').click();
  await expect(a.locator('.words')).toHaveValue('typed words');
  expect((await list(request, project)).map((p) => [p.id, p.state])).toEqual([['b', 'accepted'], ['c', 'proposed'], ['d', 'proposed']]);
  await a.locator('[data-act=cancel]').click();
  await expect(a).toHaveCount(0);
});

test('page: the item and the where of a placement can be corrected in the form', async ({ page, request }) => {
  const project = await newProject(request, 'where');
  await loadOk(request, project, fileOf(project, [remark('a', 1000, {}, { kind: 'placement', object: 'shelf', asset: 'the small lamp', relation: 'above' }), remark('b', 2000)]));
  await openReview(page, project);
  const a = card(page, 'a'), b = card(page, 'b');
  await a.locator('[data-act=edit]').click();
  await expect(a.locator('.asset')).toHaveValue('the small lamp');
  await expect(a.locator('.relation')).toHaveValue('above');
  await a.locator('.relation').fill('below');
  await a.locator('.save').click();
  expect((await stored(request, project, 'a', 'edited')).review).toMatchObject({ kind: 'placement', object: 'shelf', asset: 'the small lamp', relation: 'below' });
  await expect(a.locator('.change')).toHaveText(['where: above → below']);

  await b.locator('[data-act=edit]').click();
  await expect(b.locator('.asset')).toBeHidden();                         // a note has neither, until its kind is changed
  await b.locator('[data-field=kind][value=placement]').check();
  await b.locator('.asset').fill('the rug');
  await b.locator('.save').click();
  expect((await stored(request, project, 'b', 'edited')).review).toMatchObject({ kind: 'placement', asset: 'the rug', relation: null });
  expect((await labels(request, project)).map((l) => [l.asset, l.relation, l.asset_changed, l.relation_changed])).toEqual([['the small lamp', 'below', false, true], ['the rug', null, true, false]]);
});

test('page: a blind remark shows nothing of its proposal until it is judged, and then both', async ({ page, request }) => {
  const project = await newProject(request, 'blind-page');
  await postRecording(request, project);
  // the object names and kinds of these proposals are in no other part of the page, so any trace of them can be found; `zebra` is not even in the file's objects
  const guess = { kind: 'placement', object: 'zebra', ranked: ['zebra', 'heron'], confidence: 0.83, asset: 'the walrus', relation: 'beneath' };
  const words = { text: 'this one here', blind: true };
  await loadOk(request, project, fileOf(project, [remark('a', 6000, words, guess), remark('b', 7000, words, { ...guess, keep: false }), remark('c', 8000, words, { object: 'lamp' }), remark('d', 9000, words, guess), remark('e', 9500, { text: 'and that' }, { keep: false })]));
  await openReview(page, project);
  const a = card(page, 'a'), b = card(page, 'b'), c = card(page, 'c'), d = card(page, 'd');
  const secrets = /zebra|heron|walrus|beneath|83%/;
  const drawn = (el) => el.evaluate((e) => e.outerHTML + [...e.querySelectorAll('input, textarea')].map((i) => (i.type === 'radio' || i.type === 'checkbox' ? (i.checked ? `checked ${i.value}` : '') : i.value)).join(' '));

  // the words, the time and the player; nothing chosen, nothing offered; and not folded for keep: false
  for (const el of [a, b, d]) {
    await expect(el.locator('.text')).toHaveText('this one here');
    await expect(el.locator('.play')).toBeVisible();
    await expect(el.locator('.time')).toBeVisible();
    await expect(el.locator('form')).toBeVisible();
    for (const sel of ['.head .kind', '.head .object', '.confidence', '.pick', '.placing', '[data-act=accept]', 'input:checked']) await expect(el.locator(sel)).toHaveCount(0);
    expect(await drawn(el)).not.toMatch(secrets);
  }
  // cards of the same words but other proposals are drawn alike, so nothing in one tells which proposal it has
  const alike = async (id) => (await drawn(card(page, id))).replace(new RegExp(`edit-${id}-|data-id="${id}"|<span class="time"[^>]*>[^<]*</span>|<div class="before">.*?</div>`, 'g'), '');
  expect(await alike('b')).toBe(await alike('d'));
  expect(await alike('c')).toBe(await alike('d'));
  expect(await page.evaluate(() => document.querySelector('#proposals').outerHTML + document.querySelector('#proposalBar').outerHTML)).not.toMatch(secrets);
  await expect(card(page, 'e')).toHaveCount(0);                           // not blind, so it is drawn when these are judged
  expect(await a.locator('.objectName').evaluate((e) => [...e.list.options].map((o) => o.value))).toEqual(OBJECTS.map((o) => o.id));

  // A does nothing, a save asks for what is missing, and answers survive a message about another card
  await a.locator('.text').click();
  await page.keyboard.press('a');
  await a.locator('.save').click();
  await expect(a.locator('.notice')).toHaveText('Choose what it is about first.');
  await a.locator('[data-field=target][value=object]').check();
  await a.locator('.objectName').fill('table');
  await review(request, project, 'e', { action: 'accept' });
  await expect(page.locator('#proposalCount')).toContainText('4 of 5');
  await a.locator('[data-field=kind][value=note]').check();
  await a.locator('.save').click();
  await expect(a.locator('.notice')).toHaveText('Choose whether to keep it first.');
  expect(await one(request, project, 'a')).toMatchObject({ state: 'proposed', review: null, revealed: false });
  await a.locator('[data-field=keep][value=yes]').check();
  await a.locator('.save').click();
  expect((await stored(request, project, 'a', 'edited')).review).toMatchObject({ target: 'object', object: 'table', kind: 'note', keep: true, shownFirst: 'blind' });
  await expect(a.locator('.changes')).toHaveText('note, about table, keep');
  expect(await drawn(a)).not.toMatch(secrets);                            // its proposal waits for the last of them
  await expect(a.locator('.notice')).toHaveText('');
  await expect(b).toHaveClass(/sel/);

  // deleted with a choice made; the reasons do not show the proposal either
  await b.locator('[data-field=kind][value=aside]').check();
  await b.locator('[data-act=reject]').click();
  await expect(b.locator('[data-act=reason]')).toHaveCount(4);
  expect(await drawn(b)).not.toMatch(secrets);
  await page.keyboard.press('3');
  expect((await stored(request, project, 'b', 'rejected')).review).toMatchObject({ kind: 'fragment', target: 'none', shownFirst: 'blind' });
  await expect(b.locator('.changes')).toHaveText('fragment, about no object');
  expect(await drawn(b)).not.toMatch(secrets);

  // judged on another page while answers were being given here: the answers are not taken for saved
  await d.locator('[data-field=kind][value=note]').check();
  await review(request, project, 'd', { action: 'reject', shown_first: 'blind' });
  await expect(d.locator('.notice')).toHaveText('This proposal was reviewed elsewhere, so the answers given here were not saved.');

  // the last: a matching answer is an accept, and then every card has its proposal
  await c.locator('[data-field=target][value=object]').check();
  await c.locator('.objectName').fill('lamp');
  await c.locator('[data-field=kind][value=note]').check();
  await c.locator('[data-field=keep][value=yes]').check();
  await c.locator('.save').click();
  expect((await stored(request, project, 'c', 'accepted')).review.shownFirst).toBe('blind');
  await expect(a.locator('.head .object')).toHaveText('zebra');
  await expect(a.locator('.change')).toHaveText(['answered: note, about table, keep', 'proposed: placement, about zebra, keep, item the walrus, where beneath']);
  await expect(b.locator('.head .object')).toHaveText('zebra');
  await expect(b).toBeVisible();                                          // proposed as not to be kept, and not folded away
  await expect(page.locator('#proposals summary')).toHaveText('1 proposal the pipeline would not keep');

  // reopened, a card shows its proposal, and the next review is not blind
  await c.locator('[data-act=reopen]').click();
  await stored(request, project, 'c', 'proposed');
  await expect(c.locator('.head .object')).toHaveText('lamp');
  // the kept blind answer stays on the card, with what comes after it
  await expect(c.locator('[data-act=accept]')).toHaveCount(1);            // the page has drawn the reopen
  await expect(c.locator('.change')).toHaveText(['answered: note, about lamp, keep', 'proposed: note, about lamp, keep']);
  await c.locator('[data-act=edit]').click();
  await c.locator('.objectName').fill('rug');
  await c.locator('.save').click();
  expect((await stored(request, project, 'c', 'edited')).review.shownFirst).toBe('proposal');
  await expect(c.locator('.change')).toHaveText(['answered: note, about lamp, keep', 'proposed: note, about lamp, keep', 'later: note, about rug, keep']);
});

test('page: a blind remark deleted as a real one, not worth keeping, stores none of what was proposed', async ({ page, request }) => {
  const project = await newProject(request, 'blind-reason');
  await loadOk(request, project, fileOf(project, [remark('a', 1000, { blind: true }), remark('b', 4000)]));
  await openReview(page, project);
  const a = card(page, 'a'), b = card(page, 'b'), { rev } = await one(request, project, 'a');
  await a.locator('[data-act=reject]').click();
  await expect(a.locator('.hint')).toContainText('do not keep it');
  await a.locator('[data-act=reason]').nth(3).click();
  await expect(b).toHaveClass(/sel/);
  await expect.poll(async () => (await one(request, project, 'a')).rev).toBe(rev + 1);   // a blind delete is stored once, with its reason
  expect(await one(request, project, 'a')).toMatchObject({ state: 'rejected', review: { kind: null, target: null, object: null, shownFirst: 'blind' } });
  expect(await labels(request, project)).toMatchObject([{ remark: 'a', action: 'deleted', keep: false, kind: null, target: null, object: null, shown_first: 'blind' }]);
  // on a remark whose proposal was shown, the same reason takes the kind and the target from it
  await b.locator('[data-act=reject]').click();
  await expect(b.locator('.hint')).toHaveCount(0);
  await b.locator('[data-act=reason]').nth(3).click();
  await expect.poll(async () => (await one(request, project, 'b')).review?.kind).toBe('note');
  expect((await one(request, project, 'b')).review).toMatchObject({ target: 'object', object: 'lamp', shownFirst: 'proposal' });
});

/** Answers every question of a blind form. */
async function answerBlind(el, { target = 'object', object = 'lamp', kind = 'note', keep = 'yes' } = {}) {
  await el.locator(`[data-field=target][value=${target}]`).check();
  if (target === 'object') await el.locator('.objectName').fill(object);
  await el.locator(`[data-field=kind][value=${kind}]`).check();
  await el.locator(`[data-field=keep][value=${keep}]`).check();
}
async function expectAnswers(el, { target = 'object', object = 'lamp', kind = 'note', keep = 'yes' } = {}) {
  for (const [field, value] of Object.entries({ target, kind, keep })) await expect(el.locator(`[data-field=${field}][value=${value}]`)).toBeChecked();
  if (target === 'object') await expect(el.locator('.objectName')).toHaveValue(object);
}

test('page: a blind answer to a remark that a load changed is refused, and the answers stay in the form', async ({ page, request }) => {
  const project = await newProject(request, 'blind-changed');
  await loadOk(request, project, fileOf(project, ['a', 'b', 'c'].map((id, i) => remark(id, 3000 * i, { blind: true, text: 'old words' }))));
  await openReview(page, project);
  const a = card(page, 'a'), b = card(page, 'b'), c = card(page, 'c');
  await answerBlind(a);
  await answerBlind(c);
  await loadOk(request, project, fileOf(project, ['a', 'b', 'c'].map((id, i) => remark(id, 3000 * i, { blind: true, text: 'new words' }))));
  await expect(b.locator('.text')).toHaveText('new words');               // the page has heard; a form without answers shows the present remark
  await expect(a.locator('.text')).toHaveText('old words');               // the one that was answered still shows what the answers are about
  await a.locator('.save').click();
  await expect(a.locator('.notice')).toHaveText('Not saved: this proposal changed. Save again to store your answers.');
  expect(await one(request, project, 'a')).toMatchObject({ state: 'proposed', review: null, revealed: false });
  await expect(a.locator('.text')).toHaveText('new words');
  await expectAnswers(a);
  await a.locator('.save').click();
  expect((await stored(request, project, 'a', 'accepted')).review).toMatchObject({ target: 'object', object: 'lamp', kind: 'note', keep: true, shownFirst: 'blind' });
  // a delete decided on the old words is refused in the same way
  await c.locator('[data-act=reject]').click();
  await c.locator('[data-act=skip]').click();
  await expect(c.locator('.notice')).toHaveText('Not saved: this proposal changed.');
  expect(await one(request, project, 'c')).toMatchObject({ state: 'proposed', review: null, revealed: false });
  await expect(c.locator('.text')).toHaveText('new words');
});

test('page: a blind form keeps its answers when its delete is not stored', async ({ page, request }) => {
  const project = await newProject(request, 'blind-failed');
  await loadOk(request, project, fileOf(project, [remark('a', 1000, { blind: true }), remark('b', 4000, { blind: true, text: 'old words' })]));
  await openReview(page, project);
  const a = card(page, 'a'), b = card(page, 'b'), given = { object: 'rug', kind: 'aside', keep: 'no' };
  await answerBlind(a, given);
  await page.route((u) => u.pathname.endsWith('/proposals/a'), (route) => route.abort(), { times: 1 });     // the server is not reached
  await a.locator('[data-act=reject]').click();
  await a.locator('[data-act=skip]').click();
  await expect(page.locator('#toast')).toContainText('not saved');
  await expect(a.locator('form')).toBeVisible();
  await expectAnswers(a, given);
  expect(await one(request, project, 'a')).toMatchObject({ state: 'proposed', review: null, revealed: false });
  // the same when the server refuses it, because a load changed the remark
  await answerBlind(b, given);
  await loadOk(request, project, fileOf(project, [remark('a', 1000, { blind: true }), remark('b', 4000, { blind: true, text: 'new words' })]));
  await b.locator('[data-act=reject]').click();
  await b.locator('[data-act=skip]').click();
  await expect(b.locator('.notice')).toHaveText('Not saved: this proposal changed.');
  await expect(b.locator('.text')).toHaveText('new words');
  await expectAnswers(b, given);
  await b.locator('.save').click();
  expect((await stored(request, project, 'b', 'rejected')).review).toMatchObject({ object: 'rug', kind: 'aside', keep: false, shownFirst: 'blind' });
});

test('page: an edit of a remark that has since become blind is refused, and its form closes', async ({ page, request }) => {
  const project = await newProject(request, 'since-blind');
  await loadOk(request, project, fileOf(project, [remark('a', 1000), remark('b', 4000)]));
  await openReview(page, project);
  const a = card(page, 'a');
  await a.locator('[data-act=edit]').click();
  await a.locator('.words').fill('typed words');
  // the page does not get to hear of the load before it saves: its next read of the list fails
  await page.route((u) => u.pathname === `/api/projects/${project.id}/proposals`, (route) => route.abort());
  await loadOk(request, project, fileOf(project, [remark('a', 1000, { blind: true }), remark('b', 4000)]));
  await expect(page.locator('#toast')).toContainText('proposals not loaded');
  await a.locator('.save').click();
  await expect(a.locator('.notice')).toHaveText('Not saved: this remark is now to be judged before its proposal is shown.');
  await expect(a.locator('input:checked')).toHaveCount(0);                // the blind form, empty
  await expect(a.locator('.words')).toHaveCount(0);
  await expect(a.locator('.head .object')).toHaveCount(0);
  expect(await one(request, project, 'a')).toMatchObject({ state: 'proposed', review: null, revealed: false });
  await answerBlind(a);
  await a.locator('.save').click();
  expect((await stored(request, project, 'a', 'accepted')).review.shownFirst).toBe('blind');
});

test('page: a load that removes the remark under an answered blind form leaves the card with its line', async ({ page, request }) => {
  const project = await newProject(request, 'blind-gone');
  await loadOk(request, project, fileOf(project, [remark('a', 1000, { blind: true }), remark('b', 2000, { blind: true })]));
  await openReview(page, project);
  const a = card(page, 'a');
  await answerBlind(a, { object: 'rug' });
  await loadOk(request, project, fileOf(project, []));
  await expect(card(page, 'b')).toHaveCount(0);                           // nothing was answered there
  await expect(a.locator('.notice')).toContainText('this edit cannot be saved');
  await expectAnswers(a, { object: 'rug' });
  await expect(page.locator('#proposalCount')).toHaveText('0 of 0 proposals still to review');
  await a.locator('.save').click();
  await expect(a.locator('.notice')).toContainText('this edit cannot be saved');
  await expectAnswers(a, { object: 'rug' });
  await expect(a.locator('.head .object')).toHaveCount(0);                // still nothing of its proposal
  expect(await list(request, project)).toEqual([]);
  await a.locator('[data-act=cancel]').click();
  await expect(a).toHaveCount(0);
  await expect(page.locator('#proposals')).toBeHidden();
});

test('page: a name that is none of the file\'s objects gets a line, and is stored as typed', async ({ page, request }) => {
  const project = await newProject(request, 'unknown');
  await loadOk(request, project, fileOf(project, [remark('a', 1000, { blind: true }), remark('b', 2000)]));
  await openReview(page, project);
  const a = card(page, 'a'), b = card(page, 'b');
  await answerBlind(a, { object: 'Lamp ' });
  await expect(a.locator('.unknown')).toHaveText('');
  await a.locator('.save').click();
  expect((await stored(request, project, 'a', 'accepted')).review.object).toBe('lamp');

  await b.locator('[data-act=edit]').click();
  await expect(b.locator('.unknown')).toHaveText('');
  await b.locator('.objectName').fill('desk lamp ');
  await expect(b.locator('.unknown')).toBeVisible();
  await expect(b.locator('.unknown')).toHaveText('“desk lamp” is none of this session\'s objects. It will be stored as typed.');
  await b.locator('.pick', { hasText: 'table' }).click();
  await expect(b.locator('.unknown')).toHaveText('');
  await b.locator('.objectName').fill('desk lamp ');
  await b.locator('.save').click();
  expect((await stored(request, project, 'b', 'edited')).review.object).toBe('desk lamp');
});

// ---- blind remarks first ----

const said = (id, t0, text, over = {}, proposal = {}) => remark(id, t0, { text, ...over }, proposal);

test('page: while a blind remark waits, nothing but blind cards is drawn, with the words said before them', async ({ page, request }) => {
  const { project } = seedDense({ dataDir: DATA, name: `phase-${Date.now()}`, count: 3, seed: 3 });      // a project with notes
  const guess = { kind: 'placement', object: 'zebra', ranked: ['zebra', 'heron'], confidence: 0.83, asset: 'the walrus', relation: 'beneath' };
  await loadOk(request, project, fileOf(project, [
    said('a', 1000, 'first words', {}, guess), said('b', 2000, 'second words', {}, { ...guess, keep: false }), said('c', 3000, 'third words', {}, guess), said('d', 4000, 'fourth words', {}, guess), said('e', 5000, 'fifth words', {}, guess),
    said('f', 6000, 'the blind words', { blind: true }, guess), said('g', 7000, 'later words', {}, guess),
  ]));
  await loadOk(request, project, fileOf(project, [said('z', 5500, 'words of another session', {}, guess)], { session: 's2' }));
  // the notes are not drawn even for a moment before the page knows: the first answer of the list is held back
  let release;
  const gate = new Promise((ok) => { release = ok; });
  await page.route((u) => u.pathname === `/api/projects/${project.id}/proposals`, async (route) => { await gate; await route.continue(); }, { times: 1 });
  await openReview(page, project);
  await expect(page.locator('#clips article')).toHaveCount(3);
  await expect(page.locator('#clips')).toBeHidden();
  release();

  const f = card(page, 'f');
  await expect(f.locator('form')).toBeVisible();
  await expect(page.locator('.proposal')).toHaveCount(1);
  for (const sel of ['#clips', '#planBox', '#search', '#filters', '#notesFold', '#proposals details']) await expect(page.locator(sel)).toBeHidden();
  await expect(f.locator('.before p')).toHaveText(['second words', 'third words', 'fourth words', 'fifth words']);
  await expect(f.locator('.text')).toHaveText('the blind words');
  await expect(page.locator('#proposals .phase')).toHaveText('1 blind remark left to judge, each before its proposal is shown. The other 7 remarks follow when they are done.');
  const secrets = /zebra|heron|walrus|beneath|83%/;
  expect(await page.evaluate(() => document.querySelector('#proposals').outerHTML + document.querySelector('#proposalBar').outerHTML)).not.toMatch(secrets);
  await expect(f.locator('.head .kind')).toHaveCount(0);

  await answerBlind(f);
  await f.locator('.save').click();
  await stored(request, project, 'f', 'edited');
  // everything is back, and the card has its answer beside its proposal
  await expect(page.locator('.proposal')).toHaveCount(8);
  for (const sel of ['#clips', '#planBox', '#search', '#notesFold', '#proposals details']) await expect(page.locator(sel)).toBeVisible();
  await expect(page.locator('#proposals .phase')).toHaveText('');
  await expect(f.locator('.before')).toHaveCount(0);
  await expect(f.locator('.head .object')).toHaveText('zebra');
  await expect(card(page, 'a').locator('.head .object')).toHaveText('zebra');

  // a load that brings another blind remark starts it again
  await loadOk(request, project, fileOf(project, [said('y', 1000, 'new blind words', { blind: true }, guess)], { session: 's3' }));
  await expect(card(page, 'y').locator('form')).toBeVisible();
  await expect(card(page, 'a')).toHaveCount(0);
  await expect(page.locator('#clips')).toBeHidden();
  expect(await page.locator('#proposals').evaluate((e) => e.outerHTML)).not.toMatch(secrets);
});

test('page: a judged blind card shows its answer alone until the last one is judged, and the reviews carry the order', async ({ page, request }) => {
  const project = await newProject(request, 'phase-two');
  const blind = { blind: true };
  await loadOk(request, project, fileOf(project, [remark('a', 1000, blind), remark('b', 2000, blind), remark('c', 3000, blind), remark('d', 4000)]));
  await openReview(page, project);
  const a = card(page, 'a'), b = card(page, 'b'), c = card(page, 'c'), d = card(page, 'd');
  await expect(page.locator('#proposals .phase')).toContainText('3 blind remarks left to judge');
  await expect(page.locator('#proposals .phase')).toContainText('The other remark follows');
  // the arrow keys move among the blind cards, and A does nothing
  await page.keyboard.press('ArrowDown');
  await expect(a).toHaveClass(/sel/);
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
  await expect(c).toHaveClass(/sel/);
  await page.keyboard.press('ArrowUp');
  await expect(b).toHaveClass(/sel/);
  await page.keyboard.press('a');

  // one answer that matches the proposal and one that does not: the cards tell neither
  const bare = async (el) => { await expect(el.locator('.state')).toHaveText('answered'); expect(await el.evaluate((e) => e.outerHTML)).not.toMatch(/accepted|edited|proposed|70%|reopen/); await expect(el.locator('.head .object')).toHaveCount(0); };
  await answerBlind(a);
  await a.locator('.save').click();
  await stored(request, project, 'a', 'accepted');
  await bare(a);
  await expect(a.locator('.changes')).toHaveText('note, about lamp, keep');
  await answerBlind(b, { object: 'rug' });
  await b.locator('.save').click();
  await stored(request, project, 'b', 'edited');
  await bare(b);
  await expect(b.locator('.changes')).toHaveText('note, about rug, keep');
  expect(await b.evaluate((e) => [...e.children].filter((x) => !x.matches('.before, .text')).map((x) => x.outerHTML).join(''))).not.toContain('lamp');
  await expect(d).toHaveCount(0);
  expect(await one(request, project, 'c')).toMatchObject({ state: 'proposed', revealed: false });

  // the last one is deleted: its reasons belong to the answer, so the others wait for them, and nothing is stored before
  await c.locator('[data-act=reject]').click();
  await expect(c.locator('[data-act=reason]')).toHaveCount(4);
  await expect(d).toHaveCount(0);
  await bare(b);
  expect((await one(request, project, 'c')).state).toBe('proposed');
  await page.keyboard.press('Escape');
  await expect(c.locator('form')).toBeVisible();
  await c.locator('[data-act=reject]').click(); await page.keyboard.press('2');
  await stored(request, project, 'c', 'rejected');
  await expect(d).toBeVisible();
  await expect(a.locator('.head .object')).toHaveText('lamp');
  await expect(b.locator('.change')).toHaveText(['answered: note, about rug, keep', 'proposed: note, about lamp, keep']);

  await d.locator('[data-act=accept]').click();
  await stored(request, project, 'd', 'accepted');
  expect((await labels(request, project)).map((l) => [l.remark, l.kind, l.shown_first, l.order])).toEqual([['a', 'note', 'blind', 'blind-first'], ['b', 'note', 'blind', 'blind-first'], ['c', 'to_other', 'blind', 'blind-first'], ['d', 'note', 'proposal', null]]);
});

test('the order is stored only with a review that is stored as blind', async ({ request }) => {
  const project = await newProject(request, 'order-field');
  await loadOk(request, project, fileOf(project, [remark('a', 1000, { blind: true }), remark('b', 2000), remark('c', 3000, { blind: true })]));
  const answer = { action: 'edit', target: 'object', object: 'rug', kind: 'note', keep: true, shown_first: 'blind' };
  await review(request, project, 'a', { ...answer, order: 'blind-first' });
  await review(request, project, 'b', { ...answer, order: 'blind-first' });      // not a blind remark
  await review(request, project, 'c', { ...answer, order: 'last' });             // not a known order
  expect((await list(request, project)).map((p) => [p.id, p.review.shownFirst, p.review.order])).toEqual([['a', 'blind', 'blind-first'], ['b', 'proposal', null], ['c', 'blind', null]]);
});

// ---- a slip of the hand on a first answer ----

const choice = (el, field, value) => el.locator(`[data-field=${field}][value="${value}"]`);
const words = (el, text) => el.locator('form label').getByText(text, { exact: true });       // the label of a choice, clicked on its words and not on its input
const clickWords = async (el, text) => { const box = await words(el, text).boundingBox(); await words(el, text).click({ position: { x: box.width - 6, y: box.height / 2 } }); };
/** Two blind cards; the first is answered with real clicks, "keep" last unless told otherwise. */
async function clickedBlind(page, request, name, last) {
  const project = await newProject(request, name);
  await loadOk(request, project, fileOf(project, [remark('a', 1000, { blind: true }), remark('b', 4000, { blind: true })]));
  await openReview(page, project);
  const a = card(page, 'a'), b = card(page, 'b');
  await choice(a, 'target', 'object').click();
  await a.locator('.objectName').fill('rug');
  if (last === 'kind') { await choice(a, 'keep', 'yes').click(); await choice(a, 'kind', 'aside').click(); }
  else { await choice(a, 'kind', 'aside').click(); if (last === 'words') await clickWords(a, 'keep this remark'); else await choice(a, 'keep', 'yes').click(); }
  return { project, a, b };
}

for (const [last, what] of [['keep', 'the keep choice'], ['words', 'the words of the keep choice'], ['kind', 'a kind']]) {
  test(`page: an arrow key after a click on ${what} goes to the next blind card and changes no answer`, async ({ page, request }) => {
    const { project, a, b } = await clickedBlind(page, request, `slip-${last}`, last);
    const given = { object: 'rug', kind: 'aside', keep: 'yes' };
    await expectAnswers(a, given);
    await page.keyboard.press('ArrowDown');
    await expectAnswers(a, given);
    await expect(b).toHaveClass(/sel/);
    await expect(b.locator('input:checked')).toHaveCount(0);
    await page.keyboard.press('ArrowUp');
    await expect(a).toHaveClass(/sel/);
    await a.locator('.save').click();
    expect((await stored(request, project, 'a', 'edited')).review).toMatchObject({ target: 'object', object: 'rug', kind: 'aside', keep: true, shownFirst: 'blind' });
    expect(await labels(request, project)).toMatchObject([{ remark: 'a', action: 'edited', keep: true }]);
  });
}

test('page: an arrow key after a click on a kind in the edit form does not change the kind', async ({ page, request }) => {
  const project = await newProject(request, 'slip-edit');
  await loadOk(request, project, fileOf(project, [remark('a', 1000), remark('b', 4000)]));
  await openReview(page, project);
  const a = card(page, 'a');
  await a.locator('[data-act=edit]').click();
  await choice(a, 'kind', 'placement').click();
  await expect(a.locator('.placeRow')).toBeVisible();                     // the click still shows the fields that go with it
  await choice(a, 'kind', 'aside').click();
  await expect(a.locator('.placeRow')).toBeHidden();
  await page.keyboard.press('ArrowDown');
  await expect(choice(a, 'kind', 'aside')).toBeChecked();
  await a.locator('.save').click();
  expect((await stored(request, project, 'a', 'edited')).review).toMatchObject({ kind: 'aside', target: 'object', object: 'lamp', keep: true });
});

test('page: Enter after a click on a choice saves the form, and after an arrow key or a click elsewhere it does not', async ({ page, request }) => {
  const { project, a, b } = await clickedBlind(page, request, 'slip-enter', 'keep');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');                                     // the person has moved on; nothing is clicked in this form since
  await page.waitForTimeout(300);                                         // time for a save that should not be sent
  expect(await one(request, project, 'a')).toMatchObject({ state: 'proposed', review: null });
  await choice(a, 'keep', 'yes').click();
  await page.locator('#proposals .phase').click();
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  expect(await one(request, project, 'a')).toMatchObject({ state: 'proposed', review: null });
  await expect(b).not.toHaveClass(/sel/);
  await choice(a, 'keep', 'yes').click();
  await page.keyboard.press('Enter');
  expect((await stored(request, project, 'a', 'edited')).review).toMatchObject({ object: 'rug', kind: 'aside', keep: true, shownFirst: 'blind' });
});

test('page: a choice reached with Tab is still changed by the arrow keys, and typing, Space and Enter work in the form', async ({ page, request }) => {
  const project = await newProject(request, 'slip-tab');
  await loadOk(request, project, fileOf(project, [remark('a', 1000, { blind: true }), remark('b', 4000, { blind: true })]));
  await openReview(page, project);
  const a = card(page, 'a');
  await choice(a, 'target', 'object').click();
  await expect(a.locator('.objectName')).toBeFocused();
  await page.keyboard.type('desk e d a');                                 // letters and spaces are typed, and are no actions
  await expect(a.locator('.objectName')).toHaveValue('desk e d a');
  await page.keyboard.press('ArrowLeft');
  await expect(a).toHaveClass(/sel/);
  await page.keyboard.press('Tab');
  await expect(choice(a, 'kind', 'note')).toBeFocused();
  await page.keyboard.press('Space');
  await expect(choice(a, 'kind', 'note')).toBeChecked();
  await page.keyboard.press('ArrowDown');
  await expect(choice(a, 'kind', 'placement')).toBeChecked();
  await page.keyboard.press('ArrowDown');
  await expect(choice(a, 'kind', 'aside')).toBeChecked();
  await expect(choice(a, 'kind', 'aside')).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Space');
  await expect(choice(a, 'keep', 'yes')).toBeChecked();
  await page.keyboard.press('ArrowDown');
  await expect(choice(a, 'keep', 'no')).toBeChecked();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  expect((await stored(request, project, 'a', 'edited')).review).toMatchObject({ target: 'object', object: 'desk e d a', kind: 'aside', keep: true, shownFirst: 'blind' });
});

test('page: the delete menu of a blind card says that S deletes, and that answers in the form are not stored', async ({ page, request }) => {
  const { project, a, b } = await clickedBlind(page, request, 'slip-delete', 'keep');
  const dropped = 'The answers in the form are not stored with a delete.';
  await a.locator('[data-act=reject]').click();
  await expect(a.locator('[data-act=skip]')).toHaveText('S delete without a reason');
  await expect(a.getByText(dropped)).toBeVisible();
  await page.keyboard.press('e');
  await expect(page.locator('#toast')).toHaveText('give a reason (1 to 4), delete without a reason (S), or go back (Esc)');
  expect(await one(request, project, 'a')).toMatchObject({ state: 'proposed', review: null });
  await page.keyboard.press('Escape');
  await expectAnswers(a, { object: 'rug', kind: 'aside', keep: 'yes' });
  await a.locator('[data-act=reject]').click();
  await page.keyboard.press('s');
  await stored(request, project, 'a', 'rejected');
  expect(await labels(request, project)).toMatchObject([{ remark: 'a', action: 'deleted', kind: null, target: null, object: null, shown_first: 'blind' }]);

  // an empty form has no answers to lose
  await expect(b).toHaveClass(/sel/);
  await b.locator('[data-act=reject]').click();
  await expect(b.locator('[data-act=skip]')).toHaveText('S delete without a reason');
  await expect(b.getByText(dropped)).toHaveCount(0);
  await page.keyboard.press('s');
  await stored(request, project, 'b', 'rejected');
  expect((await labels(request, project))[1]).toMatchObject({ remark: 'b', action: 'deleted', kind: null, target: null, object: null, shown_first: 'blind' });
});

test('page: the delete menu of a card whose proposal was shown still offers to skip the reason', async ({ page, request }) => {
  const project = await newProject(request, 'slip-shown');
  await loadOk(request, project, fileOf(project, [remark('a', 1000), remark('b', 4000)]));
  await openReview(page, project);
  const a = card(page, 'a');
  await a.locator('[data-act=reject]').click();
  await stored(request, project, 'a', 'rejected');
  await expect(a.locator('[data-act=skip]')).toHaveText('S skip');
  await expect(a.locator('.dropped')).toHaveCount(0);
  await page.keyboard.press('e');
  await expect(page.locator('#toast')).toHaveText('deleted; give a reason (1 to 4) or skip (S)');
});

/** Presses Tab until an element has the focus. */
async function tabTo(page, el) {
  for (let i = 0; i < 40 && !(await el.evaluate((e) => e === document.activeElement)); i++) await page.keyboard.press('Tab');
  await expect(el).toBeFocused();
}
/** Nothing was stored for a card, after time for a save that should not be sent. */
async function expectUnstored(page, request, project, id) {
  await page.waitForTimeout(300);
  expect(await one(request, project, id)).toMatchObject({ state: 'proposed', review: null });
}

test('page: Enter does not save the clicked form of a blind card once the next card was answered by keyboard', async ({ page, request }) => {
  const project = await newProject(request, 'enter-answer');
  await loadOk(request, project, fileOf(project, ['a', 'b', 'c'].map((id, i) => remark(id, 1000 + 3000 * i, { blind: true }))));
  await openReview(page, project);
  const a = card(page, 'a'), b = card(page, 'b'), c = card(page, 'c');
  for (const [field, value] of [['target', 'none'], ['kind', 'aside'], ['keep', 'yes']]) await choice(a, field, value).click();
  // the next one is answered by keyboard
  await tabTo(page, choice(b, 'target', 'object'));
  await page.keyboard.press('Space'); await page.keyboard.press('ArrowDown');
  await tabTo(page, choice(b, 'kind', 'note'));
  await page.keyboard.press('Space');
  await tabTo(page, choice(b, 'keep', 'yes'));
  await page.keyboard.press('Space'); await page.keyboard.press('Enter');
  expect((await stored(request, project, 'b', 'edited')).review).toMatchObject({ target: 'none', kind: 'note', keep: true });
  await expect(c).toHaveClass(/sel/);
  await page.keyboard.press('Enter');
  await expectUnstored(page, request, project, 'a');
  await expectAnswers(a, { target: 'none', kind: 'aside', keep: 'yes' });
});

test('page: Enter does not save the clicked form of a blind card once the next card was deleted by keyboard', async ({ page, request }) => {
  const project = await newProject(request, 'enter-delete');
  await loadOk(request, project, fileOf(project, ['a', 'b', 'c'].map((id, i) => remark(id, 1000 + 3000 * i, { blind: true }))));
  await openReview(page, project);
  const a = card(page, 'a'), b = card(page, 'b'), c = card(page, 'c');
  for (const [field, value] of [['target', 'none'], ['kind', 'aside'], ['keep', 'yes']]) await choice(a, field, value).click();
  await tabTo(page, b.locator('[data-act=reject]'));
  await page.keyboard.press('Enter');
  await expect(b.locator('[data-act=skip]')).toBeVisible();
  await page.keyboard.press('s');
  await stored(request, project, 'b', 'rejected');
  await expect(c).toHaveClass(/sel/);
  await page.keyboard.press('Enter');
  await expectUnstored(page, request, project, 'a');
  await expectAnswers(a, { target: 'none', kind: 'aside', keep: 'yes' });
});

test('page: Enter does not save the clicked form of a blind card while the delete menu of another is open', async ({ page, request }) => {
  const project = await newProject(request, 'enter-menu');
  await loadOk(request, project, fileOf(project, ['a', 'b'].map((id, i) => remark(id, 1000 + 3000 * i, { blind: true }))));
  await openReview(page, project);
  const a = card(page, 'a'), b = card(page, 'b');
  for (const [field, value] of [['target', 'none'], ['kind', 'aside'], ['keep', 'yes']]) await choice(a, field, value).click();
  await tabTo(page, b.locator('[data-act=reject]'));
  await page.keyboard.press('Enter');
  await expect(b.locator('[data-act=skip]')).toBeVisible();
  await page.keyboard.press('Enter');
  await expectUnstored(page, request, project, 'a');
  await expect(b.locator('[data-act=skip]')).toBeVisible();
});

test('page: Enter does not save an open edit once another card is selected', async ({ page, request }) => {
  const project = await newProject(request, 'enter-edit');
  await loadOk(request, project, fileOf(project, ['a', 'b', 'c'].map((id, i) => remark(id, 1000 + 3000 * i))));
  await openReview(page, project);
  const a = card(page, 'a'), b = card(page, 'b');
  await a.locator('[data-act=edit]').click();
  await choice(a, 'kind', 'aside').click();
  await tabTo(page, b.locator('[data-act=accept]'));
  await page.keyboard.press('Enter');
  await stored(request, project, 'b', 'accepted');
  await expect(card(page, 'c')).toHaveClass(/sel/);
  await expect(b.locator('.state')).toHaveText('accepted');               // drawn again, so the next Enter is not pressed on its old button
  await page.keyboard.press('Enter');
  await expectUnstored(page, request, project, 'a');
  await expect(choice(a, 'kind', 'aside')).toBeChecked();                 // the edit is still open, as it was left
});

test('page: a name typed right after a click on "an object" goes into its field', async ({ page, request }) => {
  const project = await newProject(request, 'type-name');
  await loadOk(request, project, fileOf(project, [remark('a', 1000, { blind: true }), remark('b', 4000, { blind: true }), remark('c', 7000, {}, { object: null })]));
  await openReview(page, project);
  const a = card(page, 'a'), b = card(page, 'b'), c = card(page, 'c');
  for (const [el, id, click] of [[a, 'a', () => choice(a, 'target', 'object').click()], [b, 'b', () => clickWords(b, 'an object')]]) {
    await click();
    await page.keyboard.type('desk');
    await expect(el.locator('.objectName')).toHaveValue('desk');
    await expect(page.locator('[data-act=reason]')).toHaveCount(0);
    await expectUnstored(page, request, project, id);
    await choice(el, 'kind', 'note').click();
    await choice(el, 'keep', 'yes').click();
    await el.locator('.save').click();
    expect((await stored(request, project, id, 'edited')).review).toMatchObject({ target: 'object', object: 'desk', kind: 'note', keep: true, shownFirst: 'blind' });
  }
  // the edit form of a card whose proposal is shown; chosen with an arrow key, the focus stays on the choice
  await c.locator('[data-act=edit]').click();
  await expect(choice(c, 'target', 'none')).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(choice(c, 'target', 'object')).toBeChecked();
  await expect(choice(c, 'target', 'object')).toBeFocused();
  await expect(c.locator('.objectName')).toBeVisible();
  await choice(c, 'target', 'none').click();
  await choice(c, 'target', 'object').click();
  await page.keyboard.type('desk');
  await page.keyboard.press('Enter');
  expect((await stored(request, project, 'c', 'edited')).review).toMatchObject({ target: 'object', object: 'desk' });
});

test('page: while a blind remark waits A, E and D do nothing, the delete menu keeps its keys, and afterwards all work', async ({ page, request }) => {
  const project = await newProject(request, 'phase-keys');
  await loadOk(request, project, fileOf(project, [remark('a', 1000, { blind: true }), remark('b', 4000, { blind: true }), remark('c', 7000), remark('d', 9000), remark('e', 11000)]));
  await openReview(page, project);
  const a = card(page, 'a'), b = card(page, 'b'), c = card(page, 'c'), d = card(page, 'd'), e = card(page, 'e');
  await choice(a, 'target', 'region').click();
  for (const key of ['a', 'd', 's', '4']) await page.keyboard.press(key);
  await expect(page.locator('[data-act=reason]')).toHaveCount(0);
  await expectUnstored(page, request, project, 'a');
  await page.keyboard.press('e');
  await page.keyboard.press('ArrowDown');
  await expect(choice(a, 'target', 'region')).toBeChecked();
  await expect(b).toHaveClass(/sel/);
  await expect(b.locator('input:checked')).toHaveCount(0);

  await expect(a.locator('[data-act=reject]')).toHaveAttribute('title', 'delete it');
  await a.locator('[data-act=reject]').click();
  await page.keyboard.press('Escape');
  await expect(choice(a, 'target', 'region')).toBeChecked();
  await a.locator('[data-act=reject]').click();
  await page.keyboard.press('s');
  expect((await stored(request, project, 'a', 'rejected')).review).toMatchObject({ kind: null, target: null, object: null, shownFirst: 'blind' });
  await b.locator('[data-act=reject]').click();
  await page.keyboard.press('1');
  expect((await stored(request, project, 'b', 'rejected')).review).toMatchObject({ kind: 'aside', target: 'tool-talk', shownFirst: 'blind' });

  await expect(c).toHaveClass(/sel/);
  await page.keyboard.press('a');
  await stored(request, project, 'c', 'accepted');
  await expect(d).toHaveClass(/sel/);
  await page.keyboard.press('d');
  await stored(request, project, 'd', 'rejected');
  await page.keyboard.press('s');
  await expect(e).toHaveClass(/sel/);
  await page.keyboard.press('e');
  await expect(e.locator('form')).toBeVisible();
});

test('page: a second click on "an object" lets a name be typed over the old one', async ({ page, request }) => {
  const project = await newProject(request, 'retype-name');
  await loadOk(request, project, fileOf(project, [remark('a', 1000, { blind: true })]));
  await openReview(page, project);
  const a = card(page, 'a');
  await choice(a, 'target', 'object').click();
  await page.keyboard.type('old desk');
  await choice(a, 'kind', 'note').click();
  await choice(a, 'keep', 'yes').click();
  await choice(a, 'target', 'object').click();
  await page.keyboard.type('rug');
  await expect(a.locator('.objectName')).toHaveValue('rug');
  await page.keyboard.press('Enter');
  expect((await stored(request, project, 'a', 'edited')).review).toMatchObject({ target: 'object', object: 'rug', kind: 'note', keep: true, shownFirst: 'blind' });
});
