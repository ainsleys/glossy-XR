// A headset that is put down, hidden, or goes to sleep while everything is recorded, in an emulated headset (IWER): the page
// stops storing sound and traces and says so. The rule is shared/headset-off.js. The emulated head is exactly still unless a
// test moves it, as a headset on a desk nearly is. The tests read what the server holds and what is drawn.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { API, openProject, prepareRecording, listAnnotations } from './helpers.js';
import { t } from '../shared/strings.js';

test.beforeEach(async ({ page }) => {
  await page.addInitScript({ path: 'node_modules/iwer/build/iwer.js' });
  await page.addInitScript(() => {
    const dev = new IWER.XRDevice(IWER.metaQuest3);
    dev.installRuntime({ forceInstall: true });
    dev.primaryInputMode = 'hand';
    const pitch = -0.13; dev.position.set(0, 1.2, 0.9); dev.quaternion.set(Math.sin(pitch / 2), 0, 0, Math.cos(pitch / 2));   // on the pot of the default room
    window.__xr = dev;
  });
});

const PAUSED = t('notRecording.paused'), ENDED = t('notRecording.page.headsetOff'), STOPPED = t('notRecording.page.framesStopped');
const drawn = (page) => page.evaluate(() => window.__glossy.xrPanel.drawn);
const presenting = (page) => page.evaluate(() => window.__glossy.renderer.xr.isPresenting);
const handsSeen = (page, on) => page.evaluate((on) => { for (const s of ['left', 'right']) window.__xr.hands[s].connected = on; }, on);
const mute = (page, off) => page.evaluate((on) => { for (const track of window.__glossy.recorder.stream.getAudioTracks()) track.enabled = on; }, !off);   // the test browser's microphone speaks all the time
const speaking = (page) => expect.poll(() => page.evaluate(() => window.__glossy.session.speaking), { timeout: 15_000, intervals: [50] }).toBe(true);

/** What the server holds of this project's headset sessions: bytes of sound, bytes of traces, and notes. */
async function stored(request, project) {
  const sum = async (what) => (await (await request.get(`${API}/api/projects/${project.id}/${what}`)).json()).reduce((n, f) => n + f.bytes, 0);
  return { sound: await sum('session-audio'), traces: await sum('traces'), notes: (await listAnnotations(request, project.id)).length };
}
/** The session log's lines of these kinds, in order, as "kind why-or-state". */
const lines = async (page, request, project, kinds) => (await eventsOf(page, request, project)).filter((e) => kinds.includes(e.kind)).map((e) => `${e.kind} ${e.data.why || e.data.state}`);
async function eventsOf(page, request, project) {
  await page.evaluate(() => window.__glossy.log.flush());
  return (await request.get(`${API}/api/projects/${project.id}/events?limit=5000`)).json();
}
/** Nothing more arrives at the server for `ms`, after two seconds in which the last pieces may. */
async function storesNothing(page, request, project, ms = 5000) {
  await page.waitForTimeout(2000);
  const then = await stored(request, project);
  await page.waitForTimeout(ms);
  expect(await stored(request, project)).toEqual(then);
  return then;
}
async function storesOn(page, request, project) {
  const then = await stored(request, project);
  await expect.poll(async () => { const now = await stored(request, project); return now.sound > then.sound && now.traces > then.traces; }, { timeout: 15_000 }).toBe(true);
}
/** Into the headset with the name and the consent given, the microphone silent, and the hands in view or not. The recording runs. `before`: run just before entry. */
async function sit(page, request, name, { hands = false, before = null } = {}) {
  const project = await openProject(page, request, name);
  await prepareRecording(page, 'Seated');
  await page.waitForFunction(() => window.__glossy.recorder.stream, null, { timeout: 10_000 });
  await mute(page, true);
  await handsSeen(page, hands);
  await before?.();
  await page.locator('#VRButton').click();
  await page.waitForFunction(() => window.__glossy.renderer.xr.isPresenting, null, { timeout: 15_000 });
  await page.evaluate(() => { window.__entered = performance.now(); });
  await expect.poll(() => page.evaluate(() => window.__glossy.session.listening), { timeout: 8000 }).toBe(true);
  return project;
}
const untilSecond = (page, s) => page.waitForFunction((s) => performance.now() - window.__entered > s * 1000, s, { timeout: 120_000 });
async function saysPaused(page, timeout = 15_000) {
  await expect.poll(async () => (await drawn(page)).notice, { timeout }).toBe(PAUSED);
  expect(await page.evaluate(() => { const { rows, mesh } = window.__glossy.xrPanel; return { visible: mesh.visible, first: rows[0].kind }; })).toEqual({ visible: true, first: 'notice' });
  expect((await drawn(page)).sign).not.toBe(t('status.alwaysListening'));
}

test('a headset with a still head, no hand and no speech for 10 s: no more sound or trace reaches the server, and the panel says that the recording is paused', async ({ page, request }) => {
  test.setTimeout(90_000);
  const project = await sit(page, request, 'off-still');
  await storesOn(page, request, project);
  await saysPaused(page);
  expect(await page.evaluate(() => performance.now() - window.__entered)).toBeGreaterThan(9000);
  await mute(page, false);                                       // somebody talks beside it
  const then = await storesNothing(page, request, project);
  expect(then.sound).toBeGreaterThan(0); expect(then.traces).toBeGreaterThan(0); expect(then.notes).toBe(0);
  expect(await lines(page, request, project, ['record:paused', 'record:resumed'])).toEqual(['record:paused still']);
});

