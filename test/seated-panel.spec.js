// What the page tells a wearer who sits on a chair with the hands mostly out of sight, in an emulated headset (IWER): on the
// headset panel, on the flat page before the wearer enters, and in the scene. The tests read the rows drawn on the panel, the marks
// in the scene and what the server stored.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { API, openProject, uploadAsset, prepareRecording, markerCount, listAnnotations } from './helpers.js';
import { roomObj } from './fixtures/scenes.mjs';
import { writeToneWav } from './fixtures/tone.js';
import { t } from '../shared/strings.js';

test.beforeEach(async ({ page }) => {
  await page.addInitScript({ path: 'node_modules/iwer/build/iwer.js' });
  await page.addInitScript(() => {
    const dev = new IWER.XRDevice(IWER.metaQuest3);
    dev.installRuntime({ forceInstall: true });
    dev.primaryInputMode = 'hand';
    // on a chair, the head on the pot of the default room, 2.1 m away
    const pitch = -0.13; dev.position.set(0, 1.2, 0.9); dev.quaternion.set(Math.sin(pitch / 2), 0, 0, Math.cos(pitch / 2));
    window.__xr = dev;
  });
});

const drawn = (page) => page.evaluate(() => window.__glossy.xrPanel.drawn);
const field = (page, id, value) => page.evaluate(([id, value]) => { const e = document.querySelector('#' + id); if (e.type === 'checkbox') e.checked = value; else e.value = value; e.dispatchEvent(new Event('change')); }, [id, value]);   // the flat page is not clickable while the headset presents
const handsSeen = (page, on) => page.evaluate((on) => { for (const s of ['left', 'right']) window.__xr.hands[s].connected = on; }, on);
const handsPresent = (page) => page.evaluate(() => window.__glossy.handsPresent);
const mute = (page, off) => page.evaluate((on) => { for (const track of window.__glossy.recorder.stream.getAudioTracks()) track.enabled = on; }, !off);   // the test browser's microphone speaks all the time
async function enter(page) {
  await page.locator('#VRButton').click();
  await page.waitForFunction(() => window.__glossy.renderer.xr.isPresenting, null, { timeout: 15_000 });
}
/** What the server holds of this project: notes, and pieces of session sound. */
async function stored(request, project) {
  const parts = await (await request.get(`${API}/api/projects/${project.id}/session-audio`)).json();
  return { notes: (await listAnnotations(request, project.id)).length, pieces: parts.reduce((n, p) => n + p.pieces, 0) };
}
/** The panel says `notice` first, in a colour of its own, and nothing on it speaks of listening or of keeping words. */
async function saysNotRecording(page, notice) {
  await expect.poll(async () => (await drawn(page)).notice, { timeout: 10_000 }).toBe(notice);
  const p = await page.evaluate(() => {
    const { rows, mesh } = window.__glossy.xrPanel, picture = mesh.material.map.image, px = picture.getContext('2d').getImageData(0, 0, picture.width, picture.height).data;
    let amber = 0; for (let i = 0; i < px.length; i += 4) if (px[i] > 230 && Math.abs(px[i + 1] - 181) < 20 && px[i + 2] < 80 && px[i + 3] > 230) amber++;
    return { visible: mesh.visible, first: rows[0].kind, text: rows.map((r) => r.l).join(' '), amber };
  });
  expect(p.visible).toBe(true);
  expect(p.first).toBe('notice');
  expect(p.amber).toBeGreaterThan(500);
  for (const key of ['hint.leaveSession', 'hint.answerSession', 'status.alwaysListening']) expect(p.text).not.toContain(t(key));
}

for (const [lacks, author, consent] of [['name', '', true], ['consent', 'Seated', false], ['nameAndConsent', '', false]]) {
  test(`in the headset, always recording: without the ${lacks} the panel says first that nothing is recorded and why, and nothing is stored; once it is there the line goes`, async ({ page, request }) => {
    test.setTimeout(90_000);
    const project = await openProject(page, request, 'seated-' + lacks);
    if (author) { await page.fill('#author', author); await page.locator('#author').dispatchEvent('change'); }
    if (consent) await page.check('#consent');
    await enter(page);
    await expect.poll(() => handsPresent(page), { timeout: 10_000 }).toBe(true);
    await saysNotRecording(page, t('notRecording.' + lacks));
    await page.waitForTimeout(5000);                             // the microphone goes on speaking
    await saysNotRecording(page, t('notRecording.' + lacks));    // and the line stays
    expect(await stored(request, project)).toEqual({ notes: 0, pieces: 0 });
    await field(page, 'author', 'Seated'); await field(page, 'consent', true);
    await expect.poll(async () => (await drawn(page)).notice, { timeout: 15_000 }).toBe('');
    await expect.poll(async () => (await stored(request, project)).pieces, { timeout: 15_000 }).toBeGreaterThan(0);
  });
}

/** Enters with the name and the consent given, the microphone silent and no hand in view, and remembers whether the page ever saw one. */
async function enterWithNoHand(page, request, name) {
  const project = await openProject(page, request, name);
  await prepareRecording(page, 'Seated');
  await page.waitForFunction(() => window.__glossy.recorder.stream, null, { timeout: 10_000 });
  await mute(page, true);
  await handsSeen(page, false);
  await page.evaluate(() => { window.__sawHand = false; setInterval(() => { if (window.__glossy.handsPresent) window.__sawHand = true; }, 10); });
  await enter(page);
  return project;
}

