// Proposed notes drawn in the room (?derived=1), in an emulated headset (IWER) worn by somebody who sits on a chair. The
// tests read the marks, the lines and the texts from the scene, and what the server stored. The room and the proposals are
// made up (test/fixtures/derived-room.mjs).
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { API, openProject, uploadAsset, prepareRecording, markerCount, listAnnotations, aimCamera, lockPointer, recordWithMouse } from './helpers.js';
import { SEAT, THINGS, roomFile, proposalsFor } from './fixtures/derived-room.mjs';
import { writeToneWav } from './fixtures/tone.js';

test.beforeEach(async ({ page }) => {
  test.setTimeout(120_000);
  await page.addInitScript({ path: 'node_modules/iwer/build/iwer.js' });
  await page.addInitScript((seat) => {
    const dev = new IWER.XRDevice(IWER.metaQuest3);
    dev.installRuntime({ forceInstall: true });
    dev.primaryInputMode = 'hand';
    dev.position.set(...seat); dev.quaternion.set(0, 0, 0, 1);
    window.__xr = dev;
  }, SEAT);
});

/** A project with the room, opened with the switch or without it; the proposals are loaded before the headset is put on. */
async function roomWith(page, request, name, { query = '&derived=1', file = {} } = {}) {
  const project = await openProject(page, request, name, query);
  const obj = test.info().outputPath('room.obj');
  fs.writeFileSync(obj, roomFile());
  const asset = await uploadAsset(page, request, project.id, obj);
  await expect.poll(() => page.evaluate((id) => Object.keys(window.__glossy.loaded.get(id).asset.transform || {}).length, asset.id)).toBeGreaterThan(0);   // the page has placed it
  if (file) await load(request, project, file);
  return project;
}
async function load(request, project, over = {}) {
  const res = await request.post(`${API}/api/projects/${project.id}/proposals`, { data: proposalsFor(project, over) });
  expect(res.status(), await res.text()).toBe(201);
}
async function enter(page) {
  await page.locator('#VRButton').click();
  await page.waitForFunction(() => window.__glossy.renderer.xr.isPresenting, null, { timeout: 15_000 });
}
const derived = (page) => page.evaluate(() => window.__glossy.derived);
/** Enters, waits for the marks and returns the drawn notes by the id of their remark. */
async function marksOf(page) {
  await enter(page);
  await expect.poll(async () => (await derived(page)).notes.length, { timeout: 10_000 }).toBeGreaterThan(0);
  return Object.fromEntries((await derived(page)).notes.map((n) => [n.id, n]));
}
const headTo = (page, at) => page.evaluate((at) => {
  const { x, y, z } = window.__xr.position, d = [at[0] - x, at[1] - y, at[2] - z], yaw = Math.atan2(-d[0], -d[2]) / 2, pitch = Math.atan2(d[1], Math.hypot(d[0], d[2])) / 2;
  window.__xr.quaternion.set(Math.cos(yaw) * Math.sin(pitch), Math.sin(yaw) * Math.cos(pitch), -Math.sin(yaw) * Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
}, at);
const AWAY = [0, 4, -0.5];                                       // steeply up and straight ahead, where there is no mark: the play area is faced as from a level head
const apart = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
/** Degrees between two points as seen from the chair. */
const angle = (a, b) => { const [u, v] = [a, b].map((p) => p.map((n, i) => n - SEAT[i])); return Math.acos(Math.min(1, u.reduce((s, n, i) => s + n * v[i], 0) / Math.hypot(...u) / Math.hypot(...v))) * 180 / Math.PI; };
/** Where a point is from the chair, degrees to the right of straight ahead and up. */
const seen = (p) => { const [x, y, z] = p.map((v, i) => v - SEAT[i]); return { x: Math.atan2(x, -z) * 180 / Math.PI, y: Math.atan2(y, Math.hypot(x, z)) * 180 / Math.PI }; };
async function eventsOf(page, request, project, kind) {
  await page.evaluate(() => window.__glossy.log.flush());
  return (await (await request.get(`${API}/api/projects/${project.id}/events`)).json()).filter((e) => e.kind === kind).map((e) => e.data);
}
const text = (id) => proposalsFor({ id: '' }).remarks.find((r) => r.id === id).text;
/** The balls of spoken notes, saved or on their way, that are drawn: the spheres with a marker's radius that are visible, with everything they are in. */
const balls = (page) => page.evaluate(() => { let n = 0; window.__glossy.scene.traverseVisible((o) => { if (o.isMesh && o.geometry.type === 'SphereGeometry' && o.geometry.parameters.radius === 0.06) n++; }); return n; });
/** A spoken note that was stored before, at `at`, with two seconds of sound. */
async function earlierNote(request, project, at) {
  const wav = writeToneWav(test.info().outputPath('earlier.wav'), 2);
  const res = await request.post(`${API}/api/projects/${project.id}/annotations`, { multipart: { audio: { name: 'clip.wav', mimeType: 'audio/wav', buffer: fs.readFileSync(wav) }, x: String(at[0]), y: String(at[1]), z: String(at[2]), author: 'Earlier', consent: 'true', durationMs: '2000' } });
  expect(res.ok()).toBe(true);
  return (await res.json()).id;
}

const KEPT = ['one-thing', 'same-thing-again', 'part', 'absent-spot', 'absent-stretch', 'absent-nowhere', 'several-one-told', 'several-alike'];

test('with the switch the headset draws each kept proposal, none that is not kept, and none for a thing the scene does not have, which is logged once', async ({ page, request }) => {
  const project = await roomWith(page, request, 'derived-marks');
  const notes = await marksOf(page);
  expect(Object.keys(notes)).toEqual(KEPT);
  expect(Object.values(notes).map((n) => n.marks.length)).toEqual([1, 1, 1, 1, 2, 1, 3, 2]);   // the last is about three things, and one of them has the mark of its part
  const seen = await page.evaluate(() => { let n = 0; window.__glossy.scene.traverseVisible((o) => { if (o.name === 'derived-mark') n++; }); return n; });
  expect(seen).toBe(12);
  // another load comes over the socket: a kept proposal more, and the unknown thing is not logged again
  const { remarks } = proposalsFor(project), more = { ...remarks[0], id: 'one-more', t0: 40000, t1: 41000, proposal: { ...remarks[0].proposal, object: 'chest' } };
  await load(request, project, { remarks: [...remarks, more] });
  await expect.poll(async () => (await derived(page)).notes.map((n) => n.id), { timeout: 10_000 }).toEqual([...KEPT, 'one-more']);
  expect(await eventsOf(page, request, project, 'derived:unknown-thing')).toEqual([{ id: 'unknown-thing', thing: 'piano' }]);
});

/** What a person does with a remark at the review page, sent as that page sends it. */
async function review(request, project, id, body) {
  const url = `${API}/api/projects/${project.id}/proposals`, { rev } = (await (await request.get(url)).json()).find((r) => r.id === id);
  const res = await request.patch(`${url}/${id}`, { data: { rev, ...body } });
  expect(res.status(), await res.text()).toBe(200);
}
const drawnIds = async (page) => (await derived(page)).notes.map((n) => n.id);

test('a blind remark that nobody has judged yet is not drawn, and it is drawn once it was judged', async ({ page, request }) => {
  const { remarks } = proposalsFor({ id: '' }), blind = { ...remarks[0], id: 'blind-one', t0: 40000, t1: 41000, blind: true };
  const project = await roomWith(page, request, 'derived-blind', { file: { remarks: [remarks[0], blind] } });
  await marksOf(page);
  expect(await drawnIds(page)).toEqual(['one-thing']);
  await page.waitForTimeout(1000);
  expect(await drawnIds(page)).toEqual(['one-thing']);
  await review(request, project, 'blind-one', { action: 'edit', target: 'object', object: 'pot', kind: 'note', keep: true, shown_first: 'blind' });
  await load(request, project, { remarks: [remarks[0], blind] });    // the page reads the list again
  await expect.poll(() => drawnIds(page), { timeout: 10_000 }).toEqual(['one-thing', 'blind-one']);
});

test('what is drawn follows the reviews that come in while the headset is on: deleted, not to be kept, corrected, accepted and reopened', async ({ page, request }) => {
  const project = await roomWith(page, request, 'derived-reviews'), before = await marksOf(page);
  const without = async (gone) => expect.poll(() => drawnIds(page), { timeout: 10_000 }).toEqual(KEPT.filter((id) => !gone.includes(id)));
  await review(request, project, 'one-thing', { action: 'reject' });
  await without(['one-thing']);
  await review(request, project, 'several-alike', { action: 'edit', keep: false });
  await without(['one-thing', 'several-alike']);
  await review(request, project, 'one-thing', { action: 'reopen' });
  await without(['several-alike']);
  const noteOf = async (id) => (await derived(page)).notes.find((n) => n.id === id);
  // another thing and other words: off the point that was proposed, and without the name of the part
  await review(request, project, 'part', { action: 'edit', target: 'object', object: 'chest', text: 'in the chest we hid the biscuits' });
  await expect.poll(async () => (await noteOf('part')).marks.map((m) => m.thing), { timeout: 10_000 }).toEqual(['chest']);
  expect((await noteOf('part')).label).toBeNull();
  await headTo(page, (await noteOf('part')).marks[0].at);
  await expect.poll(async () => (await derived(page)).card?.rows.join(' '), { timeout: 5000 }).toBe('in the chest we hid the biscuits');
  await headTo(page, AWAY);
  // other words only, and the word that it is about something that is not there: it stays at its point
  await review(request, project, 'absent-spot', { action: 'edit', target: 'absent', text: 'a clock hung there' });
  await headTo(page, before['absent-spot'].marks[0].at);
  await expect.poll(async () => (await derived(page)).card?.rows.join(' '), { timeout: 10_000 }).toBe('clock a clock hung there');
  expect((await noteOf('absent-spot')).marks.map((m) => m.at)).toEqual(before['absent-spot'].marks.map((m) => m.at));
  await review(request, project, 'several-one-told', { action: 'accept' });
  await expect.poll(async () => (await (await request.get(`${API}/api/projects/${project.id}/proposals?state=accepted`)).json()).length).toBe(1);
  await page.waitForTimeout(1000);
  await without(['several-alike']);
});

test('a proposal without a point that a person corrects to a spot or to something not there keeps its mark on its thing; a kept remark that names nothing is logged once', async ({ page, request }) => {
  const { remarks } = proposalsFor({ id: '' }), one = (id, t0, object) => ({ ...remarks[0], id, t0, t1: t0 + 500, proposal: { kind: 'note', keep: true, ...(object ? { object } : {}) } });
  const project = await roomWith(page, request, 'derived-no-place', { file: { remarks: [one('pot', 0, 'pot'), one('chest', 1000, 'chest'), one('nothing', 2000)] } });
  await marksOf(page);
  const on = async (id) => { const n = (await derived(page)).notes.find((n) => n.id === id); return n ? n.marks.map((m) => m.thing) : null; };
  const wordsAt = async (id) => { await headTo(page, AWAY); await headTo(page, (await derived(page)).notes.find((n) => n.id === id).marks[0].at); await expect.poll(async () => { const { card } = await derived(page); return card?.id === id ? card.rows.join(' ') : null; }, { timeout: 10_000 }).toBe(`the corrected ${id}`); };
  await review(request, project, 'pot', { action: 'edit', target: 'region', text: 'the corrected pot' });
  await review(request, project, 'chest', { action: 'edit', target: 'absent', text: 'the corrected chest' });
  await page.waitForTimeout(1000);                                 // the page has read the list again
  expect([await on('pot'), await on('chest'), await on('nothing')]).toEqual([['pot'], ['chest'], null]);
  await wordsAt('pot'); await wordsAt('chest');
  expect(await eventsOf(page, request, project, 'derived:no-place')).toEqual([{ id: 'nothing' }]);     // once, although the marks were made three times
  expect(await eventsOf(page, request, project, 'derived:unknown-thing')).toEqual([]);
});

test('a stored remark of another shape is skipped: the others are drawn, and the frames go on', async ({ page, request }) => {
  const project = await roomWith(page, request, 'derived-shapes');
  // rows as a database from before the server's check can hold them
  const odd = [{ points: {} }, { part: 5 }, { objects: 'pot' }, { points: [{ on: 'pot', at: [0, 1] }] }, { points: ['pot'] }, { absent: { name: 'clock' } }];
  let answers = 0;
  await page.route(`**/api/projects/${project.id}/proposals`, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const answer = await route.fetch(), list = await answer.json(); answers++;
    await route.fulfill({ response: answer, json: [...odd.map((keys, i) => ({ ...list[0], id: `odd-${i}`, proposal: { kind: 'note', keep: true, object: 'pot', ...keys } })), { ...list[0], id: 'odd-text', text: 7 }, { ...list[0], id: 'odd-none', proposal: null }, ...list] });
  });
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await enter(page);                                             // the page reads the list again: until now it had the one without the odd rows
  await expect.poll(() => answers, { timeout: 10_000 }).toBeGreaterThan(0);
  const frames = () => page.evaluate(() => window.__glossy.frames), then = await frames();
  await page.waitForTimeout(1500);
  expect(await frames()).toBeGreaterThan(then + 2);
  expect(await drawnIds(page)).toEqual(KEPT);
  expect(errors).toEqual([]);
});

