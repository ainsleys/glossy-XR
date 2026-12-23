// The scene changes while somebody is in it. The test's `request` plays a
// program at the laptop that adds, moves, hides and removes models; the page
// plays the wearer. When one model changes, every other model stays drawn in
// every frame. What is drawn is read from the renderer (test/fixtures/frames.js).
import { test, expect } from '@playwright/test';
import { API, openProject, aimCamera } from './helpers.js';
import { png } from './fixtures/scenes.mjs';
import { boxObj, add, watchFrames, drawnFrames, waitDrawn, moreFrames } from './fixtures/frames.js';

const FIRST = { x: 0, y: 0, z: -3 }, LEFT = { x: -1.2, y: 0, z: -3 }, RIGHT = { x: 1.2, y: 0.4, z: -3 };
const middle = (t) => [t.x, t.y + 0.3, t.z];              // of a 0.6 m box standing there
const at = (t) => ({ transform: JSON.stringify(t) });
const assetUrl = (project, asset) => `${API}/api/projects/${project.id}/assets/${asset.id}`;
const stored = async (request, project, asset) => (await (await request.get(`${API}/api/projects/${project.id}`)).json()).assets.find((a) => a.id === asset.id);
const eye = (page) => page.evaluate(() => { const g = window.__glossy; g.camera.updateWorldMatrix(true, false); return [...g.camera.matrixWorld.elements, ...g.rig.position.toArray()].map((v) => +v.toFixed(4)); });

/** A project with one box in view, its frames being watched. */
async function withFirst(page, request, name) {
  const project = await openProject(page, request, name);
  const first = await add(request, project.id, 'first.obj', boxObj(), at(FIRST));
  await page.waitForFunction((id) => window.__glossy.loaded.get(id)?.model, first.id);
  await aimCamera(page, [0, 1.6, 2], [0, 0.6, -3]);
  await watchFrames(page);
  await waitDrawn(page, first.id, middle(FIRST));
  const mesh = (await drawnFrames(page))[0].drawn[first.id].mesh;
  /** The first box was drawn in every frame so far, at its place, as the mesh it was at the start. */
  const undisturbed = async () => {
    await moreFrames(page);
    const frames = await drawnFrames(page);
    expect(frames.filter((f) => !f.drawn[first.id]).length, `frames of ${frames.length} without the first model`).toBe(0);
    expect([...new Set(frames.map((f) => f.drawn[first.id].mesh))]).toEqual([mesh]);
    expect([...new Set(frames.map((f) => f.drawn[first.id].at.join()))]).toEqual([middle(FIRST).join()]);
    return frames;
  };
  return { project, first, undisturbed };
}
const places = (frames, asset) => [...new Set(frames.map((f) => f.drawn[asset.id]?.at.join()).filter(Boolean))];

test('a model added from outside appears at its place while the other stays drawn, and the view does not move', async ({ page, request }) => {
  const { project, undisturbed } = await withFirst(page, request, 'live-add');
  const before = await eye(page);
  const second = await add(request, project.id, 'second.obj', boxObj(), at(LEFT));
  await waitDrawn(page, second.id, middle(LEFT));
  const frames = await undisturbed();
  expect(places(frames, second)).toEqual([middle(LEFT).join()]);   // never anywhere else, not even for one frame
  expect(await eye(page)).toEqual(before);
});

test('a model moved from outside is drawn at its new place at once, turned and sized as sent', async ({ page, request }) => {
  const { project, undisturbed } = await withFirst(page, request, 'live-move');
  const second = await add(request, project.id, 'second.obj', boxObj(), at(LEFT));
  await waitDrawn(page, second.id, middle(LEFT));
  await request.patch(assetUrl(project, second), { data: { transform: { ...RIGHT, scale: 0.5, rotZ: 90 } } });
  await waitDrawn(page, second.id, [RIGHT.x - 0.15, RIGHT.y, RIGHT.z]);   // half the size, lying on its side: its middle is now beside its foot
  const frames = await undisturbed();
  expect(new Set(frames.map((f) => f.drawn[second.id]?.mesh).filter(Boolean)).size).toBe(1);   // moved, not loaded again
});

