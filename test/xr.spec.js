// Headset path without a headset: IWER (Meta's Immersive Web Emulation Runtime)
// installs a fake navigator.xr before the app boots, we enter VR through the
// real VRButton, aim the emulated right controller, and record with its trigger.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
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
  await expect.poll(() => page.evaluate(() => window.__glossy.xrPanel.text)).toMatch(/1\/1 · Where did the family eat in summer\?/);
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
  await expect.poll(() => page.evaluate(() => window.__glossy.xrPanel.text)).toMatch(/all questions answered[\s\S]*saved/);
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
  await expect.poll(() => page.evaluate(() => window.__glossy.xrPanel.text)).toMatch(/1\/2 · Where did the family eat in summer\?[\s\S]*squeeze: hear the question/);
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
  expect(['status.savedOnWith', 'status.savedWith'].some((k) => asPattern(STRINGS.en[k], {}).test(savedStatus)), savedStatus).toBe(true);   // the line says the hands were recorded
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
  expect(went).toBeGreaterThan(0.4); expect(total).toBeGreaterThan(1.3); expect(total).toBeLessThan(2.1);   // one push carries about 1.8 m and has faded by four seconds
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
  await page.evaluate((g) => window.__glossy.microgesture('left', g), L.brake);   // brake
  await page.waitForTimeout(100);
  const c3 = await pose();
  await page.waitForTimeout(500);
  const c4 = await pose();
  expect(Math.hypot(c4.x - c3.x, c4.z - c3.z)).toBeLessThan(0.02);                                   // stopped
  // the log has the gestures and the moves
  await page.evaluate(() => window.__glossy.log.flush());
  const project = (await (await request.get(`${API}/api/projects`)).json()).find((p) => p.name === 'xr-thumb');
  const events = await (await request.get(`${API}/api/projects/${project.id}/events`)).json();
  expect(events.filter((e) => e.kind === 'input:microgesture')).toHaveLength(10);
  const moves = events.filter((e) => e.kind === 'move').map((e) => [e.data.kind, e.data.by]);
  expect(moves.slice(0, 3)).toEqual([['step', 1], ['turn', 30], ['step', -1]]);
  expect(moves.slice(3).map((m) => m[0])).toEqual(['push', 'push', 'turn', 'turn', 'turn', 'push']);
  expect(moves[3][1]).toBe(1.2); expect(moves[4][1]).toBeGreaterThanOrEqual(1.2); expect(moves.slice(5, 8).map((m) => m[1])).toEqual([30, 30, 15]); expect(moves[8][1]).toBe(0);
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
  await expect.poll(() => page.evaluate(() => window.__glossy.xrPanel.text)).toContain(t('hint.leaveMic'));
  expect(await page.evaluate(() => window.__glossy.xrPanel.text)).toContain(t('hint.travel'));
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
  await expect.poll(() => status(page), { timeout: 10_000 }).toMatch(/^saved .* on pot, with your hand movements$/);
});