test('in the headset, always recording: with no hand ever in view the session is recorded and a remark becomes a note', async ({ page, request }) => {
  test.setTimeout(90_000);
  const project = await enterWithNoHand(page, request, 'seated-no-hand');
  await expect.poll(() => page.evaluate(() => window.__glossy.session.listening), { timeout: 15_000 }).toBe(true);
  await expect.poll(async () => { const { notice, sign } = await drawn(page); return { notice, sign }; }, { timeout: 5000 }).toEqual({ notice: '', sign: t('status.alwaysListening') });   // the panel is drawn a frame after the recording begins
  await remark(page, 1500);
  await expect.poll(async () => (await stored(request, project)).pieces, { timeout: 15_000 }).toBeGreaterThan(1);
  const notes = await listAnnotations(request, project.id);
  expect(notes).toHaveLength(1);
  expect((notes[0].anchor.original || notes[0].anchor).objectId).toBe('pot');   // where the head was aimed
  expect(notes[0].durationMs).toBeGreaterThan(1000);
  const sound = await request.get(API + notes[0].audioUrl);
  expect(sound.ok()).toBe(true);
  expect((await sound.body()).length).toBeGreaterThan(1000);
  expect((await drawn(page)).notice).toBe('');
  expect(await page.evaluate(() => window.__sawHand)).toBe(false);
});

test('in the headset, always recording: with no hand in view a question asks for an answer by voice, not for a trigger', async ({ page, request }) => {
  const project = await enterWithNoHand(page, request, 'seated-no-hand-question');
  await request.patch(`${API}/api/projects/${project.id}`, { data: { script: { questions: [{ text: 'What stood here?' }] } } });
  await field(page, 'interview', true);
  await expect.poll(async () => (await drawn(page)).hint, { timeout: 15_000 }).toBe(t('hint.answerSession'));
  expect(await page.evaluate(() => window.__sawHand)).toBe(false);
});

test('in the headset, always recording: controllers that the headset reports late stop everything when no hand was seen, and the running note is kept', async ({ page, request }) => {
  test.setTimeout(90_000);
  const project = await enterWithNoHand(page, request, 'seated-late-controllers');
  await expect.poll(() => page.evaluate(() => window.__glossy.session.listening), { timeout: 15_000 }).toBe(true);
  await mute(page, false);
  await expect.poll(() => page.evaluate(() => window.__glossy.session.speaking), { timeout: 15_000, intervals: [50] }).toBe(true);
  await page.waitForTimeout(1500);
  await page.evaluate(() => { window.__xr.primaryInputMode = 'controller'; });   // the microphone goes on speaking
  await expect.poll(() => markerCount(page), { timeout: 10_000 }).toBe(1);
  await saysNotRecording(page, t('notRecording.controller'));
  expect(await page.evaluate(() => window.__glossy.session.audio.on)).toBe(false);
  await page.waitForTimeout(1500);                               // the last piece arrives
  const then = await stored(request, project);
  await page.waitForTimeout(4000);
  expect(await stored(request, project)).toEqual(then);          // nothing more is kept
  expect(then.notes).toBe(1);
  // and the trigger records
  await page.evaluate(() => window.__xr.controllers.right.updateButtonValue('trigger', 1));
  await expect.poll(async () => (await drawn(page)).status, { timeout: 10_000 }).toMatch(/^recording/);
  await page.waitForTimeout(1000);
  await page.evaluate(() => window.__xr.controllers.right.updateButtonValue('trigger', 0));
  await expect.poll(() => markerCount(page), { timeout: 10_000 }).toBe(2);
});

test('in the headset, always recording: the panel names a microphone that does not open, and one that is blocked', async ({ page, request }) => {
  test.setTimeout(90_000);
  await page.addInitScript(() => {                               // the browser's answer to the page's request for the microphone, held until the test gives it
    navigator.mediaDevices.getUserMedia = () => new Promise((_, no) => { window.__refuse = () => no(new DOMException('refused by the test', 'NotAllowedError')); });
  });
  const project = await openProject(page, request, 'seated-microphone');
  await prepareRecording(page, 'Seated');
  await enter(page);
  await saysNotRecording(page, t('notRecording.mic'));
  await page.evaluate(() => { window.__again = setInterval(() => window.__refuse(), 50); });   // now, and each time the page asks again
  await saysNotRecording(page, t('notRecording.micBlocked'));
  expect(await stored(request, project)).toEqual({ notes: 0, pieces: 0 });
});

test('in the headset, always recording: with controllers from the start the panel says to hold the trigger', async ({ page, request }) => {
  const project = await openProject(page, request, 'seated-controllers');
  await prepareRecording(page, 'Seated');
  await page.evaluate(() => { window.__xr.primaryInputMode = 'controller'; });
  await enter(page);
  await saysNotRecording(page, t('notRecording.controller'));
  await page.waitForTimeout(3000);
  expect(await stored(request, project)).toEqual({ notes: 0, pieces: 0 });
  // while the trigger is held a note is recorded, and the line is away
  await page.evaluate(() => window.__xr.controllers.right.updateButtonValue('trigger', 1));
  await expect.poll(async () => { const d = await drawn(page); return d.notice === '' && /^recording/.test(d.status); }, { timeout: 10_000 }).toBe(true);
  await page.waitForTimeout(1000);
  await page.evaluate(() => window.__xr.controllers.right.updateButtonValue('trigger', 0));
  await expect.poll(() => markerCount(page), { timeout: 10_000 }).toBe(1);
  await saysNotRecording(page, t('notRecording.controller'));
});

test('in the headset, always recording: with no project open the panel and the flat page say so', async ({ page }) => {
  await page.route(/\/api\/projects$/, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }));   // a server with no project
  await page.goto('/');
  await expect(page.locator('#enterNote')).toHaveText(t('notRecording.page.project'));
  await prepareRecording(page, 'Seated');
  await enter(page);
  await saysNotRecording(page, t('notRecording.project'));
});

