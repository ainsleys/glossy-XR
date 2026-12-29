// Travel: locomotion in the headset (thumb microgestures, thumbsticks, snap turn, the scooter push,
// steps and glides), desktop walking, the floor and obstacle tests they share, and the raw hand and head trace (tracer). Moved out of
// main.js; main.js calls the update functions from its animation loop.
//
// This file and main.js import each other. That works only while nothing here reads an import from main.js
// or from capture.js, playback.js, panel.js or travel.js while the file loads: use them inside functions only.

import * as THREE from 'three';
import { SlideDetector } from '../../shared/thumb-slide.js';
import { HandHold, HOLD } from '../../shared/thumb-hold.js';
import { thumbInFingerFrame } from '../../shared/thumb-joystick.js';
import { STRINGS } from '../../shared/strings.js';
import { headingOf, inScene, turnedAbout, faced, unfaced, NO_TURNS, withTurn, withoutTurns } from '../../shared/heading.js';
import { SIDES, SideArrows, TurnGap, TURN_BY, arrowPlace, aimedAt, shortWay } from '../../shared/side-arrows.js';
import { ArrowMarks } from './arrows.js';
import { JOINTS } from './hands.js';
import { say, T, learned } from './panel.js';
import { headsetWorn } from './headset-off.js';
import { TraceSender } from './trace-sender.js';
import { renderer, camera, rig, room, loaded, xrHands, xrControllers, hud, log, project, lock, keys, captured, scene, handsPresent } from './main.js';

// ---- walking: floor-following and wall collision (desktop) ----------------
const EYE_HEIGHT = 1.6, BODY_RADIUS = 0.35, STEP_UP = 0.4;
const walkRay = new THREE.Raycaster();
walkRay.firstHitOnly = true;                            // three-mesh-bvh: stop at the nearest hit
const _down = new THREE.Vector3(0, -1, 0), _from = new THREE.Vector3(), _dir = new THREE.Vector3(), _n = new THREE.Vector3();

function collidables() {
  const out = [];
  for (const e of loaded.values()) if (e.model?.kind === 'mesh' && !e.model.imageMode && e.group.visible) out.push(e.model.object);
  if (room.visible) out.push(room);
  return out;
}
// Something to walk into that the horizontal ray at 1 m passes over or under: a chest, a table top, a shelf at
// chest height (14 Dec 2026: travel went through the chest and the table). A ray straight down from just under
// head height at the place the body is going; anything it meets higher than a step is in the way.
const HEAD_CLEAR = 1.5;
/** The same, unless the head is already over such a thing (leaning over a table to look): then every way out would be refused. Gives the thing's name, or null. */
function lowObstacleAhead(x, z, floorY) { const by = lowObstacle(x, z, floorY); return by && !lowObstacle(_head.x, _head.z, floorY) ? by : null; }
function lowObstacle(x, z, floorY) {
  const targets = collidables(); if (!targets.length) return null;
  _from.set(x, floorY + HEAD_CLEAR, z);
  walkRay.set(_from, _down); walkRay.far = HEAD_CLEAR - STEP_UP;
  const hit = walkRay.intersectObjects(targets, true).find((h) => h.object.type !== 'GridHelper');
  return hit ? hit.object.name || 'something' : null;
}
// Something in the way of travel along `dir` within `far` of where the person stands: a ray at hip height and one at
// knee height, from the head's place on the floor. The hip ray alone passed over anything lower than a metre, and the
// test for low things looks straight down, which an open bowl or basin lets through: on 16 Dec 2026 the emulated
// wearer pushed into the 0.68 m brazier of a house model and stood inside it. The knee ray is above the height of a
// step (STEP_UP), so a step is still climbed. The nearest hit, with the thing's name, or null.
// The knee ray can start inside a closed low thing when the head is over it (leaning over a chest to look), and the
// models are drawn on both sides, so it would meet the chest's inside and refuse every way out. A face the ray leaves
// (its normal along the ray) is therefore not in the way of the knee ray. The hip ray is read as before.
const PROBE_HEIGHTS = [1.0, 0.5];
function aheadHit(dir, far, targets) {
  let best = null;
  for (const h of PROBE_HEIGHTS) {
    walkRay.set(_probe.set(_head.x, rig.position.y + h, _head.z), dir); walkRay.far = far;
    const hit = walkRay.intersectObjects(targets, true).find((x) => x.object.type !== 'GridHelper' && (h >= 1.0 || !leaving(x, dir)));
    if (hit && (!best || hit.distance < best.distance)) best = hit;
  }
  return best;
}
const leaving = (hit, dir) => !!hit.face && _n.copy(hit.face.normal).transformDirection(hit.object.matrixWorld).dot(dir) > 0;
/** The name of what a ray hit: the mesh's, or the nearest named thing it is part of (a model's parts are often unnamed). */
function nameOf(hit) {
  if (!hit) return null;
  for (let o = hit.object; o && o.type !== 'Scene'; o = o.parent) if (o.name) return o.name;
  return 'something';
}
// floor height under a point, searching from knee height upward so small steps are climbable
function floorBelow(pos) {
  const targets = collidables(); if (!targets.length) return null;
  _from.set(pos.x, pos.y - EYE_HEIGHT + STEP_UP, pos.z);
  walkRay.set(_from, _down); walkRay.far = 4;
  const hit = walkRay.intersectObjects(targets, true).find((h) => h.object.type !== 'GridHelper');
  return hit ? hit.point.y : null;
}
// move horizontally by `delta`, sliding along walls
function walkMove(delta) {
  const targets = collidables();
  if (!targets.length || delta.lengthSq() === 0) { camera.position.add(delta); return; }
  let d = delta.clone();
  for (let pass = 0; pass < 2 && d.lengthSq() > 1e-10; pass++) {
    let blocked = null;
    for (const h of [0, -EYE_HEIGHT + 0.5]) {           // probe at eye level and at hip level
      _from.copy(camera.position); _from.y += h;
      _dir.copy(d).normalize();
      walkRay.set(_from, _dir); walkRay.far = d.length() + BODY_RADIUS;
      const hit = walkRay.intersectObjects(targets, true).find((x) => x.object.type !== 'GridHelper');
      if (hit && (!blocked || hit.distance < blocked.distance)) blocked = hit;
    }
    if (!blocked) { camera.position.add(d); return; }
    _n.copy(blocked.face.normal).transformDirection(blocked.object.matrixWorld); _n.y = 0; _n.normalize();
    const allowed = Math.max(0, blocked.distance - BODY_RADIUS);
    camera.position.addScaledVector(_dir, allowed);
    d.sub(_n.multiplyScalar(d.dot(_n)));                // slide: drop the component into the wall
    d.multiplyScalar(0.98);
  }
}

// Controllers: the thumbsticks move you the way every headset app does. Left stick glides you on the
// floor relative to where you look (1.2 m/s, walls stop you, the floor is followed); right stick
// snap-turns 30° per flick. This is the known-good fallback while hand locomotion stays a research thread.
const STICK_SPEED = 1.2, STICK_DEAD = 0.15, SNAP_ON = 0.7, SNAP_OFF = 0.3;
const stick = { snapArmed: true, movingSince: 0, lastLog: 0 };
const _sv = new THREE.Vector3(), _sr = new THREE.Vector3();
function updateSticks(dt, now) {
  const session = renderer.xr.getSession(); if (!session) return;
  let lx = 0, ly = 0, rx = 0;
  for (const src of session.inputSources) {
    if (src.hand || !src.gamepad || src.gamepad.axes.length < 4) continue;
    const [, , x, y] = src.gamepad.axes;                                          // xr-standard: 2,3 = thumbstick
    if (src.handedness === 'left') { lx = x; ly = y; } else if (src.handedness === 'right') rx = x;
  }
  // right stick: snap turn on a flick past SNAP_ON, re-armed when it comes back under SNAP_OFF
  if (stick.snapArmed && Math.abs(rx) > SNAP_ON) { stick.snapArmed = false; turnRig(rx < 0 ? TURN_DEG : -TURN_DEG); }
  else if (!stick.snapArmed && Math.abs(rx) < SNAP_OFF) stick.snapArmed = true;
  // left stick: glide, head-relative
  const mag = Math.hypot(lx, ly);
  if (mag < STICK_DEAD) { if (stick.movingSince) { log('move', { kind: 'stick', ms: Math.round(now - stick.movingSince) }); stick.movingSince = 0; } return; }
  if (!stick.movingSince) stick.movingSince = now;
  headWorld();
  _sr.set(-_fwd.z, 0, _fwd.x);                                                    // right of the gaze on the floor
  _sv.copy(_fwd).multiplyScalar(-ly).addScaledVector(_sr, lx).multiplyScalar(STICK_SPEED * Math.min(1, mag) * dt / Math.max(mag, 1e-6));
  const targets = collidables();
  if (targets.length && _sv.lengthSq() > 0) {
    if (aheadHit(_sv.clone().normalize(), _sv.length() + BODY_RADIUS, targets)) return;
    _sr.copy(_sv).normalize().multiplyScalar(BODY_RADIUS * 0.7);
    if (lowObstacleAhead(_head.x + _sv.x + _sr.x, _head.z + _sv.z + _sr.z, rig.position.y)) return;
  }
  rig.position.add(_sv);
  const floor = floorBelow(_probe.set(_head.x + _sv.x, rig.position.y + EYE_HEIGHT, _head.z + _sv.z));
  if (floor !== null) rig.position.y += (floor - rig.position.y) * Math.min(1, dt * 10);
}

