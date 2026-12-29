// A wearer on a chair that does not turn: where the scene stands when a headset session begins, after the headset's own
// recentre, and while an arrow at the side or the thumb turns. The emulated Quest 3 is IWER, as in xr.spec.js. What is checked is the picture:
// a bright pole stands far off on the scene's forward, and its place is read from the pixels of the left eye's view.
import { test, expect } from '@playwright/test';
import { API, openProject, prepareRecording, listAnnotations } from './helpers.js';
import { t } from '../shared/strings.js';

const CHAIR = { x: 0.3, z: 0.6 };        // where the head is on the headset's floor: off its middle, so a turn about the middle would show
const FAR = 60;                          // metres to the pole: from here a step of half a metre changes its direction by half a degree

test.beforeEach(async ({ page }) => {
  await page.addInitScript({ path: 'node_modules/iwer/build/iwer.js' });
  await page.addInitScript(({ x, z }) => {
    const dev = new IWER.XRDevice(IWER.metaQuest3);
    dev.installRuntime({ forceInstall: true });
    dev.primaryInputMode = 'hand'; dev.position.set(x, 1.15, z);
    window.__xr = dev;
  }, CHAIR);
});

/** Points the emulated head: degrees to the left and up, on the headset's own floor. */
const look = (page, left, up = 0) => page.evaluate(([left, up]) => {
  const y = (left * Math.PI) / 360, p = (up * Math.PI) / 360;
  window.__xr.quaternion.set(Math.cos(y) * Math.sin(p), Math.sin(y) * Math.cos(p), -Math.sin(y) * Math.sin(p), Math.cos(y) * Math.cos(p));
}, [left, up]);

/** Waits until the page has drawn a few more frames. */
async function drawnFrames(page, n = 4) {
  const from = await page.evaluate(() => window.__glossy.frames);
  await page.waitForFunction((to) => window.__glossy.frames >= to, from + n);
}

/** Opens a project with the pole on the scene's forward and nothing else in the way. */
async function sceneWithPole(page, request, name) {
  await openProject(page, request, name);
  await page.evaluate((far) => {
    const { room, scene } = window.__glossy, pole = room.getObjectByName('pot').clone();
    pole.material = pole.material.clone(); pole.material.color.set(0x000000); pole.material.emissive.set(0xff00ff); pole.material.fog = false;
    pole.position.set(0, 1.15, -far); pole.scale.set(5, 60, 5);
    scene.add(pole); room.visible = false; window.__pole = pole;
  }, FAR);
}
async function enter(page) {
  await page.locator('#VRButton').click();
  await page.waitForFunction(() => window.__glossy.renderer.xr.isPresenting, null, { timeout: 15_000 });
  await page.addStyleTag({ content: 'body > *:not([data-webxr_runtime]) { visibility: hidden !important; }' });   // only the headset's picture is read
  await drawnFrames(page);
}
/** Degrees from the middle of the left eye's view to the pole, positive to the right, from the picture; null when it is not drawn. */
async function poleInView(page) {
  await drawnFrames(page);
  const png = (await page.screenshot()).toString('base64');
  return page.evaluate(async (png) => {
    const img = new Image(); img.src = `data:image/png;base64,${png}`; await img.decode();
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
    const g = c.getContext('2d'); g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let n = 0, sum = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] > 200 && d[i + 1] < 60 && d[i + 2] > 200) { n++; sum += (i / 4) % c.width; }
    if (n < 20) return null;
    const box = document.querySelector('[data-webxr_runtime] canvas, canvas[data-webxr_runtime]')?.getBoundingClientRect() ?? { left: 0, width: c.width };
    const m = window.__glossy.renderer.xr.getCamera().cameras[0].projectionMatrix.elements, x = (2 * (sum / n + 0.5 - box.left)) / box.width - 1;
    return (Math.atan((x + m[8]) / m[0]) * 180) / Math.PI;
  }, png);
}
/** The floor point of the scene midway between the two eyes the last frame was drawn from. */
const eyes = (page) => page.evaluate(() => { const [l, r] = window.__glossy.renderer.xr.getCamera().cameras.map((c) => c.matrixWorld.elements); return { x: (l[12] + r[12]) / 2, z: (l[14] + r[14]) / 2 }; });
const apart = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
async function poleAhead(page, within = 2) {
  const at = await poleInView(page);
  expect(at, 'the pole is not in the picture').not.toBeNull();
  expect(Math.abs(at)).toBeLessThan(within);
}

test('seated: entering with the head turned 120 degrees aside puts the scene\'s forward in the middle of the view, over the same point of the scene', async ({ page, request }) => {
  await sceneWithPole(page, request, 'seated-entry');
  await look(page, -120);
  await enter(page);
  await poleAhead(page);
  expect(apart(await eyes(page), CHAIR)).toBeLessThan(0.005);       // the play area had not moved before entry: its floor was the scene's
});

