// The fog over what is changing (client/src/fog.js), raised and lifted through
// the control route as a program at the laptop does it. What is drawn is read
// from the renderer (test/fixtures/frames.js) or from the pixels.
import { test, expect } from '@playwright/test';
import { API, openProject, aimCamera } from './helpers.js';
import { splatFile } from './fixtures/scenes.mjs';
import { boxObj, add, watchFrames, drawnFrames, waitDrawn, moreFrames } from './fixtures/frames.js';

const AT = [0, 0.5, -3], SIZE = [1, 1, 1];
const send = async (request, project, args) => expect((await request.post(`${API}/api/projects/${project.id}/control`, { data: { action: 'fog', args } })).status()).toBe(202);
/** A project with one box beside the fogged place, frames watched, and the first fog-free frames drawn. */
async function scene(page, request, name) {
  const project = await openProject(page, request, name);
  const first = await add(request, project.id, 'first.obj', boxObj(), { transform: '{"x":-1.6,"z":-3}' });
  await page.waitForFunction((id) => window.__glossy.loaded.get(id)?.model, first.id);
  await aimCamera(page, [0, 1.6, 2], [0, 0.6, -3]);
  await watchFrames(page);
  await waitDrawn(page, first.id, [-1.6, 0.3, -3]);
  await moreFrames(page, 3);                                // the start-up frame that builds the shell's program is past
  return { project, first };
}
const fogged = (f) => f.fog.length > 0;
const waitFog = (page, up) => page.waitForFunction((up) => { const f = window.__drawn.at(-1); return up ? f.fog.some((s) => s.strength > 0.99) : f.fog.length === 0; }, up, { timeout: 10_000 });

test('a region is drawn in every frame from raise to lift, fades in and out, and stays where it is while the view moves', async ({ page, request }) => {
  const { project } = await scene(page, request, 'fog-region');
  await send(request, project, { id: 'a', at: AT, size: SIZE });
  await waitFog(page, true);
  for (const x of [-1.5, 0.8]) { await aimCamera(page, [x, 1.2, 1], [0, 0.6, -3]); await moreFrames(page, 5); }
  await send(request, project, { id: 'a', lift: true });
  await waitFog(page, false);
  await moreFrames(page, 5);
  const frames = await drawnFrames(page), up = frames.map(fogged);
  const from = up.indexOf(true), to = up.lastIndexOf(true), during = frames.slice(from, to + 1);
  expect(from).toBeGreaterThan(0);
  expect(during.filter((f) => f.fog.length !== 1)).toEqual([]);   // no gap, and one draw in each frame
  expect([...new Set(during.map((f) => f.fog[0].at.join()))]).toEqual([AT.join()]);
  expect(during[0].fog[0].size.every((s, i) => s > SIZE[i] && s < SIZE[i] * 1.4)).toBe(true);
  expect(during[0].fog[0].triangles).toBeLessThan(500);
  const s = during.map((f) => f.fog[0].strength);
  expect(s[0]).toBeLessThan(0.9); expect(s.at(-1)).toBeLessThan(0.9);   // neither appears nor goes at full strength
  expect(Math.max(...s)).toBe(1);
  const full = during.find((f) => f.fog[0].strength === 1);
  expect(full.t - during[0].t).toBeGreaterThan(150);
});

test('raising a region that is up moves and resizes it', async ({ page, request }) => {
  const { project } = await scene(page, request, 'fog-again');
  await send(request, project, { id: 'a', at: AT, size: SIZE });
  await waitFog(page, true);
  await send(request, project, { id: 'a', at: [1, 0.5, -3], size: [0.5, 0.5, 0.5] });
  await page.waitForFunction(() => window.__drawn.at(-1).fog.some((s) => s.at[0] === 1), null, { timeout: 5000 });
  await moreFrames(page, 5);
  const last = (await drawnFrames(page)).at(-1);
  expect(last.fog).toHaveLength(1);
  expect(last.fog[0].size[0]).toBeLessThan(0.7);
});