// Microgestures (Quest Browser, oculus-hand profile): the thumb swiping along the side of the index
// finger, or tapping it, arrives as extra gamepad buttons 5–9 on the hand's input source. Confirmed on
// a Quest 2 on 21 Oct 2026. The hand chosen under Settings ("Thumb moves me", left by default) moves
// the person: forward and back swipes step a metre along the gaze, left and right swipes turn 30°;
// each move is a short glide, not a cut, and nothing is drawn or armed first. The other hand's
// gestures are logged and shown, nothing more, until the right hand has a job.

const STEP_M = 1.0, TURN_DEG = 30, GLIDE_MS = 220;
let glide = null;
const _head = new THREE.Vector3(), _fwd = new THREE.Vector3(), _probe = new THREE.Vector3();
function headWorld() {
  // Inside an XR frame the XR camera's local pose (reference space = rig space) is fresh but its world
  // matrix is not yet composed with the rig, so getWorldDirection there ignores any turn we made:
  // compose by hand. Measured 21 Oct: every move after a turn kept the old heading ("moving sideways").
  const cam = renderer.xr.isPresenting ? renderer.xr.getCamera() : camera;
  _head.copy(cam.position).applyQuaternion(rig.quaternion).add(rig.position);
  _fwd.set(0, 0, -1).applyQuaternion(cam.quaternion).applyQuaternion(rig.quaternion); _fwd.y = 0;
  if (_fwd.lengthSq() < 1e-6) _fwd.set(0, 0, -1);
  _fwd.normalize();
}
// The headset's own pose in the play area, from this frame, or null. three.js's joint camera sits a few centimetres behind
// the eyes (it holds both eyes' views), so a turn about that camera slides the wearer's seat.
function viewerPose() {
  if (!renderer.xr.isPresenting) return null;
  const space = renderer.xr.getReferenceSpace();
  return (space && renderer.xr.getFrame()?.getViewerPose(space)?.transform) || null;
}
const rigArea = () => ({ x: rig.position.x, z: rig.position.z, yaw: rig.rotation.y });
function setRigArea(a) { rig.position.x = a.x; rig.position.z = a.z; rig.rotation.y = a.yaw; }
/** The play area after a turn by `deg` (positive left) about the vertical through the head. */
function rigTurned(deg) {
  const pose = viewerPose();
  if (!pose) headWorld();
  return turnedAbout(rigArea(), pose ? inScene(rigArea(), pose.position) : { x: _head.x, z: _head.z }, THREE.MathUtils.degToRad(deg));
}
// Facing. A wearer on a fixed chair cannot turn the body, and the headset's floor has a forward of its own. So when a
// headset session begins, the page turns the play area about the head until the head looks the way the play area faced:
// the scene's forward. It does so once, on the first frame whose pose has a heading, and again after the
// headset's own recentre. Nothing else asks for it, so a long look to the side changes nothing.
// `seat` is the head as the play area was last faced for it. A recentre takes that facing out first: the next one then
// starts from the way the wearer's body faced and not from the turned play area. `turns` adds up what every turn of the
// session changed in the play area, the facings among them, and the end of the session takes that sum off. Outside a
// headset session the play area then always faces the scene's forward (a yaw of 0), and stands where it stood before the
// session, moved by the steps and glides alone. Where the head is when the session ends plays no part: the headset may
// have been put down away from the chair.
const facing = { due: false, seat: null, turns: NO_TURNS };
/** Every turn of the play area is counted here, before it is made. No glide may be running then: its end would undo the turn. */
function countTurn(to) { facing.turns = withTurn(facing.turns, rigArea(), to); }
function turnArea(to) { countTurn(to); setRigArea(to); }
function takeFacingOut() {
  settleGlide();
  if (facing.seat) turnArea(unfaced(rigArea(), facing.seat));
  facing.seat = null;
}
function beginFacing() {
  facing.due = true;
  renderer.xr.getReferenceSpace()?.addEventListener('reset', () => { facing.due = true; });   // each session has a reference space of its own
}
function endFacing() {
  facing.due = false; clearArrows(); settleGlide();
  setRigArea(withoutTurns(rigArea(), facing.turns));
  facing.turns = NO_TURNS; facing.seat = null;
}
/** First in the animation loop, before anything on the frame reads where the head or a hand is. */
function updateFacing() {
  if (!facing.due) return;
  clearArrows();
  const pose = viewerPose(), heading = pose && headingOf(pose.orientation);
  if (heading === null) return;                            // no pose yet, or the head points straight up or down: a later frame has it
  facing.due = false;
  takeFacingOut();
  facing.seat = { x: pose.position.x, z: pose.position.z, heading };
  turnArea(faced(rigArea(), facing.seat));
  rig.updateMatrixWorld(true);                             // the rays of this frame are cast before three.js brings the matrices up to date
}
/**
 * The wearer in the scene on this frame: { eye, look, forward }. `look` is the way the head points and `forward` the level
 * way the body faces. Null outside a headset session and until the play area was faced.
 */