test('seated: a head that points straight down at entry is faced when it rises, by the way it then points', async ({ page, request }) => {
  await sceneWithPole(page, request, 'seated-down');
  await look(page, 60, -87);
  await enter(page);
  await look(page, -120);
  await poleAhead(page);
  expect(apart(await eyes(page), CHAIR)).toBeLessThan(0.005);
});

test('seated: after the headset\'s own recentre, what was in front of the body is in front of the head, also after a turn with the thumb', async ({ page, request }) => {
  await sceneWithPole(page, request, 'seated-recentre');
  await look(page, -120);
  await enter(page);
  await look(page, -170);                                           // the head looks 50 degrees aside when the headset recentres
  await drawnFrames(page);
  await page.evaluate(() => window.__xr.recenter());                // the emulator sets the head to the middle of its floor, looking along it
  await poleAhead(page);
  // the thumb turns the wearer 30 degrees to the left: the pole goes to the right by as much, and a new pole stands ahead
  await page.evaluate(() => { const e = document.querySelector('#locoMode'); e.value = 'steps'; e.dispatchEvent(new Event('change')); const h = document.querySelector('#locoHand'); h.value = 'both'; h.dispatchEvent(new Event('change')); });
  await page.evaluate(() => window.__glossy.microgesture('right', 'swipe-right'));
  await expect.poll(() => poleInView(page)).toBeGreaterThan(29);
  await page.evaluate((far) => { window.__pole.position.set(-far * Math.sin(Math.PI / 6), 1.15, -far * Math.cos(Math.PI / 6)); }, FAR);
  await poleAhead(page);
  await look(page, 70);
  await drawnFrames(page);
  await page.evaluate(() => window.__xr.recenter());
  await poleAhead(page);
});

test('seated: a long look to the side changes nothing: the scene\'s forward is where it was when the head comes back', async ({ page, request }) => {
  await sceneWithPole(page, request, 'seated-look');
  await look(page, -120);
  await enter(page);
  await look(page, -90);                                            // 30 degrees to the left of the forward it was given
  await poleInView(page).then((at) => { expect(at).toBeGreaterThan(28); expect(at).toBeLessThan(32); });
  await page.waitForTimeout(3000);
  await poleInView(page).then((at) => { expect(at).toBeGreaterThan(28); expect(at).toBeLessThan(32); });
  await look(page, 150);                                            // 90 degrees to the right: the pole is out of view
  await page.waitForTimeout(1000);
  expect(await poleInView(page)).toBeNull();
  await look(page, -120);
  await poleAhead(page);
  expect(apart(await eyes(page), CHAIR)).toBeLessThan(0.005);
});

test('seated: a second headset session on the same page faces the scene\'s forward again, and between the two the play area stands as before the first', async ({ page, request }) => {
  await sceneWithPole(page, request, 'seated-again');
  await look(page, -120);
  await enter(page);
  await poleAhead(page);
  await page.evaluate(() => window.__glossy.renderer.xr.getSession().end());
  await page.waitForFunction(() => !window.__glossy.renderer.xr.isPresenting);
  const area = await page.evaluate(() => { const r = window.__glossy.rig; r.updateMatrixWorld(true); return r.matrixWorld.toArray(); });
  [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1].forEach((v, i) => expect(area[i]).toBeCloseTo(v, 6));
  await look(page, 100);
  await page.evaluate(() => document.querySelector('#VRButton').click());   // the style that hides the flat page is still on
  await page.waitForFunction(() => window.__glossy.renderer.xr.isPresenting, null, { timeout: 15_000 });
  await poleAhead(page);
  expect(apart(await eyes(page), CHAIR)).toBeLessThan(0.005);
});

test('seated: turns made in one headset session, with an arrow and with the thumb, are gone in the next, which faces the scene\'s forward over the same point of the scene', async ({ page, request }) => {
  await sceneWithPole(page, request, 'seated-turned-again');
  await look(page, -120);
  await enter(page);
  await poleAhead(page);
  await look(page, -70);                                            // 50 degrees to the left of the forward it was given: on the left arrow
  await page.waitForFunction(() => window.__glossy.rig.getObjectByName('turn-arrow-left')?.visible);
  await drawnFrames(page);
  await pinch(page);
  expect(await heading(page)).toBeCloseTo(120 + 90, 3);             // the facing at entry, and the arrow's quarter turn
  await choose(page, 'locoMode', 'steps'); await choose(page, 'locoHand', 'both');
  await page.evaluate(() => window.__glossy.microgesture('right', 'swipe-right'));
  await expect.poll(() => heading(page)).toBeCloseTo(120 + 90 + 30, 3);
  await look(page, -120);
  expect(await poleInView(page), 'the turns must have taken the pole out of view for this test to say anything').toBeNull();
  expect(apart(await eyes(page), CHAIR)).toBeLessThan(0.005);
  await page.evaluate(() => window.__glossy.renderer.xr.getSession().end());
  await page.waitForFunction(() => !window.__glossy.renderer.xr.isPresenting);
  await look(page, 100);
  await page.evaluate(() => document.querySelector('#VRButton').click());
  await page.waitForFunction(() => window.__glossy.renderer.xr.isPresenting, null, { timeout: 15_000 });
  await poleAhead(page);
  expect(apart(await eyes(page), CHAIR)).toBeLessThan(0.005);
});

