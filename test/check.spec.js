// The thumb check page (client/check.html) in an emulated Quest 3 with hands: the steps run in order, every frame is
// logged with both hands' joints, the log reaches the server, and the report script reads the emulated thumb holds back
// in the right order along the finger.
import { test, expect } from '@playwright/test';
import { API } from './helpers.js';
import { summarise } from './embodied/check-report.mjs';
import { checkSteps } from '../shared/check-steps.js';

test.beforeEach(async ({ page }) => {
  await page.addInitScript({ path: 'node_modules/iwer/build/iwer.js' });
  await page.addInitScript(() => {
    const dev = new IWER.XRDevice(IWER.metaQuest3);
    dev.installRuntime({ forceInstall: true });   // headless Chromium has a native navigator.xr that reports no device
    dev.position.set(0, 1.2, 0);                       // seated
    dev.primaryInputMode = 'hand';
    window.__xr = dev;
    // The emulated thumb follows the prompt the page shows (window.__check): on the hand the prompt names, the thumb tip
    // goes most of the way to the index fingertip for a tip hold and back past the index finger's first joint for a
    // knuckle hold; at rest it stays where the emulator's pose puts it. The left hand's turn prompts use the same two
    // places, turn right toward the tip and turn left toward the knuckle. Set after the emulator poses the hand each frame,
    // in the hand's own space, so the page reads it from the joints as it would on a headset.
    const priv = (obj, key) => Object.getOwnPropertySymbols(obj).map((k) => obj[k]).find((v) => v && typeof v === 'object' && key in v);
    const PLACE = { tip: 0.8, knuckle: -0.4, 'turn-right': 0.8, 'turn-left': -0.4 };
    for (const side of ['left', 'right']) {
      const x = dev.hands[side], base = Object.getPrototypeOf(x).updateHandPose;
      x.updateHandPose = function () {
        base.call(this);
        const c = window.__check, k = c && c.hand === side && c.phase === 'hold' ? PLACE[c.kind] : undefined;
        if (k === undefined) return;
        const m = (name) => priv(this.inputSource.hand.get(name), 'offsetMatrix').offsetMatrix;
        const prox = m('index-finger-phalanx-proximal'), tip = m('index-finger-tip'), thumb = m('thumb-tip');
        for (let i = 12; i < 15; i++) { const onFinger = prox[i] + k * (tip[i] - prox[i]); thumb[i] = onFinger + 0.25 * (thumb[i] - onFinger); }   // near the finger, a little toward where the thumb was
      };
    }
  });
});