test('the flat page: a readable line above the enter button says what is missing, and follows the fields as they change', async ({ page, request }) => {
  await openProject(page, request, 'seated-flat');
  const note = page.locator('#enterNote');
  await expect(page.locator('#VRButton')).toBeVisible();
  await expect(note).toBeVisible();
  await expect(note).toHaveText(t('notRecording.page.nameAndConsent'));
  const look = await page.evaluate(() => { const n = document.getElementById('enterNote'), s = getComputedStyle(n), a = n.getBoundingClientRect(), b = document.getElementById('VRButton').getBoundingClientRect(), h = document.getElementById('hud').getBoundingClientRect(); return { size: parseFloat(s.fontSize), color: s.color, gap: b.top - a.bottom, off: Math.abs((a.left + a.right - b.left - b.right) / 2), clear: a.left > h.right || a.top > h.bottom }; });
  expect(look.size).toBeGreaterThanOrEqual(16);
  expect(look.color).toBe('rgb(255, 181, 46)');
  expect(look.gap, JSON.stringify(look)).toBeGreaterThan(0); expect(look.gap).toBeLessThan(40);   // just above the button
  expect(look.off).toBeLessThan(2);                              // and centred on it
  expect(look.clear, JSON.stringify(look)).toBe(true);           // not under the controls
  await page.locator('#author').pressSequentially('S');          // typed, the field not yet left
  await expect(note).toHaveText(t('notRecording.page.consent'));
  await page.check('#consent');
  await expect(note).toBeHidden();
  await page.locator('#author').fill('');
  await expect(note).toHaveText(t('notRecording.page.name'));
});

/** In the headset with the name and the consent given, hands seen, and the microphone silent: the page only listens. */
async function listening(page, request, name) {
  const project = await openProject(page, request, name);
  await listeningIn(page);
  return project;
}
/** The same, in the project that is open already. */
async function listeningIn(page) {
  await prepareRecording(page, 'Seated');
  await page.waitForFunction(() => window.__glossy.recorder.stream, null, { timeout: 10_000 });   // the consent tick opened the microphone
  await mute(page, true);
  await enter(page);
  await expect.poll(() => handsPresent(page), { timeout: 10_000 }).toBe(true);
  await expect.poll(() => page.evaluate(() => window.__glossy.session.listening), { timeout: 15_000 }).toBe(true);
}
test('in the headset, always recording: from the first seconds the panel says to look at something and talk about it, and it never asks for the name, which is filled in', async ({ page, request }) => {
  test.setTimeout(90_000);
  await page.addInitScript(() => {                               // every text drawn on the panel from its first frame on, with the time since recording began
    window.__texts = []; let from = 0;
    setInterval(() => {
      const g = window.__glossy; if (!g?.renderer?.xr.isPresenting) return;
      if (!from && g.session.listening) from = performance.now();
      const text = Object.values(g.xrPanel.drawn).join(' '), last = window.__texts.at(-1);
      if (last?.text !== text || !last.from) window.__texts.push({ ms: from ? performance.now() - from : 0, from, text });
    }, 20);
  });
  await listening(page, request, 'seated-no-name-prompt');
  await page.waitForTimeout(35_000);
  const texts = await page.evaluate(() => window.__texts);
  expect(texts.filter((p) => /your name/i.test(p.text))).toEqual([]);
  const talk = texts.find((p) => p.from && p.text.includes(t('hint.leaveSession')));
  expect(talk, JSON.stringify(texts)).toBeTruthy();
  console.log(`the hint to talk came ${Math.round(talk.ms)} ms after recording began: "${talk.text}"`);
  expect(talk.ms).toBeLessThan(3000);
});

/** The aim mark in the scene: whether it is drawn, and how far it is from where the head's ray meets the scene. */
const aimMark = (page) => page.evaluate(() => { const g = window.__glossy, at = g.aimPoint(g.camera), p = g.cursor.position; return { drawn: g.cursor.visible && g.cursor.kind === 'aim', on: at.objectId, off: Math.hypot(p[0] - at.point.x, p[1] - at.point.y, p[2] - at.point.z) }; });

test('in the headset, always recording: the aim mark sits where the head is aimed whether or not a hand is in view', async ({ page, request }) => {
  test.setTimeout(90_000);
  await listening(page, request, 'seated-aim-mark');
  await expect.poll(async () => (await aimMark(page)).drawn, { timeout: 10_000 }).toBe(true);
  await handsSeen(page, false);                                  // into the lap, out of sight
  await expect.poll(() => handsPresent(page), { timeout: 10_000 }).toBe(false);
  await page.waitForTimeout(500);
  // on every sample for 6 s, which takes in fresh starts of the listening clip
  const seen = await page.evaluate(() => new Promise((done) => { const g = window.__glossy; let n = 0, on = 0; const id = setInterval(() => { n++; if (g.cursor.visible && g.cursor.kind === 'aim') on++; }, 20); setTimeout(() => { clearInterval(id); done({ n, on }); }, 6000); }));
  expect(seen.n).toBeGreaterThan(20);
  expect(seen.on, JSON.stringify(seen)).toBe(seen.n);
  const pot = await aimMark(page);
  expect(pot.on).toBe('pot');
  expect(pot.off, JSON.stringify(pot)).toBeLessThan(0.05);
  // the head turns: the mark goes with it
  await page.evaluate(() => { const a = 0.35; window.__xr.quaternion.set(0, Math.sin(a), 0, Math.cos(a)); });
  await expect.poll(async () => { const m = await aimMark(page); return m.on === 'walls' && m.drawn && m.off < 0.05; }, { timeout: 5000 }).toBe(true);
});