// Design changes of 14 Dec 2026, after agents acting as visitors in an emulated headset: a wrist-microphone note
// attaches to the thing the head rested on while the person spoke, not to what it faced when the microphone came
// up; notes left on one spot are drawn apart; and travel stops at furniture lower than the wall check.
test('in the headset: a note attaches to the thing the head rests on while the person speaks, notes on one spot are drawn as a bunch, and a chest stops travel', async ({ page, request }) => {
  test.setTimeout(120_000);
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
  // The fake microphone says "The lamp on the table is broken", and the table was within 30 degrees of the head ray.
  // The notes were on the pot by the centre ray, and the table is not smaller than the pot: after transcription they
  // are still on the pot.
  if (!process.env.GLOSSY_TEST_SPEECH) return;
  await expect.poll(async () => (await listAnnotations(request, project.id)).every((a) => a.transcription.status === 'done'), { timeout: 120_000 }).toBe(true);
  const after = await listAnnotations(request, project.id);
  expect(after.some((a) => /table/i.test(a.transcript))).toBe(true);   // a short note may hold only part of the sentence
  expect(after.map((a) => a.anchor.objectId)).toEqual(['pot', 'pot', 'pot']);
  expect(after.every((a) => !a.anchor.original)).toBe(true);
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

  await expect.poll(() => status(page), { timeout: 15_000 }).toMatch(/talking about pot/);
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
  await expect.poll(() => status(page), { timeout: 10_000 }).toMatch(/talking about pot/);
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
  await expect.poll(() => status(page), { timeout: 10_000 }).toMatch(/talking about pot/);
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
  await expect.poll(() => status(page), { timeout: 10_000 }).toMatch(/talking about pot/);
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
async function alwaysRecording(page, request, name) {
  const project = await openProject(page, request, name);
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

test('in the headset, always recording: a message begun with the left pinch during a note ends and saves the note, and the message records', async ({ page, request }) => {
  test.setTimeout(90_000);
  const { events } = await alwaysRecording(page, request, 'xr-session-message');
  await expect.poll(() => status(page), { timeout: 15_000 }).toMatch(/talking about pot/);
  await page.waitForTimeout(1200);                             // a note long enough to be kept
  expect(await markerCount(page)).toBe(0);
  // the left pinch starts a message to the laptop, anywhere (see the selectstart handler)
  await page.evaluate(() => window.__xr.hands.left.updatePinchValue(1));
  await page.waitForTimeout(200);
  await page.evaluate(() => window.__xr.hands.left.updatePinchValue(0));
  await expect.poll(() => markerCount(page), { timeout: 10_000 }).toBe(1);
  await expect.poll(() => page.evaluate(() => window.__glossy.chat.listening), { timeout: 10_000 }).toBe(true);
  await expect.poll(() => page.evaluate(() => window.__glossy.recorder.isRecording), { timeout: 5000 }).toBe(true);
  await expect.poll(() => status(page), { timeout: 5000 }).toMatch(new RegExp('^' + t('status.listening')));   // followed by the seconds
  const ev = await events();
  expect(ev.find((e) => e.kind === 'record:end')?.data).toMatchObject({ reason: 'message', source: 'session' });
  expect(ev.some((e) => e.kind === 'chat:listen')).toBe(true);
  expect(ev.filter((e) => e.kind === 'record:saved')).toHaveLength(1);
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
  const panel = () => page.evaluate(() => window.__glossy.xrPanel.text);
  return { project, mic, events, panel };
}

test('in the headset, always recording: the panel asks for the name, and the first voice, one short word, is logged once as the wearer\'s voice sample', async ({ page, request }) => {
  test.setTimeout(90_000);
  const { project, mic, events, panel } = await enterMuted(page, request, 'xr-voice-sample');
  await expect.poll(panel, { timeout: 10_000 }).toContain(t('hint.sayName'));

  // the first voice is one short word: the microphone goes quiet about half a second after the voice began
  await mic(true);
  await expect.poll(() => page.evaluate(() => window.__glossy.session.speaking), { timeout: 15_000, intervals: [50] }).toBe(true);
  await page.waitForTimeout(400);
  await mic(false);
  await expect.poll(() => markerCount(page), { timeout: 10_000 }).toBe(1);   // an ordinary note
  await expect.poll(async () => (await events()).filter((e) => e.kind === 'session:voice-sample').length, { timeout: 10_000 }).toBe(1);
  await expect.poll(panel, { timeout: 5000 }).not.toContain(t('hint.sayName'));   // the normal hint is back

  // a second voice is a note and no second sample
  await mic(true);
  await expect.poll(() => status(page), { timeout: 10_000 }).toMatch(/talking about pot/);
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
  const { project, mic, events, panel } = await enterMuted(page, request, 'xr-voice-sample-question', async (p) => {
    await request.patch(`${API}/api/projects/${p.id}`, { data: { script: { questions: [{ text: question }, { text: 'What grew in the orchard?' }] } } });
    await expect(page.locator('#question')).toHaveText(/2 questions/);
    await page.check('#interview');
  });
  await expect.poll(panel, { timeout: 10_000 }).toContain(`1/2 · ${question}`);
  await expect.poll(panel, { timeout: 5000 }).toContain(t('hint.answerSession'));
  await page.waitForTimeout(1000);
  expect(await panel()).not.toContain(t('hint.sayName'));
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
  const { panel } = await enterMuted(page, request, 'xr-voice-sample-timeout');
  await expect.poll(panel, { timeout: 10_000 }).toContain(t('hint.sayName'));
  await expect.poll(panel, { timeout: 40_000, intervals: [1000] }).toContain(t('hint.leaveSession'));
  expect(await panel()).not.toContain(t('hint.sayName'));
  expect(await panel()).toContain(t('hint.travel'));
});

test('in the headset, always recording: a saved note carries the mean and peak level of its voiced part and the room\'s level, and so does its export', async ({ page, request }) => {
  test.setTimeout(90_000);
  const { project, mic } = await alwaysRecording(page, request, 'xr-note-levels');
  await expect.poll(() => status(page), { timeout: 15_000 }).toMatch(/talking about pot/);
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
async function thinRoom(page, request, name, boxes, { hands = true } = {}) {
  const project = await openProject(page, request, name);
  const file = test.info().outputPath('room.obj');
  fs.writeFileSync(file, roomObj(boxes));
  const asset = await uploadAsset(page, request, project.id, file);
  await expect.poll(() => page.evaluate((id) => Object.keys(window.__glossy.loaded.get(id).asset.transform || {}).length, asset.id)).toBeGreaterThan(0);
  await prepareRecording(page, 'Speaker');
  await page.waitForFunction(() => window.__glossy.recorder.stream, null, { timeout: 10_000 });
  const mic = (on) => page.evaluate((on) => { for (const t of window.__glossy.recorder.stream.getAudioTracks()) t.enabled = on; }, on);
  await mic(false);
  if (hands) await page.evaluate(() => { window.__xr.primaryInputMode = 'hand'; });
  await page.locator('#VRButton').click();
  await page.waitForFunction(() => window.__glossy.renderer.xr.isPresenting, null, { timeout: 15_000 });
  if (hands) await expect.poll(() => page.evaluate(() => window.__glossy.handsPresent), { timeout: 10_000 }).toBe(true);
  // yaw in degrees, positive to the left (towards -x), then pitch in degrees, positive up, at (0, 1.6, 0.6)
  const face = (yaw, pitch = 0) => page.evaluate(([yaw, pitch]) => { const d = window.__xr, y = (yaw * Math.PI) / 360, p = (pitch * Math.PI) / 360, cy = Math.cos(y), sy = Math.sin(y), cp = Math.cos(p), sp = Math.sin(p); d.position.set(0, 1.6, 0.6); d.quaternion.set(cy * sp, sy * cp, -sy * sp, cy * cp); d.hands.left.position.set(-0.3, 1.0, 0.4); }, [yaw, pitch]);
  // one note: the voice comes, goes on for `ms`, stops, and the note is saved
  const speak = async (ms = 1500) => {
    const n = await markerCount(page);
    await mic(true);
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

test('in the headset: a note about a thin object in front of a wall attaches to the object when the head is within 10 degrees of it, and to the wall beyond that; its words then move a note the cone placed, not one the ray placed', async ({ page, request }) => {
  test.setTimeout(240_000);
  const LAMP_LEFT = { name: 'lamp', centre: [-1, 1.5, -2], size: [0.1, 0.4, 0.1] };   // 20 degrees left of the vase, 0.4 m tall
  const { face, speak, transcribed, note } = await thinRoom(page, request, 'xr-thin', [VASE, LAMP_LEFT]);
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
  if (!process.env.GLOSSY_TEST_SPEECH) return;                 // the words below need the macOS voice on the fake microphone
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
  expect((await note(direct.id)).anchor).toEqual(direct.anchor);
  expect((await note(wall.id)).anchor).toEqual(wall.anchor);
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
  expect((await note(onCabinet.id)).anchor).toEqual(onCabinet.anchor);   // "lamp" and "table" name nothing near the cabinet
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