/** Ends the headset session with the headset 1 m from the chair, then puts it on again on the chair, looking another way, and enters. */
async function putDownAndEnterAgain(page) {
  await page.evaluate(({ x, z }) => window.__xr.position.set(x + 0.8, 0.8, z + 0.6), CHAIR);
  await drawnFrames(page);                                          // frames still come from there before the session ends
  await page.evaluate(() => window.__glossy.renderer.xr.getSession().end());
  await page.waitForFunction(() => !window.__glossy.renderer.xr.isPresenting);
  await enterAgain(page);
}
/** Enters again on the chair, with the head 100 degrees to the left. */
async function enterAgain(page) {
  await page.evaluate(({ x, z }) => window.__xr.position.set(x, 1.15, z), CHAIR);
  await look(page, 100);
  await page.evaluate(() => document.querySelector('#VRButton').click());
  await page.waitForFunction(() => window.__glossy.renderer.xr.isPresenting, null, { timeout: 15_000 });
}

for (const turns of [1, 2]) {
  test(`seated: after ${turns === 1 ? 'one arrow turn' : 'two arrow turns, one of them leaning,'} and a headset put down 1 m from the chair, the next session on the chair faces the scene's forward over the same point of the scene`, async ({ page, request }) => {
    await sceneWithPole(page, request, `seated-put-down-${turns}`);
    await look(page, -120);
    await enter(page);
    await poleAhead(page);
    const first = await eyes(page);
    for (let i = 1; i <= turns; i++) {
      if (i === 2) {                                                // the second turn is made about another point: the head leans 0.3 m, and a new arrow comes up for it
        await look(page, -120);
        await page.waitForFunction(() => !window.__glossy.rig.getObjectByName('turn-arrow-left').visible);
        await page.evaluate(({ x, z }) => window.__xr.position.set(x + 0.3, 1.15, z), CHAIR);
      }
      await look(page, -70);
      await page.waitForFunction(() => window.__glossy.rig.getObjectByName('turn-arrow-left')?.visible);
      await drawnFrames(page);
      await pinch(page);
      expect(await heading(page)).toBeCloseTo(120 + 90 * i, 3);
    }
    await putDownAndEnterAgain(page);
    await poleAhead(page);
    expect(apart(await eyes(page), first)).toBeLessThan(0.01);
  });
}

test('seated: a step is kept when the turns end with the session: the next one begins where the step brought the wearer', async ({ page, request }) => {
  await sceneWithPole(page, request, 'seated-step-kept');
  await look(page, -120);
  await enter(page);
  const first = await eyes(page);
  await choose(page, 'locoMode', 'steps'); await choose(page, 'locoHand', 'both');
  await page.evaluate(() => window.__glossy.microgesture('right', 'swipe-right'));
  await expect.poll(() => heading(page)).toBeCloseTo(120 + 30, 3);
  await page.evaluate(() => window.__glossy.microgesture('left', 'swipe-right'));   // a metre along the gaze, which is 30 degrees to the left of the scene's forward
  const there = { x: first.x - Math.sin(Math.PI / 6), z: first.z - Math.cos(Math.PI / 6) };
  await expect.poll(async () => apart(await eyes(page), there)).toBeLessThan(0.01);
  await putDownAndEnterAgain(page);
  await poleAhead(page);
  expect(apart(await eyes(page), there)).toBeLessThan(0.01);
});

/** Turns that no pinch and no swipe makes; both leave the wearer over the same point of the scene. */
const OTHER_TURNS = {
  'the headset\'s own recentre': async (page) => {
    await look(page, -170);
    await drawnFrames(page);
    await page.evaluate(() => window.__xr.recenter());
    await poleAhead(page);
  },
  'the smooth turn of a held thumb': async (page) => {
    await choose(page, 'locoMode', 'hold');
    await thumbTo(page, 'left', RESTS.left);
    await page.waitForTimeout(1000);                                // the reader takes its rest
    await thumbTo(page, 'left', { ...RESTS.left, along: 0.08 });
    await expect.poll(() => heading(page)).toBeLessThan(120 - 40);
    await thumbTo(page, 'left', RESTS.left);
    await page.waitForTimeout(500);
    await thumbTo(page, 'left', null);
  },
};
for (const [what, turn] of Object.entries(OTHER_TURNS)) {
  test(`seated: ${what} is taken back at the end of the session: the next session on the chair faces the scene's forward over the same point of the scene`, async ({ page, request }) => {
    await sceneWithPole(page, request, 'seated-other-turn');
    await look(page, -120);
    await enter(page);
    const first = await eyes(page);
    expect(await heading(page)).toBeCloseTo(120, 3);
    await turn(page);
    expect(Math.abs((await heading(page)) - 120), 'nothing was turned').toBeGreaterThan(30);
    await putDownAndEnterAgain(page);
    await poleAhead(page);
    expect(apart(await eyes(page), first)).toBeLessThan(0.01);
    expect(await heading(page)).toBeCloseTo(-100, 3);                 // the facing alone, of a head 100 degrees to the left
  });
}

