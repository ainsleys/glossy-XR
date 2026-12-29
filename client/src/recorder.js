// Microphone capture with the MediaRecorder API. Replaces recorder.js /
// opus-recorder / encoderWorker from the 2016 build. Produces webm/opus on
// Chrome (desktop and Quest), ogg/opus or mp4/aac on other engines.
//
// The stream is not forever: a headset that goes to sleep, a device that is
// unplugged or a browser that reclaims the microphone ends the track under
// us. `init()` therefore asks again whenever the track it holds is no longer
// live, `onended` tells the client when that happens, and a start that throws
// never leaves a recorder behind that claims to be recording (Quest Browser
// did exactly that on an ended track, and every later clip was refused).

const PREFERRED = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4', 'audio/webm'];

export class VoiceRecorder {
  constructor() {
    this.stream = null;
    this.rec = null;
    this.chunks = [];
    this.startedAt = 0;
    this.opening = null;     // the getUserMedia request in flight: a second init() waits on it instead of asking again (and releasing the first stream)
    this.stopping = false;   // between stop() and the clip being built: a start in that time would empty the clip's chunks
    this.lastStop = null;    // { durationMs, bytes } of the last stop, whether or not it gave a clip
    this.mimeType = PREFERRED.find((t) => window.MediaRecorder?.isTypeSupported(t)) || '';
    this.agc = 'default';    // the autoGainControl constraint: default leaves it out and the browser decides; on or off asks for it. Read at the next stream.
  }

  /** The microphone track is open and delivering. */
  get live() {
    return !!this.stream && this.stream.getAudioTracks().some((t) => t.readyState === 'live');
  }

  get isRecording() {
    return !!this.rec && this.rec.state === 'recording' && this.live;
  }

  /** Drop the stream and any recorder on it. */
  release() {
    if (this.stream) for (const t of this.stream.getTracks()) t.stop();
    this.stream = null;
    this.rec = null;
    this.chunks = [];
  }

  /** Open the microphone unless it is open. Callers at the same time share one getUserMedia request. */
  init() {
    if (this.live) return Promise.resolve();
    return (this.opening ||= this.open().finally(() => { this.opening = null; }));
  }

  async open() {
    this.release();
    const audio = { echoCancellation: true, noiseSuppression: true };
    if (this.agc === 'on' || this.agc === 'off') audio.autoGainControl = this.agc === 'on';
    const stream = await navigator.mediaDevices.getUserMedia({ audio });
    this.stream = stream;
    this.onstream?.(stream);                                     // a new stream: the client logs what the browser gave
    for (const t of stream.getAudioTracks()) {
      t.addEventListener('ended', () => {
        if (this.stream !== stream) return;                     // already replaced
        this.release();
        this.onended?.();
      });
    }
  }

  /** Resolves false, and starts nothing, while another clip records or is still stopping: its sound is in `chunks` until the stop event. */
  async start() {
    await this.init();
    if (this.isRecording || this.stopping) return false;
    this.chunks = [];
    const rec = new MediaRecorder(this.stream, this.mimeType ? { mimeType: this.mimeType } : undefined);
    rec.ondataavailable = (e) => e.data.size && this.chunks.push(e.data);
    try { rec.start(250); }
    catch (e) { this.release(); throw e; }                      // a failed start must not leave a recorder that says it is recording
    this.rec = rec;
    this.startedAt = performance.now();
    this.onstart?.(this.stream);
    return true;
  }

