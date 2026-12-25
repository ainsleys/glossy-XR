// A model that is added gets its programs and its textures before it is shown
// (client/src/prepare.js). Programs are counted by the renderer's own numbers,
// textures by the calls that reach the graphics driver, and what is drawn is
// read from the renderer (test/fixtures/frames.js).
import { test, expect } from '@playwright/test';
import { API, openProject, aimCamera } from './helpers.js';
import { cubeGltf, png } from './fixtures/scenes.mjs';
import { boxObj, add, watchFrames, waitDrawn, drawnFrames, moreFrames } from './fixtures/frames.js';

const FIRST = [1.2, 0.3, -3], LEFT = { x: -1.2, y: 0, z: -3 }, NEAR = { x: 0, y: 0, z: -2.5 };
const middle = (t) => [t.x, t.y + 0.3, t.z];
const url = (project, rest) => `${API}/api/projects/${project.id}${rest}`;
const SIDES = [[48, 24], [48, 12], [48, 6]];                // no other texture of the page has these

/** A 0.6 m cube with a colour, a normal and a roughness texture, each of its own size. Its kind of material is like no other in the page. `tall`: the textures stand upright, so that two models can be told apart. */
async function addTextured(request, project, transform, tall) {
  const doc = JSON.parse(cubeGltf({ centre: [0, 0.3, 0], size: 0.6, name: 'cube' })), fd = new FormData();
  doc.images = SIDES.map((_, i) => ({ uri: `t${i}.png` })); doc.textures = SIDES.map((_, source) => ({ source }));
  doc.materials = [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicRoughnessTexture: { index: 2 } }, normalTexture: { index: 1 } }];
  doc.meshes[0].primitives[0].material = 0;
  fd.append('model', new Blob([JSON.stringify(doc)]), 'cube.gltf');
  for (const [i, [w, h]] of SIDES.entries()) fd.append('files', new Blob([await png(...(tall ? [h, w] : [w, h]))]), `t${i}.png`);
  fd.append('transform', JSON.stringify(transform));
  return (await request.post(url(project, '/assets'), { multipart: fd })).json();
}
/** A project with a box in view that stays. From here on each frame also has `sent`, the sizes of the model textures handed over since the frame before, and `programs`, the number of the newest program at its end. */
async function opened(page, request, name) {
  const project = await openProject(page, request, name);
  const first = await add(request, project.id, 'first.obj', boxObj(), { transform: '{"x":1.2,"y":0,"z":-3}' });
  await page.waitForFunction((id) => window.__glossy.loaded.get(id)?.model, first.id);
  await page.waitForTimeout(100);
  await aimCamera(page, [0, 1.6, 2], [0, 0.6, -3]);
  await watchFrames(page);
  await page.evaluate((sides) => {
    const { renderer, scene } = window.__glossy, gl = renderer.getContext(), make = gl.texStorage2D.bind(gl), after = scene.onAfterRender, compile = renderer.compileAsync;
    let sent = []; window.__drawn.length = 0;               // the frames before this one were not counted
    gl.texStorage2D = (...a) => { if (sides.some(([w, h]) => (a[3] === w && a[4] === h) || (a[3] === h && a[4] === w))) sent.push(`${a[3]}x${a[4]}`); return make(...a); };
    scene.onAfterRender = (...a) => { after(...a); Object.assign(window.__drawn.at(-1), { sent, programs: Math.max(...renderer.info.programs.map((p) => p.id)) }); sent = []; };
    let held = null;                                        // hold(): from now on programs report ready only after release()
    window.__hold = () => { held = new Promise((r) => { window.__release = r; }); };
    renderer.compileAsync = async (...a) => { const wait = held; await compile.apply(renderer, a); await wait; window.__compiled = (window.__compiled || 0) + 1; };
  }, SIDES);
  await waitDrawn(page, first.id, FIRST);
  await moreFrames(page, 3);
  const stays = async () => { const frames = await drawnFrames(page); expect(frames.filter((f) => f.drawn[first.id]?.at.join() !== FIRST.join()).length, `frames of ${frames.length} without the first model`).toBe(0); return frames; };
  return { project, first, stays };
}
/** Nothing is left for the frame that first draws the asset: its programs are there, and its textures went over before, one to a frame. */
function preparedBefore(frames, id, tall) {
  const own = SIDES.map(([w, h]) => (tall ? `${h}x${w}` : `${w}x${h}`));
  const i = frames.findIndex((f) => f.drawn[id]);
  expect(i).toBeGreaterThan(0);
  expect(frames[i].programs, 'no program is built in the frame that first draws it').toBe(frames[i - 1].programs);
  expect(frames[i].sent.filter((x) => own.includes(x)), 'none of its textures is handed over in that frame').toEqual([]);
  expect(frames.map((f) => f.sent.length).filter((n) => n > 1), 'one texture to a frame').toEqual([]);
  expect(frames.flatMap((f) => f.sent).filter((x) => own.includes(x)).sort()).toEqual([...own].sort());
}
const inHeadset = async (page) => {
  await page.locator('#VRButton').click();
  await page.waitForFunction(() => window.__glossy.renderer.xr.isPresenting, null, { timeout: 15_000 });
  await moreFrames(page, 5);
};
/** Wait until the page has everything of the held model but the word that its programs are ready. */
const waitHeld = async (page) => { await page.waitForFunction((n) => window.__drawn.flatMap((f) => f.sent).length === n, SIDES.length); await moreFrames(page, 5); };