test('in the headset, always recording: controllers picked up take the aim mark away', async ({ page, request }) => {
  await listening(page, request, 'seated-aim-mark-controllers');
  await expect.poll(async () => (await aimMark(page)).drawn, { timeout: 10_000 }).toBe(true);
  await page.evaluate(() => { window.__xr.primaryInputMode = 'controller'; });
  await expect.poll(() => handsPresent(page), { timeout: 10_000 }).toBe(false);
  await expect.poll(async () => (await aimMark(page)).drawn, { timeout: 5000 }).toBe(false);   // a controller's note goes where its own ray points
  await page.waitForTimeout(1500);
  expect((await aimMark(page)).drawn).toBe(false);
});

/** The brightness (0 to 255) of a square of the picture around the aim mark, 32 pixels wide, against its corner. The pot is wider than the square, so the corner is the thing itself. */
async function aroundMark(page) {
  const at = await page.evaluate(() => {                         // where the first eye's picture has the mark, in pixels of the page
    const g = window.__glossy, eye = g.renderer.xr.getCamera().cameras[0], v = eye.viewport, p = g.camera.position.clone().fromArray(g.cursor.position).project(eye), c = g.renderer.domElement, r = c.getBoundingClientRect();
    return { x: r.left + (v.x + (p.x + 1) / 2 * v.z) * r.width / c.width, y: r.top + r.height - (v.y + (p.y + 1) / 2 * v.w) * r.height / c.height };
  });
  const png = (await page.screenshot({ clip: { x: Math.round(at.x) - 16, y: Math.round(at.y) - 16, width: 32, height: 32 } })).toString('base64');
  return page.evaluate(async (png) => {
    const img = await createImageBitmap(await (await fetch('data:image/png;base64,' + png)).blob()), c = new OffscreenCanvas(img.width, img.height).getContext('2d');
    c.drawImage(img, 0, 0); const d = c.getImageData(0, 0, img.width, img.height).data, l = [];
    for (let i = 0; i < d.length; i += 4) l.push(0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]);
    return { thing: Math.round(l[0]), darker: l.filter((v) => v < l[0] - 70).length, lighter: l.filter((v) => v > l[0] + 70).length };
  }, png);
}

test('in the headset, always recording: the aim mark can be seen on a white thing and on a black one', async ({ page, request }) => {
  await listening(page, request, 'seated-aim-mark-contrast');
  await expect.poll(async () => (await aimMark(page)).drawn, { timeout: 10_000 }).toBe(true);
  const paint = (white) => page.evaluate((white) => { window.__glossy.room.traverse((o) => { if (o.name === 'pot') { o.material.color.set(0); o.material.emissive.set(white ? 0xffffff : 0); o.material.metalness = 0; } }); }, white);
  await paint(true); await page.waitForTimeout(500);
  const white = await aroundMark(page);
  await paint(false); await page.waitForTimeout(500);
  const black = await aroundMark(page);
  console.log('the mark on white', JSON.stringify(white), 'and on black', JSON.stringify(black));
  expect(white.thing).toBeGreaterThan(240);
  expect(black.thing).toBeLessThan(60);
  expect(white.darker).toBeGreaterThan(40);
  expect(black.lighter).toBeGreaterThan(40);
});

/** One remark, `ms` long once the page has heard the voice; resolves when the page has drawn its note. */
async function remark(page, ms) {
  const n = await markerCount(page);
  await mute(page, false);
  await expect.poll(() => page.evaluate(() => window.__glossy.session.speaking), { timeout: 15_000, intervals: [50] }).toBe(true);
  await page.waitForTimeout(ms);
  await mute(page, true);
  await page.waitForFunction((n) => window.__glossy.markers.size > n, n, { timeout: 15_000, polling: 20 });
}

test('in the headset: a note just saved is drawn larger and bright for five seconds, and the aim mark keeps off it while the head stays on it', async ({ page, request }) => {
  test.setTimeout(90_000);
  await listening(page, request, 'seated-fresh-note');
  await remark(page, 1500);
  // the note's width as seen from the head, in degrees, its glow, and whether the aim mark is drawn, for 8 s
  const log = await page.evaluate(() => new Promise((done) => {
    const g = window.__glossy, [m] = g.markers.values(), eye = m.mesh.position.clone(), t0 = performance.now(), out = [];
    const id = setInterval(() => {
      g.camera.getWorldPosition(eye);
      out.push({ ms: performance.now() - t0, deg: 2 * Math.atan(m.mesh.scale.x * 0.06 / m.mesh.position.distanceTo(eye)) * 180 / Math.PI, glow: m.mesh.material.emissiveIntensity, aim: g.cursor.visible });
      if (performance.now() - t0 > 8000) { clearInterval(id); done(out); }
    }, 25);
  }));
  const early = log.filter((s) => s.ms > 700 && s.ms < 3500), late = log.filter((s) => s.ms > 6500);
  expect(early.length).toBeGreaterThan(10); expect(late.length).toBeGreaterThan(5);
  console.log(`a fresh note is ${early[0].deg.toFixed(2)} degrees wide, and ${late[0].deg.toFixed(2)} later`);
  expect(Math.min(...early.map((s) => s.deg))).toBeGreaterThan(3);
  expect(Math.min(...early.map((s) => s.glow))).toBe(1);
  expect(early.filter((s) => s.aim)).toEqual([]);
  expect(Math.max(...late.map((s) => s.deg))).toBeLessThan(1.6);
  expect(Math.max(...late.map((s) => s.glow))).toBeLessThan(0.7);
  expect(late.every((s) => s.aim)).toBe(true);
  // a second note, and the head turns away from it at once: the aim mark is there, on the wall
  await remark(page, 1500);
  await page.evaluate(() => { const a = 0.35; window.__xr.quaternion.set(0, Math.sin(a), 0, Math.cos(a)); });
  await expect.poll(async () => { const m = await aimMark(page); return m.drawn && m.on === 'walls'; }, { timeout: 2500, intervals: [100] }).toBe(true);
});