test('seated: a session that ends while a turn still glides leaves the play area where it was before the session', async ({ page, request }) => {
  await sceneWithPole(page, request, 'seated-ends-gliding');
  const before = await area(page);
  await look(page, -120);
  await enter(page);
  const first = await eyes(page);
  await choose(page, 'locoMode', 'steps'); await choose(page, 'locoHand', 'both');
  const gliding = await page.evaluate(async () => {
    const { rig, renderer, microgesture } = window.__glossy, session = renderer.xr.getSession(), yaw = () => (rig.rotation.y * 180) / Math.PI, from = yaw();
    microgesture('right', 'swipe-right');
    while (yaw() - from < 0.1) await new Promise((next) => session.requestAnimationFrame(next));
    const at = yaw() - from;
    await session.end();
    return at;
  });
  expect(gliding, 'the turn of 30 degrees had arrived already').toBeLessThan(29.9);
  await page.waitForFunction(() => !window.__glossy.renderer.xr.isPresenting);
  await page.waitForTimeout(500);                                   // longer than a glide lasts
  await drawnFrames(page);
  (await area(page)).forEach((v, i) => expect(v).toBeCloseTo(before[i], 6));
  await enterAgain(page);
  await poleAhead(page);
  expect(apart(await eyes(page), first)).toBeLessThan(0.01);
});

// ---- the side arrows, the default way to turn ----

/** Enters with the head straight ahead, the hands behind the wearer and the status panel not drawn, so that anything grey or white in the picture is an arrow. */
async function enterForArrows(page, request, name) {
  await sceneWithPole(page, request, name);
  await page.evaluate(() => { for (const side of ['left', 'right']) window.__xr.hands[side].position.set(0.3, 0.7, 2); });
  await enter(page);
  await page.evaluate(() => {
    const g = window.__glossy;
    g.xrPanel.mesh.material.visible = false;
    // when each arrow was first and last drawn, told by three.js as it draws it
    window.__arrows = { first: {}, last: {} };
    for (const side of ['left', 'right']) g.rig.getObjectByName(`turn-arrow-${side}`).onAfterRender = () => { const t = performance.now(), w = window.__arrows; w.first[side] ??= t; w.last[side] = t; };
  });
}
/** Turns the head, forgets what was drawn until then, and returns what was drawn in the next `ms`, in ms from the turn. */
async function drawnAfter(page, left, ms) {
  const t0 = await page.evaluate(() => { window.__arrows = { first: {}, last: {} }; return performance.now(); });
  await look(page, left);
  await page.waitForTimeout(ms);
  return page.evaluate((t0) => { const { first, last } = window.__arrows, now = performance.now(), from = (o) => Object.fromEntries(Object.entries(o).map(([k, t]) => [k, t - t0])); return { first: from(first), last: from(last), now: now - t0 }; }, t0);
}
/** The arrow in the picture of the left eye: degrees from the middle to the right and down, the brightest value, and how many pixels; null when there is none. */
async function arrowInView(page) {
  await drawnFrames(page);
  const png = (await page.screenshot()).toString('base64');
  return page.evaluate(async (png) => {
    const img = new Image(); img.src = `data:image/png;base64,${png}`; await img.decode();
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
    const g = c.getContext('2d'); g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let n = 0, sx = 0, sy = 0, peak = 0;
    for (let i = 0; i < d.length; i += 4) {
      const lo = Math.min(d[i], d[i + 1], d[i + 2]), hi = Math.max(d[i], d[i + 1], d[i + 2]);
      if (lo > 60 && hi - lo < 14) { n++; sx += (i / 4) % c.width; sy += Math.floor(i / 4 / c.width); peak = Math.max(peak, lo); }
    }
    if (n < 20) return null;
    const box = document.querySelector('[data-webxr_runtime] canvas, canvas[data-webxr_runtime]')?.getBoundingClientRect() ?? { left: 0, top: 0, width: c.width, height: c.height };
    const m = window.__glossy.renderer.xr.getCamera().cameras[0].projectionMatrix.elements, deg = (v) => (Math.atan(v) * 180) / Math.PI;
    return { right: deg(((2 * (sx / n + 0.5 - box.left)) / box.width - 1 + m[8]) / m[0]), down: deg(((2 * (sy / n + 0.5 - box.top)) / box.height - 1 - m[9]) / m[5]), peak, n };
  }, png);
}
/** The right hand pinches and lets go, a few frames each. */
async function pinch(page, during) {
  await page.evaluate(() => window.__xr.hands.right.updatePinchValue(1));
  await drawnFrames(page);
  if (during) { await during(); await drawnFrames(page); }
  await page.evaluate(() => window.__xr.hands.right.updatePinchValue(0));
  await drawnFrames(page);
}
const heading = (page) => page.evaluate(() => (window.__glossy.rig.rotation.y * 180) / Math.PI);
const choose = (page, id, value) => page.evaluate(([id, value]) => { const e = document.querySelector('#' + id); e.value = value; e.dispatchEvent(new Event('change')); }, [id, value]);
const ON_ARROW = { left: [50, 0], right: [-50, 0] };   // the look that is aimed at an arrow which came up for this head

