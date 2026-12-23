// Where a point of a model goes when the model's transform changes. The page draws a model with its group's scale, then
// rotation (rotX, rotY, rotZ in degrees, three.js's XYZ order: Z is applied to the model first and X last), then position
// (applyTransform in client/src/main.js). A note on a model keeps its place on it, and the server and the page both
// work out that place here, so what is stored and what is drawn agree.

export const isPlaced = (t) => !!t && Object.keys(t).length > 0;   // {} means "not placed yet"

/** The rotation as rows of a 3 by 3 matrix: Rx * Ry * Rz. */
function rotation(t) {
  const rad = (d) => ((Number(d) || 0) * Math.PI) / 180;
  const a = Math.cos(rad(t.rotX)), b = Math.sin(rad(t.rotX)), c = Math.cos(rad(t.rotY)), d = Math.sin(rad(t.rotY)), e = Math.cos(rad(t.rotZ)), f = Math.sin(rad(t.rotZ));
  return [
    [c * e, -c * f, d],
    [a * f + b * e * d, a * e - b * f * d, -b * c],
    [b * f - a * e * d, b * e + a * f * d, a * c],
  ];
}

/** A direction {x, y, z} after the same motion: turned, and not moved or scaled. */
export function carryDirection(d, from, to) {
  const o = carry({ x: 0, y: 0, z: 0 }, from, to), p = carry(d, from, to);
  const [x, y, z] = [p.x - o.x, p.y - o.y, p.z - o.z], n = Math.hypot(x, y, z) || 1, was = Math.hypot(d.x, d.y, d.z);
  return { x: (x / n) * was, y: (y / n) * was, z: (z / n) * was };
}

/**
 * The point {x, y, z} after the model it is on went from transform `from` to transform `to`. The same point when the
 * model does not move, or when either transform is empty: a model that was never placed has no place to carry a point from.
 * Also when the numbers overflow (a scale of 1e-310): a point left behind is better than none, and the database takes none.
 */
export function carry(p, from, to) {
  if (!isPlaced(from) || !isPlaced(to)) return { x: p.x, y: p.y, z: p.z };
  if (['scale', 'rotX', 'rotY', 'rotZ', 'x', 'y', 'z'].every((k) => (from[k] ?? (k === 'scale' ? 1 : 0)) === (to[k] ?? (k === 'scale' ? 1 : 0)))) return { x: p.x, y: p.y, z: p.z };
  const at = (t) => [t.x || 0, t.y || 0, t.z || 0];
  const A = rotation(from), B = rotation(to), k = (to.scale || 1) / (from.scale || 1), o = at(from), n = at(to);
  const d = [p.x - o[0], p.y - o[1], p.z - o[2]];
  const local = [0, 1, 2].map((i) => k * (A[0][i] * d[0] + A[1][i] * d[1] + A[2][i] * d[2]));   // the transpose of a rotation undoes it
  const [x, y, z] = [0, 1, 2].map((i) => n[i] + B[i][0] * local[0] + B[i][1] * local[1] + B[i][2] * local[2]);
  return [x, y, z].every(Number.isFinite) ? { x, y, z } : { x: p.x, y: p.y, z: p.z };
}