test('a headset that was paused: when the head moves, sound and traces are stored again, the paused line goes and the panel says that it is recording again', async ({ page, request }) => {
  test.setTimeout(90_000);
  const project = await sit(page, request, 'off-moves');
  await saysPaused(page);
  await storesNothing(page, request, project, 3000);
  await page.evaluate(() => { window.__xr.position.x += 0.03; });
  await expect.poll(async () => { const d = await drawn(page); return `${d.notice}|${d.held || d.status}`; }, { timeout: 5000, intervals: [100] }).toBe(`|${t('status.recordingAgain')}`);
  await storesOn(page, request, project);
  expect(await lines(page, request, project, ['record:paused', 'record:resumed'])).toEqual(['record:paused still', 'record:resumed moved']);
});

/** The head moves out of a pause: the notice and the other lines of the panel, looked at every 10 ms for `ms`, with whether the session's sound runs. */
const movesAndWatches = (page, ms) => page.evaluate((ms) => new Promise((done) => {
  const g = window.__glossy, from = performance.now(), seen = [];
  window.__xr.position.x += 0.03;
  const id = setInterval(() => {
    const d = g.xrPanel.drawn;
    seen.push({ ms: Math.round(performance.now() - from), notice: d.notice, line: `${d.held}|${d.status}`, sound: g.session.audio.on });
    if (performance.now() - from > ms) { clearInterval(id); done(seen); }
  }, 10);
}), ms);

test('a headset that was paused: the panel says that it is recording again only once it is, and never beside the line that it is not', async ({ page, request }) => {
  test.setTimeout(90_000);
  const project = await sit(page, request, 'off-says-again');
  await saysPaused(page);
  const paused = await storesNothing(page, request, project, 3000);
  const seen = await movesAndWatches(page, 3000), again = seen.filter((s) => s.line.includes(t('status.recordingAgain')));
  expect(seen.length).toBeGreaterThan(50);
  expect(again.filter((s) => s.notice)).toEqual([]);
  expect(again.length).toBeGreaterThan(0);
  console.log(`"recording again" came ${again[0].ms} ms after the head moved; ${seen.length} looks, ${again.length} with it`);
  expect(again[0].sound).toBe(true);
  expect(seen.filter((s) => s.notice === PAUSED).every((s) => s.ms < again[0].ms)).toBe(true);
  await expect.poll(async () => (await stored(request, project)).sound, { timeout: 5000 }).toBeGreaterThan(paused.sound);
});

test('a headset that was paused, and the consent taken away meanwhile: when the head moves the panel says that the consent is missing, and never that it is recording again', async ({ page, request }) => {
  test.setTimeout(90_000);
  await framesCanBeHeld(page);
  const project = await sit(page, request, 'off-no-consent');
  await saysPaused(page);
  const paused = await storesNothing(page, request, project, 1000);
  await page.evaluate(() => { const box = document.getElementById('consent'); box.checked = false; box.dispatchEvent(new Event('change')); });
  const seen = await movesAndWatches(page, 5000);
  expect(seen.filter((s) => s.line.includes(t('status.recordingAgain')))).toEqual([]);
  expect(seen.at(-1).notice).toBe(t('notRecording.consent'));
  expect((await stored(request, project)).sound).toBe(paused.sound);
  await sleeps(page);                                            // no recording ran any more, and none would have begun
  await expect(page.locator('#enterNote')).toHaveText(`${t('notRecording.page.vrFramesStopped')} ${t('notRecording.page.consent')}`);
});

test('a headset with a still head: a hand that comes into view at second 8 keeps the recording running', async ({ page, request }) => {
  test.setTimeout(90_000);
  const project = await sit(page, request, 'off-hand');
  await untilSecond(page, 8);
  await handsSeen(page, true);
  await untilSecond(page, 16);
  expect((await drawn(page)).notice).toBe('');
  await storesOn(page, request, project);
  expect(await lines(page, request, project, ['record:paused'])).toEqual([]);
});