test('seated: an arrow comes up when the head has been more than 35 degrees aside for 0.3 s, where the head went, and it brightens under the head\'s aim', async ({ page, request }) => {
  await enterForArrows(page, request, 'seated-arrow-shows');
  expect((await drawnAfter(page, 34, 1000)).first).toEqual({});
  const up = await drawnAfter(page, 40, 1000);
  expect(Object.keys(up.first)).toEqual(['left']);
  expect(up.first.left).toBeGreaterThanOrEqual(300);
  expect(up.first.left).toBeLessThan(700);
  const faint = await arrowInView(page);
  expect(faint, 'no arrow in the picture').not.toBeNull();
  expect(Math.abs(faint.right + 10)).toBeLessThan(3);                // 50 degrees to the left, seen by a head at 40; the left eye stands 3 cm beside the middle
  expect(Math.abs(faint.down)).toBeLessThan(1.5);                    // at eye level
  await look(page, ...ON_ARROW.left);
  const bright = await arrowInView(page);
  expect(Math.hypot(bright.right, bright.down)).toBeLessThan(3);
  expect(faint.peak).toBeLessThan(195);
  expect(bright.peak).toBeGreaterThan(245);
  const other = await drawnAfter(page, -40, 1200);
  expect(other.first.right).toBeGreaterThanOrEqual(300);
  expect((await arrowInView(page)).right).toBeGreaterThan(7);
});

/** The pixels in which two pictures differ: how many, how many of them by 100 or more of 255 in brightness, and the box they fill. */
const differing = (page, a, b) => page.evaluate(async (pngs) => {
  const read = async (png) => {
    const img = new Image(); img.src = `data:image/png;base64,${png}`; await img.decode();
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
    const g = c.getContext('2d'); g.drawImage(img, 0, 0);
    return { w: c.width, d: g.getImageData(0, 0, c.width, c.height).data };
  };
  const [p, q] = [await read(pngs[0]), await read(pngs[1])], out = { n: 0, strong: 0, left: Infinity, right: -1, top: Infinity, bottom: -1 };
  for (let i = 0; i < p.d.length; i += 4) {
    const by = Math.max(...[0, 1, 2].map((k) => Math.abs(p.d[i + k] - q.d[i + k]))); if (by < 6) continue;
    const x = (i / 4) % p.w, y = Math.floor(i / 4 / p.w);
    out.n++; if (by >= 100) out.strong++;
    out.left = Math.min(out.left, x); out.right = Math.max(out.right, x); out.top = Math.min(out.top, y); out.bottom = Math.max(out.bottom, y);
  }
  return out;
}, [a, b]);

test('seated: an arrow that comes up stands out on a light and on a dark background, and does not touch the status panel', async ({ page, request }) => {
  await enterForArrows(page, request, 'seated-arrow-seen');
  const picture = async () => { await drawnFrames(page); return (await page.screenshot()).toString('base64'); };
  const drawn = (what, on) => page.evaluate(([what, on]) => { const g = window.__glossy; if (what === 'panel') g.xrPanel.mesh.material.visible = on; else g.rig.getObjectByName(`turn-arrow-${what}`).visible = on; }, [what, on]);
  for (const [side, left] of [['left', 40], ['right', -40]]) {
    await look(page, left);
    await expect.poll(() => arrowInView(page)).not.toBeNull();
    for (const background of [0xe8e8e8, 0x101010]) {
      await page.evaluate((c) => window.__glossy.scene.background.set(c), background);
      // each is held against a picture without both: the panel's lines come and go by themselves ("microphone ready" goes
      // after a few seconds), so two pictures with the panel in them can differ by a line as well as by the arrow
      const arrowOnly = await picture();
      await drawn(side, false); const neither = await picture();
      await drawn('panel', true); const panelOnly = await picture();
      await drawn('panel', false); await drawn(side, true);
      const arrow = await differing(page, arrowOnly, neither), panel = await differing(page, panelOnly, neither), on = `the ${side} arrow on ${background.toString(16)}`;
      expect(panel.n, 'the status panel must be in the picture for this test to say anything').toBeGreaterThan(1000);
      expect(arrow.strong / arrow.n, `${on}: the share of it that is far from what is behind it`).toBeGreaterThan(0.25);
      expect(arrow.strong).toBeGreaterThan(100);
      expect(arrow.bottom, `${on}: its lowest row, against the panel's highest`).toBeLessThan(panel.top);
    }
  }
});

