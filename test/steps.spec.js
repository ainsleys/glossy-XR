// When the page drew a change of the room, as it reports it to the server
// (client/src/drawn.js), undo as it is seen, and the page times of a spoken
// message. What is drawn is read from the renderer (test/fixtures/frames.js).
import { test, expect } from '@playwright/test';
import { API, openProject, aimCamera, prepareRecording, status } from './helpers.js';
import { boxObj, add, watchFrames, drawnFrames, waitDrawn, moreFrames } from './fixtures/frames.js';

const T = (o) => ({ scale: 1, rotX: 0, rotY: 0, rotZ: 0, x: 0, y: 0, z: -3, pointSize: 0.01, ...o });
const middle = (o) => [T(o).x, T(o).y + 0.3, T(o).z];
const at = (o) => ({ transform: JSON.stringify(T(o)) });
const url = (p, rest) => `${API}/api/projects/${p.id}${rest}`;
const steps = async (request, p) => (await (await request.get(url(p, '/steps'))).json()).steps;
const reported = async (request, p, n) => { await expect.poll(async () => (await steps(request, p))[n - 1]?.t ?? null).not.toBeNull(); return (await steps(request, p))[n - 1].t; };
const change = async (request, p, a, data) => (await (await request.patch(url(p, `/assets/${a.id}`), { data })).json()).step.n;

async function opened(page, request, name) {
  const project = await openProject(page, request, name);
  await aimCamera(page, [0, 1.6, 2], [0, 0.6, -3]);
  await watchFrames(page);
  const first = await add(request, project.id, 'first.obj', boxObj(), at({}));
  await page.waitForFunction((id) => window.__glossy.loaded.get(id)?.model, first.id);
  await page.waitForTimeout(100);
  await aimCamera(page, [0, 1.6, 2], [0, 0.6, -3]);        // the first model framed the view
  await waitDrawn(page, first.id, middle({}));
  return { project, first };
}
/** The time is that of the first frame for which `is` holds: after the frame before it, and not after the frame itself. */
async function isFirst(page, is, t, from = 0) {
  const frames = (await drawnFrames(page)).slice(from);     // read after the report has come
  const i = frames.findIndex(is);
  expect(i).toBeGreaterThan(0);
  expect(t, `frame ${i} of ${frames.length}`).toBeGreaterThan(frames[i - 1].t);
  expect(t).toBeLessThanOrEqual(Math.ceil(frames[i].t));
}
const near = (d, p) => !!d && d.at.every((v, i) => Math.abs(v - p[i]) < 0.002);

test('the time of each change is that of the first frame that shows it: added, moved, hidden, shown, removed, and each taken back', async ({ page, request }) => {
  const { project } = await opened(page, request, 'steps-time');
  const clear = () => page.evaluate(() => { window.__drawn = window.__drawn.slice(-1); });
  await clear();
  const b = await add(request, project.id, 'b.obj', boxObj(), at({ x: -1.2 }));
  const drawn = (is) => async (n) => { const t = await reported(request, project, n); await moreFrames(page, 3); await isFirst(page, is, t); await clear(); };
  const atX = (x) => drawn((f) => near(f.drawn[b.id], middle({ x }))), gone = drawn((f) => !f.drawn[b.id]);
  await atX(-1.2)(2);
  await atX(1.2)(await change(request, project, b, { transform: T({ x: 1.2 }) }));
  await gone(await change(request, project, b, { visible: false }));
  await atX(1.2)(await change(request, project, b, { visible: true }));
  await gone((await (await request.delete(url(project, `/assets/${b.id}`))).json()).step.n);
  const undo = async () => (await (await request.post(url(project, '/steps/undo'), { data: {} })).json()).n;
  await atX(1.2)(await undo());                             // the removal
  await gone(await undo());                                 // the showing: hidden again
  await atX(1.2)(await undo());                             // the hiding
  await atX(-1.2)(await undo());                            // the move
  await gone(await undo());                                 // the adding
  expect((await steps(request, project)).map((s) => s.n)).toEqual(Array.from({ length: 11 }, (_, i) => i + 1));
});

test('no time is given before the change is really drawn: not while the file loads, not while it is out of view', async ({ page, request }) => {
  const { project } = await opened(page, request, 'steps-wait');
  let release; const held = new Promise((r) => { release = r; });
  await page.route('**/models/**/slow.obj', async (r) => { await held; await r.continue(); });
  const slow = await add(request, project.id, 'slow.obj', boxObj(), at({ x: -1.2 }));
  const behind = await add(request, project.id, 'behind.obj', boxObj(), at({ z: 8 }));
  await page.waitForFunction((id) => window.__glossy.loaded.get(id)?.model, behind.id);
  await moreFrames(page, 30); await page.waitForTimeout(300);
  expect((await steps(request, project)).slice(1).map((s) => s.t)).toEqual([null, null]);
  release();
  const t = await reported(request, project, 2);
  await isFirst(page, (f) => f.drawn[slow.id], t);
  await moreFrames(page, 10);
  expect((await steps(request, project))[2].t).toBeNull();
  await aimCamera(page, [0, 1.6, 2], [0, 0.6, 8]);         // the person turns round
  await isFirst(page, (f) => f.drawn[behind.id], await reported(request, project, 3));
});

