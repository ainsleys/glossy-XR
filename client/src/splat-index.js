// Which splat a ray meets first. A Gaussian splat has no surface, so the aim is a narrow cone: the nearest splat centre
// inside it. The page asks this once a frame while the always-on recording listens, and a captured room has hundreds
// of thousands of centres. Going through all of them took 3.6 ms a frame in a room of 500,000 on a fast laptop (23 Dec
// 2026), and a headset has 13.9 ms for the whole frame at 72 frames a second.
//
// So the centres are sorted once into cells of a grid, and each cell keeps a ball that holds all of its centres. A ray
// passes over a cell whose ball lies outside the cone, behind the ray, or farther than the best centre so far. What is
// passed over cannot hold the answer, so the result is the one a search through every centre gives, or another centre at
// exactly the same distance.

const CENTRES_PER_CELL = 48;      // aimed at on average, over the cells that hold any

/** `xyz`: Float32Array of n centres, three numbers each. It is reordered in place. A centre that is not a finite number is
 *  left out, and what stands in `xyz` past the centres that are kept means nothing. */
export function splatIndex(xyz, n) {
  let kept = 0;
  for (let i = 0; i < n; i++) {
    const x = xyz[i * 3], y = xyz[i * 3 + 1], z = xyz[i * 3 + 2];
    if (Number.isFinite(x + y + z)) { xyz[kept * 3] = x; xyz[kept * 3 + 1] = y; xyz[kept * 3 + 2] = z; kept++; }
  }
  n = kept;
  // The grid spans the middle 98% of the centres on each axis, read from a sample. A capture has stray splats far
  // outside the room, and a grid stretched over them would have the whole room in a few cells. A stray one goes into
  // the nearest cell at the edge, and that cell's ball reaches out to it.
  const lo = [0, 0, 0], hi = [0, 0, 0], every = Math.max(1, Math.floor(n / 4096));
  for (let a = 0; a < 3 && n; a++) {
    const s = []; for (let i = 0; i < n; i += every) s.push(xyz[i * 3 + a]);
    s.sort((u, v) => u - v); lo[a] = s[Math.floor(0.01 * (s.length - 1))]; hi[a] = s[Math.ceil(0.99 * (s.length - 1))];
  }
  // Splats lie on surfaces, so the cells that hold any grow with the square of the grid's fineness, not the cube.
  const side = Math.max(1, Math.min(96, Math.round(Math.sqrt(n / CENTRES_PER_CELL / 6))));
  const size = [0, 1, 2].map((a) => (hi[a] - lo[a]) / side || 1);
  const at = (v, a) => Math.min(side - 1, Math.max(0, Math.floor((v - lo[a]) / size[a])));
  const cellOf = new Uint32Array(n), start = new Uint32Array(side ** 3 + 1);
  for (let i = 0; i < n; i++) { const c = (at(xyz[i * 3], 0) * side + at(xyz[i * 3 + 1], 1)) * side + at(xyz[i * 3 + 2], 2); cellOf[i] = c; start[c + 1]++; }
  for (let c = 0; c < side ** 3; c++) start[c + 1] += start[c];
  const from = xyz.slice(0, n * 3), next = start.slice();
  for (let i = 0; i < n; i++) { const k = next[cellOf[i]]++; xyz[k * 3] = from[i * 3]; xyz[k * 3 + 1] = from[i * 3 + 1]; xyz[k * 3 + 2] = from[i * 3 + 2]; }
  // one ball for each cell that holds any: its middle, its radius, and its stretch of the sorted centres
  const balls = [];
  for (let c = 0; c < side ** 3; c++) {
    const a = start[c], b = start[c + 1]; if (a === b) continue;
    const l = [Infinity, Infinity, Infinity], h = [-Infinity, -Infinity, -Infinity];
    for (let i = a * 3; i < b * 3; i++) { const k = i % 3; if (xyz[i] < l[k]) l[k] = xyz[i]; if (xyz[i] > h[k]) h[k] = xyz[i]; }
    const m = [0, 1, 2].map((k) => (l[k] + h[k]) / 2); let r2 = 0;
    for (let i = a; i < b; i++) r2 = Math.max(r2, (xyz[i * 3] - m[0]) ** 2 + (xyz[i * 3 + 1] - m[1]) ** 2 + (xyz[i * 3 + 2] - m[2]) ** 2);
    balls.push(...m, Math.sqrt(r2) + 1e-6, a, b);
  }
  const cells = Float64Array.from(balls), count = cells.length / 6;
  const index = {
    cells: count,
    looked: 0,                    // how many centres the last ray looked at
    /** The nearest centre along the ray (o, unit direction d) that is within coneTan of it: its place in `xyz`, or -1. */
    nearest(ox, oy, oz, dx, dy, dz, coneTan) {
      let bestT = Infinity, best = -1, looked = 0;
      for (let c = 0; c < count; c++) {
        const k = c * 6, cx = cells[k] - ox, cy = cells[k + 1] - oy, cz = cells[k + 2] - oz, r = cells[k + 3];
        const ct = cx * dx + cy * dy + cz * dz;
        if (ct + r <= 0 || ct - r >= bestT) continue;                          // behind the ray, or farther than the best
        const reach = coneTan * (ct + r) + r;                                   // the cone at its widest inside the ball, and the ball
        if (cx * cx + cy * cy + cz * cz - ct * ct >= reach * reach) continue;    // beside the cone
        for (let i = cells[k + 4], end = cells[k + 5]; i < end; i++) {
          const vx = xyz[i * 3] - ox, vy = xyz[i * 3 + 1] - oy, vz = xyz[i * 3 + 2] - oz, t = vx * dx + vy * dy + vz * dz;
          if (t <= 0 || t >= bestT) continue;
          const w = coneTan * t;
          if (vx * vx + vy * vy + vz * vz - t * t < w * w) { bestT = t; best = i; }
        }
        looked += cells[k + 5] - cells[k + 4];
      }
      index.looked = looked;
      return best;
    },
  };
  return index;
}
