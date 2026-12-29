// The room that test/fixtures/derived-notes.proposals.json speaks of, and the proposals themselves: a 6 m room with a table
// that has things on it, a cupboard, a chest, a locker and a bench, seen from a chair by its south wall.
import fs from 'node:fs';
import { roomObj } from './scenes.mjs';

export const SEAT = [0, 1.2, 0.9];                               // the head of somebody who sits, looking north
export const THINGS = {
  table: { centre: [0, 0.72, -1.5], size: [1.6, 0.06, 0.7] },
  pot: { centre: [-0.5, 0.9, -1.5], size: [0.25, 0.3, 0.25] },
  cup: { centre: [0.05, 0.82, -1.35], size: [0.1, 0.14, 0.1] },
  jug: { centre: [0.4, 0.87, -1.55], size: [0.14, 0.24, 0.14] },
  plate: { centre: [0.7, 0.765, -1.3], size: [0.22, 0.03, 0.22] },
  cupboard: { centre: [1.8, 0.9, -2.7], size: [0.9, 1.8, 0.5] },
  chest: { centre: [-1.9, 0.3, -1.6], size: [0.9, 0.6, 0.5] },
  locker: { centre: [-2.6, 0.585, -1.28], size: [0.48, 1.17, 0.48] },   // 50 degrees to the left, its top just below the eyes: where the left side arrow comes up
  // a top on four legs, with a bar between them at half the height
  bench: {
    centre: [1.7, 0.3, -0.9], size: [1, 0.6, 0.5],
    parts: [{ centre: [1.7, 0.575, -0.9], size: [1, 0.05, 0.5] }, ...[1.23, 2.17].flatMap((x) => [-1.12, -0.68].map((z) => ({ centre: [x, 0.275, z], size: [0.06, 0.55, 0.06] }))), { centre: [1.7, 0.3, -0.9], size: [0.9, 0.08, 0.05] }],
  },
};
export const roomFile = () => roomObj(Object.entries(THINGS).map(([name, box]) => ({ name, ...box })));
/** The proposals file for a project. */
export const proposalsFor = (project, over = {}) => ({ ...JSON.parse(fs.readFileSync(new URL('./derived-notes.proposals.json', import.meta.url), 'utf8')), project: project.id, ...over });