// The test browser's microphone says one sentence over and over, which the server takes for a loop of the transcriber and
// gives no words for. So here the microphone is a stream of the test's own: silent, until it says these sentences once.
const REMARK = 'The kettle was always on the stove when we came home from school. My brother sat at the window and read the newspaper aloud. On Sundays the neighbours brought bread and honey for everybody. Later the whole family walked down to the river and swam. In the evening we picked apples in the garden.';
test('a headset with a still head and no hand: a remark longer than 10 s is not paused and is stored whole', async ({ page, request }) => {
  test.skip(!process.env.GLOSSY_TEST_SPEECH, 'needs the macOS voice');
  test.setTimeout(180_000);
  const wav = test.info().outputPath('remark.wav');
  execFileSync('say', ['--file-format=WAVE', '--data-format=LEI16@16000', '-o', wav, REMARK]);
  await page.addInitScript((sound) => {
    let ctx, out;
    navigator.mediaDevices.getUserMedia = async () => { ctx ||= new AudioContext(); out ||= ctx.createMediaStreamDestination(); return out.stream.clone(); };
    window.__say = async () => {
      const buffer = await ctx.decodeAudioData(await (await fetch('data:audio/wav;base64,' + sound)).arrayBuffer()), from = ctx.createBufferSource();
      window.__notices = []; const look = setInterval(() => window.__notices.push(window.__glossy.xrPanel.drawn.notice), 50);
      from.buffer = buffer; from.connect(out);
      from.onended = () => { clearInterval(look); window.__said = buffer.duration * 1000; };
      from.start();
    };
  }, fs.readFileSync(wav).toString('base64'));
  const project = await sit(page, request, 'off-speech');
  await mute(page, false);
  await untilSecond(page, 3);                                    // the page has heard the room
  await page.evaluate(() => window.__say());
  await page.waitForFunction(() => window.__said, null, { timeout: 40_000 });
  const said = await page.evaluate(() => window.__said);
  expect(said).toBeGreaterThan(13_000);
  await expect.poll(async () => (await stored(request, project)).notes, { timeout: 15_000 }).toBe(1);
  expect((await page.evaluate(() => window.__notices)).filter((n) => n)).toEqual([]);
  const [note] = await listAnnotations(request, project.id);
  expect(note.durationMs).toBeGreaterThan(said - 500);
  await expect.poll(async () => (await listAnnotations(request, project.id))[0].transcript, { timeout: 90_000 }).toBeTruthy();
  const [{ transcript }] = await listAnnotations(request, project.id);
  console.log(`${Math.round(said)} ms were said, the note is ${note.durationMs} ms long: "${transcript}"`);
  for (const word of [/stove/i, /window/i, /honey/i, /river/i, /apples/i, /garden/i]) expect(transcript).toMatch(word);   // from its first sentence to its last word
  await saysPaused(page);                                        // and 10 s after the remark the pause comes
  expect((await stored(request, project)).notes).toBe(1);
});

test('a headset with a still head and no hand in a room where people talk on and on: paused after 60 s, and the note that was running is stored', async ({ page, request }) => {
  test.setTimeout(180_000);
  const project = await sit(page, request, 'off-talk-near');
  await mute(page, false);
  await speaking(page);
  await untilSecond(page, 50);
  expect((await drawn(page)).notice).toBe('');
  await saysPaused(page, 30_000);
  expect(await page.evaluate(() => performance.now() - window.__entered)).toBeGreaterThan(58_000);
  await expect.poll(async () => (await stored(request, project)).notes, { timeout: 15_000 }).toBeGreaterThan(0);
  await storesNothing(page, request, project);
  const notes = await listAnnotations(request, project.id);
  expect(notes.reduce((ms, n) => ms + n.durationMs, 0)).toBeGreaterThan(40_000);
});

test('a headset that stays paused for 60 s: the page ends the headset session, the flat page says why until the next session, and nothing is stored after it', async ({ page, request }) => {
  test.setTimeout(180_000);
  const project = await sit(page, request, 'off-ended');
  await saysPaused(page);
  await page.waitForTimeout(50_000);
  expect(await presenting(page)).toBe(true);
  await expect.poll(() => presenting(page), { timeout: 20_000 }).toBe(false);
  const note = page.locator('#enterNote');
  await expect(note).toBeVisible();
  await expect(note).toHaveText(ENDED);
  await mute(page, false);
  await storesNothing(page, request, project);
  await page.evaluate(() => { window.__xr.position.x += 0.5; });
  await handsSeen(page, true);                                   // it is picked up: still nothing, until the button is pressed
  await storesNothing(page, request, project, 3000);
  expect(await lines(page, request, project, ['record:paused', 'record:resumed', 'xr:ended-by-page'])).toEqual(['record:paused still', 'xr:ended-by-page still']);
  await page.locator('#VRButton').click();
  await expect.poll(() => presenting(page), { timeout: 15_000 }).toBe(true);
  await expect(note).toBeHidden();
  await storesOn(page, request, project);
});

test('a headset session in which nothing was recorded, because the consent box is not ticked: when the page ends it, the flat page says that the headset session ended, not a recording, and what is missing', async ({ page, request }) => {
  test.setTimeout(60_000);
  await framesCanBeHeld(page);
  const project = await openProject(page, request, 'off-nothing-recorded'), note = page.locator('#enterNote'), missing = t('notRecording.page.consent');
  await page.fill('#author', 'Seated'); await page.locator('#author').dispatchEvent('change');
  await expect(note).toHaveText(missing);
  await page.locator('#VRButton').click();
  await expect.poll(async () => (await presenting(page)) && (await drawn(page)).notice, { timeout: 15_000 }).toBe(t('notRecording.consent'));
  await page.evaluate(() => window.__holdFrames(true));
  await page.waitForTimeout(6000);
  await page.evaluate(() => window.__holdFrames(false));
  await expect.poll(() => presenting(page), { timeout: 5000 }).toBe(false);
  await expect(note).toHaveText(`${t('notRecording.page.vrFramesStopped')} ${missing}`);
  expect((await stored(request, project)).sound).toBe(0);
});