test('told to lift when an asset is drawn, the fog stays until that frame, covers all of the asset, and is then soon gone', async ({ page, request }) => {
  const { project } = await scene(page, request, 'fog-swap');
  let release; const held = new Promise((r) => { release = r; });
  await page.route('**/models/**/wide.obj', async (route) => { await held; await route.continue(); });
  await send(request, project, { id: 'a', at: AT, size: [0.3, 0.3, 0.3] });
  const wide = await add(request, project.id, 'wide.obj', boxObj(1.2), { transform: '{"x":0,"z":-3}' });
  await send(request, project, { id: 'a', liftWhenDrawn: wide.id });
  await send(request, project, { id: 'a', at: AT, size: [0.3, 0.3, 0.3] });   // raised again: still waits for the asset
  await waitFog(page, true);
  await moreFrames(page, 20);
  expect(fogged((await drawnFrames(page)).at(-1))).toBe(true);   // the file has not come: still there
  release();
  await waitDrawn(page, wide.id, [0, 0.6, -3]);
  await waitFog(page, false);
  const frames = await drawnFrames(page), first = frames.findIndex((f) => f.drawn[wide.id]);
  const start = frames.findIndex(fogged), gone = frames.findIndex((f, i) => i > first && !fogged(f));
  expect(frames.slice(start, first + 1).every((f) => f.fog[0]?.strength > 0)).toBe(true);
  expect(frames[first].fog[0].strength).toBe(1);
  expect(frames[first].fog[0].size.every((s) => s > 1.2)).toBe(true);   // grown to the real box in the first frame that shows it
  expect(frames[gone].t - frames[first].t).toBeLessThan(1500);
});

test('told to lift when an asset is drawn that is drawn already, the fog lifts at once', async ({ page, request }) => {
  const { project, first } = await scene(page, request, 'fog-already');
  await send(request, project, { id: 'a', at: AT, size: SIZE });
  await waitFog(page, true);
  await send(request, project, { id: 'a', liftWhenDrawn: first.id });
  await waitFog(page, false);
});

test('a fog that nobody lifts goes by itself after its time', async ({ page, request }) => {
  const { project } = await scene(page, request, 'fog-time');
  await send(request, project, { id: 'a', at: AT, size: SIZE, holdMs: 1200 });
  await waitFog(page, true);
  await waitFog(page, false);
  const f = (await drawnFrames(page)).filter(fogged), ms = f.at(-1).t - f[0].t;
  expect(ms).toBeGreaterThan(1100);
  expect(ms).toBeLessThan(4000);
});

test('arguments that make no sense raise nothing, sizes are kept in bounds, and there is a largest number of regions', async ({ page, request }) => {
  const { project } = await scene(page, request, 'fog-args');
  for (const args of [{ at: AT, size: SIZE }, { id: 'a' }, { id: 'a', at: ['0', 1, 2], size: SIZE }, { id: 'a', at: AT, size: [1, 1] }, { id: 'a', at: AT }, { id: 7, whole: true }, { id: 'a', liftWhenDrawn: 'x' }]) await send(request, project, args);
  await send(request, project, { id: 'z'.repeat(500), at: AT, size: [1e9, 0, -5] });
  await waitFog(page, true);
  const state = await page.evaluate(() => window.__glossy.fog.state);
  expect(state).toHaveLength(1);
  expect(state[0].id).toHaveLength(40);
  const size = (await drawnFrames(page)).at(-1).fog[0].size;
  expect(size[0]).toBeLessThan(60); expect(size[1]).toBeGreaterThan(0.1); expect(size[2]).toBeGreaterThan(0.1);
  for (let i = 0; i < 12; i++) await send(request, project, { id: `n${i}`, at: AT, size: SIZE });
  await page.waitForFunction(() => window.__drawn.at(-1).fog.length === 6);
  await moreFrames(page);
  expect((await drawnFrames(page)).at(-1).fog).toHaveLength(6);
});

/** The picture as the page draws it now, with `change` applied in the same turn, so that nothing else moves between two pictures. */
const PIXELS = `(() => {
  const { renderer, scene, camera } = window.__glossy, gl = renderer.getContext();
  return () => { renderer.render(scene, camera); const b = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4); gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, b); return b; };
})()`;

test('with no fog up, the picture is the same to the pixel as with no fog in the scene at all', async ({ page, request }) => {
  await scene(page, request, 'fog-zero');
  const r = await page.evaluate((src) => {
    const shot = eval(src), { scene } = window.__glossy;
    const a = shot(), fog = scene.fog; scene.fog = null;
    const b = shot(); scene.fog = fog;
    let differ = 0; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) differ++;
    return { had: !!fog, differ, colours: new Set(new Uint32Array(a.buffer)).size };
  }, PIXELS);
  expect(r.had).toBe(true);
  expect(r.colours).toBeGreaterThan(20);                    // a picture of something
  expect(r.differ).toBe(0);
});

