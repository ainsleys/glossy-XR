// Session log: what happened in this page, posted to the server in batches so
// a session in a headset leaves a record that can be read at the desk. The
// room (main.js) calls `log(kind, data)` at the moments that matter and
// `log.stats(...)` once a second while presenting; the server keeps the events
// per project and session (GET /api/projects/:id/events) and
// scripts/session-report.mjs turns them into a readable summary.
//
// Vocabulary (kind → data):
//   session:start      { ua, visitor, viewport, href }   href: the page's address without its `name` parameter
//   session:end        {}   the page goes away; one that the browser keeps and shows again may log more after it
//   project:open       { id, name, assets }
//   model:load         { asset, type, fetch?, parse?, index?, prepare?, draw?, total?, gap?, bytes?, vertices, triangles, meshes, textures, texture_max? }   one line for each model the page loads, a second after the first frame that drew it; the stages in ms (README, Session log)
//   xr:start / xr:end  {}
//   xr:visibility      { state: 'visible' | 'visible-blurred' | 'hidden' }   the headset session's visibility changed; only 'hidden' pauses
//   page:visibility    { state: 'visible' | 'hidden' }   the page's own visibility changed
//   record:paused      { why: 'still' | 'hidden' | 'gap', gapMs, visibility }   gapMs, in this line and the next two: how long no frame had come when the line was written, counted from the start of the headset session when none came in it, in ms by the page clock or the time of day, whichever says more; visibility: the headset session's own at that moment, as in xr:visibility. From here the session's sound and the trace are not stored and no note begins by itself; a note by a controller's trigger still is. The headset seems to be put down, the page or the headset session is hidden, or no frame came for 5 s (shared/headset-off.js). This log goes on, and while frames come so does its `stats` line with the microphone's level
//   record:resumed     { why: 'hand' | 'moved' | 'visible', gapMs, visibility }   the pause is over: a hand is tracked, the head moved, or what was hidden is shown again, which does not tell whether the headset is on a head
//   xr:ended-by-page   { why: 'still' | 'hidden' | 'gap', gapMs, visibility }   the page ended the headset session: a pause that lasted, or the first frame after a gap
//   trace:failed       { frames, error }   sends of the trace failed, with the first error: one line for each run of failures, when it is over, after 10 s, or when the page is hidden or goes away; frames is the most that waited until this line was written (more may wait later in a failure that goes on), or the size of the send that the server refused
//   trace:lost         { frames }   frames of the trace given up: more than a minute of them waited, or the server refused them
//   log:lost           { events, error }   lines of this log given up: too many of them waited for a send that works, or the server refused them; error is that of the last send that failed. One line for each run of failures, when it is over or the page goes away
//   input:connected    { kind: 'controller' | 'hand', handedness, profiles }
//   input:disconnected { kind, handedness }
//   input:select       { hand, kind: 'hand' | 'controller', did: 'play' | 'record' | 'message:begin' | 'message:end' | 'chat:open' | 'arrow' | 'nothing' | 'release', id? }   every pinch or trigger: arrow = the head was on a side arrow, so it is for turning; else what the page set out to do with it (a record or message it then refused is still logged as tried)
//   pinch              { hand, hit, on, onMs, was, leftMs, hands, mode, took, why }   what a pinch that may play a note saw: hit, the note under the ray at that moment; on, the one the page has the ray on, for onMs; was, the one the ray left leftMs ago; took, the one it plays; hands, whether hands are in use; mode, the way of recording
//   input:thumb        { hand, intent: 'push' | 'brake', along, off, source: 'ours' }   a thumb slide the client read from the tracked joints
//   input:hold         { hand, edge: 'begin' | 'end', cmd, along, across, off, rest, ms }   a thumb held on the index finger begins or ends a command; along, across and off in metres, rest where the thumb rested, ms how long the command lasted. { hand, edge: 'norest', along }: the thumb rests where none is read, for 3 s
//   input:ignored      { hand?, intent, reason: 'return stroke' | 'just stopped', afterMs }   a swipe that the page did not act on: the way back of a stroke, or a brake just after a stop
//   input:microgesture { hand, gesture: 'swipe-left' | 'swipe-right' | 'swipe-forward' | 'swipe-backward' | 'tap-thumb', intent, thumb }   the headset's label, with what the thumb did
//   move               { kind: 'step' | 'turn' | 'push' | 'hold' | 'hold-side' | 'stick', by?, ms?, arrow?, smooth?, dir?, gaze?, yaw?, blocked?, blockedBy?, shortenedBy? }   a thumb step/turn/push, a glide or a sideways glide of a held thumb, or a thumbstick glide (its length); arrow: true on a turn by a side arrow; smooth: true on one by a held thumb; blockedBy and shortenedBy: the thing in the way
//   setting            { <name>: value }   a setting was changed at the page; one key, the setting's name
//   chat:open {}   the chat panel was opened again from the unread-message sign. chat:discarded { reason: 'short' | 'empty', ms }   a message under 300 ms or with nothing in it was not sent
//   chat:listen { via? } / chat:sent { id, ms } / chat:received { id } / chat:spoken { id, ms }   the spoken conversation with the laptop (text lives in the chat table, not here); via: 'talk' when talk mode began the message from a voice; chat:spoken when a spoken reply starts to play, ms its length, chat:spoken-failed { id, error } when its audio does not load in 10 s, chat:spoken-stuck { id, context } when a reply had not ended 2 s past its length and was stopped, chat:cap { ms } when a talk-mode message reached 45 s and was sent
//   mic:ready          { via?: 'first clip' | 'reacquired' }   mic:error { error }   mic:ended { recording }
//   mic:settings       { echoCancellation, noiseSuppression, autoGainControl, channelCount, sampleRate, labelKind, agc }   at each new microphone stream: what track.getSettings() reports (no deviceId), labelKind ('builtin' | 'bluetooth' | 'usb' | 'other', read from the track's label, which is not kept because it may name the owner), and agc, the gain setting asked for (default | on | off)
//   consent:reset      { project }   the box unticked because the project's label now names the cloud transcriber
//   session-audio:start { part, t0, mime }   a part of the whole-session recording begins; t0 on the page clock
//   session-audio:lost  { part, seq, error }   a piece of it could not be sent, and the part ends there
//   record:start       { source: 'trigger' | 'pinch' | 'voice' | 'mic' | 'mouse' | 'key' | 'reply' | 'session', question, layer, presenting, hands, leadMs? }   layer = the note's stage, under its older name; mic = the wrist microphone; session = the always-on recording, with leadMs, how much of the clip comes before the voice; hands: whether hands are in use
//   record:start-unseen { d }   the wrist microphone's note began although the hand went out of sight on its way up; d: how far from the mouth it was last seen, metres
//   record:blocked     { reason: 'no name' | 'no consent' | 'mic' | 'no project' | 'still stopping', via?, error?, held? }   held: whether this way of recording lasts as long as a press
//   record:end         { reason: 'release' | 'voice-pause' | 'pause' | 'cap' | 'playback' | 'message' | 'off' | 'controllers' | 'headset-off' | 'project-changed' | 'track-ended', source, durationMs, hands, about? }   source as in record:start; about: what the head rested on during it. voice-pause: silence in the way of recording that speech starts. In the always-on recording: pause = silence, cap = the longest a note may be, off = something that recording needs is missing or the headset session ended, controllers = controllers came and no hand was ever seen. playback and message: a note is played, or a message to the laptop begins. headset-off: the recording paused
//   fog:timeout        { id }                          a fog nobody lifted went by itself
//   fog:refused        { id, why }                     a fog message with arguments the page cannot use
//   fog:splats         { covered }                     fog raised over a scene with a Gaussian splat, which it does not cover (once)
//   record:saved       { id, source, durationMs, placementMs, quiet, objectId, hands, reply, question }
//   record:discarded   { reason: 'too short' | 'silent' | 'save failed' | 'project changed', source, durationMs?, error? }
//   record:late-start  { source, waitedMs }          a press came while the clip before was still stopping (record:blocked { reason: 'still stopping', held }) and was still held when that was done: its note begins now. A press that is no hold, or was let go, begins nothing
//   session:voice-sample { t0, t1, mean, peak, floor }   the first voiced stretch of a headset session in the always-on recording, whatever was said. t0 and t1 are page-clock ms (the clock of `t`, the trace and the session audio); mean, peak and floor are the client's level meter (0 to 1) over the voiced frames, and floor is the room's level when the voice began
//   play:start / play:stop  { id, hands, viewpoint } / { id, reason }
//   derived:look       { id, ms }   with ?derived=1: the head left the mark of a proposed note, `id` its remark's, after `ms` on it; only looks of 300 ms or more
//   derived:answer     { id, note, ms }   with ?derived=1: a remark of the wearer was saved as the note `note`, and while it was spoken the card of the proposed note of remark `id` was up for `ms`, longer than any other's; no line under 300 ms
//   derived:unknown-thing { id, thing }   a remark's proposal names a thing that is not in the scene, so it has no mark there
//   derived:no-place   { id }       a remark that is to be kept names no thing and has no point, so it has no mark
//   question:ask       { index, result }   question:step { index }
//   stats              { presenting, recording, fps, hands: { l: { seen, of }, r: { seen, of } }, level, thumb? }   thumb: where the left thumb was along and off the index finger during that second, mm
//   error              { message, source? }
//   control            { action, args }      an operator message received (POST /api/projects/:id/control)
// `t` is ms since the page loaded, `at` the client clock; the server adds `received`. A batch whose send failed is sent
// again, so `received` can be long after `at`, and a line can be stored twice (docs/SCHEMA.md, "Session log").
// Nothing here carries audio or transcript text, or the wearer's name. Texts that somebody typed are in it in six places:
// the project's name (project:open); the layer (record:start); the args of a control message (the text of a `say`); the
// thing that a proposals file names (derived:unknown-thing); the name of an object inside a model file (GLB, glTF, OBJ)
// that was aimed at or walked into; and, where that object has no name, the name of the asset or of its file, for aiming
// also where the name is an exporter's, such as mesh_0. The last two are in record:end (about), record:saved (objectId)
// and move (blockedBy). A photo's object is always called `image`.