function bodyFacing() {
  const pose = facing.seat && viewerPose();
  if (!pose) return null;
  const { x, y, z, w } = pose.orientation, { heading } = facing.seat;
  return {
    eye: new THREE.Vector3(pose.position.x, pose.position.y, pose.position.z).applyMatrix4(rig.matrixWorld),
    look: new THREE.Vector3(0, 0, -1).applyQuaternion(new THREE.Quaternion(x, y, z, w)).transformDirection(rig.matrixWorld),
    forward: new THREE.Vector3(-Math.sin(heading), 0, -Math.cos(heading)).transformDirection(rig.matrixWorld),
  };
}
// The side arrows (locoMode 'arrows', the default since 28 Dec 2026: slides of the thumb along the index finger are often
// misread, and an arrow shows what it does and needs no gesture but the pinch). A head turned well to one side of the body's forward brings up an arrow on that side
// (shared/side-arrows.js). A pinch of the hand that plays notes, begun and ended with the head on the arrow, turns the
// play area a quarter turn at once, about the head. The arrow turns with the play area, so it is still under the head's
// aim, and another pinch turns again. No thumb gesture moves or turns anything in this mode.
const arrows = { rules: new SideArrows(), gap: new TurnGap(), marks: null, at: { left: null, right: null }, on: null, press: null, turns: [] };
const _look = new THREE.Vector3(), _lookQ = new THREE.Quaternion();
function clearArrows() {
  arrows.rules.clear(); arrows.on = null; arrows.press = null; arrows.turns.length = 0;
  for (const side of SIDES) { arrows.at[side] = null; arrows.marks?.stand(side, null); }
}
/** Controllers are held and no hand is seen: no arrow shows then, because the trigger records and the thumbstick turns. */
const onlyControllers = () => !handsPresent() && [...(renderer.xr.getSession()?.inputSources || [])].some((src) => !src.hand && src.gamepad);
/** Once a frame, after updateFacing and before anything reads where the head or a hand is. */
function updateArrows(now) {
  if (!renderer.xr.isPresenting || hud.locoMode.value !== 'arrows' || !facing.seat || onlyControllers()) return clearArrows();
  const pose = viewerPose();
  if (!pose) return;
  arrows.marks ||= new ArrowMarks(rig);
  // the pinches that ended since the last frame: a turn needs the head's pose, which can be read only inside a frame
  for (const side of arrows.turns.splice(0)) {
    settleGlide();
    turnArea(rigTurned(TURN_BY[side]));
    rig.updateMatrixWorld(true);
    learned.turn = true;
    log('move', { kind: 'turn', by: TURN_BY[side], arrow: true });
  }
  const forward = THREE.MathUtils.radToDeg(facing.seat.heading), heading = headingOf(pose.orientation), head = pose.position;
  if (heading !== null) {                                  // straight up or down has no side: what shows stays
    const shown = arrows.rules.read(shortWay(THREE.MathUtils.radToDeg(heading) - forward), head, now);
    for (const side of SIDES) {
      if (!!shown[side] === !!arrows.at[side]) continue;
      arrows.at[side] = shown[side] && arrowPlace(shown[side], forward, side);
      arrows.marks.stand(side, arrows.at[side], forward);
    }
  }
  const { x, y, z, w } = pose.orientation;
  _look.set(0, 0, -1).applyQuaternion(_lookQ.set(x, y, z, w));
  arrows.on = SIDES.find((side) => arrows.at[side] && aimedAt(arrows.at[side], arrows.rules.shown[side], head, _look)) ?? null;
  arrows.marks.light(arrows.on);
}
/** A pinch begins. True when the head is on an arrow: the pinch is then the arrow's, and nothing else may act on it. */
function arrowPinch(source) {
  if (!arrows.on) return false;
  arrows.press = { source, side: arrows.on };
  return true;
}
/** A pinch ends. True when it was an arrow's. It turns when the head is still on that arrow. */
function arrowRelease(source) {
  if (arrows.press?.source !== source) return false;
  const { side } = arrows.press;
  arrows.press = null;
  if (arrows.on === side && arrows.gap.take(performance.now())) arrows.turns.push(side);
  return true;
}
/** The hand went out of sight during its pinch: the pinch turns nothing. */
function forgetArrowPinch(source) { if (arrows.press?.source === source) arrows.press = null; }
function startGlide(toPos, toRotY) { glide = { fromPos: rig.position.clone(), toPos, fromRot: rig.rotation.y, toRot: toRotY, t0: performance.now() }; }
function updateGlide() {
  if (!glide) return;
  const k = Math.min(1, (performance.now() - glide.t0) / GLIDE_MS), e = k * (2 - k);   // ease out
  rig.position.lerpVectors(glide.fromPos, glide.toPos, e);
  rig.rotation.y = glide.fromRot + (glide.toRot - glide.fromRot) * e;
  if (k >= 1) glide = null;
}
/** One step along the gaze (sign +1 forward, -1 back), shortened by whatever is in the way, landing on the floor there. */
function settleGlide() { if (!glide) return; rig.position.copy(glide.toPos); rig.rotation.y = glide.toRot; glide = null; }   // a swipe mid-glide: land, then move again, never drop it
function stepRig(sign, metres = STEP_M) {
  settleGlide();
  headWorld();
  const dir = _fwd.clone().multiplyScalar(sign);
  let dist = metres, blockedBy = null;
  const targets = collidables();
  if (targets.length) {
    const hit = aheadHit(dir, metres + BODY_RADIUS, targets);   // from where the person stands
    if (hit) { dist = Math.max(0, hit.distance - BODY_RADIUS); blockedBy = nameOf(hit); }
    for (let d = 0.1; d <= dist + 1e-6; d += 0.15) { const low = lowObstacleAhead(_head.x + dir.x * (d + BODY_RADIUS * 0.7), _head.z + dir.z * (d + BODY_RADIUS * 0.7), rig.position.y); if (low) { dist = Math.max(0, d - 0.15); blockedBy = low; break; } }
  }
  if (dist < 0.1 && sign > 0) learned.blocked = true;    // forward only: the hint for going back follows
  // under a tenth of a metre is a refusal, not a step: a push that stopped at a thing leaves a gap of up to one frame's travel
  if (dist < 0.1) { say('status.inTheWay', {}, { hold: 1000 }); log('move', { kind: 'step', by: 0, blocked: true, blockedBy }); return; }
  const to = rig.position.clone().addScaledVector(dir, dist);
  const floor = floorBelow(_probe.set(_head.x + dir.x * dist, rig.position.y + EYE_HEIGHT, _head.z + dir.z * dist));
  if (floor !== null) to.y = floor;
  learned.travel = true;
  if (sign < 0) learned.back = true;
  startGlide(to, rig.rotation.y);
  log('move', { kind: 'step', by: +(sign * dist).toFixed(2), gaze: [+_fwd.x.toFixed(2), +_fwd.z.toFixed(2)], yaw: +((rig.rotation.y * 180) / Math.PI).toFixed(0), ...(blockedBy ? { shortenedBy: blockedBy } : {}) });
}
/** Turn in place: the rig rotates about the vertical axis through the head, so the person pivots where they stand. */
function turnRig(deg) {
  settleGlide();
  const to = rigTurned(deg);
  countTurn(to);
  startGlide(new THREE.Vector3(to.x, rig.position.y, to.z), to.yaw);
  learned.turn = true;
  log('move', { kind: 'turn', by: deg });
}
// Vehicle mode (the wearer, 21 Oct: "like riding a horse or a motorcycle, you look where you want to
// go"): a forward swipe sets a cruising speed and you move along the gaze, re-aimed every frame by
// the head; another forward swipe goes faster, a back swipe slows, stops, then reverses. Walls stop
// you, the floor is followed. Speeds are gentle: 0.7, 1.2, 1.8 m/s.
// Scooter (the wearer, 21 Oct: "looking should only control where you're going while you're actively
// steering"): a forward swipe is a push along where you are looking at that moment; the push fades
// within three seconds and carries you about a metre; swipe again to keep going or to change
// course (the new push takes the new gaze). Between pushes looking around does not steer. A back
// swipe, or a thumb tap, brakes; at rest it is a short step back. Left and right swipes do nothing here: with the head steering they
// are not needed, and on the Quest 2 they were the most often misreported gesture (21 Oct: 62 right
// swipes in a stretch where few were meant), each one then a 30° spin.
// Turning without a body turn (seated, or a cramped room): two swipes the same way within 700 ms
// turn 45°. One swipe does nothing but say so. A misreported swipe is rarely followed by the same
// misreport, so a single stray left or right no longer spins anyone.
const TURN2_DEG = 45, TURN2_MS = 700;
let armedTurn = null;                                   // { gesture, at }
function acrossTurn(intent) {
  // One swipe across the finger turns 30° at once. A second one the same way within TURN2_MS tops it up
  // to 45°. (Until 21 Oct a single swipe only armed and waited for a second; the wearer's swipes come 2–5 s
  // apart on the Quest 3S, so nine turn intents produced one turn: "I still seem to be unable to turn".)
  const now = performance.now();
  const sign = intent === 'turn-left' ? 1 : -1;
  if (armedTurn && armedTurn.gesture === intent && now - armedTurn.at < TURN2_MS) { armedTurn = null; turnRig(sign * (TURN2_DEG - TURN_DEG)); return; }
  armedTurn = { gesture: intent, at: now };
  turnRig(sign * TURN_DEG);
}
// A push fades with a time constant of a second and ends under 0.1 m/s: one push carries about 1.1 m in 2.5 s. Until
// 17 Dec 2026 it was 1.5 s and 0.03 m/s, about 1.8 m over 5.5 s, most of it a slow creep that the comfort proxies flagged
// as one long bout and an actor called "not a short way" for placing oneself by a thing. Pushes still add up, to PUSH_MAX.
const PUSH = 1.2, PUSH_MAX = 2.0, PUSH_TAU = 1.0, PUSH_END = 0.1;      // m/s per swipe, cap, decay time constant, speed at which a push ends
// A brake at rest is a short step back, a glide like a step, not a reverse push: a reverse push carried the wearer
// backward for about five seconds, which the comfort proxies flag (backward carriage is among the stronger triggers).
const BACKUP_M = 0.5;
let push = 0;                                           // current speed, m/s
const _pushDir = new THREE.Vector3(0, 0, -1);
const BACKUP_REST_MS = 800;                             // a brake backs you up only once you have been still this long (after a brake, or after a push faded out)
let stoppedAt = 0;
function kick(dir) {
  const now = performance.now();
  if (dir > 0) { headWorld(); _pushDir.copy(_fwd); push = Math.min(PUSH_MAX, Math.max(0, push) + PUSH); stoppedAt = 0; learned.travel = true; }
  else if (Math.abs(push) > 0.05) { push = 0; stoppedAt = now; }   // moving: brake
  else if (stoppedAt && now - stoppedAt < BACKUP_REST_MS) { log('input:ignored', { intent: 'brake', reason: 'just stopped', afterMs: Math.round(now - stoppedAt) }); return; }   // the recogniser fires brakes in bursts (21 Oct: five in 1.5 s); a burst stops you, it does not bounce you back
  else { stoppedAt = 0; return stepRig(-1, BACKUP_M); }  // at rest: a short step back, the way you are facing (the wearer, 21 Oct: "I should be able to back up"); it logs itself
  log('move', { kind: 'push', by: +push.toFixed(2), dir: [+_pushDir.x.toFixed(2), +_pushDir.z.toFixed(2)] });
}
const _vel = new THREE.Vector3();
function updateCruise(dt) {
  if (!push || !renderer.xr.isPresenting) return;
  push *= Math.exp(-dt / PUSH_TAU);
  if (Math.abs(push) < PUSH_END) { push = 0; stoppedAt = performance.now(); return; }   // faded out: a brake in the next moment is a brake that came late, not a step back
  const v = push;
  const blockedBy = glideBy(_pushDir, v, dt);
  if (blockedBy) { if (v > 0) learned.blocked = true; push = 0; stoppedAt = performance.now(); say('status.inTheWay', {}, { hold: 1000 }); log('move', { kind: 'push', by: 0, blocked: true, blockedBy }); }   // the log says what stopped the push, as it does for a step
}
/** Moves the rig `v * dt` metres along the unit floor direction `dir` (v < 0 goes backward), following the floor, unless
 *  a wall or a low thing is in the way: then nothing moves and the thing's name is returned. Shared by the scooter's
 *  push and the held thumb's glide. */
