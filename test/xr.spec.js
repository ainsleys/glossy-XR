// Headset path without a headset: IWER (Meta's Immersive Web Emulation Runtime)
// installs a fake navigator.xr before the app boots, we enter VR through the
// real VRButton, aim the emulated right controller, and record with its trigger.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { API, openProject, uploadAsset, prepareRecording, status, markerCount, listAnnotations } from './helpers.js';
import { roomObj } from './fixtures/scenes.mjs';
import { STRINGS, t } from '../shared/strings.js';

test.beforeEach(async ({ page }) => {
  await page.addInitScript({ path: 'node_modules/iwer/build/iwer.js' });
  await page.addInitScript(() => {
    const dev = new IWER.XRDevice(IWER.metaQuest3);
    dev.installRuntime({ forceInstall: true });   // headless Chromium has a native navigator.xr that reports no device
    dev.position.set(0, 1.6, 0.6);                     // stand near the table
    window.__xr = dev;
  });
});

test('enters VR through VRButton and records with the controller trigger', async ({ page, request }) => {
  const project = await openProject(page, request, 'xr');
  await prepareRecording(page, 'HeadsetTester');
  await request.patch(`${API}/api/projects/${project.id}`, { data: { script: { questions: [{ text: 'Where did the family eat in summer?' }] } } });
  await expect(page.locator('#question')).toHaveText(/1 question/);
  await page.check('#interview');
  const btn = page.locator('#VRButton');
  await expect(btn).toHaveText(/ENTER VR/i);
  await btn.click();
  await page.waitForFunction(() => window.__glossy.renderer.xr.isPresenting, null, { timeout: 15_000 });
  await expect(btn).toHaveText(/EXIT VR/i);
  // the in-headset panel carries the question
  await expect.poll(() => page.evaluate(() => window.__glossy.xrPanel.drawn.question)).toBe('1/1 · Where did the family eat in summer?');
  expect(await page.evaluate(() => window.__glossy.xrPanel.mesh.visible)).toBe(true);

  // point the right controller down at the table and pull the trigger
  await page.evaluate(() => {
    const c = window.__xr.controllers.right;
    c.position.set(0.2, 1.3, 0.3);
    c.quaternion.set(-0.3826834, 0, 0, 0.9238795);     // pitch -45°: aim at the table top
  });
  await page.waitForTimeout(300);                       // let a frame deliver the pose
  const aim = await page.evaluate(() => {
    const g = window.__glossy, ctrl = g.renderer.xr.getController(0);
    const a = g.aimPoint(ctrl); return { id: a.objectId, p: a.point.toArray(), ctrl: ctrl.position.toArray() };
  });
  expect(aim.id).toBeDefined();
  await page.evaluate(() => window.__xr.controllers.right.updateButtonValue('trigger', 1));
  await expect.poll(() => status(page)).toMatch(/recording/);
  await page.waitForTimeout(1000);
  await page.evaluate(() => window.__xr.controllers.right.updateButtonValue('trigger', 0));
  await expect.poll(() => markerCount(page), { timeout: 10_000 }).toBe(1);
  // "saved" is held for two seconds even though the new marker sits under the controller ray
  await expect.poll(() => status(page)).toMatch(/^saved/);
  await expect.poll(() => page.evaluate(() => { const d = window.__glossy.xrPanel.drawn; return d.question + ' | ' + d.held + ' ' + d.status; })).toMatch(/^all questions answered \| .*saved/);
  const list = await (await request.get(`${API}/api/projects/${project.id}/annotations`)).json();
  expect(list).toHaveLength(1);
  expect(list[0].author).toBe('HeadsetTester');
  expect(list[0].prompt).toBe('Where did the family eat in summer?');
  expect(list[0].durationMs).toBeGreaterThanOrEqual(900);
  expect(list[0].poseSource).toBe('xr');                 // headset pose, sampled over the clip
  expect(list[0].pose.length).toBeGreaterThanOrEqual(8);
  expect(list[0].pose[0].p[1]).toBeCloseTo(1.6, 0);       // emulated Quest at eye height
  await page.screenshot({ path: 'test-results/xr-presenting.png' });

  // squeeze cycles the layer
  const before = await page.inputValue('#layer');
  await page.evaluate(() => { const c = window.__xr.controllers.right; c.updateButtonValue('squeeze', 1); });
  await expect.poll(() => page.inputValue('#layer')).not.toBe(before);
  await page.evaluate(() => window.__xr.controllers.right.updateButtonValue('squeeze', 0));
});

test('a visitor in the headset sees the question and squeeze reads it aloud', async ({ page, request }) => {
  const project = await openProject(page, request, 'xr-visitor', '&mode=visitor');
  await request.patch(`${API}/api/projects/${project.id}`, { data: { script: { questions: [{ text: 'Where did the family eat in summer?' }, { text: 'What grew in the orchard?' }] } } });
  await expect(page.locator('#question')).toHaveText(/1\/2 · Where did the family eat/);   // asked without a toggle
  await prepareRecording(page, 'Guest');
  await page.locator('#VRButton').click();
  await page.waitForFunction(() => window.__glossy.renderer.xr.isPresenting, null, { timeout: 15_000 });
  await expect.poll(() => page.evaluate(() => { const d = window.__glossy.xrPanel.drawn; return d.question + ' | ' + d.hint; })).toMatch(/^1\/2 · Where did the family eat in summer\? \| squeeze: hear the question/);
  await page.evaluate(() => window.__xr.controllers.right.updateButtonValue('squeeze', 1));
  await expect.poll(() => page.evaluate(() => window.__glossy.lastAsked)).toBe('Where did the family eat in summer?');
  await page.evaluate(() => window.__xr.controllers.right.updateButtonValue('squeeze', 0));
  expect(await page.inputValue('#layer')).toBe('default');   // squeeze did not cycle the layer
});

test('with hands tracked, speaking starts a clip, the gesture is stored and replays as ghost hands', async ({ page, request }) => {
  const project = await openProject(page, request, 'xr-hands');
  await prepareRecording(page, 'HandTester');
  await page.evaluate(() => { window.__xr.primaryInputMode = 'hand'; document.querySelector('#recordMode').value = 'voice'; });   // hands, no controllers; this test is about speaking to start
  const btn = page.locator('#VRButton');
  await expect(btn).toHaveText(/ENTER VR/i);
  await btn.click();
  await page.waitForFunction(() => window.__glossy.renderer.xr.isPresenting, null, { timeout: 15_000 });
  await expect.poll(() => page.evaluate(() => window.__glossy.handsPresent), { timeout: 10_000 }).toBe(true);
  // the fake microphone is already speaking: no pinch, no trigger, the clip starts on its own, anchored where the headset looks
  await expect.poll(() => status(page), { timeout: 10_000 }).toMatch(/recording/);
  // meanwhile the left hand stirs: a circle 15 cm across in front of the body
  // the tracker loses the left hand for 400 ms in the middle of the stir, then finds it again
  await page.evaluate(() => new Promise((done) => {
    const h = window.__xr.hands.left, t0 = performance.now();
    let dropped = false;
    const id = setInterval(() => {
      const dt = performance.now() - t0, a = dt / 400;
      h.position.set(-0.15 + 0.15 * Math.cos(a), 1.15, 0.25 + 0.15 * Math.sin(a));
      if (dt > 700 && dt < 1100 && !dropped) { dropped = true; h.connected = false; }
      if (dt >= 1100 && dropped) { dropped = false; h.connected = true; }
      if (dt > 1900) { clearInterval(id); done(); }
    }, 50);
  }));
  // the pause that would end it; the looping fake voice never pauses, so the clip is ended here and the status is read
  // in the same breath: with speech continuing, voice start may open the next clip a moment after the save
  const savedStatus = await page.evaluate(async () => { await window.__glossy.endRecording(); return window.__glossy.status; });
  const asPattern = (tpl, vars) => new RegExp('^' + tpl.split(/(\{\w+\})/).map((p) => (/^\{\w+\}$/.test(p) ? vars[p.slice(1, -1)] ?? '.*' : p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('') + '$');
  expect(['status.savedOnWith', 'status.savedWith'].some((k) => asPattern(t('status.savedChime', { saved: STRINGS.en[k] }), {}).test(savedStatus)), savedStatus).toBe(true);   // the line says the hands were recorded, and, the first save, what the chime means
  await expect.poll(() => markerCount(page), { timeout: 10_000 }).toBe(1);
  const [a] = await (await request.get(`${API}/api/projects/${project.id}/annotations`)).json();
  fs.writeFileSync('test-results/xr-hands-trace.json', JSON.stringify(a.hands));   // the emulated trace, for looking at when the geometry below disagrees
  expect(a.poseSource).toBe('xr');
  // the head pose is the camera's world transform: the emulated device's position carried through the rig
  const devWorld = await page.evaluate(() => { const g = window.__glossy, d = window.__xr.position; g.rig.updateMatrixWorld(true); return g.rig.localToWorld(new (g.rig.position.constructor)(d.x, d.y, d.z)).toArray(); });
  for (let i = 0; i < 3; i++) expect(Math.abs(a.pose[0].p[i] - devWorld[i])).toBeLessThan(0.05);
  expect(a.hands.joints).toHaveLength(25);
  expect(a.hands.frames.length).toBeGreaterThanOrEqual(15);
  const left = a.hands.frames.map((f) => f.l).filter(Boolean);
  expect(left.length).toBeGreaterThanOrEqual(15);
  expect(left[0]).toHaveLength(75);
  const xs = left.map((l) => l[0]);
  expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(0.1);   // the wrist moved: the stir is in the record
  expect(Math.abs(left.at(-1)[1] - 1.15)).toBeLessThan(0.15);      // and it is in scene metres at hand height (the first frames predate the stir)
  // the 400 ms the tracker lost the hand came back reconstructed and flagged, so no gap remains inside the stir
  expect(a.hands.filled.l).toBeGreaterThan(0);
  const inferred = a.hands.frames.filter((f) => f.lf);
  expect(inferred.length).toBe(a.hands.filled.l);
  // on the circle the tracked wrist drew, not across it: fit a circle (Kåsa least squares) to the tracked stir frames and compare radii
  const stirFrames = a.hands.frames.filter((f) => f.l && !f.lf && Math.abs(f.l[1] - 1.15) < 0.15);
  const pts = stirFrames.map((f) => [f.l[0], f.l[2]]);
  const mx = pts.reduce((s, p) => s + p[0], 0) / pts.length, mz = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  let suu = 0, svv = 0, suv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0;
  for (const [x, z] of pts) { const u = x - mx, v = z - mz; suu += u * u; svv += v * v; suv += u * v; suuu += u ** 3; svvv += v ** 3; suvv += u * v * v; svuu += v * u * u; }
  const det = suu * svv - suv * suv;
  const uc = (0.5 * ((suuu + suvv) * svv - (svvv + svuu) * suv)) / det, vc = (0.5 * ((svvv + svuu) * suu - (suuu + suvv) * suv)) / det;
  const cx = mx + uc, cz = mz + vc, rTracked = Math.sqrt(uc * uc + vc * vc + (suu + svv) / pts.length);
  expect(Math.abs(rTracked - 0.15)).toBeLessThan(0.03);            // the fit found the 15 cm circle the emulated hand drew
  console.log('stir centroid', cx.toFixed(3), cz.toFixed(3), 'radius', rTracked.toFixed(3), 'inferred', inferred.map((f) => [f.t, Math.hypot(f.l[0] - cx, f.l[2] - cz).toFixed(3)].join('@')).join(' '));
  for (const f of inferred) expect(Math.abs(Math.hypot(f.l[0] - cx, f.l[2] - cz) - rTracked)).toBeLessThan(0.03);
  const firstStir = a.hands.frames.findIndex((f) => f.l && Math.abs(f.l[1] - 1.15) < 0.15);
  expect(a.hands.frames.slice(firstStir).filter((f) => !f.l)).toHaveLength(0);
  // the export carries it, and the EDM record says a gesture was made
  const exp = await (await request.get(`${API}/api/projects/${project.id}/export`)).json();
  expect(exp.contributions[0].hands.frames.length).toBe(a.hands.frames.length);
  const edm = await (await request.get(`${API}/api/projects/${project.id}/export?format=edm`)).json();
  expect(edm['@graph'].find((n) => n['@id'].endsWith(a.id))['glossy:gesture']).toBe(true);
  // playback draws the ghost hands and the author's viewpoint, and takes them down when the clip ends
  await expect.poll(() => page.evaluate((id) => !!window.__glossy.markers.get(id)?.sound.buffer, a.id), { timeout: 10_000 }).toBe(true);
  await page.evaluate((id) => window.__glossy.play(id), a.id);
  await expect.poll(() => page.evaluate(() => window.__glossy.ghost.visible)).toBe(true);
  // the emulated headset never moved, so the listener stands where the author stood: the gaze is drawn, the head is not
  await expect.poll(() => page.evaluate(() => window.__glossy.viewpoint.visible)).toBe(true);
  await expect.poll(() => page.evaluate(() => window.__glossy.viewpoint.headShown)).toBe(false);
  const vp = await page.evaluate(() => ({ position: window.__glossy.viewpoint.position }));
  for (let i = 0; i < 3; i++) expect(Math.abs(vp.position[i] - a.pose[0].p[i])).toBeLessThan(0.05);
  await page.waitForTimeout(400);
  await page.screenshot({ path: 'test-results/xr-ghost-hands.png' });
  await expect.poll(() => page.evaluate(() => window.__glossy.ghost.visible), { timeout: 10_000 }).toBe(false);
  await expect.poll(() => page.evaluate(() => window.__glossy.viewpoint.visible), { timeout: 10_000 }).toBe(false);
  await expect(page.locator('#annList li .badge', { hasText: '✋' })).toHaveCount(1);

  // the session log saw it: the hands connect, the clip start by voice, per-second tracking coverage, the playback with ghost hands
  await page.evaluate(() => window.__glossy.log.flush());
  const events = await expect.poll(async () => (await request.get(`${API}/api/projects/${project.id}/events`)).json(), { timeout: 10_000 }).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'record:saved' })])).then(async () => (await request.get(`${API}/api/projects/${project.id}/events`)).json());
  expect(events.filter((e) => e.kind === 'input:connected' && e.data.kind === 'hand').length).toBeGreaterThanOrEqual(1);
  expect(events.find((e) => e.kind === 'record:start').data.source).toBe('voice');
  const savedEv = events.find((e) => e.kind === 'record:saved');
  expect(savedEv.data.hands.frames).toBe(a.hands.frames.length);
  expect(savedEv.data.hands.filled.l).toBe(a.hands.filled.l);
  const stats = events.filter((e) => e.kind === 'stats' && e.data.presenting);
  expect(stats.length).toBeGreaterThan(2);
  expect(stats.some((e) => e.data.hands.l.of > 0 && e.data.hands.l.seen > 0)).toBe(true);
  expect(events.find((e) => e.kind === 'play:start').data.hands).toBe(true);
  expect(events.find((e) => e.kind === 'play:start').data.viewpoint).toBe(true);
  const sessions = await (await request.get(`${API}/api/projects/${project.id}/sessions`)).json();
  expect(sessions).toHaveLength(1);
  expect(sessions[0].events).toBe(events.length);
});

// Meta's labels on the LEFT hand: along the finger to the tip = swipe-right (our push), to the knuckle = swipe-left (brake),
// The test speaks the labels the headset sends. Speed is the left thumb, heading the right thumb, both
// along the finger: on the right hand toward the knuckle (swipe-right) turns left, toward the tip turns right.
const L = { push: 'swipe-right', brake: 'swipe-left', turnLeft: 'swipe-right', turnRight: 'swipe-left' };
test('a thumb swiped along the index finger steps and turns the person, on the chosen hand only', async ({ page, request }) => {
  await openProject(page, request, 'xr-thumb');
  await prepareRecording(page, 'Walker');
  await page.evaluate(() => { window.__xr.primaryInputMode = 'hand'; document.querySelector('#voiceStart').checked = false; document.querySelector('#recordMode').value = 'mic'; document.querySelector('#locoMode').value = 'steps'; document.querySelector('#locoHand').value = 'both'; });   // hands, no clips during the walk (the wrist microphone, never raised), one step per swipe, left hand only
  await page.locator('#VRButton').click();
  await page.waitForFunction(() => window.__glossy.renderer.xr.isPresenting, null, { timeout: 15_000 });
  await expect.poll(() => page.evaluate(() => window.__glossy.handsPresent), { timeout: 10_000 }).toBe(true);
  const pose = () => page.evaluate(() => { const g = window.__glossy, r = g.rig; return { x: +r.position.x.toFixed(3), y: +r.position.y.toFixed(3), z: +r.position.z.toFixed(3), rot: +((r.rotation.y * 180) / Math.PI).toFixed(1) }; });
  const head = () => page.evaluate(() => { const c = window.__glossy.renderer.xr.getCamera(); const p = new (c.position.constructor)(); c.getWorldPosition(p); const d = new (c.position.constructor)(); c.getWorldDirection(d); return { x: p.x, z: p.z, dx: d.x, dz: d.z }; });
  const p0 = await pose(), h0 = await head();
  // the emulated hands report no microgestures; the page exposes the handler the poller calls
  await page.evaluate((g) => window.__glossy.microgesture('left', g), L.push);
  await page.waitForTimeout(400);
  const p1 = await pose();
  const moved = Math.hypot(p1.x - p0.x, p1.z - p0.z);
  expect(moved).toBeGreaterThan(0.9); expect(moved).toBeLessThan(1.05);                       // one metre, after the glide
  const fwd = Math.hypot(h0.dx, h0.dz);
  expect(((p1.x - p0.x) * h0.dx + (p1.z - p0.z) * h0.dz) / (moved * fwd)).toBeGreaterThan(0.99);   // along the gaze
  expect(p1.rot).toBe(p0.rot);
  // a left swipe turns left by 30°, pivoting where the head is: the head stays put
  const hBefore = await head();
  await page.evaluate((g) => window.__glossy.microgesture('right', g), L.turnLeft);
  await page.waitForTimeout(400);
  const p2 = await pose(), hAfter = await head();
  expect(p2.rot - p1.rot).toBeCloseTo(30, 0);
  expect(Math.hypot(hAfter.x - hBefore.x, hAfter.z - hBefore.z)).toBeLessThan(0.02);
  // a back swipe returns along the new gaze; the right hand does nothing while the setting says left
  await page.evaluate((g) => window.__glossy.microgesture('left', g), L.brake);
  await page.waitForTimeout(400);
  const p3 = await pose(), h3 = await head();
  const back = Math.hypot(p3.x - p2.x, p3.z - p2.z);
  expect(back).toBeGreaterThan(0.9);
  expect(((p3.x - p2.x) * h3.dx + (p3.z - p2.z) * h3.dz) / (back * Math.hypot(h3.dx, h3.dz))).toBeLessThan(-0.99);   // straight back along the turned gaze, handled inside the frame
  // locoHand limits which hand drives: with the left only, a right-thumb turn is named and ignored
  await page.evaluate(() => { const s = document.querySelector('#locoHand'); s.value = 'left'; s.dispatchEvent(new Event('change')); });
  await page.evaluate(() => window.__glossy.microgesture('right', 'swipe-left'));
  await page.waitForTimeout(400);
  expect(await pose()).toEqual(p3);
  await expect.poll(() => status(page)).toBe(t('status.thumb', { hand: STRINGS.en['status.hand.right'], intent: STRINGS.en['status.intent.turn-right'] }));
  await page.evaluate(() => { const s = document.querySelector('#locoHand'); s.value = 'both'; s.dispatchEvent(new Event('change')); });
  // scooter mode: a forward swipe is a push along the gaze that fades out; a back swipe brakes
  await page.evaluate(() => { const s = document.querySelector('#locoMode'); s.value = 'scooter'; s.dispatchEvent(new Event('change')); });
  await page.evaluate(() => { window.__xr.quaternion.set(0, 0.7426, 0, 0.6697); });   // head turned 96° left, toward the far corner with 4 m of open floor: straight ahead is the table, which stops travel (until 14 Dec 2026 this push went through it)
  await page.waitForTimeout(300);
  const c0 = await pose(), hc = await head();
  await page.evaluate((g) => window.__glossy.microgesture('left', g), L.push);
  await page.waitForTimeout(600);
  const c1 = await pose();
  await page.waitForTimeout(4000);
  const c2 = await pose();
  const went = Math.hypot(c1.x - c0.x, c1.z - c0.z), total = Math.hypot(c2.x - c0.x, c2.z - c0.z);
  expect(went).toBeGreaterThan(0.4); expect(total).toBeGreaterThan(0.9); expect(total).toBeLessThan(1.4);   // one push carries about 1.1 m and has faded within three seconds
  expect(((c1.x - c0.x) * hc.dx + (c1.z - c0.z) * hc.dz) / (went * Math.hypot(hc.dx, hc.dz))).toBeGreaterThan(0.99);   // along the gaze at the push, after the turn
  // between pushes the head does not steer: turn the emulated head 90° and the course holds
  await page.evaluate((g) => window.__glossy.microgesture('left', g), L.push);
  await page.waitForTimeout(200);
  const d0 = await pose();
  await page.evaluate(() => { window.__xr.quaternion.set(0, 0, 0, 1); });   // the head turns 96° back
  await page.waitForTimeout(600);
  const d1 = await pose();
  const drift = Math.hypot(d1.x - d0.x, d1.z - d0.z);
  expect(((d1.x - d0.x) * hc.dx + (d1.z - d0.z) * hc.dz) / (drift * Math.hypot(hc.dx, hc.dz))).toBeGreaterThan(0.99);
  await page.evaluate(() => { window.__xr.quaternion.set(0, 0, 0, 1); });
  // a brake while still moving (1.1 s after the push: past the return-stroke window, and before the push fades out at about 2.5 s)
  await page.waitForTimeout(300);
  await page.evaluate((g) => window.__glossy.microgesture('left', g), L.brake);   // brake
  await page.waitForTimeout(100);
  const c3 = await pose();
  await page.waitForTimeout(500);
  const c4 = await pose();
  expect(Math.hypot(c4.x - c3.x, c4.z - c3.z)).toBeLessThan(0.02);                                   // stopped
  // across the finger turns at once in scooter mode too; a second swipe the same way within 700 ms tops it up to 45°
  const r0 = await pose();
  await page.evaluate((g) => window.__glossy.microgesture('right', g), L.turnLeft);
  await page.waitForTimeout(900);                                                                  // one swipe: 30°
  expect((await pose()).rot - r0.rot).toBeCloseTo(30, 0);
  await page.evaluate((g) => window.__glossy.microgesture('right', g), L.turnLeft);
  await page.waitForTimeout(150);
  await page.evaluate((g) => window.__glossy.microgesture('right', g), L.turnLeft);
  await page.waitForTimeout(400);
  expect((await pose()).rot - r0.rot).toBeCloseTo(75, 0);                                         // 30 + (30 + 15): the pair makes 45°
  // the log has the gestures and the moves
  await page.evaluate(() => window.__glossy.log.flush());
  const project = (await (await request.get(`${API}/api/projects`)).json()).find((p) => p.name === 'xr-thumb');
  const events = await (await request.get(`${API}/api/projects/${project.id}/events`)).json();
  expect(events.filter((e) => e.kind === 'input:microgesture')).toHaveLength(10);
  const moves = events.filter((e) => e.kind === 'move').map((e) => [e.data.kind, e.data.by]);
  expect(moves.slice(0, 3)).toEqual([['step', 1], ['turn', 30], ['step', -1]]);
  expect(moves.slice(3).map((m) => m[0])).toEqual(['push', 'push', 'push', 'turn', 'turn', 'turn']);
  expect(moves[3][1]).toBe(1.2); expect(moves[4][1]).toBeGreaterThanOrEqual(1.2); expect(moves[5][1]).toBe(0); expect(moves.slice(6, 9).map((m) => m[1])).toEqual([30, 30, 15]);
});

// Hold mode (18 Dec 2026, the default): the thumb held on the index finger, read every frame from the joints
// (shared/thumb-hold.js). The emulated hands do not move their thumbs, so the page's dev handle puts a thumb position in
// place of a hand's joints, as the microgesture handle injects a label. Positions are metres in the index finger's frame:
// `along` from its first joint toward the tip, `across` to the side (toward the palm is -across on the right hand).
const REST_R = { along: 0.05, across: 0.02, off: 0.04 }, REST_L = { along: 0.04, across: -0.02, off: 0.04 };
const thumb = (page, side, s) => page.evaluate(([side, s]) => window.__glossy.thumbHold(side, s), [side, s]);
const rigPose = (page) => page.evaluate(() => { const r = window.__glossy.rig; return { x: r.position.x, z: r.position.z, rot: (r.rotation.y * 180) / Math.PI }; });
const gaze = (page) => page.evaluate(() => { const c = window.__glossy.renderer.xr.getCamera(); const d = new (c.position.constructor)(); c.getWorldDirection(d); const l = Math.hypot(d.x, d.z); return { dx: d.x / l, dz: d.z / l }; });
// How far the rig turned in each frame of the headset session, in degrees (right is negative), for `ms` and at least ten
// frames. Read inside the page once a frame, so the size of a step does not depend on how fast the test asks. A smooth
// turn runs at up to 45 degrees a second, and the page counts at most 0.1 s for a frame: never more than 4.5 degrees a
// frame, however slow the machine. A snap covers 30 degrees in 220 ms, fastest at its start, and then stands still.
const turnSteps = (page, ms) => page.evaluate((ms) => new Promise((done) => {
  const { rig, renderer } = window.__glossy, session = renderer.xr.getSession(), t0 = performance.now(), steps = [];
  let last = null;
  const read = () => {
    const rot = (rig.rotation.y * 180) / Math.PI;
    if (last !== null) steps.push(rot - last);
    last = rot;
    if (performance.now() - t0 >= ms && steps.length >= 10) done(steps); else session.requestAnimationFrame(read);
  };
  session.requestAnimationFrame(read);
}), ms);
async function holdEvents(page, request, name) {
  await page.evaluate(() => window.__glossy.log.flush());
  const project = (await (await request.get(`${API}/api/projects`)).json()).find((p) => p.name === name);
  return (await request.get(`${API}/api/projects/${project.id}/events`)).json();
}