test('seated: an arrow stays while the head is more than 30 degrees aside, goes half a second after it is back within 30, and at once after a recentre', async ({ page, request }) => {
  await enterForArrows(page, request, 'seated-arrow-hides');
  await page.evaluate(() => window.__xr.position.set(0, 1.15, 0));
  await look(page, 50);
  await expect.poll(() => arrowInView(page)).not.toBeNull();
  const kept = await drawnAfter(page, 31, 1500);
  expect(kept.now - kept.last.left).toBeLessThan(200);
  const gone = await drawnAfter(page, 29, 1500);                     // the arrow is 21 degrees aside of the middle here: it would be drawn if it were still up
  expect(gone.last.left).toBeGreaterThan(400);
  expect(gone.last.left).toBeLessThan(900);
  expect(await arrowInView(page)).toBeNull();
  // the headset's recentre: looking to where the arrow stood, within the half second in which it would still show
  await look(page, 50);
  await expect.poll(() => arrowInView(page)).not.toBeNull();
  await page.evaluate(() => window.__xr.recenter());
  await drawnFrames(page, 2);
  const after = await drawnAfter(page, 25, 150);
  expect(after.now).toBeLessThan(450);
  expect(after.first).toEqual({});
});

for (const [side, sign] of [['left', 1], ['right', -1]]) {
  test(`seated: a right pinch with the head on the ${side} arrow turns 90 degrees to the ${side} at once, about the head, and another pinch turns again`, async ({ page, request }) => {
    await enterForArrows(page, request, `seated-arrow-turn-${side}`);
    const before = await eyes(page);
    await look(page, ...ON_ARROW[side]);
    await expect.poll(() => arrowInView(page)).not.toBeNull();
    await pinch(page);
    expect(await heading(page)).toBeCloseTo(90 * sign, 3);           // with no glide on the way: read four frames after the pinch
    expect((await arrowInView(page)).peak).toBeGreaterThan(200);     // still up, and still under the head's aim
    await page.evaluate(([far, sign]) => window.__pole.position.set(-far * sign, 1.15, 0), [FAR, sign]);   // where the forward is now
    await look(page, 0);
    await poleAhead(page);
    expect(apart(await eyes(page), before)).toBeLessThan(0.002);
    await look(page, ...ON_ARROW[side]);
    await expect.poll(() => arrowInView(page)).not.toBeNull();
    await page.waitForTimeout(450);
    await pinch(page);
    await page.evaluate((far) => window.__pole.position.set(0, 1.15, far), FAR);
    await look(page, 0);
    await poleAhead(page);
    expect(apart(await eyes(page), before)).toBeLessThan(0.002);
  });
}

test('seated: two pinches on an arrow within 0.4 s turn once, and one after that turns again', async ({ page, request }) => {
  await enterForArrows(page, request, 'seated-arrow-twice');
  await look(page, ...ON_ARROW.left);
  await expect.poll(() => arrowInView(page)).not.toBeNull();
  // inside the page, two frames a step, so that the test's own calls do not spread the pinches
  const [ends, turned] = await page.evaluate(async () => {
    const g = window.__glossy, hand = window.__xr.hands.right, session = g.renderer.xr.getSession(), ends = [];
    session.addEventListener('selectend', () => ends.push(performance.now()));
    const frames = async (n) => { for (let i = 0; i < n; i++) await new Promise((r) => session.requestAnimationFrame(r)); };
    for (let i = 0; i < 2; i++) { hand.updatePinchValue(1); await frames(2); hand.updatePinchValue(0); await frames(2); }
    await frames(2);
    return [ends, (g.rig.rotation.y * 180) / Math.PI];
  });
  expect(ends).toHaveLength(2);
  expect(ends[1] - ends[0], 'the two pinches must be close for this test to say anything').toBeLessThan(400);
  expect(turned).toBeCloseTo(90, 3);
  await page.waitForTimeout(450);
  await pinch(page);
  expect(await heading(page)).toBeCloseTo(180, 3);
});

test('seated: a pinch turns nothing when the head is elsewhere, or is on the arrow only when the pinch begins or only when it ends', async ({ page, request }) => {
  await enterForArrows(page, request, 'seated-arrow-elsewhere');
  await look(page, 40);
  await expect.poll(() => arrowInView(page)).not.toBeNull();
  await pinch(page);
  expect(await heading(page)).toBeCloseTo(0, 6);
  await look(page, ...ON_ARROW.left); await drawnFrames(page);
  await pinch(page, () => look(page, 40));
  expect(await heading(page)).toBeCloseTo(0, 6);
  await pinch(page, () => look(page, ...ON_ARROW.left));
  expect(await heading(page)).toBeCloseTo(0, 6);
  await poleInView(page).then((at) => { expect(at).toBeGreaterThan(48); expect(at).toBeLessThan(52); });   // where the head left it: 50 degrees to the right
  await look(page, 0);
  await poleAhead(page);
  await look(page, ...ON_ARROW.left);                                // and the same hand turns when the whole pinch is on the arrow
  await expect.poll(() => arrowInView(page)).not.toBeNull();
  await pinch(page);
  expect(await heading(page)).toBeCloseTo(90, 3);
});

