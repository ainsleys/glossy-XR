// Session log: what happened in this page, posted to the server in batches so
// a session in a headset leaves a record that can be read at the desk. The
// room (main.js) calls `log(kind, data)` at the moments that matter and
// `log.stats(...)` once a second while presenting; the server keeps the events
// per project and session (GET /api/projects/:id/events) and
// scripts/session-report.mjs turns them into a readable summary.
//
// Vocabulary (kind → data):
//   session:start      { ua, visitor, viewport, href }   href: the page's address without its `name` parameter
//   project:open       { id, name, assets }
//   model:load         { asset, type, fetch?, parse?, index?, prepare?, draw?, total?, gap?, bytes?, vertices, triangles, meshes, textures, texture_max? }   one line for each model the page loads, a second after the first frame that drew it; the stages in ms (README, Session log)
//   xr:start / xr:end  {}
//   input:connected    { kind: 'controller' | 'hand', handedness, profiles }
//   input:disconnected { kind, handedness }
//   input:select       { hand, kind: 'hand' | 'controller', did: 'play' | 'record' | 'message:begin' | 'message:end' | 'chat:open' | 'nothing' | 'release', id? }   every pinch or trigger: what the page set out to do with it (a record or message it then refused is still logged as tried)
//   input:thumb        { hand, intent: 'push' | 'brake', along, ms, off, source: 'ours' }   a thumb slide the client read from the tracked joints
//   input:microgesture { hand, gesture: 'swipe-left' | 'swipe-right' | 'swipe-forward' | 'swipe-backward' | 'tap-thumb', intent, thumb }   the headset's label, with what the thumb did
//   move               { kind: 'step' | 'turn' | 'push' | 'stick', by?, ms? }   a thumb step/turn/push, or a thumbstick glide (its length)
//   chat:listen { via? } / chat:sent { id, ms } / chat:received { id } / chat:spoken { id, ms }   the spoken conversation with the laptop (text lives in the chat table, not here); via: 'talk' when talk mode began the message from a voice; chat:spoken when a spoken reply starts to play, ms its length, chat:spoken-failed { id, error } when its audio does not load in 10 s, chat:spoken-stuck { id, context } when a reply had not ended 2 s past its length and was stopped, chat:cap { ms } when a talk-mode message reached 45 s and was sent
//   mic:ready          { via?: 'first clip' | 'reacquired' }   mic:error { error }   mic:ended { recording }
//   mic:settings       { echoCancellation, noiseSuppression, autoGainControl, channelCount, sampleRate, labelKind, agc }   at each new microphone stream: what track.getSettings() reports (no deviceId), labelKind ('builtin' | 'bluetooth' | 'usb' | 'other', read from the track's label, which is not kept because it may name the owner), and agc, the gain setting asked for (default | on | off)
//   consent:reset      { project }   the box unticked because the project's label now names the cloud transcriber
//   record:start       { source: 'trigger' | 'pinch' | 'voice' | 'mic' | 'mouse' | 'key' | 'reply', question, layer }   layer = the note's stage, under its older name; mic = the wrist microphone
//   record:blocked     { reason: 'no name' | 'no consent' | 'mic' | 'no project' | 'still stopping', via?, error?, held? }   held: whether this way of recording lasts as long as a press
//   record:end         { reason: 'release' | 'voice-pause' | 'project-changed' | 'track-ended', durationMs, hands }
//   fog:timeout        { id }                          a fog nobody lifted went by itself
//   fog:refused        { id, why }                     a fog message with arguments the page cannot use
//   fog:splats         { covered }                     fog raised over a scene with a Gaussian splat, which it does not cover (once)
//   record:saved       { id, durationMs, placementMs, quiet, objectId, hands }
//   record:discarded   { reason: 'too short' | 'silent' | 'save failed' | 'project changed' }
//   record:late-start  { source, waitedMs }          a press came while the clip before was still stopping (record:blocked { reason: 'still stopping', held }) and was still held when that was done: its note begins now. A press that is no hold, or was let go, begins nothing
//   session:voice-sample { t0, t1, mean, peak, floor }   the first voiced stretch of a headset session in the always-on recording (the panel asks for the wearer's name first, unless a question is waiting). t0 and t1 are page-clock ms (the clock of `t`, the trace and the session audio); mean, peak and floor are the client's level meter (0 to 1) over the voiced frames, and floor is the room's level when the voice began
//   play:start / play:stop  { id, reason? }
//   question:ask       { index, result }   question:step { index }
//   stats              { presenting, recording, fps, hands: { l: { seen, of }, r: { seen, of } }, level }
//   error              { message, source? }
//   control            { action, args }      an operator message received (POST /api/projects/:id/control)
// `t` is ms since the page loaded, `at` the client clock; the server adds `received`.
// Nothing here carries audio or transcript text, or the wearer's name. Texts that somebody typed are in it in five places:
// the project's name (project:open); the layer (record:start); the args of a control message (the text of a `say`); the
// name of an object inside a model file (GLB, glTF, OBJ) that was aimed at or walked into; and, where that object has no
// name, the name of the asset or of its file, for aiming also where the name is an exporter's, such as mesh_0. The last two
// are in record:end (about), record:saved (objectId) and move (blockedBy). A photo's object is always called `image`.

import { withoutName } from '../../shared/page-address.js';

const FLUSH_MS = 2000, FLUSH_AT = 50;

export function createSessionLog({ fetchImpl = fetch } = {}) {
  const session = (crypto.randomUUID?.() || String(Math.random()).slice(2)).slice(0, 8);
  const queue = [];
  let projectId = null, timer = null, sending = null, dropped = 0;   // sending: the promise of the batch in flight
  const now = () => Math.round(performance.now());

  function log(kind, data) {
    queue.push({ t: now(), at: new Date().toISOString(), kind, data });
    if (queue.length >= FLUSH_AT) flush();
    else if (!timer) timer = setTimeout(flush, FLUSH_MS);
  }
  /** Send what is queued. Resolves when everything queued at the time of the call has been sent (or dropped). */
  async function flush({ beacon = false } = {}) {
    clearTimeout(timer); timer = null;
    while (sending) await sending;                           // a batch in flight (and any it chains) lands first; a caller's flush() resolves only when nothing is in the air
    if (!projectId || !queue.length) return;
    const events = queue.splice(0, FLUSH_AT * 4);
    const body = JSON.stringify({ session, events });
    const url = `/api/projects/${projectId}/events`;
    if (beacon && navigator.sendBeacon) { navigator.sendBeacon(url, new Blob([body], { type: 'application/json' })); return; }
    sending = (async () => {
      try {
        const res = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body, keepalive: true });
        if (!res.ok) dropped += events.length;
      } catch { dropped += events.length; }                  // the log never gets in the way of the page; a lost batch is lost
    })();
    await sending;
    sending = null;
    if (queue.length) return flush();
  }
  /** Events logged before a project is open wait for it. */
  log.setProject = (id) => { projectId = id; if (queue.length) flush(); };
  /** The first line of the log. */
  log.begin = ({ visitor }) => log('session:start', { ua: navigator.userAgent.slice(0, 200), visitor, viewport: [innerWidth, innerHeight], href: withoutName(location.pathname + location.search) });
  log.flush = flush;
  log.session = session;
  Object.defineProperty(log, 'pending', { get: () => queue.length });
  Object.defineProperty(log, 'dropped', { get: () => dropped });

  // a page going away sends what it has
  addEventListener('pagehide', () => { log('session:end'); flush({ beacon: true }); });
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