test('a model hidden and shown from outside goes and comes back without loading anything', async ({ page, request }) => {
  const { project, undisturbed } = await withFirst(page, request, 'live-hide');
  const second = await add(request, project.id, 'second.obj', boxObj(), at(LEFT));
  await waitDrawn(page, second.id, middle(LEFT));
  await request.patch(assetUrl(project, second), { data: { visible: false } });
  await waitDrawn(page, second.id, null);
  await request.patch(assetUrl(project, second), { data: { visible: true } });
  await waitDrawn(page, second.id, middle(LEFT));
  const frames = await undisturbed();
  expect(new Set(frames.map((f) => f.drawn[second.id]?.mesh).filter(Boolean)).size).toBe(1);
});

test('a model removed from outside is gone from the scene while the other stays drawn', async ({ page, request }) => {
  const { project, first, undisturbed } = await withFirst(page, request, 'live-remove');
  const second = await add(request, project.id, 'second.obj', boxObj(), at(LEFT));
  await waitDrawn(page, second.id, middle(LEFT));
  expect((await request.delete(assetUrl(project, second))).status()).toBe(200);
  await waitDrawn(page, second.id, null);
  await undisturbed();
  expect(await page.evaluate(() => [[...window.__glossy.loaded.keys()], window.__glossy.assetsRoot.children.length])).toEqual([[first.id], 1]);
});

test('changed options load that one model again and no other', async ({ page, request }) => {
  const { project, undisturbed } = await withFirst(page, request, 'live-options');
  const picture = await add(request, project.id, 'picture.png', await png(8, 8), at(LEFT));
  await waitDrawn(page, picture.id, [LEFT.x, 0.5, LEFT.z]);
  await request.patch(assetUrl(project, picture), { data: { options: { mode: 'sphere' } } });
  await waitDrawn(page, picture.id, [LEFT.x, 0, LEFT.z]);    // a panorama's middle is its centre
  const frames = await undisturbed();
  expect(new Set(frames.map((f) => f.drawn[picture.id]?.mesh).filter(Boolean)).size).toBe(2);
});

test('an upload with a transform is stored as sent and drawn there, and the page writes nothing', async ({ page, request }) => {
  const project = await openProject(page, request, 'live-placed');
  const writes = [];
  page.on('request', (r) => { if (r.method() === 'PATCH' && r.url().includes('/assets/')) writes.push(r.postData()); });
  await watchFrames(page);
  const sent = { scale: 1, rotX: 0, rotY: 90, rotZ: 0, x: 0.25, y: 0.5, z: -3, pointSize: 0.01 };
  const box = await add(request, project.id, 'box.obj', boxObj(), at(sent));
  expect(box.transform).toEqual(sent);
  await page.waitForFunction((id) => window.__glossy.loaded.get(id)?.model, box.id);
  await aimCamera(page, [0, 1.6, 2], [0, 0.6, -3]);
  await waitDrawn(page, box.id, [0.25, 0.8, -3]);
  await moreFrames(page, 20);
  expect(places(await drawnFrames(page), box)).toEqual(['0.25,0.8,-3']);
  expect(writes).toEqual([]);
  expect((await stored(request, project, box)).transform).toEqual(sent);
});

test('a position that arrives while the file still loads is used, and is not replaced by the auto-fit', async ({ page, request }) => {
  const { project, undisturbed } = await withFirst(page, request, 'live-late-position');
  let release; const held = new Promise((r) => { release = r; });
  await page.route('**/models/**/second.obj', async (route) => { await held; await route.continue(); });
  const second = await add(request, project.id, 'second.obj', boxObj());
  await page.waitForFunction((id) => window.__glossy.loaded.has(id), second.id);
  await request.patch(assetUrl(project, second), { data: { transform: RIGHT } });
  await page.waitForFunction((id) => window.__glossy.loaded.get(id).asset.transform.x !== undefined, second.id);
  release();
  await waitDrawn(page, second.id, middle(RIGHT));
  expect(places(await undisturbed(), second)).toEqual([middle(RIGHT).join()]);
  expect((await stored(request, project, second)).transform).toMatchObject(RIGHT);
});