/** Records every panel drawn from now on: its rows, the transcript the page holds by then, the near note and the status line. */
const watchPanel = (page) => page.evaluate(() => {
  const g = window.__glossy, draw = g.xrPanel.draw, out = window.__panel = [];
  g.xrPanel.draw = (...a) => { draw(...a); const [m] = g.markers.values(); out.push({ at: performance.now(), kinds: g.xrPanel.rows.map((r) => r.kind), drawn: g.xrPanel.drawn, heard: m?.record.transcript || '', status: g.status, near: g.nearId }); };
});
const asOnPanel = (text) => '“' + (text.length > 70 ? text.slice(0, 69).trimEnd() + '…' : text) + '”';

test('in the headset, always recording: the words of a note two metres away come to the panel with the transcript, under the "saved" line, and stay at least 4 s', async ({ page, request }) => {
  test.skip(!process.env.GLOSSY_TEST_SPEECH, 'needs the macOS voice on the fake microphone');
  test.setTimeout(180_000);
  const project = await listening(page, request, 'seated-words');
  await watchPanel(page);
  await remark(page, 3500);
  await handsSeen(page, false);                                  // and the hands go back into the lap
  await expect.poll(() => page.evaluate(() => window.__panel.some((p) => p.drawn.words)), { timeout: 120_000 }).toBe(true);
  await page.waitForTimeout(6500);
  const log = await page.evaluate(() => window.__panel), first = log.findIndex((p) => p.drawn.words), last = log.findLastIndex((p) => p.drawn.words);
  const [note] = await listAnnotations(request, project.id);
  expect(note.transcript).toMatch(/lamp|table|broken/i);
  expect(await page.evaluate(() => { const g = window.__glossy, [m] = g.markers.values(); return m.mesh.position.distanceTo(g.camera.getWorldPosition(m.mesh.position.clone())); })).toBeGreaterThan(1.8);
  expect(log.every((p) => p.near === null)).toBe(true);          // too far for the label of a near note
  console.log(`words on the panel for ${Math.round(log[last].at - log[first].at)} ms; the status line said "${log[first].status}" when they came`);
  expect(first).toBe(log.findIndex((p) => p.heard));             // on the first panel drawn after the transcript came, whatever the status line holds
  expect(log[last].at - log[first].at).toBeGreaterThanOrEqual(4000);
  for (const p of log.slice(first, last + 1)) {                  // on each of them, without a break
    expect(p.drawn.words).toBe(asOnPanel(note.transcript));
    expect(p.drawn.held).toMatch(/^saved \S+ on pot/);
    expect(p.drawn.status).not.toMatch(/^saved/);                // the line is there once
    expect(p.kinds.indexOf('words')).toBe(p.kinds.lastIndexOf('held') + 1);   // right under it
  }
});

test('in the headset, always recording: when the words move the note to another thing, the panel names the thing it was moved to', async ({ page, request }) => {
  test.skip(!process.env.GLOSSY_TEST_SPEECH, 'needs the macOS voice on the fake microphone');
  test.setTimeout(180_000);
  const project = await openProject(page, request, 'seated-moved');
  const file = test.info().outputPath('room.obj');
  fs.writeFileSync(file, roomObj([{ name: 'lamp', centre: [0.3, 1.5, -2], size: [0.04, 0.6, 0.04] }]));
  const asset = await uploadAsset(page, request, project.id, file);
  await expect.poll(() => page.evaluate((id) => Object.keys(window.__glossy.loaded.get(id).asset.transform || {}).length, asset.id)).toBeGreaterThan(0);   // the page has placed it
  await page.evaluate(() => { window.__xr.position.set(0, 1.6, 0.6); window.__xr.quaternion.set(0, 0, 0, 1); });
  await listeningIn(page);
  // The head turns 18 degrees to the right: the wall is under its ray and the lamp 11 degrees beside it, too far for the head
  // and near enough for the words. It turns after entry, because at entry the page turns the room to face the way the head points.
  await page.evaluate(() => { const a = (-18 * Math.PI) / 360; window.__xr.quaternion.set(0, Math.sin(a), 0, Math.cos(a)); });
  await expect.poll(() => page.evaluate(() => { const g = window.__glossy, at = g.aimPoint(g.camera); return at.objectId === 'wall-north' && at.point.x > 1; }), { timeout: 5000 }).toBe(true);
  await watchPanel(page);
  await remark(page, 3500);
  await expect.poll(() => page.evaluate(() => window.__panel.some((p) => p.drawn.words)), { timeout: 120_000 }).toBe(true);
  await page.waitForTimeout(1000);
  const [note] = await listAnnotations(request, project.id);
  expect(note.transcript).toMatch(/lamp/i);
  expect(note.anchor).toMatchObject({ objectId: 'lamp', by: 'words', original: { objectId: 'wall-north' } });
  const log = await page.evaluate(() => window.__panel), shown = log.filter((p) => p.drawn.words);
  expect(log.some((p) => /^saved \S+ on wall-north/.test(p.drawn.status))).toBe(true);   // the first guess, at the save
  for (const p of shown) {
    expect(p.drawn.held).toMatch(/^saved \S+ on lamp/);
    expect(Object.values(p.drawn).join(' ')).not.toContain('wall-north');
  }
});

