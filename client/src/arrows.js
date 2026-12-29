// The two side arrows as they are drawn: a flat arrow each with a dark edge, light grey, and white while the head is aimed
// at it. The edge shows it on a light thing and the fill on a dark one. They ride on the play area and are in no list that
// the page aims at, so a ray for a note passes through them. The rules are shared/side-arrows.js; client/src/travel.js
// reads the head, turns the play area and calls the two functions here.

import * as THREE from 'three';
import { SIDES, SIZE, PLACE } from '../../shared/side-arrows.js';

const EDGE = 0x101418, WAITING = 0xb8b8b8, AIMED = 0xffffff;
// pointing right, in shares of SIZE; the fill is the outline drawn in by 0.055, which leaves an edge of 5.5 mm
const OUTLINE = [[-0.45, 0.17], [0, 0.17], [0, 0.43], [0.48, 0], [0, -0.43], [0, -0.17], [-0.45, -0.17]];
const FILL = [[-0.395, 0.115], [0.055, 0.115], [0.055, 0.307], [0.398, 0], [0.055, -0.307], [0.055, -0.115], [-0.395, -0.115]];

function flat(points, to, color, order) {
  const shape = new THREE.Shape(points.map(([x, y]) => new THREE.Vector2(to * x * SIZE, y * SIZE)));
  const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshBasicMaterial({ color, transparent: true, depthTest: false, depthWrite: false, fog: false, side: THREE.DoubleSide }));
  mesh.renderOrder = order;
  return mesh;
}

export class ArrowMarks {
  /** @param {THREE.Object3D} area  the play area, whose own coordinates the places are in */
  constructor(area) {
    this.mesh = {}; this.fill = {};
    for (const side of SIDES) {
      const to = side === 'left' ? -1 : 1, mesh = this.mesh[side] = flat(OUTLINE, to, EDGE, 1001);   // over the panels, which are 998 to 1000
      mesh.name = `turn-arrow-${side}`; mesh.visible = false; mesh.rotation.order = 'YXZ';
      mesh.add(this.fill[side] = flat(FILL, to, WAITING, 1002));
      area.add(mesh);
    }
  }
  /** Stands an arrow at `at`, turned to the head it came up for, or takes it away (null). `forward`: the body's, in degrees. */
  stand(side, at, forward = 0) {
    const mesh = this.mesh[side];
    mesh.visible = !!at;
    if (!at) return;
    mesh.position.set(at.x, at.y, at.z);
    mesh.rotation.set(THREE.MathUtils.degToRad(-PLACE.below), THREE.MathUtils.degToRad(forward + (side === 'left' ? PLACE.aside : -PLACE.aside)), 0);
  }
  /** Turns the arrow of one side white, and the other grey; null turns both grey. */
  light(side) { for (const s of SIDES) this.fill[s].material.color.set(s === side ? AIMED : WAITING); }
}