test('a model removed while its file still loads never appears, and nothing is written about it', async ({ page, request }) => {
  const { project, first, undisturbed } = await withFirst(page, request, 'live-late-remove');
  const writes = [];
  page.on('request', (r) => { if (r.method() === 'PATCH' && r.url().includes('/assets/')) writes.push(r.url()); });
  let release; const held = new Promise((r) => { release = r; });
  await page.route('**/models/**/second.obj', async (route) => { await held; await route.fulfill({ body: boxObj() }); });   // the file itself is gone from the server by then
  const answered = page.waitForResponse('**/models/**/second.obj');
  const second = await add(request, project.id, 'second.obj', boxObj());
  await page.waitForFunction((id) => window.__glossy.loaded.has(id), second.id);
  await request.delete(assetUrl(project, second));
  await page.waitForFunction((id) => !window.__glossy.loaded.has(id), second.id);
  release(); await answered;
  await moreFrames(page, 20);
  expect(places(await undisturbed(), second)).toEqual([]);
  expect(writes).toEqual([]);                               // no auto-fit of a model that is not there any more
  expect(await page.evaluate(() => [[...window.__glossy.loaded.keys()], window.__glossy.assetsRoot.children.length])).toEqual([[first.id], 1]);
});

test('the page that moves a model does not jump when its own saves come back, and still follows a move from outside', async ({ page, request }) => {
  const { project, first } = await withFirst(page, request, 'live-echo');
  let answers = 0; page.on('response', (r) => { if (r.request().method() === 'PATCH') answers++; });
  let late = true;                                          // the first save is slow on its way: the second must not overtake it
  await page.route('**/assets/*', async (r) => { if (r.request().method() === 'PATCH' && late) { late = false; await new Promise((done) => setTimeout(done, 400)); } await r.continue(); });
  // save, move on, save, move on, in one go: both saves come back when the model is already further
  await page.evaluate(() => {
    const x = document.querySelector('#tX'), save = document.querySelector('#saveTransform');
    const to = (v) => { x.value = String(v); x.dispatchEvent(new Event('input')); };
    window.__drawn.length = 0;
    to(0.2); save.click(); to(0.4); save.click(); to(0.6);
  });
  await page.waitForFunction((id) => window.__glossy.loaded.get(id).asset.transform.x === 0.4, first.id);   // the second save has come back
  await expect.poll(() => answers).toBe(2);                 // and both are stored, in whatever order they went
  await moreFrames(page);
  expect(places(await drawnFrames(page), first)).toEqual(['0.6,0.3,-3']);
  expect((await stored(request, project, first)).transform.x).toBe(0.4);
  expect(await page.inputValue('#tX')).toBe('0.6');
  await request.patch(assetUrl(project, first), { data: { transform: { ...FIRST, x: -0.5 } } });
  await waitDrawn(page, first.id, [-0.5, 0.3, -3]);
  await expect.poll(() => page.inputValue('#tX')).toBe('-0.5');
});