/** No frame comes for 6 s, as when the headset sleeps, and the page ends the headset session at the first one after it. */
async function sleeps(page) {
  await page.evaluate(() => window.__holdFrames(true));
  await page.waitForTimeout(6000);
  await page.evaluate(() => window.__holdFrames(false));
  await expect.poll(() => presenting(page), { timeout: 5000 }).toBe(false);
}
for (const [what, line, held] of [['a note that ended before', 'vrFramesStopped', false], ['a note that is cut by it', 'framesStopped', true]]) {
  test(`a headset that sleeps, with pinch and hold and ${what}: the flat page says that the ${held ? 'recording' : 'headset session'} ended`, async ({ page, request }) => {
    test.setTimeout(60_000);
    await framesCanBeHeld(page);
    const project = await openProject(page, request, 'off-pinched-note'), notes = async () => (await stored(request, project)).notes;
    await prepareRecording(page, 'Seated');
    await page.waitForFunction(() => window.__glossy.recorder.stream, null, { timeout: 10_000 });
    await page.evaluate(() => { const e = document.getElementById('recordMode'); e.value = 'pinch'; e.dispatchEvent(new Event('change')); });
    await page.locator('#VRButton').click();
    await expect.poll(() => page.evaluate(() => window.__glossy.renderer.xr.isPresenting && window.__glossy.handsPresent), { timeout: 15_000 }).toBe(true);
    const pinch = (on) => page.evaluate((on) => window.__xr.hands.right.updatePinchValue(on ? 1 : 0), on);
    const recording = () => page.evaluate(() => window.__glossy.recorder.isRecording);
    await pinch(true);
    await expect.poll(recording, { timeout: 10_000 }).toBe(true);
    await page.waitForTimeout(1500);
    if (!held) { await pinch(false); await expect.poll(notes, { timeout: 15_000 }).toBe(1); expect(await recording()).toBe(false); }
    await sleeps(page);
    await expect(page.locator('#enterNote')).toHaveText(t(`notRecording.page.${line}`));
    await expect.poll(notes, { timeout: 15_000 }).toBe(1);
  });
}

test('a headset that sleeps and whose microphone the browser ends first, while everything is recorded: the flat page says that the recording ended', async ({ page, request }) => {
  test.setTimeout(60_000);
  await framesCanBeHeld(page);
  const project = await sit(page, request, 'off-microphone-first', { hands: true });
  await storesOn(page, request, project);
  await page.evaluate(() => { window.__holdFrames(true); for (const track of window.__glossy.recorder.stream.getTracks()) track.stop(); });
  await expect.poll(() => page.evaluate(() => window.__glossy.session.audio.on), { timeout: 3000 }).toBe(false);   // before the page takes the headset for asleep
  await sleeps(page);
  await expect(page.locator('#enterNote')).toHaveText(STOPPED);
});

/** The browser gives the page no frame while the test holds them (window.__holdFrames). The emulated headset asks the browser for each of its frames. */
const framesCanBeHeld = (page) => page.addInitScript(() => {
  const ask = window.requestAnimationFrame.bind(window), held = [];
  let holding = false;
  window.requestAnimationFrame = (run) => ask((at) => { if (holding) held.push(run); else run(at); });
  window.__holdFrames = (on) => { holding = on; if (!on) for (const run of held.splice(0)) window.requestAnimationFrame(run); };
});

test('a headset that slept: the first frame after more than 5 s without one ends the headset session, and nothing is stored from it', async ({ page, request }) => {
  test.setTimeout(90_000);
  await framesCanBeHeld(page);
  const project = await sit(page, request, 'off-slept', { hands: true });
  await storesOn(page, request, project);
  await mute(page, false);
  await speaking(page);
  await page.waitForTimeout(1000);
  const { before, heldAt, session } = await page.evaluate(() => { window.__holdFrames(true); return { before: window.__glossy.frames, heldAt: performance.now(), session: window.__glossy.log.session }; });
  await page.waitForTimeout(8000);                               // the microphone goes on speaking
  const asleep = await storesNothing(page, request, project, 3000);
  expect(await page.evaluate(() => window.__glossy.frames)).toBeLessThanOrEqual(before + 1);
  expect(asleep.notes).toBe(1);                                  // the remark that was running
  await page.evaluate(() => window.__holdFrames(false));         // it wakes, the hands in view
  await expect.poll(() => presenting(page), { timeout: 5000 }).toBe(false);
  await expect(page.locator('#enterNote')).toHaveText(STOPPED);  // the whole line: not that it was put down, which the page cannot know here
  const { sound, notes } = await storesNothing(page, request, project);
  expect({ sound, notes }).toEqual({ sound: asleep.sound, notes: 1 });
  // frames gathered just before the sleep may still have come, and none from after it
  const trace = (await (await request.get(`${API}/api/projects/${project.id}/traces/${session}`)).text()).trim().split('\n').map((l) => JSON.parse(l).t);
  expect(Math.max(...trace)).toBeLessThanOrEqual(heldAt + 100);
  expect(await lines(page, request, project, ['record:paused', 'record:resumed', 'xr:ended-by-page'])).toEqual(['record:paused gap', 'xr:ended-by-page gap']);
});