test('a move that another one replaced before any frame showed it has no time', async ({ page, request }) => {
  const { project, first } = await opened(page, request, 'steps-replaced');
  // both messages reach the page in one go, between two frames
  await page.evaluate(() => { window.__loop = null; const raf = window.requestAnimationFrame; window.requestAnimationFrame = (f) => { window.__loop = f; return 0; }; window.__resume = () => { window.requestAnimationFrame = raf; raf(window.__loop); }; });
  await page.waitForFunction(() => window.__loop, null, { polling: 50 });
  await change(request, project, first, { transform: T({ x: 0.5 }) });
  await change(request, project, first, { transform: T({ x: 1 }) });
  await page.waitForFunction((id) => window.__glossy.loaded.get(id).group.position.x === 1, first.id, { polling: 50 });
  await page.evaluate(() => window.__resume());
  await isFirst(page, (f) => near(f.drawn[first.id], middle({ x: 1 })), await reported(request, project, 3));
  await page.waitForTimeout(300);
  expect((await steps(request, project))[1].t).toBeNull();
});

test('of two open pages the one that the newest header names gives the time', async ({ page, request, context }) => {
  const { project, first } = await opened(page, request, 'steps-two');
  const other = await context.newPage();
  await other.goto(`/?project=${project.id}`);
  await other.waitForFunction((id) => window.__glossy?.loaded.get(id)?.model, first.id);
  await other.waitForTimeout(500);
  await aimCamera(other, [0, 1.6, 2], [0, 0.6, -3]);
  await watchFrames(other);
  await waitDrawn(other, first.id, middle({}));
  for (const [who, x] of [[page, 0.5], [other, 1], [page, -0.5]]) {
    const session = await who.evaluate(() => window.__glossy.log.session);
    expect((await request.post(url(project, '/steps/header'), { data: { session } })).status()).toBe(201);
    await who.bringToFront();
    const from = await who.evaluate(() => window.__drawn.length - 1);
    const n = await change(request, project, first, { transform: T({ x }) }), t = await reported(request, project, n);
    await isFirst(who, (f) => near(f.drawn[first.id], middle({ x })), t, from);   // the two pages' clocks began seconds apart
  }
});

test('the page says which changes are its own: its first fit, and what the person does in its panel, timed when it was seen', async ({ page, request }) => {
  const { project, first } = await opened(page, request, 'steps-own');
  const fitted = await add(request, project.id, 'fitted.obj', boxObj());
  const t = await reported(request, project, 3);
  expect((await steps(request, project)).slice(1).map((s) => [s.kind, s.who, s.item, s.before?.pos ?? null])).toEqual([['add', 'agent', fitted.id, null], ['move', 'page', fitted.id, null]]);
  expect(t).toBe((await steps(request, project))[1].t);     // drawn for the first time at the fitted place
  // the first model is moved in the panel, looked at, and saved half a second later
  await page.evaluate(() => { [...document.querySelectorAll('#assetList .name')].find((e) => e.textContent === 'first.obj').click(); const x = document.querySelector('#tX'); x.value = '0.6'; x.dispatchEvent(new Event('input')); });
  await page.waitForTimeout(500);
  const clicked = await page.evaluate(() => { document.querySelector('#saveTransform').click(); return performance.now(); });
  const moved = await reported(request, project, 4);
  await isFirst(page, (f) => near(f.drawn[first.id], middle({ x: 0.6 })), moved);
  expect(moved).toBeLessThan(clicked - 300);
  const shownUntil = await page.evaluate(() => window.__drawn.length - 1);
  await page.evaluate(() => { const b = document.querySelector('#assetList .selected .vis'); b.checked = false; b.dispatchEvent(new Event('change')); });
  await isFirst(page, (f) => !f.drawn[first.id], await reported(request, project, 5), shownUntil);
  await page.evaluate(() => document.querySelector('#assetList .selected .del').click());
  await reported(request, project, 6);
  expect((await steps(request, project)).slice(3).map((s) => [s.kind, s.who])).toEqual([['move', 'person'], ['hide', 'person'], ['remove', 'person']]);
});

test('a removal that is taken back brings the model and its note back into the picture', async ({ page, request }) => {
  const { project, first } = await opened(page, request, 'steps-back');
  const fd = new FormData();
  fd.append('audio', new Blob([new Uint8Array(64)], { type: 'audio/webm' }), 'clip.webm');
  for (const [k, v] of Object.entries({ x: 0, y: 0.6, z: -2.7, author: 'T', consent: 'true', assetId: first.id })) fd.append(k, String(v));
  const note = await (await request.post(url(project, '/annotations'), { multipart: fd })).json();
  const has = (yes) => page.waitForFunction(([m, n, yes]) => { const f = window.__drawn.at(-1); return !!f.drawn[m] === yes && !!f.notes[n] === yes; }, [first.id, note.id, yes]);
  await has(true);
  await request.delete(url(project, `/assets/${first.id}`)); await has(false);
  await request.post(url(project, '/steps/undo'), { data: {} }); await has(true);
  const f = (await drawnFrames(page)).at(-1);
  expect(near(f.drawn[first.id], middle({}))).toBe(true);
  expect(Math.hypot(f.notes[note.id][0], f.notes[note.id][1] - 0.6, f.notes[note.id][2] + 2.7)).toBeLessThan(0.001);
});

