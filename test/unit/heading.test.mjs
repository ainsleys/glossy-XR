import { test } from 'node:test';
import assert from 'node:assert/strict';
import { headingOf, inScene, turnedAbout, faced, unfaced, NO_TURNS, withTurn, withoutTurns } from '../../shared/heading.js';

const rad = (d) => (d * Math.PI) / 180;
/** An orientation from a heading to the left, a pitch up and a roll, in degrees: turned about y first, then x, then z. */
function look(yaw, pitch = 0, roll = 0) {
  const mul = (a, b) => ({ x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y, y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x, z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w, w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z });
  const about = (axis, d) => ({ x: 0, y: 0, z: 0, [axis]: Math.sin(rad(d) / 2), w: Math.cos(rad(d) / 2) });
  return mul(mul(about('y', yaw), about('x', pitch)), about('z', roll));
}
const near = (a, b, what = '') => { for (const k of Object.keys(b)) assert.ok(Math.abs(a[k] - b[k]) < 1e-9, `${what} ${k}: ${a[k]} is not ${b[k]}`); };
/** The same direction, whatever the number of whole turns. */
const sameWay = (a, b) => assert.ok(Math.abs(Math.sin((a - b) / 2)) < 1e-9, `${a} is not the way of ${b}`);

test('a heading is 0 along -z and grows to the left, whatever the pitch and the roll of the head', () => {
  for (const yaw of [0, 30, 90, 120, 179, -45, -120]) for (const pitch of [0, 40, -70]) for (const roll of [0, 25]) sameWay(headingOf(look(yaw, pitch, roll)), rad(yaw));
});
test('a head within 10 degrees of straight up or down has no heading, and one a little less steep has', () => {
  for (const pitch of [90, 82, -82, -90]) assert.equal(headingOf(look(-120, pitch)), null);
  for (const pitch of [78, -78]) sameWay(headingOf(look(-120, pitch)), rad(-120));
});
test('a turn about a point leaves that point where it is, and a quarter turn to the left takes ahead to the left', () => {
  const area = { x: 1, z: -2, yaw: 0.4 }, own = { x: 0.3, z: 0.6 }, at = inScene(area, own);
  const after = turnedAbout(area, at, rad(75));
  near(inScene(after, own), at); assert.ok(Math.abs(after.yaw - 0.4 - rad(75)) < 1e-12);
  near(inScene(turnedAbout({ x: 0, z: 0, yaw: 0 }, { x: 0, z: 0 }, rad(90)), { x: 0, z: -1 }), { x: -1, z: 0 });
});
test('faced: the head looks the way the play area faced, over the same point of the scene', () => {
  for (const area of [{ x: 0, z: 0, yaw: 0 }, { x: 2, z: -1, yaw: 0.7 }]) for (const deg of [120, -120, 180, 5]) {
    const seat = { x: 0.3, z: 0.6, heading: rad(deg) }, after = faced(area, seat);
    sameWay(after.yaw + seat.heading, area.yaw);
    near(inScene(after, seat), inScene(area, seat));
  }
});
test('unfaced takes the facing out and keeps the steps and turns made since', () => {
  const start = { x: 0.5, z: -1, yaw: 0.2 }, seat = { x: 0.3, z: 0.6, heading: rad(-120) };
  near(unfaced(faced(start, seat), seat), start);
  const travel = (a) => { const t = turnedAbout(a, { x: 1.1, z: 0.4 }, rad(50)); return { x: t.x - 0.8, z: t.z + 1.5, yaw: t.yaw }; };   // the same turn and step in the scene
  near(unfaced(travel(faced(start, seat)), seat), travel(start));
});
test('without the turns of a session the play area stands as before it, moved by the steps alone, wherever the head was at each turn', () => {
  const start = { x: 2, z: -1, yaw: 0 }, seat = { x: 0.3, z: 0.6, heading: rad(-120) }, step = { x: -0.8, z: 1.5 };
  const session = (...parts) => { let area = start, sum = NO_TURNS; for (const p of parts) { const to = p(area); if (p !== walk) sum = withTurn(sum, area, to); area = to; } return withoutTurns(area, sum); };
  const about = (own, deg) => (a) => turnedAbout(a, inScene(a, own), rad(deg)), walk = (a) => ({ ...a, x: a.x + step.x, z: a.z + step.z });
  const face = (a) => faced(a, seat), unface = (a) => unfaced(a, seat), onSeat = about(seat, 90), leaning = about({ x: 0.6, z: 0.5 }, 90), away = about({ x: 1.3, z: 0.6 }, -30);
  near(session(face, onSeat), start, 'one turn');
  near(session(face, onSeat, leaning, away), start, 'three turns about three points');
  near(session(face, onSeat, unface), start, 'a recentre that found no heading before the session ended');
  near(session(face, onSeat, unface, (a) => faced(a, { x: 0, z: 0.1, heading: rad(20) }), leaning), start, 'a recentre between two turns');
  near(session(face, onSeat, walk, leaning), { ...start, x: start.x + step.x, z: start.z + step.z }, 'a step between two turns');
});
