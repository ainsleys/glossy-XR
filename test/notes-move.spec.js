// A note moves with the model it was left on, and is hidden with it. The
// test's `request` plays a program at the laptop. What is drawn is read from
// the renderer (test/fixtures/frames.js), what is stored from the API.
import { test, expect } from '@playwright/test';
import * as THREE from 'three';
import { io } from 'socket.io-client';
import { API, openProject, aimCamera, prepareRecording, lockPointer, recordWithMouse, listAnnotations, exportProject } from './helpers.js';
import { boxObj, add, watchFrames, drawnFrames, waitDrawn, moreFrames } from './fixtures/frames.js';

const A0 = { scale: 1, rotX: 0, rotY: 0, rotZ: 0, x: -0.8, y: 0, z: -3, pointSize: 0.01 };
const A1 = { ...A0, scale: 1.5, rotX: 10, rotY: 40, rotZ: -20, x: 0.9, y: 0.5, z: -3.5 };
const B0 = { ...A0, x: 0.2, z: -4 };
const matrix = (t) => new THREE.Matrix4().compose(new THREE.Vector3(t.x, t.y, t.z), new THREE.Quaternion().setFromEuler(new THREE.Euler(...[t.rotX, t.rotY, t.rotZ].map(THREE.MathUtils.degToRad))), new THREE.Vector3().setScalar(t.scale));
/** Where a point of the world goes when the model under it goes from one transform to another. */
const follow = (p, from, to) => new THREE.Vector3(...p).applyMatrix4(matrix(from).invert()).applyMatrix4(matrix(to)).toArray();
const off = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));
const xyz = (n) => [n.anchor.x, n.anchor.y, n.anchor.z];
const TOP = [-0.8, 0.6, -2.7];                              // the front edge of the first box's top
const middle = (t) => new THREE.Vector3(0, 0.3, 0).applyMatrix4(matrix(t)).toArray();

async function leave(request, project, at, fields = {}) {
  const fd = new FormData();
  fd.append('audio', new Blob([new Uint8Array(64)], { type: 'audio/webm' }), 'clip.webm');
  for (const [k, v] of Object.entries({ x: at[0], y: at[1], z: at[2], author: 'Tester', layer: 'default', consent: 'true', durationMs: 500, ...fields })) fd.append(k, String(v));
  const res = await request.post(`${API}/api/projects/${project.id}/annotations`, { multipart: fd });
  expect(res.status(), await res.text()).toBe(201);
  return res.json();
}
const change = (request, project, asset, data) => request.patch(`${API}/api/projects/${project.id}/assets/${asset.id}`, { data });
const stored = async (request, project, id) => (await listAnnotations(request, project.id)).find((n) => n.id === id);

/** Two boxes, a note on each, one on nothing, and a reply to the first; every frame watched. */
async function scene(page, request, name) {
  const project = await openProject(page, request, name);
  const a = await add(request, project.id, 'a.obj', boxObj(), { transform: JSON.stringify(A0) });
  const b = await add(request, project.id, 'b.obj', boxObj(), { transform: JSON.stringify(B0) });
  await page.waitForFunction((ids) => ids.every((id) => window.__glossy.loaded.get(id)?.model), [a.id, b.id]);
  const onA = await leave(request, project, TOP, { assetId: a.id, objectId: 'a' });
  const onB = await leave(request, project, [0.2, 0.6, -3.7], { assetId: b.id, objectId: 'b' });
  const loose = await leave(request, project, [1.6, 1.6, -3], {});
  const reply = await leave(request, project, TOP, { assetId: a.id, objectId: 'a', parent: onA.id });
  await page.waitForFunction(() => window.__glossy.markers.size === 4);
  await aimCamera(page, [0, 1.6, 2], [0, 0.8, -3]);
  await watchFrames(page);
  await waitDrawn(page, a.id, middle(A0));
  await moreFrames(page, 15);
  await page.evaluate(() => { window.__drawn.length = 0; });
  await moreFrames(page, 3);
  return { project, a, b, onA, onB, loose, reply };
}

