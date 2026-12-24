// node --test: a press that comes while the recorder is not free: the clip before still stops, or a message that was given up
// still waits for the microphone (client/src/capture.js). A hold begins its note when the recorder is free, if it is still
// held; a single press begins nothing; and no recorder is left that belongs to nobody.
import '../fixtures/fast-clock.mjs';                           // first: the waits below take no real time
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { page, live, logged, stored, sent, mic, capture, wait, settled, hand, whole, clean } from '../fixtures/recording-page.mjs';

beforeEach(clean);
after(clean);
const lines = (kind) => logged.filter((e) => e.kind === kind);
/** A note of `ms` that is let go: its recorder still stops when this returns. */
async function noteLetGo(ms = 350) {
  const source = hand('right');
  await capture.beginRecording(source);
  await wait(ms);
  capture.releaseRecording(source);
  assert.equal(live.size, 0);
  assert.equal(capture.recorder.stopping, true);
}
const HOLDS = {
  pinch: () => [hand('right')],
  trigger: () => [{ userData: { handedness: 'right', kind: 'controller' } }],
  mouse: () => [page.camera, { via: 'mouse' }],
  'reply with R': () => { page.markers.set('x', { record: { id: 'x', author: 'First', anchor: { x: 1, y: 2, z: 3 } } }); return [page.camera, { parent: 'x' }]; },
};

for (const [name, how] of Object.entries(HOLDS)) {
  test(`a ${name} held through the gap begins its note when the stop is done; both notes are whole and the late one ends with its release`, async () => {
    await noteLetGo(500);
    const [source, opts] = how();
    page.hud.author.value = 'Second';
    capture.beginRecording(source, opts);
    page.hud.author.value = 'Third';                           // the name counts that stood there at the press
    assert.equal(live.size, 0);                                // nothing records before the first has stopped
    await settled();
    assert.equal(live.size, 1);
    assert.equal(stored.length, 1);
    assert.ok(whole(stored[0].blob, 500), `${stored[0].blob.size} bytes`);
    await wait(400);
    capture.releaseRecording(source);
    assert.equal(live.size, 0);
    await settled();
    assert.deepEqual(stored.map((n) => n.author), ['First', 'Second']);
    assert.ok(whole(stored[1].blob, 400), `${stored[1].blob.size} bytes`);
    assert.equal(stored[1].parent, opts?.parent);
    assert.deepEqual(lines('record:blocked').map((e) => [e.reason, e.held]), [['still stopping', true]]);
    assert.equal(lines('record:late-start').length, 1);
    assert.ok(lines('record:late-start')[0].waitedMs >= 20);
  });

  test(`a ${name} let go in the gap begins nothing`, async () => {
    await noteLetGo();
    const [source, opts] = how();
    capture.beginRecording(source, opts);
    capture.releaseRecording(source);
    await settled(); await settled();
    assert.equal(live.size, 0);
    assert.equal(stored.length, 1);
    assert.deepEqual(lines('record:late-start'), []);
  });
}

test('a key, a voice and the pinch that begins a message are no holds: in the gap they begin nothing, then or later', async () => {
  for (const press of [
    () => capture.beginRecording(page.camera, { via: 'key' }),
    () => capture.beginRecording(page.camera, { voice: true }),
    () => capture.beginMessage(),
  ]) {
    stored.length = 0;
    await noteLetGo();
    press();
    await settled(); await settled();
    assert.equal(live.size, 0);
    assert.equal(stored.length, 1);
  }
  assert.equal(sent.length, 0);
});

test('a held press whose hand is gone, or whose headset session is over, when the stop is done begins nothing', async () => {
  await noteLetGo();
  const gone = hand('right');
  capture.beginRecording(gone);
  gone.visible = false;                                        // three.js hides the controller object of an input source that went away
  await settled();
  assert.equal(live.size, 0);
  await noteLetGo();
  capture.beginRecording(hand('right'));
  page.renderer.xr.isPresenting = false;
  try { await settled(); assert.equal(live.size, 0); } finally { page.renderer.xr.isPresenting = true; }
});