for (const late of [false, true]) {
  test(`in the headset, always recording: the words move the note from one named thing to another while the head stays on the first, the transcript comes ${late ? 'when the label of the note is up' : 'at once'}, and the panel names the thing the note is on now`, async ({ page, request }) => {
    test.skip(!process.env.GLOSSY_TEST_SPEECH, 'needs the macOS voice on the fake microphone');
    test.setTimeout(180_000);
    // The server's messages about a changed note are held back between the server and the page until the test lets them through.
    let holding = late; const heldBack = [];
    await page.routeWebSocket(/\/socket\.io\//, (ws) => {
      const server = ws.connectToServer();
      server.onMessage((m) => { if (holding && String(m).includes('annotation:updated')) heldBack.push(() => ws.send(m)); else ws.send(m); });
    });
    const project = await openProject(page, request, 'seated-moved-named');
    const file = test.info().outputPath('room.obj');
    fs.writeFileSync(file, roomObj([{ name: 'vase', centre: [0, 1.6, -0.5], size: [0.1, 0.24, 0.1] }, { name: 'lamp', centre: [0.17, 1.6, -0.5], size: [0.03, 0.1, 0.03] }]));
    const asset = await uploadAsset(page, request, project.id, file);
    await expect.poll(() => page.evaluate((id) => Object.keys(window.__glossy.loaded.get(id).asset.transform || {}).length, asset.id)).toBeGreaterThan(0);
    await page.evaluate(() => { window.__xr.position.set(0, 1.6, 0.6); window.__xr.quaternion.set(0, 0, 0, 1); });   // on the vase, 1 m away, the lamp 9 degrees beside it
    await listeningIn(page);
    await watchPanel(page);
    await remark(page, 3500);
    if (late) {                                                  // the "saved" line has gone, and the label of the note under the head is up
      await expect.poll(async () => (await drawn(page)).status, { timeout: 15_000 }).toMatch(/to play$/);
      await expect.poll(() => heldBack.length, { timeout: 60_000 }).toBeGreaterThan(0);
      expect((await drawn(page)).held).toBe('');
      holding = false; for (const send of heldBack) send();
    }
    await expect.poll(() => page.evaluate(() => window.__panel.some((p) => p.heard)), { timeout: 120_000 }).toBe(true);
    await page.waitForTimeout(6500);
    const [note] = await listAnnotations(request, project.id);
    expect(note.transcript).toMatch(/lamp/i);
    expect(note.anchor).toMatchObject({ objectId: 'lamp', by: 'words', original: { objectId: 'vase' } });
    const log = await page.evaluate(() => window.__panel), after = log.filter((p) => p.heard), named = after.filter((p) => /^saved \S+ on lamp/.test(p.drawn.held));
    expect(log.some((p) => /^saved \S+ on vase, with your hand movements/.test(p.drawn.status))).toBe(true);   // the first guess, at the save
    expect(named.length, JSON.stringify(after.map((p) => p.drawn))).toBeGreaterThan(0);
    expect(named[0]).toBe(after[0]);                             // on the first panel drawn after the transcript came
    expect(named.at(-1).at - named[0].at).toBeGreaterThanOrEqual(4000);
    for (const p of after) expect(Object.values(p.drawn).join(' ')).not.toMatch(/on vase/);
    for (const p of named) expect(Object.values(p.drawn).join(' ').split('“')).toHaveLength(2);   // the words are there once: under the line, or in the label
  });
}

// The hints about moving and turning follow the setting locoMode, stored before the page loads. `offer`: a value put among
// the options of the select while the document is read, before the page's own code runs, because a select takes no value
// that it does not offer.
async function wayOfMoving(page, stored, offer) {
  await page.addInitScript(([stored, offer]) => {
    localStorage.setItem('glossy.locoMode', stored);
    const add = new MutationObserver(() => { const select = document.getElementById('locoMode'); if (select) { add.disconnect(); select.add(new Option(offer, offer)); } });
    add.observe(document, { childList: true, subtree: true });
  }, [stored, offer]);
}
const wayNow = (page) => page.evaluate(() => window.__glossy.hud.locoMode.value);
const hintNow = async (page) => (await drawn(page)).hint;

test('in the headset, way of moving by arrows: for two minutes the panel says how to turn with the arrow and never speaks of a thumb', async ({ page, request }) => {
  test.setTimeout(180_000);
  await wayOfMoving(page, 'arrows', 'arrows');
  await listening(page, request, 'seated-arrows');
  expect(await wayNow(page)).toBe('arrows');
  await watchPanel(page);
  await page.waitForTimeout(120_000);
  const log = await page.evaluate(() => window.__panel.map((p) => Object.values(p.drawn).join(' ')));
  expect(log.length).toBeGreaterThan(100);
  expect(log.filter((s) => /thumb/i.test(s))).toEqual([]);
  expect(log.filter((s) => s.includes(t('hint.arrowTurn'))).length).toBeGreaterThan(log.length / 2);
  expect(await hintNow(page)).toBe(`${t('hint.leaveSession')} · ${t('hint.arrowTurn')}`);
});

test('in the headset, way of moving by arrows after moving by the thumb: the hints about the thumb go and the line about the arrows comes', async ({ page, request }) => {
  test.setTimeout(120_000);
  await wayOfMoving(page, 'hold', 'arrows');
  await listening(page, request, 'seated-hold-then-arrows');
  await field(page, 'thumbSource', 'meta');                      // the reading whose hint for turning follows the first move
  await expect.poll(() => hintNow(page), { timeout: 45_000, intervals: [500] }).toBe(`${t('hint.leaveSession')} · ${t('hint.holdTravel')}`);   // the thumb's hints, in a way of moving that has them
  const thumb = (along) => page.evaluate((along) => window.__glossy.thumbHold('right', { along, across: 0.02, off: 0.04 }), along);
  await thumb(0.05); await page.waitForTimeout(1200);
  await thumb(0.08); await page.waitForTimeout(500);
  await thumb(0.05);
  await expect.poll(() => hintNow(page), { timeout: 10_000 }).toBe(t('hint.holdTurn'));   // the wearer has moved: how to turn with the thumb, alone
  await field(page, 'locoMode', 'arrows');
  await expect.poll(() => hintNow(page), { timeout: 5000 }).toBe(`${t('hint.leaveSession')} · ${t('hint.arrowTurn')}`);
  await page.waitForTimeout(1000);
  expect(await hintNow(page)).toBe(`${t('hint.leaveSession')} · ${t('hint.arrowTurn')}`);
});

