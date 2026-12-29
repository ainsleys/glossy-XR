// Sends the frames of the session trace (traceTick in travel.js) to the server, about once a second, and keeps those that did
// not arrive for a later send. One send at a time, the oldest frames first, so the server's file stays in order but for the
// last send of a page that goes away. Each frame has its own time `t`. No imports, so the unit tests run it as it is.

const SEND_EVERY_MS = 1000, SEND_MAX = 100;      // frames in one send: five seconds of them, so a backlog goes in a few sends
const KEEP_MAX = 1200;                           // frames that wait, one minute at 20 a second: beyond it the oldest go, SEND_MAX at a time
const TIMEOUT_MS = 8000;                         // as for the pieces of the session's sound
const TELL_MS = 10_000;                          // a failure that lasts is logged after this long, and a shorter one when it is over
const LAST_BYTES = 60_000;                       // the browser lets the keepalive sends of a page, those of the session log among them, have at most 64 KiB under way together

export class TraceSender {
  /** log(kind, data): the session log. session(): its id. */
  constructor({ log, session, fetchImpl = (...a) => fetch(...a) }) {
    Object.assign(this, { log, session, fetchImpl });
    this.waiting = [];                           // { project, frame }, oldest first
    this.sending = false; this.lastSend = -Infinity;
    this.under = [];                             // the frames of the send that is under way, but for those that a last send has carried too
    this.posted = this.failed = this.lost = 0;   // frames stored, frames in sends that failed, frames given up
    this.failing = null;                         // since the first send of a run of failures: { since, error, told }
  }
  add(project, frame) { this.waiting.push({ project, frame }); this.trim(); }

  /** Once a frame of the page: sends what waits, when a second has passed and no send is under way. */
  tick(now) {
    if (this.sending || now - this.lastSend < SEND_EVERY_MS || !this.waiting.length) return;
    this.lastSend = now; this.sending = true;
    const batch = this.take(SEND_MAX);
    this.under = [...batch];
    return this.send(batch, { signal: AbortSignal.timeout(TIMEOUT_MS) }).finally(() => { this.sending = false; this.under = []; });
  }
  /**
   * The page is hidden or goes away: a send that the browser finishes without it, one for each project. The browser drops
   * an ordinary send of a page that closes, so the frames of one that is under way go again here, before those that wait;
   * the server may then store them more than once. Of the sends of the trace only these ask for keepalive, because all such sends
   * of a page share the 64 KiB. The session log's sends ask for it too: with a full last send the browser may refuse one of the two.
   */
  last() {
    if (this.failing) this.tell();
    const under = this.under, frames = [...under, ...this.waiting];
    let bytes = 0, n = 0;
    while (n < frames.length && (bytes += JSON.stringify(frames[n].frame).length + 1) < LAST_BYTES) n++;
    const again = new Set(under.splice(0, n)), sends = [];
    this.waiting.splice(0, n - again.size);
    for (let from = 0, to = 0; from < n; from = to) {
      while (to < n && frames[to].project === frames[from].project) to++;
      sends.push(this.send(frames.slice(from, to), { keepalive: true }, again, under));
    }
    return Promise.all(sends);
  }

  /** Up to `max` of the oldest frames, all of one project. */
  take(max) {
    let n = 0;
    while (n < max && n < this.waiting.length && this.waiting[n].project === this.waiting[0].project) n++;
    return this.waiting.splice(0, n);
  }
  /**
   * `again`: frames of the batch that another send carries as well. That send puts them back when it fails, so this one does
   * not. It gives them back to `under`, the list of that send, so that the next last send carries them; once that send is
   * over the list is not looked at any more.
   */
  async send(batch, how, again = new Set(), under = []) {
    let error = null, refused = false;
    try {
      const r = await this.fetchImpl(`/api/projects/${batch[0].project}/traces`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session: this.session(), frames: batch.map((b) => b.frame) }), ...how });
      if (!r.ok) { error = `HTTP ${r.status}`; refused = r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429; }   // refused: the same frames would be refused again
    } catch (e) { error = String(e?.message || e); }
    if (!error) {
      this.posted += batch.length;
      if (this.failing) { this.tell(); this.failing = null; }
      return;
    }
    this.failed += batch.length;
    this.failing ||= { since: performance.now(), frames: 0, error, told: false };
    if (refused) this.give(batch.length);
    else { this.waiting.unshift(...batch.filter((b) => !again.has(b))); under.unshift(...batch.filter((b) => again.has(b))); }
    this.failing.frames = Math.max(this.failing.frames, refused ? batch.length : this.waiting.length);
    if (refused || performance.now() - this.failing.since > TELL_MS) this.tell();
    this.trim();
  }
  /** Once for a run of failures. Not at its first moment, so that the line of a short failure has its whole count. */
  tell() {
    if (this.failing.told) return;
    this.failing.told = true;
    this.log('trace:failed', { frames: this.failing.frames, error: this.failing.error });
  }
  give(frames) { this.lost += frames; this.log('trace:lost', { frames }); }
  trim() { if (this.waiting.length > KEEP_MAX) this.give(this.waiting.splice(0, SEND_MAX).length); }
}