test('each mark stands where its proposal says: at its point, or on its thing where the wearer sees it; and marks keep apart', async ({ page, request }) => {
  await roomWith(page, request, 'derived-places');
  const notes = await marksOf(page), at = (id, i = 0) => notes[id].marks[i].at;
  // with points
  expect(apart(at('part'), [1.6, 1.5, -2.45])).toBeLessThan(1e-3);
  expect(apart(at('absent-spot'), [0.3, 2.0, -3])).toBeLessThan(1e-3);
  expect(apart(at('absent-stretch', 0), [-3, 1.1, -1.4])).toBeLessThan(1e-3);
  expect(apart(at('absent-stretch', 1), [-1.1, 1.1, -3])).toBeLessThan(1e-3);
  expect(notes['absent-stretch'].lines).toBe(1);
  // on the surface of the thing, and the first thing the wearer's look meets there
  const onThing = async (id, i, thing) => {
    const mark = notes[id].marks[i], { centre, size } = THINGS[thing];
    expect(mark.thing).toBe(thing);
    const out = mark.at.map((v, k) => Math.abs(v - centre[k]) - size[k] / 2);
    expect(Math.max(...out), `${id} on ${thing}: ${mark.at}`).toBeLessThan(0.002);                    // not off it
    expect(Math.max(...out), `${id} in ${thing}: ${mark.at}`).toBeGreaterThan(-0.002);                // and not inside it
    await headTo(page, mark.at);
    await expect.poll(() => page.evaluate(() => window.__glossy.aimPoint(window.__glossy.camera).objectId), { timeout: 5000 }).toBe(thing);
  };
  await onThing('one-thing', 0, 'pot');
  for (const [i, thing] of ['cup', 'jug', 'plate'].entries()) await onThing('several-one-told', i, thing);
  for (const [i, thing] of ['table', 'chest'].entries()) await onThing('several-alike', i, thing);
  // no point: on the wall it names
  expect(at('absent-nowhere')[0]).toBeCloseTo(3, 2);
  // several things: joined, and the main one told apart only when the words do so
  expect([notes['several-one-told'].lines, notes['several-alike'].lines]).toEqual([2, 2]);
  const looks = (id) => notes[id].marks.map((m) => ({ wide: angle(m.at, [m.at[0], m.at[1] + m.radius, m.at[2]]), hollow: m.hollow })), [cup, jug, plate] = looks('several-one-told'), alike = looks('several-alike');
  expect([cup.hollow, jug.hollow, plate.hollow]).toEqual([false, true, true]);
  expect(cup.wide).toBeGreaterThan(1.3 * Math.max(jug.wide, plate.wide));
  expect(alike.map((m) => m.hollow)).toEqual([false, false]);
  expect(Math.max(...alike.map((m) => m.wide)) / Math.min(...alike.map((m) => m.wide))).toBeLessThan(1.2);
  // a head can choose between any two
  const all = Object.values(notes).flatMap((n) => [...n.marks, ...n.beads].map((m) => m.at));
  expect(Math.min(...all.flatMap((a, i) => all.slice(i + 1).map((b) => angle(a, b))))).toBeGreaterThan(3.9);
  // the names that stay
  expect(Object.fromEntries(Object.entries(notes).filter(([, n]) => n.label).map(([id, n]) => [id, n.label.text]))).toEqual({ part: 'the top shelf', 'absent-spot': 'clock', 'absent-stretch': 'long bench', 'absent-nowhere': 'birdcage' });
  for (const [id, near] of [['part', at('part')], ['absent-spot', at('absent-spot')], ['absent-nowhere', at('absent-nowhere')], ['absent-stretch', [-2.05, 1.1, -2.2]]]) expect(angle(notes[id].label.at, near), id).toBeLessThan(9);
});

test('a mark with a point stands at it, also close to another one; a mark without a point keeps clear of both', async ({ page, request }) => {
  const { remarks } = proposalsFor({ id: '' }), points = [[0.3, 2.0, -3], [0.3, 2.0, -3], [0.3, 2.1, -3]];
  const near = points.map((at, i) => ({ id: `near-${i}`, t0: 1000 * i, t1: 1000 * i + 500, text: `the clock, ${i}`, proposal: { kind: 'note', keep: true, object: 'wall-north', points: [{ on: 'wall-north', at }] } }));
  const stretch = { id: 'short', t0: 5000, t1: 6000, text: 'a short shelf', proposal: { kind: 'note', keep: true, object: 'wall-north', absent: 'shelf', points: [{ on: 'wall-north', at: [-1.5, 1.6, -3] }, { on: 'wall-north', at: [-1.35, 1.6, -3] }] } };
  const pot = [remarks[0], { ...remarks[0], id: 'pot-again', t0: 7000, t1: 8000 }].map((r) => ({ ...r })), onPot = { id: 'pot-point', t0: 9000, t1: 9500, text: 'this crack', proposal: { kind: 'note', keep: true, object: 'pot', points: [{ on: 'pot', at: [-0.5, 0.9, -1.375] }] } };
  await roomWith(page, request, 'derived-close', { file: { remarks: [...near, stretch, ...pot, onPot] } });
  const notes = await marksOf(page), at = (id, i = 0) => notes[id].marks[i].at;
  points.forEach((p, i) => expect(apart(at(`near-${i}`), p), `near-${i}`).toBeLessThan(1e-3));
  expect(apart(at('short', 0), [-1.5, 1.6, -3])).toBeLessThan(1e-3); expect(apart(at('short', 1), [-1.35, 1.6, -3])).toBeLessThan(1e-3);
  expect(apart(at('pot-point'), [-0.5, 0.9, -1.375])).toBeLessThan(1e-3);
  const onThePot = ['one-thing', 'pot-again', 'pot-point'].map((id) => at(id));
  expect(Math.min(...onThePot.flatMap((a, i) => onThePot.slice(i + 1).map((b) => angle(a, b))))).toBeGreaterThan(3.9);
});

