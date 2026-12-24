// node --test: a recorder's stop event comes a little after stop(). A press in that gap starts nothing, the clip that was
// ending keeps its sound. The recorder and the recording code of
// the page (client/src/recorder.js, client/src/capture.js) run as they are; the browser's MediaRecorder and the page's
// other modules are stand-ins.
import '../fixtures/fast-clock.mjs';                           // first: the waits below take no real time
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { page, live, logged, stored, capture, VoiceRecorder, wait, settled, hand, whole, clean } from '../fixtures/recording-page.mjs';

beforeEach(clean);
after(clean);

test('a recorder that is still stopping starts nothing, and the clip that ends is whole', async () => {
  const r = new VoiceRecorder();
  assert.equal(await r.start(), true);
  await wait(500);
  const first = r.stop();
  assert.equal(await r.start(), false);
  assert.equal(live.size, 0);
  const clip = await first;
  assert.ok(whole(clip.blob, 500), `${clip.blob.size} bytes`);
  assert.equal(await r.start(), true);                          // once it has stopped, the next clip starts as ever
  assert.equal(live.size, 1);
  await r.stop();
  assert.equal(live.size, 0);
});

test('a second pinch or mouse press that is let go, a key or a message while the note before is still stopping starts nothing, then or later; the note is stored whole, once', async () => {
  for (const [name, press] of [
    ['pinch', () => { const h = hand('right'); capture.beginRecording(h); capture.releaseRecording(h); }],
    ['key', () => capture.beginRecording(page.camera, { via: 'key' })],
    ['mouse', () => { capture.beginRecording(page.camera, { via: 'mouse' }); capture.releaseRecording(page.camera); }],
    ['message', () => capture.beginMessage()],
  ]) {
    stored.length = logged.length = 0;
    const source = hand('right');
    await capture.beginRecording(source);
    await wait(500);
    capture.releaseRecording(source);
    await press();
    assert.equal(live.size, 0, `${name}: nothing records`);
    if (name !== 'message') assert.ok(logged.some((e) => e.kind === 'record:blocked' && e.reason === 'still stopping'), `${name}: the log says why`);
    await settled();
    assert.equal(live.size, 0, `${name}: nor later`);
    assert.equal(stored.length, 1, name);
    assert.ok(whole(stored[0].blob, 500), `${name}: ${stored[0].blob.size} bytes`);
    assert.equal(stored[0].author, 'First');
  }
  const source = hand('right');                                 // and the page is free for the next note
  await capture.beginRecording(source);
  assert.equal(live.size, 1);
  await wait(400);
  capture.releaseRecording(source);
  await settled();
  assert.equal(stored.length, 2);
});