function glideBy(dir, v, dt) {
  headWorld();
  _vel.copy(dir).multiplyScalar(v * dt);
  if (_vel.lengthSq() === 0) return null;
  const targets = collidables();
  if (targets.length) {
    const hit = aheadHit(_vel.clone().normalize(), Math.abs(v * dt) + BODY_RADIUS, targets);
    const lead = BODY_RADIUS * 0.7 / Math.max(1e-6, Math.abs(v * dt));
    const blockedBy = nameOf(hit) || lowObstacleAhead(_head.x + _vel.x * (1 + lead), _head.z + _vel.z * (1 + lead), rig.position.y);
    if (blockedBy) return blockedBy;
  }
  rig.position.add(_vel);
  if (glide) { glide.fromPos.add(_vel); glide.toPos.add(_vel); }   // a snap turn gliding meanwhile carries the move along instead of undoing it
  const floor = floorBelow(_probe.set(_head.x + _vel.x, rig.position.y + EYE_HEIGHT, _head.z + _vel.z));
  if (floor !== null) rig.position.y += (floor - rig.position.y) * Math.min(1, dt * 10);
  return null;
}
function onMicrogesture(hand, gesture, injected = false) {
  const intent = THUMB[hand]?.[gesture] || gesture;
  log('input:microgesture', { hand, gesture, intent, thumb: thumbSummary(hand, performance.now()) });
  if (hud.thumbSource.value !== 'meta' && !injected) return;   // the headset's labels are logged for comparison; the client's own reading drives
  onThumbIntent(hand, intent, injected ? 'injected' : 'meta');
}
const OPPOSITE = { push: 'brake', brake: 'push', 'turn-left': 'turn-right', 'turn-right': 'turn-left' };
const RETURN_MS = 900;                                  // a stroke's way back, read by the recogniser as the opposite swipe
let lastIntent = null;                                  // { hand, intent, at }
function onThumbIntent(hand, intent, source) {
  if (intent === 'none') return;                                             // an across swipe: logged, not a command
  if (hud.locoMode.value === 'hold') return;                                 // hold mode reads the held thumb (updateHold); labels and slides are logged only
  if (hud.locoMode.value === 'arrows') return;                               // the side arrows turn (updateArrows), and no thumb gesture does anything
  const which = hud.locoHand.value;
  if (which === 'off' || (which !== 'both' && which !== hand)) { say('status.thumb', { hand: () => T('status.hand.' + hand), intent: () => (STRINGS.en['status.intent.' + intent] ? T('status.intent.' + intent) : intent) }, { hold: 1200 }); return; }
  // The wearer slides out slowly and snaps back fast; the headset reports the snap as the opposite swipe
  // (21 Oct, Quest 3S: push 11:36:09, brake 11:36:10, and so on). The way back is not a command.
  const now = performance.now();
  if (source !== 'ours' && lastIntent && lastIntent.hand === hand && OPPOSITE[lastIntent.intent] === intent && now - lastIntent.at < RETURN_MS) {
    log('input:ignored', { hand, intent, reason: 'return stroke', afterMs: Math.round(now - lastIntent.at) }); return;
  }
  lastIntent = { hand, intent, at: now };
  if (hud.locoMode.value === 'scooter') {
    if (intent === 'push') kick(1);
    else if (intent === 'brake') kick(-1);
    else if (intent === 'turn-left' || intent === 'turn-right') acrossTurn(intent);
    return;
  }
  if (intent === 'push') stepRig(1);
  else if (intent === 'brake') stepRig(-1);
  else if (intent === 'turn-left') turnRig(TURN_DEG);
  else if (intent === 'turn-right') turnRig(-TURN_DEG);
}
const MICRO = { 5: 'swipe-left', 6: 'swipe-right', 7: 'swipe-forward', 8: 'swipe-backward', 9: 'tap-thumb' };
// What the labels mean on the hand (Meta's definition, confirmed on the wearer's left hand 21 Oct): on the
// LEFT hand, thumb sliding along the index finger toward the fingertip = swipe-right, toward the knuckle
// = swipe-left; mirrored on the right hand. forward / backward are swipes ACROSS the finger.
// Only the along-finger swipes are read reliably (Quest 3S, 21 Oct: a 2 cm across stroke came back as
// an along label, a 4 cm one as forward, and the slow return as backward, so turning right and left
// cancelled: "this turning business is not working, we need a different technique"). So each hand has
// one axis, along its own index finger: the LEFT thumb is speed (to the tip = push, to the knuckle =
// brake or back up), the RIGHT thumb is heading (to the tip = turn right, to the knuckle = turn left).
// Across swipes are logged and do nothing.
const THUMB = {
  left: { 'swipe-right': 'push', 'swipe-left': 'brake', 'swipe-forward': 'none', 'swipe-backward': 'none', 'tap-thumb': 'brake' },
  right: { 'swipe-left': 'turn-right', 'swipe-right': 'turn-left', 'swipe-forward': 'none', 'swipe-backward': 'none', 'tap-thumb': 'none' },
};
const microDown = { left: new Set(), right: new Set() };
// What the thumb actually did: for each hand, the thumb tip in the index finger's frame, sampled every
// frame and kept for 400 ms, attached to each reported gesture. `along` is metres along the index
// finger from its proximal joint toward the tip (positive = toward the tip), `off` the distance from
// that axis. Logged so a worn session shows which motions the recogniser turned into which labels.
const thumbTrail = { left: [], right: [] };
const thumbSeen = { left: 0, right: 0 };               // when the hand's joints last became visible: a hand that just (re)appeared is not read for 300 ms
const THUMB_SETTLE_MS = 300, THUMB_JUMP_M = 0.03;      // and a jump of 3 cm between frames is a tracking glitch, not a thumb
const _ia = new THREE.Vector3(), _ib = new THREE.Vector3(), _tt = new THREE.Vector3(), _ax = new THREE.Vector3();
const _pk = new THREE.Vector3(), _pn = new THREE.Vector3();   // pinky direction, palm normal (sampleThumb)
let sampledAt = 0;                                      // the time of the last sampleThumb pass: a trail entry with this time is this frame's
function sampleThumb(now) {
  sampledAt = now;
  for (const side of ['left', 'right']) {
    const j = xrHands[side]?.joints; const buf = thumbTrail[side];
    if (!j || !j['thumb-tip']?.visible || !j['index-finger-tip']?.visible || !j['index-finger-phalanx-proximal']?.visible) { buf.length = 0; thumbSeen[side] = 0; continue; }
    if (!thumbSeen[side]) thumbSeen[side] = now;
    if (now - thumbSeen[side] < THUMB_SETTLE_MS) { buf.length = 0; continue; }
    j['index-finger-phalanx-proximal'].getWorldPosition(_ia); j['index-finger-tip'].getWorldPosition(_ib); j['thumb-tip'].getWorldPosition(_tt);
    _ax.copy(_ib).sub(_ia); const len = _ax.length() || 1; _ax.divideScalar(len);
    _tt.sub(_ia); const along = _tt.dot(_ax); const off = Math.sqrt(Math.max(0, _tt.lengthSq() - along * along));
    // across: the thumb's offset normal to the palm plane (finger axis × pinky direction), so a swipe
    // over the finger and a swipe along it can be told apart in the log (21 Oct: "it gets confused
    // between turning and going forward"). Positive = out of the back of the hand.
    let across = 0;
    if (j['pinky-finger-metacarpal']?.visible) { j['pinky-finger-metacarpal'].getWorldPosition(_pk); _pk.sub(_ia); _pn.crossVectors(_ax, _pk).normalize(); across = _tt.dot(_pn); }
    if (buf.length && Math.abs(along - buf[buf.length - 1][1]) > THUMB_JUMP_M) { buf.length = 0; thumbSeen[side] = now; slide[side].reset(); continue; }   // a glitch: start over
    buf.push([now, along, off, across]);
    while (buf.length && now - buf[0][0] > 1100) buf.shift();   // a little over a second: the stats line takes the last second
  }
}
// Our own detector (21 Oct): Meta's recogniser fired on about one in four of the wearer's slides, and the
// slides it did label matched the along-axis sign, so the geometry is enough. A slide is the thumb tip
// moving along the index finger by SLIDE_M within SLIDE_MS while staying within SLIDE_OFF_M of the
// finger's axis; toward the tip = push, toward the knuckle = brake. One event per slide (SLIDE_GAP_MS).
// The raw trace: both hands' joints (world), head and body, 20 Hz, posted every second while presenting.
// On by default for now: this is the data the detectors and the simulated visitor are built from. Turn it
// off with the control action `trace {on:false}`. Nothing here carries audio or text.
// One frame (one line of the server's NDJSON file; docs/SCHEMA.md, "Session trace"):
//   t      page clock, ms (performance.now(), the clock of the session log and the session audio)
//   head   [x, y, z, qx, qy, qz, qw]: the headset in the play area's space (the rig's local space)
//   rig    [x, y, z, yaw]: the play area's place in the scene and its turn about Y, radians
//   l, r   the 25 joints of each hand, x, y, z each, scene metres, or null when that hand is not tracked
//   lray, rray  [ox, oy, oz, dx, dy, dz]: each hand's target ray in scene space, the ray the page aims with (aimRay
//          in playback.js), origin in metres and unit direction; null when that hand is not tracked
//   push   the scooter's speed, m/s
// Positions are rounded to millimetres, directions to three decimals, quaternions to four.
const TRACE_HZ = 20;
const tracer = { on: new URLSearchParams(location.search).get('trace') !== '0', last: 0, sender: new TraceSender({ log: (...a) => log(...a), session: () => log.session }) };
const _tp = new THREE.Vector3(), _tq = new THREE.Quaternion(), _td = new THREE.Vector3();
function traceTick(now) {
  tracer.sender.tick(now);                                 // also while nothing is gathered: frames from before a pause or the session's end may still wait
  if (!tracer.on || !renderer.xr.isPresenting || !project || !headsetWorn()) return;
  if (now - tracer.last < 1000 / TRACE_HZ) return;
  tracer.last = now;
  const cam = renderer.xr.getCamera();
  const one = (side) => { const j = xrHands[side]?.joints; if (!j || !j.wrist?.visible) return null; const out = new Array(JOINTS.length * 3); for (let i = 0; i < JOINTS.length; i++) { const jj = j[JOINTS[i]]; if (!jj) return null; jj.getWorldPosition(_tp); out[3 * i] = +_tp.x.toFixed(3); out[3 * i + 1] = +_tp.y.toFixed(3); out[3 * i + 2] = +_tp.z.toFixed(3); } return out; };
  // The hand's target ray is the controller object of the same handedness (main.js); while the hand's joints are tracked
  // the input source of that handedness is the hand. Its world matrix is brought up to date here, as getWorldPosition does for the joints.
  const ray = (side, joints) => { if (!joints) return null; const c = xrControllers.find((x) => x.userData.handedness === side && x.visible); if (!c) return null; c.updateWorldMatrix(true, false); _tp.setFromMatrixPosition(c.matrixWorld); _td.set(0, 0, -1).transformDirection(c.matrixWorld); return [+_tp.x.toFixed(3), +_tp.y.toFixed(3), +_tp.z.toFixed(3), +_td.x.toFixed(3), +_td.y.toFixed(3), +_td.z.toFixed(3)]; };
  const l = one('left'), r = one('right');
  tracer.sender.add(project.id, { t: Math.round(now), head: [+cam.position.x.toFixed(3), +cam.position.y.toFixed(3), +cam.position.z.toFixed(3), +cam.quaternion.x.toFixed(4), +cam.quaternion.y.toFixed(4), +cam.quaternion.z.toFixed(4), +cam.quaternion.w.toFixed(4)], rig: [+rig.position.x.toFixed(3), +rig.position.y.toFixed(3), +rig.position.z.toFixed(3), +rig.rotation.y.toFixed(4)], l, r, lray: ray('left', l), rray: ray('right', r), push: +push.toFixed(2) });
}
// The detector itself is shared/thumb-slide.js (pure, unit-tested on made-up strokes).
const slide = { left: new SlideDetector(), right: new SlideDetector() };
function detectSlides(now) {
  for (const side of ['left', 'right']) {
    const buf = thumbTrail[side];
    if (!buf.length) { slide[side].reset(); continue; }
    const last = buf[buf.length - 1];
    if (last[0] !== now) continue;                                              // no fresh sample this frame
    const intent = slide[side].sample(now, last[1], last[2]);
    if (!intent) continue;
    log('input:thumb', { hand: side, intent, along: +last[1].toFixed(3), off: +last[2].toFixed(3), source: 'ours' });
    if (hud.thumbSource.value === 'ours') onThumbIntent(side, intent, 'ours');
  }
}
function thumbSummary(side, now) {
  const buf = thumbTrail[side]; if (buf.length < 2) return undefined;
  const a0 = buf[0][1], a1 = buf[buf.length - 1][1];
  return { ms: Math.round(now - buf[0][0]), along: +(a1 - a0).toFixed(3), across: +((buf[buf.length - 1][3] || 0) - (buf[0][3] || 0)).toFixed(3), from: +a0.toFixed(3), off: +(buf.reduce((m, s) => m + s[2], 0) / buf.length).toFixed(3), pts: buf.filter((_, i) => i % 3 === 0).map((s) => [Math.round(s[0] - buf[0][0]), +s[1].toFixed(3), +s[2].toFixed(3)]) };
}
const queuedMicro = [];
function pollMicrogestures(now = performance.now()) {
  sampleThumb(now); detectSlides(now);
  while (queuedMicro.length) { const [h, g] = queuedMicro.shift(); onMicrogesture(h, g, true); }   // from the dev handle, handled inside the frame like the real ones
  const session = renderer.xr.getSession(); if (!session) return;
  for (const src of session.inputSources) {
    if (!src.hand || !src.gamepad) continue;
    const down = microDown[src.handedness]; if (!down) continue;
    src.gamepad.buttons.forEach((b, i) => {
      if (!MICRO[i]) return;
      if (b.pressed && !down.has(i)) { down.add(i); onMicrogesture(src.handedness, MICRO[i]); }
      else if (!b.pressed && down.has(i)) down.delete(i);
    });
  }
}