test('a mark without a point stands on top of a thing that ends below the eyes, near the middle of the top, and never on what is between its legs', async ({ page, request }) => {
  const about = (id, object, t0) => ({ id, t0, t1: t0 + 500, text: `about the ${object}`, proposal: { kind: 'note', keep: true, object } });
  await roomWith(page, request, 'derived-on-top', { file: { remarks: [about('bench', 'bench', 0), about('bench-again', 'bench', 1000), about('table', 'table', 2000), about('chest', 'chest', 3000), about('cupboard', 'cupboard', 4000)] } });
  const notes = await marksOf(page), top = (thing) => { const { centre: [x, y, z], size } = THINGS[thing]; return [x, y + size[1] / 2, z]; };
  for (const [id, thing] of [['bench', 'bench'], ['bench-again', 'bench'], ['table', 'table'], ['chest', 'chest']]) {
    const at = notes[id].marks[0].at, [x, y, z] = top(thing), { size } = THINGS[thing];
    expect(Math.abs(at[1] - y), `${id} at the height of the top`).toBeLessThan(0.002);
    expect(Math.abs(at[0] - x), id).toBeLessThan(size[0] / 2); expect(Math.abs(at[2] - z), id).toBeLessThan(size[2] / 2);
  }
  for (const thing of ['bench', 'table', 'chest']) expect(angle(notes[thing].marks[0].at, top(thing)), thing).toBeLessThan(3);
  expect(angle(notes.bench.marks[0].at, notes['bench-again'].marks[0].at)).toBeGreaterThan(3.9);
  // a thing that reaches above the eyes has its mark in the middle of what is seen of it
  expect(notes.cupboard.marks[0].at[1]).toBeLessThan(1.4); expect(notes.cupboard.marks[0].at[1]).toBeGreaterThan(0.5);
});

test('a mark without a point keeps off the place where a side arrow comes up, and stays on its thing', async ({ page, request }) => {
  await roomWith(page, request, 'derived-off-arrow', { file: { remarks: [{ id: 'locker', t0: 0, t1: 500, text: 'the key was lost', proposal: { kind: 'note', keep: true, object: 'locker' } }] } });
  const { at } = (await marksOf(page)).locker.marks[0], { x, y } = seen(at), { centre, size } = THINGS.locker;
  expect(Math.abs(x + 50) > 2.4 + 1.2 || Math.abs(y) > 2.4 + 1.2, `the mark is ${x} to the right and ${y} up`).toBe(true);   // half an arrow, and half a mark
  expect(Math.max(...at.map((v, k) => Math.abs(v - centre[k]) - size[k] / 2))).toBeLessThan(0.002);
  await headTo(page, at);
  await expect.poll(async () => (await derived(page)).card?.id, { timeout: 5000 }).toBe('locker');
});

/** Three things in a row, each with a proposal of its own, and one proposal about all three. The marks of the last two stand close together. */
const ROW = [['pot', undefined], ['cup', [0.1, 0.85, -1.35]], ['jug', [0.33, 0.9, -1.55]]].map(([object, at], i) => ({ id: `the-${object}`, t0: 1000 * i, t1: 1000 * i + 500, text: `about the ${object} alone`, proposal: { kind: 'note', keep: true, object, ...(at ? { points: [{ on: object, at }] } : {}) } }))
  .concat({ id: 'all-three', t0: 9000, t1: 9900, text: 'these three came together', proposal: { kind: 'note', keep: true, object: 'pot', objects: ['pot', 'cup', 'jug'], main_told: false } });

test('a proposal about several things puts no second mark on a thing that has one: its line runs to the marks there, and the head finds it at the small marks of the line', async ({ page, request }) => {
  await roomWith(page, request, 'derived-row', { file: { remarks: ROW.toReversed() } });
  await marksOf(page);
  const notes = Object.fromEntries((await derived(page)).notes.map((n) => [n.id, n])), all = notes['all-three'];
  const inScene = (name) => page.evaluate((name) => { let n = 0; window.__glossy.scene.traverseVisible((o) => { if (o.name === name) n++; }); return n; }, name);
  expect(await inScene('derived-mark')).toBe(3);
  expect(all.marks).toEqual([]); expect(all.lines).toBe(2); expect(all.beads.length).toBe(2);
  const [pot, cup, jug] = ['pot', 'cup', 'jug'].map((t) => notes[`the-${t}`].marks[0].at), middle = (a, b) => a.map((v, i) => (v + b[i]) / 2);
  // on the line where there is room; above it, on a short line of its own, where there is not
  expect(angle(cup, jug)).toBeLessThan(8);
  expect(apart(all.beads[0].at, middle(pot, cup))).toBeLessThan(1e-3);
  expect(all.beads[1].at[1]).toBeGreaterThan(middle(cup, jug)[1] + 0.05);
  expect(await inScene('derived-line')).toBe(3);
  for (const bead of all.beads) {
    expect(Math.min(...[pot, cup, jug].map((at) => angle(bead.at, at)))).toBeGreaterThan(3.9);
    expect(bead.radius / Math.hypot(...bead.at.map((v, i) => v - SEAT[i]))).toBeLessThan(0.7 * notes['the-pot'].marks[0].radius / Math.hypot(...pot.map((v, i) => v - SEAT[i])));
  }
  for (const [at, id] of [[pot, 'the-pot'], [all.beads[0].at, 'all-three'], [cup, 'the-cup'], [all.beads[1].at, 'all-three'], [jug, 'the-jug']]) {
    await headTo(page, AWAY);
    await expect.poll(async () => (await derived(page)).card, { timeout: 5000 }).toBeNull();
    await headTo(page, at);
    await expect.poll(async () => (await derived(page)).card?.id, { timeout: 5000 }).toBe(id);
  }
});

test('a proposal about several things keeps every point it was given and its main mark, also on a thing that has the mark of another proposal', async ({ page, request }) => {
  const one = (id, t0, object, at) => ({ id, t0, t1: t0 + 500, text: `about ${id}`, proposal: { kind: 'note', keep: true, object, ...(at ? { points: [{ on: object, at }] } : {}) } });
  const several = (id, t0, objects, more) => ({ id, t0, t1: t0 + 500, text: `about ${id}`, proposal: { kind: 'note', keep: true, object: objects[0], objects, ...more } });
  const left = [-1.2, 1.9, -3], right = [1.2, 1.9, -3], beside = [1.6, 1.5, -2.45], ends = [[-0.6, 2.3, -3], [0.6, 2.3, -3]];
  await roomWith(page, request, 'derived-several-points', { file: { remarks: [
    one('left', 0, 'wall-north', left), one('the-chest', 1000, 'chest'), one('the-pot', 2000, 'pot'),
    several('right-and-chest', 3000, ['chest', 'wall-north'], { main_told: false, points: [{ on: 'wall-north', at: right }] }),
    several('pot-first', 4000, ['pot', 'plate'], { main_told: true }),
    several('and-a-spot', 5000, ['jug', 'cup'], { points: [{ on: 'cupboard', at: beside }] }),
    several('two-on-the-wall', 6000, ['chest', 'wall-north'], { main_told: false, points: ends.map((at) => ({ on: 'wall-north', at })) }),
  ] } });
  const notes = await marksOf(page), of = (id) => notes[id].marks.map((m) => m.thing);
  // the point is drawn, also where the wall has another mark; the chest, which has one and no point here, gets none
  expect(of('right-and-chest')).toEqual(['wall-north']);
  expect(apart(notes['right-and-chest'].marks[0].at, right)).toBeLessThan(1e-3);
  expect(apart(notes.left.marks[0].at, left)).toBeLessThan(1e-3);
  expect(notes['right-and-chest'].lines).toBe(1);
  expect(apart(notes['right-and-chest'].beads[0].at, right.map((v, i) => (v + notes['the-chest'].marks[0].at[i]) / 2))).toBeLessThan(1e-3);   // the line runs from the chest's mark to this point
  // the main one is larger and full, beside the mark that the pot has already
  expect(of('pot-first')).toEqual(['pot', 'plate']);
  const wide = (m) => angle(m.at, [m.at[0], m.at[1] + m.radius, m.at[2]]), [main, lesser] = notes['pot-first'].marks, [other] = notes['the-pot'].marks;
  expect([main.hollow, lesser.hollow]).toEqual([false, true]);
  expect(wide(main)).toBeGreaterThan(1.3 * wide(other)); expect(wide(main)).toBeGreaterThan(1.3 * wide(lesser));
  expect(angle(main.at, other.at)).toBeGreaterThan(3.9);
  // a point on a thing that is not among the several
  expect(of('and-a-spot')).toEqual(['jug', 'cup', 'cupboard']);
  expect(apart(notes['and-a-spot'].marks[2].at, beside)).toBeLessThan(1e-3);
  // two points on one of the several things: both are drawn, and the line runs from the chest's mark through the two
  expect(of('two-on-the-wall')).toEqual(['wall-north', 'wall-north']);
  notes['two-on-the-wall'].marks.forEach((m, i) => expect(apart(m.at, ends[i]), `point ${i + 1}`).toBeLessThan(1e-3));
  expect(notes['two-on-the-wall'].lines).toBe(2);
});