// What main.js calls when a hold may have ended: a hand or controller that disconnects, a new headset session, a mouse button
// let go beside the canvas, a window without focus. The listeners themselves are checked in the browser tests.
for (const [name, how, ends] of [
  ['a hand that goes and comes back', HOLDS.pinch, (source) => { source.visible = false; capture.forgetWaiting(source); source.visible = true; }],
  ['a controller that goes and comes back', HOLDS.trigger, (source) => { source.visible = false; capture.forgetWaiting(source); source.visible = true; }],
  ['a mouse button let go beside the canvas, or a window that loses the focus', HOLDS.mouse, (source) => capture.forgetWaiting(source)],
  ['R in a window that loses the focus', HOLDS['reply with R'], (source) => capture.forgetWaiting(source)],
  ['a new headset session', HOLDS.pinch, () => capture.forgetWaiting()],
]) test(`${name} forgets the press that waits: nothing begins, then or later`, async () => {
  await noteLetGo();
  const [source, opts] = how();
  capture.beginRecording(source, opts);
  ends(source);
  await settled(); await settled();
  assert.equal(live.size, 0);
  assert.equal(stored.length, 1);
  assert.deepEqual(lines('record:late-start'), []);
});

test('what forgets one press leaves the press of another hand or controller alone', async () => {
  await noteLetGo();
  const source = hand('right');
  capture.beginRecording(source);
  capture.forgetWaiting(hand('left')); capture.forgetWaiting(page.camera);
  await settled();
  assert.equal(live.size, 1);
  capture.releaseRecording(source);
});

test('a pinch that waits behind a given-up message begins nothing in the next headset session, though no one told of the end', async () => {
  mic.close(); mic.openMs = 400;
  capture.toggleMessage(); await wait(30);
  capture.toggleMessage();
  capture.beginRecording(hand('right'));
  await wait(50);
  const first = page.session;
  page.session = { ...first };                                 // another session, with a hand that seems the same
  try { await wait(600); await settled(); assert.equal(live.size, 0); assert.equal(stored.length, 0); } finally { page.session = first; }
});

test('a microphone that is refused forgets the press that waits for it: it begins nothing after a later note', async () => {
  mic.close(); mic.openMs = 100; mic.refuse = true;
  capture.toggleMessage(); await wait(20);
  capture.toggleMessage();
  capture.beginRecording(hand('right'));
  await wait(150);
  mic.refuse = false; mic.openMs = 0;
  await noteLetGo();
  await settled(); await settled();
  assert.equal(live.size, 0);
  assert.equal(stored.length, 1);
});

test('three pinches on the chat panel while the microphone is still opening leave no recorder without an owner, and the next message works', async () => {
  mic.close(); mic.openMs = 150;
  capture.toggleMessage(); await wait(30);
  capture.toggleMessage(); await wait(30);
  capture.toggleMessage();
  await wait(300);
  assert.equal(live.size, 0);
  capture.toggleMessage(); await wait(400);
  assert.equal(live.size, 1);
  capture.toggleMessage();
  await settled();
  assert.equal(live.size, 0);
  assert.equal(sent.length, 1);
});

test('a pinch held while a message that was given up still waits for the microphone begins its note after that', async () => {
  mic.close(); mic.openMs = 150;
  capture.toggleMessage(); await wait(30);
  capture.toggleMessage();
  const source = hand('right');
  capture.beginRecording(source);
  await wait(150); await settled();
  assert.equal(live.size, 1);
  await wait(400);
  capture.releaseRecording(source);
  assert.equal(live.size, 0);
  await settled();
  assert.deepEqual([stored.length, sent.length], [1, 0]);
});

test('a message pinch that is refused leaves the messages of the laptop unread', async () => {
  await noteLetGo();
  page.chatPanel.unread = 2;
  await capture.beginMessage();
  assert.equal(page.chatPanel.unread, 2);
  await settled();
  await capture.beginMessage();
  assert.equal(page.chatPanel.unread, 0);
});
