// The search for the splat a ray meets (client/src/splat-index.js): it gives what a search through every centre gives,
// and it looks at a small part of the centres. The page runs it once a frame in the headset.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splatIndex } from '../../client/src/splat-index.js';

const CONE = 0.026;
function random(seed) { let s = seed; return () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; }; }
/** A room of n centres, 7 m by 3 m by 7 m: walls, floor and ceiling a few centimetres thick, and four things standing in it. In random order. */
function roomOf(n, seed = 1) {
  const r = random(seed), xyz = new Float32Array(n * 3), S = [7, 3, 7], things = [[-1.5, 0.5, -2], [2, 0.4, -1], [1, 0.6, 2.2], [-2.4, 0.9, 1.5]];
  for (let i = 0; i < n; i++) {
    let p;
    if (r() < 0.75) { p = S.map((s, a) => (r() - 0.5) * s + (a === 1 ? 1.5 : 0)); const a = Math.floor(r() * 3), side = r() < 0.5 ? -0.5 : 0.5; p[a] = side * S[a] + (a === 1 ? 1.5 : 0) + (r() - 0.5) * 0.06; }
    else p = things[Math.floor(r() * 4)].map((v) => v + (r() + r() - 1) * 0.5);
    xyz.set(p, i * 3);
  }
  return xyz;
}
/** The distance along the ray of the nearest centre in the cone, by going through all of them. */
function everyCentre(xyz, n, o, d) {
  let best = Infinity;
  for (let i = 0; i < n; i++) {
    const v = [xyz[i * 3] - o[0], xyz[i * 3 + 1] - o[1], xyz[i * 3 + 2] - o[2]], t = v[0] * d[0] + v[1] * d[1] + v[2] * d[2];
    if (t > 0 && t < best && v[0] ** 2 + v[1] ** 2 + v[2] ** 2 - t * t < (CONE * t) ** 2) best = t;
  }
  return best;
}
function rays(count, seed) {
  const r = random(seed);
  return Array.from({ length: count }, () => { const y = r() * 1.4 - 0.7, a = r() * 2 * Math.PI, k = Math.sqrt(1 - y * y); return { o: [(r() - 0.5) * 4, 1 + r(), (r() - 0.5) * 4], d: [Math.cos(a) * k, y, Math.sin(a) * k] }; });
}
/** Checks every ray against the full search. Returns the share of the centres looked at: the mean and the most. */
function compare(xyz, n, list) {
  const all = xyz.slice(), index = splatIndex(xyz, n); let sum = 0, most = 0, met = 0;
  for (const { o, d } of list) {
    const i = index.nearest(...o, ...d, CONE), want = everyCentre(all, n, o, d);
    if (i < 0) assert.equal(want, Infinity);
    else { met++; assert.ok(Math.abs((xyz[i * 3] - o[0]) * d[0] + (xyz[i * 3 + 1] - o[1]) * d[1] + (xyz[i * 3 + 2] - o[2]) * d[2] - want) < 1e-9, `at ${want}`); }
    sum += index.looked / n; most = Math.max(most, index.looked / n);
  }
  return { mean: sum / list.length, most, met };
}

test('the search gives the centre that a search through every centre gives, and looks at a few in a hundred', () => {
  const n = 120_000, { mean, most, met } = compare(roomOf(n), n, rays(300, 7));
  assert.ok(met > 290, `${met} of 300 rays met the room`);
  assert.ok(mean < 0.02 && most < 0.08, `looked at ${(mean * 100).toFixed(2)}% of the centres on average, ${(most * 100).toFixed(2)}% at most`);
});

test('stray splats far outside the room do not slow the search or change its answer', () => {
  const n = 120_000, xyz = roomOf(n, 3), r = random(9);
  for (let i = 0; i < 60; i++) xyz.set([(r() - 0.5) * 4000, (r() - 0.5) * 4000, (r() - 0.5) * 4000], Math.floor(r() * n) * 3);
  const { mean } = compare(xyz, n, rays(200, 11));
  assert.ok(mean < 0.04, `looked at ${(mean * 100).toFixed(2)}% of the centres on average`);
});

test('a centre that is not a number is left out, and the rest are found', () => {
  const n = 5000, xyz = roomOf(n, 5); for (let i = 0; i < n; i += 50) xyz[i * 3 + (i % 3)] = i % 100 ? NaN : Infinity;
  assert.ok(compare(xyz, n, rays(100, 13)).met > 0);
});

test('no centres, one centre, and many in one place', () => {
  assert.equal(splatIndex(new Float32Array(0), 0).nearest(0, 0, 0, 0, 0, -1, CONE), -1);
  const one = new Float32Array([0, 0, -2]); assert.equal(splatIndex(one, 1).nearest(0, 0, 0, 0, 0, -1, CONE), 0);
  assert.equal(splatIndex(one, 1).nearest(0, 0, 0, 0, 0, 1, CONE), -1);      // behind the ray
  const same = new Float32Array(3000).fill(1); assert.ok(splatIndex(same, 1000).nearest(0, 0, 0, 1 / Math.sqrt(3), 1 / Math.sqrt(3), 1 / Math.sqrt(3), CONE) >= 0);
});