test('the words show on one card for the mark the head rests on and for no other; when the head leaves, the card goes and the look is stored', async ({ page, request }) => {
  const project = await roomWith(page, request, 'derived-look');
  await prepareRecording(page, 'Seated');
  await page.waitForFunction(() => window.__glossy.recorder.stream, null, { timeout: 10_000 });
  await page.evaluate(() => { for (const track of window.__glossy.recorder.stream.getAudioTracks()) track.enabled = false; });   // nobody speaks
  await headTo(page, AWAY);
  await enter(page);
  await expect.poll(async () => (await derived(page)).notes.length, { timeout: 10_000 }).toBe(KEPT.length);
  expect((await derived(page)).card).toBeNull();
  const notes = Object.fromEntries((await derived(page)).notes.map((n) => [n.id, n]));
  /** The card of this remark, once it is there. */
  const cardOf = async (id) => { await expect.poll(async () => (await derived(page)).card?.id, { timeout: 5000 }).toBe(id); return (await derived(page)).card; };
  await headTo(page, notes['one-thing'].marks[0].at);
  const card = await cardOf('one-thing');
  expect(card.rows.join(' ')).toBe(text('one-thing'));
  expect(angle(card.at, notes['one-thing'].marks[0].at)).toBeLessThan(20);
  const drawn = await page.evaluate(() => {                      // the texts in the scene, and the letters in the card's picture
    const cards = [], labels = []; let white = 0;
    window.__glossy.scene.traverseVisible((o) => { if (o.name === 'derived-card') cards.push(o); if (o.name === 'derived-label') labels.push(o); });
    const c = cards[0].material.map.image, px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    for (let i = 0; i < px.length; i += 4) if (px[i] > 200 && px[i + 1] > 200 && px[i + 2] > 200) white++;
    return { cards: cards.length, labels: labels.length, white };
  });
  expect(drawn).toMatchObject({ cards: 1, labels: 4 });
  expect(drawn.white).toBeGreaterThan(1000);
  // while the page only listens, the aim mark shows when the head is on no mark, and not while it rests on one, beside it either
  await expect.poll(() => page.evaluate(() => window.__glossy.session.listening), { timeout: 15_000 }).toBe(true);
  const aimMark = () => page.evaluate(() => window.__glossy.cursor.visible && window.__glossy.cursor.kind === 'aim'), [x, y, z] = notes['one-thing'].marks[0].at;
  await expect.poll(aimMark, { timeout: 5000 }).toBe(false);
  await headTo(page, [x + 0.17, y, z]);                          // 4 degrees right of it: still at rest on it, and what is aimed at is the wall behind
  await page.waitForTimeout(1500);
  expect(await aimMark()).toBe(false);
  expect((await derived(page)).card?.id).toBe('one-thing');
  await headTo(page, [-1.2, 2.2, -3]);                           // the empty wall
  await expect.poll(aimMark, { timeout: 5000 }).toBe(true);
  await headTo(page, [x, y, z]);
  await expect.poll(aimMark, { timeout: 5000 }).toBe(false);
  await page.waitForTimeout(500);
  await headTo(page, AWAY);
  await expect.poll(async () => (await derived(page)).card, { timeout: 5000 }).toBeNull();
  const looks = await eventsOf(page, request, project, 'derived:look');
  expect(looks.map((l) => l.id)).toEqual(['one-thing', 'one-thing']);
  expect(looks[0].ms).toBeGreaterThan(1500); expect(looks[0].ms).toBeLessThan(30_000);
  // a named one: its name moves onto the card, above the words
  await headTo(page, notes.part.marks[0].at);
  const named = await cardOf('part');
  expect(named.rows[0]).toBe('the top shelf'); expect(named.rows.slice(1).join(' ')).toBe(text('part'));
  expect((await derived(page)).notes.find((n) => n.id === 'part').label).toBeNull();
  // the middle of a stretch is the stretch
  await headTo(page, [-2.05, 1.1, -2.2]);
  expect((await cardOf('absent-stretch')).rows.slice(1).join(' ')).toBe(text('absent-stretch'));
});

test('a mark that is straight ahead at entry shows no card until the head has stayed on it for 1.5 s, or has left it and come back; the look is stored as any other', async ({ page, request }) => {
  const { remarks } = proposalsFor({ id: '' }), ahead = [0, 1.2, -3], other = [-3, 1.3, -1.2];
  const spot = (id, on, at) => ({ ...remarks[0], id, proposal: { kind: 'note', keep: true, object: on, points: [{ on, at }] } });
  const project = await roomWith(page, request, 'derived-entry', { file: { remarks: [spot('ahead', 'wall-north', ahead), spot('other', 'wall-west', other)] } });
  await page.evaluate(() => {                                      // each frame of the headset: since when the marks are up, and which card shows
    window.__seen = [];
    const look = () => { const g = window.__glossy, { notes, card } = g.derived; if (notes.length) window.__seen.push([performance.now(), card?.id ?? null]); requestAnimationFrame(look); };
    requestAnimationFrame(look);
  });
  /** How long after the marks came up the first card came, ms. */
  const firstCard = async () => { await expect.poll(() => page.evaluate(() => window.__seen.some(([, id]) => id)), { timeout: 10_000 }).toBe(true); return page.evaluate(() => { const s = window.__seen; return s.find(([, id]) => id)[0] - s[0][0]; }); };
  await marksOf(page);
  expect(await firstCard()).toBeGreaterThan(1000);                 // the first frame with the marks is a slow one, and is seen here only when it is over
  expect((await derived(page)).card.id).toBe('ahead');
  await page.evaluate(() => window.__glossy.renderer.xr.getSession().end());
  await expect.poll(async () => (await derived(page)).notes, { timeout: 5000 }).toEqual([]);
  expect((await eventsOf(page, request, project, 'derived:look')).map((l) => l.id)).toEqual(['ahead']);
  // the next session: the head goes to another mark at once, whose card comes at once, and back
  await page.evaluate(() => { window.__seen.length = 0; });
  await marksOf(page);
  await headTo(page, other);
  await expect.poll(async () => (await derived(page)).card?.id, { timeout: 1200, intervals: [50] }).toBe('other');
  await headTo(page, ahead);
  await expect.poll(async () => (await derived(page)).card?.id, { timeout: 1200, intervals: [50] }).toBe('ahead');
  expect(await page.evaluate(() => window.__seen.find(([, id]) => id)[1])).toBe('other');
});

test('a mark that stands where the status panel is drawn can be seen: the panel is under it', async ({ page, request }) => {
  const { remarks } = proposalsFor({ id: '' }), at = [0, 1.2, -3];
  await roomWith(page, request, 'derived-over-panel', { file: { remarks: [{ ...remarks[0], proposal: { kind: 'note', keep: true, object: 'wall-north', points: [{ on: 'wall-north', at }] } }] } });
  await marksOf(page);
  await page.addStyleTag({ content: 'body > *:not([data-webxr_runtime]) { visibility: hidden !important; }' });   // the flat page's own controls, which lie over the picture
  const up = 9.5 * Math.PI / 180;
  await headTo(page, [0, SEAT[1] + 3.9 * Math.tan(up), -3]);       // the mark is 9.5 degrees under the middle of the view, on the first line of the panel
  await expect.poll(async () => (await derived(page)).card, { timeout: 5000 }).toBeNull();
  await page.waitForTimeout(500);
  const onPanel = await page.evaluate((at) => {                    // where the line from the eye to the mark goes through the panel, metres from its middle
    const g = window.__glossy, V = g.camera.position.constructor, panel = g.xrPanel.mesh, eye = new V().setFromMatrixPosition(g.renderer.xr.getCamera().cameras[0].matrixWorld);
    panel.updateWorldMatrix(true, false);
    const a = panel.worldToLocal(eye), b = panel.worldToLocal(new V(...at)), t = a.z / (a.z - b.z), rows = g.xrPanel.rows.length;
    return { drawn: panel.visible && rows > 0, x: a.x + (b.x - a.x) * t, down: 0.09375 - (a.y + (b.y - a.y) * t) };
  }, at);
  expect(onPanel.drawn).toBe(true); expect(Math.abs(onPanel.x)).toBeLessThan(0.2);
  expect(onPanel.down).toBeGreaterThan(0.005); expect(onPanel.down).toBeLessThan(0.045);
  const png = (await page.screenshot({ path: test.info().outputPath('mark-over-panel.png') })).toString('base64');
  const pink = await page.evaluate(async (png) => {
    const img = await createImageBitmap(await (await fetch('data:image/png;base64,' + png)).blob()), c = new OffscreenCanvas(img.width, img.height).getContext('2d');
    c.drawImage(img, 0, 0); const d = c.getImageData(0, 0, img.width, img.height).data; let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] > 230 && d[i + 1] > 60 && d[i + 1] < 120 && d[i + 2] > 190) n++;
    return n;
  }, png);
  expect(pink).toBeGreaterThan(50);
});