test('the whole-room fog turns the scene and the background grey, builds no program again, and puts everything back', async ({ page, request }) => {
  const { project } = await scene(page, request, 'fog-whole');
  // the middle of the first box and a corner of the sky, each the mean colour of a small square
  const look = () => page.evaluate((src) => {
    const b = eval(src)(), { renderer, camera } = window.__glossy, gl = renderer.getContext(), w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
    const p = camera.position.clone().set(-1.6, 0.3, -2.7).project(camera);
    const mean = (x, y) => { const s = [0, 0, 0]; for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) for (let c = 0; c < 3; c++) s[c] += b[4 * ((y + j) * w + x + i) + c] / 25; return s.map(Math.round); };
    return { box: mean(Math.round((p.x + 1) / 2 * w), Math.round((p.y + 1) / 2 * h)), sky: mean(w - 10, h - 10), programs: renderer.info.programs.length };
  }, PIXELS);
  const clear = await look();
  await send(request, project, { id: 'room', whole: true });
  await page.waitForFunction(() => window.__glossy.fog.state[0]?.strength === 1);
  await moreFrames(page, 2);
  const thick = await look();
  for (const c of [...thick.box, ...thick.sky]) expect(Math.abs(c - 0x80)).toBeLessThan(6);
  expect(Math.max(...clear.sky)).toBeLessThan(40);
  expect(thick.programs).toBe(clear.programs);
  // a second fog over the room under another id: the room stays grey until both are lifted
  await send(request, project, { id: 'other', whole: true });
  await page.waitForFunction(() => window.__glossy.fog.state.length === 2);
  await send(request, project, { id: 'room', lift: true });
  await page.waitForFunction(() => window.__glossy.fog.state.length === 1);
  expect((await look()).box).toEqual(thick.box);
  await send(request, project, { id: 'other', lift: true });
  await page.waitForFunction(() => window.__glossy.fog.state.length === 0);
  await moreFrames(page, 2);
  expect(await look()).toEqual(clear);
});

test('in the full whole-room fog the floor at the feet still shows, and a wall 4 m away does not', async ({ page, request }) => {
  const project = await openProject(page, request, 'fog-depth');   // the default room: a dark floor and dark walls, 3 m from the middle
  await watchFrames(page);
  /** How far the colour in the middle of the picture is from the fog's grey, on the channel where it is furthest. */
  const fromGrey = async (from, to) => {
    await aimCamera(page, from, to);
    return page.evaluate((src) => {
      const b = eval(src)(), gl = window.__glossy.renderer.getContext(), i = 4 * ((gl.drawingBufferHeight >> 1) * gl.drawingBufferWidth + (gl.drawingBufferWidth >> 1));
      return Math.max(...[0, 1, 2].map((c) => Math.abs(b[i + c] - 0x80)));
    }, PIXELS);
  };
  const floor = () => fromGrey([0.25, 1.6, 0.75], [0.25, 0, 0.75]);   // straight down, between the lines of the grid
  const wall = () => fromGrey([0.25, 1.6, 1], [0.25, 1.6, -3]);
  expect(await floor()).toBeGreaterThan(60);
  expect(await wall()).toBeGreaterThan(60);
  await send(request, project, { id: 'room', whole: true });
  await page.waitForFunction(() => window.__glossy.fog.state[0]?.strength === 1);
  await moreFrames(page, 2);
  expect(await floor()).toBeGreaterThan(25);                // of 255: plainly another tone than the grey around it
  expect(await wall()).toBeLessThan(6);
});

test('the first region builds no program: the shell\'s was built when the page opened', async ({ page, request }) => {
  const { project } = await scene(page, request, 'fog-program');
  const programs = () => page.evaluate(() => window.__glossy.renderer.info.programs.length);
  const before = await programs();
  await send(request, project, { id: 'a', at: AT, size: SIZE });
  await waitFog(page, true);
  expect(await programs()).toBe(before);
});