test('in the headset: a model is added, moved, hidden and removed while the other stays drawn in every frame', async ({ page, request }) => {
  await page.addInitScript({ path: 'node_modules/iwer/build/iwer.js' });
  await page.addInitScript(() => {
    const dev = new IWER.XRDevice(IWER.metaQuest3);
    dev.installRuntime({ forceInstall: true });
    dev.position.set(0, 1.6, 0.6);
  });
  const { project, undisturbed } = await withFirst(page, request, 'live-xr');
  await page.locator('#VRButton').click();
  await page.waitForFunction(() => window.__glossy.renderer.xr.isPresenting, null, { timeout: 15_000 });
  await moreFrames(page, 5);
  const before = await eye(page);
  const second = await add(request, project.id, 'second.obj', boxObj(), at(LEFT));
  await waitDrawn(page, second.id, middle(LEFT));
  await request.patch(assetUrl(project, second), { data: { transform: RIGHT } });
  await waitDrawn(page, second.id, middle(RIGHT));
  await request.patch(assetUrl(project, second), { data: { visible: false } });
  await waitDrawn(page, second.id, null);
  await request.patch(assetUrl(project, second), { data: { visible: true } });
  await waitDrawn(page, second.id, middle(RIGHT));
  await request.delete(assetUrl(project, second));
  await waitDrawn(page, second.id, null);
  const frames = await undisturbed();
  expect(places(frames, second)).toEqual([middle(LEFT).join(), middle(RIGHT).join()]);
  expect(await page.evaluate(() => window.__glossy.renderer.xr.isPresenting)).toBe(true);
  expect(await eye(page)).toEqual(before);
});

test('the page\'s first fit, when it reaches the server late, does not undo a place given meanwhile', async ({ page, request }) => {
  const { project, undisturbed } = await withFirst(page, request, 'live-late-fit');
  let release; const held = new Promise((r) => { release = r; });
  await page.route('**/assets/*', async (r) => { if (r.request().method() === 'PATCH') await held; await r.continue(); });
  const fit = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().includes('/assets/'));
  const second = await add(request, project.id, 'second.obj', boxObj());
  await fit;
  await request.patch(assetUrl(project, second), { data: { transform: RIGHT } });
  await waitDrawn(page, second.id, middle(RIGHT));
  const answered = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes('/assets/'));
  release();
  expect((await (await answered).json()).transform).toMatchObject(RIGHT);   // answered with what is stored
  await undisturbed();
  expect((await stored(request, project, second)).transform).toMatchObject(RIGHT);
  expect((await drawnFrames(page)).at(-1).drawn[second.id].at).toEqual(middle(RIGHT));
  await request.patch(assetUrl(project, second), { data: { transform: LEFT } });   // and the page still follows
  await waitDrawn(page, second.id, middle(LEFT));
});

test('a save that hangs holds back the next one only for a while', async ({ page, request }) => {
  const { project, first } = await withFirst(page, request, 'live-hang');
  const sent = []; let go; const held = new Promise((r) => { go = r; });
  await page.route('**/assets/*', async (r) => {
    if (r.request().method() !== 'PATCH') return r.continue();
    sent.push(r.request().postDataJSON().transform.x);
    if (sent.length === 1) { await held; return r.abort().catch(() => {}); }
    await r.continue();
  });
  await page.evaluate(() => {
    const x = document.querySelector('#tX'), save = document.querySelector('#saveTransform');
    for (const v of [0.2, 0.4]) { x.value = String(v); x.dispatchEvent(new Event('input')); save.click(); }
  });
  await expect.poll(async () => (await stored(request, project, first)).transform.x, { timeout: 14_000 }).toBe(0.4);
  expect(sent).toEqual([0.2, 0.4]);
  await waitDrawn(page, first.id, [0.4, 0.3, -3]);
  go();
});