test('a card never covers the first line of the status panel, which says that nothing is recorded, also when the head dips and the panel goes above the line of sight', async ({ page, request }) => {
  const { remarks } = proposalsFor({ id: '' }), words = Array.from({ length: 80 }, (_, i) => `word${i}`).join(' ');
  const spot = (id, on, at) => ({ ...remarks[0], id, text: words, proposal: { kind: 'note', keep: true, object: on, points: [{ on, at }] } });
  const low = [0, 0.5, -0.75], level = [0.4, 1.3, -3], way = (yaw, pitch) => { const [y, p] = [yaw, pitch].map((d) => d * Math.PI / 180); return [SEAT[0] + Math.sin(y) * Math.cos(p), SEAT[1] + Math.sin(p), SEAT[2] - Math.cos(y) * Math.cos(p)]; };
  await roomWith(page, request, 'derived-card-off-notice', { file: { remarks: [spot('low', 'table', low), spot('level', 'wall-north', level)] } });
  await page.addStyleTag({ content: 'body > *:not([data-webxr_runtime]) { visibility: hidden !important; }' });
  await page.evaluate(() => document.querySelector('#VRButton').click());     // no name and no consent: nothing is recorded
  await expect.poll(async () => (await derived(page)).notes.length, { timeout: 15_000 }).toBe(2);
  /** The notice as drawn, and the parts of the view that the notice and the card take, seen from the head. */
  const view = () => page.evaluate(() => {
    const g = window.__glossy, V = g.camera.position.constructor, eye = g.renderer.xr.getCamera(), panel = g.xrPanel.mesh, rows = g.xrPanel.rows, lines = rows.filter((r) => r.kind === 'notice').length;
    let card = null; g.scene.traverseVisible((o) => { if (o.name === 'derived-card') card = o; });
    const box = (mesh, corners) => { mesh.updateWorldMatrix(true, false); const at = corners.map(([x, y]) => eye.worldToLocal(mesh.localToWorld(new V(x, y, 0)))).map((v) => [v.x / -v.z, v.y / -v.z]), [xs, ys] = [0, 1].map((k) => at.map((p) => p[k])); return { left: Math.min(...xs), right: Math.max(...xs), low: Math.min(...ys), high: Math.max(...ys) }; };
    const x = 0.25 - 40 * 0.5 / 1024, top = 0.09375 - 22 * 0.5 / 1024, end = top - lines * 56 * 0.5 / 1024;        // the lines of the notice in the panel's picture
    const notice = box(panel, [[-x, top], [x, top], [-x, end], [x, end]]), of = card && box(card, [[-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]]);
    return { first: rows[0]?.kind, above: g.xrPanel.above, panelUp: notice.low > 0, cardAbove: !!of && of.low + of.high > 0, covered: !!of && of.left < notice.right && of.right > notice.left && of.low < notice.high && of.high > notice.low };
  });
  const orange = async (name) => {                                 // pixels in the colour that only the notice has
    const png = (await page.screenshot({ path: test.info().outputPath(`${name}.png`) })).toString('base64');
    return page.evaluate(async (png) => {
      const img = await createImageBitmap(await (await fetch('data:image/png;base64,' + png)).blob()), c = new OffscreenCanvas(img.width, img.height).getContext('2d');
      c.drawImage(img, 0, 0); const d = c.getImageData(0, 0, img.width, img.height).data; let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] > 220 && d[i + 1] > 150 && d[i + 1] < 210 && d[i + 2] < 90) n++;
      return n;
    }, png);
  };
  const cardIs = (id) => expect.poll(async () => (await derived(page)).card?.id ?? null, { timeout: 5000 }).toBe(id);
  // the panel above and no card near: what the notice is when nothing is over it
  await headTo(page, way(-30, -28)); await cardIs(null);
  await expect.poll(async () => (await view()).panelUp, { timeout: 5000 }).toBe(true);
  await page.waitForTimeout(500);
  const plain = await orange('notice-alone');
  expect((await view()).first).toBe('notice'); expect(plain).toBeGreaterThan(200);
  // the head on a low mark, with the panel below the line of sight: the card goes up from the mark
  await headTo(page, way(0, 0)); await expect.poll(async () => (await view()).above, { timeout: 5000 }).toBe(false);
  await headTo(page, way(0, -22)); await cardIs('low'); await page.waitForTimeout(500);
  expect(await view()).toEqual({ first: 'notice', above: false, panelUp: false, cardAbove: true, covered: false });
  // the head dips by 6 degrees and is still on the mark: the panel comes up, and the card goes down
  await headTo(page, way(0, -28));
  await expect.poll(async () => (await view()).panelUp, { timeout: 5000 }).toBe(true);
  await page.waitForTimeout(500);
  expect((await derived(page)).card.id).toBe('low');
  expect(await view()).toEqual({ first: 'notice', above: true, panelUp: true, cardAbove: false, covered: false });
  expect(await orange('card-and-notice')).toBeGreaterThan(0.9 * plain);
  // a mark at the height of the eyes, with the head as far off it as the card stays, up, down and aside
  const { x, y } = seen(level);
  await headTo(page, way(0, 0));
  for (const [dx, dy] of [[0, 0], [0, 6], [0, -6], [6, 0], [-6, 0], [4, 4], [-4, 4]]) {
    await headTo(page, level); await cardIs('level');
    await headTo(page, way(x + dx, y + dy)); await page.waitForTimeout(300);
    expect((await derived(page)).card?.id, `${dx}, ${dy}`).toBe('level');
    expect(await view(), `${dx}, ${dy}`).toMatchObject({ first: 'notice', covered: false });
  }
});

test('a look holds no time without frames: it ends at the last frame before a gap, and when the headset session is hidden', async ({ page, request }) => {
  await page.addInitScript(() => {                                  // the emulated headset takes its frames from the page: held back, it delivers none
    const ask = window.requestAnimationFrame.bind(window), held = []; let holding = false;
    window.requestAnimationFrame = (run) => ask((at) => { if (holding) held.push(run); else run(at); });
    window.__holdFrames = (on) => { holding = on; if (!on) for (const run of held.splice(0)) window.requestAnimationFrame(run); };
  });
  const project = await roomWith(page, request, 'derived-look-gap'), notes = await marksOf(page);
  await headTo(page, AWAY);
  await expect.poll(async () => (await derived(page)).card, { timeout: 5000 }).toBeNull();
  const now = () => page.evaluate(() => performance.now());
  const looks = async () => (await eventsOf(page, request, project, 'derived:look')).filter((l) => l.id === 'part').map((l) => l.ms);
  const rest = async () => { await headTo(page, notes.part.marks[0].at); await expect.poll(async () => (await derived(page)).card?.id, { timeout: 5000 }).toBe('part'); };
  // no frame for 3 s in the middle
  const from = await now();
  await rest(); await page.waitForTimeout(1500);
  await page.evaluate(() => window.__holdFrames(true));
  const held = await now();
  await page.waitForTimeout(3000);
  await page.evaluate(() => window.__holdFrames(false));
  await expect.poll(async () => (await looks()).length, { timeout: 5000 }).toBe(1);
  const [first] = await looks();
  expect(first).toBeGreaterThan(1200); expect(first).toBeLessThanOrEqual(held - from + 20);
  // it goes on as a new look, which ends when the session is hidden, although the emulated headset still delivers frames
  const again = await now();
  await expect.poll(async () => (await derived(page)).card?.id, { timeout: 5000 }).toBe('part');
  await page.waitForTimeout(1000);
  await page.evaluate(() => window.__xr.updateVisibilityState('hidden'));
  const hidden = await now();
  await expect.poll(async () => (await looks()).length, { timeout: 5000 }).toBe(2);
  expect((await derived(page)).card).toBeNull();
  await page.waitForTimeout(2000);
  expect((await looks()).length).toBe(2);                           // and none begins while it is
  const [, second] = await looks();
  expect(second).toBeGreaterThan(900); expect(second).toBeLessThanOrEqual(hidden - again + 1000);   // the frames ran again up to a second before the page was asked
  // the page is hidden and no frame comes: the look is stored at once, not with the next frame
  await page.evaluate(() => window.__xr.updateVisibilityState('visible'));
  await expect.poll(async () => (await derived(page)).card?.id, { timeout: 5000 }).toBe('part');
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    window.__holdFrames(true);
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect((await looks()).length).toBe(3);
});

test('a row of the card ends only where the next word would not fit', async ({ page, request }) => {
  const { remarks } = proposalsFor({ id: '' }), text = 'the bar under it was for the feet';   // its first four words are 16 characters, where the page's search for the width changes its step
  await roomWith(page, request, 'derived-rows', { file: { remarks: [{ ...remarks[0], text }] } });
  await headTo(page, (await marksOf(page))['one-thing'].marks[0].at);
  await expect.poll(async () => (await derived(page)).card?.rows, { timeout: 5000 }).toEqual([text]);
});

test('a text of 20,000 characters without a space shows on the card within seconds, cut between characters', async ({ page, request }) => {
  const { remarks } = proposalsFor({ id: '' });
  // the cuneiform sign is much wider than what a half of its pair is drawn as, so a half would still fit where the pair does not
  const long = Array.from({ length: 10_000 }, (_, i) => 'ilmw'.slice(0, i % 5) + (i % 2 ? '🍲' : '𒐫')).join('').slice(0, 19_999), whole = long.isWellFormed() ? long : long.slice(0, -1);
  await roomWith(page, request, 'derived-long-word', { file: { remarks: [{ ...remarks[0], text: whole }] } });
  const { 'one-thing': note } = await marksOf(page);
  await headTo(page, AWAY);
  await expect.poll(async () => (await derived(page)).card, { timeout: 5000 }).toBeNull();
  await headTo(page, note.marks[0].at);
  const shows = page.waitForFunction(() => window.__glossy.derived.card, null, { timeout: 10_000 }).then(() => 'the card shows', () => 'no card');
  expect(await Promise.race([shows, new Promise((done) => setTimeout(done, 10_000, 'the page stands still'))])).toBe('the card shows');
  const { rows } = (await derived(page)).card, words = rows.join('').replace(/…$/, '');
  expect(rows.length).toBeGreaterThan(5); expect(rows.at(-1)).toMatch(/…$/);
  expect(whole.startsWith(words)).toBe(true);
  expect(rows.filter((r) => !r.isWellFormed())).toEqual([]);         // no half of a character pair
});

