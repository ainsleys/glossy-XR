// The session-folder input of test/embodied/build-gestures.mjs on a small synthetic session (test/fixtures/sessions/synthetic):
// rows with data as objects and as JSON strings, one trace, and candidates from the headset's labels and the page's thumb rows.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readSessionFolder, rowOf, traceFrames, findCandidates, gestureName } from '../embodied/build-gestures.mjs';

const DIR = fileURLToPath(new URL('../fixtures/sessions/synthetic/', import.meta.url));

test('rows take data as an object or a JSON string', () => {
  assert.deepEqual(rowOf('s', 'input:thumb', 5, { hand: 'left', intent: 'push' }), { session: 's', kind: 'input:thumb', t: 5, hand: 'left', intent: 'push' });
  assert.deepEqual(rowOf('s', 'input:thumb', 5, '{"hand":"right"}'), { session: 's', kind: 'input:thumb', t: 5, hand: 'right' });
  assert.deepEqual(rowOf('s', 'stats', 5, null), { session: 's', kind: 'stats', t: 5 });
});

test('a session folder reads into events and its one trace', () => {
  const s = readSessionFolder(DIR);
  assert.equal(s.session, 'synthetic');
  assert.equal(path.basename(s.traceFile), 'trace-synthetic.ndjson');
  assert.equal(s.events.length, 7);
  const label = s.events.find((e) => e.t === 2000 && e.kind === 'input:microgesture');
  assert.equal(label.kind, 'input:microgesture'); assert.equal(label.hand, 'left'); assert.equal(label.gesture, 'swipe-right');   // data was a JSON string
  assert.deepEqual(s.events.map((e) => e.t), [...s.events.map((e) => e.t)].sort((a, b) => a - b));
  const frames = traceFrames(s.traceFile);
  assert.equal(frames.length, 81);
  assert.equal(frames.find((f) => f.t === 3600).r, false, 'the right hand is lost from 3.5 to 3.7 s');
});

test('candidates come from the labels and the page\'s own thumb rows, named as the library names them', () => {
  const s = readSessionFolder(DIR), tr = { file: s.traceFile, frames: traceFrames(s.traceFile) };
  const c = findCandidates(s.events, () => tr);
  assert.deepEqual(Object.keys(c).sort(), ['push/left', 'swipe-right/left/meta']);
  assert.deepEqual(Object.keys(c).map(gestureName).sort(), ['left-swipe-right', 'push']);
  const [label] = c['swipe-right/left/meta'];
  assert.deepEqual(label.meta, [{ t: 2000, hand: 'left', gesture: 'swipe-right' }]);
  assert.equal(label.fromT, 800); assert.equal(label.toT, 2400); assert.equal(label.hand, 'left'); assert.equal(label.trace, s.traceFile);
  const [push] = c['push/left'];
  assert.deepEqual(push.expect, ['push']); assert.equal(push.fromT, 1500); assert.equal(push.toT, 3500);
  // left out: the tap at 0.4 s (too little trace before it), the headset-sourced push, the brake with no push before it,
  // and the right-hand label whose window holds the lost stretch
});

test('a folder without one trace, or with rows lacking kind or t, is refused', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'session-'));
  try {
    fs.writeFileSync(path.join(tmp, 'events.json'), '[]');
    assert.throws(() => readSessionFolder(tmp), /one trace\*\.ndjson, it holds 0/);
    fs.copyFileSync(path.join(DIR, 'trace-synthetic.ndjson'), path.join(tmp, 'trace-a.ndjson'));
    fs.writeFileSync(path.join(tmp, 'events.json'), '[{"t":1}]');
    assert.throws(() => readSessionFolder(tmp), /row 0 has no kind or t/);
    fs.writeFileSync(path.join(tmp, 'events.json'), '[]');
    fs.writeFileSync(path.join(tmp, 'trace-a.ndjson'), JSON.stringify({ t: 0, l: [0, 0, 0] }) + '\n');
    assert.throws(() => readSessionFolder(tmp), /not 25 joints of 3/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