test('a headset that slept and wakes without its network: the lines of the sleep and of the wake are stored once the network is back, in order and once', async ({ page, request }) => {
  test.setTimeout(90_000);
  await framesCanBeHeld(page);
  const project = await sit(page, request, 'off-wakes-offline', { hands: true });
  await page.evaluate(() => window.__glossy.log.flush());
  let down = true; const failed = [];
  await page.route(/\/api\/projects\/[^/]+\/events$/, (route) => { if (!down) return route.continue(); failed.push(Date.now()); return route.abort('internetdisconnected'); });
  await page.evaluate(() => window.__holdFrames(true));
  await page.waitForTimeout(8000);
  await page.evaluate(() => window.__holdFrames(false));         // it wakes
  await expect.poll(() => presenting(page), { timeout: 5000 }).toBe(false);
  await page.waitForTimeout(5000);
  const stored = async () => (await (await request.get(`${API}/api/projects/${project.id}/events?limit=5000`)).json());
  const told = (events) => events.filter((e) => ['record:paused', 'xr:ended-by-page', 'xr:end'].includes(e.kind)).map((e) => `${e.kind} ${e.data?.why || ''}`.trim());
  expect(told(await stored())).toEqual([]);
  expect(failed.length).toBeGreaterThan(0);
  down = false;                                                 // the network is back, and nobody touches the page
  await expect.poll(async () => told(await stored()), { timeout: 10_000 }).toEqual(['record:paused gap', 'xr:ended-by-page gap', 'xr:end']);
  const times = (await stored()).map((e) => e.t);
  expect(times).toEqual([...times].sort((a, b) => a - b));
});

test('every frame of the trace that the page gathered while the server did not answer for some seconds is stored, once and in order, and the log says why once', async ({ page, request }) => {
  test.setTimeout(90_000);
  // The time of each frame, written down as the page hands it to the sender, so what the server stores can be held against
  // what was gathered. The time between two stored frames cannot tell a lost frame from a slow moment of the machine.
  const project = await sit(page, request, 'off-trace-fails', { hands: true, before: () => page.evaluate(() => {
    const { sender } = window.__glossy.tracer, add = sender.add;
    window.__gathered = [];
    sender.add = function (project, frame) { window.__gathered.push(frame.t); return add.call(this, project, frame); };
  }) });
  await page.waitForTimeout(2000);
  let down = false; const failed = [];
  await page.route(/\/api\/projects\/[^/]+\/traces$/, (route) => { if (!down) return route.continue(); failed.push(Date.now()); return failed.length % 2 ? route.fulfill({ status: 503, body: '{}' }) : route.abort('internetdisconnected'); });
  const [from, session] = await page.evaluate(() => [performance.now(), window.__glossy.log.session]);
  down = true;
  await page.waitForTimeout(6500);
  down = false;
  const to = await page.evaluate(() => performance.now());
  expect(failed.length).toBeGreaterThan(3);
  const times = async () => (await (await request.get(`${API}/api/projects/${project.id}/traces/${session}`)).text()).trim().split('\n').map((l) => JSON.parse(l).t);
  // until no send is under way and no frame from before the server's return, or from the second after it, still waits
  const counts = await (await page.waitForFunction((until) => {
    const { sending, waiting, posted, failed, lost } = window.__glossy.tracer.sender, gathered = window.__gathered;
    return !sending && gathered.at(-1) > until && !(waiting[0]?.frame.t <= until) && { gathered: [...gathered], waiting: waiting.length, posted, failed, lost };
  }, to + 1000, { timeout: 15_000 })).jsonValue();
  const { gathered, waiting, posted, lost } = counts, held = gathered.filter((v) => v > from && v < to);
  const longest = (t) => Math.max(...t.slice(1).map((v, i) => v - t[i]));
  const kept = (await times()).slice(0, posted);                 // the sends go on: only what had been stored at that moment
  console.log(`${gathered.length} frames gathered, ${held.length} of them while the server did not answer, ${kept.length} stored, ${waiting} waiting, ${lost} lost; the longest step ${longest(gathered)} ms gathered and ${longest(kept)} ms stored; ${failed.length} sends failed`);
  expect(held.length).toBeGreaterThan(20);
  expect(counts.failed).toBeGreaterThan(0);
  expect(lost).toBe(0);
  expect(posted + waiting).toBe(gathered.length);
  expect(kept).toEqual(gathered.slice(0, posted));               // the same frames: none missing, none twice, in order
  await page.evaluate(() => window.__glossy.log.flush());
  const events = await (await request.get(`${API}/api/projects/${project.id}/events?limit=5000`)).json();
  expect(events.filter((e) => /^trace:/.test(e.kind)).map((e) => [e.kind, e.data.error])).toEqual([['trace:failed', 'HTTP 503']]);
});