test('a card covers no mark of its own proposal and no side arrow, and it goes along when the head goes to another mark of the proposal', async ({ page, request }) => {
  const { remarks } = proposalsFor({ id: '' }), low = { id: 'by-the-arrow', t0: 50000, t1: 52000, text: 'the coats hung here in a long row', proposal: { kind: 'note', keep: true, object: 'wall-east', points: [{ on: 'wall-east', at: [3, 0.8, -1.2] }] } };
  const project = await roomWith(page, request, 'derived-card-place', { file: { remarks: [...remarks, low] } }), notes = await marksOf(page);
  const cardAt = async (id, i) => {
    const at = notes[id].marks[i].at;
    await headTo(page, at);
    await expect.poll(async () => { const { card } = await derived(page); return card?.id === id ? angle(card.at, at) : 99; }, { timeout: 5000 }).toBeLessThan(20);
    const { card } = await derived(page), c = seen(card.at);
    const covers = (o, half) => Math.abs(o.x - c.x) < card.wide / 2 + half && Math.abs(o.y - c.y) < card.high / 2 + half;
    expect(notes[id].marks.filter((m) => covers(seen(m.at), 0.9)).map((m) => m.thing), `${id} from its mark ${i}`).toEqual([]);
    return { card, covers };
  };
  const first = (await cardAt('several-one-told', 0)).card, last = (await cardAt('several-one-told', 2)).card;
  expect(angle(first.at, last.at)).toBeGreaterThan(5);
  expect((await eventsOf(page, request, project, 'derived:look')).filter((l) => l.id === 'several-one-told')).toEqual([]);   // still the same look
  await cardAt('several-alike', 0);
  // a mark just under the right side arrow, which stands 50 degrees to the right at the height of the eyes
  const { covers } = await cardAt('by-the-arrow', 0);
  await expect.poll(() => page.evaluate(() => window.__glossy.scene.getObjectByName('turn-arrow-right')?.visible), { timeout: 5000 }).toBe(true);
  expect(covers({ x: 50, y: 0 }, 2.4)).toBe(false);
});

test('the capitals on the card are about one degree high, and a long text is cut after ten rows on a card that is clear of its mark and of the side arrow', async ({ page, request }) => {
  const words = Array.from({ length: 120 }, (_, i) => `word${i}`).join(' ');
  const capitals = { id: 'capitals', t0: 0, t1: 500, text: 'HHHH', proposal: { kind: 'note', keep: true, object: 'pot' } }, long = { id: 'long', t0: 1000, t1: 1500, text: words, proposal: { kind: 'note', keep: true, object: 'wall-west', points: [{ on: 'wall-west', at: [-3, 1.15, -2.4] }] } };
  await roomWith(page, request, 'derived-card-size', { file: { remarks: [capitals, long] } });
  const notes = await marksOf(page);
  const cardOf = async (id) => { await headTo(page, notes[id].marks[0].at); await expect.poll(async () => (await derived(page)).card?.id, { timeout: 5000 }).toBe(id); return (await derived(page)).card; };
  const { high } = await cardOf('capitals');
  const share = await page.evaluate(() => {                       // of the picture's height, the rows of it that hold something of the letters
    let card = null; window.__glossy.scene.traverseVisible((o) => { if (o.name === 'derived-card') card = o; });
    const c = card.material.map.image, px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let rows = 0;
    for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) if (px[(y * c.width + x) * 4] > 128) { rows++; break; }
    return rows / c.height;
  });
  expect(high * share).toBeGreaterThan(0.9); expect(high * share).toBeLessThan(1.1);
  const card = await cardOf('long');
  expect(card.rows.length).toBe(10); expect(card.rows.at(-1)).toMatch(/…$/);
  expect(words.startsWith(card.rows.join(' ').replace(/ ?\w*…$/, ''))).toBe(true);
  const covers = ({ x, y }, half) => { const c = seen(card.at); return Math.abs(x - c.x) < card.wide / 2 + half && Math.abs(y - c.y) < card.high / 2 + half; };
  expect(covers(seen(notes.long.marks[0].at), 0.9)).toBe(false);
  expect(covers({ x: -50, y: 0 }, 2.4)).toBe(false);
});

test('a remark spoken in this pass is recorded, stored and said on the panel, and neither it nor an earlier note is drawn', async ({ page, request }) => {
  test.setTimeout(240_000);
  const project = await roomWith(page, request, 'derived-answer');
  const earlier = await earlierNote(request, project, [0.5, 1.4, -1]);
  await expect.poll(() => markerCount(page)).toBe(1);             // the page has the earlier note
  await prepareRecording(page, 'Seated');
  await page.waitForFunction(() => window.__glossy.recorder.stream, null, { timeout: 10_000 });
  const mute = (off) => page.evaluate((on) => { for (const track of window.__glossy.recorder.stream.getAudioTracks()) track.enabled = on; }, !off);
  await mute(true);
  const notes = await marksOf(page);
  await headTo(page, notes['one-thing'].marks[0].at);
  await expect.poll(() => page.evaluate(() => window.__glossy.session.listening), { timeout: 15_000 }).toBe(true);
  await page.evaluate(() => {                                    // from now on: the most balls drawn in a frame, and every panel
    const g = window.__glossy, draw = g.xrPanel.draw; window.__balls = 0; window.__panel = [];
    const look = () => { let n = 0; g.scene.traverseVisible((o) => { if (o.isMesh && o.geometry.type === 'SphereGeometry' && o.geometry.parameters.radius === 0.06) n++; }); window.__balls = Math.max(window.__balls, n); };
    g.xrPanel.draw = (...a) => { draw(...a); look(); window.__panel.push(g.xrPanel.drawn); };
    const add = g.scene.add; g.scene.add = function (...a) { add.apply(this, a); look(); return this; };       // also a ball that comes and goes between two frames
  });
  await mute(false);
  await expect.poll(() => page.evaluate(() => window.__glossy.session.speaking), { timeout: 15_000, intervals: [50] }).toBe(true);
  await page.waitForTimeout(3500);
  await mute(true);
  await expect.poll(async () => (await listAnnotations(request, project.id)).length, { timeout: 20_000 }).toBe(2);
  const panel = () => page.evaluate(() => window.__panel);
  await expect.poll(async () => (await panel()).some((p) => /^saved /.test(p.status) || /^saved /.test(p.held)), { timeout: 10_000 }).toBe(true);
  if (process.env.GLOSSY_TEST_SPEECH) {
    await expect.poll(async () => (await panel()).some((p) => p.words), { timeout: 120_000 }).toBe(true);
    const note = (await listAnnotations(request, project.id)).find((n) => n.id !== earlier);
    expect(note.transcript).toMatch(/lamp|table|broken/i);
    expect((await panel()).find((p) => p.words).words).toContain(note.transcript.slice(0, 20));
    expect((await panel()).find((p) => p.words).held).toMatch(/^saved /);
  }
  await page.waitForTimeout(1500);
  expect(await page.evaluate(() => window.__balls)).toBe(0);
  expect(await page.evaluate(() => window.__glossy.visibleIds())).toEqual([]);
  const parts = await (await request.get(`${API}/api/projects/${project.id}/session-audio`)).json();
  expect(parts.reduce((n, p) => n + p.pieces, 0)).toBeGreaterThan(1);   // the sound of the whole session is stored as before
});

test('a saved remark is paired in the session log with the proposal that the head was on longest while it was spoken, and that proposal is drawn as answered, also in the next headset session', async ({ page, request }) => {
  test.setTimeout(240_000);
  const project = await roomWith(page, request, 'derived-pairing');
  await prepareRecording(page, 'Seated');
  await page.waitForFunction(() => window.__glossy.recorder.stream, null, { timeout: 10_000 });
  const mute = (off) => page.evaluate((on) => { for (const track of window.__glossy.recorder.stream.getAudioTracks()) track.enabled = on; }, !off);
  await mute(true);
  const notes = await marksOf(page), noteIds = async () => (await listAnnotations(request, project.id)).map((n) => n.id);
  /** A remark: the head is on the first place when the voice begins, from a second later on the second for the longest time, and at the end on the first again. */
  const say = async (first, second, count) => {
    await headTo(page, first);
    await expect.poll(() => page.evaluate(() => window.__glossy.session.listening), { timeout: 15_000 }).toBe(true);
    await mute(false);
    await expect.poll(() => page.evaluate(() => window.__glossy.session.speaking), { timeout: 15_000, intervals: [50] }).toBe(true);
    await page.waitForTimeout(700);
    await headTo(page, second);
    await page.waitForTimeout(4500);
    await headTo(page, first);
    await page.waitForTimeout(1500);
    await mute(true);
    await expect.poll(async () => (await noteIds()).length, { timeout: 20_000 }).toBe(count);
  };
  const done = async () => (await derived(page)).notes.filter((n) => n.done.some(Boolean)).map((n) => [n.id, n.done]);
  expect(await done()).toEqual([]);
  await page.evaluate(() => { const { xrPanel } = window.__glossy, { draw } = xrPanel; window.__panel = []; xrPanel.draw = (...a) => { draw(...a); window.__panel.push(xrPanel.drawn); }; });   // every panel from now on, as drawn
  await say(notes.part.marks[0].at, notes['one-thing'].marks[0].at, 1);
  // the headset panel says that the note was saved, never that the save failed, and names no thing, although the server has one
  const panelLines = () => page.evaluate(() => window.__panel.flatMap(({ status, held }) => [status, held]).filter(Boolean)), savedLines = async () => (await panelLines()).filter((l) => /^saved \d/.test(l));
  await expect.poll(async () => (await panelLines()).some((l) => /^save/.test(l)), { timeout: 10_000 }).toBe(true);
  await page.waitForTimeout(500);
  expect((await panelLines()).filter((l) => /failed/.test(l))).toEqual([]);
  expect((await savedLines()).length).toBeGreaterThan(0); expect((await savedLines()).filter((l) => / on /.test(l))).toEqual([]);
  const [{ anchor }] = await listAnnotations(request, project.id);
  expect((anchor.original || anchor).objectId).toBeTruthy();
  const [saved] = await noteIds();
  await expect.poll(done, { timeout: 5000 }).toEqual([['one-thing', [true]]]);
  const answers = await eventsOf(page, request, project, 'derived:answer');
  expect(answers).toEqual([{ id: 'one-thing', note: saved, ms: expect.any(Number) }]);
  expect(answers[0].ms).toBeGreaterThan(1000); expect(answers[0].ms).toBeLessThan(6000);
  // and it does not look like the one the head is on, which has a white edge
  await headTo(page, AWAY);
  const looks = () => page.evaluate(() => { const out = []; window.__glossy.scene.traverseVisible((o) => { if (o.name === 'derived-mark') out.push([o.material.color.getHexString(), o.userData.edge.material.color.getHexString()].join()); }); return [...new Set(out)].sort(); });
  await expect.poll(looks, { timeout: 5000 }).toEqual(['3c4450,000000', 'ff5ad9,000000']);
  await headTo(page, notes.part.marks[0].at);
  await expect.poll(looks, { timeout: 5000 }).toEqual(['3c4450,000000', 'ff5ad9,000000', 'ff5ad9,ffffff']);
  // a remark with the head on no proposal has no line
  await say(AWAY, AWAY, 2);
  await page.waitForTimeout(1000);
  expect(await eventsOf(page, request, project, 'derived:answer')).toEqual(answers);
  expect(await done()).toEqual([['one-thing', [true]]]);
  await page.evaluate(() => window.__glossy.renderer.xr.getSession().end());
  await expect.poll(async () => (await derived(page)).notes, { timeout: 5000 }).toEqual([]);
  await marksOf(page);
  await expect.poll(done, { timeout: 5000 }).toEqual([['one-thing', [true]]]);
});