test('a note recorded on a model stores which one, a reply shares it, and a note on nothing stores none', async ({ page, request }) => {
  const project = await openProject(page, request, 'note-item');
  const a = await add(request, project.id, 'a.obj', boxObj(2), { transform: JSON.stringify(A0) });
  await page.waitForFunction((id) => window.__glossy.loaded.get(id)?.model, a.id);
  await prepareRecording(page);
  await lockPointer(page);
  await aimCamera(page, [-0.8, 1.6, 1], [-0.8, 1, -3]);
  await recordWithMouse(page, 700);
  await aimCamera(page, [-0.8, 1.6, 1], [-0.8, 1.6, 9]);
  await recordWithMouse(page, 700);
  const [on, nothing] = await listAnnotations(request, project.id);
  expect(on.anchor.assetId).toBe(a.id);
  expect(on.anchor.z).toBeCloseTo(-2, 1);
  expect(nothing.anchor.assetId).toBeUndefined();
  expect((await leave(request, project, [0, 1, 0], { assetId: 'nosuch' })).anchor.assetId).toBeUndefined();   // not one of the project's
});

test('a note follows its model through a move, a turn and a new size, in the same frame, and comes back with it', async ({ page, request }) => {
  const { project, a, onA, onB, loose, reply } = await scene(page, request, 'note-move');
  const socket = io(API, { transports: ['websocket'] }), sent = [];
  await new Promise((done) => { socket.on('annotation:all', done); socket.on('connect', () => socket.emit('join', { project: project.id })); });
  socket.on('annotation:updated', (n) => sent.push(n));
  try {
    const want = follow(TOP, A0, A1);
    expect(off(want, TOP)).toBeGreaterThan(1);
    await change(request, project, a, { transform: A1 });
    await waitDrawn(page, a.id, middle(A1));
    await moreFrames(page, 15);
    const frames = await drawnFrames(page), first = frames.findIndex((f) => off(f.drawn[a.id].at, middle(A1)) < 0.002);
    expect(first).toBeGreaterThan(0);
    for (const [i, f] of frames.entries()) {
      expect(off(f.notes[onA.id], i < first ? TOP : want), `frame ${i}, the model moved in frame ${first}`).toBeLessThan(0.001);
      expect(off(f.notes[reply.id], [f.notes[onA.id][0], f.notes[onA.id][1] + 0.12, f.notes[onA.id][2]])).toBeLessThan(0.001);
      expect(off(f.notes[onB.id], xyz(onB))).toBeLessThan(0.001);
      expect(off(f.notes[loose.id], xyz(loose))).toBeLessThan(0.001);
    }
    expect(off(xyz(await stored(request, project, onA.id)), want)).toBeLessThan(0.001);
    expect(xyz(await stored(request, project, onB.id))).toEqual(xyz(onB));
    expect(xyz(await stored(request, project, loose.id))).toEqual(xyz(loose));
    expect((await stored(request, project, onA.id)).pose).toEqual(onA.pose);
    await expect.poll(() => sent.map((n) => n.id).sort()).toEqual([onA.id, reply.id].sort());
    expect(xyz(sent.find((n) => n.id === onA.id))).toEqual(xyz(await stored(request, project, onA.id)));
    await change(request, project, a, { transform: A0 });
    await waitDrawn(page, a.id, middle(A0));
    expect(off(xyz(await stored(request, project, onA.id)), TOP)).toBeLessThan(0.001);
    expect(off((await drawnFrames(page)).at(-1).notes[onA.id], TOP)).toBeLessThan(0.001);
  } finally { socket.close(); }
});