test('hold mode: the right thumb held toward the tip glides along the gaze and stops on release; tucked back toward the palm it glides back', async ({ page, request }) => {
  await handsInHeadset(page, request, 'xr-hold-move', { recordMode: 'mic', locoHand: 'both' });   // hold is the default
  expect(await page.evaluate(() => document.querySelector('#locoMode').value)).toBe('hold');
  await page.evaluate(() => { window.__xr.quaternion.set(0, 0.7426, 0, 0.6697); });   // toward the far corner, with open floor ahead
  await thumb(page, 'right', REST_R);
  await page.waitForTimeout(800);                                                      // the rest is taken from 400 ms of a still thumb
  const p0 = await rigPose(page), g0 = await gaze(page);
  await thumb(page, 'right', { ...REST_R, along: 0.08 });                             // 30 mm toward the tip
  await expect.poll(() => page.evaluate(() => window.__glossy.hold.right?.cmd)).toBe('forward');
  await page.waitForTimeout(1000);
  // the head turns while the thumb is held: the glide keeps the line it began on
  await page.evaluate(() => { window.__xr.quaternion.set(0, 0, 0, 1); });
  await page.waitForTimeout(300);
  await thumb(page, 'right', REST_R);                                                  // released
  const tRel = Date.now();
  await page.waitForTimeout(400);
  const p1 = await rigPose(page);
  await page.waitForTimeout(600);
  const p2 = await rigPose(page);
  const went = Math.hypot(p1.x - p0.x, p1.z - p0.z);
  expect(went).toBeGreaterThan(0.5);                                                   // about 0.75 m/s for 1.3 s, less the ramp
  expect(((p1.x - p0.x) * g0.dx + (p1.z - p0.z) * g0.dz) / went).toBeGreaterThan(0.99);   // along the gaze when the hold began
  expect(Math.hypot(p2.x - p1.x, p2.z - p1.z)).toBeLessThan(0.01);                     // stopped within 400 ms of the release
  expect(Date.now() - tRel).toBeLessThan(2000);
  expect(p2.rot).toBeCloseTo(p0.rot, 3);
  // drawn back 30 mm and tucked 30 mm toward the palm: back, along the gaze at that moment
  const g1 = await gaze(page);
  await thumb(page, 'right', { ...REST_R, along: 0.02, across: -0.01 });
  await expect.poll(() => page.evaluate(() => window.__glossy.hold.right?.cmd)).toBe('back');
  await page.waitForTimeout(1000);
  await thumb(page, 'right', REST_R);
  await page.waitForTimeout(600);
  const p3 = await rigPose(page);
  const back = Math.hypot(p3.x - p2.x, p3.z - p2.z);
  expect(back).toBeGreaterThan(0.25);
  expect(((p3.x - p2.x) * g1.dx + (p3.z - p2.z) * g1.dz) / back).toBeLessThan(-0.99);
  // the log: each command's begin and end, and one move row per bout with its metres
  const events = await holdEvents(page, request, 'xr-hold-move');
  const edges = events.filter((e) => e.kind === 'input:hold' && e.data.edge !== 'norest').map((e) => [e.data.hand, e.data.edge, e.data.cmd]);
  expect(edges).toEqual([['right', 'begin', 'forward'], ['right', 'end', 'forward'], ['right', 'begin', 'back'], ['right', 'end', 'back']]);
  const moves = events.filter((e) => e.kind === 'move' && e.data.kind === 'hold').map((e) => e.data.by);
  expect(moves).toHaveLength(2);
  expect(moves[0]).toBeCloseTo(went, 1); expect(moves[1]).toBeCloseTo(-back, 1);
});

const setBox = (page, id, on) => page.evaluate(([id, on]) => { const c = document.querySelector('#' + id); c.checked = on; c.dispatchEvent(new Event('change')); }, [id, on]);

test('hold mode: with smooth turning and repeat off, the left thumb held toward the tip snaps one turn right per hold; with turnRepeat on, again every 600 ms', async ({ page, request }) => {
  await handsInHeadset(page, request, 'xr-hold-turn', { recordMode: 'mic', locoMode: 'hold', locoHand: 'both', holdTurn: 'along' });
  await setBox(page, 'turnSmooth', false); await setBox(page, 'turnRepeat', false);   // smooth and repeating are the defaults since 21 Dec 2026
  await thumb(page, 'left', REST_L);
  await page.waitForTimeout(800);
  const r0 = (await rigPose(page)).rot;
  const turned = async () => Math.round((await rigPose(page)).rot - r0);
  await thumb(page, 'left', { ...REST_L, along: 0.07 });                              // 30 mm toward the tip
  await expect.poll(turned, { intervals: [20] }).toBe(-30);                           // turned right: the rig's yaw falls
  await page.waitForTimeout(1500);
  expect(await turned()).toBe(-30);                                                    // held on: no second snap
  await thumb(page, 'left', REST_L);
  await expect.poll(() => page.evaluate(() => window.__glossy.hold.left?.cmd)).toBe('none');
  await thumb(page, 'left', { ...REST_L, along: 0.07 });                              // let go and held again: the next snap
  await expect.poll(turned, { intervals: [20] }).toBe(-60);
  await page.waitForTimeout(1500);
  expect(await turned()).toBe(-60);
  await thumb(page, 'left', REST_L);
  await expect.poll(() => page.evaluate(() => window.__glossy.hold.left?.cmd)).toBe('none');
  // turnRepeat restores the repeat: a snap at once and again every 600 ms while held
  await page.evaluate(() => { const c = document.querySelector('#turnRepeat'); c.checked = true; c.dispatchEvent(new Event('change')); });
  await thumb(page, 'left', { ...REST_L, along: 0.07 });
  await expect.poll(turned, { intervals: [20] }).toBe(-90);
  const t1 = Date.now();
  await expect.poll(turned, { intervals: [20] }).toBe(-120);
  const gap = Date.now() - t1;
  expect(gap).toBeGreaterThan(400); expect(gap).toBeLessThan(900);                     // the second snap 600 ms after the first
  await thumb(page, 'left', REST_L);
  await page.waitForTimeout(300);
  const r2 = (await rigPose(page)).rot;
  await page.waitForTimeout(900);
  expect((await rigPose(page)).rot).toBeCloseTo(r2, 3);                               // released: no more turns
  expect(Math.abs(Math.round(r2 - r0) % 30)).toBe(0);
  const events = await holdEvents(page, request, 'xr-hold-turn');
  expect(events.filter((e) => e.kind === 'move' && e.data.kind === 'turn').every((e) => e.data.by === -30)).toBe(true);
  expect(events.filter((e) => e.kind === 'input:hold' && e.data.edge !== 'norest').map((e) => [e.data.hand, e.data.edge, e.data.cmd])).toEqual([0, 1, 2].flatMap(() => [['left', 'begin', 'turn-right'], ['left', 'end', 'turn-right']]));
  expect(events.find((e) => e.kind === 'setting' && e.data.turnRepeat === true)).toBeTruthy();
});

test('hold mode: the tracked joints feed the reader on every frame, and the first-time hints speak of holds', async ({ page, request }) => {
  // No injected thumb here: the real path, sampleThumb then the reader, on the emulated hands' joints. Until 19 Dec 2026
  // the reader took a frame's sample only when its time equalled a second clock reading taken later in the frame, which
  // with real joints it seldom did, so a held command dropped and began again from frame to frame.
  await handsInHeadset(page, request, 'xr-hold-joints', { recordMode: 'mic', locoMode: 'hold', locoHand: 'both' });
  await page.evaluate(() => { window.__xr.hands.right.position.set(0.2, 1.3, 0.3); window.__xr.hands.left.position.set(-0.2, 1.3, 0.3); });
  await page.waitForTimeout(800);                                                      // past the page's 300 ms settle after a hand appears
  const a = await page.evaluate(() => window.__glossy.hold);
  await page.waitForTimeout(1000);
  const b = await page.evaluate(() => window.__glossy.hold);
  const frames = b.frames - a.frames;
  expect(frames).toBeGreaterThan(10);
  for (const side of ['left', 'right']) expect((b.fed[side] - a.fed[side]) / frames).toBeGreaterThan(0.9);
  await expect.poll(() => hintOf(page)).toContain(t('hint.holdTravel'));
  expect(await hintOf(page)).not.toContain(t('hint.travel'));
});

test('hold mode: the body turning under still hands is not a hand jump: three held turns snap and neither rest is taken again', async ({ page, request }) => {
  // The wrists are watched for jumps in the rig's space. In world space a snap moves a hand 0.4 m from the head by 2 to 4
  // cm a frame, which reset the readers, took the left rest at the held tip and ended the turn.
  await handsInHeadset(page, request, 'xr-hold-snap', { recordMode: 'mic', locoMode: 'hold', locoHand: 'both', holdTurn: 'along' });
  await setBox(page, 'turnSmooth', false); await setBox(page, 'turnRepeat', false);   // snaps, one per hold
  await page.evaluate(() => { window.__xr.hands.right.position.set(0.35, 1.3, 0.25); window.__xr.hands.left.position.set(-0.35, 1.3, 0.25); });
  await thumb(page, 'left', REST_L);
  await page.waitForTimeout(1200);                                                     // the right hand's rest from its own joints, the left's from the injected thumb
  const before = await page.evaluate(() => window.__glossy.hold.resets);
  const r0 = (await rigPose(page)).rot;
  // three holds, one snap each (one snap per hold since 21 Dec 2026), each glide turning the rig under the hands
  for (const n of [1, 2, 3]) {
    await thumb(page, 'left', { ...REST_L, along: 0.07 });
    await expect.poll(async () => Math.round((await rigPose(page)).rot - r0), { timeout: 8000, intervals: [20] }).toBe(-30 * n);
    expect(await page.evaluate(() => window.__glossy.hold.left?.cmd)).toBe('turn-right');
    await thumb(page, 'left', REST_L);
    await expect.poll(() => page.evaluate(() => window.__glossy.hold.left?.cmd)).toBe('none');
  }
  const after = await page.evaluate(() => window.__glossy.hold.resets);
  expect(after.right).toBe(before.right);
  expect(after.left).toBe(before.left);
  const events = await holdEvents(page, request, 'xr-hold-snap');
  expect(events.filter((e) => e.kind === 'input:hold' && e.data.hand === 'left' && e.data.edge !== 'norest').map((e) => e.data.edge)).toEqual(['begin', 'end', 'begin', 'end', 'begin', 'end']);
});

test('hold mode: the headset labels and the slide detector move nothing, and are still logged', async ({ page, request }) => {
  await handsInHeadset(page, request, 'xr-hold-labels', { recordMode: 'mic', locoMode: 'hold', locoHand: 'both', thumbSource: 'meta' });
  await page.evaluate(() => { window.__xr.quaternion.set(0, 0.7426, 0, 0.6697); });
  await page.waitForTimeout(300);
  const p0 = await rigPose(page);
  for (const [hand, g] of [['left', 'swipe-right'], ['left', 'swipe-left'], ['right', 'swipe-left'], ['right', 'swipe-right']]) {
    await page.evaluate(([hand, g]) => window.__glossy.microgesture(hand, g), [hand, g]);
    await page.waitForTimeout(250);
  }
  await page.waitForTimeout(600);
  const p1 = await rigPose(page);
  expect(Math.hypot(p1.x - p0.x, p1.z - p0.z)).toBeLessThan(0.001);
  expect(p1.rot).toBeCloseTo(p0.rot, 3);
  const events = await holdEvents(page, request, 'xr-hold-labels');
  expect(events.filter((e) => e.kind === 'input:microgesture')).toHaveLength(4);
  expect(events.filter((e) => e.kind === 'move')).toHaveLength(0);
});

test('hold mode: with holdStrafe on (off by default), the right thumb held across the finger glides sideways, square to the gaze when the hold began, and back toward the rest stops it', async ({ page, request }) => {
  await handsInHeadset(page, request, 'xr-hold-side', { recordMode: 'mic', locoMode: 'hold', locoHand: 'both' });
  expect(await page.isChecked('#holdStrafe')).toBe(false);                            // off by default
  // off: an across reading moves nothing
  await thumb(page, 'right', REST_R);
  await page.waitForTimeout(800);
  const q0 = await rigPose(page);
  await thumb(page, 'right', { ...REST_R, across: REST_R.across - 0.03 });
  await expect.poll(() => page.evaluate(() => window.__glossy.hold.strafe)).toBeGreaterThan(0.7);   // read, not used
  await page.waitForTimeout(800);
  const q1 = await rigPose(page);
  expect(Math.hypot(q1.x - q0.x, q1.z - q0.z)).toBeLessThan(0.001);
  await thumb(page, 'right', REST_R);
  await expect.poll(() => page.evaluate(() => window.__glossy.hold.strafe)).toBe(0);
  await setBox(page, 'holdStrafe', true);
  await page.evaluate(() => { window.__xr.quaternion.set(0, 0.7426, 0, 0.6697); });   // toward the far corner, with open floor around
  await thumb(page, 'right', REST_R);
  await page.waitForTimeout(800);
  const p0 = await rigPose(page), g0 = await gaze(page);
  const right = { x: -g0.dz, z: g0.dx };                                               // right of the gaze on the floor
  await thumb(page, 'right', { ...REST_R, across: REST_R.across - 0.03 });            // 30 mm toward the palm: right, amount 0.75
  await expect.poll(() => page.evaluate(() => window.__glossy.hold.strafe)).toBeGreaterThan(0.7);
  expect(await page.evaluate(() => window.__glossy.hold.right.cmd)).toBe('none');      // no forward or back
  await page.waitForTimeout(800);
  await page.evaluate(() => { window.__xr.quaternion.set(0, 0, 0, 1); });             // the head turns: the glide keeps its line
  await page.waitForTimeout(400);
  await thumb(page, 'right', REST_R);
  await page.waitForTimeout(700);
  const p1 = await rigPose(page);
  const dx = p1.x - p0.x, dz = p1.z - p0.z, went = Math.hypot(dx, dz);
  expect(went).toBeGreaterThan(0.4);                                                   // about 0.45 m/s for 1.2 s, less the ramps
  expect((dx * right.x + dz * right.z) / went).toBeGreaterThan(0.99);                  // sideways, to the right of the gaze at the start
  expect(p1.rot).toBeCloseTo(p0.rot, 3);
  await page.waitForTimeout(500);
  const p2 = await rigPose(page);
  expect(Math.hypot(p2.x - p1.x, p2.z - p1.z)).toBeLessThan(0.01);                     // stopped
  const events = await holdEvents(page, request, 'xr-hold-side');
  expect(events.filter((e) => e.kind === 'input:hold' && e.data.hand === 'right' && e.data.edge !== 'norest').map((e) => [e.data.edge, e.data.cmd])).toEqual([['begin', 'strafe-right'], ['end', 'strafe-right']]);
  expect(events.find((e) => e.kind === 'setting' && e.data.holdStrafe === true)).toBeTruthy();
  expect(await page.evaluate(() => localStorage.getItem('glossy.holdStrafe'))).toBe('1');
  const side = events.filter((e) => e.kind === 'move' && e.data.kind === 'hold-side');
  expect(side).toHaveLength(1); expect(side[0].data.by).toBeCloseTo(went, 1);
});

test('hold mode settings: the onsets (700 ms turn, 150 ms move) and smooth, repeating turns are the defaults; an onset change applies at once and is stored and logged', async ({ page, request }) => {
  await handsInHeadset(page, request, 'xr-hold-settings', { recordMode: 'mic', locoMode: 'hold', locoHand: 'both', holdTurn: 'along' });
  expect(await page.evaluate(() => [document.querySelector('#holdOnsetTurn').value, document.querySelector('#holdOnsetMove').value])).toEqual(['700', '150']);
  expect(await page.isChecked('#turnSmooth')).toBe(true);
  expect(await page.isChecked('#turnRepeat')).toBe(true);
  await thumb(page, 'left', REST_L);
  await page.waitForTimeout(800);
  // the turn onset at 2000 ms, while the page runs: a held turn begins only after it
  await page.evaluate(() => { const el = document.querySelector('#holdOnsetTurn'); el.value = '2000'; el.dispatchEvent(new Event('change')); });
  const r0 = (await rigPose(page)).rot;
  const t0 = Date.now();
  await thumb(page, 'left', { ...REST_L, along: 0.07 });
  await expect.poll(() => page.evaluate(() => window.__glossy.hold.left?.cmd), { timeout: 5000, intervals: [20] }).toBe('turn-right');
  const waited = Date.now() - t0;
  console.log(`turn began ${waited} ms into the hold with the onset at 2000 ms`);
  expect(waited).toBeGreaterThan(1900);
  const steps = await turnSteps(page, 1000);
  const r1 = (await rigPose(page)).rot;
  expect(r1 - r0).toBeLessThan(-10);                                                  // turning right
  // smooth, not in 30 degree snaps: a snap is a quick glide and then a rest until the next one
  expect(steps.filter((d) => d >= 0), `frames without a turn to the right, of ${steps.length}`).toEqual([]);
  expect(Math.max(...steps.map((d) => -d)), 'the largest turn in one frame, degrees').toBeLessThan(4.6);
  await thumb(page, 'left', REST_L);
  const events = await holdEvents(page, request, 'xr-hold-settings');
  expect(events.find((e) => e.kind === 'setting' && e.data.holdOnsetMs)?.data.holdOnsetMs).toEqual({ turn: 2000, move: 150 });
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('glossy.holdOnsetMs')))).toEqual({ turn: 2000, move: 150 });
  await page.reload();
  await page.waitForFunction(() => !!window.__glossy?.project);
  expect(await page.evaluate(() => document.querySelector('#holdOnsetTurn').value)).toBe('2000');
});

test('hold mode: a thumb resting outside the band of rests takes no rest: the bar shows a hollow dot and the log says so once', async ({ page, request }) => {
  await handsInHeadset(page, request, 'xr-hold-norest', { recordMode: 'mic', locoMode: 'hold', locoHand: 'both' });
  await page.evaluate(() => { window.__xr.hands.right.position.set(0.2, 1.3, 0.3); window.__xr.hands.left.position.set(-0.2, 1.3, 0.3); });
  const p0 = await rigPose(page);
  await thumb(page, 'right', { ...REST_R, along: 0.066 });                            // the wearer's right thumb on 21 Dec 2026
  await page.waitForTimeout(3600);
  let h = await page.evaluate(() => window.__glossy.hold);
  expect(h.rest.right).toBe(null);
  expect(h.bars.right).toMatchObject({ visible: true, hollow: true });
  await page.waitForTimeout(1500);
  let events = await holdEvents(page, request, 'xr-hold-norest');
  const norest = events.filter((e) => e.kind === 'input:hold' && e.data.edge === 'norest');
  expect(norest.filter((e) => e.data.hand === 'right').map((e) => e.data)).toEqual([{ hand: 'right', edge: 'norest', along: 0.066 }]);   // once for the episode
  expect(norest.filter((e) => e.data.hand === 'left')).toHaveLength(1);              // the emulated left hand's own thumb rests near 20 mm, outside the band too
  expect(norest.find((e) => e.data.hand === 'left').data.along).toBeLessThan(0.035);
  const p1 = await rigPose(page);
  expect(Math.hypot(p1.x - p0.x, p1.z - p0.z)).toBeLessThan(0.001);                   // nothing moved
  await thumb(page, 'right', { ...REST_R, along: 0.05 });                              // brought into the band: a rest, a filled dot
  await expect.poll(() => page.evaluate(() => window.__glossy.hold.rest.right?.along)).toBeCloseTo(0.05, 3);
  h = await page.evaluate(() => window.__glossy.hold);
  expect(h.bars.right.hollow).toBe(false);
  events = await holdEvents(page, request, 'xr-hold-norest');
  expect(events.filter((e) => e.kind === 'input:hold' && e.data.edge === 'norest' && e.data.hand === 'right')).toHaveLength(1);
});

test('hold mode: a bar is drawn beside each raised index finger, and its arrow lights with the command read', async ({ page, request }) => {
  await handsInHeadset(page, request, 'xr-hold-bar', { recordMode: 'mic', locoMode: 'hold', locoHand: 'both' });
  await page.evaluate(() => { window.__xr.hands.right.position.set(0.2, 1.3, 0.3); window.__xr.hands.left.position.set(-0.2, 1.3, 0.3); });
  await thumb(page, 'right', REST_R); await thumb(page, 'left', REST_L);
  await page.waitForTimeout(800);
  const bars = () => page.evaluate(() => window.__glossy.hold.bars);
  const prox = (side) => page.evaluate((side) => { const j = window.__glossy.xrHands[side].joints['index-finger-phalanx-proximal']; const p = j.position.clone(); j.getWorldPosition(p); return p.toArray(); }, side);
  let b = await bars();
  for (const side of ['left', 'right']) {
    expect(b[side].visible).toBe(true);
    expect(b[side].arrow).toBe('none');
    const p = await prox(side), d = Math.hypot(...b[side].position.map((v, i) => v - p[i]));
    expect(d).toBeGreaterThan(0.02); expect(d).toBeLessThan(0.06);                     // beside the finger: 3 cm along it and 2 cm out
  }
  await thumb(page, 'right', { ...REST_R, along: 0.08 });
  await expect.poll(async () => (await bars()).right.arrow).toBe('tip');
  await thumb(page, 'right', REST_R);
  await expect.poll(async () => (await bars()).right.arrow).toBe('none');
  await page.evaluate(() => { window.__xr.quaternion.set(0, 0.7426, 0, 0.6697); });   // so the back glide below meets nothing
  await thumb(page, 'left', { ...REST_L, along: 0.025 });                            // 15 mm toward the knuckle: turn left
  await expect.poll(async () => (await bars()).left.arrow).toBe('knuckle');
  await thumb(page, 'left', REST_L);
  await expect.poll(async () => (await bars()).left.arrow).toBe('none');
  // the canvas is not redrawn while nothing it shows changes
  const before = (await bars()).right.draws;
  await page.waitForTimeout(500);
  expect((await bars()).right.draws).toBe(before);
  // a hand lowered to the side has no bar
  await page.evaluate(() => { window.__xr.hands.right.position.set(0.3, 0.9, 0.4); });
  await expect.poll(async () => (await bars()).right.visible).toBe(false);
});

test('the wrist microphone: raise it to the mouth and a clip starts on what you were looking at; lower it and the clip is saved; the pinch no longer records', async ({ page, request }) => {
  const project = await openProject(page, request, 'xr-mic');
  await prepareRecording(page, 'Speaker');
  await page.evaluate(() => { window.__xr.primaryInputMode = 'hand'; document.querySelector('#recordMode').value = 'mic'; });
  await page.locator('#VRButton').click();
  await page.waitForFunction(() => window.__glossy.renderer.xr.isPresenting, null, { timeout: 15_000 });
  await expect.poll(() => page.evaluate(() => window.__glossy.handsPresent), { timeout: 10_000 }).toBe(true);
  await expect.poll(() => page.evaluate(() => window.__glossy.wristMic.group.visible)).toBe(true);
  await page.evaluate(() => { window.__xr.hands.left.position.set(-0.3, 1.0, 0.4); });   // the left hand hangs by the side to begin with
  // the fake microphone is already talking, yet nothing records: voice start stands down in this mode
  await page.waitForTimeout(1500);
  expect(await page.evaluate(() => window.__glossy.recorder.isRecording)).toBe(false);
  // a right pinch on empty space does not record either
  await page.evaluate(() => window.__xr.hands.right.updatePinchValue(1));
  await page.waitForTimeout(400);
  expect(await page.evaluate(() => window.__glossy.recorder.isRecording)).toBe(false);
  await page.evaluate(() => window.__xr.hands.right.updatePinchValue(0));
  // look at the pot, raise the left hand to the mouth
  await page.evaluate(() => { const d = window.__xr; d.position.set(0, 1.6, 0.6); const a = Math.atan2(0, 1.8), p = -0.35; d.quaternion.set(Math.sin(p / 2), 0, 0, Math.cos(p / 2)); });
  const before = await page.evaluate(() => [window.__glossy.rig.position.x, window.__glossy.rig.position.z]);
  await page.evaluate(() => { const h = window.__xr.hands.left; h.position.set(-0.03, 1.5, 0.52); });
  await expect.poll(() => status(page), { timeout: 5000 }).toMatch(/talking about pot/);
  expect(await page.evaluate(() => [window.__glossy.rig.position.x, window.__glossy.rig.position.z])).toEqual(before);   // raising the hand is not a thumb slide: nobody moved
  await expect.poll(() => page.evaluate(() => window.__glossy.recorder.isRecording)).toBe(true);
  await page.waitForTimeout(1500);
  // lower it: saved, anchored on the pot, source mic
  await page.evaluate(() => { const h = window.__xr.hands.left; h.position.set(-0.3, 1.0, 0.4); });
  await expect.poll(() => markerCount(page), { timeout: 10_000 }).toBe(1);
  await expect.poll(() => status(page), { timeout: 10_000 }).toMatch(/^saved .* on pot/);
  const [a] = await (await request.get(`${API}/api/projects/${project.id}/annotations`)).json();
  expect(a.anchor.objectId).toBe('pot');
  await page.evaluate(() => window.__glossy.log.flush());
  const events = await (await request.get(`${API}/api/projects/${project.id}/events`)).json();
  expect(events.find((e) => e.kind === 'record:start').data.source).toBe('mic');
  expect(events.filter((e) => e.kind === 'record:start')).toHaveLength(1);
});

test('with controllers, the left thumbstick glides you where you look and the right one snap-turns', async ({ page, request }) => {
  await openProject(page, request, 'xr-sticks');
  await prepareRecording(page, 'Driver');
  await page.locator('#VRButton').click();
  await page.waitForFunction(() => window.__glossy.renderer.xr.isPresenting, null, { timeout: 15_000 });
  await page.waitForTimeout(500);
  const pose = () => page.evaluate(() => { const r = window.__glossy.rig; return { x: r.position.x, z: r.position.z, rot: Math.round((r.rotation.y * 180) / Math.PI) }; });
  const p0 = await pose();
  await page.evaluate(() => window.__xr.controllers.left.updateAxes('thumbstick', 0, -1));   // pushed forward
  await page.waitForTimeout(1000);
  await page.evaluate(() => window.__xr.controllers.left.updateAxes('thumbstick', 0, 0));
  const p1 = await pose();
  const went = Math.hypot(p1.x - p0.x, p1.z - p0.z);
  expect(went).toBeGreaterThan(0.8); expect(went).toBeLessThan(1.5);                      // about 1.2 m/s for a second
  expect(p1.z - p0.z).toBeLessThan(-0.8);                                                // along the gaze, which looks down -Z at the start
  await page.evaluate(() => window.__xr.controllers.right.updateAxes('thumbstick', 1, 0));   // flick right
  await page.waitForTimeout(400);
  await page.evaluate(() => window.__xr.controllers.right.updateAxes('thumbstick', 0, 0));
  await page.waitForTimeout(300);
  const p2 = await pose();
  expect(p2.rot - p1.rot).toBe(-30);                                                       // one snap, not a spin
  await page.evaluate(() => window.__xr.controllers.right.updateAxes('thumbstick', 1, 0));
  await page.waitForTimeout(400);
  await page.evaluate(() => window.__xr.controllers.right.updateAxes('thumbstick', 0, 0));
  await page.waitForTimeout(300);
  expect((await pose()).rot - p1.rot).toBe(-60);
});