test('the thumb check runs every step, logs both hands, and the report reads the tip and knuckle holds', async ({ page, request }) => {
  const steps = checkSteps();
  // the server refuses the page's first three batches: their frames must be sent again, not dropped
  let refused = 0; const sizes = [];
  await page.route('**/api/checks/**', (route) => {
    const body = route.request().postData() || '';
    if (route.request().method() === 'POST' && refused < 3) { refused++; return route.fulfill({ status: 500, body: 'refused by the test' }); }
    sizes.push(body.length);
    return route.continue();
  });
  await page.goto('/check.html?fast=1');
  const start = page.locator('#start');
  await expect(start).toBeEnabled();
  await start.click();
  await page.waitForFunction(() => window.__check.step >= 0, null, { timeout: 15_000 });
  // entry: two notes, and the panel at eye height 1.2 m straight ahead of the emulated head (at 0, 1.2, 0, looking along -z)
  expect(await page.evaluate(() => window.__check.toned)).toBe(true);
  const at = await page.evaluate(() => window.__check.panel);
  expect(Math.abs(at[0])).toBeLessThan(0.05); expect(Math.abs(at[1] - 1.2)).toBeLessThan(0.05); expect(Math.abs(at[2] + 1.2)).toBeLessThan(0.05);
  // the steps the page showed, sampled while it runs: the tip and knuckle holds come up on both hands
  const seen = await page.evaluate(() => new Promise((resolve) => {
    const kinds = new Set();
    const tick = () => { const c = window.__check; if (c.kind) kinds.add(`${c.hand} ${c.kind}`); if (c.done) resolve([...kinds]); else setTimeout(tick, 20); };
    tick();
  }));
  for (const k of ['right tip', 'right knuckle', 'left tip', 'left knuckle']) expect(seen).toContain(k);
  await expect.poll(() => page.evaluate(() => window.__check.saved), { timeout: 15_000 }).toBe(true);
  await expect(page.locator('#status')).toContainText('The check was saved');
  expect(await page.evaluate(() => window.__check.drawn)).toContain('The check was saved');

  const id = await page.evaluate(() => window.__check.id);
  expect(id).toMatch(/^check-\d{4}-\d\d-\d\dT[\d-]+Z$/);
  const res = await request.get(`${API}/api/checks/${id}`);
  expect(res.status()).toBe(200);
  const frames = (await res.text()).trim().split('\n').map((l) => JSON.parse(l));
  expect(frames.length).toBe(await page.evaluate(() => window.__check.posted));
  expect(await page.evaluate(() => [window.__check.failed, window.__check.pending])).toEqual([3, 0]);   // three refusals, nothing left unsent
  expect(new Set(frames.map((f) => `${f.step} ${f.t}`)).size).toBe(frames.length);                     // a batch sent again is stored once
  console.log(`check batches accepted: ${sizes.length}, largest ${Math.round(Math.max(...sizes) / 1024)} KB`);
  // frames for every step, in order, each with the prompt and hand of its step
  const stepsSeen = new Set(frames.map((f) => f.step));
  for (let i = 0; i < steps.length; i++) expect(stepsSeen.has(i), `frames for step ${i} (${steps[i].text})`).toBe(true);
  for (let i = 1; i < frames.length; i++) { expect(frames[i].step).toBeGreaterThanOrEqual(frames[i - 1].step); expect(frames[i].t).toBeGreaterThanOrEqual(frames[i - 1].t); }
  for (const f of frames) {
    expect(f.prompt).toBe(steps[f.step].text);
    expect(f.hand).toBe(steps[f.step].hand);
    expect(f.phase).toBe(steps[f.step].phase);
    expect(f.head).toHaveLength(7);
    for (const J of [f.l, f.r]) if (J !== null) { expect(J).toHaveLength(75); expect(J.every((n) => typeof n === 'number' && Number.isFinite(n))).toBe(true); }
  }
  expect(frames.filter((f) => f.l && f.r).length / frames.length).toBeGreaterThan(0.9);   // both emulated hands tracked throughout
  expect(frames.at(-1).phase).toBe('done');

  // the report: on each hand the tip hold sits further along the finger than rest, the knuckle hold less far
  const { get, turns } = summarise(frames);
  for (const hand of ['right', 'left']) {
    const rest = get(hand, 'rest').along.median, tip = get(hand, 'tip').along.median, knuckle = get(hand, 'knuckle').along.median;
    expect(tip, `${hand} tip ${tip} against rest ${rest}`).toBeGreaterThan(rest);
    expect(knuckle, `${hand} knuckle ${knuckle} against rest ${rest}`).toBeLessThan(rest);
  }
  expect(turns).toEqual({ 'turn-right': 'tip', 'turn-left': 'knuckle' });

  // A second of frames in the headset is about 100 KB, over the 64 KB a keepalive request may carry: the page sends its
  // batches as ordinary requests, and the server takes a batch that size.
  const big = Array.from({ length: 90 }, (_, i) => ({ ...frames.find((f) => f.l && f.r), t: 100000 + i }));
  const body = JSON.stringify({ frames: big });
  expect(body.length).toBeGreaterThan(64 * 1024);
  const bigRes = await request.post(`${API}/api/checks/${id}-big`, { data: body, headers: { 'content-type': 'application/json' } });
  expect(bigRes.status()).toBe(202);
  expect(((await (await request.get(`${API}/api/checks/${id}-big`)).text()).trim().split('\n'))).toHaveLength(90);
  // an id longer than 60 characters is refused rather than cut short onto another check's file
  expect((await request.post(`${API}/api/checks/check-${'1'.repeat(55)}`, { data: { frames: [{}] } })).status()).toBe(400);
});
