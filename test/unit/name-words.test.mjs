// node --test: which object a note's words name (shared/name-words.js), as the server decides it when a transcript
// arrives.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nameParts, transcriptWords, sameWord, wordsTarget } from '../../shared/name-words.js';

const at = (objectId, angle, x = 0, size = 0.3) => ({ objectId, angle, x, y: 1, z: -2, size });
const wall = (objectId = 'walls') => ({ objectId, size: 6, background: true });

test('name parts split at hyphens, underscores, dots, spaces and case changes, without digits, direction words or short parts', () => {
  assert.deepEqual(nameParts('water-pipe'), ['water', 'pipe']);
  assert.deepEqual(nameParts('Water_Pipe.001'), ['water', 'pipe']);
  assert.deepEqual(nameParts('WaterPipe'), ['water', 'pipe']);
  assert.deepEqual(nameParts('wall-north'), ['wall']);
  assert.deepEqual(nameParts('lamp_2'), ['lamp']);
  assert.deepEqual(nameParts('lamp left upper'), ['lamp']);
  assert.deepEqual(nameParts('tv-on-left'), []);
  assert.deepEqual(nameParts('kazan-avlu'), ['kazan', 'avlu']);
});

test('transcript words: lower case letters, three or more, without direction words', () => {
  assert.deepEqual(transcriptWords('The lamp on the table is broken.'), ['the', 'lamp', 'the', 'table', 'broken']);
  assert.deepEqual(transcriptWords('Left, right, near and far.'), ['and']);
  assert.deepEqual(transcriptWords('Pekmez kazanı avluda'), ['pekmez', 'kazanı', 'avluda']);
});

test('singular and plural are the same word', () => {
  assert.ok(sameWord('lamps', 'lamp'));
  assert.ok(sameWord('lamp', 'lamps'));
  assert.ok(sameWord('boxes', 'box'));
  assert.ok(sameWord('glasses', 'glass'));
  assert.ok(sameWord('shelves', 'shelf'));
  assert.ok(sameWord('bodies', 'body'));
  assert.ok(!sameWord('lamp', 'lamb'));
  assert.ok(!sameWord('glass', 'glas'));
});

test('a note on a wall whose words name a near object moves to it, at the object\'s point', () => {
  const to = wordsTarget('The lamp on the table is broken.', wall('wall-north'), [at('lamp', 19.6, 0.01)]);
  assert.deepEqual(to, { objectId: 'lamp', x: 0.01, y: 1, z: -2, size: 0.3 });
});

test('a plural word and a hyphenated name match', () => {
  assert.equal(wordsTarget('These water pipes leaked.', wall(), [at('water-pipe', 12)])?.objectId, 'water-pipe');
  assert.equal(wordsTarget('The pipes.', wall(), [at('water_pipe.003', 12)])?.objectId, 'water_pipe.003');
});

test('several of one thing: the one nearest the head ray', () => {
  const near = [at('lamp_1', 24.1, -0.3), at('lamp_2', 11.9, 0.3)];
  assert.equal(wordsTarget('The lamp is broken.', wall('wall-north'), near)?.objectId, 'lamp_2');
  assert.equal(wordsTarget('The lamp is broken.', wall('wall-north'), [at('lamp-left', 8), at('lamp-right', 5)])?.objectId, 'lamp-right');
});

test('the object with more of its name said wins over one with less', () => {
  const near = [at('water-pipe', 5), at('water-tank', 20)];
  assert.equal(wordsTarget('The water tank was full.', wall(), near)?.objectId, 'water-tank');
});

test('two different things named: not moved', () => {
  assert.equal(wordsTarget('The lamp on the table is broken.', wall(), [at('lamp', 12), at('table', 15)]), null);
});

test('a generic exporter name is never matched', () => {
  assert.equal(wordsTarget('This mesh and that object.', wall(), [at('mesh_0', 5), at('Object_12', 6), at('node3', 7)]), null);
});

test('a direction word alone or a short word does not name an object', () => {
  assert.equal(wordsTarget('The one on the left.', wall(), [at('shelf-left', 5)]), null);
  assert.equal(wordsTarget('Look north.', wall('floor'), [at('wall-north', 5)]), null);
  assert.equal(wordsTarget('It is on.', wall(), [at('on', 5)]), null);
});

test('a note already on the named thing stays, and so does one with nothing named or nothing near', () => {
  assert.equal(wordsTarget('The lamp.', { objectId: 'lamp', size: 0.3 }, [at('lamp', 0)]), null);
  assert.equal(wordsTarget('The lamp.', { objectId: 'lamp_1', size: 0.3, by: 'cone' }, [at('lamp_1', 3), at('lamp_2', 1)]), null);
  assert.equal(wordsTarget('Nothing here.', wall(), [at('lamp', 5)]), null);
  assert.equal(wordsTarget('The lamp.', wall(), []), null);
  assert.equal(wordsTarget('', wall(), [at('lamp', 5)]), null);
});

test('a note on nothing moves to the named object', () => {
  assert.equal(wordsTarget('The lamp.', {}, [at('lamp', 25)])?.objectId, 'lamp');
});

// The narrower condition (15 Dec 2026): a note on an object the centre ray hit is not moved to a bigger thing.
test('a note on an object by the centre ray stays when the words name a bigger object near it (the pot and the table)', () => {
  const pot = { objectId: 'pot', size: 0.44 };
  assert.equal(wordsTarget('The lamp on the table is broken.', pot, [at('table', 12, 0, 1.2)]), null);
  assert.equal(wordsTarget('The table.', pot, [at('table', 3, 0, 1.2)]), null);
});

test('a note placed by the cone moves to another named object within 30 degrees', () => {
  const vase = { objectId: 'vase', size: 0.62, by: 'cone' };
  assert.equal(wordsTarget('The lamp is broken.', vase, [at('lamp', 25, -1, 0.4)])?.objectId, 'lamp');
});

test('a note on furniture moves to a small named thing on it only within 10 degrees and under half its size', () => {
  const dresser = { objectId: 'dresser', size: 1.2 };
  assert.equal(wordsTarget('The lamp is broken.', dresser, [at('lamp', 6.6, 0.3, 0.4)])?.objectId, 'lamp');
  assert.equal(wordsTarget('The lamp is broken.', dresser, [at('lamp', 10.5, 0.3, 0.4)]), null);    // not close enough
  assert.equal(wordsTarget('The lamp is broken.', dresser, [at('lamp', 6.6, 0.3, 0.7)]), null);     // not small enough
  assert.equal(wordsTarget('The lamp is broken.', { objectId: 'dresser' }, [at('lamp', 6.6, 0.3, 0.4)]), null);   // size unknown
  assert.equal(wordsTarget('The vase is broken.', dresser, [at('lamp', 6.6, 0.3, 0.4)]), null);    // names nothing near
});

test('a note whose own object is named never moves', () => {
  assert.equal(wordsTarget('The lamp on the dresser.', { objectId: 'dresser', size: 1.2 }, [at('lamp', 5, 0.3, 0.4)]), null);
  assert.equal(wordsTarget('The vase and the lamp.', { objectId: 'vase', size: 0.62, by: 'cone' }, [at('lamp', 20, -1, 0.4)]), null);
  assert.equal(wordsTarget('The walls and the lamp.', wall(), [at('lamp', 20)]), null);
});