// Found on 14 Dec 2026 by agents acting as visitors in an emulated headset: "bring the microphone closer…" stayed up
// while the left hand was only held in view, nothing in the headset said how to travel, and the line after saving
// spoke of "hands tracked: gesture 5.4 s, both hands". Two more fixes of that day have no test here: text cut at the
// panel's edge is a matter of the drawn picture, and a clip with no sound needs a silent microphone, which the fake
// one in this suite is not.
test('in the headset: the panel says how to travel, "closer" shows only on the way up, and the saved line is in plain words', async ({ page, request }) => {
  await openProject(page, request, 'xr-panel-words');
  await prepareRecording(page, 'Speaker');
  await page.evaluate(() => { window.__xr.primaryInputMode = 'hand'; document.querySelector('#recordMode').value = 'mic'; });
  await page.locator('#VRButton').click();
  await page.waitForFunction(() => window.__glossy.renderer.xr.isPresenting, null, { timeout: 15_000 });
  await expect.poll(() => page.evaluate(() => window.__glossy.wristMic.group.visible), { timeout: 10_000 }).toBe(true);
  await page.evaluate(() => { const d = window.__xr; d.position.set(0, 1.6, 0.6); const p = -0.35; d.quaternion.set(Math.sin(p / 2), 0, 0, Math.cos(p / 2)); d.hands.left.position.set(-0.3, 1.0, 0.4); });
  // the hint under the status line names both things a person can do
  await expect.poll(() => page.evaluate(() => window.__glossy.xrPanel.drawn.hint)).toContain(t('hint.leaveMic'));
  expect(await page.evaluate(() => window.__glossy.xrPanel.drawn.hint)).toContain(t('hint.holdTravel'));   // hold is the default way to travel, and the hint is the one for the way in force
  // a left hand held in view, about 30 cm from the mouth and still: no request to bring the microphone closer
  await page.evaluate(() => window.__xr.hands.left.position.set(-0.2, 1.3, 0.3));
  await page.waitForTimeout(2500);
  expect(await status(page)).not.toBe(t('status.closer'));
  // held at face height, short of the mouth: the request shows and stays for as long as the hand is held there
  await page.evaluate(() => window.__xr.hands.left.position.set(-0.08, 1.5, 0.28));
  await expect.poll(() => status(page), { timeout: 5000 }).toBe(t('status.closer'));
  await page.waitForTimeout(2500);
  expect(await status(page)).toBe(t('status.closer'));
  // the headset loses the hand with the line up: the line goes
  await page.evaluate(() => { window.__xr.hands.left.connected = false; });
  await expect.poll(() => status(page), { timeout: 5000 }).not.toBe(t('status.closer'));
  await page.evaluate(() => { window.__xr.hands.left.connected = true; window.__xr.hands.left.position.set(-0.3, 1.0, 0.4); });
  await page.waitForTimeout(800);
  // raise it and speak, lower it: saved, in words a visitor can read
  await page.evaluate(() => window.__xr.hands.left.position.set(-0.03, 1.5, 0.52));
  await expect.poll(() => status(page), { timeout: 5000 }).toMatch(/talking about pot/);
  await page.waitForTimeout(1500);
  await page.evaluate(() => window.__xr.hands.left.position.set(-0.3, 1.0, 0.4));
  await expect.poll(() => status(page), { timeout: 10_000 }).toMatch(/^saved .* on pot, with your hand movements \(the chime means saved\)$/);   // the first save of the session says what the chime means
});

// Design changes of 14 Dec 2026, after agents acting as visitors in an emulated headset: a wrist-microphone note
// attaches to the thing the head rested on while the person spoke, not to what it faced when the microphone came
// up; notes left on one spot are drawn apart; and travel stops at furniture lower than the wall check.
// Three notes with the wrist microphone, each begun facing a wall and saved after the head rested on the pot.
async function potNotes(page, request) {
  const project = await openProject(page, request, 'xr-note-target');
  await prepareRecording(page, 'Speaker');
  await page.evaluate(() => { window.__xr.primaryInputMode = 'hand'; document.querySelector('#recordMode').value = 'mic'; document.querySelector('#locoMode').value = 'scooter'; document.querySelector('#locoHand').value = 'both'; });
  await page.locator('#VRButton').click();
  await page.waitForFunction(() => window.__glossy.renderer.xr.isPresenting, null, { timeout: 15_000 });
  await expect.poll(() => page.evaluate(() => window.__glossy.wristMic.group.visible), { timeout: 10_000 }).toBe(true);
  const face = (yaw, pitch) => page.evaluate(([yaw, pitch]) => { const d = window.__xr, cy = Math.cos(yaw / 2), sy = Math.sin(yaw / 2), cp = Math.cos(pitch / 2), sp = Math.sin(pitch / 2); d.position.set(0, 1.6, 0.6); d.quaternion.set(cy * sp, sy * cp, -sy * sp, cy * cp); }, [yaw, pitch]);
  const hand = (x, y, z) => page.evaluate(([x, y, z]) => window.__xr.hands.left.position.set(x, y, z), [x, y, z]);
  // facing a wall, the microphone comes up: the note starts out about the walls
  await face(Math.PI / 2, 0); await hand(-0.3, 1.0, 0.4);
  await page.waitForTimeout(600);
  await hand(-0.03, 1.5, 0.57);
  await expect.poll(() => status(page), { timeout: 5000 }).toMatch(/talking about walls/);
  // the head turns to the pot and rests there while the voice goes on: the panel names the pot, and the note is saved on it
  await face(0, -0.35);
  await expect.poll(() => status(page), { timeout: 6000 }).toMatch(/talking about pot/);
  await page.waitForTimeout(800);
  await hand(-0.3, 1.0, 0.4);
  await expect.poll(() => status(page), { timeout: 10_000 }).toMatch(/^saved .* on pot/);
  // two more notes on the pot from the same place
  for (const n of [2, 3]) {
    await page.waitForTimeout(2200);
    await hand(-0.03, 1.5, 0.52);
    await expect.poll(() => status(page), { timeout: 5000 }).toMatch(/talking about pot/);
    await page.waitForTimeout(1200);
    await hand(-0.3, 1.0, 0.4);
    await expect.poll(() => markerCount(page), { timeout: 10_000 }).toBe(n);
  }
  const notes = await listAnnotations(request, project.id);
  expect(notes.map((a) => a.anchor.objectId)).toEqual(['pot', 'pot', 'pot']);
  return { project, face };
}

test('in the headset: a note attaches to the thing the head rests on while the person speaks, notes on one spot are drawn as a bunch, and a chest stops travel', async ({ page, request }) => {
  test.setTimeout(120_000);
  const { face } = await potNotes(page, request);
  // the three were left within a few centimetres of each other; they are drawn as one bunch, apart, and each keeps its place in the record
  await expect.poll(() => page.evaluate(() => { const ms = [...window.__glossy.markers.values()]; const far = (a, b) => a.mesh.position.distanceTo(b.mesh.position); return { bunch: new Set(ms.map((m) => m.mesh.userData.bunch)).size === 1 && !!ms[0].mesh.userData.bunch, apart: Math.min(far(ms[0], ms[1]), far(ms[1], ms[2]), far(ms[0], ms[2])) > 0.015 }; }), { timeout: 5000 }).toEqual({ bunch: true, apart: true });
  // a push toward the chest, which is lower than the wall check at 1 m: the body stops short of it (its near face is at
  // x = -1.55) where it used to pass through to the wall at x = -3
  await face(Math.PI / 2, 0);
  await page.waitForTimeout(300);
  await page.evaluate(() => { window.__glossy.microgesture('left', 'swipe-right'); });
  await page.waitForTimeout(700);
  await page.evaluate(() => { window.__glossy.microgesture('left', 'swipe-right'); });
  await page.waitForTimeout(3500);
  const x = await page.evaluate(() => { const c = window.__glossy.renderer.xr.getCamera(), p = c.position.clone(); c.getWorldPosition(p); return p.x; });
  expect(x).toBeGreaterThan(-1.5);
  expect(x).toBeLessThan(-0.6);
});

// The fake microphone says "The lamp on the table is broken", and the table was within 30 degrees of the head ray.
// The notes were on the pot by the centre ray, and the table is not smaller than the pot: after transcription they
// are still on the pot.
test('in the headset: notes on the pot by the centre ray stay on it when their words name the table near it', async ({ page, request }) => {
  test.skip(!process.env.GLOSSY_TEST_SPEECH, 'needs the macOS voice on the fake microphone');
  test.setTimeout(240_000);
  const { project } = await potNotes(page, request);
  await expect.poll(async () => (await listAnnotations(request, project.id)).every((a) => a.transcription.status === 'done'), { timeout: 120_000 }).toBe(true);
  const after = await listAnnotations(request, project.id);
  expect(after.some((a) => /table/i.test(a.transcript))).toBe(true);   // a short note may hold only part of the sentence
  expect(after.map((a) => a.anchor.objectId)).toEqual(['pot', 'pot', 'pot']);
  expect(after.map((a) => a.anchor.original)).toEqual([undefined, undefined, undefined]);
  expect(after.map((a) => a.anchor.by)).toEqual([undefined, undefined, undefined]);
});

// 15 Dec 2026, emulated Quest 3 with the hand-loss rates of the worn sessions: about one raise in five started
// nothing, because the headset lost the hand before the microphone had been held at the mouth.
test('in the headset: a left hand lost on its way up to the mouth still starts the note, and a hand lost anywhere else does not', async ({ page, request }) => {
  test.setTimeout(150_000);
  await openProject(page, request, 'xr-lost-raise');
  await prepareRecording(page, 'Speaker');
  await page.evaluate(() => { window.__xr.primaryInputMode = 'hand'; document.querySelector('#recordMode').value = 'mic'; });
  await page.locator('#VRButton').click();
  await page.waitForFunction(() => window.__glossy.renderer.xr.isPresenting, null, { timeout: 15_000 });
  await expect.poll(() => page.evaluate(() => window.__glossy.wristMic.group.visible), { timeout: 10_000 }).toBe(true);
  const REST = [-0.3, 1.0, 0.4], SHORT = [-0.03, 1.5, 0.25], LOW = [-0.138, 1.3, 0.472];   // SHORT: at face height, on the way to the mouth and not yet at it. LOW: as near, below the face
  const hand = (p) => page.evaluate((p) => window.__xr.hands.left.position.set(...p), p);
  const seen = (on) => page.evaluate((on) => { window.__xr.hands.left.connected = on; }, on);
  const recording = () => page.evaluate(() => window.__glossy.recorder.isRecording);
  await page.evaluate(() => { const d = window.__xr; d.position.set(0, 1.6, 0.6); const p = -0.35; d.quaternion.set(Math.sin(p / 2), 0, 0, Math.cos(p / 2)); });
  await hand(REST); await page.waitForTimeout(800);

  // lost at rest: nothing starts
  await seen(false); await page.waitForTimeout(1200);
  expect(await recording()).toBe(false);
  await seen(true); await hand(REST); await page.waitForTimeout(800);

  // held still short of the mouth for a while, then lost: nothing starts (it was not on its way up)
  await hand(SHORT); await page.waitForTimeout(2500);
  const d = await page.evaluate(() => window.__glossy.wristMic.lastD);
  expect(d).toBeGreaterThan(0.19); expect(d).toBeLessThan(0.30);   // the position is what this test needs it to be
  expect(await recording()).toBe(false);
  await seen(false); await page.waitForTimeout(1200);
  expect(await recording()).toBe(false);
  await seen(true); await hand(REST); await page.waitForTimeout(800);

  // coming up below face height and lost there: nothing starts (a hand on its way to the headset strap, say)
  await hand(LOW);
  await expect.poll(() => page.evaluate(() => window.__glossy.wristMic.rising > 0), { timeout: 3000, intervals: [30] }).toBe(true);
  expect(await page.evaluate(() => window.__glossy.wristMic.lastD)).toBeLessThan(0.30);
  await seen(false); await page.waitForTimeout(1200);
  expect(await recording()).toBe(false);
  await seen(true); await hand(REST); await page.waitForTimeout(800);

  // coming up and lost short of the mouth: the note starts, on what the head faces
  await hand(SHORT);
  await expect.poll(() => page.evaluate(() => window.__glossy.wristMic.rising > 0), { timeout: 3000, intervals: [30] }).toBe(true);
  await seen(false);
  await expect.poll(() => status(page), { timeout: 5000 }).toMatch(/talking about pot/);
  await expect.poll(recording, { timeout: 3000 }).toBe(true);
  // the hand comes back in sight, lowered: the note ends (the test browser's microphone carries a tone, so it is kept)
  await seen(true); await hand(REST);
  await expect.poll(recording, { timeout: 10_000 }).toBe(false);

  // An ordinary raise, seen all the way to the mouth, starts a note; the hand is then lost for the rest of it. When
  // that note ends on the silence, the rise that began it does not begin a second one.
  await page.waitForTimeout(800);
  await hand(SHORT);
  await expect.poll(() => page.evaluate(() => window.__glossy.wristMic.rising > 0), { timeout: 3000, intervals: [30] }).toBe(true);
  await hand([-0.03, 1.5, 0.52]);
  await expect.poll(recording, { timeout: 5000, intervals: [30] }).toBe(true);
  await seen(false);
  await expect.poll(recording, { timeout: 45_000 }).toBe(false);   // the test browser's microphone carries a tone, so this one ends at the 30 s cap
  await page.waitForTimeout(1500);
  expect(await recording()).toBe(false);
  expect(await status(page)).not.toMatch(/talking/);
});

// Always recording (15 Dec 2026): with hands in a headset nobody does anything to record. The whole session goes to
// the server, and what is said is cut into notes at the pauses.
test('in the headset, always recording: speech becomes a note at the next pause with no gesture, silence makes none, and the whole session is stored', async ({ page, request }) => {
  test.setTimeout(120_000);
  const project = await openProject(page, request, 'xr-session');
  await prepareRecording(page, 'Speaker');
  expect(await page.evaluate(() => document.querySelector('#recordMode').value)).toBe('session');   // the default
  await page.evaluate(() => { window.__xr.primaryInputMode = 'hand'; });
  await page.locator('#VRButton').click();
  await page.waitForFunction(() => window.__glossy.renderer.xr.isPresenting, null, { timeout: 15_000 });
  await expect.poll(() => page.evaluate(() => window.__glossy.handsPresent), { timeout: 10_000 }).toBe(true);
  await page.evaluate(() => { const d = window.__xr; d.position.set(0, 1.6, 0.6); const p = -0.35; d.quaternion.set(Math.sin(p / 2), 0, 0, Math.cos(p / 2)); d.hands.left.position.set(-0.3, 1.0, 0.4); });
  // the test browser's microphone is already speaking, and it never pauses; the test makes the pauses
  const mic = (on) => page.evaluate((on) => { for (const t of window.__glossy.recorder.stream.getAudioTracks()) t.enabled = on; }, on);
  const session = () => page.evaluate(() => window.__glossy.session);

  await expect.poll(() => status(page), { timeout: 15_000 }).toMatch(/^talking…/);
  expect((await session()).speaking).toBe(true);
  await page.waitForTimeout(1500);
  await mic(false);                                            // the person stops
  await expect.poll(() => status(page), { timeout: 10_000 }).toMatch(/^saved .* on pot/);
  await expect.poll(() => markerCount(page), { timeout: 10_000 }).toBe(1);

  // silence: the page goes on listening, shows nothing about it and makes no note
  await page.waitForTimeout(6000);
  expect(await markerCount(page)).toBe(1);
  await expect.poll(session, { timeout: 5000, intervals: [100] }).toMatchObject({ listening: true, speaking: false });   // polled: for a moment at each fresh start it is not listening
  expect(await status(page)).not.toMatch(/talking|recording/);
  expect((await listAnnotations(request, project.id)).length).toBe(1);

  // the person speaks again: a second note, without anything being done
  await mic(true);
  await expect.poll(() => status(page), { timeout: 10_000 }).toMatch(/^talking…/);
  await page.waitForTimeout(1200);
  await mic(false);
  await expect.poll(() => markerCount(page), { timeout: 10_000 }).toBe(2);
  const notes = await listAnnotations(request, project.id);
  expect(notes.every((n) => n.anchor.objectId === 'pot' && n.durationMs > 2500)).toBe(true);   // the speech and the pause that ended it

  // the whole session is on the server as one part, in order, with the page's clock at its start
  await expect.poll(async () => (await (await request.get(`${API}/api/projects/${project.id}/session-audio`)).json())[0]?.pieces ?? 0, { timeout: 10_000 }).toBeGreaterThan(3);
  const [part, ...more] = await (await request.get(`${API}/api/projects/${project.id}/session-audio`)).json();
  expect(more.length).toBe(0);
  expect(part).toMatchObject({ part: 0 });
  expect(part.t0).toBeGreaterThan(0); expect(part.bytes).toBeGreaterThan(2000);
  const audio = await request.get(`${API}/api/projects/${project.id}/session-audio/${part.file}`);
  expect(audio.ok()).toBe(true);
  expect((await audio.body()).length).toBeGreaterThanOrEqual(part.bytes);
  expect((await session()).audio).toMatchObject({ on: true, failed: 0 });

  // the consent box unticked in the middle of a note: the note is ended and kept, and the session recording stops
  await mic(true);
  await expect.poll(() => status(page), { timeout: 10_000 }).toMatch(/^talking…/);
  await page.waitForTimeout(600);                              // a note long enough to be kept
  const consent = (on) => page.evaluate((on) => { const c = document.querySelector('#consent'); c.checked = on; c.dispatchEvent(new Event('change')); }, on);   // the flat page is not clickable while the headset presents
  await consent(false);
  await expect.poll(() => page.evaluate(() => window.__glossy.recorder.isRecording), { timeout: 10_000 }).toBe(false);
  await expect.poll(() => markerCount(page), { timeout: 10_000 }).toBe(3);
  await expect.poll(async () => (await session()).audio.on, { timeout: 5000 }).toBe(false);
  await page.waitForTimeout(3500);
  expect(await page.evaluate(() => window.__glossy.recorder.isRecording)).toBe(false);   // and nothing listens while it is unticked
  const piecesOff = (await (await request.get(`${API}/api/projects/${project.id}/session-audio`)).json()).reduce((n, p) => n + p.pieces, 0);
  await page.waitForTimeout(3000);
  expect((await (await request.get(`${API}/api/projects/${project.id}/session-audio`)).json()).reduce((n, p) => n + p.pieces, 0)).toBe(piecesOff);

  // ticked again: recording goes on, as a second part
  await consent(true);
  await expect.poll(() => status(page), { timeout: 10_000 }).toMatch(/^talking…/);
  await expect.poll(async () => (await (await request.get(`${API}/api/projects/${project.id}/session-audio`)).json()).length, { timeout: 10_000 }).toBe(2);

  // the headset session ends in the middle of a note: the note is ended and kept, and nothing goes on recording
  await page.waitForTimeout(600);
  await page.evaluate(() => window.__glossy.renderer.xr.getSession().end());
  await page.waitForFunction(() => !window.__glossy.renderer.xr.isPresenting, null, { timeout: 10_000 });
  await expect.poll(() => page.evaluate(() => window.__glossy.recorder.isRecording), { timeout: 10_000 }).toBe(false);
  await expect.poll(() => markerCount(page), { timeout: 10_000 }).toBe(4);
  expect((await session()).audio.on).toBe(false);
  await page.waitForTimeout(3500);
  expect(await page.evaluate(() => window.__glossy.recorder.isRecording)).toBe(false);
});

// Three cases of always recording that the test above does not reach (15 Dec 2026). Each starts the same way: a
// headset session with hands, a name and consent, the default record mode, and the head facing the pot.
async function alwaysRecording(page, request, name, query = '') {
  const project = await openProject(page, request, name, query);
  await prepareRecording(page, 'Speaker');
  expect(await page.evaluate(() => document.querySelector('#recordMode').value)).toBe('session');
  await page.evaluate(() => { window.__xr.primaryInputMode = 'hand'; });
  await page.locator('#VRButton').click();
  await page.waitForFunction(() => window.__glossy.renderer.xr.isPresenting, null, { timeout: 15_000 });
  await expect.poll(() => page.evaluate(() => window.__glossy.handsPresent), { timeout: 10_000 }).toBe(true);
  await page.evaluate(() => { const d = window.__xr; d.position.set(0, 1.6, 0.6); const p = -0.35; d.quaternion.set(Math.sin(p / 2), 0, 0, Math.cos(p / 2)); d.hands.left.position.set(-0.3, 1.0, 0.4); });
  const mic = (on) => page.evaluate((on) => { for (const t of window.__glossy.recorder.stream.getAudioTracks()) t.enabled = on; }, on);   // the test browser's microphone never pauses; a muted track is silence
  const session = () => page.evaluate(() => window.__glossy.session);
  const events = async () => { await page.evaluate(() => window.__glossy.log.flush()); return (await request.get(`${API}/api/projects/${project.id}/events`)).json(); };
  const parts = async () => (await request.get(`${API}/api/projects/${project.id}/session-audio`)).json();
  return { project, mic, session, events, parts };
}

test('in the headset, always recording: a left pinch in the air during a note does nothing: the note runs on, no message starts', async ({ page, request }) => {
  test.setTimeout(90_000);
  const { events, session } = await alwaysRecording(page, request, 'xr-session-left-pinch');
  await expect.poll(() => status(page), { timeout: 15_000 }).toMatch(/^talking…/);
  await page.waitForTimeout(1200);                             // a note long enough to be kept
  // A left pinch with its ray on nothing. In a worn session (18 Dec 2026) it ended the note and began a message nobody meant.
  await pinch(page, 'left');
  await frames(page, 30);
  expect(await listeningToMessage(page)).toBe(false);
  expect((await session()).speaking).toBe(true);               // the note runs on
  expect(await page.evaluate(() => window.__glossy.recorder.isRecording)).toBe(true);
  expect(await markerCount(page)).toBe(0);
  const ev = await events();
  expect(ev.some((e) => e.kind === 'chat:listen')).toBe(false);
  expect(ev.some((e) => e.kind === 'record:end')).toBe(false);
  // the pinch is in the log, with its hand, and what it did: nothing
  const sel = ev.filter((e) => e.kind === 'input:select').map((e) => e.data);
  expect(sel).toEqual(expect.arrayContaining([expect.objectContaining({ hand: 'left', kind: 'hand', did: 'nothing' }), expect.objectContaining({ hand: 'left', did: 'release' })]));
});

test('in the headset, always recording: a pinch on the chat panel during a note ends the note and the message records within 700 ms, while the note is saved', async ({ page, request }) => {
  test.setTimeout(90_000);
  const { project, events } = await alwaysRecording(page, request, 'xr-session-message');
  // The note's upload is held 1.5 s, as a headset's network can be (the save took 5.3 s in a worn session, 18 Dec 2026).
  // The message must not wait for it.
  await page.route(/\/api\/projects\/[^/]+\/annotations$/, async (route) => { if (route.request().method() === 'POST') await new Promise((r) => setTimeout(r, 1500)); return route.continue(); });
  await expect.poll(() => status(page), { timeout: 15_000 }).toMatch(/^talking…/);
  await page.waitForTimeout(1200);                             // a note long enough to be kept
  // a reply from the laptop shows the chat panel, and the right hand's ray goes onto it while the note runs
  expect((await reply(request, project, 'what is that')).status()).toBe(201);
  await expect.poll(() => chatShown(page)).toBe(true);
  expect(await aimAtChat(page)).toBe(true);
  await expect.poll(() => page.evaluate(() => window.__glossy.chat.panel.hot)).toBe(true);
  expect(await page.evaluate(() => window.__glossy.session.speaking)).toBe(true);
  expect(await markerCount(page)).toBe(0);
  await pinch(page, 'right');
  await expect.poll(() => listeningToMessage(page), { timeout: 10_000 }).toBe(true);
  await expect.poll(() => page.evaluate(() => window.__glossy.recorder.isRecording), { timeout: 5000 }).toBe(true);
  await expect.poll(() => markerCount(page), { timeout: 10_000 }).toBe(1);   // the note is saved, after the message began
  const ev = await events();
  const end = ev.find((e) => e.kind === 'record:end'), listen = ev.find((e) => e.kind === 'chat:listen'), saved = ev.filter((e) => e.kind === 'record:saved');
  expect(end?.data).toMatchObject({ reason: 'message', source: 'session' });
  expect(listen).toBeTruthy();
  expect(saved).toHaveLength(1);
  console.log(`message start: record:end to chat:listen ${listen.t - end.t} ms; record:end to record:saved ${saved[0].t - end.t} ms`);
  expect(listen.t - end.t).toBeLessThan(700);
  expect(ev.filter((e) => e.kind === 'input:select').map((e) => e.data)).toEqual(expect.arrayContaining([expect.objectContaining({ hand: 'right', kind: 'hand', did: 'message:begin' })]));
});

test('in the headset, always recording: the line says "talking…" while a note records, then "saved" on the object, with what the chime means the first time only', async ({ page, request }) => {
  test.setTimeout(90_000);
  const { mic } = await alwaysRecording(page, request, 'xr-session-saved-line');
  await expect.poll(() => status(page), { timeout: 15_000 }).toMatch(/^talking…/);
  // the line while the note records, every 40 ms for 1.5 s: never the object's name, which is a model's id
  const lines = await page.evaluate(async () => { const seen = new Set(); const until = performance.now() + 1500; while (performance.now() < until) { seen.add(window.__glossy.status); await new Promise((r) => setTimeout(r, 40)); } return [...seen]; });
  expect(lines.every((s) => /^talking… \d+s$/.test(s)), JSON.stringify(lines)).toBe(true);
  await mic(false);
  await expect.poll(() => status(page), { timeout: 10_000 }).toMatch(/^saved \S+ on pot(, with your hand movements)? \(the chime means saved\)$/);
  await expect.poll(() => markerCount(page), { timeout: 10_000 }).toBe(1);
  // a second note: its saved line has no hint
  await page.waitForTimeout(2500);
  await mic(true);
  await expect.poll(() => status(page), { timeout: 10_000 }).toMatch(/^talking…/);
  await page.waitForTimeout(1200);
  await mic(false);
  await expect.poll(() => status(page), { timeout: 10_000 }).toMatch(/^saved \S+ on pot(, with your hand movements)?$/);
  await expect.poll(() => markerCount(page), { timeout: 10_000 }).toBe(2);
});

test('in the headset, always recording: controllers picked up after hands take the microphone back, and the trigger records and saves', async ({ page, request }) => {
  test.setTimeout(90_000);
  const { mic, session, events } = await alwaysRecording(page, request, 'xr-session-controllers');
  await mic(false);                                            // silence: the page only listens
  await expect.poll(session, { timeout: 10_000, intervals: [100] }).toMatchObject({ listening: true, speaking: false });
  // the hands are put down and the controllers picked up
  await page.evaluate(() => { window.__xr.primaryInputMode = 'controller'; });
  await expect.poll(() => page.evaluate(() => window.__glossy.handsPresent), { timeout: 10_000 }).toBe(false);
  await mic(true);
  await page.evaluate(() => { const c = window.__xr.controllers.right; c.position.set(0.2, 1.3, 0.3); c.quaternion.set(-0.3826834, 0, 0, 0.9238795); });   // aimed down at the table
  await page.waitForTimeout(500);
  await page.evaluate(() => window.__xr.controllers.right.updateButtonValue('trigger', 1));
  await expect.poll(() => status(page), { timeout: 10_000 }).toMatch(/recording/);
  await page.waitForTimeout(1200);
  await page.evaluate(() => window.__xr.controllers.right.updateButtonValue('trigger', 0));
  await expect.poll(() => markerCount(page), { timeout: 10_000 }).toBe(1);
  const ev = await events();
  expect(ev.filter((e) => e.kind === 'record:start').map((e) => e.data.source)).toEqual(['trigger']);
  expect(ev.find((e) => e.kind === 'record:saved').data.source).toBe('trigger');
});

