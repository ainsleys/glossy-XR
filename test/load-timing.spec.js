// The `model:load` line of the session log (client/src/load-timing.js): how
// long each stage of a model's load took, and what the model consists of.
import { test, expect } from '@playwright/test';
import { API, openProject, aimCamera } from './helpers.js';
import { cubeGltf, png } from './fixtures/scenes.mjs';
import { boxObj, add, watchFrames, waitDrawn, drawnFrames, moreFrames } from './fixtures/frames.js';

const at = (o) => ({ transform: JSON.stringify({ x: 0, y: 0, z: -3, ...o }) });
const lines = async (page, request, project) => {
  await page.evaluate(() => window.__glossy.log.flush());
  return (await (await request.get(`${API}/api/projects/${project.id}/events`)).json()).filter((e) => e.kind === 'model:load').map((e) => ({ at: e.t, ...e.data }));
};
const lineOf = async (page, request, project, asset) => {
  await expect.poll(async () => (await lines(page, request, project)).filter((l) => l.asset === asset.id).length, { timeout: 10_000 }).toBe(1);
  return (await lines(page, request, project)).find((l) => l.asset === asset.id);
};
/** The stages follow each other inside `total`, and a frame that took `draw` is inside the longest gap. */
function hangsTogether(l) {
  for (const k of ['fetch', 'parse', 'draw', 'total', 'gap']) expect(l[k], k).toBeGreaterThanOrEqual(0);
  expect(l.fetch).toBeGreaterThan(0); expect(l.draw).toBeGreaterThan(0);
  expect(l.fetch + l.parse + (l.index || 0) + l.draw).toBeLessThanOrEqual(l.total + 0.5);   // each is rounded to a tenth
  expect(l.gap).toBeGreaterThanOrEqual(l.draw - 0.2);
}
async function opened(page, request, name) {
  const project = await openProject(page, request, name);
  const first = await add(request, project.id, 'first.obj', boxObj(), at({ x: 1.2 }));
  await page.waitForFunction((id) => window.__glossy.loaded.get(id)?.model, first.id);
  await page.waitForTimeout(100);
  await aimCamera(page, [0, 1.6, 2], [0, 0.6, -3]);
  await watchFrames(page);
  await waitDrawn(page, first.id, [1.2, 0.3, -3]);
  return { project, first };
}

test('each model that is loaded leaves one line, with every stage and what it consists of, a second after it was first drawn', async ({ page, request }) => {
  const { project, first } = await opened(page, request, 'load-line');
  await lineOf(page, request, project, first);
  // a glTF with its buffer and a texture in files of their own
  const doc = JSON.parse(cubeGltf()), bin = Buffer.from(doc.buffers[0].uri.split(',')[1], 'base64'), skin = await png(64, 32);
  doc.buffers[0].uri = 'cube.bin'; doc.images = [{ uri: 'skin.png' }]; doc.textures = [{ source: 0 }];
  doc.materials = [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }]; for (const m of doc.meshes) for (const p of m.primitives) p.material = 0;
  const main = Buffer.from(JSON.stringify(doc)), fd = new FormData();
  fd.append('model', new Blob([main]), 'cube.gltf'); fd.append('files', new Blob([bin]), 'cube.bin'); fd.append('files', new Blob([skin]), 'skin.png');
  fd.append('transform', JSON.stringify({ x: -3, y: -2, z: -4 }));
  await page.evaluate(() => { window.__drawn.length = 0; });
  const asked = await page.evaluate(() => performance.now());
  const cube = await (await request.post(`${API}/api/projects/${project.id}/assets`, { multipart: fd })).json();
  await page.waitForFunction((id) => window.__drawn.some((f) => f.drawn[id]), cube.id);
  const l = await lineOf(page, request, project, cube), drawn = (await drawnFrames(page)).find((f) => f.drawn[cube.id]).t;
  hangsTogether(l);
  expect(l.index).toBeGreaterThanOrEqual(0);               // there, and for twelve triangles it may round to 0
  expect(l).toMatchObject({ type: 'gltf', bytes: main.length + bin.length + skin.length, vertices: 8, triangles: 12, meshes: 1, textures: 1, texture_max: 64 });
  expect(l.at).toBeGreaterThan(drawn + 1000); expect(l.at).toBeLessThan(drawn + 1500);
  expect(l.total).toBeLessThan(drawn - asked + l.draw + 1);   // it ends with the frame that the renderer first drew it in
  // moved, hidden and shown: not loaded, so no second line; loaded again: a second one
  const patch = (data) => request.patch(`${API}/api/projects/${project.id}/assets/${cube.id}`, { data });
  await patch({ transform: { x: -3, y: -2, z: -5 } }); await patch({ visible: false }); await patch({ visible: true });
  await page.waitForTimeout(1500);
  expect((await lines(page, request, project)).map((x) => x.asset).sort()).toEqual([first.id, cube.id].sort());
  await patch({ options: { again: 1 } });
  await expect.poll(async () => (await lines(page, request, project)).filter((x) => x.asset === cube.id).length).toBe(2);
});