  /** @returns {Promise<{blob: Blob, durationMs: number} | null>} */
  stop() {
    return new Promise((resolve) => {
      const rec = this.rec;
      if (!rec || rec.state !== 'recording') return resolve(null);
      const durationMs = Math.round(performance.now() - this.startedAt);
      this.stopping = true;
      let finished = false;
      const done = () => {
        if (finished) return;                                   // the guard fired and the stop event came after it: the chunks are the next clip's by now
        finished = true;
        clearTimeout(guard); this.stopping = false;
        const blob = new Blob(this.chunks, { type: rec.mimeType || this.mimeType || 'audio/webm' });
        this.chunks = [];
        this.lastStop = { durationMs, bytes: blob.size };   // what the last stop found, for a caller that gets null: too short, or empty
        resolve(durationMs < 300 || !blob.size ? null : { blob, durationMs });
        setTimeout(() => this.onstopped?.(), 0);                // after everything that waited for this clip has run
      };
      const guard = setTimeout(done, 2000);                     // a recorder on a dead track may never report stop
      rec.onstop = done;
      try { rec.stop(); } catch { done(); }
    });
  }
}

// The whole of a headset session's microphone, sent to the server in pieces while it runs. It is a second
// MediaRecorder on the stream the clips use, so clips start and stop without a gap in it. A part is one unbroken
// recording: a new one starts when the stream changes (the browser took the microphone back and gave another), when
// `key` changes (another project), after stop() (the headset session ended, the recording paused, or something it needs went missing), and after a piece could not be sent.
// `post(meta, blob)` sends one piece and resolves when the server has it; `key` is merged into `meta`.
export class SessionAudio {
  constructor(post) { this.post = post; this.rec = null; this.stream = null; this.key = ''; this.part = 0; this.queue = Promise.resolve(); this.sent = 0; this.failed = 0; this.waiting = 0; this.broken = new Set(); this.lostAt = 0; }
  get on() { return !!this.rec && this.rec.state === 'recording'; }
  ensure(stream, mimeType, key = {}) {
    const k = JSON.stringify(key);
    const same = this.on && this.stream === stream && this.key === k, broken = this.broken.has(this.part - 1);
    if (same && !broken) return;
    // After a lost piece a new part waits a few seconds and for the pieces still held back, or an outage would open
    // and lose a part every two seconds.
    if (same && broken && (performance.now() - this.lostAt < 5000 || this.waiting >= SessionAudio.MAX_WAITING)) return;
    this.stop();
    if (!stream || !window.MediaRecorder) return;
    let rec;
    try { rec = new MediaRecorder(stream, mimeType ? { mimeType } : undefined); } catch { return; }
    const meta = { ...key, part: this.part, t0: Math.round(performance.now()), wall: Date.now(), mime: rec.mimeType || mimeType || 'audio/webm' };
    let seq = 0;
    rec.ondataavailable = (e) => {
      if (!e.data.size) return;
      const piece = { ...meta, seq: seq++ };
      // pieces go in order; once one of a part is lost the server refuses the rest of it, so they are not sent.
      // More than MAX_WAITING pieces held back (a long outage) also gives the part up, to bound memory.
      if (this.broken.has(meta.part)) { this.failed++; return; }
      if (++this.waiting > SessionAudio.MAX_WAITING) { this.waiting--; this.failed++; this.broken.add(meta.part); this.lostAt = performance.now(); this.onlost?.(piece, 'too many pieces waiting'); return; }
      this.queue = this.queue.then(() => (this.broken.has(meta.part) ? Promise.reject(new Error('part given up')) : this.post(piece, e.data)))
        .then(() => { this.sent++; }, (err) => { this.failed++; if (!this.broken.has(meta.part)) { this.broken.add(meta.part); this.lostAt = performance.now(); try { this.onlost?.(piece, err.message); } catch { /* a listener's fault is not the queue's */ } } })
        .then(() => { this.waiting--; });
    };
    try { rec.start(2000); } catch { return; }
    this.part++;
    this.rec = rec; this.stream = stream; this.key = k;
    this.onpart?.(meta);
  }
  stop() {
    const rec = this.rec; this.rec = null; this.stream = null;
    if (rec && rec.state !== 'inactive') { try { rec.stop(); } catch { /* the track is gone */ } }
  }
}
SessionAudio.MAX_WAITING = 150;   // 2 s pieces: five minutes