// Desktop movement, called from the animation loop in main.js: walking (WASD on the floor) or flying.
function updateDesktopMove(dt) {
  if (!renderer.xr.isPresenting && captured()) {
    const speed = (keys.has('ShiftLeft') ? 4 : 1.8) * dt;
    if (hud.walk.checked) {
      // walk: WASD on the ground plane, slide along walls, follow the floor
      const fwd = new THREE.Vector3(); camera.getWorldDirection(fwd); fwd.y = 0; fwd.normalize();
      const right = new THREE.Vector3().crossVectors(fwd, camera.up).normalize();
      const move = new THREE.Vector3();
      if (keys.has('KeyW')) move.add(fwd); if (keys.has('KeyS')) move.sub(fwd);
      if (keys.has('KeyD')) move.add(right); if (keys.has('KeyA')) move.sub(right);
      if (move.lengthSq() > 0) walkMove(move.normalize().multiplyScalar(speed));
      const floor = floorBelow(camera.position);
      if (floor !== null) {
        const target = floor + EYE_HEIGHT;
        camera.position.y += (target - camera.position.y) * Math.min(1, dt * 12);
      }
    } else {
      // fly: the original free movement
      if (keys.has('KeyW')) lock.moveForward(speed);
      if (keys.has('KeyS')) lock.moveForward(-speed);
      if (keys.has('KeyA')) lock.moveRight(-speed);
      if (keys.has('KeyD')) lock.moveRight(speed);
      if (keys.has('KeyE')) camera.position.y += speed;
      if (keys.has('KeyQ')) camera.position.y -= speed;
    }
  }
}