test('seated: the pinch on an arrow neither begins a note nor plays the one under the hand\'s ray, and the head\'s aim for notes passes through the arrow', async ({ page, request }) => {
  const project = await openProject(page, request, 'seated-arrow-notes');
  await prepareRecording(page, 'Seated');
  await choose(page, 'recordMode', 'pinch');                         // the way of recording in which a pinch in the air begins a note
  await page.evaluate(() => window.__xr.hands.right.position.set(0.5, 1.4, 0.3));   // the ray goes level and ahead, to a wall
  await enter(page);
  await look(page, ...ON_ARROW.left);
  await page.waitForFunction(() => window.__glossy.rig.getObjectByName('turn-arrow-left').visible);
  await drawnFrames(page);
  const seen = await page.evaluate(() => { const g = window.__glossy, a = g.aimPoint(g.camera); return { on: a.objectId, metres: a.point.distanceTo(g.camera.getWorldPosition(a.point.clone())) }; });
  expect(seen.on).toBeTruthy();
  expect(seen.metres).toBeGreaterThan(1.4);                          // behind the arrow, which stands at 1.2 m
  await pinch(page, () => page.waitForTimeout(600));
  expect(await heading(page)).toBeCloseTo(90, 3);
  await page.waitForTimeout(500);
  expect(await listAnnotations(request, project.id)).toHaveLength(0);
  // the head elsewhere: the same pinch begins a note, as it always did
  await look(page, 0); await drawnFrames(page);
  await pinch(page, () => page.waitForTimeout(1200));
  await expect.poll(async () => (await listAnnotations(request, project.id)).length, { timeout: 10_000 }).toBe(1);
  await page.waitForFunction(() => { const [m] = window.__glossy.markers.values(); return !!m?.sound.buffer; });
  const underRay = () => page.evaluate(() => { const g = window.__glossy; return !!g.aimMarker(g.renderer.xr.getController(0)) || !!g.aimMarker(g.renderer.xr.getController(1)); });
  await look(page, ...ON_ARROW.left);
  await page.waitForFunction(() => window.__glossy.rig.getObjectByName('turn-arrow-left').visible);
  await drawnFrames(page);
  expect(await underRay(), 'the note must be under a hand\'s ray for this test to say anything').toBe(true);
  await pinch(page);
  expect(await page.evaluate(() => window.__glossy.playingId)).toBeNull();
  expect(await heading(page)).toBeCloseTo(180, 3);
  await page.waitForTimeout(500);
  expect(await listAnnotations(request, project.id)).toHaveLength(1);
  await page.evaluate(() => window.__glossy.log.flush());
  const events = await (await request.get(`${API}/api/projects/${project.id}/events`)).json();
  expect(events.filter((e) => e.kind === 'input:select' && e.data.did !== 'release').map((e) => e.data.did)).toEqual(['arrow', 'record', 'arrow']);
  expect(events.filter((e) => e.kind === 'play:start')).toHaveLength(0);
});

test('seated: with controllers no arrow comes up, and the trigger held with the head turned to where one would be records a note, as the panel says, and turns nothing', async ({ page, request }) => {
  const project = await openProject(page, request, 'seated-arrow-controllers');
  await prepareRecording(page, 'Seated');
  await page.evaluate(() => { window.__xr.primaryInputMode = 'controller'; });
  await enter(page);
  const up = () => page.evaluate(() => ['left', 'right'].filter((side) => window.__glossy.rig.getObjectByName(`turn-arrow-${side}`)?.visible));
  const notice = () => page.evaluate(() => window.__glossy.xrPanel.drawn.notice);
  await look(page, ...ON_ARROW.left);
  await page.waitForTimeout(1000);                                   // an arrow comes up after 0.3 s
  await expect.poll(notice, { timeout: 10_000 }).toBe(t('notRecording.controller'));
  const shown = await up(), trigger = (v) => page.evaluate((v) => window.__xr.controllers.right.updateButtonValue('trigger', v), v);
  await trigger(1);
  await page.waitForTimeout(1500);
  await trigger(0);
  await expect.poll(async () => (await listAnnotations(request, project.id)).length, { timeout: 10_000 }).toBe(1);
  expect(shown).toEqual([]);
  expect(await heading(page)).toBeCloseTo(0, 6);
  await page.evaluate(() => window.__glossy.log.flush());
  const events = await (await request.get(`${API}/api/projects/${project.id}/events`)).json();
  expect(events.filter((e) => e.kind === 'input:select').map((e) => e.data.did)).toEqual(['record', 'release']);
  expect(events.filter((e) => e.kind === 'move')).toHaveLength(0);
  // the hands in place of the controllers, the head where it was: now the arrow comes up
  await page.evaluate(() => { window.__xr.primaryInputMode = 'hand'; });
  await expect.poll(up, { timeout: 5000 }).toEqual(['left']);
});