for (const headset of [false, true]) test(`${headset ? 'in the headset: ' : ''}the frame that first draws a model builds no program and hands over no texture, and the others stay drawn`, async ({ page, request }) => {
  if (headset) {
    await page.addInitScript({ path: 'node_modules/iwer/build/iwer.js' });
    await page.addInitScript(() => { const dev = new IWER.XRDevice(IWER.metaQuest3); dev.installRuntime({ forceInstall: true }); dev.position.set(0, 1.6, 0.6); });
  }
  const { project, stays } = await opened(page, request, 'prepare-first' + (headset ? '-xr' : ''));
  if (headset) await inHeadset(page);
  const before = (await drawnFrames(page)).at(-1).programs;
  const cube = await addTextured(request, project, LEFT);
  await waitDrawn(page, cube.id, middle(LEFT));
  await moreFrames(page);
  const frames = await stays();
  preparedBefore(frames, cube.id);
  expect(frames.at(-1).programs).toBeGreaterThan(before);   // it did need a program that the page had not
});

test('two models added at once share the frames: never two textures in one', async ({ page, request }) => {
  const { project, stays } = await opened(page, request, 'prepare-two');
  const [a, b] = await Promise.all([addTextured(request, project, LEFT), addTextured(request, project, NEAR, true)]);
  await waitDrawn(page, a.id, middle(LEFT)); await waitDrawn(page, b.id, middle(NEAR));
  await moreFrames(page);
  const frames = await stays();
  preparedBefore(frames, a.id); preparedBefore(frames, b.id, true);
});

test('a model that is removed while it is prepared never appears and leaves nothing behind', async ({ page, request }) => {
  const { project, first, stays } = await opened(page, request, 'prepare-remove');
  const held = () => page.evaluate(() => { const { textures, geometries } = window.__glossy.renderer.info.memory; return { textures, geometries, programs: window.__glossy.renderer.info.programs.length, children: window.__glossy.assetsRoot.children.length }; });
  const before = await held();
  await page.evaluate(() => window.__hold());
  const cube = await addTextured(request, project, LEFT);
  await waitHeld(page);
  expect((await held()).textures).toBe(before.textures + 3);
  expect((await request.delete(url(project, `/assets/${cube.id}`))).status()).toBe(200);
  await page.waitForFunction((id) => !window.__glossy.loaded.has(id), cube.id);
  await page.evaluate(() => window.__release());
  await moreFrames(page, 20);
  expect((await stays()).filter((f) => f.drawn[cube.id])).toEqual([]);
  expect(await held()).toEqual(before);
  expect(await page.evaluate(() => [...window.__glossy.loaded.keys()])).toEqual([first.id]);
  await page.waitForTimeout(1200); await page.evaluate(() => window.__glossy.log.flush());
  const lines = (await (await request.get(url(project, '/events'))).json()).filter((e) => e.kind === 'model:load').map((e) => e.data.asset);
  expect(lines).toEqual([first.id]);
});

