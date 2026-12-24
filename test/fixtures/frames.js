// What the page really draws, frame by frame, for tests about a scene that
// changes while somebody is in it. three.js calls a mesh's onBeforeRender only
// in a frame in which it draws that mesh, so nothing here reads a flag.
import { expect } from '@playwright/test';
import { API } from '../helpers.js';

/** A box as OBJ text: `size` metres a side, standing on y = 0, centred on x = z = 0. */
export function boxObj(size = 0.6) {
  const h = size / 2, v = [];
  for (const x of [-h, h]) for (const y of [0, size]) for (const z of [-h, h]) v.push(`v ${x} ${y} ${z}`);
  const f = [[1, 2, 4, 3], [5, 7, 8, 6], [1, 5, 6, 2], [3, 4, 8, 7], [1, 3, 7, 5], [2, 6, 8, 4]].map((q) => `f ${q.join(' ')}`);
  return Buffer.from(['o box', ...v, ...f].join('\n') + '\n');
}

/** Add an asset the way a program at the laptop does: one HTTP request, not through the page. */
export async function add(request, projectId, name, bytes, fields = {}) {
  const fd = new FormData();
  fd.append('model', new Blob([bytes]), name);
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  const res = await request.post(`${API}/api/projects/${projectId}/assets`, { multipart: fd });
  expect(res.ok(), await res.text()).toBeTruthy();
  return res.json();
}

/**
 * Start a list with one entry per rendered frame: the time, and for each asset the mesh drawn (its uuid) and the world
 * position of the middle of what was drawn. Meshes that appear later are followed from their first frame. `fog` holds each
 * fog shell drawn in the frame with a strength above 0, and `notes` the place of each note's mark drawn.
 */
export const watchFrames = (page) => page.evaluate(() => {
  const { scene, loaded, markers } = window.__glossy, hooked = new WeakSet();
  let now = null;
  window.__drawn = [];
  scene.onBeforeRender = () => {
    now = { t: performance.now(), drawn: {}, fog: [], notes: {} };
    for (const [id, { mesh }] of markers) if (!hooked.has(mesh)) {
      hooked.add(mesh);
      mesh.onBeforeRender = () => { now.notes[id] = mesh.position.clone().setFromMatrixPosition(mesh.matrixWorld).toArray(); };
    }
    for (const o of scene.children) if (o.name === 'fog-shell' && !hooked.has(o)) {
      hooked.add(o);
      o.onBeforeRender = (_r, _s, _c, geometry, material) => {
        const strength = material.uniforms.uStrength.value;
        if (strength > 0) now.fog.push({ strength, at: o.position.toArray(), size: o.scale.toArray().map((v) => 2 * v), triangles: geometry.attributes.position.count / 3 });
      };
    }
    for (const [id, e] of loaded) e.model?.object.traverse((o) => {
      if (!o.isMesh || hooked.has(o)) return;
      hooked.add(o);
      o.geometry.computeBoundingBox();
      const before = o.onBeforeRender;                       // the page has a listener of its own here
      o.onBeforeRender = (...a) => {
        before.apply(o, a);
        const c = o.geometry.boundingBox.getCenter(o.position.clone()).applyMatrix4(o.matrixWorld);
        now.drawn[id] = { mesh: o.uuid, at: c.toArray().map((v) => Math.round(v * 1000) / 1000) };
      };
    });
  };
  scene.onAfterRender = () => window.__drawn.push(now);
});
export const drawnFrames = (page) => page.evaluate(() => window.__drawn);
/** Wait until the newest frame draws the asset with its middle at `at`, or, with null, does not draw it. */
export const waitDrawn = (page, id, at) => page.waitForFunction(([id, at]) => {
  const d = window.__drawn.at(-1)?.drawn[id];
  return at ? !!d && d.at.every((v, i) => Math.abs(v - at[i]) < 0.002) : window.__drawn.length > 0 && !d;
}, [id, at], { timeout: 15_000 });
/** Let `n` more frames be drawn, so that something that would follow has had its chance. */
export async function moreFrames(page, n = 10) {
  const from = await page.evaluate(() => window.__drawn.length);
  await page.waitForFunction((to) => window.__drawn.length >= to, from + n);
}