test('a slow file is seen in fetch, and a picture that stood still in gap', async ({ page, request }) => {
  const { project } = await opened(page, request, 'load-slow');
  await page.route('**/models/**/slow.obj', async (r) => {
    const res = await r.fetch(); await new Promise((done) => setTimeout(done, 700));
    await page.evaluate(() => { const until = performance.now() + 300; while (performance.now() < until); });   // the page is busy with something else
    await r.fulfill({ response: res });
  });
  const slow = await add(request, project.id, 'slow.obj', boxObj(), at({ x: -1.2 }));
  const l = await lineOf(page, request, project, slow);
  hangsTogether(l);
  expect(l.fetch).toBeGreaterThan(950); expect(l.parse).toBeLessThan(300);
  expect(l.gap).toBeGreaterThan(290); expect(l.gap).toBeLessThan(900);
  expect(l).toMatchObject({ vertices: 36, triangles: 12, meshes: 1, textures: 0 });
  expect(l).not.toHaveProperty('texture_max');
});

test('a model that nobody sees leaves its line without draw, total and gap; one removed while it loads leaves none', async ({ page, request }) => {
  await page.addInitScript(() => { const now = performance.now.bind(performance); window.__later = 0; performance.now = () => now() + window.__later; });   // so that half a minute can pass at once
  const { project } = await opened(page, request, 'load-unseen');
  const behind = await add(request, project.id, 'behind.obj', boxObj(), at({ z: 9 }));
  await page.waitForFunction((id) => window.__glossy.loaded.get(id)?.model, behind.id);
  let release; const held = new Promise((r) => { release = r; });
  await page.route('**/models/**/gone.obj', async (r) => { await held; await r.fulfill({ body: boxObj() }); });
  const gone = await add(request, project.id, 'gone.obj', boxObj(), at({ x: -1.2 }));
  await page.waitForFunction((id) => window.__glossy.loaded.has(id), gone.id);
  await request.delete(`${API}/api/projects/${project.id}/assets/${gone.id}`);
  await page.waitForFunction((id) => !window.__glossy.loaded.has(id), gone.id);
  release();
  await page.waitForTimeout(1500);
  expect((await lines(page, request, project)).some((l) => l.asset === behind.id)).toBe(false);   // it may still be looked at
  await page.evaluate(() => { window.__later = 31_000; });
  await moreFrames(page, 3);
  const l = await lineOf(page, request, project, behind);
  expect(l.fetch).toBeGreaterThan(0); expect(l.index).toBeGreaterThanOrEqual(0);
  for (const k of ['draw', 'total', 'gap']) expect(l).not.toHaveProperty(k);
  expect((await lines(page, request, project)).some((x) => x.asset === gone.id)).toBe(false);
});

test('a glTF whose texture is in a folder is drawn with it', async ({ page, request }) => {
  const { project } = await opened(page, request, 'load-folder');
  // one large triangle facing the view, its texture all red
  const bin = Buffer.alloc(60); [-1, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0, 1, 0, 0, 1].forEach((v, i) => bin.writeFloatLE(v, i * 4));
  const doc = { asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }], extensionsUsed: ['KHR_materials_unlit'],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, material: 0 }] }], materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } }, extensions: { KHR_materials_unlit: {} } }],
    textures: [{ source: 0 }], images: [{ uri: 'textures/red.png' }], buffers: [{ uri: 'sign.bin', byteLength: 60 }], bufferViews: [{ buffer: 0, byteLength: 36 }, { buffer: 0, byteOffset: 36, byteLength: 24 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [-1, 0, 0], max: [1, 2, 0] }, { bufferView: 1, componentType: 5126, count: 3, type: 'VEC2' }] };
  const red = Buffer.from(await page.evaluate(() => { const c = document.createElement('canvas'); c.width = c.height = 16; const x = c.getContext('2d'); x.fillStyle = '#ff0000'; x.fillRect(0, 0, 16, 16); return c.toDataURL('image/png').split(',')[1]; }), 'base64');
  const fd = new FormData();
  fd.append('model', new Blob([JSON.stringify(doc)]), 'sign.gltf'); fd.append('files', new Blob([bin]), 'sign.bin'); fd.append('files', new Blob([red]), 'textures/red.png');
  fd.append('transform', JSON.stringify({ x: -1.2, y: 0, z: -3 }));
  const sign = await (await request.post(`${API}/api/projects/${project.id}/assets`, { multipart: fd })).json();
  expect(sign.files).toEqual({ named: 2, missing: [] });
  expect(await lineOf(page, request, project, sign)).toMatchObject({ meshes: 1, textures: 1, texture_max: 16 });
  const colour = await page.evaluate(() => {
    const { renderer, scene, camera } = window.__glossy, gl = renderer.getContext(), p = camera.position.clone().set(-1.2, 0.7, -3).project(camera), b = new Uint8Array(4);
    renderer.render(scene, camera);
    gl.readPixels(Math.round((p.x + 1) / 2 * gl.drawingBufferWidth), Math.round((p.y + 1) / 2 * gl.drawingBufferHeight), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, b);
    return [...b.slice(0, 3)];
  });
  expect(colour).toEqual([255, 0, 0]);
});