test('a project opened twice at once is asked for twice, not over and over, and is open and drawn; of two projects the last one asked for stays', async ({ page, request }) => {
  const { project } = await withFirst(page, request, 'live-open-twice');
  const other = await (await request.post(`${API}/api/projects`, { data: { name: 'live-open-other' } })).json();
  const box = await add(request, other.id, 'box.obj', boxObj(), at(LEFT));
  let asked = 0; await page.route(new RegExp(`/api/projects/${other.id}$`), async (r) => { asked++; await r.continue(); });
  const open = (from, to) => request.post(`${API}/api/projects/${from.id}/control`, { data: { action: 'project', args: { id: to.id } } });
  await Promise.all([open(project, other), open(project, other)]);
  await page.waitForFunction((id) => window.__glossy.project.id === id && window.__glossy.loaded.size === 1, other.id);
  await aimCamera(page, [0, 1.6, 2], [0, 0.6, -3]);
  await waitDrawn(page, box.id, middle(LEFT));
  await page.waitForTimeout(1500);
  expect(asked).toBeLessThanOrEqual(2);
  // back to the first and at once to the other again: the first one's slow answer must not win
  await page.route(new RegExp(`/api/projects/${project.id}$`), async (r) => { await new Promise((done) => setTimeout(done, 800)); await r.continue(); });
  await page.evaluate(([a, b]) => { const s = document.querySelector('#project'); for (const id of [a, b]) { s.value = id; s.dispatchEvent(new Event('change')); } }, [project.id, other.id]);
  await page.waitForTimeout(1500);
  expect(await page.evaluate(() => window.__glossy.project.id)).toBe(other.id);
  await waitDrawn(page, box.id, middle(LEFT));
});

/** Click the first model's box in the asset list: hidden when it was shown, shown when it was hidden. */
const toggle = (page) => page.evaluate(() => { const b = document.querySelector('#assetList .vis'); b.checked = !b.checked; b.dispatchEvent(new Event('change')); });
const place = (page, x) => page.evaluate((x) => { const i = document.querySelector('#tX'); i.value = String(x); i.dispatchEvent(new Event('input')); document.querySelector('#saveTransform').click(); }, x);

test('a change that was given up does not hide the same change from outside later', async ({ page, request }) => {
  const { project, first } = await withFirst(page, request, 'live-given-up');
  let hang = true;
  await page.route('**/assets/*', async (r) => { if (r.request().method() === 'PATCH' && hang) { hang = false; return; } await r.continue(); });
  const shown = page.waitForResponse((r) => r.request().method() === 'PATCH', { timeout: 20_000 });
  await toggle(page); await page.waitForTimeout(200); await toggle(page);
  await shown;                                              // the hide was given up, the show is stored
  await request.patch(assetUrl(project, first), { data: { visible: false } });
  await waitDrawn(page, first.id, null);
  expect((await stored(request, project, first)).visible).toBe(false);
});

test('changes stored while the socket was down do not hide the same changes from outside later: hidden, and moved', async ({ page, request }) => {
  let block = false; const open = [];
  await page.routeWebSocket(/socket\.io/, (ws) => { if (block) return ws.close(); open.push([ws, ws.connectToServer()]); });
  await page.route('**/socket.io/**', (r) => (block ? r.abort() : r.continue()));
  const { project, first } = await withFirst(page, request, 'live-unheard');
  block = true; for (const [ws, s] of open.splice(0)) { await ws.close(); await s.close(); }
  await expect.poll(() => page.evaluate(() => window.__glossy.status)).toMatch(/disconnect|reconnect|lost|offline/i);
  await toggle(page); await toggle(page);
  await place(page, 0.7); await place(page, 0);
  await expect.poll(async () => { const a = await stored(request, project, first); return [a.visible, a.transform.x]; }).toEqual([true, 0]);
  await page.waitForTimeout(300);
  block = false;
  const fresh = await add(request, project.id, 'fresh.obj', boxObj(), at(LEFT));
  await waitDrawn(page, fresh.id, middle(LEFT));            // connected again and up to date
  await request.patch(assetUrl(project, first), { data: { transform: { ...FIRST, x: 0.7 } } });
  await waitDrawn(page, first.id, middle({ ...FIRST, x: 0.7 }));
  await request.patch(assetUrl(project, first), { data: { visible: false } });
  await waitDrawn(page, first.id, null);
  const a = await stored(request, project, first);
  expect([a.visible, a.transform.x]).toEqual([false, 0.7]);
});