test('in the headset, talk mode: a message carries where the voice began and its last sound, not the end of the wait after it', async ({ page, request }) => {
  await page.addInitScript({ path: 'node_modules/iwer/build/iwer.js' });
  await page.addInitScript(() => { const d = new IWER.XRDevice(IWER.metaQuest3); d.installRuntime({ forceInstall: true }); d.position.set(0, 1.6, 0.6); d.primaryInputMode = 'hand'; window.__xr = d; });
  const project = await openProject(page, request, 'steps-talk', '&talk=1');
  await prepareRecording(page, 'Speaker');
  await page.locator('#VRButton').click();
  await page.waitForFunction(() => window.__glossy.renderer.xr.isPresenting && window.__glossy.handsPresent, null, { timeout: 15_000 });
  await expect.poll(() => status(page), { timeout: 15_000 }).toMatch(/^listening to you/);
  await page.waitForTimeout(1500);
  const muted = await page.evaluate(() => { for (const t of window.__glossy.recorder.stream.getAudioTracks()) t.enabled = false; return performance.now(); });
  await expect.poll(async () => (await (await request.get(url(project, '/chat'))).json()).length, { timeout: 15_000 }).toBe(1);
  const got = await page.evaluate(() => performance.now());
  const [m] = await (await request.get(url(project, '/chat'))).json();
  await page.evaluate(() => window.__glossy.log.flush());
  const known = (await (await request.get(url(project, '/events'))).json()).find((e) => e.kind === 'chat:listen').t;
  expect(m.t0).toBeLessThan(known - 100);                   // the voice began before the page knew that it was one
  expect(m.t0).toBeGreaterThan(known - 5000);
  expect(m.t1).toBeGreaterThan(muted - 1000);               // the spoken sentence has pauses of under a second
  expect(m.t1).toBeLessThan(muted + 300);
  expect(got - m.t1).toBeGreaterThan(2300);                 // the wait is not in it
});

test('what the person removes at the page is deleted for good with its file; what a program removes can come back', async ({ page, request }) => {
  const { project, first } = await opened(page, request, 'steps-purge');
  const second = await add(request, project.id, 'second.obj', boxObj(), at({ x: -1.2 }));
  await waitDrawn(page, second.id, middle({ x: -1.2 }));
  await page.evaluate(() => { [...document.querySelectorAll('#assetList li')].find((li) => li.querySelector('.name').textContent === 'first.obj').querySelector('.del').click(); });
  await waitDrawn(page, first.id, null);
  await expect.poll(async () => (await request.get(`${API}${first.url}`)).status()).toBe(404);
  const mine = (await steps(request, project)).at(-1);
  expect([mine.kind, mine.who, mine.item]).toEqual(['remove', 'person', first.id]);
  expect((await request.post(url(project, '/steps/undo'), { data: { undoes: mine.n } })).status()).toBe(409);
  await request.delete(url(project, `/assets/${second.id}`)); await waitDrawn(page, second.id, null);
  expect((await request.post(url(project, '/steps/undo'), { data: {} })).status()).toBe(201);
  await waitDrawn(page, second.id, middle({ x: -1.2 }));
  expect((await request.get(`${API}${second.url}`)).status()).toBe(200);
});

test('a change of a hidden model has no time; the step that hides it has that of the first frame without it', async ({ page, request }) => {
  const { project, first } = await opened(page, request, 'steps-hidden');
  const from = await page.evaluate(() => window.__drawn.length - 1);
  const n = await change(request, project, first, { visible: false });
  await change(request, project, first, { transform: T({ x: 1 }) });   // hidden all the time
  await isFirst(page, (f) => !f.drawn[first.id], await reported(request, project, n), from);
  await request.delete(url(project, `/assets/${first.id}`));
  await reported(request, project, 4);
  await request.post(url(project, '/steps/undo'), { data: {} });        // it comes back, and is hidden
  await page.waitForFunction((id) => window.__glossy.loaded.get(id)?.model, first.id);
  await moreFrames(page, 20); await page.waitForTimeout(300);
  const t = (await steps(request, project)).map((s) => [s.kind, s.t !== null]);
  expect(t).toEqual([['add', true], ['hide', true], ['move', false], ['remove', true], ['undo', false]]);
  const shown = await change(request, project, first, { visible: true });
  await isFirst(page, (f) => near(f.drawn[first.id], middle({ x: 1 })), await reported(request, project, shown), from);
});
