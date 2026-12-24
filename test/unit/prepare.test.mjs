// The order in which a loaded model is made ready for drawing
// (client/src/prepare.js), with a renderer that only takes notes and frames
// that the test runs by hand.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPreparer } from '../../client/src/prepare.js';

const texture = (name, more) => ({ name, isTexture: true, version: 1, image: { width: 4 }, ...more });
/** An object of one mesh for each list of textures. */
const model = (...meshes) => {
  const all = meshes.map((textures) => ({ material: Object.fromEntries(textures.map((t, i) => ['map' + i, t])) }));
  return { traverse: (f) => all.forEach(f) };
};
const settle = () => new Promise((r) => setImmediate(r));
function setup({ ready = Promise.resolve(), compile } = {}) {
  const did = [], frames = [];                              // frames: what each frame did
  const renderer = { compileAsync: compile || (() => { did.push('programs'); return ready; }), initTexture: (t) => did.push(t.name) };
  const p = createPreparer({ renderer, scene: {}, camera: {} });
  const frame = async () => { did.length = 0; p.frame(); frames.push([...did]); did.length = 0; await settle(); };
  return { p, did, frames, frame };
}
const state = (promise) => { const s = { done: false }; promise.then(() => { s.done = true; }); return s; };

test('the programs are asked for in one frame and each texture goes over in one of its own, also with two models at once', async () => {
  const { p, frames, frame } = setup(), shared = texture('a2');
  const a = state(p.prepare(model([texture('a1'), shared], [shared, texture('a3')]), () => false)), b = state(p.prepare(model([texture('b1')]), () => false));
  for (let i = 0; i < 6; i++) { assert.equal(a.done, false); await frame(); }
  assert.ok(frames.every((f) => f.length === 1), JSON.stringify(frames));
  assert.deepEqual(frames.flat().sort(), ['a1', 'a2', 'a3', 'b1', 'programs', 'programs']);
  assert.ok(a.done && b.done);
  await frame();
  assert.deepEqual(frames.at(-1), []);
});

test('a model is not ready before its programs are, and a texture without its picture is left alone', async () => {
  let release; const { p, frames, frame } = setup({ ready: new Promise((r) => { release = r; }) });
  const a = state(p.prepare(model([texture('a1'), texture('late', { version: 0 }), texture('coming', { image: { complete: false } })]), () => false));
  for (let i = 0; i < 5; i++) await frame();
  assert.deepEqual(frames.flat(), ['programs', 'a1']);
  assert.equal(a.done, false);
  release(); await settle();
  assert.equal(a.done, true);
});

test('nothing more is handed over for a model that nobody wants any more', async () => {
  let gone = false; const { p, frames, frame } = setup({ ready: new Promise(() => {}) });
  const a = state(p.prepare(model([texture('a1'), texture('a2'), texture('a3')]), () => gone));
  await frame(); await frame(); gone = true; await frame(); await frame();
  assert.deepEqual(frames.flat(), ['programs', 'a1']);
  assert.equal(a.done, true);                               // and it does not wait for the programs either
});

test('a page that gets no frames does not wait for them; when they come back it is one to a frame again', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { p, did, frames, frame } = setup();
  await frame();
  const a = state(p.prepare(model([texture('a1'), texture('a2')]), () => false));
  t.mock.timers.tick(900); await settle(); assert.deepEqual(did, []);
  t.mock.timers.tick(100); t.mock.timers.tick(100); await settle();
  assert.deepEqual(did, ['programs', 'a1', 'a2']); assert.equal(a.done, true);
  p.prepare(model([texture('b1'), texture('b2')]), () => false); await settle();   // still no frame: at once
  assert.deepEqual(did.splice(0).slice(3), ['programs', 'b1', 'b2']);
  await frame(); frames.length = 0;
  p.prepare(model([texture('c1'), texture('c2')]), () => false);
  for (let i = 0; i < 3; i++) await frame();
  assert.deepEqual(frames, [['programs'], ['c1'], ['c2']]);
});

test('a page that was only busy does not hand everything over at once: its next frame comes just after the timer', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { p, did, frames, frame } = setup();
  const both = ['a', 'b'].map((n) => state(p.prepare(model([texture(n + '1'), texture(n + '2')]), () => false)));
  await frame(); await frame();                             // the programs of both; four textures wait
  t.mock.timers.tick(1000); await settle();                 // the timer runs before the frame does
  assert.deepEqual(did, []);
  for (let i = 0; i < 4; i++) { await frame(); t.mock.timers.tick(100); await settle(); }   // the 100 ms from then must not run on
  assert.deepEqual(frames.map((f) => f.length), [1, 1, 1, 1, 1, 1]);
  assert.ok(both.every((m) => m.done));
});

test('programs that never report ready hold a model back for five seconds at most, and a failure not at all', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { p, frame } = setup({ ready: new Promise(() => {}) }), a = state(p.prepare(model([texture('a1')]), () => false));
  await frame(); await frame();
  t.mock.timers.tick(4900); await settle(); assert.equal(a.done, false);
  t.mock.timers.tick(200); await settle(); assert.equal(a.done, true);
  t.mock.method(console, 'warn', () => {});
  const other = setup({ compile: () => { throw new Error('no context'); } }), b = state(other.p.prepare(model([texture('b1')]), () => false));
  await other.frame(); assert.equal(b.done, false); await other.frame();   // its texture still goes over
  assert.deepEqual(other.frames.at(-1), ['b1']);
  assert.equal(b.done, true);
});
