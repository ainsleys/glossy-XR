// node --test: which object a note's words name (shared/name-words.js), as the server decides it when a transcript
// arrives.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { nameParts, transcriptWords, sameWord, wordsTarget, wordsDecision, parseNearObjects, fold } from '../../shared/name-words.js';
import { openDb } from '../../server/db.js';
import { applyWords } from '../../server/words.js';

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
  assert.deepEqual(transcriptWords('Pekmez kazanı avluda'), ['pekmez', 'kazani', 'avluda']);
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

test('a note whose own object is named never moves, unless that object is background', () => {
  assert.equal(wordsTarget('The lamp on the dresser.', { objectId: 'dresser', size: 1.2 }, [at('lamp', 5, 0.3, 0.4)]), null);
  assert.equal(wordsTarget('The vase and the lamp.', { objectId: 'vase', size: 0.62, by: 'cone' }, [at('lamp', 20, -1, 0.4)]), null);
});

test('the English plural rule applies to words of five letters or more', () => {
  assert.ok(sameWord('lamps', 'lamp'));
  assert.ok(sameWord('glasses', 'glass'));
  assert.ok(!sameWord('this', 'thi'));                       // "this" is not the plural of "thi"
  assert.ok(!sameWord('was', 'wa'));
  assert.ok(!sameWord('cups', 'cup'));                      // the cost: a four-letter plural does not match
  assert.equal(wordsTarget('This is it.', { objectId: 'walls', background: true }, [at('thi', 5)]), null);
});

test('common words never match: light, one, side, part, piece, thing, here, there, this, that, and Turkish bir, bu, şu, şey, yer', () => {
  for (const [text, name] of [['The light was low.', 'light'], ['This one here.', 'one'], ['On this side.', 'side_2'], ['That part.', 'part'],
    ['A piece of it.', 'piece'], ['The thing.', 'thing'], ['Over there.', 'there'], ['Bu bir şey.', 'şey'], ['Şu yer.', 'yer'], ['Bir tane.', 'bir']]) {
    assert.equal(wordsTarget(text, { objectId: 'walls', background: true }, [at(name, 5)]), null, `${text} / ${name}`);
  }
  assert.deepEqual(nameParts('ceiling-light'), ['ceiling']);
});

test('a note on background moves even when the words also name the background', () => {
  assert.equal(wordsTarget('The vase by the wall.', { objectId: 'wall-north', size: 6, background: true }, [at('vase', 6)])?.objectId, 'vase');
  assert.equal(wordsTarget('The vase on the floor.', { objectId: 'floor', size: 6, background: true }, [at('vase', 6)])?.objectId, 'vase');
});

test('Turkish letters fold: İbrik, IŞIK, ışık and Isik are one word', () => {
  assert.equal(fold('İbrik'), 'ibrik');
  assert.deepEqual(['IŞIK', 'ışık', 'Isik', 'ışik'].map(fold), ['isik', 'isik', 'isik', 'isik']);
  assert.deepEqual(nameParts('Bakır_İbrik.002'), ['bakir', 'ibrik']);
  assert.equal(wordsTarget('Bu ibrik dedemindi.', { objectId: 'duvar', background: true }, [at('İBRİK', 8)], 'tr')?.objectId, 'İBRİK');
  assert.equal(wordsTarget('ISIK burada yanardı.', { objectId: 'duvar', background: true }, [at('ışık', 8)], 'tr')?.objectId, 'ışık');
});

test('in a Turkish transcript a word that begins with a name part of four letters or more names it', () => {
  const wall = { objectId: 'duvar', background: true };
  for (const text of ['Lambası kırıktı.', 'Lambalar buradaydı.', 'Lambanın camı.', 'Lamba yanmıyor.']) {
    assert.equal(wordsTarget(text, wall, [at('lamba', 8)], 'tr')?.objectId, 'lamba', text);
  }
  assert.equal(wordsTarget('Pekmez kazanı avluda dururdu.', wall, [at('kazan', 12)], 'tr')?.objectId, 'kazan');
  assert.equal(wordsTarget('Lambası kırıktı.', wall, [at('lamba', 8)], 'en'), null);   // only for Turkish
  // a part of three letters is not a prefix: "kap" (a lid) does not match "kapı" (a door) or "kaplan"
  assert.equal(wordsTarget('Kapı açıktı.', wall, [at('kap', 8)], 'tr'), null);
  assert.equal(wordsTarget('Kap burada.', wall, [at('kap', 8)], 'tr')?.objectId, 'kap');
});