test('a headset that is paused in the other ways of recording: where speech starts a note the panel says so, no hint asks for speech and none is recorded until the head has moved; with a pinch or the wrist microphone the panel names no pause', async ({ page, request }) => {
  test.setTimeout(90_000);
  // The headset still reports its hands and gives no place for them, as when they are out of its sight: speech starts a note only while hands are reported.
  await page.addInitScript(() => { const place = XRFrame.prototype.getJointPose; XRFrame.prototype.getJointPose = function (...a) { return window.__noPlace ? null : place.apply(this, a); }; });
  const project = await openProject(page, request, 'off-other-ways'), notes = async () => (await stored(request, project)).notes;
  const way = (mode) => page.evaluate((mode) => { const e = document.getElementById('recordMode'); e.value = mode; e.dispatchEvent(new Event('change')); return e.value; }, mode);
  await prepareRecording(page, 'Seated');
  await page.waitForFunction(() => window.__glossy.recorder.stream, null, { timeout: 10_000 });
  await mute(page, true);
  expect(await way('voice')).toBe('voice');
  await page.evaluate(() => { window.__noPlace = true; });
  await page.locator('#VRButton').click();
  await expect.poll(async () => (await presenting(page)) && (await drawn(page)).hint, { timeout: 15_000 }).toContain(t('hint.leaveVoice'));   // the hint that must go
  expect((await drawn(page)).notice).toBe('');
  await saysPaused(page);
  expect(await page.evaluate(() => window.__glossy.handsPresent)).toBe(true);
  const asks = ['hint.leaveVoice', 'hint.leavePinch', 'hint.leaveMic', 'hint.leaveSession', 'hint.micEnded'];
  /** The panel, some frames from now: its notice, and which of `asks` its hint has. */
  const says = async () => { await page.waitForTimeout(300); const { notice, hint } = await drawn(page); return [notice, asks.filter((key) => hint.includes(t(key)))]; };
  for (const [mode, notice, hints] of [['pinch', '', ['hint.leavePinch']], ['mic', '', ['hint.leaveMic']], ['voice', PAUSED, []]]) {
    expect(await way(mode)).toBe(mode);
    expect([mode, ...await says()]).toEqual([mode, notice, hints]);
  }
  // where speech would start no note anyway, the panel names no pause: the box for it is not ticked, or no hand is reported
  const speechStarts = (on) => page.evaluate((on) => { const e = document.getElementById('voiceStart'); e.checked = on; e.dispatchEvent(new Event('change')); }, on);
  await speechStarts(false);
  expect((await says())[0]).toBe('');
  await speechStarts(true);
  expect(await says()).toEqual([PAUSED, []]);
  // a microphone that the browser ended: named with the hands reported, and never the hint to speak to open it
  const micEnds = () => page.evaluate(() => { for (const track of window.__glossy.recorder.stream.getAudioTracks()) track.dispatchEvent(new Event('ended')); });
  await micEnds();
  expect(await says()).toEqual([t('notRecording.mic'), []]);
  await handsSeen(page, false);
  expect(await says()).toEqual(['', []]);
  await handsSeen(page, true);                                   // the page opens it again for the hands
  await page.waitForFunction(() => window.__glossy.recorder.stream, null, { timeout: 5000 });
  await mute(page, true);
  expect(await says()).toEqual([PAUSED, []]);
  await mute(page, false);                                       // somebody talks
  await page.evaluate(() => { window.__recorded = false; window.__look = setInterval(() => { if (window.__glossy.recorder.isRecording) window.__recorded = true; }, 10); });
  await page.waitForTimeout(5000);
  expect(await page.evaluate(() => { clearInterval(window.__look); return window.__recorded; })).toBe(false);
  await mute(page, true); await page.waitForTimeout(1500);
  expect(await notes()).toBe(0);
  expect((await drawn(page)).notice).toBe(PAUSED);
  await page.evaluate(() => { window.__xr.position.x += 0.03; });
  await expect.poll(async () => (await drawn(page)).notice, { timeout: 5000 }).toBe('');
  await mute(page, false);
  await expect.poll(() => page.evaluate(() => window.__glossy.recorder.isRecording), { timeout: 10_000 }).toBe(true);
  await page.waitForTimeout(1500);
  await mute(page, true);
  await expect.poll(notes, { timeout: 15_000 }).toBe(1);
});

test('a headset that is paused and whose microphone is blocked: the panel names the microphone and not a pause, while everything would be recorded and where speech starts a note', async ({ page, request }) => {
  test.setTimeout(60_000);
  await page.addInitScript(() => {
    const place = XRFrame.prototype.getJointPose; XRFrame.prototype.getJointPose = function (...a) { return window.__noPlace ? null : place.apply(this, a); };   // hands reported, and out of sight
    navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('refused by the test', 'NotAllowedError'); };
  });
  const project = await openProject(page, request, 'off-blocked');
  await prepareRecording(page, 'Seated');
  await page.evaluate(() => { window.__noPlace = true; });
  await page.locator('#VRButton').click();
  await expect.poll(() => lines(page, request, project, ['record:paused']), { timeout: 30_000 }).toEqual(['record:paused still']);
  for (const [mode, notice] of [['session', t('notRecording.micBlocked')], ['voice', t('notRecording.micBlocked')], ['pinch', '']]) {
    await page.evaluate((mode) => { const e = document.getElementById('recordMode'); e.value = mode; e.dispatchEvent(new Event('change')); }, mode);
    await page.waitForTimeout(300);
    expect([mode, (await drawn(page)).notice]).toEqual([mode, notice]);
  }
  expect(await lines(page, request, project, ['record:resumed'])).toEqual([]);
});