test('a model moved in this page and not saved yet takes its note along, a record that arrives meanwhile fits it, and the save stores the same place', async ({ page, request }) => {
  const { project, a, onA } = await scene(page, request, 'note-local');
  await page.evaluate(() => { const x = document.querySelector('#tX'); x.value = '0.7'; x.dispatchEvent(new Event('input')); });
  const want = follow(TOP, A0, { ...A0, x: 0.7 }), drawnNote = async () => (await drawnFrames(page)).at(-1).notes[onA.id];
  await moreFrames(page, 3);
  expect(off(await drawnNote(), want)).toBeLessThan(0.001);
  await request.patch(`${API}/api/projects/${project.id}/annotations/${onA.id}`, { data: { period: { from: '1950' } } });   // the record comes again, with the stored place
  await page.waitForFunction((id) => window.__glossy.markers.get(id).record.period, onA.id);
  await moreFrames(page, 15);
  expect(off(await drawnNote(), want)).toBeLessThan(0.001);
  expect(off(xyz(await stored(request, project, onA.id)), TOP)).toBeLessThan(0.001);
  await page.evaluate(() => document.querySelector('#saveTransform').click());
  await expect.poll(async () => off(xyz(await stored(request, project, onA.id)), want)).toBeLessThan(0.001);
  await moreFrames(page, 15);
  expect(off(await drawnNote(), want)).toBeLessThan(0.001);
  expect((await drawnFrames(page)).at(-1).drawn[a.id].at[0]).toBeCloseTo(0.7, 3);
});

test('a removed model takes its notes out of the picture; they stay stored and are marked', async ({ page, request }) => {
  const { project, a, onA, onB, loose, reply } = await scene(page, request, 'note-remove');
  await request.delete(`${API}/api/projects/${project.id}/assets/${a.id}`);
  await waitDrawn(page, a.id, null);
  await moreFrames(page, 15);
  const frames = await drawnFrames(page), first = frames.findIndex((f) => !f.drawn[a.id]);
  for (const [i, f] of frames.entries()) {
    expect([!!f.notes[onA.id], !!f.notes[reply.id]], `frame ${i}, the model gone in frame ${first}`).toEqual(i < first ? [true, true] : [false, false]);
    expect([!!f.notes[onB.id], !!f.notes[loose.id]]).toEqual([true, true]);
  }
  const list = await listAnnotations(request, project.id);
  expect(list).toHaveLength(4);
  expect(list.filter((n) => n.anchor.itemGone).map((n) => n.id).sort()).toEqual([onA.id, reply.id].sort());
  expect(xyz(list.find((n) => n.id === onA.id))).toEqual(TOP);
  await expect.poll(() => page.evaluate((id) => window.__glossy.markers.get(id).record.anchor.itemGone, onA.id)).toBe(true);
  const exported = await exportProject(request, project.id);
  expect(exported.contributions.filter((c) => c.anchor.itemGone).map((c) => c.id).sort()).toEqual([onA.id, reply.id].sort());
  // a page opened afterwards does not draw them either
  await page.reload();
  await page.waitForFunction(() => window.__glossy?.markers.size === 4);
  expect((await page.evaluate(() => window.__glossy.visibleIds())).sort()).toEqual([onB.id, loose.id].sort());
});

test('a hidden model hides its note, the note cannot be aimed at, and both come back together', async ({ page, request }) => {
  const { project, a, onA, onB } = await scene(page, request, 'note-hide');
  const aimed = () => page.evaluate((id) => { const g = window.__glossy, c = g.camera; c.lookAt(...g.markers.get(id).mesh.position); c.updateMatrixWorld(true); const hit = g.aimMarker(c); c.lookAt(0, 0.8, -3); c.updateMatrixWorld(true); return hit; }, onA.id);
  expect(await aimed()).toBe(onA.id);
  await change(request, project, a, { visible: false });
  await waitDrawn(page, a.id, null);
  await moreFrames(page, 12);
  expect(await aimed()).not.toBe(onA.id);
  await change(request, project, a, { visible: true });
  await waitDrawn(page, a.id, middle(A0));
  await moreFrames(page, 12);
  const frames = await drawnFrames(page);
  expect(frames.some((f) => !f.drawn[a.id])).toBe(true);
  for (const f of frames) { expect(!!f.notes[onA.id]).toBe(!!f.drawn[a.id]); expect(!!f.notes[onB.id]).toBe(true); }
  expect((await stored(request, project, onA.id)).anchor.itemGone).toBeUndefined();   // hidden, not gone
});
