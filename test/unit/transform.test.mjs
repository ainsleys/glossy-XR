// node --test: the point a note keeps on a moved model (shared/transform.js), against three.js's own matrices as
// applyTransform in client/src/main.js sets them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { carry } from '../../shared/transform.js';

/** The group's matrix, set as the page sets it. */
function drawn(t) {
  const g = new THREE.Group(), r = THREE.MathUtils.degToRad;
  g.scale.setScalar(t.scale); g.rotation.set(r(t.rotX), r(t.rotY), r(t.rotZ)); g.position.set(t.x, t.y, t.z);
  g.updateMatrixWorld(true);
  return g.matrixWorld;
}
const T = (o = {}) => ({ scale: 1, rotX: 0, rotY: 0, rotZ: 0, x: 0, y: 0, z: 0, pointSize: 0.01, ...o });
const near = (a, b, what) => { for (const k of ['x', 'y', 'z']) assert.ok(Math.abs(a[k] - b[k]) < 1e-9, `${what} ${k}: ${a[k]} is not ${b[k]}`); };
const from = T({ scale: 0.5, rotX: -90, rotY: 25, rotZ: 10, x: 1, y: 0.5, z: -2 }), to = T({ scale: 2.5, rotX: 13, rotY: -140, rotZ: 77, x: -3, y: 1, z: 4 });

test('the carried point is where three.js draws that point of the model, for turns about every axis', () => {
  for (const [a, b] of [[from, to], [to, from], [T(), T({ rotX: 90 })], [T(), T({ rotY: 90 })], [T(), T({ rotZ: 90 })], [T({ rotX: 30, rotY: 40 }), T({ rotY: 40, rotZ: 50 })]]) {
    const local = new THREE.Vector3(0.3, -0.7, 1.1);
    near(carry(local.clone().applyMatrix4(drawn(a)), a, b), local.clone().applyMatrix4(drawn(b)), JSON.stringify([a, b]));
  }
});
test('moving the model back brings the point back', () => {
  const p = { x: 0.2, y: 1.3, z: -1.8 };
  near(carry(carry(p, from, to), to, from), p, 'back');
});
test('nothing moves when the transform is the same, or when the model was never placed', () => {
  const p = { x: 0.1, y: 0.2, z: 0.3 };
  assert.deepEqual(carry(p, from, { ...from, pointSize: 0.5 }), p);
  assert.deepEqual(carry(p, {}, to), p);
  assert.deepEqual(carry(p, from, {}), p);
});