import { withoutName } from '../../shared/page-address.js';

const FLUSH_MS = 2000, FLUSH_AT = 50, BATCH_MAX = FLUSH_AT * 4;
const KEEP_MAX = 1200;                                       // lines that wait, some fifteen minutes of a headset session: beyond it the oldest go, GIVE_UP at a time
const GIVE_UP = 100;
const TIMEOUT_MS = 8000;                                     // as for the trace: a send that hangs after the headset woke must not hold up the rest
const SEND_BYTES = 60_000;                                   // the browser refuses a keepalive send or a beacon of more than 64 KiB, however often it is tried

export function createSessionLog({ fetchImpl = fetch } = {}) {
  const session = (crypto.randomUUID?.() || String(Math.random()).slice(2)).slice(0, 8);
  const queue = [];                                          // { line, project }, oldest first; project: the one that was open when the line was written, null when none was open yet
  let projectId = null, timer = null, sending = null;        // sending: the promise of the batch in flight
  let failing = false, dropped = 0, lost = 0, error = '';    // failing: the last send failed. dropped: all lines given up; lost: those the log does not tell of yet, and why the last send failed
  const now = () => Math.round(performance.now());
  const encoder = new TextEncoder();

  function log(kind, data) {
    queue.push({ line: { t: now(), at: new Date().toISOString(), kind, data }, project: projectId });
    trim();
    if (queue.length >= FLUSH_AT && !sending && !failing) flush(); else later();   // with a backlog each line would else be a try of its own
  }
  function later() { timer ||= setTimeout(() => { timer = null; if (!sending) flush(); }, FLUSH_MS); }   // the end of a send under way sees to what waits
  const give = (n) => { dropped += n; lost += n; };
  function trim() { if (queue.length > KEEP_MAX) give(queue.splice(0, GIVE_UP).length); }
  /** Once for a run of failures and when it is over, because a line written during it would only wait and push out another. */
  function tellLost() { if (!lost) return; const events = lost; lost = 0; log('log:lost', { events, error }); }

  /** The oldest lines, all of one project, that fit in `max` bytes together; one at least. */
  function take(max) {
    const batch = [], { project } = queue[0];
    let bytes = 0;
    while (batch.length < BATCH_MAX && queue.length && queue[0].project === project) {
      const size = encoder.encode(JSON.stringify(queue[0].line)).length + 1;
      if (batch.length && bytes + size > max) break;
      batch.push({ line: queue.shift().line, project }); bytes += size;
    }
    return { batch, bytes, url: `/api/projects/${project}/events`, body: JSON.stringify({ session, events: batch.map((b) => b.line) }) };
  }
  /**
   * Send what is queued, oldest first. A batch whose send failed goes back to the front and is tried again after FLUSH_MS or
   * at the next call; the server may have stored it all the same, when only its answer was lost or late (docs/SCHEMA.md,
   * "Session log"). A batch that the server refuses is given up. Resolves when what was queued has been sent, or when a send failed.
   */
  async function flush({ beacon = false } = {}) {
    clearTimeout(timer); timer = null;
    if (beacon && navigator.sendBeacon) return sendLast();   // before any wait: nothing of a page that goes away runs after its pagehide handler
    while (sending) await sending;                           // a batch in flight (and any it chains) lands first; a caller's flush() resolves only when nothing is in the air
    if (!projectId || !queue.length) return;
    const { batch, bytes, url, body } = take(SEND_BYTES);
    sending = (async () => {
      let refused = false; failing = true;
      try {
        const res = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body, keepalive: bytes <= SEND_BYTES, signal: AbortSignal.timeout(TIMEOUT_MS) });
        if (res.ok) failing = false;
        else { error = `HTTP ${res.status}`; refused = res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429; }   // refused: the same lines would be refused again
      } catch (e) { error = String(e?.message || e); }       // the log never gets in the way of the page
      if (refused) give(batch.length); else if (failing) { queue.unshift(...batch); trim(); }
    })();
    await sending;
    sending = null;
    if (!failing) tellLost();
    if (!queue.length) return;
    if (failing) later(); else return flush();
  }
  /** The page goes away: what waits, those of failed sends first, as far as the browser takes it. A send under way is left to the browser, which finishes it without the page. */
  function sendLast() {
    if (!projectId) return;
    for (let left = SEND_BYTES; left > 0 && queue.length;) {
      const { batch, bytes, url, body } = take(left);
      if (!navigator.sendBeacon(url, new Blob([body], { type: 'application/json' }))) { queue.unshift(...batch); return; }
      left -= bytes;
    }
  }
  /** Lines written before any project was open wait for the first one and go to it. */
  log.setProject = (id) => { projectId = id; for (const waits of queue) waits.project ??= id; if (queue.length) flush(); };
  /** The first line of the log. */
  log.begin = ({ visitor }) => log('session:start', { ua: navigator.userAgent.slice(0, 200), visitor, viewport: [innerWidth, innerHeight], href: withoutName(location.pathname + location.search) });
  log.flush = flush;
  log.session = session;
  Object.defineProperty(log, 'pending', { get: () => queue.length });
  Object.defineProperty(log, 'dropped', { get: () => dropped });

  // a page going away sends what it has
  addEventListener('pagehide', () => { tellLost(); log('session:end'); flush({ beacon: true }); });
  // the source of an error in the page itself is the page's address
  addEventListener('error', (e) => log('error', { message: String(e.message || e.error || 'error').slice(0, 300), source: e.filename ? `${withoutName(e.filename).split('/').pop()}:${e.lineno}` : undefined }));
  addEventListener('unhandledrejection', (e) => log('error', { message: String(e.reason?.message || e.reason || 'rejection').slice(0, 300) }));
  return log;
}

/** Per-second counters for the `stats` line: call `frame()` every render, `hand(side, tracked)` per hand per render, `level(v)` with the microphone level, then `take()` once a second. */
export function createStatsSampler() {
  let frames = 0, maxLevel = 0, hands = { l: { seen: 0, of: 0 }, r: { seen: 0, of: 0 } }, since = performance.now();
  return {
    frame() { frames++; },
    hand(side, present, tracked) { if (!present) return; hands[side].of++; if (tracked) hands[side].seen++; },
    level(v) { if (v > maxLevel) maxLevel = v; },
    get due() { return performance.now() - since >= 1000; },
    take() {
      const secs = (performance.now() - since) / 1000;
      const out = { fps: Math.round(frames / secs), hands, level: Math.round(maxLevel * 100) / 100 };
      frames = 0; maxLevel = 0; hands = { l: { seen: 0, of: 0 }, r: { seen: 0, of: 0 } }; since = performance.now();
      return out;
    },
  };
}