/** The proposals that are drawn as answered. */
const answeredIds = async (page) => (await derived(page)).notes.filter((n) => n.done.length && n.done.every(Boolean)).map((n) => n.id);
/** A pass in which a held pinch records, with the head at rest on the pot's proposal and its card up. `hold` pinches for `ms`, with the fake microphone talking or shut. */
async function pinchPass(page, request, name) {
  const project = await roomWith(page, request, name);
  await prepareRecording(page, 'Seated');
  await page.waitForFunction(() => window.__glossy.recorder.stream, null, { timeout: 10_000 });
  await page.evaluate(() => { document.querySelector('#recordMode').value = 'pinch'; });
  const talk = (on) => page.evaluate((on) => { for (const track of window.__glossy.recorder.stream.getAudioTracks()) track.enabled = on; }, on);
  await talk(false);
  await headTo(page, (await marksOf(page))['one-thing'].marks[0].at);
  await expect.poll(async () => (await derived(page)).card?.id, { timeout: 5000 }).toBe('one-thing');
  await expect.poll(() => page.evaluate(() => window.__glossy.handsPresent), { timeout: 10_000 }).toBe(true);
  const hold = async (ms, { voice }) => {
    await talk(voice);
    await page.evaluate(() => window.__xr.hands.right.updatePinchValue(1));
    await expect.poll(() => page.evaluate(() => window.__glossy.recorder.isRecording), { timeout: 5000 }).toBe(true);
    await page.waitForTimeout(ms);
    await page.evaluate(() => window.__xr.hands.right.updatePinchValue(0));
    await expect.poll(() => page.evaluate(() => window.__glossy.recorder.isRecording), { timeout: 5000 }).toBe(false);
    await talk(false);
  };
  const answers = () => eventsOf(page, request, project, 'derived:answer'), noteIds = async () => (await listAnnotations(request, project.id)).map((n) => n.id);
  return { project, hold, answers, noteIds };
}

test('a clip in which no voice was heard is saved and answers no proposal; one with a voice does', async ({ page, request }) => {
  const { hold, answers, noteIds } = await pinchPass(page, request, 'derived-silent-clip');
  await hold(1500, { voice: false });
  await expect.poll(() => markerCount(page), { timeout: 10_000 }).toBe(1);
  await page.waitForTimeout(500);
  expect(await answers()).toEqual([]);
  expect(await answeredIds(page)).toEqual([]);
  const [silent] = await noteIds();
  await hold(3000, { voice: true });
  await expect.poll(() => markerCount(page), { timeout: 10_000 }).toBe(2);
  await expect.poll(() => answeredIds(page), { timeout: 5000 }).toEqual(['one-thing']);
  expect(await answers()).toEqual([{ id: 'one-thing', note: (await noteIds()).find((id) => id !== silent), ms: expect.any(Number) }]);
});

test('a proposal is open again when the notes that answer it were erased or withdrawn, and not while one of them is left', async ({ page, request }) => {
  const { project, hold, noteIds } = await pinchPass(page, request, 'derived-erased-answer'), url = `${API}/api/projects/${project.id}/annotations`;
  for (const n of [1, 2]) { await hold(3000, { voice: true }); await expect.poll(() => markerCount(page), { timeout: 10_000 }).toBe(n); }
  await expect.poll(() => answeredIds(page), { timeout: 5000 }).toEqual(['one-thing']);
  const [first, second] = await noteIds();
  expect((await request.delete(`${url}/${first}`)).ok()).toBe(true);
  await expect.poll(() => markerCount(page), { timeout: 5000 }).toBe(1);
  await page.waitForTimeout(500);
  expect(await answeredIds(page)).toEqual(['one-thing']);
  expect((await request.patch(`${url}/${second}`, { data: { consent: false } })).ok()).toBe(true);
  await expect.poll(() => answeredIds(page), { timeout: 5000 }).toEqual([]);
  expect(await markerCount(page)).toBe(1);                         // withdrawn, and still there until it is erased
  await hold(3000, { voice: true });
  await expect.poll(() => answeredIds(page), { timeout: 10_000 }).toEqual(['one-thing']);
  const third = (await noteIds()).find((id) => id !== second);
  expect((await request.delete(`${url}/${third}`)).ok()).toBe(true);
  await expect.poll(() => answeredIds(page), { timeout: 5000 }).toEqual([]);
});

