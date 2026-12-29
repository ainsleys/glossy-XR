// Which way a head or the play area points on the floor, and turning the play area about a point of the floor. Pure, so
// the unit tests run the same arithmetic as the page (client/src/travel.js).
//
// A heading is an angle in radians about the vertical, as three.js's rotation.y: 0 looks along -z, and it grows to the
// left. A place on the floor is { x, z }. The play area (the page's `rig`) is { x, z, yaw }.

// A head pitched to within 10 degrees of straight up or straight down has no heading: a small tilt there swings it anywhere.
export const LEVEL_MIN = Math.sin((10 * Math.PI) / 180);

/** The heading of a head from its orientation quaternion { x, y, z, w }, or null when it points almost straight up or down. */
export function headingOf({ x, y, z, w }) {
  const right = -2 * (x * z + w * y), ahead = 1 - 2 * (x * x + y * y);   // where the head's own -z goes: along +x, and along -z
  return Math.hypot(right, ahead) < LEVEL_MIN ? null : Math.atan2(-right, ahead);
}

/** A direction or offset on the floor, turned by `by` radians. */
export function turned({ x, z }, by) {
  const c = Math.cos(by), s = Math.sin(by);
  return { x: x * c + z * s, z: z * c - x * s };
}

/** Where a place given in the play area's own coordinates is in the scene. */
export function inScene(area, place) {
  const p = turned(place, area.yaw);
  return { x: area.x + p.x, z: area.z + p.z };
}

/** The play area after a turn by `by` radians about the scene's floor point `about`, which stays where it is. */
export function turnedAbout(area, about, by) {
  const d = turned({ x: area.x - about.x, z: area.z - about.z }, by);
  return { x: about.x + d.x, z: about.z + d.z, yaw: area.yaw + by };
}

/**
 * The play area turned about the wearer's head so that the head looks the way the area faced. `seat` is the head in the
 * area's own coordinates, { x, z, heading }. The scene's point under the head stays under it.
 */
export const faced = (area, seat) => turnedAbout(area, inScene(area, seat), -seat.heading);

/** Takes `faced` back out, and keeps every step and turn made since: the area is where it would be had it never been faced. */
export const unfaced = (area, seat) => turnedAbout(area, inScene(area, seat), seat.heading);

// The sum of what the turns of a headset session changed in the play area, the facing's own among them. A turn about any
// point shifts the area and adds to its yaw, and a step only shifts it, so the changes add up. Taking the sum off leaves
// the area where it was, shifted by the steps alone, wherever the head was at each turn and wherever it is now.
export const NO_TURNS = { x: 0, z: 0, yaw: 0 };
/** The sum with one more turn, which takes the area from `before` to `after`. */
export const withTurn = (sum, before, after) => ({ x: sum.x + after.x - before.x, z: sum.z + after.z - before.z, yaw: sum.yaw + after.yaw - before.yaw });
/** The play area without the turns of the sum. */
export const withoutTurns = (area, sum) => ({ x: area.x - sum.x, z: area.z - sum.z, yaw: area.yaw - sum.yaw });