test('near objects are checked one by one: a bad entry is dropped and the rest kept', () => {
  const list = parseNearObjects(JSON.stringify([
    { objectId: 'lamp', angle: 12.34, x: 1.23456, y: 1, z: -2, size: 0.4 },
    { objectId: 'empty', angle: null, x: 0, y: 0, z: 0 },          // NaN serialises as null
    { objectId: 'far', angle: 200, x: 0, y: 0, z: 0 },
    { angle: 3, x: 0, y: 0, z: 0 },
    { objectId: 'vase', angle: 8, x: 0, y: 1, z: 'x' },
    { objectId: 'pipe', angle: 9, x: 0, y: 1, z: -2 },
  ]));
  assert.deepEqual(list, [{ objectId: 'lamp', angle: 12.3, x: 1.235, y: 1, z: -2, size: 0.4 }, { objectId: 'pipe', angle: 9, x: 0, y: 1, z: -2 }]);
  assert.throws(() => parseNearObjects('{"a":1}'));
});

test('a transcript run again judges a moved note again from where it was saved', () => {
  const saved = { x: 0, y: 1.6, z: -3, objectId: 'wall-north', size: 6, background: true };
  const moved = { x: 0.3, y: 1.5, z: -2, objectId: 'lamp', by: 'words', size: 0.4, original: saved };
  const near = [at('lamp', 12, 0.3, 0.4), at('vase', 15, -0.3, 0.6)];
  assert.deepEqual(wordsDecision('Nothing named here.', moved, near), { restore: true });
  assert.equal(wordsDecision('The vase is old.', moved, near)?.move.objectId, 'vase');
  assert.equal(wordsDecision('The lamp is broken.', moved, near), null);
  assert.equal(wordsDecision('The lamp is broken.', saved, near)?.move.objectId, 'lamp');   // a note not moved before
});

test('the server applies it to the stored note: restore, move to another keeping the first original, or leave', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glossy-words-'));
  try {
    const db = openDb(dir);
    const p = db.projects.create({ name: 'words' }).id;
    const note = db.annotations.create(p, { author: 'A', x: 0, y: 1.6, z: -3, objectId: 'wall-north', objectSize: 6, objectBackground: true, audioUrl: '/audio/w.webm', consent: true,
      transcriptStatus: 'pending', nearObjects: [{ objectId: 'lamp', angle: 12, x: 0.3, y: 1.5, z: -2, size: 0.4 }, { objectId: 'vase', angle: 15, x: -0.3, y: 1.2, z: -2, size: 0.6 }] });
    const say = (text) => { db.annotations.setTranscript(p, note.id, { transcript: text, status: 'done', meta: { language: 'en' } }); applyWords(db, p, note.id); return db.annotations.get(p, note.id).anchor; };
    const first = say('The lamp is broken.');
    assert.deepEqual(first, { x: 0.3, y: 1.5, z: -2, objectId: 'lamp', by: 'words', size: 0.4, original: { x: 0, y: 1.6, z: -3, objectId: 'wall-north', size: 6, background: true } });
    assert.deepEqual(say('The lamp, yes.'), first);                                   // the same object: left
    const other = say('No, the vase.');
    assert.equal(other.objectId, 'vase');
    assert.deepEqual(other.original, first.original);                                 // the first original is kept
    assert.deepEqual(say('Nothing named.'), { x: 0, y: 1.6, z: -3, objectId: 'wall-north', size: 6, background: true });   // put back
    // the language is the transcript's, as stored with it
    const tr = db.annotations.create(p, { author: 'A', x: 0, y: 1.6, z: -3, objectId: 'duvar', objectBackground: true, audioUrl: '/audio/t.webm', consent: true,
      transcriptStatus: 'pending', nearObjects: [{ objectId: 'lamba', angle: 8, x: 0.3, y: 1.5, z: -2 }] });
    db.annotations.setTranscript(p, tr.id, { transcript: 'Lambası kırıktı.', status: 'done', meta: { language: 'tr' } });
    applyWords(db, p, tr.id);
    assert.equal(db.annotations.get(p, tr.id).anchor.objectId, 'lamba');
    db.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
