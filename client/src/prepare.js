// What the graphics chip needs before it can draw a model: a program for each kind of material, and the model's textures.
// three.js does both in the frame that first draws the model, and the picture stands still for as long as it takes. So a
// loaded model is prepared first and comes into the scene afterwards. Its programs are built beside the drawing where the
// browser can do that (KHR_parallel_shader_compile), and its textures go over one to a frame, however many models are
// being prepared. Until then the page treats the model as one whose file is still loading.

const STILL_MS = 1000;             // no frame for this long (a tab in the background): nobody sees a picture stand still, so nothing waits for frames
const LAST_CHANCE_MS = 100;        // but a page that was busy for that long has its next frame about to come: it gets this much more time
const PROGRAMS_MS = 5000;          // programs that take longer than this: the model is shown all the same, and the frame waits for them as it would without this file

/** The textures of an object that have their picture. An OBJ's come later, and are handed over by the frame that needs them. */
function texturesOf(object) {
  const found = new Set();
  object.traverse((o) => {
    for (const m of [o.material].flat()) for (const k in m || {}) {
      const t = m[k];
      if (t?.isTexture && t.version > 0 && t.image && t.image.complete !== false) found.add(t);
    }
  });
  return [...found];
}

export function createPreparer({ renderer, scene, camera }) {
  const turns = [];                // work that waits for a frame of its own
  let timer = null, still = false;

  function stopWaiting() { still = true; while (turns.length) turns.shift()(); }
  function watch() {
    clearTimeout(timer); timer = null;
    if (turns.length) timer = setTimeout(() => { timer = setTimeout(stopWaiting, LAST_CHANCE_MS); }, STILL_MS);
  }
  const turn = (work) => new Promise((done) => {
    const go = () => { try { done(work()); } catch (e) { console.warn('model not prepared', e); done(); } };   // what could not be done ahead is left to the first frame
    if (still) return go();
    turns.push(go);
    if (turns.length === 1) watch();
  });

  return {
    /** Get an object that is not in the scene ready to be drawn. `gone`: whether nobody wants it any more. */
    async prepare(object, gone) {
      // Asking for the programs takes time too, so it has a turn of its own and does not share a frame with a texture.
      let ready, limit;
      await turn(() => { if (!gone()) ready = renderer.compileAsync(object, camera, scene).catch((e) => console.warn('model not prepared', e)); });
      for (const t of texturesOf(object)) {
        if (gone()) return;
        await turn(() => { if (!gone()) renderer.initTexture(t); });
      }
      await Promise.race([ready, new Promise((r) => { limit = setTimeout(r, PROGRAMS_MS); })]);
      clearTimeout(limit);
    },
    /** Once a frame, before the scene is drawn. */
    frame() { still = false; turns.shift()?.(); watch(); },
  };
}