test('a headset that is put down with controllers: the panel says to hold the trigger and names no pause, a note by the trigger is stored during the pause, and the flat page says that the headset session ended', async ({ page, request }) => {
  test.setTimeout(150_000);
  const project = await openProject(page, request, 'off-controllers'), notes = async () => (await stored(request, project)).notes;
  await prepareRecording(page, 'Seated');
  await page.evaluate(() => { window.__xr.primaryInputMode = 'controller'; });
  await page.locator('#VRButton').click();
  const paused = () => lines(page, request, project, ['record:paused', 'record:resumed']);
  await expect.poll(paused, { timeout: 30_000 }).toEqual(['record:paused still']);
  expect((await drawn(page)).notice).toBe(t('notRecording.controller'));
  const trigger = (v) => page.evaluate((v) => window.__xr.controllers.right.updateButtonValue('trigger', v), v);
  await trigger(1);
  await expect.poll(async () => { const { notice, status } = await drawn(page); return `${notice}|${status}`; }, { timeout: 10_000 }).toMatch(/^\|recording/);
  await page.waitForTimeout(1500);
  await trigger(0);
  await expect.poll(notes, { timeout: 15_000 }).toBe(1);
  expect((await drawn(page)).notice).toBe(t('notRecording.controller'));
  expect(await paused()).toEqual(['record:paused still']);
  await expect.poll(() => presenting(page), { timeout: 70_000 }).toBe(false);
  await expect(page.locator('#enterNote')).toHaveText(t('notRecording.page.vrHeadsetOff'));
  expect((await stored(request, project)).sound).toBe(0);
});

test('a headset that is put down with controllers and then sleeps while a note by the trigger, begun during the pause, still runs: the note is stored, and the flat page says that the recording ended', async ({ page, request }) => {
  test.setTimeout(90_000);
  await framesCanBeHeld(page);
  const project = await openProject(page, request, 'off-trigger-cut');
  await prepareRecording(page, 'Seated');
  await page.evaluate(() => { window.__xr.primaryInputMode = 'controller'; });
  await page.locator('#VRButton').click();
  await expect.poll(() => lines(page, request, project, ['record:paused', 'record:resumed']), { timeout: 30_000 }).toEqual(['record:paused still']);
  await page.evaluate(() => window.__xr.controllers.right.updateButtonValue('trigger', 1));
  await expect.poll(() => page.evaluate(() => window.__glossy.recorder.isRecording), { timeout: 10_000 }).toBe(true);
  await page.waitForTimeout(1500);
  expect((await stored(request, project)).notes).toBe(0);        // it runs until the end cuts it
  await sleeps(page);
  await expect(page.locator('#enterNote')).toHaveText(STOPPED);
  await expect.poll(async () => (await stored(request, project)).notes, { timeout: 15_000 }).toBe(1);
  expect(await lines(page, request, project, ['record:paused', 'record:resumed', 'xr:ended-by-page'])).toEqual(['record:paused still', 'xr:ended-by-page gap']);
});

test('a page that is hidden or goes away while a send of the trace is under way: the server stores every frame gathered until then', async ({ page, request }) => {
  test.setTimeout(90_000);
  // Every ordinary send of the trace is never answered, as on a network that stalls. Only a send that the browser finishes without the page goes out.
  await page.addInitScript(() => {
    const send = window.fetch.bind(window);
    window.fetch = (url, how) => (window.__stall && /\/traces$/.test(url) && !how?.keepalive ? (window.__held = true, new Promise(() => {})) : send(url, how));
  });
  const project = await sit(page, request, 'off-last-send', { before: () => page.evaluate(() => {
    const { sender } = window.__glossy.tracer, add = sender.add;
    window.__gathered = [];
    sender.add = function (project, frame) { window.__gathered.push(frame.t); return add.call(this, project, frame); };
    setInterval(() => { window.__xr.position.x = 0.02 * Math.sin(performance.now() / 500); }, 50);   // a living head
  }) });
  const session = await page.evaluate(() => { window.__stall = true; return window.__glossy.log.session; });
  const stores = async (gathered) => {
    const times = async () => (await (await request.get(`${API}/api/projects/${project.id}/traces/${session}`)).text()).trim().split('\n').map((l) => JSON.parse(l).t);
    expect(gathered.length).toBeGreaterThan(10);
    await expect.poll(async () => { const has = new Set(await times()); return gathered.filter((t) => !has.has(t)).length; }, { timeout: 5000 }).toBe(0);
  };
  const stalled = () => page.waitForFunction(() => window.__held && window.__glossy.tracer.sender.waiting.length > 10, null, { timeout: 15_000 });   // a send is under way, and more frames wait behind it
  const over = () => page.evaluate(() => { window.__glossy.tracer.sender.sending = window.__held = false; window.__gathered.length = 0; });   // the stalled send is over
  const visibility = (state) => page.evaluate((state) => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state }); document.dispatchEvent(new Event('visibilitychange')); return [...window.__gathered]; }, state);
  await stalled();
  await stores(await visibility('hidden'));
  // shown again, and then the browser says that the page goes away
  await over();
  await visibility('visible');
  await stalled();
  await stores(await page.evaluate(() => { window.dispatchEvent(new PageTransitionEvent('pagehide')); return [...window.__gathered]; }));
  // and it really goes, with a send under way
  await over();
  await stalled();
  const gathered = await page.evaluate(() => [...window.__gathered]);
  await page.goto('about:blank');
  await stores(gathered);
});