// ---- hold: travel from a held thumb position (locoMode 'hold') -------------
// The thumb held on the index finger, read every frame from the tracked joints by shared/thumb-hold.js; the headset's
// labels and the slide detector are logged and do not drive. The right thumb moves: held toward the fingertip glides
// along the line of sight at the moment the hold began, drawn back and tucked toward the palm glides back, and held
// across the finger glides sideways, square to that line, at the same time (21 Dec 2026: the wearer asked for "let me
// move left, let me move right"). Forward or back and sideways make one velocity, so a diagonal is one glide. The left
// thumb turns: one 30 degree snap when the command begins, so another snap needs the thumb let go and held again; the
// turnRepeat setting adds a snap every 600 ms while it is held, and turnSmooth turns smoothly instead. Repeating snaps
// were the default until 21 Dec 2026, when the wearer found them very disorienting. A bar beside each index finger
// shows the reading.
const HOLD_FWD = 1.0, HOLD_BACK = 0.6, HOLD_SIDE = 0.6, HOLD_RAMP_S = 0.3;    // m/s at amount 1; seconds from standstill to full speed and back
const HOLD_SNAP_MS = 600, HOLD_SMOOTH_DEG = 45;             // with turnRepeat, a snap every 600 ms while held; smooth: degrees a second at amount 1
const hold = {
  reader: { left: null, right: null }, turn: null,           // the readers, made again when the turn setting changes
  inject: { left: null, right: null },                        // the dev handle's thumb position, in place of the joints'
  read: { left: null, right: null },                          // this frame's reading per hand
  began: { left: 0, right: 0 },                               // when the hand's current command began
  move: null,                                                 // { sign, dir, speed, metres, blocked }
  side: null,                                                 // the same for sideways; dir is square to the glide's line
  snapAt: 0, smoothDeg: 0, sideBegan: 0, sideShown: { left: 0, right: 0 },
  frames: 0, fed: { left: 0, right: 0 },                     // frames run in hold mode, and those with a thumb sample per hand (for tests)
  norest: { left: null, right: null },                        // { since, logged }: the hand tracked with no rest taken, from when
};
const _hd = new THREE.Vector3(), _hv = new THREE.Vector3();
const holdOn = () => hud.locoMode.value === 'hold';
const handActs = (side) => { const w = hud.locoHand.value; return w === 'both' || w === side; };
function holdReader(side) {
  if (hold.turn !== hud.holdTurn.value) { hold.turn = hud.holdTurn.value; hold.reader.left = hold.reader.right = null; }
  const r = (hold.reader[side] ||= new HandHold({ hand: side, turn: hold.turn }));
  r.reader.k.onsetMs = holdOnset('move'); r.reader.k.turnOnsetMs = holdOnset('turn');   // the settings, read every frame so a change applies at once
  return r;
}
const P = (name, v) => { const j = xrHands[name[0]]?.joints?.[name[1]]; if (!j?.visible) return null; j.getWorldPosition(v); return [v.x, v.y, v.z]; };
const _j = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
/** The thumb tip in the index finger's frame from this frame's joints: along and across from thumbInFingerFrame (the
 *  in-plane across the reader and the check report use), off the page's way (sampleThumb). Null while sampleThumb has no
 *  fresh sample (hand lost, just reappeared, or a tracking jump). */
