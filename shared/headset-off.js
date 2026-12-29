// Whether the headset is on somebody's head, as far as a page can tell: a headset put down on a desk goes on delivering
// frames until it sleeps, and when it wakes the first frame comes with no act of the wearer. Pure, so the unit tests run the
// rule the page runs (client/src/headset-off.js, which pauses the recording and ends the headset session by it).
//
// The answer is one of three:
//   worn    the page may record
//   paused  the session's sound and the trace are not stored, and no note begins by itself, but one by a controller's trigger
//           is stored; the session log goes on, and while frames come so does its once-a-second line with the microphone's
//           level. `why` says for what: 'still', 'hidden' or 'gap'
//   ended   the page is to end the headset session; it stays so until begin()
//
// A clock is { now, wall }: performance.now() and Date.now(), in ms. Some systems stop the first while the machine sleeps, so
// the time between two frames is the longer of the two. Places are { x, y, z } in the play area, metres.

// A headset lying on a desk reports a position that wanders by about 2 mm in 10 s. A seated wearer's head, held as still as
// a person holds it, moved about 14 mm in its stillest 10 s. That is one measurement, so WITHIN_M and QUIET_MS are a start.
export const WITHIN_M = 0.005;      // a head that stays this near to one place is still
export const QUIET_MS = 10_000;     // still for this long, with no hand tracked and no speech heard: paused
// Speech holds that pause off, because losing a wearer's words is the worse error. A headset on a desk in a room where people
// talk hears speech too, and a living head does not stay within half a centimetre for a minute.
export const STILL_MS = 60_000;     // still for this long with no hand tracked: paused, whatever is heard
export const MOVED_M = 0.02;        // from paused back to worn: the head is further than this from where it rested
export const END_MS = 60_000;       // paused for this long in one stretch: ended
export const GAP_MS = 5000;         // no frame for longer than this (the headset slept, the session was hidden, or the system took the display): ended

const apart = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const between = (from, to) => Math.max(to.now - from.now, to.wall - from.wall);

export class HeadsetOff {
  constructor() { this.begin(); }
  /** A headset session begins. */
  begin() {
    this.state = 'worn';
    this.why = null;                 // why it is paused or ended
    this.back = null;                // why it went on: 'hand', 'moved' or 'visible'
    this.hidden = false;
    this.last = null;                // the clock of the last frame
    this.pausedAt = 0;
    this.settle(null, 0);
  }
  /** Something of a living wearer was seen: the head rests at `head` from here. */
  settle(head, now) { this.rest = head && { x: head.x, y: head.y, z: head.z }; this.stillFrom = this.quietFrom = now; }
  pause(why, now) { this.state = 'paused'; this.why = why; this.pausedAt = now; }
  end(why) { this.state = 'ended'; this.why = why; }
  goOn(back, head, now) { this.state = 'worn'; this.why = null; this.back = back; this.settle(head, now); }

  /**
   * The page or the headset session is hidden, or shown again. What was paused by it goes on at the next frame, when that
   * comes within GAP_MS of the frame before. By the WebXR standard a hidden session gets no frames, so one that was hidden
   * for longer is ended at its first frame, as after a sleep. One that was hidden from its start, before any frame came, has
   * no frame to count from and goes on at its first. A headset that goes on sending frames while hidden goes on.
   */
  setHidden(hidden, now) {
    this.hidden = hidden;
    if (hidden && this.state === 'worn') this.pause('hidden', now);
  }

  /** Once a frame. head: the headset's place, or null when it has none; hand: a hand is tracked; speech: the page hears speech. */
  read(clock, { head, hand, speech }) {
    if (this.state === 'ended') return this.state;
    const late = this.last && between(this.last, clock) > GAP_MS, now = clock.now;
    this.last = clock;
    if (late) { this.end('gap'); return this.state; }
    if (this.state === 'worn') {
      if (hand || (head && (!this.rest || apart(head, this.rest) > WITHIN_M))) this.settle(head || this.rest, now);
      else if (speech) this.quietFrom = now;
      if (this.rest && (now - this.quietFrom >= QUIET_MS || now - this.stillFrom >= STILL_MS)) this.pause('still', now);
      return this.state;
    }
    if (!this.hidden) {
      if (this.why === 'hidden') this.goOn('visible', head, now);
      else if (hand) this.goOn('hand', head, now);
      else if (head && apart(head, this.rest) > MOVED_M) this.goOn('moved', head, now);
    }
    return this.over(now);
  }

  /** Now and then by a timer, because a headset that sleeps delivers no frame: a gap pauses at once, and a pause ends on time. */
  idle(clock) {
    if (this.state === 'worn' && this.last && between(this.last, clock) > GAP_MS) this.pause('gap', clock.now);
    return this.over(clock.now);
  }

  over(now) {
    if (this.state === 'paused' && now - this.pausedAt >= END_MS) this.end(this.why);
    return this.state;
  }
}