test('in the headset: the hands, the panels, the cursor and the marks keep their colours in the whole-room fog, and a region is drawn before them', async ({ page, request }) => {
  await page.addInitScript({ path: 'node_modules/iwer/build/iwer.js' });
  await page.addInitScript(() => {
    const dev = new IWER.XRDevice(IWER.metaQuest3);
    dev.installRuntime({ forceInstall: true });
    dev.position.set(0, 1.6, 0.6); dev.primaryInputMode = 'hand';
    window.__xr = dev;
  });
  const { project } = await scene(page, request, 'fog-xr');
  const note = new FormData();
  note.append('audio', new Blob([new Uint8Array(64)], { type: 'audio/webm' }), 'clip.webm');
  for (const [k, v] of Object.entries({ x: 0.5, y: 1.2, z: -1.5, author: 'Tester', layer: 'default', consent: 'true', durationMs: 500 })) note.append(k, String(v));
  expect((await request.post(`${API}/api/projects/${project.id}/annotations`, { multipart: note })).status()).toBe(201);
  await page.waitForFunction(() => window.__glossy.markers.size === 1);
  await page.locator('#VRButton').click();
  await page.waitForFunction(() => window.__glossy.renderer.xr.isPresenting && window.__glossy.handsPresent, null, { timeout: 15_000 });
  await moreFrames(page, 5);
  const programs = await page.evaluate(() => window.__glossy.renderer.info.programs.length);
  await send(request, project, { id: 'room', whole: true });
  await send(request, project, { id: 'a', at: [0, 1.2, -0.4], size: SIZE });
  await waitFog(page, true);
  await page.waitForFunction(() => window.__glossy.fog.state.every((r) => r.strength === 1));
  // Each mesh of the person or the tool, as it is drawn: the strength of the fog its own program is given, and its place in the order.
  const drawn = await page.evaluate(() => new Promise((done) => {
    const g = window.__glossy, out = {}; let n = 0;
    const listen = (name, root) => root.traverse((o) => {
      if (!o.material) return;
      const before = o.onAfterRender;
      o.onAfterRender = function (...a) {
        before.apply(this, a);
        const m = a[4], u = g.renderer.properties.get(m).uniforms;
        (out[name] ||= []).push({ order: n++, fogged: m.fog === true && u.fogDensity?.value > 0 });
      };
    });
    listen('hand', g.xrHands.right); listen('mark', [...g.markers.values()][0].mesh);
    g.xrPanel.mesh.visible = true; listen('panel', g.xrPanel.mesh); listen('chat', g.chat.panel.mesh); listen('model', g.assetsRoot);
    for (const s of g.fog.shells) listen('shell', s);
    const last = g.scene.onAfterRender; let frames = 0;
    g.scene.onAfterRender = (...a) => { last(...a); if (++frames === 1) { for (const k in out) delete out[k]; n = 0; } else if (frames === 2) { g.scene.onAfterRender = last; done(out); } };
  }));
  expect(drawn.model.every((d) => d.fogged)).toBe(true);
  for (const k of ['hand', 'mark', 'panel']) {
    expect(drawn[k]?.length, k).toBeGreaterThan(0);
    expect(drawn[k].filter((d) => d.fogged), k).toEqual([]);
  }
  // per eye: the shell comes before every hand mesh and mark of the same eye
  const eyes = drawn.shell.length;
  expect(eyes).toBeGreaterThan(0);
  for (const k of ['hand', 'mark']) expect(drawn[k][0].order, k).toBeGreaterThan(drawn.shell[0].order);
  expect(await page.evaluate(() => { let c; window.__glossy.scene.traverse((o) => { if (o.userData.recordMaterial) c = o; }); return [c.userData.recordMaterial.fog, c.userData.aimMaterial.fog]; })).toEqual([false, false]);
  expect(await page.evaluate(() => window.__glossy.renderer.info.programs.length)).toBe(programs);
});

test('a fog raised over a Gaussian splat says once in the session log that the splat is not covered', async ({ page, request }) => {
  const { project } = await scene(page, request, 'fog-splat');
  const splat = await add(request, project.id, 'cloud.splat', splatFile(), { transform: '{"x":1,"z":-3}' });
  await page.waitForFunction((id) => window.__glossy.loaded.get(id)?.model, splat.id, { timeout: 30_000 });
  await send(request, project, { id: 'room', whole: true });
  await send(request, project, { id: 'room', whole: true });
  await page.waitForFunction(() => window.__glossy.fog.state[0]?.strength === 1);
  await page.evaluate(() => window.__glossy.log.flush());
  const said = async () => (await (await request.get(`${API}/api/projects/${project.id}/events`)).json()).filter((e) => e.kind === 'fog:splats').length;
  await expect.poll(said).toBe(1);
});
