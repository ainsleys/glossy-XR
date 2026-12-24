// How long each stage of a model's load took, as one `model:load` line in the session log (client/src/session-log.js lists its
// keys). A load runs on the thread that draws, so a stage that takes long is a picture that stands still. The line is
// written one second after the first frame that drew the model. A model that no frame draws within UNDRAWN_MS of its
// loading (hidden, or out of view) gets its line then, without draw, total and gap. One that fails to load, or is removed
// while it loads, gets none.
//
// Nothing is measured between loads. During one, each frame reads the clock twice.
//
// The time of the last byte comes from the browser's own record of each file (Resource Timing), on the clock of
// performance.now(). A loader reports progress for the main file only, not for the buffers and textures beside it.

const AFTER_MS = 1000, UNDRAWN_MS = 30_000;

const round = (ms) => Math.round(ms * 10) / 10;
/** What a model consists of. */
function contents(object) {
  const textures = new Set();
  let vertices = 0, triangles = 0, meshes = 0;
  object.traverse((o) => {
    const g = o.geometry, n = g?.attributes?.position?.count;
    if (n) vertices += n;
    if (o.isMesh && n) { meshes++; triangles += Math.floor((g.index ? g.index.count : n) / 3); }
    for (const m of [o.material].flat()) for (const k in m || {}) if (m[k]?.isTexture) textures.add(m[k]);
  });
  const sides = [...textures].flatMap(({ image: i }) => [i?.width || i?.videoWidth || 0, i?.height || i?.videoHeight || 0]);
  return { vertices, triangles, meshes, textures: textures.size, ...(textures.size ? { texture_max: Math.max(...sides) } : {}) };
}

export function createLoadTiming({ log }) {
  const open = new Set();
  let lastFrame = null;              // when the newest frame began

  // Told of every file the page fetched; kept only for a load that is open. (The browser's own list is full after 250.)
  try {
    new PerformanceObserver((list) => {
      if (open.size) for (const f of list.getEntries()) for (const l of open) if (f.name.startsWith(l.files)) l.fetched.push(f);
    }).observe({ type: 'resource' });
  } catch { /* a browser without it: the line has no fetch, parse and bytes */ }

  function write(l) {
    open.delete(l);
    const line = { asset: l.asset.id, type: l.asset.type }, sizes = new Map();
    for (const f of l.fetched) if (!(f.responseStatus >= 400)) sizes.set(f.name, Math.max(sizes.get(f.name) || 0, f.encodedBodySize));
    // The last byte that the loader waited for. An OBJ's textures come after the objects are handed over, and are not in it.
    // A video plays while it comes, and the splat loader fetches where this page may not see it: they have no last byte here.
    const ends = ['video', 'splat'].includes(l.asset.type) || l.kind === 'splat' ? [] : l.fetched.filter((f) => f.encodedBodySize > 0 && f.responseEnd <= l.loaded).map((f) => f.responseEnd);
    if (ends.length) { const last = Math.max(...ends); line.fetch = round(last - l.asked); line.parse = round(l.loaded - last); }
    if (l.index !== undefined) line.index = round(l.index);
    if (l.prepare !== undefined) line.prepare = round(l.prepare);
    if (l.drawEnd !== undefined) { line.draw = round(l.drawEnd - l.drawStart); line.total = round(l.drawEnd - l.asked); line.gap = round(l.gap); }
    if (sizes.size) line.bytes = [...sizes.values()].reduce((a, b) => a + b, 0);
    log('model:load', { ...line, ...contents(l.object) });
  }

  return {
    /** The page asks for an asset's file. */
    begin(asset) {
      const own = /^\/models\/[^/]+\/[^/]+\//.exec(asset.url)?.[0] || asset.url;   // the upload's folder; an asset from before uploads had folders shares its folder with others
      const l = { asset, files: new URL(own, location.href).href, fetched: [], asked: performance.now(), gap: 0 };
      open.add(l);
      return {
        /** The loader handed over the objects. */
        loaded(model) { l.loaded = performance.now(); l.object = model.object; l.kind = model.kind; },
        /** The search structures for aiming are built, `count` of them. */
        indexed(count) { if (count) l.index = performance.now() - l.loaded; },
        /** The model is ready to be drawn (client/src/prepare.js). */
        prepared() { l.prepare = performance.now() - l.loaded - (l.index || 0); },
        /** Whether a frame has drawn the model: asked after each rendered frame. */
        drawnBy(test) { l.test = test; },
        drop() { open.delete(l); },
      };
    },
    frameStart() {
      if (!open.size) { lastFrame = null; return; }
      const now = performance.now();
      for (const l of open) {
        l.gap = Math.max(l.gap, now - Math.max(lastFrame ?? 0, l.asked));
        if (l.drawEnd !== undefined ? now - l.drawEnd >= AFTER_MS : l.loaded && now - l.loaded >= UNDRAWN_MS) write(l);
      }
      lastFrame = now;
    },
    frameEnd() {
      if (!open.size) return;
      let now;
      for (const l of open) if (l.drawEnd === undefined && l.test?.()) { l.drawStart = lastFrame ?? performance.now(); l.drawEnd = now ??= performance.now(); }
    },
  };
}