function holdSample(side) {
  if (hold.inject[side]) return hold.inject[side];
  const buf = thumbTrail[side], last = buf[buf.length - 1];
  if (!last || last[0] !== sampledAt) return null;   // compared with the pass that made it, not with the caller's clock (a second performance.now() differs)
  const names = ['wrist', 'index-finger-metacarpal', 'index-finger-phalanx-proximal', 'index-finger-tip', 'pinky-finger-metacarpal', 'thumb-tip'];
  const p = names.map((n, i) => P([side, n], _j[i])); if (p.some((x) => !x)) return null;
  const f = thumbInFingerFrame({ wrist: p[0], indexMeta: p[1], indexProx: p[2], indexTip: p[3], pinkyMeta: p[4], thumbTip: p[5] }, side === 'left');
  return { along: f.along, across: f.across, off: last[2] };
}
const mm3 = (x) => +x.toFixed(3);
function logHold(side, edge, cmd, s, r, ms) {
  log('input:hold', { hand: side, edge, cmd, along: mm3(s?.along ?? 0), across: mm3(s?.across ?? 0), off: mm3(s?.off ?? 0), rest: r.rest ? { along: mm3(r.rest.along), across: mm3(r.rest.across) } : null, ms: Math.round(ms) });
}
function endHoldMove() {
  const m = hold.move; if (!m) return;
  if (m.metres > 0.005) log('move', { kind: 'hold', by: +(m.sign * m.metres).toFixed(2), dir: [+m.dir.x.toFixed(2), +m.dir.z.toFixed(2)] });
  hold.move = null;
}
function endHoldSide() {
  const m = hold.side; if (!m) return;
  if (m.metres > 0.005) log('move', { kind: 'hold-side', by: +(m.sign * m.metres).toFixed(2), dir: [+m.dir.x.toFixed(2), +m.dir.z.toFixed(2)] });
  hold.side = null;
}
// The onsets of the hold reader, from the settings: 'move' for the right hand (onsetMs), 'turn' for the left (turnOnsetMs).
function holdOnset(which) {
  const el = which === 'turn' ? hud.holdOnsetTurn : hud.holdOnsetMove, v = Number(el?.value);
  return Number.isFinite(v) && v >= 0 ? v : which === 'turn' ? HOLD.turnOnsetMs : HOLD.onsetMs;
}
/** Turn about the vertical through the head at once (the smooth turn: a glide per frame would lag behind). */
function turnNow(deg) { settleGlide(); turnArea(rigTurned(deg)); }
function updateHold(dt, now) {
  if (!holdOn() || !renderer.xr.isPresenting) { if (hold.move) endHoldMove(); if (hold.side) endHoldSide(); hideBars(); return; }
  hold.frames++;
  for (const side of ['left', 'right']) {
    const s = holdSample(side), hand = holdReader(side);
    if (s) hold.fed[side]++;
    const was = hold.read[side]?.cmd || 'none', wasSide = hold.sideShown[side] || 0;
    // Whether the hand is seen and where its wrist is, in the rig's space (the hand spaces are children of the rig), so
    // the body's own travel and snap turns never count as the hand jumping. An injected thumb counts as tracked; the
    // wrist is still watched when the emulated hand is there.
    const wj = xrHands[side]?.joints?.wrist, tracked = !!hold.inject[side] || !!wj?.visible;
    const wrist = wj?.visible ? [wj.position.x, wj.position.y, wj.position.z] : null;   // the joint's pose in the reference space, which is the rig's
    const r = hand.feed(now, { tracked, wrist, sample: s });   // a hand back from being lost, or one whose wrist jumped, takes its rest again; any command ends
    hold.read[side] = r;
    if (r.cmd !== was) {
      if (was !== 'none') logHold(side, 'end', was, s, r, now - hold.began[side]);
      if (r.cmd !== 'none') { hold.began[side] = now; logHold(side, 'begin', r.cmd, s, r, 0); }
    }
    const nowSide = hud.holdStrafe.checked ? Math.sign(r.strafe || 0) : 0, SIDE = { 1: 'strafe-right', '-1': 'strafe-left' };   // logged only when it moves
    if (nowSide !== wasSide) {
      hold.sideShown[side] = nowSide;
      if (wasSide) logHold(side, 'end', SIDE[wasSide], s, r, now - hold.sideBegan);
      if (nowSide) { hold.sideBegan = now; logHold(side, 'begin', SIDE[nowSide], s, r, 0); }
    }
    noRest(side, tracked, s, r, now);
    drawBar(side, s, r);
  }
  // movement, the right hand
  const R = hold.read.right, mcmd = handActs('right') && (R?.cmd === 'forward' || R?.cmd === 'back') ? R.cmd : 'none';
  const sign = mcmd === 'forward' ? 1 : mcmd === 'back' ? -1 : 0;
  if (sign && (!hold.move || hold.move.sign !== sign || hold.move.ending)) {
    if (hold.move) endHoldMove();
    headWorld();
    hold.move = { sign, dir: _fwd.clone(), speed: 0, metres: 0, blocked: false, ending: false };   // aimed once, when the hold begins
    learned.travel = true; if (sign < 0) learned.back = true;
  }
  // sideways, the right hand's across axis: square to the line of the glide in progress, or of the gaze when it begins
  // off unless holdStrafe is ticked: on the wearer's hands it read sideways in 20% of rest frames (docs/FINDINGS.md)
  const ssign = hud.holdStrafe.checked && handActs('right') && R?.strafe ? Math.sign(R.strafe) : 0;
  if (ssign && (!hold.side || hold.side.sign !== ssign || hold.side.ending)) {
    if (hold.side) endHoldSide();
    let base = hold.move && !hold.move.ending ? hold.move.dir : null;
    if (!base) { headWorld(); base = _fwd; }
    hold.side = { sign: ssign, dir: new THREE.Vector3(-base.z, 0, base.x), speed: 0, metres: 0, blocked: false, ending: false };   // right of the line on the floor
    learned.travel = true;
  }
  const ramp = (a, on, amount, top) => {
    if (!a) return;
    const target = on && !a.blocked ? amount * top : 0;
    if (!on) a.ending = true;                                  // released: ramp out; a new hold aims afresh
    const step = (top / HOLD_RAMP_S) * dt;
    a.speed = a.speed < target ? Math.min(target, a.speed + step) : Math.max(target, a.speed - step);
  };
  const m = hold.move, sd = hold.side;
  ramp(m, m && sign === m.sign, R?.amount || 0, m && m.sign > 0 ? HOLD_FWD : HOLD_BACK);
  ramp(sd, sd && ssign === sd.sign, Math.abs(R?.strafe || 0), HOLD_SIDE);
  // one velocity for both axes, so the obstacle check sees the diagonal the body actually takes
  _hv.set(0, 0, 0);
  if (m?.speed > 0) _hv.addScaledVector(m.dir, m.sign * m.speed);
  if (sd?.speed > 0) _hv.addScaledVector(sd.dir, sd.sign * sd.speed);
  const v = _hv.length();
  if (v > 0) {
    const by = glideBy(_hv.divideScalar(v), v, dt);
    if (by) {
      for (const a of [m, sd]) if (a?.speed > 0) { a.blocked = true; a.speed = 0; }
      if (m?.sign > 0) learned.blocked = true;
      say('status.inTheWay', {}, { hold: 1000 }); log('move', { kind: 'hold', by: 0, blocked: true, blockedBy: by });
    } else { if (m) m.metres += m.speed * dt; if (sd) sd.metres += sd.speed * dt; }
  }
  if (m?.ending && m.speed === 0) endHoldMove();
  if (sd?.ending && sd.speed === 0) endHoldSide();
  // turning, the left hand
  const L = hold.read.left, tcmd = handActs('left') && (L?.cmd === 'turn-right' || L?.cmd === 'turn-left') ? L.cmd : 'none';
  const tsign = tcmd === 'turn-left' ? 1 : tcmd === 'turn-right' ? -1 : 0;   // rig yaw: positive turns left
  if (hud.turnSmooth.checked) {
    if (tsign) { const d = tsign * L.amount * HOLD_SMOOTH_DEG * dt; turnNow(d); hold.smoothDeg += d; learned.turn = true; }
    else if (hold.smoothDeg) { log('move', { kind: 'turn', by: +hold.smoothDeg.toFixed(1), smooth: true }); hold.smoothDeg = 0; }
  } else if (tsign) {
    // once when the command begins; with turnRepeat, again every 600 ms but only while its gate is met: not while the
    // thumb sits between the gate and the dead zone, where the command is still on but asks for nothing
    if (hold.began.left === now || (hud.turnRepeat.checked && L.held && now - hold.snapAt >= HOLD_SNAP_MS)) { hold.snapAt = now; turnRig(tsign * TURN_DEG); }
  }
}
// A thumb that rests outside the band of rests (shared/thumb-hold.js) takes no rest, and hold mode then does nothing.
// That is logged once per episode, after NOREST_MS of a tracked hand with the thumb outside the band and no rest, so a
// log shows why nothing moved; the bar shows it to the wearer (drawBar). The episode ends when a rest is taken or the
// hand is lost.
const NOREST_MS = 3000;
function noRest(side, tracked, s, r, now) {
  if (!tracked || r.rest) { hold.norest[side] = null; return; }
  const e = (hold.norest[side] ||= { since: now, logged: false });
  if (!e.logged && s && now - e.since >= NOREST_MS && (s.along < HOLD.restAlongMin || s.along > HOLD.restAlongMax)) {
    e.logged = true;
    log('input:hold', { hand: side, edge: 'norest', along: mm3(s.along) });
  }
}
function resetHold() {
  endHoldMove(); endHoldSide(); hold.reader.left = hold.reader.right = null; hold.read.left = hold.read.right = null; hold.norest.left = hold.norest.right = null;
  if (hold.smoothDeg) { log('move', { kind: 'turn', by: +hold.smoothDeg.toFixed(1), smooth: true }); hold.smoothDeg = 0; }
}