// the page's dev handles put a thumb in place of a hand's joints and a swipe in place of the headset's label, as in xr.spec.js
const RESTS = { left: { along: 0.04, across: -0.02, off: 0.04 }, right: { along: 0.05, across: 0.02, off: 0.04 } };
const thumbTo = (page, side, s) => page.evaluate(([side, s]) => window.__glossy.thumbHold(side, s), [side, s]);
const area = (page) => page.evaluate(() => { const r = window.__glossy.rig; return [r.position.x, r.position.y, r.position.z, r.rotation.y]; });

test('seated: with the side arrows a held thumb, a swipe and a tap of either hand, put in through the dev handles, move and turn nothing', async ({ page, request }) => {
  await enterForArrows(page, request, 'seated-arrow-thumbs');
  const before = await area(page);
  for (const side of ['left', 'right']) await thumbTo(page, side, RESTS[side]);
  await page.waitForTimeout(1000);
  for (const along of [0.085, 0.005]) {
    for (const side of ['left', 'right']) await thumbTo(page, side, { ...RESTS[side], along });
    await page.waitForTimeout(1500);
    expect(await area(page), `thumbs held at ${along}`).toEqual(before);
  }
  for (const side of ['left', 'right']) await thumbTo(page, side, null);
  for (const side of ['left', 'right']) for (const g of ['swipe-left', 'swipe-right', 'swipe-forward', 'swipe-backward', 'tap-thumb']) {
    await page.evaluate(([side, g]) => window.__glossy.microgesture(side, g), [side, g]);
    await page.waitForTimeout(300);
    expect(await area(page), `${side} ${g}`).toEqual(before);
  }
  await poleAhead(page);
});

test('seated: with the held thumb chosen, the left thumb still turns, the right one still glides, and no arrow comes up', async ({ page, request }) => {
  await enterForArrows(page, request, 'seated-hold-chosen');
  await choose(page, 'locoMode', 'hold');
  for (const side of ['left', 'right']) await thumbTo(page, side, RESTS[side]);
  await page.waitForTimeout(1000);
  await thumbTo(page, 'right', { ...RESTS.right, along: 0.08 });
  await expect.poll(async () => apart(await eyes(page), CHAIR)).toBeGreaterThan(0.3);
  await thumbTo(page, 'right', RESTS.right);
  await thumbTo(page, 'left', { ...RESTS.left, along: 0.08 });
  await expect.poll(() => heading(page)).toBeLessThan(-20);
  await thumbTo(page, 'left', RESTS.left);
  expect((await drawnAfter(page, 45, 1000)).first).toEqual({});
});

test('seated: a browser with nothing stored starts with the side arrows, and a stored choice is kept', async ({ page, request }) => {
  await openProject(page, request, 'seated-default');
  expect(await page.evaluate(() => localStorage.getItem('glossy.locoMode'))).toBeNull();
  expect(await page.inputValue('#locoMode')).toBe('arrows');
  await choose(page, 'locoMode', 'hold');
  await page.reload();
  await page.waitForFunction(() => !!window.__glossy?.project);
  expect(await page.inputValue('#locoMode')).toBe('hold');
});

test('seated: turning with the thumb, smoothly or by a snap, does not move the eyes over the scene', async ({ page, request }) => {
  await sceneWithPole(page, request, 'seated-turn');
  await enter(page);
  await page.evaluate(() => { const e = document.querySelector('#locoMode'); e.value = 'hold'; e.dispatchEvent(new Event('change')); });
  const REST = { along: 0.04, across: -0.02, off: 0.04 };
  const thumb = (s) => page.evaluate((s) => window.__glossy.thumbHold('left', s), s);
  const yaw = () => page.evaluate(() => (window.__glossy.rig.rotation.y * 180) / Math.PI);
  const before = await eyes(page), y0 = await yaw();
  await thumb(REST);
  await page.waitForTimeout(1000);                                  // the reader takes its rest
  await thumb({ ...REST, along: 0.08 });
  await expect.poll(async () => Math.abs((await yaw()) - y0), { intervals: [50] }).toBeGreaterThan(100);
  await thumb(REST);
  await page.waitForTimeout(500);
  await drawnFrames(page);
  expect(apart(await eyes(page), before)).toBeLessThan(0.002);
  await thumb(null);
  // the snap of 30 degrees that the thumb's swipes and the thumbstick make
  await page.evaluate(() => { const e = document.querySelector('#locoMode'); e.value = 'steps'; e.dispatchEvent(new Event('change')); const h = document.querySelector('#locoHand'); h.value = 'both'; h.dispatchEvent(new Event('change')); });
  const y1 = await yaw();
  await page.evaluate(() => window.__glossy.microgesture('right', 'swipe-right'));
  await expect.poll(async () => Math.round((await yaw()) - y1)).toBe(30);
  await drawnFrames(page);
  expect(apart(await eyes(page), before)).toBeLessThan(0.002);
});