test('in the headset, a way of moving the page does not know: no hint about the thumb', async ({ page, request }) => {
  test.setTimeout(120_000);
  await wayOfMoving(page, 'something-new', 'something-new');
  await listening(page, request, 'seated-unknown-way');
  expect(await wayNow(page)).toBe('something-new');
  await expect.poll(() => hintNow(page), { timeout: 45_000, intervals: [500] }).toContain(t('hint.leaveSession'));
  expect(await hintNow(page)).toBe(t('hint.leaveSession'));
});

test('in the headset, in a pass over proposed notes: the panel asks whether a pink mark is right, and never says that what is said is kept as a note on a thing, before a remark or after it', async ({ page, request }) => {
  test.setTimeout(120_000);
  const { THINGS, roomFile, proposalsFor } = await import('./fixtures/derived-room.mjs');
  const project = await openProject(page, request, 'seated-derived-pass', '&derived=1'), file = test.info().outputPath('room.obj');
  fs.writeFileSync(file, roomFile());
  const asset = await uploadAsset(page, request, project.id, file);
  await expect.poll(() => page.evaluate((id) => Object.keys(window.__glossy.loaded.get(id).asset.transform || {}).length, asset.id)).toBeGreaterThan(0);
  expect((await request.post(`${API}/api/projects/${project.id}/proposals`, { data: proposalsFor(project) })).status()).toBe(201);
  await listeningIn(page);
  await expect.poll(() => page.evaluate(() => window.__glossy.derived.notes.length), { timeout: 10_000 }).toBeGreaterThan(0);   // the pink marks are there
  await page.evaluate((at) => {                                  // the head on the pot, from the chair of beforeEach
    const { x, y, z } = window.__xr.position, d = [at[0] - x, at[1] - y, at[2] - z], yaw = Math.atan2(-d[0], -d[2]) / 2, pitch = Math.atan2(d[1], Math.hypot(d[0], d[2])) / 2;
    window.__xr.quaternion.set(Math.cos(yaw) * Math.sin(pitch), Math.sin(yaw) * Math.cos(pitch), -Math.sin(yaw) * Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
  }, THINGS.pot.centre);
  await expect.poll(() => hintNow(page), { timeout: 10_000 }).toBe(`${t('hint.leaveDerived')} · ${t('hint.arrowTurn')}`);   // drawn whole
  await watchPanel(page);
  await remark(page, 2500);
  await expect.poll(async () => (await listAnnotations(request, project.id)).length, { timeout: 15_000 }).toBe(1);
  await page.waitForTimeout(3000);
  const [note] = await listAnnotations(request, project.id), lines = await page.evaluate(() => window.__panel.map((p) => Object.values(p.drawn).join(' ')));
  const on = (note.anchor.original || note.anchor).objectId;
  expect(on).toBeTruthy();                                       // the server holds the thing: the panel is what does not name it
  expect(lines.filter((l) => /saved \d/.test(l)).length, JSON.stringify(lines)).toBeGreaterThan(0);
  expect(lines.filter((l) => l.includes(` on ${on}`) || l.includes('as a note'))).toEqual([]);
});

test('in the headset, in a pass over proposed notes: while no pink mark is drawn, with no proposals and with none to keep, the panel speaks of no mark and promises no note; once marks are drawn it asks about them', async ({ page, request }) => {
  test.setTimeout(90_000);
  const { roomFile, proposalsFor } = await import('./fixtures/derived-room.mjs');
  const project = await openProject(page, request, 'seated-derived-none', '&derived=1'), file = test.info().outputPath('room.obj');
  fs.writeFileSync(file, roomFile());
  await uploadAsset(page, request, project.id, file);
  const load = async (over) => expect((await request.post(`${API}/api/projects/${project.id}/proposals`, { data: proposalsFor(project, over) })).status()).toBe(201);
  const marks = () => page.evaluate(() => window.__glossy.derived.notes.length), none = `${t('hint.leaveDerivedNoMarks')} · ${t('hint.arrowTurn')}`;
  await listeningIn(page);
  await expect.poll(() => hintNow(page), { timeout: 10_000 }).toBe(none);   // drawn whole
  const { remarks } = proposalsFor(project), read = page.waitForResponse((r) => /\/proposals$/.test(r.url()) && r.request().method() === 'GET');
  await load({ remarks: [{ ...remarks[0], id: 'not-kept', proposal: { ...remarks[0].proposal, keep: false } }] });
  await read;                                                    // the page has read them
  await page.waitForTimeout(1000);
  expect([await marks(), await hintNow(page)]).toEqual([0, none]);
  await load();
  await expect.poll(marks, { timeout: 10_000 }).toBeGreaterThan(0);
  await expect.poll(() => hintNow(page), { timeout: 5000 }).toBe(`${t('hint.leaveDerived')} · ${t('hint.arrowTurn')}`);
});

test('the flat page of a browser that has WebXR and no headset: no enter button shows, and no line about VR', async ({ context, request }) => {
  const page = await context.newPage();                          // without the emulated headset, which the other tests put into their own page
  await page.addInitScript(() => {                               // a test browser may come without WebXR: then this stands for one that has it, and says that it finds no headset
    window.__ownXr = 'xr' in navigator;
    if (!window.__ownXr) Object.defineProperty(navigator, 'xr', { value: Object.assign(new EventTarget(), { isSessionSupported: async () => false }) });
  });
  await openProject(page, request, 'seated-no-headset');
  await expect(page.locator('#VRButton')).toHaveText('VR NOT SUPPORTED');   // three.js has looked for a headset
  await expect(page.locator('#VRButton')).toBeHidden();
  console.log(`the test browser has WebXR of its own: ${await page.evaluate(() => window.__ownXr)}`);
  const frames = await page.evaluate(() => window.__glossy.frames);
  await expect.poll(() => page.evaluate(() => window.__glossy.frames), { timeout: 10_000 }).toBeGreaterThan(frames + 5);   // the page has had the time to write it
  await expect(page.locator('#enterNote')).toBeHidden();
  await expect(page.locator('#enterNote')).toHaveText('');
});

/** The panel's lines, whether its pixels have the colour of a warning and of a save, and the colour of the flat page's status line. */
const look = (page) => page.evaluate(() => {
  const { drawn, mesh } = window.__glossy.xrPanel, picture = mesh.material.map.image, px = picture.getContext('2d').getImageData(0, 0, picture.width, picture.height).data;
  const near = (i, rgb) => px[i + 3] > 230 && rgb.every((v, k) => Math.abs(px[i + k] - v) < 20);
  let warn = 0, green = 0; for (let i = 0; i < px.length; i += 4) { if (near(i, [255, 181, 46])) warn++; else if (near(i, [153, 255, 153])) green++; }
  return { status: drawn.status, held: drawn.held, warn: warn > 200, green: green > 20, flat: getComputedStyle(document.getElementById('statusText')).color };
});
const WARN = 'rgb(255, 181, 46)';

test('a save that fails, and a message that is not sent: the line is drawn in the colour of a warning on the headset panel and on the flat page, never in that of a save; the next save is drawn green again', async ({ page, request }) => {
  test.setTimeout(90_000);
  let refuse = true;
  await page.route(/\/api\/projects\/[^/]+\/(annotations|chat[^?]*)$/, (route) => (route.request().method() === 'POST' && refuse ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"refused by the test"}' }) : route.continue()));
  await listening(page, request, 'seated-save-fails');
  await mute(page, false);
  await expect.poll(() => page.evaluate(() => window.__glossy.session.speaking), { timeout: 15_000, intervals: [50] }).toBe(true);
  await page.waitForTimeout(1500);
  await mute(page, true);
  await expect.poll(async () => (await drawn(page)).status, { timeout: 15_000 }).toBe('save failed: refused by the test');
  expect(await look(page)).toEqual({ status: 'save failed: refused by the test', held: '', warn: true, green: false, flat: WARN });
  // a message that is not sent: its line is held above the line that replaces it
  const message = (what) => page.evaluate((what) => window.__glossy.chat[what](), what);
  await message('begin');
  await page.waitForFunction(() => window.__glossy.chat.listening && window.__glossy.recorder.isRecording, null, { timeout: 10_000 });
  await page.waitForTimeout(800);
  await message('end');
  await expect.poll(async () => (await drawn(page)).status, { timeout: 10_000, intervals: [50] }).toBe('message not sent: refused by the test');
  await message('begin');
  await expect.poll(() => look(page), { timeout: 2500, intervals: [50] }).toMatchObject({ status: expect.stringContaining(t('status.listening')), held: 'message not sent: refused by the test', warn: true });
  refuse = false;
  await message('end');
  await remark(page, 1500);
  // the "saved" line stands in the status row, or above the note's words once they have come
  await expect.poll(async () => { const { status, held, warn, green, flat } = await look(page); return { saved: /^saved /.test(held || status), warn, green, flatWarns: flat === WARN }; }, { timeout: 5000 }).toEqual({ saved: true, warn: false, green: true, flatWarns: false });
});

test('a note that is not deleted, a language that is not saved, and a consent that has to be given again: each line is drawn in the colour of a warning on the headset panel and on the flat page; a line that tells of no failure is not', async ({ page, request }) => {
  test.setTimeout(90_000);
  let refuse = true;
  await page.route(/\/api\/projects\//, (route) => (['DELETE', 'PATCH'].includes(route.request().method()) && refuse ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"refused by the test"}' }) : route.fallback()));
  const project = await openProject(page, request, 'seated-other-failures');
  await prepareRecording(page, 'Seated');
  await field(page, 'recordMode', 'pinch');                      // the panel then has no line about recording, whose colour is that of a warning too
  const wav = writeToneWav(test.info().outputPath('clip.wav'), 1);
  const res = await request.post(`${API}/api/projects/${project.id}/annotations`, { multipart: { audio: { name: 'clip.wav', mimeType: 'audio/wav', buffer: fs.readFileSync(wav) }, x: '0', y: '1.2', z: '4', author: 'Earlier', consent: 'true', durationMs: '1000' } });   // behind the wearer: its label never takes the line's place
  expect(res.ok()).toBe(true);
  await expect.poll(() => markerCount(page)).toBe(1);
  await enter(page);
  await page.waitForTimeout(7000);                               // the lines of the start, which are held for up to 6 s, are over
  const press = () => page.evaluate(() => document.querySelector('#annList .del').click());
  const says = (status, failed) => expect.poll(async () => { const { status, warn, green, flat } = await look(page); return { status, warn, green, flatWarns: flat === WARN }; }, { timeout: 5000, intervals: [50] }).toEqual({ status, warn: failed, green: !failed, flatWarns: failed });
  await press(); await says('click ✕ again to erase this clip', false);
  await press(); await says('delete failed: refused by the test', true);
  await field(page, 'language', 'tr'); await says('language not saved: refused by the test', true);
  refuse = false;
  await field(page, 'language', 'tr'); await says('transcription language: tr', false);
  await request.patch(`${API}/api/projects/${project.id}`, { data: { cloudFallback: true } });
  await says(t('consent.reset'), true);
  expect(await page.isChecked('#consent')).toBe(false);
});
