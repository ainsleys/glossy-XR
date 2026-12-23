// A note moves with the model it was left on, and is hidden with it. The
// test's `request` plays a program at the laptop. What is drawn is read from
// the renderer (test/fixtures/frames.js), what is stored from the API.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import * as THREE from 'three';
import { io } from 'socket.io-client';
import { API, openProject, aimCamera, prepareRecording, lockPointer, recordWithMouse, listAnnotations, exportProject, markerCount, status } from './helpers.js';
import { writeToneWav } from './fixtures/tone.js';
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

async function leave(request, project, at, fields = {}, audio = null) {
  const fd = new FormData();
  if (audio) fd.append('audio', new Blob([audio], { type: 'audio/wav' }), 'clip.wav');
  else fd.append('audio', new Blob([new Uint8Array(64)], { type: 'audio/webm' }), 'clip.webm');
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

// ---- a note made while its model moves ----------------------------------------

const BOX = { ...A0, x: 0 }, FAR = { ...BOX, x: 5 };
/** The page with a 2 m box in front, ready to record with the mouse; the upload of the note waits until `release()`. */
async function uploading(page, request, name) {
  const project = await openProject(page, request, name);
  const a = await add(request, project.id, 'a.obj', boxObj(2), { transform: JSON.stringify(BOX) });
  await page.waitForFunction((id) => window.__glossy.loaded.get(id)?.model, a.id);
  await prepareRecording(page); await lockPointer(page); await aimCamera(page, [0, 1.6, 1], [0, 1, -3]);
  let release; const held = new Promise((r) => { release = r; });
  await page.route('**/annotations', async (r) => { if (r.request().method() === 'POST') await held; await r.continue(); });
  await page.mouse.move(640, 400); await page.mouse.down();
  await expect.poll(() => status(page)).toMatch(/recording/);
  await page.waitForTimeout(700);
  const posted = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/annotations'));
  await page.mouse.up(); await posted;
  return { project, a, release };
}
const mark = (page, id) => page.evaluate((id) => { const g = window.__glossy, m = g.markers.get(id); return { at: m.mesh.position.toArray(), model: g.loaded.get(m.record.anchor.assetId).group.position.x }; }, id);

test('a model that moves while a note on it is being uploaded takes the note along: stored, drawn, and the mark that stands in for it', async ({ page, request }) => {
  const { project, a, release } = await uploading(page, request, 'note-upload');
  const waiting = () => page.evaluate(() => { let at; window.__glossy.scene.traverse((o) => { if (o.userData.assetId && o.material?.wireframe) at = o.position.toArray(); }); return at; });
  expect((await waiting())[0]).toBeCloseTo(0, 1);
  await change(request, project, a, { transform: FAR });
  await expect.poll(async () => (await waiting())[0]).toBeCloseTo(5, 1);
  release();
  await expect.poll(() => markerCount(page)).toBe(1);
  const [n] = await listAnnotations(request, project.id);
  expect(n.anchor.assetId).toBe(a.id);
  expect(n.anchor.x).toBeCloseTo(5, 1); expect(n.anchor.z).toBeCloseTo(-2, 2);   // on the front of the box, where it is now
  await watchFrames(page); await aimCamera(page, [5, 1.6, 1], [5, 1, -3]); await moreFrames(page, 15);
  const f = (await drawnFrames(page)).at(-1);
  expect(off(f.notes[n.id], xyz(n))).toBeLessThan(0.001);
});

test('the answer to an upload may come before the message that the model moved: the mark ends on the model all the same', async ({ page, request }) => {
  let hold = false; const kept = [];
  // The transcript's message about the note would put the mark right a moment later and hide the fault: it does not reach the page here.
  await page.routeWebSocket(/socket\.io/, (ws) => { const s = ws.connectToServer(); s.onMessage((m) => { if (String(m).includes('annotation:updated')) return; if (hold) kept.push(() => ws.send(m)); else ws.send(m); }); });
  const { project, a, release } = await uploading(page, request, 'note-overtake');
  await page.waitForTimeout(500);                           // the page has moved from polling to its web socket by now, if it began with polling
  hold = true;
  await change(request, project, a, { transform: FAR });
  release();
  await expect.poll(() => markerCount(page)).toBe(1);
  const [n] = await listAnnotations(request, project.id);
  expect(n.anchor.x).toBeCloseTo(5, 1);
  expect((await mark(page, n.id)).model).toBe(0);           // the page has not heard of the move
  hold = false; for (const send of kept) send();
  await expect.poll(async () => (await mark(page, n.id)).model).toBe(5);
  await page.waitForTimeout(300);                           // the note's own message is right behind
  const anchor = await page.evaluate((id) => { const { x, y, z } = window.__glossy.markers.get(id).record.anchor; return [x, y, z]; }, n.id);
  expect(off(anchor, xyz(n))).toBeLessThan(0.001);
  expect(off((await mark(page, n.id)).at, xyz(n))).toBeLessThan(0.001);
});

/** In the emulated headset, always recording, the person speaks and rests the head on a 2 m box; a small vase is near the gaze. */
async function speaking(page, request, name) {
  await page.addInitScript({ path: 'node_modules/iwer/build/iwer.js' });
  await page.addInitScript(() => { const d = new IWER.XRDevice(IWER.metaQuest3); d.installRuntime({ forceInstall: true }); d.position.set(0, 1, 0.6); d.primaryInputMode = 'hand'; window.__xr = d; });
  const project = await openProject(page, request, name);
  const a = await add(request, project.id, 'stove.obj', boxObj(2), { transform: JSON.stringify(BOX) });
  const vaseAt = { ...A0, x: 1.3, y: 0.8, z: -1.9 };
  const v = await add(request, project.id, 'vase.obj', Buffer.from(boxObj(0.3).toString().replace('o box', 'o vase')), { transform: JSON.stringify(vaseAt) });
  await page.waitForFunction((ids) => ids.every((id) => window.__glossy.loaded.get(id)?.model), [a.id, v.id]);
  await prepareRecording(page);
  await page.locator('#VRButton').click();
  await page.waitForFunction(() => window.__glossy.renderer.xr.isPresenting && window.__glossy.handsPresent, null, { timeout: 15_000 });
  await page.evaluate(() => { window.__xr.hands.left.position.set(-0.3, 0.8, 0.4); });
  await expect.poll(() => status(page), { timeout: 15_000 }).toMatch(/^talking/);
  await page.waitForTimeout(1500);
  return { project, a, v, vaseAt };
}
/** The person stops; the note that was stored. */
async function silence(page, request, project) {
  await page.evaluate(() => { for (const t of window.__glossy.recorder.stream.getAudioTracks()) t.enabled = false; });
  await expect.poll(() => markerCount(page), { timeout: 15_000 }).toBe(1);
  return (await listAnnotations(request, project.id))[0];
}

test('in the headset, always recording: models that move while the person speaks keep the note, and an object near the gaze, on them', async ({ page, request }) => {
  const { project, a, v, vaseAt } = await speaking(page, request, 'note-speaking');
  await change(request, project, a, { transform: FAR });
  await change(request, project, v, { transform: { ...vaseAt, x: 7, rotY: 90 } });
  await page.waitForTimeout(700);
  const n = await silence(page, request, project);
  expect(n.anchor.assetId).toBe(a.id);
  expect(n.anchor.x).toBeCloseTo(5, 1); expect(n.anchor.z).toBeCloseTo(-2, 2);
  const near = n.nearObjects.find((o) => o.objectId === 'vase');
  expect(near.assetId).toBe(v.id);
  for (const [k, lo, hi] of [['x', 6.85, 7.15], ['y', 0.8, 1.1], ['z', -2.05, -1.75]]) { expect(near[k]).toBeGreaterThan(lo - 0.002); expect(near[k]).toBeLessThan(hi + 0.002); }
  expect(near.angle).toBeLessThan(30);                      // as it was seen, not as it lies now
  await expect.poll(async () => off((await mark(page, n.id)).at, xyz(n))).toBeLessThan(0.001);
});

// ---- a page that was cut off ----------------------------------------------------

test('after a lost connection the page takes over what moved meanwhile, so model and note agree, also when another model moves later', async ({ page, request }) => {
  let block = false; const open = [];
  await page.routeWebSocket(/socket\.io/, (ws) => { if (block) return ws.close(); open.push([ws, ws.connectToServer()]); });
  await page.route('**/socket.io/**', (r) => (block ? r.abort() : r.continue()));
  // the page asks for the project when it is connected again; that answer is held back once, as an old one, while the model moves again
  let stale = null, answered; const old = new Promise((r) => { answered = r; });
  await page.route(/\/api\/projects\/[0-9a-f]+$/, async (r) => { const res = await r.fetch(); const isOld = !!stale; if (stale) { const wait = stale; stale = null; await wait(); } await r.fulfill({ response: res }); if (isOld) answered(); });
  const { project, a, b, onA } = await scene(page, request, 'note-offline');
  const at = (x) => ({ ...A0, x }), agree = async (x) => {
    await waitDrawn(page, a.id, middle(at(x)));
    await moreFrames(page, 15);
    const want = follow(TOP, A0, at(x));
    expect(off((await drawnFrames(page)).at(-1).notes[onA.id], want)).toBeLessThan(0.001);
    expect(off(xyz(await stored(request, project, onA.id)), want)).toBeLessThan(0.001);
  };
  const cut = async (during) => {
    block = true; for (const [ws, s] of open.splice(0)) { await ws.close(); await s.close(); }
    await expect.poll(() => status(page)).toMatch(/disconnect|reconnect|lost|offline/i);
    await during();
    block = false;
  };
  await cut(() => change(request, project, a, { transform: at(0.5) }));
  await agree(0.5);
  await change(request, project, b, { transform: { ...B0, x: 0.3 } });   // the other model
  await waitDrawn(page, b.id, middle({ ...B0, x: 0.3 }));
  await agree(0.5);
  await cut(async () => { await change(request, project, a, { transform: at(0) }); stale = async () => { await change(request, project, a, { transform: at(1) }); await page.waitForTimeout(500); }; });
  await old;                                                // the old answer has come
  await moreFrames(page, 5);
  await agree(1);
  expect(await page.evaluate((id) => window.__glossy.loaded.get(id).asset.transform.x, a.id)).toBe(1);
});

for (const how of ['removed', 'hidden']) test(`a note that plays when its model is ${how} stops, and nothing stays marked as playing`, async ({ page, request }) => {
  const project = await openProject(page, request, 'note-playing');
  const a = await add(request, project.id, 'a.obj', boxObj(), { transform: JSON.stringify(A0) });
  await page.waitForFunction((id) => window.__glossy.loaded.get(id)?.model, a.id);
  const n = await leave(request, project, TOP, { assetId: a.id }, fs.readFileSync(writeToneWav(test.info().outputPath('tone.wav'))));
  await page.waitForFunction((id) => window.__glossy.markers.get(id)?.sound.buffer, n.id);
  await page.evaluate((id) => window.__glossy.markers.get(id).sound.setLoop(true), n.id);   // it would not end by itself
  await request.post(`${API}/api/projects/${project.id}/control`, { data: { action: 'play', args: { id: n.id } } });
  const playing = () => page.evaluate((id) => [window.__glossy.markers.get(id).sound.isPlaying, window.__glossy.playingId], n.id);
  await expect.poll(playing).toEqual([true, n.id]);
  if (how === 'removed') await request.delete(`${API}/api/projects/${project.id}/assets/${a.id}`); else await change(request, project, a, { visible: false });
  await page.waitForFunction((id) => !window.__glossy.markers.get(id).mesh.visible, n.id);
  await page.waitForTimeout(300);
  expect(await playing()).toEqual([false, null]);
});

/** The page's socket, which the test can cut and let through again. */
async function cuttable(page) {
  const c = { block: false, open: [] };
  await page.routeWebSocket(/socket\.io/, (ws) => { if (c.block) return ws.close(); c.open.push([ws, ws.connectToServer()]); });
  await page.route('**/socket.io/**', (r) => (c.block ? r.abort() : r.continue()));
  c.cut = async () => { c.block = true; for (const [ws, s] of c.open.splice(0)) { await ws.close(); await s.close(); } await expect.poll(() => status(page)).toMatch(/disconnect|reconnect|lost|offline/i); };
  return c;
}
const projectUrl = (project) => new RegExp(`/api/projects/${project.id}$`);
/** Model a and its note are drawn where a stands at `x`, and stay there when model b moves. */
async function bothAt(page, request, { project, a, b, onA }, x) {
  const t = { ...A0, x }, want = follow(TOP, A0, t);
  await waitDrawn(page, a.id, middle(t));
  await moreFrames(page, 20);
  expect(off((await drawnFrames(page)).at(-1).notes[onA.id], want)).toBeLessThan(0.001);
  await change(request, project, b, { transform: { ...B0, x: 0.35 } });
  await waitDrawn(page, b.id, middle({ ...B0, x: 0.35 }));
  await moreFrames(page, 20);
  const last = (await drawnFrames(page)).at(-1);
  expect(off(last.drawn[a.id].at, middle(t))).toBeLessThan(0.002);
  expect(off(last.notes[onA.id], want)).toBeLessThan(0.001);
}

test('after a reconnect a fetch that fails is tried again, and model and note agree', async ({ page, request }) => {
  const c = await cuttable(page), s = await scene(page, request, 'note-fetch-fails');
  await c.cut();
  await change(request, s.project, s.a, { transform: { ...A0, x: 0.5 } });
  let asked = 0; await page.route(projectUrl(s.project), (r) => (++asked <= 2 ? r.abort() : r.continue()));
  c.block = false;
  await bothAt(page, request, s, 0.5);
  expect(asked).toBe(3);
});

test('while the fetch keeps failing after a reconnect, what is said and written to the page reaches it', async ({ page, request }) => {
  const c = await cuttable(page), s = await scene(page, request, 'note-fetch-down-say');
  await c.cut();
  let asked = 0; await page.route(projectUrl(s.project), (r) => { asked++; return r.abort(); });
  c.block = false;
  await expect.poll(() => asked, { timeout: 20_000 }).toBeGreaterThan(0);
  const post = (at, data) => request.post(`${API}/api/projects/${s.project.id}${at}`, { data });
  await post('/control', { action: 'say', args: { text: 'one moment', holdMs: 3000 } });
  await expect.poll(() => status(page), { timeout: 1000 }).toBe('one moment');
  await post('/chat', { text: 'hello there' });
  await expect.poll(() => page.evaluate(() => window.__glossy.chat.messages.some((m) => m.text === 'hello there')), { timeout: 1000 }).toBe(true);
  expect(await page.evaluate((id) => window.__glossy.loaded.get(id).group.position.x, s.a.id)).toBe(-0.8);
});

test('while the fetch keeps failing no note is placed, moved or taken away, and all is right when it succeeds', async ({ page, request }) => {
  test.setTimeout(90_000);
  const c = await cuttable(page), s = await scene(page, request, 'note-fetch-down');
  await c.cut();
  await change(request, s.project, s.a, { transform: { ...A0, x: 0.5 } });
  let down = true, asked = 0; await page.route(projectUrl(s.project), (r) => { asked++; return down ? r.abort() : r.continue(); });
  c.block = false;
  await expect.poll(() => asked, { timeout: 20_000 }).toBeGreaterThan(0);
  await page.evaluate(() => { window.__drawn.length = 0; });
  // one note more on the moved model, one changed, one erased
  const fresh = await leave(request, s.project, [0.5, 0.1, -2.7], { assetId: s.a.id });   // lower down on it: two notes on one spot are drawn as a bunch, each a little off
  await request.patch(`${API}/api/projects/${s.project.id}/annotations/${s.onA.id}`, { data: { period: { from: '1950' } } });
  await request.delete(`${API}/api/projects/${s.project.id}/annotations/${s.loose.id}`);
  await expect.poll(() => asked, { timeout: 20_000 }).toBeGreaterThan(5);   // past the quick tries
  await moreFrames(page, 10);
  for (const f of await drawnFrames(page)) {                // model and notes as they were before the connection was lost
    expect(off(f.drawn[s.a.id].at, middle(A0))).toBeLessThan(0.002);
    expect(off(f.notes[s.onA.id], TOP)).toBeLessThan(0.001);
    expect([!!f.notes[s.loose.id], !!f.notes[fresh.id]]).toEqual([true, false]);
  }
  down = false;
  await page.waitForFunction((id) => window.__glossy.markers.has(id), fresh.id, { timeout: 20_000 });
  await bothAt(page, request, s, 0.5);
  const last = (await drawnFrames(page)).at(-1);
  expect([!!last.notes[s.loose.id], !!last.notes[fresh.id]]).toEqual([false, true]);
});

test('the answer to an earlier connection\'s fetch, when it comes last, changes nothing', async ({ page, request }) => {
  const c = await cuttable(page), s = await scene(page, request, 'note-fetch-order');
  let go; const held = new Promise((r) => { go = r; }); let asked = 0, came; const old = new Promise((r) => { came = r; });
  await page.route(projectUrl(s.project), async (r) => { const first = !asked++, res = await r.fetch(); if (first) await held; await r.fulfill({ response: res }); if (first) came(); });
  await c.cut(); c.block = false;
  await expect.poll(() => asked, { timeout: 20_000 }).toBe(1);
  await page.waitForTimeout(300);                           // the first answer, with the old place, is read from the server
  await c.cut();
  await change(request, s.project, s.a, { transform: { ...A0, x: 0.5 } });
  c.block = false;
  await waitDrawn(page, s.a.id, middle({ ...A0, x: 0.5 }));
  await moreFrames(page, 10);
  await page.evaluate(() => { window.__drawn.length = 0; });
  go(); await old;
  await moreFrames(page, 20);
  expect((await drawnFrames(page)).filter((f) => off(f.drawn[s.a.id].at, middle({ ...A0, x: 0.5 })) > 0.002)).toEqual([]);
  await bothAt(page, request, s, 0.5);
});

for (const how of ['together with its options', 'while it is loaded again']) test(`in the headset, always recording: a model that moves ${how} keeps the note on it`, async ({ page, request }) => {
  const { project, a } = await speaking(page, request, 'note-reload');
  if (how === 'together with its options') await change(request, project, a, { options: { again: 1 }, transform: FAR });
  else {
    let go; const held = new Promise((r) => { go = r; });
    await page.route('**/models/**/stove.obj', async (r) => { await held; await r.continue(); });
    await change(request, project, a, { options: { again: 1 } });
    await page.waitForFunction((id) => !window.__glossy.loaded.get(id).model, a.id);
    await change(request, project, a, { transform: FAR });
    await page.waitForFunction((id) => window.__glossy.loaded.get(id).group.position.x === 5, a.id);
    go();
  }
  await page.waitForFunction((id) => { const e = window.__glossy.loaded.get(id); return e.model && e.group.position.x === 5; }, a.id);
  await page.waitForTimeout(500);
  const n = await silence(page, request, project);
  expect(n.anchor.assetId).toBe(a.id);
  expect(n.anchor.x).toBeCloseTo(5, 1); expect(n.anchor.z).toBeCloseTo(-2, 2);
  await expect.poll(async () => off((await mark(page, n.id)).at, xyz(n))).toBeLessThan(0.001);
});

test('a saved note goes along when its model changes its options and its place at once', async ({ page, request }) => {
  const { project, a, onA, onB } = await scene(page, request, 'note-reload-saved');
  await change(request, project, a, { options: { again: 1 }, transform: A1 });
  await waitDrawn(page, a.id, middle(A1));
  await moreFrames(page, 15);
  const want = follow(TOP, A0, A1), last = (await drawnFrames(page)).at(-1);
  expect(off(last.notes[onA.id], want)).toBeLessThan(0.001);
  expect(off(last.notes[onB.id], xyz(onB))).toBeLessThan(0.001);
  expect(off(xyz(await stored(request, project, onA.id)), want)).toBeLessThan(0.001);
});

test('a fetch that hangs after a reconnect is given up after three seconds and tried again', async ({ page, request }) => {
  const c = await cuttable(page), s = await scene(page, request, 'note-fetch-hangs');
  await c.cut();
  await change(request, s.project, s.a, { transform: { ...A0, x: 0.5 } });
  const asked = []; await page.route(projectUrl(s.project), (r) => { asked.push(Date.now()); return asked.length === 1 ? undefined : r.continue(); });
  c.block = false;
  await expect.poll(() => asked.length, { timeout: 25_000 }).toBe(2);
  expect(asked[1] - asked[0]).toBeGreaterThan(3000); expect(asked[1] - asked[0]).toBeLessThan(5500);
  await bothAt(page, request, s, 0.5);
});

test('the page hears of notes again when, during a reconnect\'s fetch, the project was left and picked again and that opening failed', async ({ page, request }) => {
  const c = await cuttable(page), s = await scene(page, request, 'note-deaf');
  const other = await (await request.post(`${API}/api/projects`, { data: { name: 'note-deaf-other' } })).json();
  let asked = 0, go; const held = new Promise((r) => { go = r; });
  await page.route(projectUrl(other), async (r) => { await new Promise((done) => setTimeout(done, 300)); await r.continue().catch(() => {}); });
  await c.cut();
  await page.evaluate(() => fetch('/api/projects').then((r) => r.json()));
  await page.route(projectUrl(s.project), async (r) => { const n = ++asked; if (n === 1) { const res = await r.fetch(); await held; return r.fulfill({ response: res }); } return n === 2 ? r.abort() : r.continue(); });
  c.block = false;
  await expect.poll(() => asked, { timeout: 20_000 }).toBe(1);     // the reconnect's fetch is running
  await page.evaluate(([a, b]) => { const x = document.querySelector('#project'); for (const id of [b, a]) { x.value = id; x.dispatchEvent(new Event('change')); } }, [s.project.id, other.id]);
  await expect.poll(() => asked).toBe(2);                    // the opening's, which fails
  go();
  await page.waitForTimeout(300);
  const fresh = await leave(request, s.project, [1.2, 1.2, -3]);
  await page.waitForFunction((id) => window.__glossy.markers.has(id), fresh.id, { timeout: 8000 });
  expect(await page.evaluate(() => window.__glossy.project.id)).toBe(s.project.id);
  await bothAt(page, request, s, -0.8);
  expect(asked).toBeLessThan(6);
});
