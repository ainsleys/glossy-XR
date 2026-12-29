// A headset that was put down: when the recording pauses, goes on, and when the page ends the headset session itself. The
// rule and its numbers are in shared/headset-off.js. This file feeds it each frame, follows the visibility of the page and
// of the headset session, and acts on its answers. main.js calls it at the start of a session and first in each frame.
//
// This file and main.js import each other. That works only while nothing here reads an import from main.js
// or from capture.js, panel.js or travel.js while the file loads: use them inside functions only.

import { HeadsetOff } from '../../shared/headset-off.js';
import { sessionAudio, noteRunning, notRecording, stopCapture } from './capture.js';
import { say } from './panel.js';
import { viewerPose, tracer } from './travel.js';
import { renderer, xrHands, recordMode, log } from './main.js';

const rule = new HeadsetOff(), IDLE_MS = 1000;
let endedByPage = '';                // the last headset session was ended here, and why ('still', 'gap' or 'hidden'): the flat page says so until the next one
let soundRan = false;                // the whole-session recording has run in this headset session
let cut = false;                     // the last pause, or the end, cut a recording: one that ran, or the whole-session recording when it would have gone on by itself
let session = null, timer = null;    // the headset session that is followed, and the timer that looks while no frame comes
let wasRecording = false;            // the whole-session recording ran when the pause came and has not come back yet: its return is news

/** The headset is on somebody's head, as far as the page can tell: only then is anything stored that nobody asked for by hand. */
const headsetWorn = () => rule.state === 'worn';
/**
 * What the flat page says about the last headset session when the page ended it, as the last part of a notRecording.page.*
 * key, or '' when the page did not end it. 'still' is told apart from the other two, which also happen on a head. That a
 * recording ended is said only when the pause that led to the end, or the end itself, cut one.
 */
const endedForHeadsetOff = () => (!endedByPage ? '' : endedByPage === 'still' ? (cut ? 'headsetOff' : 'vrHeadsetOff') : cut ? 'framesStopped' : 'vrFramesStopped');

const clockNow = () => ({ now: performance.now(), wall: Date.now() });
let lastFrame = null;                // the clock of the frame before, or of the start of the headset session when none has come
/** For the log: how long no frame had come (by the longer of the two clocks, as in the rule), and the headset session's own visibility. */
const facts = () => { const c = clockNow(), f = lastFrame; return { gapMs: Math.round(Math.max(c.now - f.now, c.wall - f.wall)), visibility: session?.visibilityState }; };
const handTracked = () => Object.values(xrHands).some((h) => h.joints?.wrist?.visible);

/** Does what a change of the rule's answer asks for. Also runs outside a frame: a hidden or sleeping headset has none. */
function act(was) {
  if (rule.state === was) return;
  if (rule.state === 'worn') {
    log('record:resumed', { why: rule.back, ...facts() });             // the recording itself starts some frames later: updateHeadsetOff says so then
    return;
  }
  if (was === 'worn') {
    wasRecording ||= sessionAudio.on;                        // still true from a pause before this one when the recording had not come back yet
    // The second half: it was about to begin again, after a pause just before this one or a microphone that the browser had ended.
    cut = sessionAudio.on || (soundRan && recordMode() === 'session' && notRecording() === 'paused');
  }
  cut ||= noteRunning();                                     // also a trigger's note begun during the pause, which the end cuts
  if (rule.state === 'paused') log('record:paused', { why: rule.why, ...facts() });
  stopCapture(performance.now());
  if (rule.state !== 'ended') return;
  log('xr:ended-by-page', { why: rule.why, ...facts() });
  endedByPage = rule.why;
  const ending = session;
  queueMicrotask(() => { ending?.end().catch(() => {}); });   // after this frame, which still draws; it refuses only when the session is over already
}

function onVisibility() {
  const was = rule.state;
  rule.setHidden(document.visibilityState === 'hidden' || session?.visibilityState === 'hidden', performance.now());
  act(was);
}
const onSessionVisibility = () => { log('xr:visibility', { state: session?.visibilityState }); onVisibility(); };

/** Once, when the page starts. */
function watchHeadset() {
  renderer.xr.addEventListener('sessionstart', () => {
    endedByPage = ''; wasRecording = soundRan = cut = false; lastFrame = clockNow();
    session = renderer.xr.getSession();
    rule.begin();
    session.addEventListener('visibilitychange', onSessionVisibility);
    onVisibility();
    timer = setInterval(() => { const was = rule.state; rule.idle(clockNow()); act(was); }, IDLE_MS);
  });
  renderer.xr.addEventListener('sessionend', () => {
    clearInterval(timer);
    session?.removeEventListener('visibilitychange', onSessionVisibility);
    session = null;
  });
  document.addEventListener('visibilitychange', () => {
    log('page:visibility', { state: document.visibilityState });
    if (session) onVisibility();
    if (document.visibilityState === 'hidden') tracer.sender.last();
  });
  addEventListener('pagehide', () => tracer.sender.last());
}

/** First in each frame, before anything on it can be recorded. */
function updateHeadsetOff() {
  if (!session || !renderer.xr.isPresenting) return;
  soundRan ||= sessionAudio.on;
  const was = rule.state;
  rule.read(clockNow(), { head: viewerPose()?.position, hand: handTracked(), speech: noteRunning() });
  act(was);
  lastFrame = clockNow();
  // Said once, when the session's sound runs again. Until then, or for good when something is missing, the panel's
  // not-recording line stands, and the two must never stand together.
  if (wasRecording && rule.state === 'worn' && sessionAudio.on && !notRecording()) {
    wasRecording = false;
    say('status.recordingAgain', {}, { hold: 2500 });
  }
}

export { watchHeadset, updateHeadsetOff, headsetWorn, endedForHeadsetOff };