// The bar beside each index finger: 6 cm along the finger's axis, 2 cm out from its proximal joint on the back of the
// hand, turned to face the head. Drawn on a small canvas: the dead zone as a lighter band, the thumb's along position as
// a dot, and an arrow at each end that lights while its command is read (tip end: forward or turn right; knuckle end:
// back or turn left). Under the 'across' turn reader the left bar is taller and the dot shows across as well. The canvas
// is redrawn only when what it shows moves by more than a pixel. Before a rest is taken the bar is centred on the band of
// rests instead, drawn as a brighter stretch, and the thumb's dot is hollow: the thumb is to be brought into the band and
// held still there.
const BAR_LEN = 0.06, BAR_OUT = 0.02, BAR_W = 256, BAR_H = 48, BAR_H_ACROSS = 128;
const BAR_SPAN = 0.06;   // along, metres shown across the bar's length, centred on the rest
const bars = {};
function makeBar(side) {
  const canvas = document.createElement('canvas'); canvas.width = BAR_W; canvas.height = BAR_H_ACROSS;
  const tex = new THREE.CanvasTexture(canvas); tex.colorSpace = THREE.SRGBColorSpace;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthTest: false, side: THREE.DoubleSide, fog: false }));
  mesh.name = `hold-bar-${side}`; mesh.renderOrder = 10; mesh.visible = false;
  scene.add(mesh);
  return (bars[side] = { mesh, canvas, tex, key: '', arrow: 'none', draws: 0, hollow: false });
}
function hideBars() { for (const b of Object.values(bars)) b.mesh.visible = false; }
const _bx = new THREE.Vector3(), _by = new THREE.Vector3(), _bz = new THREE.Vector3(), _bm = new THREE.Matrix4(), _bh = new THREE.Vector3();
const ARROW_OF = { forward: 'tip', 'turn-right': 'tip', back: 'knuckle', 'turn-left': 'knuckle' };
function drawBar(side, s, r) {
  const b = bars[side] || makeBar(side);
  const prox = P([side, 'index-finger-phalanx-proximal'], _j[0]), tip = P([side, 'index-finger-tip'], _j[1]);
  const wrist = P([side, 'wrist'], _j[2]), im = P([side, 'index-finger-metacarpal'], _j[3]), pm = P([side, 'pinky-finger-metacarpal'], _j[4]);
  const cam = renderer.xr.getCamera(); cam.getWorldPosition(_bh);
  // tracked and up: the hand's joints are seen and the hand is raised to within 0.6 m below the eyes (not hanging at the side)
  if (!prox || !tip || !wrist || !im || !pm || prox[1] < _bh.y - 0.6) { b.mesh.visible = false; return; }
  _bx.set(tip[0] - prox[0], tip[1] - prox[1], tip[2] - prox[2]).normalize();   // along the finger
  _by.set(im[0] - wrist[0], im[1] - wrist[1], im[2] - wrist[2]).cross(_hd.set(pm[0] - wrist[0], pm[1] - wrist[1], pm[2] - wrist[2])).normalize();
  if (side === 'right') _by.negate();                                          // out of the back of the hand (as thumbInFingerFrame)
  const across = r.rest && (side === 'right' || hud.holdTurn.value === 'across');   // the right bar shows across too: it is the sideways axis
  b.mesh.position.set(prox[0], prox[1], prox[2]).addScaledVector(_bx, BAR_LEN / 2).addScaledVector(_by, BAR_OUT);
  _bz.copy(_bh).sub(b.mesh.position); _bz.addScaledVector(_bx, -_bz.dot(_bx)).normalize();   // facing the head, kept square to the finger
  _by.crossVectors(_bz, _bx).normalize();
  _bm.makeBasis(_bx, _by, _bz); b.mesh.quaternion.setFromRotationMatrix(_bm);
  b.mesh.scale.set(BAR_LEN, BAR_LEN * (across ? BAR_H_ACROSS : BAR_H) / BAR_W, 1);
  b.mesh.visible = true;
  // what is drawn, in pixels
  const h = across ? BAR_H_ACROSS : BAR_H, px = (m) => Math.round(BAR_W / 2 + (m / BAR_SPAN) * BAR_W);
  const bandMid = (HOLD.restAlongMin + HOLD.restAlongMax) / 2;
  const dot = !s ? null : r.rest ? px(r.deflection.along) : px(s.along - bandMid);   // no rest yet: the thumb against the band
  b.hollow = !r.rest;
  const dotY = across && r.rest && s ? Math.round(h / 2 - (r.deflection.across / BAR_SPAN) * BAR_W) : Math.round(h / 2);
  const arrow = ARROW_OF[r.cmd] || 'none';
  b.arrow = arrow;
  const key = [h, dot, dotY, arrow, px(HOLD.deadAlong), b.hollow].join(' ');
  if (key === b.key) return;
  b.key = key; b.draws++;
  const g = b.canvas.getContext('2d');
  g.clearRect(0, 0, BAR_W, BAR_H_ACROSS);
  g.fillStyle = 'rgba(20,26,34,0.75)'; g.fillRect(0, 0, BAR_W, h);
  const dz = px(HOLD.deadAlong) - BAR_W / 2;
  if (b.hollow) { g.fillStyle = 'rgba(255,224,150,0.7)'; g.fillRect(px(HOLD.restAlongMin - bandMid), 0, px(HOLD.restAlongMax - bandMid) - px(HOLD.restAlongMin - bandMid), h); }   // no rest yet: the band of rests, brighter, in place of the dead zone
  else if (across) { g.fillStyle = 'rgba(217,179,108,0.35)'; const dy = Math.round((HOLD.deadAcross / BAR_SPAN) * BAR_W); g.fillRect(BAR_W / 2 - dz, h / 2 - dy, 2 * dz, 2 * dy); }
  else { g.fillStyle = 'rgba(217,179,108,0.35)'; g.fillRect(BAR_W / 2 - dz, 0, 2 * dz, h); }
  const tri = (x, dir, lit) => { g.fillStyle = lit ? '#ffd27a' : 'rgba(255,255,255,0.25)'; g.beginPath(); g.moveTo(x, h / 2 - 14); g.lineTo(x + dir * 18, h / 2); g.lineTo(x, h / 2 + 14); g.closePath(); g.fill(); };
  tri(BAR_W - 22, 1, arrow === 'tip'); tri(22, -1, arrow === 'knuckle');
  if (dot !== null) {
    g.beginPath(); g.arc(Math.max(8, Math.min(BAR_W - 8, dot)), Math.max(8, Math.min(h - 8, dotY)), 8, 0, Math.PI * 2);
    if (b.hollow) { g.strokeStyle = '#ffffff'; g.lineWidth = 3; g.stroke(); } else { g.fillStyle = '#ffffff'; g.fill(); }
  }
  b.tex.needsUpdate = true;
}
/** For the dev handle (main.js window.__glossy): put a thumb position in place of a hand's joints, or null to give it back. */
const holdDev = {
  inject(side, sample) {
    if (side !== 'left' && side !== 'right') throw new Error('thumbHold: side is left or right');
    if (sample && !hold.inject[side]) hold.reader[side]?.reset();   // the reader takes its rest from the injected thumb
    hold.inject[side] = sample ? { along: sample.along, across: sample.across ?? 0, off: sample.off ?? 0.04 } : null;
    if (!sample) hold.reader[side]?.reset();
  },
  state: () => ({
    left: hold.read.left && { cmd: hold.read.left.cmd, amount: hold.read.left.amount },
    right: hold.read.right && { cmd: hold.read.right.cmd, amount: hold.read.right.amount },
    frames: hold.frames, fed: { ...hold.fed }, resets: { left: hold.reader.left?.resets ?? 0, right: hold.reader.right?.resets ?? 0 },
    move: hold.move && { sign: hold.move.sign, speed: hold.move.speed, metres: hold.move.metres },
    side: hold.side && { sign: hold.side.sign, speed: hold.side.speed, metres: hold.side.metres },
    strafe: hold.read.right?.strafe ?? 0,
    bars: Object.fromEntries(Object.entries(bars).map(([k, b]) => [k, { visible: b.mesh.visible, arrow: b.arrow, draws: b.draws, hollow: b.hollow, position: b.mesh.position.toArray() }])),
    rest: { left: hold.read.left?.rest ?? null, right: hold.read.right?.rest ?? null },
  }),
};

// A change of locomotion mode and the end of the headset session stop the scooter push and the held-thumb glide here (main.js cannot assign `push`).
function resetPush() { push = 0; resetHold(); }

export {
  EYE_HEIGHT, walkRay, _from, _probe, _fwd, collidables, floorBelow, walkMove, headWorld, viewerPose, bodyFacing,
  beginFacing, endFacing, updateFacing, updateArrows, arrowPinch, arrowRelease, forgetArrowPinch, updateSticks, updateGlide, updateCruise, pollMicrogestures, updateDesktopMove, resetPush,
  traceTick, tracer, thumbTrail, queuedMicro, holdDev, updateHold,
};