test('a model that is moved and hidden while it is prepared ends where the server has it, and needs nothing more when it is shown', async ({ page, request }) => {
  const { project, stays } = await opened(page, request, 'prepare-move');
  await page.evaluate(() => window.__hold());
  const cube = await addTextured(request, project, LEFT), patch = (data) => request.patch(url(project, `/assets/${cube.id}`), { data });
  await waitHeld(page);
  await patch({ transform: NEAR }); await patch({ visible: false });
  await page.waitForFunction((id) => window.__glossy.loaded.get(id).asset.visible === false, cube.id);
  await page.evaluate(() => window.__release());
  await page.waitForFunction((id) => window.__glossy.loaded.get(id).model, cube.id);
  await moreFrames(page);
  expect((await stays()).filter((f) => f.drawn[cube.id])).toEqual([]);
  await patch({ visible: true });
  await waitDrawn(page, cube.id, middle(NEAR));
  await moreFrames(page);
  const frames = await stays();
  expect([...new Set(frames.map((f) => f.drawn[cube.id]?.at.join()).filter(Boolean))]).toEqual([middle(NEAR).join()]);
  preparedBefore(frames, cube.id);
});

test('a model that is being prepared counts as not drawn yet: its fog stays up, its step has no time, and the wait is in the log line', async ({ page, request }) => {
  const { project, stays } = await opened(page, request, 'prepare-drawn');
  await page.evaluate(() => window.__hold());
  const cube = await addTextured(request, project, LEFT), step = async () => (await (await request.get(url(project, '/steps'))).json()).steps.find((s) => s.item === cube.id);
  await request.post(url(project, '/control'), { data: { action: 'fog', args: { id: 'a', at: [-1.2, 0.3, -3], size: [0.6, 0.6, 0.6], liftWhenDrawn: cube.id } } });
  await waitHeld(page);
  await page.waitForFunction(() => window.__drawn.at(-1).fog.some((s) => s.strength === 1));
  await page.waitForTimeout(700);
  expect((await stays()).at(-1).fog).toHaveLength(1);
  expect((await step()).t ?? null).toBeNull();
  const released = await page.evaluate(() => { const t = performance.now(); window.__release(); return t; });
  await waitDrawn(page, cube.id, middle(LEFT));
  await page.waitForFunction(() => window.__drawn.at(-1).fog.length === 0);
  await expect.poll(async () => (await step()).t ?? null).not.toBeNull();
  const frames = await stays(), i = frames.findIndex((f) => f.drawn[cube.id]), { t } = await step();
  expect(frames[i].fog[0].strength).toBe(1);                // up until the frame that shows it
  expect(t).toBeGreaterThan(frames[i - 1].t); expect(t).toBeLessThanOrEqual(Math.ceil(frames[i].t)); expect(t).toBeGreaterThan(released);
  let line;
  await expect.poll(async () => { await page.evaluate(() => window.__glossy.log.flush()); line = (await (await request.get(url(project, '/events'))).json()).find((e) => e.kind === 'model:load' && e.data.asset === cube.id)?.data; return !!line; }).toBe(true);
  expect(line.prepare).toBeGreaterThan(700);
  expect(line.fetch + line.parse + line.index + line.prepare + line.draw).toBeLessThanOrEqual(line.total + 0.6);
  expect(line.gap).toBeLessThan(line.prepare);              // the page went on drawing meanwhile
});

test('a panorama is shown without being prepared, a flat picture is prepared', async ({ page, request }) => {
  const { project } = await opened(page, request, 'prepare-not');
  await page.evaluate(() => { window.__compiled = 0; });
  const sphere = await add(request, project.id, 'round.png', await png(64, 32), { transform: '{"x":0,"y":0,"z":0}' });
  await page.waitForFunction((id) => window.__drawn.at(-1)?.drawn[id], sphere.id);
  expect(await page.evaluate(() => window.__compiled)).toBe(0);
  const flat = await add(request, project.id, 'flat.png', await png(8, 8), { transform: JSON.stringify(LEFT) });
  await page.waitForFunction((id) => window.__drawn.at(-1)?.drawn[id], flat.id);
  expect(await page.evaluate(() => window.__compiled)).toBe(1);
});