const SESSION_AUDIO_POST = /\/api\/projects\/[^/]+\/session-audio\/[^/?]+\?/;
test('in the headset, always recording: session audio sent during a 10 s network outage arrives afterwards in the same part, with no gap', async ({ page, request }) => {
  test.setTimeout(120_000);
  const { session, parts } = await alwaysRecording(page, request, 'xr-session-outage');
  await expect.poll(async () => (await parts())[0]?.pieces ?? 0, { timeout: 15_000 }).toBeGreaterThanOrEqual(2);
  let down = true, aborted = 0;
  await page.route(SESSION_AUDIO_POST, (route) => { if (route.request().method() === 'POST' && down) { aborted++; return route.abort('internetdisconnected'); } return route.continue(); });
  const before = (await parts())[0].pieces;
  await page.waitForTimeout(10_000);
  const during = { server: (await parts())[0].pieces, page: (await session()).audio };
  down = false;
  console.log('outage: aborted', aborted, 'server pieces before', before, 'at the end of the outage', during.server, 'page', JSON.stringify(during.page));
  expect(aborted).toBeGreaterThan(0);
  expect(during.server - before).toBeLessThanOrEqual(1);       // nothing got through, apart from a piece that was in flight
  // after the outage: the held pieces arrive, nothing is counted as failed, and sending goes on
  const sentAfter = during.page.sent;
  await expect.poll(async () => (await session()).audio.sent, { timeout: 20_000 }).toBeGreaterThan(sentAfter + 5);
  const sent1 = (await session()).audio.sent;
  await page.waitForTimeout(4500);
  const a = (await session()).audio;
  expect(a).toMatchObject({ on: true, failed: 0, part: 1 });
  expect(a.sent).toBeGreaterThan(sent1);
  // one part on the server, and its piece count covers the time since it began: pieces come about every 2 s, not exactly,
  // and the last one or two may be on their way, so the count may fall up to three short
  const list = await parts();
  expect(list).toHaveLength(1);
  const elapsed = await page.evaluate((t0) => performance.now() - t0, list[0].t0);
  console.log('part', JSON.stringify(list[0]), 'elapsed ms', Math.round(elapsed));
  expect(list[0].pieces).toBeGreaterThanOrEqual(Math.floor(elapsed / 2000) - 3);
  expect(list[0].pieces).toBeGreaterThanOrEqual(before + 5);
});