test('a remark that ends before a card has shown answers no proposal, although the head was on a mark while it was spoken', async ({ page, request }) => {
  const { remarks } = proposalsFor({ id: '' }), ahead = [0, 1.2, -3];
  let release; const held = new Promise((done) => { release = done; });      // the page gets the proposals only when the voice is already heard
  await page.route('**/api/projects/*/proposals', async (route) => { if (route.request().method() === 'GET') await held; await route.continue(); });
  const project = await roomWith(page, request, 'derived-before-card', { file: { remarks: [{ ...remarks[0], id: 'ahead', proposal: { kind: 'note', keep: true, object: 'wall-north', points: [{ on: 'wall-north', at: ahead }] } }] } });
  await prepareRecording(page, 'Seated');
  await page.waitForFunction(() => window.__glossy.recorder.stream, null, { timeout: 10_000 });
  const talk = (on) => page.evaluate((on) => { for (const track of window.__glossy.recorder.stream.getAudioTracks()) track.enabled = on; }, on);
  await talk(false);
  await page.evaluate(() => {                                      // the head turns up and away 1.1 s after the marks came up, before the card of the mark straight ahead is due
    window.__cards = 0; let up = 0;
    const look = () => {
      const { notes, card } = window.__glossy.derived; if (card) window.__cards++;
      if (notes.length && !up) up = performance.now();
      if (up && performance.now() - up > 1100) window.__xr.quaternion.set(Math.sin(0.55), 0, 0, Math.cos(0.55));
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  await enter(page);
  await expect.poll(() => page.evaluate(() => window.__glossy.session.listening), { timeout: 15_000 }).toBe(true);
  await talk(true);
  await expect.poll(() => page.evaluate(() => window.__glossy.session.speaking), { timeout: 15_000, intervals: [50] }).toBe(true);
  release();
  await expect.poll(async () => (await derived(page)).notes.length, { timeout: 10_000 }).toBe(1);
  await page.waitForTimeout(2500);
  await talk(false);
  await expect.poll(() => markerCount(page), { timeout: 20_000 }).toBe(1);
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => window.__cards)).toBe(0);
  const looks = await eventsOf(page, request, project, 'derived:look');
  expect(looks).toEqual([{ id: 'ahead', ms: expect.any(Number) }]); expect(looks[0].ms).toBeGreaterThan(700);   // the look is logged as before
  expect(await eventsOf(page, request, project, 'derived:answer')).toEqual([]);
  expect(await answeredIds(page)).toEqual([]);
});

test('of two marks one degree apart the one the head came to first keeps the card, also with the head exactly on the other, and the remark answers the proposal whose card is up', async ({ page, request }) => {
  test.setTimeout(240_000);
  const spots = { left: [0.6, 1.9, -3], right: [0.67, 1.9, -3] }, mark = (id, t0) => ({ id, t0, t1: t0 + 500, text: `the ${id} hook`, proposal: { kind: 'note', keep: true, object: 'wall-north', points: [{ on: 'wall-north', at: spots[id] }] } });
  expect(angle(spots.left, spots.right)).toBeLessThan(1.1);
  const project = await roomWith(page, request, 'derived-two-close', { file: { remarks: [mark('left', 0), mark('right', 1000)] } });
  await prepareRecording(page, 'Seated');
  await page.waitForFunction(() => window.__glossy.recorder.stream, null, { timeout: 10_000 });
  const talk = (on) => page.evaluate((on) => { for (const track of window.__glossy.recorder.stream.getAudioTracks()) track.enabled = on; }, on);
  await talk(false);
  await marksOf(page);
  const cardIs = (id) => expect.poll(async () => (await derived(page)).card?.id ?? null, { timeout: 5000 }).toBe(id);
  const sides = { left: [0.4, 1.9, -3], right: [0.87, 1.9, -3] };   // 3 degrees outside each
  for (const [n, [first, other]] of [['left', 'right'], ['right', 'left']].entries()) {
    await headTo(page, AWAY); await cardIs(null);
    await headTo(page, sides[first]); await cardIs(first);
    await headTo(page, spots[other]);                              // exactly on the other one
    await expect.poll(() => page.evaluate(() => window.__glossy.session.listening), { timeout: 15_000 }).toBe(true);
    await talk(true);
    await expect.poll(() => page.evaluate(() => window.__glossy.session.speaking), { timeout: 15_000, intervals: [50] }).toBe(true);
    await page.waitForTimeout(2500);
    expect((await derived(page)).card?.id).toBe(first);
    await talk(false);
    await expect.poll(() => markerCount(page), { timeout: 20_000 }).toBe(n + 1);
    expect((await eventsOf(page, request, project, 'derived:answer')).map((e) => e.id)).toEqual(['left', 'right'].slice(0, n + 1));
  }
});

test('a remark whose save failed answers no proposal', async ({ page, request }) => {
  const { project, hold, answers, noteIds } = await pinchPass(page, request, 'derived-failed-save');
  await page.route(`**/api/projects/${project.id}/annotations`, (route) => (route.request().method() === 'POST' ? route.fulfill({ status: 500, json: { error: 'refused by the test' } }) : route.continue()));
  await hold(3000, { voice: true });
  await expect.poll(async () => (await eventsOf(page, request, project, 'record:discarded')).map((e) => e.reason), { timeout: 10_000 }).toEqual(['save failed']);
  expect(await noteIds()).toEqual([]);
  expect(await answers()).toEqual([]);
  expect(await answeredIds(page)).toEqual([]);
});

test('with the switch the flat page draws and lists the spoken notes, before the headset session and after it, and not while it runs', async ({ page, request }) => {
  const project = await roomWith(page, request, 'derived-flat');
  const id = await earlierNote(request, project, [0.5, 1.4, -1]);
  await expect.poll(() => markerCount(page)).toBe(1);
  const shown = async () => ({ balls: await balls(page), listed: await page.locator('#annList li').evaluateAll((all) => all.map((li) => li.dataset.id)), proposals: (await derived(page)).notes.flatMap((n) => n.marks).length });
  const flat = { balls: 1, listed: [id], proposals: 0 };
  expect(await shown()).toEqual(flat);
  await marksOf(page);
  const { proposals, ...rest } = await shown();
  expect(rest).toEqual({ balls: 0, listed: [] }); expect(proposals).toBeGreaterThan(0);
  await page.evaluate(() => window.__glossy.renderer.xr.getSession().end());
  await expect.poll(shown, { timeout: 5000 }).toEqual(flat);
});

test('with the switch the line for a saved note names the thing on the flat page, and names none while the headset draws proposals', async ({ page, request }) => {
  await roomWith(page, request, 'derived-saved-line');
  await prepareRecording(page, 'Seated');
  await page.evaluate(() => {                                      // every status line from now on
    window.__lines = []; const status = document.querySelector('#statusText');
    new MutationObserver(() => window.__lines.push(status.textContent)).observe(status, { childList: true, characterData: true, subtree: true });
    document.querySelector('#recordMode').value = 'pinch';
  });
  const saved = () => page.evaluate(() => window.__lines.filter((l) => /^saved \d/.test(l)));
  await lockPointer(page);
  await aimCamera(page, [-0.5, 1.1, 0], THINGS.pot.centre);
  await recordWithMouse(page, 1500);
  await expect.poll(async () => (await saved()).length, { timeout: 10_000 }).toBeGreaterThan(0);
  expect((await saved())[0]).toMatch(/^saved [\d:.]+ ?s? on pot\b/);
  await page.evaluate(() => { window.__lines.length = 0; });
  await headTo(page, (await marksOf(page))['one-thing'].marks[0].at);
  await expect.poll(() => page.evaluate(() => window.__glossy.handsPresent), { timeout: 10_000 }).toBe(true);
  await page.evaluate(() => window.__xr.hands.right.updatePinchValue(1));
  await expect.poll(() => page.evaluate(() => window.__glossy.recorder.isRecording), { timeout: 5000 }).toBe(true);
  await page.waitForTimeout(2000);
  await page.evaluate(() => window.__xr.hands.right.updatePinchValue(0));
  await expect.poll(() => markerCount(page), { timeout: 10_000 }).toBe(2);
  await expect.poll(async () => (await saved()).length, { timeout: 5000 }).toBeGreaterThan(0);
  const note = (await listAnnotations(request, await page.evaluate(() => window.__glossy.project.id))).at(-1);
  expect((note.anchor.original || note.anchor).objectId).toBeTruthy();   // the server has the thing: the line is what does not name it
  expect((await saved()).filter((l) => / on /.test(l))).toEqual([]);
});

test('a pinch aimed at a mark does nothing, also where an earlier note lies under it', async ({ page, request }) => {
  const project = await roomWith(page, request, 'derived-pinch');
  await prepareRecording(page, 'Seated');
  let notes = await marksOf(page);
  const at = notes['one-thing'].marks[0].at, id = await earlierNote(request, project, at);
  await expect.poll(() => page.evaluate((id) => !!window.__glossy.markers.get(id)?.sound.buffer, id), { timeout: 10_000 }).toBe(true);
  await page.evaluate((at) => {                                  // the right hand half a metre in front of the mark, its ray on it
    const g = window.__glossy, V = g.camera.position.constructor, M = g.camera.matrix.constructor, Q = g.camera.quaternion.constructor;
    const to = new V(...at), from = to.clone().add(new V(0.1, 0.1, 0.5)), q = new Q().setFromRotationMatrix(new M().lookAt(from, to, new V(0, 1, 0))), h = window.__xr.hands.right;
    h.position.set(from.x, from.y, from.z); h.quaternion.set(q.x, q.y, q.z, q.w);
  }, at);
  await expect.poll(() => page.evaluate((at) => { const r = window.__glossy.handRay('right'); if (!r) return 90; const d = at.map((v, i) => v - r[i]); return Math.acos(d.reduce((s, v, i) => s + v * r[i + 3], 0) / Math.hypot(...d)) * 180 / Math.PI; }, at), { timeout: 5000 }).toBeLessThan(1);
  await page.waitForTimeout(500);
  const before = await derived(page);
  await page.evaluate(() => window.__xr.hands.right.updatePinchValue(1));
  await page.waitForTimeout(300);
  await page.evaluate(() => window.__xr.hands.right.updatePinchValue(0));
  await expect.poll(async () => (await eventsOf(page, request, project, 'input:select')).map((e) => e.did), { timeout: 5000 }).toEqual(['nothing', 'release']);
  await page.waitForTimeout(500);
  expect(await eventsOf(page, request, project, 'play:start')).toEqual([]);
  expect(await page.evaluate(() => window.__glossy.playingId)).toBeNull();
  notes = (await derived(page)).notes;
  expect(notes.map((n) => [n.id, n.marks.length])).toEqual(before.notes.map((n) => [n.id, n.marks.length]));
});

test('without the switch the page asks for no proposals, shows no mark of the same project in the headset and draws its spoken notes', async ({ page, request }) => {
  const asked = []; page.on('request', (r) => { if (/\/proposals\b/.test(r.url())) asked.push(r.url()); });
  const project = await roomWith(page, request, 'derived-off', { query: '' });
  const id = await earlierNote(request, project, [0.5, 1.4, -1]);
  await expect.poll(() => markerCount(page)).toBe(1);
  await enter(page);
  await page.waitForTimeout(2000);
  expect(await derived(page)).toEqual({ notes: [], card: null });
  expect(await page.evaluate(() => { let n = 0; window.__glossy.scene.traverse((o) => { if (/^derived/.test(o.name)) n++; }); return n; })).toBe(0);
  expect(await balls(page)).toBe(1);
  expect(await page.evaluate(() => window.__glossy.visibleIds())).toEqual([id]);
  expect(await eventsOf(page, request, project, 'derived:unknown-thing')).toEqual([]);
  expect(asked).toEqual([]);
  expect(new URL(page.url()).search).toBe(`?project=${project.id}`);
});

test('a look that ends because another project is opened is logged in the project it was made in', async ({ page, request }) => {
  const project = await roomWith(page, request, 'derived-look-project', { file: { remarks: [proposalsFor({ id: '' }).remarks[0]] } }), other = await (await request.post(`${API}/api/projects`, { data: { name: 'derived-look-project-2' } })).json();
  await expect.poll(() => page.locator(`#project option[value="${other.id}"]`).count()).toBe(1);
  await headTo(page, (await marksOf(page))['one-thing'].marks[0].at);
  await expect.poll(async () => (await derived(page)).card?.id, { timeout: 5000 }).toBe('one-thing');
  await page.waitForTimeout(500);
  await page.evaluate((id) => { const e = document.querySelector('#project'); e.value = id; e.dispatchEvent(new Event('change')); }, other.id);
  await page.waitForFunction((id) => window.__glossy.project?.id === id, other.id);
  await page.waitForTimeout(500);
  expect(await eventsOf(page, request, other, 'derived:look')).toEqual([]);
  expect((await eventsOf(page, request, project, 'derived:look')).map((l) => l.id)).toEqual(['one-thing']);
});

test('the address keeps the switch after the project has opened, and after another one is opened', async ({ page, request }) => {
  const project = await openProject(page, request, 'derived-address', '&derived=1&lang=en');
  await expect.poll(() => new URL(page.url()).search).toBe(`?project=${project.id}&derived=1&lang=en`);
  const other = await (await request.post(`${API}/api/projects`, { data: { name: 'derived-address-2' } })).json();
  await expect.poll(() => page.locator(`#project option[value="${other.id}"]`).count()).toBe(1);
  await page.selectOption('#project', other.id);
  await expect.poll(() => new URL(page.url()).search).toBe(`?project=${other.id}&derived=1&lang=en`);
});
