// The two arrows that turn a wearer whose chair does not turn: when each one shows and hides, where it stands, whether
// the head is aimed at it, and how close together two turns may come. Pure, so the unit tests run the rules the page
// runs (client/src/travel.js; the drawing is client/src/arrows.js).
//
// Angles are in degrees, positive to the left, and places are { x, y, z } in the play area's own coordinates. The body's
// forward is the way the play area was faced (updateFacing in travel.js): a look to the side does not change it.

export const SIDES = ['left', 'right'];
export const TURN_BY = { left: 90, right: -90 };         // one pinch on an arrow
export const SHOW = { past: 35, ms: 300 };               // the head turned further than this from the body's forward, for this long
export const HIDE = { within: 30, ms: 500 };             // and back within this, for this long
// From the body's forward, from the height of the eyes, and metres from the head. At eye level, not a little below it: the
// status panel is fixed to the head just below the middle of the view, and an arrow 12 degrees down lay across its words.
export const PLACE = { aside: 50, below: 0, away: 1.2 };
export const SIZE = 0.1;                                 // metres: the square that an arrow fills and that the head aims at
export const TURN_GAP_MS = 400;                          // a pinch sooner than this after a turn turns nothing

const rad = (deg) => (deg * Math.PI) / 180;
/** The same direction, from -180 to 180 degrees. */
export const shortWay = (deg) => deg - 360 * Math.round(deg / 360);

/** Which arrows show. An arrow keeps the place of the head at the moment it came up, so it stands still from then on. */
export class SideArrows {
  constructor() { this.clear(); }
  clear() { this.shown = { left: null, right: null }; this.since = { left: null, right: null }; }
  /** Once a frame: the head's turn from the body's forward, the head's place, and the time in ms. */
  read(turned, head, now) {
    for (const side of SIDES) {
      const out = side === 'left' ? turned : -turned, up = !!this.shown[side];
      if (up ? out > HIDE.within : out <= SHOW.past) { this.since[side] = null; continue; }
      this.since[side] ??= now;
      if (now - this.since[side] < (up ? HIDE.ms : SHOW.ms)) continue;
      this.since[side] = null;
      this.shown[side] = up ? null : { x: head.x, y: head.y, z: head.z };
    }
    return this.shown;
  }
}

/** The middle of an arrow that came up for a head at `head`, with the body's forward at `forward` degrees. */
export function arrowPlace(head, forward, side) {
  const to = rad(forward + (side === 'left' ? PLACE.aside : -PLACE.aside)), level = PLACE.away * Math.cos(rad(PLACE.below));
  return { x: head.x - level * Math.sin(to), y: head.y - PLACE.away * Math.sin(rad(PLACE.below)), z: head.z - level * Math.cos(to) };
}

/** Whether a look from `eye` along `dir` meets the square of an arrow at `at`, which faces the head at `head` it came up for. */
export function aimedAt(at, head, eye, dir) {
  const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z, less = (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
  const out = less(head, at), n = Math.hypot(out.x, out.y, out.z), level = Math.hypot(out.x, out.z);
  const along = dot(dir, out) / n;
  if (along >= 0) return false;                            // looking away from its face
  const t = dot(less(at, eye), out) / n / along;
  if (t <= 0) return false;
  const p = less({ x: eye.x + dir.x * t, y: eye.y + dir.y * t, z: eye.z + dir.z * t }, at);
  const right = { x: out.z / level, y: 0, z: -out.x / level };
  const up = { x: (-out.y * out.x) / (n * level), y: level / n, z: (-out.y * out.z) / (n * level) };
  return Math.abs(dot(p, right)) <= SIZE / 2 && Math.abs(dot(p, up)) <= SIZE / 2;
}

/** Lets one turn through every TURN_GAP_MS. */
export class TurnGap {
  constructor() { this.last = -Infinity; }
  take(now) { if (now - this.last < TURN_GAP_MS) return false; this.last = now; return true; }
}