test('in the headset, always recording: a session-audio piece the server refuses is logged as lost and a second part begins', async ({ page, request }) => {
  test.setTimeout(90_000);
  const { session, parts, events } = await alwaysRecording(page, request, 'xr-session-refused');
  await expect.poll(async () => (await parts())[0]?.pieces ?? 0, { timeout: 15_000 }).toBeGreaterThanOrEqual(2);
  let refused = 0;
  await page.route(SESSION_AUDIO_POST, (route) => { if (route.request().method() === 'POST' && !refused) { refused++; return route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"refused by the test"}' }); } return route.continue(); });
  await expect.poll(async () => (await session()).audio.failed, { timeout: 10_000 }).toBeGreaterThan(0);
  await expect.poll(async () => (await events()).filter((e) => e.kind === 'session-audio:lost').length, { timeout: 10_000 }).toBe(1);
  const lost = (await events()).find((e) => e.kind === 'session-audio:lost').data;
  expect(lost).toMatchObject({ part: 0 });
  expect(lost.error).toMatch(/404/);
  await expect.poll(async () => (await parts()).length, { timeout: 10_000 }).toBe(2);
  const [, second] = await parts();
  expect(second.part).toBe(1);
  await expect.poll(async () => (await parts())[1].pieces, { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
  expect((await session()).audio.on).toBe(true);
});

// What the headset panel has drawn: xrPanel.rows is every row on the panel as { kind, l }, and xrPanel.drawn the rows of
// each kind ('question', 'held', 'status', 'sign', 'hint') joined with a space. Tests read these, not the text the
// panel was asked to draw, so a row that did not fit is not counted as shown.
const drawn = (page) => page.evaluate(() => window.__glossy.xrPanel.drawn);
const shownText = (page) => page.evaluate(() => window.__glossy.xrPanel.rows.map((r) => r.l).join(' '));

// The panel's drawn rows, sampled in the page every 40 ms for `ms` from the first moment they contain `needle`.
// Returns how long after that moment the first sample without it came (null if none did), and every text sampled.
async function panelKeeps(page, needle, ms, waitMs = 10_000) {
  return page.evaluate(async ([needle, ms, waitMs]) => {
    const text = () => window.__glossy.xrPanel.rows.map((r) => r.l).join(' '), sleep = (n) => new Promise((r) => setTimeout(r, n));
    const t0 = performance.now();
    while (!text().includes(needle)) { if (performance.now() - t0 > waitMs) return { seen: false, lostAt: null, texts: [] }; await sleep(20); }
    const from = performance.now(), texts = [];
    let lostAt = null;
    while (performance.now() - from < ms) { const s = text(); texts.push(s); if (lostAt === null && !s.includes(needle)) lostAt = Math.round(performance.now() - from); await sleep(40); }
    return { seen: true, lostAt, texts };
  }, [needle, ms, waitMs]);
}

test('in the headset, always recording: a message said with a hold time stays on the panel for that time while a note runs', async ({ page, request }) => {
  test.setTimeout(90_000);
  const { project } = await alwaysRecording(page, request, 'xr-session-held');
  await expect.poll(() => status(page), { timeout: 15_000 }).toMatch(/^talking…/);
  // a reply from the laptop, held 3 s: the running note's line is rewritten every second meanwhile, and both show.
  // Sampled for 2.7 s from when it was first seen, so a slow frame does not count against it.
  const text = 'look at the shelf next';
  expect((await request.post(`${API}/api/projects/${project.id}/control`, { data: { action: 'say', args: { text, holdMs: 3000 } } })).status()).toBe(202);
  const desk = await panelKeeps(page, text, 2700);
  expect(desk.seen).toBe(true);
  expect(desk.lostAt).toBeNull();
  expect(desk.texts.some((s) => /talking… [1-9]\d*s/.test(s))).toBe(true);   // the note went on, its line under the message
  expect(await page.evaluate(() => window.__glossy.session.speaking)).toBe(true);
  // a push into the table while the note runs: "blocked" is held for its second. The head steps to 0.2 m first so the
  // table's edge (0.85 m on, less the body's 0.35 m) is within one push of about 1.1 m.
  await page.evaluate(() => { window.__xr.position.set(0, 1.6, 0.2); const s = document.querySelector('#locoMode'); s.value = 'scooter'; s.dispatchEvent(new Event('change')); });   // the scooter: hold mode, the default, does not take swipes
  await page.waitForTimeout(300);
  await page.evaluate(() => window.__glossy.microgesture('left', 'swipe-right'));
  const blocked = await panelKeeps(page, t('status.inTheWay'), 900);
  expect(blocked.seen).toBe(true);
  expect(blocked.lostAt).toBeNull();
});

// Every change of the headset panel's drawn rows and of the status line, with the page's clock: the panel is wrapped
// where it is drawn, so no frame is missed. Each panel entry also carries the held line's start (xrPanel.held.at), the
// moment setStatus took it. read() returns { panel: [[t, text, heldAt, heldText]], status: [[t, text]] }.
const panelLog = {
  start: (page) => page.evaluate(() => {
    const g = window.__glossy, text = () => g.xrPanel.rows.map((r) => r.l).join(' ');
    const out = window.__panelLog = { panel: [[performance.now(), text(), null, null]], status: [[performance.now(), g.status]] };
    const draw = g.xrPanel.draw;
    g.xrPanel.draw = (...a) => { draw(...a); const s = text(), h = g.xrPanel.held; const last = out.panel[out.panel.length - 1]; if (s !== last[1] || (h?.at ?? null) !== last[2]) out.panel.push([performance.now(), s, h?.at ?? null, h?.text ?? null]); };
    new MutationObserver(() => out.status.push([performance.now(), g.status])).observe(g.hud.status, { childList: true, characterData: true, subtree: true });
  }),
  read: (page) => page.evaluate(() => window.__panelLog),
};
/** The panel texts drawn after `from` and before `to` (page clock), and how long after `from` the first of them was drawn. */
const panelAfter = (log, from, to) => { const after = log.panel.filter(([t]) => t > from && t < to); return { texts: after.map(([, s]) => s), firstMs: after.length ? after[0][0] - from : null }; };
/** The start of each held "saved" line, from setStatus's own clock. */
const savedHolds = (log) => [...new Set(log.panel.filter(([, , at, held]) => at && /^saved /.test(held || '')).map(([, , at]) => at))];

test('in the headset: the "saved" line stays on the panel for 2.5 s, past the hover label of the new mark and the start of the next note', async ({ page, request }) => {
  test.setTimeout(90_000);
  await openProject(page, request, 'xr-saved-stays');
  await prepareRecording(page, 'HeadsetTester');
  await page.locator('#VRButton').click();
  await page.waitForFunction(() => window.__glossy.renderer.xr.isPresenting, null, { timeout: 15_000 });
  await panelLog.start(page);
  const aimAt = (x) => page.evaluate((x) => { const c = window.__xr.controllers.right; c.position.set(x, 1.3, 0.3); c.quaternion.set(-0.3826834, 0, 0, 0.9238795); }, x);   // pitch -45°: down at the table or the floor
  const trigger = (v) => page.evaluate((v) => window.__xr.controllers.right.updateButtonValue('trigger', v), v);
  const note = async () => { await trigger(1); await expect.poll(() => status(page)).toMatch(/recording/); await page.waitForTimeout(1000); await trigger(0); };
  // The window is measured from the moment setStatus took the line (xrPanel.held.at) to 2.5 s after it. Every frame
  // drawn in it must carry the line, the first one included. How soon that first frame comes is not checked: with
  // another test run on the machine a frame has taken 500 ms.
  // the new mark sits under the controller ray: its hover label comes when the 2 s hold of "saved" on the status line ends
  await aimAt(0.2);
  await page.waitForTimeout(300);
  await note();
  await expect.poll(() => status(page), { timeout: 10_000 }).toMatch(/^saved /);
  await page.waitForTimeout(3000);
  let log = await panelLog.read(page);
  const [t1] = savedHolds(log);
  const { texts: shown1, firstMs: first1 } = panelAfter(log, t1, t1 + 2500);
  expect(first1).not.toBeNull();
  expect(shown1.every((s) => s.includes('saved ')), JSON.stringify(shown1)).toBe(true);
  expect(shown1.some((s) => / to play/.test(s)), JSON.stringify(shown1)).toBe(true);   // the hover label came, and shared the panel
  // a second note, and a third begun 200 ms after the second is saved, each aimed away from the marks: "saved" stays over the new note's line
  await aimAt(-0.8);
  await page.waitForTimeout(300);
  await note();
  await page.waitForFunction(() => /^saved /.test(window.__glossy.status), null, { timeout: 10_000, polling: 10 });
  await aimAt(1.0);
  await page.waitForTimeout(200);
  await trigger(1);
  await page.waitForTimeout(3000);
  await trigger(0);
  log = await panelLog.read(page);
  const t2 = savedHolds(log)[1];
  const { texts: shown2, firstMs: first2 } = panelAfter(log, t2, t2 + 2500);
  expect(first2).not.toBeNull();
  expect(shown2.every((s) => s.includes('saved ')), JSON.stringify(shown2)).toBe(true);
  expect(shown2.some((s) => /recording/.test(s)), JSON.stringify(shown2)).toBe(true);   // the third note's line shared the panel
});

test('in the headset: a failure replaces a held "saved" line, and a held line is forgotten when the language changes, a project opens or the session ends', async ({ page, request }) => {
  test.setTimeout(90_000);
  const project = await openProject(page, request, 'xr-held-stale');
  await prepareRecording(page, 'HeadsetTester');
  await page.locator('#VRButton').click();
  await page.waitForFunction(() => window.__glossy.renderer.xr.isPresenting, null, { timeout: 15_000 });
  const aimAt = (x) => page.evaluate((x) => { const c = window.__xr.controllers.right; c.position.set(x, 1.3, 0.3); c.quaternion.set(-0.3826834, 0, 0, 0.9238795); }, x);
  const trigger = (v) => page.evaluate((v) => window.__xr.controllers.right.updateButtonValue('trigger', v), v);
  let fail = false;
  await page.route(/\/api\/projects\/[^/]+\/annotations$/, (route) => (route.request().method() === 'POST' && fail ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"refused by the test"}' }) : route.continue()));
  // a "saved" line held 8 s (said from the laptop, so the save that fails comes well inside its time), then a save fails:
  // only the failure is on the panel
  await request.post(`${API}/api/projects/${project.id}/control`, { data: { action: 'say', args: { text: 'saved 1.0s on walls', holdMs: 8000 } } });
  await expect.poll(() => page.evaluate(() => window.__glossy.xrPanel.held?.text)).toBe('saved 1.0s on walls');
  fail = true;
  await aimAt(-0.8);
  await page.waitForTimeout(150);
  await panelLog.start(page);
  await trigger(1); await expect.poll(() => status(page)).toMatch(/recording/); await page.waitForTimeout(800); await trigger(0);
  await page.waitForFunction(() => window.__panelLog.status.some(([, s]) => /^save failed/.test(s)), null, { timeout: 10_000, polling: 20 });
  await page.waitForTimeout(500);
  const log = await panelLog.read(page);
  const failedAt = log.status.find(([, s]) => /^save failed/.test(s))[0];
  const next = log.panel.find(([t]) => t > failedAt);                       // the frame that drew the failure
  expect(next[1]).toMatch(/^save failed/);
  expect(next[1]).not.toMatch(/saved /);
  fail = false;
  // a message held 8 s, then the interface language changes: the held line goes
  expect((await request.post(`${API}/api/projects/${project.id}/control`, { data: { action: 'say', args: { text: 'held for a while', holdMs: 8000 } } })).status()).toBe(202);
  await expect.poll(() => page.evaluate(() => window.__glossy.xrPanel.held?.text)).toBe('held for a while');
  await request.patch(`${API}/api/projects/${project.id}`, { data: { uiLanguage: 'tr' } });
  await expect.poll(() => page.evaluate(() => window.__glossy.lang)).toBe('tr');
  expect(await page.evaluate(() => window.__glossy.xrPanel.held)).toBeNull();
  // and again, then another project is opened: the held line goes
  const other = await (await request.post(`${API}/api/projects`, { data: { name: 'xr-held-stale-other' } })).json();
  await request.patch(`${API}/api/projects/${other.id}`, { data: { uiLanguage: 'tr' } });   // the same language, so no language change clears the line
  await request.post(`${API}/api/projects/${other.id}/annotations`, { multipart: {   // one note, so opening it sets no held line of its own
    audio: { name: 'clip.wav', mimeType: 'audio/wav', buffer: fs.readFileSync('test/fixtures/thank-you.wav') }, x: '0', y: '1', z: '-1', author: 'Guest', consent: 'true',
  } });
  await request.post(`${API}/api/projects/${project.id}/control`, { data: { action: 'say', args: { text: 'held once more', holdMs: 8000 } } });
  await expect.poll(() => page.evaluate(() => window.__glossy.xrPanel.held?.text)).toBe('held once more');
  await request.post(`${API}/api/projects/${project.id}/control`, { data: { action: 'project', args: { id: other.id } } });
  await expect.poll(() => page.evaluate(() => window.__glossy.project?.id)).toBe(other.id);
  await expect.poll(() => markerCount(page)).toBe(1);
  expect(await page.evaluate(() => window.__glossy.xrPanel.held)).toBeNull();
  // and again, then the headset session ends: the held line goes
  await request.post(`${API}/api/projects/${other.id}/control`, { data: { action: 'say', args: { text: 'held again', holdMs: 8000 } } });
  await expect.poll(() => page.evaluate(() => window.__glossy.xrPanel.held?.text)).toBe('held again');
  await page.evaluate(() => window.__glossy.renderer.xr.getSession().end());
  await page.waitForFunction(() => !window.__glossy.renderer.xr.isPresenting, null, { timeout: 10_000 });
  expect(await page.evaluate(() => window.__glossy.xrPanel.held)).toBeNull();
});

// The panel's own rule for what goes when there is no room, drawn directly with the longest Turkish strings.
test('the headset panel: with no room, the sign, the hint and the held line go before the current status, and each tip fits the hint rows alone', async ({ page, request }) => {
  await openProject(page, request, 'xr-panel-room');
  const TR = STRINGS.tr, EN = STRINGS.en;
  const question = '1/1 · ' + 'Bu odada yazın akşam yemeklerinde kimler bir araya gelirdi ve sofrada en çok hangi yemekler bulunurdu, hatırlıyor musunuz?';
  const held = t('status.savedQuiet', { saved: t('status.savedOnWith', { dur: '12,4 sn', object: 'yemek masası' }, 'tr') }, 'tr');
  const current = t('status.near', { desc: 'Ayşe · bugün · 12,4 sn · “Burada her yaz bütün aile toplanırdı, masa bahçeye taşınırdı.”', act: TR['status.nearAct.pinch'] }, 'tr');
  const draw = (args) => page.evaluate((args) => { const p = window.__glossy.xrPanel; p.draw(...args); return { rows: p.rows, drawn: p.drawn }; }, args);
  // everything at once: no room for all of it
  const full = await draw([question, { held, current, sign: TR['status.alwaysListening'] }, TR['hint.leaveSession'], false, 0]);
  expect(full.drawn.status).toBe(current);                               // the current status, whole
  expect(full.drawn.sign).toBe('');                                       // the sign went first
  expect(full.drawn.hint).toBe('');                                       // then the hint
  expect(full.rows.filter((r) => r.kind === 'held').length).toBeLessThanOrEqual(2);
  expect(held.startsWith(full.drawn.held)).toBe(true);
  // a held line alone takes at most two rows
  const longHeld = await draw(['', { held: held + ' ' + held, current: 'x' }, '', false, 0]);
  expect(longHeld.rows.filter((r) => r.kind === 'held').length).toBe(2);
  // each tip, in each language, fits the hint rows whole, under a status line and the sign
  for (const [lang, S] of [['en', EN], ['tr', TR]]) {
    for (const tip of [S['hint.turn'], t('hint.back', { hand: S['status.hand.left'] }, lang), S['hint.play']]) {
      const r = await draw(['', { current: t('status.near', { desc: 'Ayşe · bugün · 3,1 sn', act: S['status.nearAct.pinch'] }, lang), sign: S['status.alwaysListening'] }, tip, false, 0]);
      expect(r.drawn.hint, lang).toBe(tip);
      expect(r.drawn.sign, lang).toBe(S['status.alwaysListening']);
    }
  }
});

// The level bar moves on every frame of a note. When it was part of the panel's picture, the whole picture went to the
// graphics chip about 28 times a second for as long as a note ran.
test('in the headset, always recording: while a note runs the panel is sent to the graphics chip only when its text changes, and the level bar follows the microphone', async ({ page, request }) => {
  await alwaysRecording(page, request, 'xr-panel-uploads');
  await expect.poll(() => status(page), { timeout: 15_000 }).toMatch(/^talking…/);
  const seen = await page.evaluate(() => new Promise((done) => {
    const g = window.__glossy, p = g.xrPanel, gl = g.renderer.getContext(), picture = p.mesh.material.map.image, out = { uploads: 0, texts: 0, bars: [], levels: [], frames: 0 };
    for (const k of ['texImage2D', 'texSubImage2D']) { const f = gl[k]; gl[k] = function (...a) { if (a.includes(picture)) out.uploads++; return f.apply(this, a); }; }
    const text = () => p.rows.map((r) => r.l).join('\n'), draw = p.draw, t0 = performance.now();
    let last = text();
    p.draw = (...a) => {                                       // the page calls this once a frame
      draw(...a);
      if (text() !== last) { last = text(); out.texts++; }
      out.frames++; out.levels.push(Math.min(1, a[4])); out.bars.push(p.bar.visible ? p.bar.scale.x : 0);
      if (performance.now() - t0 < 3000) return;
      p.draw = draw;
      // where the bar is on the picture, and what the picture holds there and just outside its left end
      const m = 0.5 / picture.width, x = p.bar.position.x / m + picture.width / 2, y = picture.height / 2 - p.bar.position.y / m, px = (x) => [...picture.getContext('2d').getImageData(Math.round(x), Math.round(y), 1, 1).data];
      p.bar.geometry.computeBoundingBox(); const b = p.bar.geometry.boundingBox;
      done({ ...out, left: x + b.min.x / m, right: x + b.max.x / m, inside: px(x + 3), outside: px(x - 3) });
    };
  }));
  expect(seen.frames).toBeGreaterThan(20);
  expect(seen.texts).toBeGreaterThanOrEqual(2);                // the seconds count up
  expect(seen.uploads).toBeGreaterThanOrEqual(seen.texts - 1);   // the text is still sent (the last one may be on its way)
  expect(seen.uploads).toBeLessThanOrEqual(seen.texts + 1);
  expect(seen.bars).toEqual(seen.levels);                      // the level the page measured, on the same frame
  expect(new Set(seen.bars.map((b) => b.toFixed(2))).size).toBeGreaterThan(10);   // and it moved
  expect(seen.left).toBeCloseTo(40, 1); expect(seen.right).toBeCloseTo(1024 - 40, 1);   // a full level fills the track from end to end
  expect(seen.inside[0]).toBeGreaterThan(seen.outside[0]);     // and the track is drawn behind it
  // no note, no bar
  await page.evaluate(() => { for (const t of window.__glossy.recorder.stream.getAudioTracks()) t.enabled = false; });
  await expect.poll(() => page.evaluate(() => window.__glossy.recorder.isRecording && window.__glossy.session.speaking), { timeout: 15_000 }).toBeFalsy();
  await expect.poll(() => page.evaluate(() => window.__glossy.xrPanel.bar.visible)).toBe(false);
  // nor in a room that is not silent, where the page goes on measuring a level while it only listens
  expect(await page.evaluate(() => { const p = window.__glossy.xrPanel; return [false, true].map((recording) => { p.draw('', { current: 'x' }, '', recording, 0.5); return p.bar.visible; }); })).toEqual([false, true]);
});

// Three hints, each shown when it is useful and gone once the visitor has done the thing (15 Dec 2026). A tip is shown
// alone in the hint rows.
async function handsInHeadset(page, request, name, settings) {
  await openProject(page, request, name);
  await prepareRecording(page, 'Walker');
  await page.evaluate((settings) => { window.__xr.primaryInputMode = 'hand'; for (const [id, value] of Object.entries(settings)) document.querySelector('#' + id).value = value; }, settings);
  await page.locator('#VRButton').click();
  await page.waitForFunction(() => window.__glossy.renderer.xr.isPresenting, null, { timeout: 15_000 });
  await expect.poll(() => page.evaluate(() => window.__glossy.handsPresent), { timeout: 10_000 }).toBe(true);
}
const hintOf = async (page) => (await drawn(page)).hint;

test('in the headset: the hint for turning shows once the visitor has travelled, and goes after the first turn', async ({ page, request }) => {
  await handsInHeadset(page, request, 'xr-hint-turn', { recordMode: 'mic', locoMode: 'scooter', locoHand: 'both', thumbSource: 'meta' });   // the wrist microphone, never raised: no notes
  await page.evaluate(() => { window.__xr.quaternion.set(0, 0.7426, 0, 0.6697); });   // toward the far corner, with open floor ahead
  await expect.poll(() => hintOf(page)).toContain(t('hint.travel'));
  expect(await hintOf(page)).not.toContain(t('hint.turn'));
  await page.evaluate(() => window.__glossy.microgesture('left', 'swipe-right'));   // a push
  await expect.poll(() => hintOf(page)).toBe(t('hint.turn'));                      // alone
  await page.waitForTimeout(1000);
  await page.evaluate(() => window.__glossy.microgesture('right', 'swipe-right'));   // a turn to the left
  await expect.poll(() => hintOf(page)).not.toContain(t('hint.turn'));
  await page.waitForTimeout(1500);
  expect(await hintOf(page)).not.toContain(t('hint.turn'));
});

test('in the headset: the hint for going back shows when travel forward is first blocked, and goes after the first move back', async ({ page, request }) => {
  await handsInHeadset(page, request, 'xr-hint-back', { recordMode: 'mic', locoMode: 'scooter', locoHand: 'both' });
  const back = t('hint.back', { hand: STRINGS.en['status.hand.left'] });
  await expect.poll(() => hintOf(page)).toContain(t('hint.travel'));
  expect(await hintOf(page)).not.toContain(back);
  await page.evaluate(() => { window.__xr.position.set(0, 1.6, 0); });              // a metre from the table's edge: within one push (about 1.1 m)
  await page.waitForTimeout(300);
  await page.evaluate(() => window.__glossy.microgesture('left', 'swipe-right'));   // a push straight at the table
  await expect.poll(async () => (await drawn(page)).held + ' ' + (await drawn(page)).status).toContain(t('status.inTheWay'));
  await expect.poll(() => hintOf(page)).toBe(back);                                 // alone
  await page.waitForTimeout(1200);                                                  // past the time in which a brake is read as the push's return stroke
  const z0 = await page.evaluate(() => window.__glossy.rig.position.z);
  await page.evaluate(() => window.__glossy.microgesture('left', 'swipe-left'));    // a brake at rest backs up: a short step, not a reverse push
  await expect.poll(() => hintOf(page)).not.toContain(back);
  await expect.poll(() => page.evaluate(() => window.__glossy.rig.position.z)).toBeGreaterThan(z0 + 0.4);
  await page.waitForTimeout(1500);
  expect(await page.evaluate(() => window.__glossy.rig.position.z)).toBeLessThan(z0 + 0.6);   // and no farther: half a metre, then still
  expect(await hintOf(page)).not.toContain(back);
});

test('in the headset: a step back that is blocked does not show the hint for going back', async ({ page, request }) => {
  await handsInHeadset(page, request, 'xr-hint-back-blocked', { recordMode: 'pinch', locoMode: 'steps', locoHand: 'both' });
  await page.evaluate(() => { window.__xr.quaternion.set(0, 1, 0, 0); });          // turned round, the table behind
  await page.waitForTimeout(300);
  await page.evaluate(() => { window.__xr.position.set(0, 1.6, -0.7); });         // with the table right behind
  await page.waitForTimeout(300);
  await page.evaluate(() => window.__glossy.microgesture('left', 'swipe-left'));    // a step back, into the table
  await expect.poll(() => status(page)).toBe(t('status.inTheWay'));
  await page.waitForTimeout(500);
  expect(await hintOf(page)).not.toContain(t('hint.back', { hand: STRINGS.en['status.hand.left'] }));
});

test('in the headset, always recording: the hint for playing shows near a saved note, and goes after the first note played with a pinch', async ({ page, request }) => {
  test.setTimeout(90_000);
  const { mic } = await alwaysRecording(page, request, 'xr-hint-play');
  expect(await hintOf(page)).not.toContain(t('hint.play'));
  await expect.poll(() => status(page), { timeout: 15_000 }).toMatch(/^talking…/);
  expect(await hintOf(page)).not.toContain(t('hint.play'));
  await page.waitForTimeout(1200);
  await mic(false);
  await expect.poll(() => markerCount(page), { timeout: 10_000 }).toBe(1);
  // the note is out of reach from here; the head goes up to it, 70 cm away
  await page.waitForTimeout(1000);
  expect(await hintOf(page)).not.toContain(t('hint.play'));
  await page.evaluate(() => { const g = window.__glossy, [m] = g.markers.values(), at = m.mesh.getWorldPosition(m.mesh.position.clone()); window.__xr.position.set(at.x, at.y + 0.4, at.z + 0.55); });
  await expect.poll(() => hintOf(page), { timeout: 10_000 }).toBe(t('hint.play'));   // alone: the travel hint waits
  // the right hand points at the note from 35 cm and pinches
  const id = await page.evaluate(() => {
    const g = window.__glossy, [m] = g.markers.values(), V = g.camera.position.constructor, M = g.camera.matrix.constructor, Q = g.camera.quaternion.constructor;
    const at = m.mesh.getWorldPosition(new V()), from = at.clone().add(new V(0.05, 0.15, 0.3));
    const q = new Q().setFromRotationMatrix(new M().lookAt(from, at, new V(0, 1, 0)));
    const h = window.__xr.hands.right; h.position.set(from.x, from.y, from.z); h.quaternion.set(q.x, q.y, q.z, q.w);
    return m.record.id;
  });
  await page.waitForTimeout(500);
  await page.evaluate(() => window.__xr.hands.right.updatePinchValue(1));
  await page.waitForTimeout(200);
  await page.evaluate(() => window.__xr.hands.right.updatePinchValue(0));
  await expect.poll(() => page.evaluate(() => window.__glossy.playingId), { timeout: 5000 }).toBe(id);
  await expect.poll(() => hintOf(page)).not.toContain(t('hint.play'));
  await page.waitForTimeout(1500);
  expect(await hintOf(page)).not.toContain(t('hint.play'));
});

test('in the headset, always recording: a pinch on a note whose sound has not loaded does not count as playing it', async ({ page, request }) => {
  test.setTimeout(90_000);
  const { mic } = await alwaysRecording(page, request, 'xr-hint-play-loading');
  await expect.poll(() => status(page), { timeout: 15_000 }).toMatch(/^talking…/);
  await page.waitForTimeout(1200);
  await mic(false);
  await expect.poll(() => markerCount(page), { timeout: 10_000 }).toBe(1);
  const id = await page.evaluate(async () => {
    const g = window.__glossy, [m] = g.markers.values(), V = g.camera.position.constructor, M = g.camera.matrix.constructor, Q = g.camera.quaternion.constructor;
    while (!m.sound.buffer) await new Promise((r) => setTimeout(r, 20));
    m.sound.buffer = null;                                     // as a note whose sound is still on its way (after its own load, which would set it again)
    const at = m.mesh.getWorldPosition(new V()), from = at.clone().add(new V(0.05, 0.15, 0.3));
    window.__xr.position.set(at.x, at.y + 0.4, at.z + 0.55);
    const q = new Q().setFromRotationMatrix(new M().lookAt(from, at, new V(0, 1, 0)));
    const h = window.__xr.hands.right; h.position.set(from.x, from.y, from.z); h.quaternion.set(q.x, q.y, q.z, q.w);
    return m.record.id;
  });
  await expect.poll(() => hintOf(page), { timeout: 10_000 }).toBe(t('hint.play'));
  await page.evaluate(() => window.__xr.hands.right.updatePinchValue(1));
  await page.waitForTimeout(200);
  await page.evaluate(() => window.__xr.hands.right.updatePinchValue(0));
  await expect.poll(async () => (await drawn(page)).held + ' ' + (await drawn(page)).status).toContain(t('status.audioLoading'));
  expect(await page.evaluate(() => window.__glossy.playingId)).not.toBe(id);
  await page.waitForTimeout(500);
  expect(await hintOf(page)).toBe(t('hint.play'));
});

// Playing notes in the headset (15 Dec 2026). Each test starts with one saved note whose sound has loaded, the
// microphone muted, and both hands pointing up at nothing. `place` puts the head at an offset from the note, level and
// turned by `yawDeg`; `aim` points one hand's ray at the note from an offset; `away` points a hand up again.
async function savedNote(page, request, name) {
  const { project, mic, events } = await alwaysRecording(page, request, name);
  await expect.poll(() => status(page), { timeout: 15_000 }).toMatch(/^talking…/);
  await page.waitForTimeout(1200);
  await mic(false);
  await expect.poll(() => markerCount(page), { timeout: 10_000 }).toBe(1);
  const id = await page.evaluate(async () => { const [m] = window.__glossy.markers.values(); while (!m.sound.buffer) await new Promise((r) => setTimeout(r, 20)); return m.record.id; });
  await away(page, 'left'); await away(page, 'right');
  return { project, id, events, mic };
}
const away = (page, side) => page.evaluate((side) => { const h = window.__xr.hands[side], a = Math.PI / 4; h.position.set(side === 'left' ? -0.3 : 0.3, 1.0, 0.4); h.quaternion.set(Math.sin(a), 0, 0, Math.cos(a)); }, side);   // pitched up 90°
const place = (page, offset, yawDeg = 0) => page.evaluate(([offset, yawDeg]) => {
  const g = window.__glossy, [m] = g.markers.values(), at = m.mesh.getWorldPosition(m.mesh.position.clone()), a = (yawDeg * Math.PI) / 360;
  window.__xr.position.set(at.x + offset[0], at.y + offset[1], at.z + offset[2]); window.__xr.quaternion.set(0, Math.sin(a), 0, Math.cos(a));
}, [offset, yawDeg]);
const aim = (page, side, offset) => page.evaluate(([side, offset]) => {
  const g = window.__glossy, [m] = g.markers.values(), V = g.camera.position.constructor, M = g.camera.matrix.constructor, Q = g.camera.quaternion.constructor;
  const at = m.mesh.getWorldPosition(new V()), from = at.clone().add(new V(...offset));
  const q = new Q().setFromRotationMatrix(new M().lookAt(from, at, new V(0, 1, 0)));
  const h = window.__xr.hands[side]; h.position.set(from.x, from.y, from.z); h.quaternion.set(q.x, q.y, q.z, q.w);
}, [side, offset]);
// The right hand 30 cm below and 25 cm in front of the head, its ray on the middle of the sign row of the status panel.
// The right hand 30 cm below and 25 cm in front of the head, its ray on the middle of the chat panel.
const aimAtChat = (page) => page.evaluate(() => {
  const g = window.__glossy, mesh = g.chat.panel.mesh; if (!mesh.visible) return false;
  const V = g.camera.position.constructor, M = g.camera.matrix.constructor, Q = g.camera.quaternion.constructor;
  mesh.updateWorldMatrix(true, false);
  const at = mesh.localToWorld(new V(0, 0, 0)), from = g.camera.getWorldPosition(new V()).add(new V(0.12, -0.3, -0.25));
  const q = new Q().setFromRotationMatrix(new M().lookAt(from, at, new V(0, 1, 0)));
  const h = window.__xr.hands.right; h.position.set(from.x, from.y, from.z); h.quaternion.set(q.x, q.y, q.z, q.w);
  return true;
});
const aimAtSign = (page) => page.evaluate(() => {
  const g = window.__glossy, p = g.xrPanel, row = p.signTarget; if (!row) return false;
  const V = g.camera.position.constructor, M = g.camera.matrix.constructor, Q = g.camera.quaternion.constructor;
  p.mesh.updateWorldMatrix(true, false);
  const at = p.mesh.localToWorld(new V(0, (0.5 - (row.top + row.bottom) / 2 / p.height) * 0.1875, 0));
  const from = g.camera.getWorldPosition(new V()).add(new V(0.12, -0.3, -0.25));
  const q = new Q().setFromRotationMatrix(new M().lookAt(from, at, new V(0, 1, 0)));
  const h = window.__xr.hands.right; h.position.set(from.x, from.y, from.z); h.quaternion.set(q.x, q.y, q.z, q.w);
  return true;
});
// The emulator reads the pinch once a frame, so a release and the next pinch within one frame are no release at all: the
// page saw one long pinch and the second pinch did nothing (17 Dec 2026: two runs in four of the pinch control test under
// Metal, where the next pinch followed the release by 15 ms). A pinch ends only after two frames have shown the release.
const pinch = async (page, side) => {
  await page.evaluate((side) => window.__xr.hands[side].updatePinchValue(1), side);
  await page.waitForTimeout(200);
  await page.evaluate((side) => { window.__xr.hands[side].updatePinchValue(0); const s = window.__glossy.renderer.xr.getSession(); return s && new Promise((r) => s.requestAnimationFrame(() => s.requestAnimationFrame(r))); }, side);
};
const chatShown = (page) => page.evaluate(() => window.__glossy.chat.panel.mesh.visible);
const listeningToMessage = (page) => page.evaluate(() => window.__glossy.chat.listening);
const playingNow = (page) => page.evaluate(() => window.__glossy.playingId);
const playLabel = /— pinch to play$/;                          // the hover label (status.hoverPlay); the near label ends "point and pinch to play"
const unreadSign = (n) => t(n === 1 ? 'status.chatUnread.one' : 'status.chatUnread.other', { n });
const signRow = (page) => page.evaluate(() => window.__glossy.xrPanel.rows.find((r) => r.kind === 'sign') || null);
const reply = (request, project, text) => request.post(`${API}/api/projects/${project.id}/chat`, { data: { text } });
// Waits until the page's frame loop has run `n` more frames, so a check that something did not happen comes after it could have.
const frames = async (page, n = 30) => { const f0 = await page.evaluate(() => window.__glossy.frames); await page.waitForFunction(([f0, n]) => window.__glossy.frames >= f0 + n, [f0, n], { timeout: 15_000 }); };
// What the page's own pick (aimMarker, the hover label's pick) finds on the ray of the hand on `side`.
const pickOf = (page, side) => page.evaluate((side) => { const g = window.__glossy; for (let i = 0; i < 2; i++) { const c = g.renderer.xr.getController(i); if (c.userData.handedness === side) return g.aimMarker(c); } return undefined; }, side);
// Waits in the page until the chat panel hides; returns how long it had been shown and for how long it was meant to be.
const untilChatHides = (page) => page.evaluate(async () => { const p = window.__glossy.chat.panel; while (p.mesh.visible) await new Promise((r) => setTimeout(r, 20)); return { elapsed: performance.now() - p.shownAt, showMs: p.showMs }; });
const rayCrossesChat = (page) => page.evaluate(() => {
  const g = window.__glossy, r = g.handRay('right'), mesh = g.chat.panel.mesh, V = g.camera.position.constructor;
  mesh.updateWorldMatrix(true, false);
  const o = mesh.worldToLocal(new V(r[0], r[1], r[2])), d = mesh.worldToLocal(new V(r[0] + r[3], r[1] + r[4], r[2] + r[5])).sub(o), s = -o.z / d.z;
  return s > 0 && Math.abs(o.x + d.x * s) < 0.25 && Math.abs(o.y + d.y * s) < 0.175;   // the panel is 0.5 by 0.35 m
});

test('in the headset: with a reply on the chat panel, a right pinch whose ray crosses the panel onto a note plays the note; the panel hides after its time, and a left pinch in the air does not start a message', async ({ page, request }) => {
  test.setTimeout(120_000);
  const { project, id, events } = await savedNote(page, request, 'xr-chat-over-note');
  expect(await chatShown(page)).toBe(false);                   // no message yet
  // the head 1 m in front of the note, level; the right hand low and to the right, its ray on the note
  await place(page, [0, 0, 1.0]);
  await aim(page, 'right', [0.1, -0.2, 0.7]);
  await expect.poll(async () => (await drawn(page)).status).toMatch(playLabel);
  // a reply from the laptop: the panel shows, and the ray crosses it on its way to the note
  expect((await reply(request, project, 'look at the pot')).status()).toBe(201);
  await expect.poll(() => chatShown(page)).toBe(true);
  expect(await rayCrossesChat(page)).toBe(true);
  await expect.poll(() => page.evaluate(() => window.__glossy.chat.panel.hot)).toBe(true);
  await pinch(page, 'right');
  await expect.poll(() => playingNow(page), { timeout: 5000 }).toBe(id);
  expect(await listeningToMessage(page)).toBe(false);
  expect((await events()).some((e) => e.kind === 'chat:listen')).toBe(false);
  // the panel hides once its time has passed, not before, and stays hidden
  const hide = await untilChatHides(page);
  expect(hide.showMs).toBe(8000);                                // four words: the shortest time
  expect(Number.isFinite(hide.elapsed)).toBe(true);
  expect(hide.elapsed).toBeGreaterThanOrEqual(hide.showMs);
  await frames(page);
  expect(await chatShown(page)).toBe(false);
  // a left pinch in the air, with the panel hidden, starts nothing (until 18 Dec 2026 it began a message anywhere)
  await pinch(page, 'left');
  await frames(page);
  expect(await listeningToMessage(page)).toBe(false);
  expect(await chatShown(page)).toBe(false);
  expect((await events()).some((e) => e.kind === 'chat:listen')).toBe(false);
});

test('in the headset: while a message records, a right pinch on the chat panel sends it, even with a note under the ray, and no note plays into it', async ({ page, request }) => {
  test.setTimeout(120_000);
  const { id, events, mic } = await savedNote(page, request, 'xr-chat-send');
  await place(page, [0, 0, 1.0]);
  await aim(page, 'right', [0.1, -0.2, 0.7]);
  await expect.poll(async () => (await drawn(page)).status).toMatch(playLabel);
  await page.evaluate(() => window.__glossy.chat.begin());       // a message begun from the page: the panel is hidden, and a pinch in the air no longer begins one
  await expect.poll(() => listeningToMessage(page), { timeout: 10_000 }).toBe(true);
  await mic(true);                                               // speech, so the message does not end at a pause before the pinch
  await expect.poll(() => chatShown(page)).toBe(true);
  expect(await rayCrossesChat(page)).toBe(true);
  expect(await pickOf(page, 'right')).toBe(id);                  // the ray is on the note behind the panel, now
  // a note asked to play while the message records does not start
  await page.evaluate((id) => window.__glossy.play(id), id);
  await frames(page, 5);
  expect(await playingNow(page)).toBeNull();
  expect(await listeningToMessage(page)).toBe(true);
  // a message under 300 ms is too short to send; at 90 frames a second the steps above take less than that (17 Dec 2026, under Metal)
  await page.waitForFunction(() => { const r = window.__glossy.recorder; return r.isRecording && performance.now() - r.startedAt > 400; });
  await pinch(page, 'right');
  await expect.poll(() => listeningToMessage(page), { timeout: 5000 }).toBe(false);
  await expect.poll(async () => (await events()).some((e) => e.kind === 'chat:sent'), { timeout: 15_000 }).toBe(true);
  expect((await events()).find((e) => e.kind === 'chat:sent').data.ms).toBeGreaterThanOrEqual(300);
  expect(await playingNow(page)).toBeNull();
  expect((await events()).some((e) => e.kind === 'play:start')).toBe(false);
});

test('in the headset: a long reply stays longer; once it hides a sign says so, aiming at the sign and pinching opens the panel again, and a pinch at nothing does not', async ({ page, request }) => {
  test.setTimeout(120_000);
  const { project, events } = await savedNote(page, request, 'xr-chat-sign');
  await place(page, [0, 0.3, 1.5]);                               // out of reach of the note: no near label
  const words = Array.from({ length: 30 }, (_, i) => 'word' + i).join(' ');
  expect((await reply(request, project, words)).status()).toBe(201);
  await expect.poll(() => chatShown(page)).toBe(true);
  expect((await drawn(page)).sign).not.toBe(unreadSign(1));       // no sign while the panel shows
  const hide = await untilChatHides(page);
  expect(hide.showMs).toBe(30 * 350);                            // 350 ms a word, longer than 8 s
  expect(Number.isFinite(hide.elapsed)).toBe(true);
  expect(hide.elapsed).toBeGreaterThanOrEqual(hide.showMs);
  await expect.poll(async () => (await drawn(page)).sign).toBe(unreadSign(1));
  // a right pinch at nothing does not open it
  await pinch(page, 'right');
  await frames(page);
  expect(await chatShown(page)).toBe(false);
  expect((await drawn(page)).sign).toBe(unreadSign(1));
  // the ray on the sign: drawn brighter; the pinch opens the panel and the sign goes
  expect(await aimAtSign(page)).toBe(true);
  await expect.poll(() => signRow(page)).toMatchObject({ l: unreadSign(1), target: true, hot: true });
  await pinch(page, 'right');
  await expect.poll(() => chatShown(page)).toBe(true);
  await expect.poll(async () => (await drawn(page)).sign).not.toBe(unreadSign(1));
  expect(await listeningToMessage(page)).toBe(false);             // that pinch did nothing else
  expect((await events()).some((e) => e.kind === 'chat:listen' || e.kind === 'play:start')).toBe(false);
  const again = await untilChatHides(page);
  expect(Number.isFinite(again.elapsed)).toBe(true);
  expect(again.elapsed).toBeGreaterThanOrEqual(30 * 350);
  expect((await drawn(page)).sign).not.toBe(unreadSign(1));       // read: no sign
});

test('in the headset: a reply that comes while a note plays does not show the chat panel; the sign shows it is there', async ({ page, request }) => {
  test.setTimeout(90_000);
  const { project, id } = await savedNote(page, request, 'xr-chat-during-play');
  // the panel has never been shown: its show time must not read as "just now" while the page clock is young (it did, as 0, under Metal)
  expect(await page.evaluate(() => window.__glossy.chat.panel.shownAt === -Infinity)).toBe(true);
  await place(page, [0, 0.3, 1.5]);
  await page.evaluate((id) => window.__glossy.play(id), id);
  await expect.poll(async () => (await drawn(page)).status).toMatch(/^▶ /);
  expect((await reply(request, project, 'look at the pot')).status()).toBe(201);
  await expect.poll(() => page.evaluate(() => window.__glossy.chat.messages.length)).toBe(1);
  await frames(page);
  expect(await playingNow(page)).toBe(id);
  expect(await chatShown(page)).toBe(false);
  const d = await drawn(page);
  expect(d.sign).toBe(unreadSign(1));
  expect(d.status).toMatch(/^▶ /);                                // the note's line stays
});

test('the headset panel: with no room, the unread-message sign is still drawn, and the hint goes first', async ({ page, request }) => {
  await openProject(page, request, 'xr-panel-sign');
  const question = '1/1 · ' + 'Bu odada yazın akşam yemeklerinde kimler bir araya gelirdi ve sofrada en çok hangi yemekler bulunurdu, hatırlıyor musunuz?';
  const held = t('status.savedQuiet', { saved: t('status.savedOnWith', { dur: '12,4 sn', object: 'yemek masası' }, 'tr') }, 'tr');
  const current = t('status.near', { desc: 'Ayşe · bugün · 12,4 sn · “Burada her yaz bütün aile toplanırdı, masa bahçeye taşınırdı.”', act: STRINGS.tr['status.nearAct.pinch'] }, 'tr');
  const sign = t('status.chatUnread.one', { n: 1 }, 'tr');
  const full = await page.evaluate((args) => { const p = window.__glossy.xrPanel; p.draw(...args); return { drawn: p.drawn, target: p.signTarget }; }, [question, { held, current, sign, signKeep: true }, STRINGS.tr['hint.leaveSession'], false, 0]);
  expect(full.drawn.status).toBe(current);
  expect(full.drawn.sign).toBe(sign);
  expect(full.drawn.hint).toBe('');
  expect(full.target).not.toBeNull();
});

// The pinch's pick when the ray leaves the note in the same frame as the pinch (17 Dec 2026: in the emulated headset two of
// six replays of one real pinch missed this way). The hover pass, which writes the ray's memory, runs after the select in
// a frame, so the memory still has the ray on the note while the pinch reads it off: a note the ray held for a quarter
// second is the pinch's. The ray is moved and the pick read in one script, with no frame between.
test('in the headset with hands: a pinch takes the note the ray held when the ray leaves it in the same frame', async ({ page, request }) => {
  const { id } = await savedNote(page, request, 'xr-pinch-same-frame');
  await place(page, [0.2, 0.3, 1.5]);
  await page.evaluate((id) => {
    const g = window.__glossy, m = g.markers.get(id), V = g.camera.position.constructor, M = g.camera.matrix.constructor, Q = g.camera.quaternion.constructor;
    const p = m.mesh.getWorldPosition(new V()), from = p.clone().add(new V(0.1, 0.25, 1.0));
    const q = new Q().setFromRotationMatrix(new M().lookAt(from, p, new V(0, 1, 0)));
    const h = window.__xr.hands.right; h.position.set(from.x, from.y, from.z); h.quaternion.set(q.x, q.y, q.z, q.w);
  }, id);
  await expect.poll(() => pickOf(page, 'right')).toBe(id);
  await page.waitForTimeout(500);                                 // held longer than the quarter second the memory asks
  const r = await page.evaluate((id) => {
    const g = window.__glossy; let c = null; for (let i = 0; i < 2; i++) if (g.renderer.xr.getController(i).userData.handedness === 'right') c = g.renderer.xr.getController(i);
    const M = g.camera.matrix.constructor;                        // a controller's pose is its matrix (matrixAutoUpdate is off)
    c.matrix.multiply(new M().makeRotationY(12 * Math.PI / 180)); c.updateMatrixWorld(true);   // 12 degrees off: past the 7 degrees a chosen mark is kept
    const pick = g.pickForPinch(c), aim = g.aimMarker(c);
    return { pick, aim };
  }, id);
  expect(r.aim).toBeNull();                                        // the ray is off the note
  expect(r.pick).toBe(id);                                         // and the pinch still takes it
});

// The ray left the note for nothing a few frames before the select, as a fast pinch swings it: the memory holds the note
// for a quarter second. Found 17 Dec 2026 in the recorded-pinch measurement: with the ray on nothing the memory's "on"
// was nothing too, that read as "still where it was", and the note it had just left was never consulted.
test('in the headset with hands: a pinch takes the note the ray left for nothing a few frames before', async ({ page, request }) => {
  const { id, events } = await savedNote(page, request, 'xr-pinch-left-for-nothing');
  await place(page, [0.2, 0.3, 1.5]);
  await page.evaluate((id) => {
    const g = window.__glossy, m = g.markers.get(id), V = g.camera.position.constructor, M = g.camera.matrix.constructor, Q = g.camera.quaternion.constructor;
    const p = m.mesh.getWorldPosition(new V()), from = p.clone().add(new V(0.1, 0.25, 1.0));
    const q = new Q().setFromRotationMatrix(new M().lookAt(from, p, new V(0, 1, 0)));
    const h = window.__xr.hands.right; h.position.set(from.x, from.y, from.z); h.quaternion.set(q.x, q.y, q.z, q.w);
  }, id);
  await expect.poll(() => pickOf(page, 'right')).toBe(id);
  await page.waitForTimeout(500);                                 // held longer than the quarter second the memory asks
  // The swing, the wait for the hover pass and the pick happen inside the page in one go, and the time they took is
  // measured there: the memory forgets in wall-clock time (a quarter second), the test waits in frames, and on a
  // machine drawing slowly in software three frames can take longer than that (17 Dec 2026, an older laptop).
  const r = await page.evaluate(async () => {
    const g = window.__glossy, h = window.__xr.hands.right, V = g.camera.position.constructor, Q = g.camera.quaternion.constructor;
    const q = new Q(h.quaternion.x, h.quaternion.y, h.quaternion.z, h.quaternion.w).multiply(new Q().setFromAxisAngle(new V(0, 1, 0), 12 * Math.PI / 180));
    const t0 = performance.now(), f0 = g.frames;
    h.quaternion.set(q.x, q.y, q.z, q.w);                         // the hand swings 12 degrees, onto nothing
    while (g.frames < f0 + 3) await new Promise((res) => setTimeout(res, 5));   // the hover pass has seen the ray on nothing
    let c = null; for (let i = 0; i < 2; i++) if (g.renderer.xr.getController(i).userData.handedness === 'right') c = g.renderer.xr.getController(i);
    return { pick: g.pickForPinch(c), aim: g.aimMarker(c), elapsedMs: Math.round(performance.now() - t0) };
  });
  expect(r.aim).toBeNull();                                        // the ray is off the note
  console.log(`three frames and the pick took ${r.elapsedMs} ms`);   // printed on a pass too, to compare machines
  test.skip(r.elapsedMs > 200, `three frames took ${r.elapsedMs} ms here, past the quarter second the memory keeps; this machine cannot run the test's premise`);
  expect(r.pick).toBe(id);                                         // and the pinch, within a quarter second, still takes it
  // by the memory of the mark it left, with the hover pass having seen the ray on nothing: not by the same-frame path
  await expect.poll(async () => (await events()).filter((e) => e.kind === 'pinch').at(-1)?.data).toMatchObject({ took: id, why: 'held', on: null, hit: null });
});

// Moving from one note to its neighbour on purpose: the pinch is the neighbour's once the ray has rested on it (about
// 170 ms here, against a 100 ms window for a slip). Until 17 Dec 2026 the window was 250 ms, and a pinch 200 to 300 ms
// after arriving on the neighbour played the note the ray came from; this test fails with that window.
test('in the headset with hands: a pinch on a neighbour the ray moved to on purpose plays the neighbour, not the note before', async ({ page, request }) => {
  const { project, id: first } = await savedNote(page, request, 'xr-pinch-neighbour');
  const at = await page.evaluate(() => { const [m] = window.__glossy.markers.values(); return m.record.anchor; });
  const { writeToneWav } = await import('./fixtures/tone.js');
  const wav = writeToneWav(path.join(os.tmpdir(), 'glossy-neighbour-2s.wav'), 2);
  const res = await request.post(`${API}/api/projects/${project.id}/annotations`, { multipart: {
    audio: { name: 'clip.wav', mimeType: 'audio/wav', buffer: fs.readFileSync(wav) }, x: String(at.x + 0.4), y: String(at.y), z: String(at.z), author: 'Second', consent: 'true', durationMs: '2000',
  } });
  const second = (await res.json()).id;
  await expect.poll(() => page.evaluate((id) => !!window.__glossy.markers.get(id)?.sound.buffer, second), { timeout: 10_000 }).toBe(true);
  await place(page, [0.2, 0.3, 1.5]);
  const aimOn = (id) => page.evaluate((id) => {
    const g = window.__glossy, m = g.markers.get(id), V = g.camera.position.constructor, M = g.camera.matrix.constructor, Q = g.camera.quaternion.constructor;
    const p = m.mesh.getWorldPosition(new V()), from = p.clone().add(new V(0.1, 0.25, 1.0));
    const q = new Q().setFromRotationMatrix(new M().lookAt(from, p, new V(0, 1, 0)));
    const h = window.__xr.hands.right; h.position.set(from.x, from.y, from.z); h.quaternion.set(q.x, q.y, q.z, q.w);
  }, id);
  await aimOn(first); await expect.poll(() => pickOf(page, 'right')).toBe(first); await page.waitForTimeout(500);   // held: the memory has the first
  await aimOn(second); await expect.poll(() => pickOf(page, 'right')).toBe(second); await page.waitForTimeout(160);   // the memory is written a frame after the pick is seen: well past 100 ms, well short of the old 250
  const pick = await page.evaluate(() => { const g = window.__glossy; for (let i = 0; i < 2; i++) { const c = g.renderer.xr.getController(i); if (c.userData.handedness === 'right') return g.pickForPinch(c); } });
  expect(pick).toBe(second);
});

test('in the headset with hands: a right pinch starts a note and a second one stops it; a pinch on another note moves to it; a note that has ended starts again from the start', async ({ page, request }) => {
  test.setTimeout(120_000);
  const { project, id: first, events } = await savedNote(page, request, 'xr-pinch-control');
  // a second note, 2 s of tone, 40 cm to the right of the first
  const at = await page.evaluate(() => { const [m] = window.__glossy.markers.values(); return m.record.anchor; });
  const { writeToneWav } = await import('./fixtures/tone.js');
  const wav = writeToneWav(path.join(os.tmpdir(), 'glossy-control-2s.wav'), 2);
  const res = await request.post(`${API}/api/projects/${project.id}/annotations`, { multipart: {
    audio: { name: 'clip.wav', mimeType: 'audio/wav', buffer: fs.readFileSync(wav) }, x: String(at.x + 0.4), y: String(at.y), z: String(at.z), author: 'Second', consent: 'true', durationMs: '2000',
  } });
  expect(res.ok()).toBe(true);
  const second = (await res.json()).id;
  await expect.poll(() => page.evaluate((id) => !!window.__glossy.markers.get(id)?.sound.buffer, second), { timeout: 10_000 }).toBe(true);
  await place(page, [0.2, 0.3, 1.5]);                             // out of reach of both: no near label
  // the right hand's ray on one note, from 1 m in front of it
  const aimOn = (id) => page.evaluate((id) => {
    const g = window.__glossy, m = g.markers.get(id), V = g.camera.position.constructor, M = g.camera.matrix.constructor, Q = g.camera.quaternion.constructor;
    const p = m.mesh.getWorldPosition(new V()), from = p.clone().add(new V(0.1, 0.25, 1.0));
    const q = new Q().setFromRotationMatrix(new M().lookAt(from, p, new V(0, 1, 0)));
    const h = window.__xr.hands.right; h.position.set(from.x, from.y, from.z); h.quaternion.set(q.x, q.y, q.z, q.w);
  }, id);
  // A person settles on a note before pinching. Within 100 ms of arriving the pinch still goes to the note the ray just
  // left (a slip during the pinch), and this test used to pinch 200 to 300 ms after arriving, on either side of the old
  // 250 ms window: it failed one run in two (17 Dec 2026).
  const onNote = async (id) => { await aimOn(id); await expect.poll(() => pickOf(page, 'right')).toBe(id); await expect.poll(async () => (await drawn(page)).status).toMatch(/— pinch to (play|stop)$/); await page.waitForTimeout(300); };
  // In the page, every 10 ms: the most notes heard at once.
  await page.evaluate(() => { const g = window.__glossy; window.__mostPlaying = 0; setInterval(() => { const n = [...g.markers.values()].filter((m) => m.sound.isPlaying).length; if (n > window.__mostPlaying) window.__mostPlaying = n; }, 10); });

  // 1. a pinch starts the first note, a second pinch on it stops it
  await onNote(first);
  await pinch(page, 'right');
  await expect.poll(() => playingNow(page), { timeout: 5000 }).toBe(first);
  await expect.poll(async () => (await drawn(page)).status).toMatch(/^▶ /);
  await pinch(page, 'right');
  await expect.poll(() => playingNow(page), { timeout: 5000 }).toBeNull();
  await expect.poll(async () => (await events()).filter((e) => e.kind === 'play:stop').map((e) => e.data)).toEqual([{ id: first, reason: 'click' }]);
  await expect.poll(async () => (await drawn(page)).status).toBe(t('status.stopped'));
  expect(await page.evaluate(() => [...window.__glossy.markers.values()].some((m) => m.sound.isPlaying))).toBe(false);

  // 2. the first note again, then a pinch on the second: the first stops and the second starts
  await pinch(page, 'right');
  await expect.poll(() => playingNow(page), { timeout: 5000 }).toBe(first);
  await onNote(second);
  await pinch(page, 'right');
  await expect.poll(() => playingNow(page), { timeout: 5000 }).toBe(second);
  expect(await page.evaluate((id) => window.__glossy.markers.get(id).sound.isPlaying, first)).toBe(false);
  await expect.poll(async () => (await events()).filter((e) => e.kind === 'play:stop').map((e) => e.data)).toContainEqual({ id: first, reason: 'other' });
  await expect.poll(async () => (await drawn(page)).status).toMatch(/^▶ Second/);
  // 3. the second note plays to its end; a pinch starts it again, and it plays its whole length
  await expect.poll(() => playingNow(page), { timeout: 10_000 }).toBeNull();
  expect((await events()).filter((e) => e.kind === 'play:stop').at(-1).data).toEqual({ id: second, reason: 'ended' });
  await expect.poll(async () => (await drawn(page)).status).toMatch(/— pinch to play$/);
  await pinch(page, 'right');
  await expect.poll(() => playingNow(page), { timeout: 5000 }).toBe(second);
  await expect.poll(() => playingNow(page), { timeout: 10_000 }).toBeNull();
  // the page log's clock: from the start to the end of the replay is the whole 2 s, so it began at the start
  const plays = (await events()).filter((e) => e.kind === 'play:start' || e.kind === 'play:stop');
  const [start, stop] = plays.slice(-2);
  expect([start.kind, start.data.id, stop.kind, stop.data]).toEqual(['play:start', second, 'play:stop', { id: second, reason: 'ended' }]);
  expect(stop.t - start.t).toBeGreaterThan(1800);
  expect(stop.t - start.t).toBeLessThan(3000);
  expect((await events()).filter((e) => e.kind === 'play:start').map((e) => e.data.id)).toEqual([first, first, second, second]);
  expect(await page.evaluate(() => window.__mostPlaying)).toBe(1);  // never two at once
});

test('in the headset: when a note has played to its end, the "playing" line goes and the panel shows what it shows with nothing playing', async ({ page, request }) => {
  test.setTimeout(90_000);
  const { id, events } = await savedNote(page, request, 'xr-play-ends');
  // the transcript changes the near line, so it must be in before the line is read
  await expect.poll(() => page.evaluate(() => { const [m] = window.__glossy.markers.values(); return m.record.transcription?.status || null; }), { timeout: 40_000 }).toBe('done');
  await place(page, [0, 0.4, 0.55]);
  await expect.poll(async () => (await drawn(page)).status, { timeout: 10_000 }).toMatch(/^near: /);
  const before = (await drawn(page)).status;
  await page.evaluate((id) => window.__glossy.play(id), id);
  await expect.poll(async () => (await drawn(page)).status).toMatch(/^▶ /);
  await expect.poll(() => playingNow(page), { timeout: 15_000 }).toBeNull();
  expect((await events()).find((e) => e.kind === 'play:stop')?.data).toMatchObject({ id, reason: 'ended' });
  await expect.poll(async () => (await drawn(page)).status, { timeout: 2000 }).toBe(before);
});

test('in the headset with hands: only the right ray, the one whose pinch plays, shows the play label on a note and opens a bunch', async ({ page, request }) => {
  test.setTimeout(90_000);
  const { project, id } = await savedNote(page, request, 'xr-left-ray');
  // a second note on the same spot: the two are drawn as a bunch
  const first = await page.evaluate(() => { const [m] = window.__glossy.markers.values(); return m.record.anchor; });
  const { writeToneWav } = await import('./fixtures/tone.js');
  const wav = writeToneWav(path.join(os.tmpdir(), 'glossy-bunch-2s.wav'), 2);
  expect((await request.post(`${API}/api/projects/${project.id}/annotations`, { multipart: {
    audio: { name: 'clip.wav', mimeType: 'audio/wav', buffer: fs.readFileSync(wav) }, x: String(first.x), y: String(first.y), z: String(first.z), author: 'Second', consent: 'true', durationMs: '2000',
  } })).ok()).toBe(true);
  await expect.poll(() => markerCount(page)).toBe(2);
  await place(page, [0, 0.3, 1.5]);                               // out of reach: no near label, and a bunch does not open for being near
  const spread = () => page.evaluate(() => { const [a, b] = [...window.__glossy.markers.values()].map((m) => m.mesh.position); return a.distanceTo(b); });
  await expect.poll(spread, { timeout: 5000 }).toBeLessThan(0.06);  // closed
  await aim(page, 'right', [0.15, 0.25, 1.0]);
  await expect.poll(async () => (await drawn(page)).status, { timeout: 5000 }).toMatch(playLabel);
  await expect.poll(spread, { timeout: 5000 }).toBeGreaterThan(0.1);   // open
  await away(page, 'right');
  await expect.poll(async () => (await drawn(page)).status, { timeout: 5000 }).toBe('');
  await expect.poll(spread, { timeout: 5000 }).toBeLessThan(0.06);
  // the left ray on the same note: the left hand does not play notes, so no play label and no opening
  await aim(page, 'left', [-0.15, 0.25, 1.0]);
  await expect.poll(() => pickOf(page, 'left')).toBe(id);         // the page's own pick finds the note on the left ray
  await frames(page, 60);
  expect((await drawn(page)).status).toBe('');
  expect(await hintOf(page)).not.toContain(t('hint.play'));
  expect(await spread()).toBeLessThan(0.06);
});

test('in the headset: the near label shows only for a note within 60° of where the head faces, and the near note keeps it out to 70°', async ({ page, request }) => {
  test.setTimeout(90_000);
  const { id } = await savedNote(page, request, 'xr-near-ahead');
  const near = async () => { const d = await drawn(page); return { id: await page.evaluate(() => window.__glossy.nearId), near: /^near: /.test(d.status), tip: d.hint.includes(t('hint.play')) }; };
  const yes = { id, near: true, tip: true }, no = { id: null, near: false, tip: false };
  // the note at eye height, 0.68 m away: the turn of the head is the angle to the note
  await place(page, [0, 0, 0.68], 0);
  await expect.poll(near, { timeout: 10_000 }).toEqual(yes);
  await place(page, [0, 0, 0.68], 55);
  await frames(page);
  expect(await near()).toEqual(yes);
  await place(page, [0, 0, 0.68], 65);                           // near already: kept
  await frames(page);
  expect(await near()).toEqual(yes);
  await place(page, [0, 0, 0.68], 80);                           // past 70°
  await expect.poll(near, { timeout: 5000 }).toEqual(no);
  await place(page, [0, 0, 0.68], 65);                           // back from outside: not near at 65°
  await frames(page);
  expect(await near()).toEqual(no);
  await place(page, [0, 0, 2.0], 65);                            // and not when walked up to at 65°
  await frames(page);
  await place(page, [0, 0, 0.68], 65);
  await frames(page);
  expect(await near()).toEqual(no);
});

test('in the headset, always recording: a steady sign says the page is listening, stays with a near label, gives way to a note and to playback, and shows only when recording is allowed', async ({ page, request }) => {
  test.setTimeout(120_000);
  const { mic, session } = await alwaysRecording(page, request, 'xr-listening-sign');
  const sign = t('status.alwaysListening');
  const signShown = async () => (await drawn(page)).sign === sign;
  await mic(false);                                            // silence: the page only listens
  await expect.poll(session, { timeout: 10_000, intervals: [100] }).toMatchObject({ listening: true, speaking: false });
  await expect.poll(signShown, { timeout: 5000 }).toBe(true);
  // 8 s of silence: the listening clip is begun again every few seconds, and the sign is on every frame drawn. The sign
  // stays 3 s after the page last listened, which covers a restart even under load; no gap is allowed.
  await panelLog.start(page);
  const starts = await page.evaluate(() => new Promise((res) => { const r = window.__glossy.recorder, seen = new Set([r.startedAt]); const id = setInterval(() => seen.add(r.startedAt), 20); setTimeout(() => { clearInterval(id); res(seen.size); }, 8000); }));
  expect(starts).toBeGreaterThanOrEqual(3);                    // at least two fresh clips in the time
  const log = await panelLog.read(page);
  const without = log.panel.filter(([, s]) => !s.includes(sign));
  expect(without, JSON.stringify(without)).toEqual([]);
  // a voice: the note's line takes the place of the sign
  await mic(true);
  await expect.poll(() => status(page), { timeout: 10_000 }).toMatch(/^talking…/);
  expect(await signShown()).toBe(false);
  await mic(false);
  await expect.poll(() => markerCount(page), { timeout: 10_000 }).toBe(1);
  // up close to the note: its near label and the sign, both
  await page.evaluate(() => { const g = window.__glossy, [m] = g.markers.values(), at = m.mesh.getWorldPosition(m.mesh.position.clone()); window.__xr.position.set(at.x, at.y + 0.4, at.z + 0.55); });
  await expect.poll(async () => { const d = await drawn(page); return /^near: /.test(d.status) && d.sign === sign; }, { timeout: 10_000 }).toBe(true);
  // the note plays: the page stops listening, and the sign goes with the next frame, not after the grace time (3 s).
  // play() runs here between two frames, and each frame draws the panel once, after it is counted: the first panel drawn
  // after play() is one frame on, and it has no sign. Read in
  // the draw itself and counted in frames: the rest of that one frame can take half a second in software, and a poll sees the panel only after it.
  const gone = await page.evaluate(async () => {
    const g = window.__glossy, [m] = g.markers.values(), sleep = (n) => new Promise((r) => setTimeout(r, n));
    while (!m.sound.buffer) await sleep(20);
    const before = g.xrPanel.drawn.sign, draw = g.xrPanel.draw, f0 = g.frames, t0 = performance.now();
    let at = null;                                             // the first panel drawn without the sign
    g.xrPanel.draw = (...a) => { draw(...a); if (!at && !g.xrPanel.drawn.sign) at = { frames: g.frames - f0, ms: performance.now() - t0 }; };
    g.play(m.record.id);
    while (!at && performance.now() - t0 < 6000) await sleep(10);
    g.xrPanel.draw = draw;
    return { before, ...at };
  });
  expect(gone.before).toBe(sign);                              // it was on when the note began
  expect(gone.frames, JSON.stringify(gone)).toBe(1);
  expect(gone.ms).toBeLessThan(1500);                          // half the grace time
  await page.evaluate(() => window.__glossy.play(window.__glossy.playingId));   // stop it
  await expect.poll(signShown, { timeout: 10_000 }).toBe(true);
  // the consent box unticked: no sign
  const set = (id, value) => page.evaluate(([id, value]) => { const e = document.querySelector('#' + id); if (e.type === 'checkbox') e.checked = value; else e.value = value; e.dispatchEvent(new Event('change')); }, [id, value]);
  await set('consent', false);
  await expect.poll(signShown, { timeout: 5000 }).toBe(false);
  await set('consent', true);
  await expect.poll(signShown, { timeout: 10_000 }).toBe(true);
  // no name: no sign
  await page.evaluate(() => { document.querySelector('#author').value = ''; });
  await expect.poll(signShown, { timeout: 5000 }).toBe(false);
  await page.evaluate(() => { document.querySelector('#author').value = 'Speaker'; });
  await expect.poll(signShown, { timeout: 10_000 }).toBe(true);
  // another way of recording: no sign
  await set('recordMode', 'mic');
  await expect.poll(signShown, { timeout: 5000 }).toBe(false);
  await page.waitForTimeout(2000);
  expect(await signShown()).toBe(false);
});

// A headset session in the always-recording mode with the fake microphone muted, so the test decides when the first
// voice comes. `before` runs on the flat page before entering (an interview question, say).
async function enterMuted(page, request, name, before) {
  const project = await openProject(page, request, name);
  await prepareRecording(page, 'Speaker');
  if (before) await before(project);
  await page.waitForFunction(() => window.__glossy.recorder.stream, null, { timeout: 10_000 });   // the consent tick opened the microphone
  const mic = (on) => page.evaluate((on) => { for (const t of window.__glossy.recorder.stream.getAudioTracks()) t.enabled = on; }, on);
  await mic(false);
  await page.evaluate(() => { window.__xr.primaryInputMode = 'hand'; });
  await page.locator('#VRButton').click();
  await page.waitForFunction(() => window.__glossy.renderer.xr.isPresenting, null, { timeout: 15_000 });
  await expect.poll(() => page.evaluate(() => window.__glossy.handsPresent), { timeout: 10_000 }).toBe(true);
  await page.evaluate(() => { const d = window.__xr; d.position.set(0, 1.6, 0.6); const p = -0.35; d.quaternion.set(Math.sin(p / 2), 0, 0, Math.cos(p / 2)); d.hands.left.position.set(-0.3, 1.0, 0.4); });
  const events = async () => { await page.evaluate(() => window.__glossy.log.flush()); return (await request.get(`${API}/api/projects/${project.id}/events`)).json(); };
  const panel = () => page.evaluate(() => window.__glossy.xrPanel.drawn);   // the rows drawn, by kind (question, held, status, sign, hint)
  const hint = async () => (await panel()).hint;
  return { project, mic, events, panel, hint };
}

test('in the headset, always recording: the panel asks for the name, and the first voice, one short word, is logged once as the wearer\'s voice sample', async ({ page, request }) => {
  test.setTimeout(90_000);
  const { project, mic, events, hint } = await enterMuted(page, request, 'xr-voice-sample');
  await expect.poll(hint, { timeout: 10_000 }).toBe(t('hint.sayName'));   // alone in the hint rows

  // the first voice is one short word: the microphone goes quiet about half a second after the voice began
  await mic(true);
  await expect.poll(() => page.evaluate(() => window.__glossy.session.speaking), { timeout: 15_000, intervals: [50] }).toBe(true);
  await page.waitForTimeout(400);
  await mic(false);
  await expect.poll(() => markerCount(page), { timeout: 10_000 }).toBe(1);   // an ordinary note
  await expect.poll(async () => (await events()).filter((e) => e.kind === 'session:voice-sample').length, { timeout: 10_000 }).toBe(1);
  await expect.poll(hint, { timeout: 5000 }).not.toContain(t('hint.sayName'));   // the normal hint is back

  // a second voice is a note and no second sample
  await mic(true);
  await expect.poll(() => status(page), { timeout: 10_000 }).toMatch(/^talking…/);
  await page.waitForTimeout(1200);
  await mic(false);
  await expect.poll(() => markerCount(page), { timeout: 10_000 }).toBe(2);
  const ev = await events();
  const samples = ev.filter((e) => e.kind === 'session:voice-sample');
  expect(samples).toHaveLength(1);
  const s = samples[0].data;
  console.log('voice sample', JSON.stringify(s));
  expect(s.t1 - s.t0).toBeGreaterThan(500);
  for (const k of ['mean', 'peak', 'floor']) expect(typeof s[k]).toBe('number');
  expect(s.peak).toBeGreaterThanOrEqual(s.mean);
  expect(s.mean).toBeGreaterThan(s.floor);
  // the sums start where the voice began, before the page knew it was a voice: 180 ms of voice come before record:start.
  // The bound is 100 ms because a loaded machine measured 136 ms once.
  const firstStart = ev.find((e) => e.kind === 'record:start' && e.data.source === 'session');
  expect(firstStart.t - s.t0).toBeGreaterThanOrEqual(100);
  expect(samples[0].t).toBeGreaterThanOrEqual(s.t1);           // logged when the stretch had ended
  const [first] = await listAnnotations(request, project.id);
  expect(first.levels).toMatchObject({ peak: s.peak, mean: s.mean, floor: s.floor });   // the note's levels are the sample's
});

test('in the headset, always recording: with an interview question waiting the panel does not ask for the name, and the first voice answers question 1', async ({ page, request }) => {
  test.setTimeout(90_000);
  const question = 'Where did the family eat in summer?';
  const { project, mic, events, panel, hint } = await enterMuted(page, request, 'xr-voice-sample-question', async (p) => {
    await request.patch(`${API}/api/projects/${p.id}`, { data: { script: { questions: [{ text: question }, { text: 'What grew in the orchard?' }] } } });
    await expect(page.locator('#question')).toHaveText(/2 questions/);
    await page.check('#interview');
  });
  await expect.poll(async () => (await panel()).question, { timeout: 10_000 }).toBe(`1/2 · ${question}`);
  await expect.poll(hint, { timeout: 5000 }).toBe(t('hint.answerSession'));
  await page.waitForTimeout(1000);
  expect(await hint()).not.toContain(t('hint.sayName'));
  await mic(true);
  await expect.poll(() => page.evaluate(() => window.__glossy.session.speaking), { timeout: 15_000 }).toBe(true);
  await page.waitForTimeout(1200);
  await mic(false);
  await expect.poll(() => markerCount(page), { timeout: 10_000 }).toBe(1);
  const [note] = await listAnnotations(request, project.id);
  expect(note).toMatchObject({ prompt: question, mode: 'interview' });
  await expect.poll(async () => (await events()).filter((e) => e.kind === 'session:voice-sample').length, { timeout: 10_000 }).toBe(1);   // the sample is logged all the same
});

test('in the headset, always recording: the name prompt gives way to the usual hints after 30 s without a voice', async ({ page, request }) => {
  test.setTimeout(90_000);
  const { hint } = await enterMuted(page, request, 'xr-voice-sample-timeout');
  await expect.poll(hint, { timeout: 10_000 }).toBe(t('hint.sayName'));
  await expect.poll(hint, { timeout: 40_000, intervals: [1000] }).toContain(t('hint.leaveSession'));
  expect(await hint()).not.toContain(t('hint.sayName'));
  expect(await hint()).toContain(t('hint.holdTravel'));   // hold is the default way to travel
});

test('in the headset, always recording: a saved note carries the mean and peak level of its voiced part and the room\'s level, and so does its export', async ({ page, request }) => {
  test.setTimeout(90_000);
  const { project, mic } = await alwaysRecording(page, request, 'xr-note-levels');
  await expect.poll(() => status(page), { timeout: 15_000 }).toMatch(/^talking…/);
  await page.waitForTimeout(1500);
  await mic(false);
  await expect.poll(() => markerCount(page), { timeout: 10_000 }).toBe(1);
  const [note] = await listAnnotations(request, project.id);
  console.log('note levels', JSON.stringify(note.levels));
  expect(Object.keys(note.levels).sort()).toEqual(['floor', 'mean', 'peak']);
  for (const k of ['mean', 'peak', 'floor']) expect(typeof note.levels[k]).toBe('number');
  expect(note.levels.peak).toBeGreaterThanOrEqual(note.levels.mean);
  expect(note.levels.mean).toBeGreaterThan(note.levels.floor);
  expect(note.levels.peak).toBeLessThanOrEqual(1);
  const exported = await (await request.get(`${API}/api/projects/${project.id}/export`)).json();
  expect(exported.contributions[0].levels).toEqual(note.levels);
});

test('in the headset: each trace line carries the target ray of a tracked hand, the ray the page aims with, in scene space, and null for a hand that is not tracked', async ({ page, request }) => {
  test.setTimeout(60_000);
  const project = await openProject(page, request, 'xr-trace-rays');
  await page.evaluate(() => { window.__xr.primaryInputMode = 'hand'; });
  await page.locator('#VRButton').click();
  await page.waitForFunction(() => window.__glossy.renderer.xr.isPresenting, null, { timeout: 15_000 });
  await expect.poll(() => page.evaluate(() => window.__glossy.handsPresent), { timeout: 10_000 }).toBe(true);
  // the play area moved and turned, as travel does (stepRig, turnRig), so scene space and the rig's own space differ
  await page.evaluate(() => { const r = window.__glossy.rig; r.position.set(1.2, 0, -0.8); r.rotation.y = 0.7; });
  const session = await page.evaluate(() => window.__glossy.log.session);
  const lines = async () => { const r = await request.get(`${API}/api/projects/${project.id}/traces/${session}`); expect(r.status()).toBeLessThan(500); return r.ok() ? (await r.text()).trim().split('\n').map((l) => JSON.parse(l)) : []; };
  const tMoved = await page.evaluate(() => performance.now());
  await expect.poll(async () => (await lines()).filter((f) => f.t > tMoved + 200 && f.l && f.r).length, { timeout: 10_000 }).toBeGreaterThan(5);
  // the ray the page aims with, at about the same time as a trace frame (the hands hold still)
  const aim = await page.evaluate(() => ({ t: performance.now(), l: window.__glossy.handRay('left'), r: window.__glossy.handRay('right') }));
  // the left hand leaves the headset's view
  await page.evaluate(() => { window.__xr.hands.left.connected = false; });
  const tLost = await page.evaluate(() => performance.now());
  await expect.poll(async () => (await lines()).filter((f) => f.t > tLost + 200).length, { timeout: 10_000 }).toBeGreaterThan(5);
  const frames = await lines();
  const unit = (ray) => Math.hypot(ray[3], ray[4], ray[5]);
  const both = frames.filter((f) => f.t > tMoved + 200 && f.t < tLost && f.l && f.r);
  for (const f of both) {
    for (const ray of [f.lray, f.rray]) {
      expect(ray).toHaveLength(6);
      expect(Math.abs(unit(ray) - 1)).toBeLessThan(0.01);
      expect(ray.every((x) => Math.round(x * 1000) / 1000 === x)).toBe(true);   // rounded to 3 decimals
    }
  }
  const near = both.reduce((a, b) => (Math.abs(b.t - aim.t) < Math.abs(a.t - aim.t) ? b : a));
  console.log('trace', JSON.stringify({ dt: Math.round(near.t - aim.t), lray: near.lray, rray: near.rray, aimL: aim.l.map((x) => +x.toFixed(3)), aimR: aim.r.map((x) => +x.toFixed(3)) }));
  for (const [ray, ref] of [[near.lray, aim.l], [near.rray, aim.r]]) {
    expect(Math.hypot(ray[0] - ref[0], ray[1] - ref[1], ray[2] - ref[2])).toBeLessThan(0.03);   // origin within 3 cm
    const cos = ray[3] * ref[3] + ray[4] * ref[4] + ray[5] * ref[5];
    expect(Math.acos(Math.min(1, cos)) * 180 / Math.PI).toBeLessThan(3);                      // direction within 3 degrees
  }
  const lost = frames.filter((f) => f.t > tLost + 200);
  for (const f of lost) { expect(f.l).toBeNull(); expect(f.lray).toBeNull(); expect(f.rray).toHaveLength(6); }
});

// A note about a thin object in front of a wall (docs/FINDINGS.md, 15 Dec 2026). The scene is a 6 m room written as an
// OBJ (test/fixtures/scenes.mjs) with named walls. The head stands at (0, 1.6, 0.6), 2.6 m from x = 0, z = -2.
// The vase is a pole 4 cm wide and 60 cm tall on a flat base 24 cm square, 1 m in front of the north wall: its bounding
// box is 24 cm wide at the height of the head ray, but only the middle 4 cm of that is the object. Seen from the head,
// the pole is 0.9 degrees wide and the box 5.3 degrees.
const LAMP = { name: 'lamp', centre: [0, 1.5, -2], size: [0.04, 0.6, 0.04] };
const POLE = { centre: [0, 1.5, -2], size: [0.04, 0.6, 0.04] };
const VASE = { name: 'vase', parts: [POLE, { centre: [0, 1.19, -2], size: [0.24, 0.02, 0.24] }] };
const onBox = (p, { centre, size }) => [p.x, p.y, p.z].every((v, i) => Math.abs(v - centre[i]) <= size[i] / 2 + 0.002);
async function thinRoom(page, request, name, boxes, { hands = true, before = null } = {}) {
  const project = await openProject(page, request, name);
  const file = test.info().outputPath('room.obj');
  fs.writeFileSync(file, roomObj(boxes));
  const asset = await uploadAsset(page, request, project.id, file);
  await expect.poll(() => page.evaluate((id) => Object.keys(window.__glossy.loaded.get(id).asset.transform || {}).length, asset.id)).toBeGreaterThan(0);
  if (before) await before(asset.id);
  await prepareRecording(page, 'Speaker');
  await page.waitForFunction(() => window.__glossy.recorder.stream, null, { timeout: 10_000 });
  const mic = (on) => page.evaluate((on) => { for (const t of window.__glossy.recorder.stream.getAudioTracks()) t.enabled = on; }, on);
  await mic(false);
  // The fake microphone plays its file on a loop from when the stream opens, and a muted track goes on through the loop
  // unheard, so a note's words depended on where in the loop the test unmuted. A note of about 1.8 s begun in the middle
  // of "The lamp on the table is broken" was heard as "Up on the table is broken." and was not moved to the lamp (17 Dec
  // 2026: three runs in four under Metal, where the timing put the second note of the words test there every time).
  // With the macOS voice, the track is unmuted in the pause between the file's two sentences: a copy of the track that is
  // never muted is measured in the page every 10 ms, and the track is unmuted once that copy has been silent for 250 ms.
  // The pause is about 550 ms long; no gap inside a sentence or at the loop's end lasts more than about 100 ms. The note
  // then begins at the start of a sentence whatever the loop's phase. The tone used elsewhere has no pause and is unmuted
  // at once.
  const micAtSentence = () => page.evaluate(async (speech) => {
    const tracks = window.__glossy.recorder.stream.getAudioTracks();
    if (speech) {
      const copy = tracks[0].clone(); copy.enabled = true;
      const ctx = new AudioContext(), an = ctx.createAnalyser(); an.fftSize = 256;
      ctx.createMediaStreamSource(new MediaStream([copy])).connect(an);
      const buf = new Float32Array(an.fftSize), began = performance.now();
      try {
        await new Promise((resolve, reject) => {
          let quiet = 0, heard = false;   // sound must be heard first: a copy that delivers nothing would otherwise read as a pause at once
          const id = setInterval(() => {
            an.getFloatTimeDomainData(buf);
            let sum = 0; for (const v of buf) sum += v * v;
            const now = performance.now(), loud = Math.sqrt(sum / buf.length) >= 0.01;
            if (loud) { heard = true; quiet = 0; }
            else if (heard) { if (!quiet) quiet = now; else if (now - quiet >= 250) { clearInterval(id); resolve(); } }
            // no pause found in 10 s (a fixture with one sentence, or a copy that stays silent): the test fails and says so, rather than unmuting at a random phase
            if (now - began > 10_000) { clearInterval(id); reject(new Error(heard ? 'no pause between sentences on the fake microphone in 10 s' : 'the fake microphone copy delivered no sound in 10 s')); }
          }, 10);
        });
      } finally { copy.stop(); ctx.close(); }
    }
    for (const t of tracks) t.enabled = true;
  }, !!process.env.GLOSSY_TEST_SPEECH);
  if (hands) await page.evaluate(() => { window.__xr.primaryInputMode = 'hand'; });
  await page.locator('#VRButton').click();
  await page.waitForFunction(() => window.__glossy.renderer.xr.isPresenting, null, { timeout: 15_000 });
  if (hands) await expect.poll(() => page.evaluate(() => window.__glossy.handsPresent), { timeout: 10_000 }).toBe(true);
  // yaw in degrees, positive to the left (towards -x), then pitch in degrees, positive up, at (0, 1.6, 0.6)
  const face = (yaw, pitch = 0) => page.evaluate(([yaw, pitch]) => { const d = window.__xr, y = (yaw * Math.PI) / 360, p = (pitch * Math.PI) / 360, cy = Math.cos(y), sy = Math.sin(y), cp = Math.cos(p), sp = Math.sin(p); d.position.set(0, 1.6, 0.6); d.quaternion.set(cy * sp, sy * cp, -sy * sp, cy * cp); d.hands.left.position.set(-0.3, 1.0, 0.4); }, [yaw, pitch]);
  // one note: the voice comes, goes on for `ms`, stops, and the note is saved
  const speak = async (ms = 1500) => {
    const n = await markerCount(page);
    await micAtSentence();
    await expect.poll(() => page.evaluate(() => window.__glossy.session.speaking), { timeout: 15_000, intervals: [50] }).toBe(true);
    await page.waitForTimeout(ms);
    await mic(false);
    await expect.poll(() => markerCount(page), { timeout: 10_000 }).toBe(n + 1);
    await expect.poll(() => page.evaluate(() => window.__glossy.session.listening), { timeout: 10_000 }).toBe(true);
    return (await listAnnotations(request, project.id)).at(-1);
  };
  const transcribed = (id) => expect.poll(async () => (await listAnnotations(request, project.id)).find((a) => a.id === id).transcription.status, { timeout: 120_000 }).toBe('done');
  const note = async (id) => (await listAnnotations(request, project.id)).find((a) => a.id === id);
  return { project, mic, face, speak, transcribed, note };
}

const LAMP_LEFT = { name: 'lamp', centre: [-1, 1.5, -2], size: [0.1, 0.4, 0.1] };   // 20 degrees left of the vase, 0.4 m tall
// Four notes: on the vase, 5 degrees beside it on each side, and 20 degrees to its right.
async function thinNotes(page, request, name, room = {}) {
  const r = await thinRoom(page, request, name, [VASE, LAMP_LEFT], room);
  const { face, speak } = r;
  const saved = (n) => n.anchor.original || n.anchor;          // as saved; once transcribed, the words may have moved it
  // aimed at the vase: on the vase, by the centre ray
  await face(0); await page.waitForTimeout(800);
  const direct = await speak();
  expect(saved(direct).objectId).toBe('vase');
  expect(saved(direct).by).toBeUndefined();
  // 5 degrees beside it, on each side: the centre ray hits the wall 3.6 m away and passes through the vase's box, where
  // the box is empty; the pole is 4.6 degrees off the ray. The note is on the vase, at a point of the pole.
  const beside = [];
  for (const yaw of [5, -5]) {
    await face(yaw); await page.waitForTimeout(800);
    const n = await speak();
    expect(saved(n).objectId, `${yaw} degrees`).toBe('vase');
    expect(saved(n).by).toBe('cone');
    expect(onBox(saved(n), POLE), `${yaw} degrees: ${JSON.stringify(saved(n))}`).toBe(true);
    beside.push(n);
  }
  // 20 degrees beside it, to the right: the wall
  await face(-20); await page.waitForTimeout(800);
  const wall = await speak();
  expect(saved(wall).objectId).toBe('wall-north');
  return { ...r, saved, direct, beside, wall };
}

test('in the headset: a note about a thin object in front of a wall attaches to the object when the head is within 10 degrees of it, and to the wall beyond that', async ({ page, request }) => {
  test.setTimeout(120_000);
  await thinNotes(page, request, 'xr-thin');
});

// The status panel hangs below the line of sight. Looking down at a table or the floor put it on the thing looked at
// (16 Dec 2026), so past 25 degrees down it moves above the line of sight, and it comes back below only once the head
// rises past 15 degrees down. panelY is the panel's height in the camera's frame.
const panelY = (page) => page.evaluate(() => window.__glossy.xrPanel.mesh.position.y);
test('in the headset: the status panel moves above the line of sight when the head looks down, and back below when it rises', async ({ page, request }) => {
  test.setTimeout(90_000);
  const { face } = await thinRoom(page, request, 'xr-panel-up', [VASE]);
  await expect.poll(() => page.evaluate(() => window.__glossy.session.listening), { timeout: 15_000 }).toBe(true);
  await expect.poll(() => page.evaluate(() => window.__glossy.xrPanel.mesh.visible), { timeout: 10_000 }).toBe(true);   // the listening sign is on it
  await face(0, 0); await page.waitForTimeout(400);
  expect(await panelY(page)).toBeLessThan(-0.15);
  await face(0, -35); await page.waitForTimeout(400);
  expect(await panelY(page)).toBeGreaterThan(0.15);
  await face(0, -22); await page.waitForTimeout(400);
  expect(await panelY(page)).toBeGreaterThan(0.15);            // 22 degrees down is not yet past the way back
  await face(0, 0); await page.waitForTimeout(400);
  expect(await panelY(page)).toBeLessThan(-0.15);
  await face(0, -22); await page.waitForTimeout(400);
  expect(await panelY(page)).toBeLessThan(-0.15);              // nor past the way up
  expect(await page.evaluate(() => window.__glossy.xrPanel.mesh.visible)).toBe(true);
});

// While the always-on recording listens, a small grey mark shows where the head is aimed, where a note would go: a
// first-time wearer took the target to be the exact centre of the view (16 Dec 2026). When a voice begins it is the
// red cursor. Where the cone takes a thin object beside the ray, the mark and the cursor sit on that object.
const cursorNow = (page) => page.evaluate(() => {
  const g = window.__glossy, hit = g.aimPoint(g.camera).point;
  return { ...g.cursor, hit: hit.toArray() };
});
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const nearBox = (p, { centre, size }, tol) => p.every((v, i) => Math.abs(v - centre[i]) <= size[i] / 2 + tol);
test('in the headset, always recording: an aim mark shows where the head is aimed while the page listens, and becomes the red cursor when a voice begins', async ({ page, request }) => {
  test.setTimeout(120_000);
  const { face, mic } = await thinRoom(page, request, 'xr-aim-mark', [VASE]);
  await face(-20); await page.waitForTimeout(400);             // the wall, 20 degrees right of the vase
  await expect.poll(() => page.evaluate(() => window.__glossy.session.listening), { timeout: 15_000 }).toBe(true);
  await expect.poll(async () => { const c = await cursorNow(page); return c.visible && c.kind; }, { timeout: 10_000 }).toBe('aim');
  const wall = await cursorNow(page);
  expect(dist(wall.position, wall.hit), JSON.stringify(wall)).toBeLessThan(0.05);
  expect(wall.hit[2]).toBeCloseTo(-3, 1);                      // the hit is on the wall
  expect(wall.scale).toBe(0.5);
  // 8 s of silence: the listening clip is begun again every few seconds, and the mark stays on through every restart
  const watch = await page.evaluate(() => new Promise((res) => {
    const g = window.__glossy, starts = new Set([g.recorder.startedAt]); let off = 0, n = 0;
    const id = setInterval(() => { starts.add(g.recorder.startedAt); n++; if (!(g.cursor.visible && g.cursor.kind === 'aim')) off++; }, 20);
    setTimeout(() => { clearInterval(id); res({ starts: starts.size, off, n }); }, 8000);
  }));
  expect(watch.starts, JSON.stringify(watch)).toBeGreaterThanOrEqual(3);
  expect(watch.off, JSON.stringify(watch)).toBe(0);
  await mic(true);
  await expect.poll(() => page.evaluate(() => window.__glossy.session.speaking), { timeout: 15_000, intervals: [50] }).toBe(true);
  await expect.poll(async () => { const c = await cursorNow(page); return c.visible && c.kind; }, { timeout: 2000 }).toBe('record');
  expect((await cursorNow(page)).scale).toBe(1);
  await mic(false);
  await expect.poll(() => markerCount(page), { timeout: 10_000 }).toBe(1);
});
// The mark hides while a note plays and while the chat panel shows, and comes back after the note.
const aimShown = async (page) => { const c = await page.evaluate(() => window.__glossy.cursor); return c.visible && c.kind === 'aim'; };
test('in the headset, always recording: the aim mark hides while a note plays and while the chat panel shows', async ({ page, request }) => {
  test.setTimeout(120_000);
  const { project, face, speak } = await thinRoom(page, request, 'xr-aim-mark-hide', [VASE]);
  await face(-20); await page.waitForTimeout(400);
  await expect.poll(() => page.evaluate(() => window.__glossy.session.listening), { timeout: 15_000 }).toBe(true);
  const note = await speak();
  await expect.poll(() => aimShown(page), { timeout: 10_000 }).toBe(true);
  // the note plays: the mark is off on every sample while it plays
  const playing = await page.evaluate(async (id) => {
    const g = window.__glossy, m = g.markers.get(id), sleep = (n) => new Promise((r) => setTimeout(r, n));
    while (!m.sound.buffer) await sleep(20);
    g.play(id);
    let on = 0, n = 0; const t0 = performance.now();
    await sleep(100);                                          // the frame after play() hides it
    while (g.playingId === id && performance.now() - t0 < 1500) { n++; if (g.cursor.visible) on++; await sleep(20); }
    return { on, n };
  }, note.id);
  expect(playing.n, JSON.stringify(playing)).toBeGreaterThan(5);
  expect(playing.on, JSON.stringify(playing)).toBe(0);
  await page.evaluate(() => window.__glossy.play(window.__glossy.playingId));   // stop it
  await expect.poll(() => aimShown(page), { timeout: 10_000 }).toBe(true);
  // a reply from the laptop shows the chat panel: the mark goes while it shows
  expect((await reply(request, project, 'hello there')).status()).toBe(201);
  await expect.poll(() => chatShown(page)).toBe(true);
  await frames(page, 5);
  const chat = await page.evaluate(async () => {
    const g = window.__glossy, sleep = (n) => new Promise((r) => setTimeout(r, n));
    let on = 0, n = 0;
    for (let i = 0; i < 50 && g.chat.panel.mesh.visible; i++) { n++; if (g.cursor.visible) on++; await sleep(20); }
    return { on, n };
  });
  expect(chat.n, JSON.stringify(chat)).toBeGreaterThan(5);
  expect(chat.on, JSON.stringify(chat)).toBe(0);
});
test('in the headset, always recording: with a thin object 5 degrees beside the head ray, the aim mark and the cursor sit on the object, not the wall', async ({ page, request }) => {
  test.setTimeout(120_000);
  const { face, mic } = await thinRoom(page, request, 'xr-aim-mark-thin', [VASE]);
  await face(5); await page.waitForTimeout(400);               // the centre ray passes the vase's pole and hits the wall
  await expect.poll(() => page.evaluate(() => window.__glossy.session.listening), { timeout: 15_000 }).toBe(true);
  await expect.poll(async () => { const c = await cursorNow(page); return c.visible && c.kind; }, { timeout: 10_000 }).toBe('aim');
  const aimed = await cursorNow(page);
  expect(nearBox(aimed.position, POLE, 0.05), JSON.stringify(aimed)).toBe(true);
  expect(dist(aimed.position, aimed.hit)).toBeGreaterThan(0.5);   // not on the wall behind
  await mic(true);
  await expect.poll(() => page.evaluate(() => window.__glossy.session.speaking), { timeout: 15_000, intervals: [50] }).toBe(true);
  await expect.poll(async () => { const c = await cursorNow(page); return c.visible && c.kind; }, { timeout: 2000 }).toBe('record');
  const recording = await cursorNow(page);
  expect(nearBox(recording.position, POLE, 0.05), JSON.stringify(recording)).toBe(true);
  await mic(false);
  await expect.poll(() => markerCount(page), { timeout: 10_000 }).toBe(1);
});

// Opening another project and coming back loads the same model again, with the same ids and positions. The objects
// found before were those of the first load: the cone did not run, and a note 5 degrees beside the vase stayed on the
// wall. The page has found the objects once in the headset, and leaves the headset before the other project opens.
test('in the headset: the cone still takes the vase after another project was opened and this one opened again', async ({ page, request }) => {
  test.setTimeout(120_000);
  const other = await (await request.post(`${API}/api/projects`, { data: { name: 'xr-thin-other' } })).json();
  const { project, face, speak } = await thinRoom(page, request, 'xr-thin-again', [VASE, LAMP_LEFT]);
  const saved = (n) => n.anchor.original || n.anchor;
  await face(5); await page.waitForTimeout(800);
  expect(saved(await speak())).toMatchObject({ objectId: 'vase', by: 'cone' });
  // out of the headset, so that nothing looks for objects while the other project is open
  const assetId = await page.evaluate(() => [...window.__glossy.loaded.keys()][0]);
  await page.evaluate(() => window.__glossy.renderer.xr.getSession().end());
  await page.waitForFunction(() => !window.__glossy.renderer.xr.isPresenting, null, { timeout: 10_000 });
  for (const id of [other.id, project.id]) {
    await page.evaluate((id) => { const s = window.__glossy.hud.project; s.value = id; s.dispatchEvent(new Event('change')); }, id);
    await page.waitForFunction((id) => window.__glossy.project?.id === id, id);
  }
  await expect.poll(() => page.evaluate((id) => !!window.__glossy.loaded.get(id)?.model, assetId)).toBe(true);
  await page.locator('#VRButton').click();
  await page.waitForFunction(() => window.__glossy.renderer.xr.isPresenting, null, { timeout: 15_000 });
  await expect.poll(() => page.evaluate(() => window.__glossy.session.listening), { timeout: 10_000 }).toBe(true);
  await face(-5); await page.waitForTimeout(800);
  const again = await speak();
  expect(saved(again)).toMatchObject({ objectId: 'vase', by: 'cone' });
  expect(onBox(saved(again), POLE)).toBe(true);
});

test('in the headset: the words then move a note the cone placed, not one the ray placed', async ({ page, request }) => {
  test.skip(!process.env.GLOSSY_TEST_SPEECH, 'needs the macOS voice on the fake microphone');
  test.setTimeout(240_000);
  const { saved, direct, beside, wall, transcribed, note } = await thinNotes(page, request, 'xr-thin-words');
  // The fake microphone says "The lamp on the table is broken". The lamp came within 30 degrees of the head ray in the
  // notes 5 degrees beside the vase (15 and 25 degrees): those notes were placed by the cone, so they move to the lamp.
  // The note on the vase by the centre ray stays: the lamp is not under half the vase's size. The wall note stays: the
  // lamp was 40 degrees off.
  for (const n of [direct, ...beside, wall]) await transcribed(n.id);
  for (const n of beside) {
    const m = await note(n.id);
    expect(m.anchor).toMatchObject({ objectId: 'lamp', by: 'words' });
    expect(m.anchor.original).toEqual(saved(n));
    expect(onBox(m.anchor, LAMP_LEFT)).toBe(true);
  }
  for (const n of [direct, wall]) {
    const m = await note(n.id);
    expect(m.anchor).toEqual(n.anchor);
    expect(m.anchor.original).toBeUndefined();
    expect(m.anchor.by).not.toBe('words');
  }
});

// Three more cases of the cone (15 Dec 2026, from a furnished room). A frame 0.6 m wide on the north wall, aimed 9
// degrees off its middle: its edge is 4.2 degrees off the ray, and a ray at the whole scene toward that edge passed it
// by a rounding error and went on to the wall. A pipe 4 cm wide with its edge 8 degrees off the ray takes the note. A
// cupboard 1.3 m by 1.15 m by 1 m against the south wall, with the bare wall above it 8 degrees off its top edge,
// does not: it looks 31 degrees wide from the head, so the cone leaves it to the centre ray.
test('in the headset: the cone takes a frame by its edge and a thin pipe 8 degrees off, and leaves a large cupboard to the centre ray', async ({ page, request }) => {
  test.setTimeout(120_000);
  const FRAME = { name: 'frame', centre: [0, 1.9, -2.96], size: [0.6, 1.3, 0.08] };
  const PIPE = { name: 'pipe', centre: [-1.5, 1.5, -2], size: [0.04, 0.6, 0.04] };
  const CUPBOARD = { name: 'cupboard', centre: [0, 0.575, 2.4], size: [1.3, 1.15, 1.0] };
  const { face, speak } = await thinRoom(page, request, 'xr-thin-large', [FRAME, PIPE, CUPBOARD]);
  const saved = (n) => n.anchor.original || n.anchor;
  for (const yaw of [9, -9]) {                                 // level with the frame's middle, 4.9 degrees up
    await face(yaw, 4.87); await page.waitForTimeout(800);
    const n = await speak();
    expect(saved(n).objectId, `${yaw} degrees`).toBe('frame');
    expect(saved(n).by).toBe('cone');
    expect(onBox(saved(n), FRAME)).toBe(true);
  }
  await face(38.4, 0); await page.waitForTimeout(800);         // the pipe's edge 8 degrees right of the ray
  const pipe = await speak();
  expect(saved(pipe).objectId).toBe('pipe');
  await face(180, -3.1); await page.waitForTimeout(800);       // the south wall, 8 degrees above the cupboard's top edge
  const wall = await speak();
  expect(saved(wall).objectId).toBe('wall-south');
});

// A pole in the north-west corner, aimed 6 degrees to its left: the centre ray meets the west wall 4.22 m away, nearer
// than the pole (4.24 m). The pole takes the note, being under 1 m beyond. A statue behind the north wall, aimed 6
// degrees to its left, is 0.6 m beyond the wall the centre ray meets, and the wall hides it: the note stays on the wall.
test('in the headset: the cone takes a thin thing in a corner past a nearer side wall, and not a thing behind a wall', async ({ page, request }) => {
  test.setTimeout(120_000);
  const CORNER = { name: 'pole', centre: [-2.7, 1.5, -2.7], size: [0.04, 0.6, 0.04] };
  const BEHIND = { name: 'statue', centre: [1, 1.5, -3.5], size: [0.1, 0.5, 0.1] };
  // the model is centred on its box when it loads: a crate behind the south wall keeps that box centred on the room
  const CRATE = { name: 'crate', centre: [-1, 1.5, 3.5], size: [0.1, 0.5, 0.1] };
  const { face, speak } = await thinRoom(page, request, 'xr-thin-corner', [CORNER, BEHIND, CRATE]);
  const saved = (n) => n.anchor.original || n.anchor;
  await face(39.29 + 6); await page.waitForTimeout(800);
  const corner = await speak();
  expect(saved(corner)).toMatchObject({ objectId: 'pole', by: 'cone' });
  expect(onBox(saved(corner), CORNER), JSON.stringify(saved(corner))).toBe(true);
  await face(-13.7 + 6); await page.waitForTimeout(800);
  const wall = await speak();
  expect(saved(wall).objectId).toBe('wall-north');
  expect(saved(wall).by).toBeUndefined();
});

// A mesh with no vertices has an empty box. Its angle came out NaN, it went into the list of near objects, and the
// server refused the whole list for that one entry.
test('in the headset: a mesh with no vertices is left out of the near objects and the rest are stored', async ({ page, request }) => {
  test.setTimeout(120_000);
  const { face, speak } = await thinRoom(page, request, 'xr-thin-empty', [VASE, LAMP_LEFT], {
    before: (assetId) => page.evaluate((id) => {
      const root = window.__glossy.loaded.get(id).model.object;
      let mesh = null; root.traverse((o) => { if (!mesh && o.isMesh) mesh = o; });
      const ghost = mesh.clone();
      ghost.geometry = mesh.geometry.clone();
      ghost.geometry.setIndex(null);
      ghost.geometry.setAttribute('position', new mesh.geometry.attributes.position.constructor(new Float32Array(0), 3));
      ghost.geometry.boundingBox = null; ghost.geometry.boundingSphere = null;
      ghost.name = 'ghost';
      root.add(ghost);
    }, assetId),
  });
  // An empty box's sphere is at the world origin with radius -1, and the angle comes out NaN when the head is within
  // 1 m of the origin: the head is put 0.95 m from it, looking up at the vase, 5 degrees beside it.
  await face(5, 14.6);
  await page.evaluate(() => window.__xr.position.set(0, 0.9, 0.3));
  await page.waitForTimeout(800);
  const n = await speak();
  expect((n.anchor.original || n.anchor).objectId).toBe('vase');
  expect(n.nearObjects.map((o) => o.objectId)).toContain('vase');
  expect(n.nearObjects.map((o) => o.objectId)).not.toContain('ghost');
});

// A small thing standing on furniture: the centre ray hits the furniture, which is not background, so the cone does not
// run and the note is saved on the furniture. Its words may then move it to the small thing (half the furniture's size
// or less, within 10 degrees of the head ray). North: a dresser 1.2 m wide with a lamp 0.4 m tall on it, 6.5 degrees
// above the head ray. South: a cabinet of the same size with the vase on it, 18 degrees off the ray.
test('in the headset: a note on furniture moves to a small thing on it that its words name, and stays when they name nothing near', async ({ page, request }) => {
  test.skip(!process.env.GLOSSY_TEST_SPEECH, 'needs the macOS voice on the fake microphone');
  test.setTimeout(240_000);
  const SMALL = { name: 'lamp', centre: [0.3, 1.2, -2.4], size: [0.1, 0.4, 0.1] };
  const shift = ({ centre: [x, y, z], size }) => ({ centre: [x, y - 0.17, z + 4.4], size });
  const { face, speak, transcribed, note } = await thinRoom(page, request, 'xr-small-on-large', [
    { name: 'dresser', centre: [0, 0.5, -2.4], size: [1.2, 1.0, 0.5] }, SMALL,
    { name: 'cabinet', centre: [0, 0.5, 2.4], size: [1.2, 1.0, 0.5] }, { name: 'vase', parts: VASE.parts.map(shift) },
  ]);
  await face(0, -16.2); await page.waitForTimeout(800);        // the dresser's front, 0.8 m above the floor
  const onDresser = await speak();
  expect((onDresser.anchor.original || onDresser.anchor).objectId).toBe('dresser');   // as saved; the words may already have moved it
  await face(180, -27.3); await page.waitForTimeout(800);      // the cabinet's front
  const onCabinet = await speak();
  expect((onCabinet.anchor.original || onCabinet.anchor).objectId).toBe('cabinet');
  await transcribed(onDresser.id); await transcribed(onCabinet.id);
  const a = await note(onDresser.id);
  expect(a.anchor).toMatchObject({ objectId: 'lamp', by: 'words' });
  expect(a.anchor.original).toMatchObject({ ...(onDresser.anchor.original || onDresser.anchor), objectId: 'dresser' });
  expect(onBox(a.anchor, SMALL)).toBe(true);
  const c = await note(onCabinet.id);                         // "lamp" and "table" name nothing near the cabinet
  expect(c.anchor).toEqual(onCabinet.anchor);
  expect(c.anchor.original).toBeUndefined();
  expect(c.anchor.by).not.toBe('words');
});

test('in the headset: a note whose words name an object is moved to it only when the object came within 30 degrees, and to the nearest of two of that name', async ({ page, request }) => {
  test.skip(!process.env.GLOSSY_TEST_SPEECH, 'needs the macOS voice on the fake microphone');
  test.setTimeout(240_000);
  const lamps = [{ name: 'lamp_1', centre: [-0.3, 1.5, -2], size: [0.04, 0.6, 0.04] }, { name: 'lamp_2', centre: [0.3, 1.5, -2], size: [0.04, 0.6, 0.04] }];
  const { face, speak, transcribed, note } = await thinRoom(page, request, 'xr-words', lamps);
  // 18 degrees right: lamp_2 is 11.9 degrees off the ray and lamp_1 24.1, both outside the 10 degree cone and inside 30
  await face(-18); await page.waitForTimeout(800);
  const near = await speak();
  expect((near.anchor.original || near.anchor).objectId).toBe('wall-north');
  // 70 degrees right: the east wall; both lamps are more than 60 degrees off the ray
  await face(-70); await page.waitForTimeout(800);
  const far = await speak();
  expect(far.anchor.objectId).toBe('wall-east');
  await transcribed(near.id); await transcribed(far.id);
  // the fake microphone says "The lamp on the table is broken". The note 18 degrees right is moved to the nearer lamp,
  // at the point of it nearest the head ray, and its record keeps the wall it was saved on.
  const a = await note(near.id), b = await note(far.id);
  expect(a.transcript).toMatch(/lamp/i);
  expect(a.anchor.objectId).toBe('lamp_2');
  expect(a.anchor.by).toBe('words');
  expect(onBox(a.anchor, lamps[1])).toBe(true);
  expect(a.anchor.original).toEqual(near.anchor.original || near.anchor);   // the words may have moved it before it was first read
  // the page draws the mark at the lamp, not on the wall 1.2 m away
  await expect.poll(() => page.evaluate(([id, p]) => window.__glossy.markers.get(id).mesh.position.distanceTo({ x: p.x, y: p.y, z: p.z }), [near.id, a.anchor]), { timeout: 10_000 }).toBeLessThan(0.05);
  // the note 70 degrees right stays on the wall
  expect(b.transcript).toMatch(/lamp/i);
  expect(b.anchor).toEqual(far.anchor);
  expect(b.anchor.objectId).toBe('wall-east');
  expect(b.anchor.original).toBeUndefined();
  expect(b.anchor.by).not.toBe('words');
});

// The cone is for what the head is aimed at while the person speaks. A controller's ray places and picks exactly as
// before: these values were recorded on the code before the cone was added.
test('in the headset: a controller aimed beside a thin object places its note and picks marks exactly as before the head cone', async ({ page, request }) => {
  test.setTimeout(120_000);
  const { project } = await thinRoom(page, request, 'xr-thin-controller', [LAMP], { hands: false });
  const aim = (deg) => page.evaluate((deg) => { const c = window.__xr.controllers.right, a = (deg * Math.PI) / 360; c.position.set(0, 1.6, 0.6); c.quaternion.set(0, Math.sin(a), 0, Math.cos(a)); }, deg);
  const placed = [];
  for (const deg of [5, 20]) {
    await aim(deg); await page.waitForTimeout(400);
    const n = await markerCount(page);
    await page.evaluate(() => window.__xr.controllers.right.updateButtonValue('trigger', 1));
    await expect.poll(() => status(page), { timeout: 10_000 }).toMatch(/recording/);
    await page.waitForTimeout(1000);
    await page.evaluate(() => window.__xr.controllers.right.updateButtonValue('trigger', 0));
    await expect.poll(() => markerCount(page), { timeout: 10_000 }).toBe(n + 1);
    placed.push((await listAnnotations(request, project.id)).at(-1).anchor);
  }
  expect(placed.map((a) => a.objectId)).toEqual(['wall-north', 'wall-north']);
  expect(placed.map((a) => [a.x, a.y, a.z].map((v) => +v.toFixed(3)))).toEqual([[-0.315, 1.6, -3], [-1.31, 1.6, -3]]);
  // picking: the controller where the head stands, turned 0, 3, 5 and 20 degrees from the lamp, with the two marks in the scene
  const picks = [];
  for (const deg of [0, 3, 5, 20]) { await aim(deg); await page.waitForTimeout(300); picks.push(await page.evaluate(() => { const g = window.__glossy, c = [0, 1].map((i) => g.renderer.xr.getController(i)).find((x) => x.userData.handedness === 'right'); const id = g.aimMarker(c); return id ? [...g.markers.keys()].indexOf(id) : null; })); }
  expect(picks).toEqual([null, 0, 0, 1]);   // the first mark is 5 degrees left of the lamp: 0 degrees is outside the 4 degree pick cone
});

// Travel into a hollow thing (16 Dec 2026: in a house model the emulated wearer pushed into a 0.68 m brazier and stood
// inside it). The wall check ran at hip height, a metre up, and passed over it; the check for low things looked straight
// down and, over an open bowl, met only its bottom. A basin here: an open box 0.68 m tall whose near side is 0.75 m from
// the head. A push and a step both stop short of it, and the log names it.
const BASIN = { name: 'basin', centre: [0, 0.34, -0.6], size: [1.2, 0.68, 0.9], open: true };
test('in the headset: a push and a step stop at an open basin instead of going into it, and the log names what was in the way', async ({ page, request }) => {
  test.setTimeout(90_000);
  const { project, face } = await thinRoom(page, request, 'xr-travel-basin', [BASIN]);
  const headZ = () => page.evaluate(() => { const c = window.__glossy.renderer.xr.getCamera(), p = c.position.clone(); c.getWorldPosition(p); return p.z; });
  const moves = async () => { await page.evaluate(() => window.__glossy.log.flush()); return (await (await request.get(`${API}/api/projects/${project.id}/events`)).json()).filter((e) => e.kind === 'move').map((e) => e.data); };
  await face(0); await page.waitForTimeout(300);
  // scooter: the push stops at the basin's near side, z = -0.15, a body's width short of it
  await page.evaluate(() => { const el = document.querySelector('#locoMode'); el.value = 'scooter'; el.dispatchEvent(new Event('change')); });
  await page.evaluate(() => window.__glossy.microgesture('left', 'swipe-right'));
  await expect.poll(async () => (await drawn(page)).held + ' ' + (await drawn(page)).status, { timeout: 5000 }).toContain(t('status.inTheWay'));
  await page.waitForTimeout(2500);
  const z1 = await headZ();
  expect(z1).toBeGreaterThan(-0.15 + 0.2);      // not in the basin
  expect(z1).toBeLessThan(0.6);                  // but it did go forward until the basin
  expect((await moves()).at(-1)).toMatchObject({ kind: 'push', blocked: true, blockedBy: 'basin' });
  // steps: a step from the same place is refused, and says what by
  await page.evaluate(() => { const el = document.querySelector('#locoMode'); el.value = 'steps'; el.dispatchEvent(new Event('change')); });
  await page.waitForTimeout(1200);               // past the time in which a second swipe is read as the first one's return stroke
  await page.evaluate(() => window.__glossy.microgesture('left', 'swipe-right'));
  await expect.poll(() => status(page), { timeout: 5000 }).toBe(t('status.inTheWay'));
  expect(await headZ()).toBeCloseTo(z1, 1);
  expect((await moves()).at(-1)).toMatchObject({ kind: 'step', by: 0, blocked: true, blockedBy: 'basin' });
});

// Leaning over a closed low thing (a chest, a table) puts the knee-height check inside it. The models are drawn on both
// sides, so the inside of the chest would be in the way of every step. A face the check leaves is not in the way: with
// the head over a 0.6 m chest, a step back is a whole step.
const CHEST = { name: 'chest', centre: [0, 0.3, 0.6], size: [0.8, 0.6, 0.8] };
test('in the headset: with the head over a closed chest, a step back is not refused by the inside of the chest', async ({ page, request }) => {
  test.setTimeout(90_000);
  const { project, face } = await thinRoom(page, request, 'xr-travel-lean', [CHEST]);
  const moves = async () => { await page.evaluate(() => window.__glossy.log.flush()); return (await (await request.get(`${API}/api/projects/${project.id}/events`)).json()).filter((e) => e.kind === 'move').map((e) => e.data); };
  await face(0); await page.waitForTimeout(300);
  await page.evaluate(() => { const el = document.querySelector('#locoMode'); el.value = 'steps'; el.dispatchEvent(new Event('change')); });
  await page.waitForTimeout(300);
  const z0 = await page.evaluate(() => window.__glossy.rig.position.z);
  await page.evaluate(() => window.__glossy.microgesture('left', 'swipe-left'));   // a step back, out from over the chest
  await expect.poll(() => page.evaluate(() => window.__glossy.rig.position.z), { timeout: 5000 }).toBeGreaterThan(z0 + 0.9);
  const last = (await moves()).at(-1);
  expect(last).toMatchObject({ kind: 'step', by: -1 });
  expect(last.blocked).toBeUndefined(); expect(last.shortenedBy).toBeUndefined();
});

// Talk mode (21 Dec 2026): in the always-on recording, speech goes to the chat as a message instead of becoming a note,
// and an operator message sent with `speak: true` is played in the headset.
const chatRows = async (request, project) => (await request.get(`${API}/api/projects/${project.id}/chat`)).json();

test('the URL: ?name= fills the name field and ?talk=1 ticks talk mode for that visit only', async ({ page, request }) => {
  await openProject(page, request, 'talk-url', '&talk=1&name=Guest%20Speaker');
  expect(await page.inputValue('#author')).toBe('Guest Speaker');
  expect(await page.isChecked('#talkMode')).toBe(true);
  expect(await page.evaluate(() => window.__glossy.talkMode)).toBe(true);
  expect(await page.isChecked('#consent')).toBe(false);          // consent stays a deliberate tick
  // the visit's parameter is not stored: the same page without it opens with talk mode off, and the name kept
  await openProject(page, request, 'talk-url-2');
  expect(await page.isChecked('#talkMode')).toBe(false);
  expect(await page.inputValue('#author')).toBe('Guest Speaker');
  // the setting itself is stored like the others (the dev handle ticks the box and sends its change event)
  await page.evaluate(() => { window.__glossy.talkMode = true; });
  await openProject(page, request, 'talk-url-3');
  expect(await page.isChecked('#talkMode')).toBe(true);
});

test('in the headset, talk mode: speech becomes a chat message with no gesture and no note; with talk mode off the same speech makes a note', async ({ page, request }) => {
  test.setTimeout(120_000);
  const { project, mic, events } = await alwaysRecording(page, request, 'xr-talk', '&talk=1');
  expect(await page.evaluate(() => window.__glossy.talkMode)).toBe(true);
  // the fake microphone is already speaking: a message begins by itself
  await expect.poll(() => listeningToMessage(page), { timeout: 15_000 }).toBe(true);
  expect(await status(page)).toMatch(/^listening to you…/);
  await page.waitForTimeout(1500);
  await mic(false);                                            // the person stops; the pause sends the message
  await expect.poll(async () => (await events()).some((e) => e.kind === 'chat:sent'), { timeout: 15_000 }).toBe(true);
  const rows = await chatRows(request, project);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ role: 'visitor' });
  expect(rows[0].audioUrl).toMatch(/^\/audio\//);
  let ev = await events();
  expect(ev.find((e) => e.kind === 'chat:listen').data).toMatchObject({ via: 'talk' });
  expect(ev.find((e) => e.kind === 'chat:sent').data.ms).toBeGreaterThan(1500);
  expect(ev.some((e) => e.kind === 'record:start' || e.kind === 'record:saved')).toBe(false);
  await page.waitForTimeout(2000);
  expect(await markerCount(page)).toBe(0);
  expect(await listAnnotations(request, project.id)).toHaveLength(0);

  // talk mode off: the same speech is a note again
  await page.evaluate(() => { window.__glossy.talkMode = false; });
  await mic(true);
  await expect.poll(() => status(page), { timeout: 15_000 }).toMatch(/^talking…/);
  await page.waitForTimeout(1200);
  await mic(false);
  await expect.poll(() => markerCount(page), { timeout: 15_000 }).toBe(1);
  ev = await events();
  expect(ev.filter((e) => e.kind === 'record:saved')).toHaveLength(1);
  expect(ev.filter((e) => e.kind === 'chat:listen')).toHaveLength(1);   // still only the first message
  expect(ev.find((e) => e.kind === 'setting' && e.data.talkMode === false)).toBeTruthy();
  expect(await chatRows(request, project)).toHaveLength(1);
});

test('in the headset, talk mode: an operator message sent with speak: true gets its audio, plays once, and no message begins while it plays', async ({ page, request }) => {
  test.skip(process.platform !== 'darwin' || !fs.existsSync('/usr/bin/say'), 'needs the macOS say command on the serving machine');
  test.setTimeout(120_000);
  const { project, mic, events } = await alwaysRecording(page, request, 'xr-talk-reply', '&talk=1');
  await mic(false);                                            // silence until the reply plays
  await page.waitForTimeout(2500);
  await expect.poll(() => listeningToMessage(page), { timeout: 10_000 }).toBe(false);
  const posted = await request.post(`${API}/api/projects/${project.id}/chat`, { data: { text: 'Yes, I can hear you. Tell me more about the lamp on the table, and what happened to it.', speak: true } });
  expect(posted.status()).toBe(201);
  const row = await posted.json();
  expect(row.audioUrl).toBe(null);                             // the text goes out at once; the audio follows
  await expect.poll(async () => (await chatRows(request, project)).find((r) => r.id === row.id)?.audioUrl, { timeout: 10_000 }).toMatch(/^\/audio\/.+\.m4a$/);
  await expect.poll(() => page.evaluate(() => window.__glossy.chat.spoken), { timeout: 10_000 }).toMatchObject({ count: 1, lastId: row.id, playing: true });
  expect((await page.evaluate(() => window.__glossy.chat.spoken)).volume).toBeCloseTo(0.6, 5);   // the speakVolume setting's default, as the reply's gain
  await mic(true);                                             // the person talks over the reply: nothing records until it is over
  await page.waitForFunction(() => !window.__glossy.chat.spoken.playing, null, { timeout: 20_000, polling: 20 });
  await expect.poll(() => listeningToMessage(page), { timeout: 10_000 }).toBe(true);   // and after it the voice begins a message
  const ev = await events();
  const spoken = ev.filter((e) => e.kind === 'chat:spoken');
  expect(spoken).toHaveLength(1);
  expect(spoken[0].data.id).toBe(row.id);
  expect(spoken[0].data.ms).toBeGreaterThan(2000);
  const listen = ev.filter((e) => e.kind === 'chat:listen');
  expect(listen.length).toBeGreaterThan(0);
  const heldUntil = spoken[0].t + spoken[0].data.ms + 500;
  console.log(`reply ${spoken[0].data.ms} ms; first message began ${Math.round(listen[0].t - spoken[0].t)} ms after the reply started`);
  expect(listen.every((e) => e.t < spoken[0].t || e.t >= heldUntil - 50), JSON.stringify(listen.map((e) => e.t - spoken[0].t))).toBe(true);
  expect(listen.filter((e) => e.t >= spoken[0].t)[0].t).toBeGreaterThanOrEqual(heldUntil - 50);
  expect(await page.evaluate(() => window.__glossy.chat.messages.find((m) => m.role === 'operator')?.text)).toMatch(/hear you/);
  await page.waitForTimeout(1000);
  expect(await page.evaluate(() => window.__glossy.chat.spoken.count)).toBe(1);   // the row came twice (text, then audio); spoken once
});

test('in the headset, talk mode: a reply whose audio never arrives does not keep the wearer unheard; the next message begins within about 12 s', async ({ page, request }) => {
  test.skip(process.platform !== 'darwin' || !fs.existsSync('/usr/bin/say'), 'needs the macOS say command on the serving machine');
  test.setTimeout(120_000);
  await page.route(/\/audio\/[^/?]+\.m4a$/, () => new Promise(() => {}));   // the reply's audio: the request is never answered
  const { project, mic, events } = await alwaysRecording(page, request, 'xr-talk-hang', '&talk=1');
  await mic(false);
  await page.waitForTimeout(2500);
  await expect.poll(() => listeningToMessage(page), { timeout: 10_000 }).toBe(false);
  const row = await (await request.post(`${API}/api/projects/${project.id}/chat`, { data: { text: 'Can you hear me?', speak: true } })).json();
  await expect.poll(async () => (await chatRows(request, project)).find((r) => r.id === row.id)?.audioUrl, { timeout: 10_000 }).toMatch(/\.m4a$/);
  const t0 = Date.now();
  await mic(true);                                             // the wearer talks while the reply hangs
  await expect.poll(() => listeningToMessage(page), { timeout: 15_000, intervals: [100] }).toBe(true);
  const waited = Date.now() - t0;
  console.log(`hung reply: message began ${waited} ms after its audio URL arrived`);
  expect(waited).toBeLessThan(12_500);
  const ev = await events();
  expect(ev.find((e) => e.kind === 'chat:spoken-failed')?.data).toMatchObject({ id: row.id });
  expect(ev.some((e) => e.kind === 'chat:spoken')).toBe(false);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('in the headset, talk mode: a steady tone above the pause level does not hold a message open; it is sent at 45 s', async ({ page, request }) => {
  test.setTimeout(150_000);
  // The microphone is a sine tone the test turns on and off: silent at first, so the page takes the room as quiet,
  // then at about 0.28 on the page's meter, above the fixed pause level of 0.06, without a break.
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const ctx = new AudioContext(), osc = ctx.createOscillator(), gain = ctx.createGain(), out = ctx.createMediaStreamDestination();
      osc.frequency.value = 220; gain.gain.value = 0; osc.connect(gain).connect(out); osc.start();
      window.__tone = (on) => { gain.gain.value = on ? 0.1 : 0; };
      return out.stream;
    };
  });
  const { events } = await alwaysRecording(page, request, 'xr-talk-cap', '&talk=1');
  await page.waitForTimeout(2500);
  expect(await listeningToMessage(page)).toBe(false);
  await page.evaluate(() => window.__tone(true));
  await expect.poll(() => listeningToMessage(page), { timeout: 10_000 }).toBe(true);
  await expect.poll(async () => (await events()).some((e) => e.kind === 'chat:sent'), { timeout: 70_000, intervals: [1000] }).toBe(true);
  const ev = await events();
  const cap = ev.find((e) => e.kind === 'chat:cap'), sent = ev.find((e) => e.kind === 'chat:sent');
  console.log(`tone: chat:cap at ${cap?.data.ms} ms, message ${sent.data.ms} ms`);
  expect(cap.data.ms).toBeGreaterThanOrEqual(45_000);
  expect(cap.data.ms).toBeLessThan(46_000);
  expect(sent.data.ms).toBeGreaterThanOrEqual(45_000);
});

test('in the headset, talk mode: a reply whose sound never ends is stopped 2 s past its length, and the wearer is heard again', async ({ page, request }) => {
  test.skip(process.platform !== 'darwin' || !fs.existsSync('/usr/bin/say'), 'needs the macOS say command on the serving machine');
  test.setTimeout(120_000);
  const { project, mic, events } = await alwaysRecording(page, request, 'xr-talk-stuck', '&talk=1');
  await mic(false);
  await page.waitForTimeout(2500);
  const row = await (await request.post(`${API}/api/projects/${project.id}/chat`, { data: { text: 'One moment, please.', speak: true } })).json();
  await expect.poll(() => page.evaluate(() => window.__glossy.chat.spoken), { timeout: 15_000, intervals: [50] }).toMatchObject({ count: 1, lastId: row.id, playing: true });
  // the audio context suspended under the reply, as a headset browser may do: its sound never ends, so onEnded never fires
  await page.evaluate(() => window.__glossy.camera.children.find((c) => c.type === 'AudioListener').context.suspend());
  await page.waitForFunction(() => !window.__glossy.chat.spoken.playing, null, { timeout: 15_000, polling: 50 });
  await page.evaluate(() => window.__glossy.camera.children.find((c) => c.type === 'AudioListener').context.resume());
  const ev = await events();
  const spoken = ev.find((e) => e.kind === 'chat:spoken'), stuck = ev.find((e) => e.kind === 'chat:spoken-stuck');
  expect(stuck?.data).toMatchObject({ id: row.id, context: 'suspended' });
  const after = stuck.t - spoken.t;
  console.log(`stuck reply: ${spoken.data.ms} ms long, stopped ${Math.round(after)} ms after it began`);
  expect(after).toBeGreaterThanOrEqual(spoken.data.ms + 2000);
  expect(after).toBeLessThan(spoken.data.ms + 2500);
  await mic(true);
  await expect.poll(() => listeningToMessage(page), { timeout: 10_000 }).toBe(true);   // heard again
});

// A recorder's stop event comes a little after stop(). Until 24 Dec 2026 a pinch in that gap began a second recorder, which
// the end of the first note left running with no owner, and the first note lost its sound.
test('in the headset with hands: a pinch held while the note before is still stopping begins its note after that; both keep their sound, and the late one ends at its release', async ({ page, request }) => {
  await page.addInitScript(() => {                             // the recorder's stop event comes 400 ms late
    const d = Object.getOwnPropertyDescriptor(MediaRecorder.prototype, 'onstop');
    Object.defineProperty(MediaRecorder.prototype, 'onstop', { ...d, set(f) { d.set.call(this, f && ((e) => setTimeout(() => f.call(this, e), 400))); } });
    const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (c) => { await new Promise((r) => setTimeout(r, window.__micMs || 0)); return get(c); };   // and the microphone opens as late as the test says
  });
  const project = await openProject(page, request, 'xr-stop-gap');
  try {
    await prepareRecording(page, 'Speaker');
    await page.evaluate(() => { window.__xr.primaryInputMode = 'hand'; document.querySelector('#recordMode').value = 'pinch'; });
    await page.locator('#VRButton').click();
    await page.waitForFunction(() => window.__glossy.renderer.xr.isPresenting, null, { timeout: 15_000 });
    await expect.poll(() => page.evaluate(() => window.__glossy.handsPresent), { timeout: 10_000 }).toBe(true);
    const aimDown = (yaw) => page.evaluate((yaw) => { const h = window.__xr.hands.right, y = yaw / 2, p = -Math.PI / 8; h.position.set(0.2, 1.3, 0.3); h.quaternion.set(Math.cos(y) * Math.sin(p), Math.sin(y) * Math.cos(p), -Math.sin(y) * Math.sin(p), Math.cos(y) * Math.cos(p)); }, yaw);
    const hold = (on) => page.evaluate((on) => window.__xr.hands.right.updatePinchValue(on ? 1 : 0), on);
    const recording = () => page.evaluate(() => window.__glossy.recorder.isRecording);
    await aimDown(0); await frames(page, 5);
    await hold(true);
    await expect.poll(() => status(page), { timeout: 10_000 }).toMatch(/^recording/);
    await page.waitForTimeout(1500);
    await page.evaluate(() => new Promise((done) => {          // let go, and pinch again as soon as the recorder has been told to stop
      const g = window.__glossy, h = window.__xr.hands.right, s = g.renderer.xr.getSession();
      h.updatePinchValue(0);
      const look = () => { if (g.recorder.isRecording) return s.requestAnimationFrame(look); h.updatePinchValue(1); done(); };
      s.requestAnimationFrame(look);
    }));
    await expect.poll(async () => (await listAnnotations(request, project.id)).length, { timeout: 10_000 }).toBe(1);
    await page.waitForTimeout(1000);
    expect(await recording()).toBe(true);                      // the second pinch is still held, and its note runs
    await hold(false);
    await expect.poll(async () => (await listAnnotations(request, project.id)).length, { timeout: 10_000 }).toBe(2);
    expect(await recording()).toBe(false);
    await page.evaluate(() => window.__glossy.log.flush());
    const ev = await (await request.get(`${API}/api/projects/${project.id}/events`)).json();
    expect(ev.filter((e) => e.kind === 'record:blocked').map((e) => [e.data.reason, e.data.held])).toEqual([['still stopping', true]]);
    expect(ev.filter((e) => e.kind === 'record:late-start')).toHaveLength(1);
    const heard = await page.evaluate(async (urls) => Promise.all(urls.map(async (url) => (await new AudioContext().decodeAudioData(await (await fetch(url)).arrayBuffer())).duration)), (await listAnnotations(request, project.id)).map((n) => n.audioUrl));
    expect(Math.max(...heard)).toBeGreaterThan(1.2); expect(Math.min(...heard)).toBeGreaterThan(0.7);   // the stored sounds, decoded
    // three pinches on the chat panel while the microphone is still opening leave nothing recording
    await page.evaluate(async () => {                          // toggle is what a pinch on the panel calls
      const g = window.__glossy, wait = (ms) => new Promise((r) => setTimeout(r, ms));
      g.recorder.release(); window.__micMs = 600;
      g.chat.toggle(); await wait(100); g.chat.toggle(); await wait(100); g.chat.toggle();
    });
    await page.waitForTimeout(1500);
    expect(await recording()).toBe(false);
    expect(await page.evaluate(() => window.__glossy.chat.listening)).toBe(false);
    await aimDown(-Math.PI / 7); await frames(page, 5);        // beside the new marks, which a pinch would play
    await hold(true);
    await expect.poll(() => status(page), { timeout: 10_000 }).toMatch(/^recording/);
    await page.waitForTimeout(800);
    await hold(false);
    await expect.poll(async () => (await listAnnotations(request, project.id)).length, { timeout: 10_000 }).toBe(3);
  } finally {
    await page.goto('about:blank');
    await request.delete(`${API}/api/projects/${project.id}`);
  }
});

// While a press waits, its hand can go and come back. It has not held the pinch all the time then, and no release comes.
test('in the headset with hands: a hand that goes away and comes back open while its pinch waits for the recorder begins no note', async ({ page, request }) => {
  await page.addInitScript(() => {                             // the recorder's stop event comes 800 ms late
    const d = Object.getOwnPropertyDescriptor(MediaRecorder.prototype, 'onstop');
    Object.defineProperty(MediaRecorder.prototype, 'onstop', { ...d, set(f) { d.set.call(this, f && ((e) => setTimeout(() => f.call(this, e), 800))); } });
  });
  const project = await openProject(page, request, 'xr-gone-in-gap');
  try {
    await prepareRecording(page, 'Speaker');
    await page.evaluate(() => { window.__xr.primaryInputMode = 'hand'; document.querySelector('#recordMode').value = 'pinch'; });
    await page.locator('#VRButton').click();
    await page.waitForFunction(() => window.__glossy.renderer.xr.isPresenting, null, { timeout: 15_000 });
    await expect.poll(() => page.evaluate(() => window.__glossy.handsPresent), { timeout: 10_000 }).toBe(true);
    await page.evaluate(() => { const h = window.__xr.hands.right; h.position.set(0.2, 1.3, 0.3); h.quaternion.set(-0.3826834, 0, 0, 0.9238795); });
    await frames(page, 5);
    const left = await page.evaluate(() => new Promise((done) => {
      const g = window.__glossy, s = g.renderer.xr.getSession(), h = window.__xr.hands.right;
      const some = (n, then) => (n ? s.requestAnimationFrame(() => some(n - 1, then)) : then());
      const when = (is, then) => (is() ? then() : s.requestAnimationFrame(() => when(is, then)));
      h.updatePinchValue(1);
      when(() => g.recorder.isRecording, () => setTimeout(() => {
        h.updatePinchValue(0);
        when(() => !g.recorder.isRecording, () => { h.updatePinchValue(1); some(3, () => { h.connected = false; some(3, () => { h.updatePinchValue(0); h.connected = true; setTimeout(() => done(g.recorder.isRecording), 2500); }); }); });
      }, 900));
    }));
    expect(left).toBe(false);
    expect(await listAnnotations(request, project.id)).toHaveLength(1);
    await page.evaluate(() => window.__glossy.log.flush());
    const ev = await (await request.get(`${API}/api/projects/${project.id}/events`)).json();
    expect(ev.filter((e) => e.kind === 'record:blocked').map((e) => e.data.reason)).toEqual(['still stopping']);   // the press did come in the gap
    expect(ev.filter((e) => e.kind === 'record:late-start')).toHaveLength(0);
  } finally {
    await page.goto('about:blank');
    await request.delete(`${API}/api/projects/${project.id}`);
  }
});