test('a headset session that is hidden and gets no frames meanwhile: shown again after 3 s it records again, after 7 s the page ends it and stores nothing more', async ({ page, request }) => {
  test.setTimeout(90_000);
  await framesCanBeHeld(page);
  const project = await sit(page, request, 'off-hidden-no-frames', { hands: true });
  await storesOn(page, request, project);
  const hiddenFor = async (ms) => {
    await page.evaluate(() => window.__xr.updateVisibilityState('hidden'));      // the emulated headset tells the page so on its next frame
    await saysPaused(page, 5000);
    await page.evaluate(() => window.__holdFrames(true));
    await page.waitForTimeout(ms);
    await page.evaluate(() => { window.__xr.updateVisibilityState('visible'); window.__holdFrames(false); });
  };
  await hiddenFor(3000);
  await expect.poll(async () => (await drawn(page)).notice, { timeout: 10_000 }).toBe('');
  await storesOn(page, request, project);
  expect(await presenting(page)).toBe(true);
  await hiddenFor(7000);
  await expect.poll(() => presenting(page), { timeout: 5000 }).toBe(false);
  await expect(page.locator('#enterNote')).toHaveText(STOPPED);
  await storesNothing(page, request, project, 3000);
  expect(await lines(page, request, project, ['xr:visibility', 'record:paused', 'record:resumed', 'xr:ended-by-page'])).toEqual([
    'xr:visibility hidden', 'record:paused hidden', 'xr:visibility visible', 'record:resumed visible',
    'xr:visibility hidden', 'record:paused hidden', 'xr:visibility visible', 'xr:ended-by-page gap']);
  // the log says how long no frame came, and what the headset said of the session meanwhile
  const [first, shown, , ended] = (await eventsOf(page, request, project)).filter((e) => ['record:paused', 'record:resumed', 'xr:ended-by-page'].includes(e.kind)).map((e) => e.data);
  expect([first.visibility, shown.visibility, ended.visibility]).toEqual(['hidden', 'visible', 'visible']);
  expect(first.gapMs).toBeLessThan(1000);
  expect(shown.gapMs).toBeGreaterThan(2900); expect(shown.gapMs).toBeLessThan(5000);
  expect(ended.gapMs).toBeGreaterThan(6900); expect(ended.gapMs).toBeLessThan(12_000);
});

test('a headset session that is hidden from its start and gets no frame for 3 s: the log counts the time without a frame from the start of the session', async ({ page, request }) => {
  test.setTimeout(60_000);
  await framesCanBeHeld(page);
  const project = await openProject(page, request, 'off-hidden-at-entry');
  await prepareRecording(page, 'Seated');
  const visibility = (state) => page.evaluate((state) => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state }); document.dispatchEvent(new Event('visibilitychange')); }, state);
  await page.evaluate(() => window.__glossy.renderer.xr.addEventListener('sessionstart', () => window.__holdFrames(true)));   // before the first frame of the session
  await visibility('hidden');
  await page.locator('#VRButton').click();
  await expect.poll(() => presenting(page), { timeout: 15_000 }).toBe(true);
  await page.waitForTimeout(3000);
  await visibility('visible');
  await page.evaluate(() => window.__holdFrames(false));
  const told = async () => (await eventsOf(page, request, project)).filter((e) => ['record:paused', 'record:resumed'].includes(e.kind));
  await expect.poll(async () => (await told()).map((e) => `${e.kind} ${e.data.why}`), { timeout: 10_000 }).toEqual(['record:paused hidden', 'record:resumed visible']);
  const [paused, resumed] = await told();
  expect(paused.data.gapMs).toBeLessThan(500);
  expect(Math.abs(resumed.data.gapMs - (resumed.t - paused.t))).toBeLessThan(500);   // the pause was written at the start of the session
  expect(resumed.data.gapMs).toBeGreaterThan(2900);
});

test('a headset session that is hidden while the headset goes on sending frames, as the emulated one does: the running note is stored and nothing after it, also with the hands in view; shown again it records again; blurred it records on', async ({ page, request }) => {
  test.setTimeout(90_000);
  const project = await sit(page, request, 'off-hidden', { hands: true });
  await page.evaluate(() => window.__xr.updateVisibilityState('visible-blurred'));
  await storesOn(page, request, project);
  await page.evaluate(() => window.__xr.updateVisibilityState('visible'));
  await mute(page, false);
  await speaking(page);
  await page.waitForTimeout(1500);
  await page.evaluate(() => window.__xr.updateVisibilityState('hidden'));
  await saysPaused(page, 5000);
  expect((await storesNothing(page, request, project)).notes).toBe(1);
  await mute(page, true);
  await page.evaluate(() => window.__xr.updateVisibilityState('visible'));
  await expect.poll(async () => (await drawn(page)).notice, { timeout: 10_000 }).toBe('');
  await storesOn(page, request, project);
  expect(await lines(page, request, project, ['xr:visibility', 'record:paused', 'record:resumed'])).toEqual([
    'xr:visibility visible-blurred', 'xr:visibility visible', 'xr:visibility hidden', 'record:paused hidden', 'xr:visibility visible', 'record:resumed visible']);
  // the log's line of counters goes on during the pause while frames come, about once a second, with the frame rate and the microphone's level
  const events = await eventsOf(page, request, project), [from, to] = ['record:paused', 'record:resumed'].map((kind) => events.find((e) => e.kind === kind).t);
  const seconds = events.filter((e) => e.kind === 'stats' && e.t > from && e.t < to).map((e) => e.data);
  expect(seconds.length).toBeGreaterThan((to - from) / 1000 / 2);
  expect(Math.min(...seconds.map((s) => s.fps))).toBeGreaterThan(0);
  expect(Math.max(...seconds.map((s) => s.level))).toBeGreaterThan(0);   // somebody spoke during most of it
});
