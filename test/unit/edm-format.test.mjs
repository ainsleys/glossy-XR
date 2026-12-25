// node --test: single values of the EDM export (server/edm.js): a clip's audio format from the stored file's extension, its
// length, the kind of a file, and the address of a period.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toEdm } from '../../server/edm.js';

test('each audio WebResource carries the media type of its file extension', () => {
  const base = 'http://localhost';
  const project = { id: 'p1', name: 'Room', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', assets: [] };
  const clip = (id, audioUrl) => ({ id, audioUrl, author: 'A', createdAt: '2026-01-01T00:00:00Z', durationMs: 1000, anchor: { x: 0, y: 0, z: 0 } });
  const annotations = [clip('a1', '/audio/a1.webm'), clip('a2', '/audio/a2.ogg'), clip('a3', '/audio/a3.m4a'), clip('a4', '/audio/a4'), clip('a5', '/audio/a5.OGG')];
  const edm = toEdm(project, annotations, { base, provider: 'test', rights: 'http://creativecommons.org/licenses/by/4.0/' });
  const format = (url) => edm['@graph'].find((n) => n['@id'] === base + url && n['@type'] === 'edm:WebResource')?.['dc:format'];
  assert.deepEqual(
    ['/audio/a1.webm', '/audio/a2.ogg', '/audio/a3.m4a', '/audio/a4', '/audio/a5.OGG'].map(format),
    ['audio/webm', 'audio/ogg', 'audio/mp4', 'application/octet-stream', 'audio/ogg'],
  );
});

const project = { id: 'p1', name: 'Room', createdAt: '2030-01-01T00:00:00Z', updatedAt: '2030-01-01T00:00:00Z', assets: [] };
const note = (id, more = {}) => ({ id, audioUrl: `/audio/${id}.webm`, author: 'A', createdAt: '2030-01-01T00:00:00Z', durationMs: 1000, anchor: { x: 0, y: 0, z: 0 }, ...more });
const graphOf = (notes, p = project) => toEdm(p, notes, { base: 'http://h.example', provider: 'test', rights: 'http://r.example' })['@graph'];

test('the length of a recording is a number of milliseconds, and an ISO duration as its extent; an unknown length is not given as zero', () => {
  const graph = graphOf([note('a', { durationMs: 1200 }), note('b', { durationMs: 61000 }), note('c', { durationMs: null }), note('d', { durationMs: 1250 }), note('e', { durationMs: 1001 }), note('f', { durationMs: 1234.5 }), note('g', { durationMs: 7 }), note('h', { durationMs: 100000 })]);
  const of = (id) => { const n = graph.find((x) => x['@id'] === `http://h.example/audio/${id}.webm`); return [n['ebucore:duration'], n['dcterms:extent']]; };
  assert.deepEqual([of('a'), of('b'), of('c')], [[1200, 'PT1.2S'], [61000, 'PT61S'], [undefined, undefined]]);
  assert.deepEqual(['d', 'e', 'f', 'g', 'h'].map(of), [[1250, 'PT1.25S'], [1001, 'PT1.001S'], [1235, 'PT1.235S'], [7, 'PT0.007S'], [100000, 'PT100S']]);
});

test('dc:type says in words what a file is, never in a word of edm:type, and edm:type is only on the things themselves', () => {
  const file = (name, type, mode) => ({ id: name, url: `/models/p1/${name}`, name, type, createdAt: '', options: mode ? { mode } : {} });
  const graph = graphOf([note('a', { links: [{ kind: 'image', url: '/models/p1/loom.png' }, { kind: 'url', url: 'http://x.example/' }] })], { ...project, assets: [file('room.glb', 'gltf'), file('pot.obj', 'obj'), file('scan.ply', 'ply'), file('dots.pcd', 'pcd'), file('room.spz', 'splat'), file('wall.jpg', 'image', 'plane'), file('old.jpg', 'image'), file('sky.jpg', 'image', 'sphere'), file('film.mp4', 'video'), file('round.mp4', 'video', 'sphere')] });
  const kinds = graph.filter((n) => n['@type'] === 'edm:WebResource').map((n) => [n['@id'].split('/').pop(), n['dc:type']]);
  assert.deepEqual(kinds, [['room.glb', '3D model'], ['pot.obj', '3D model'], ['scan.ply', '3D model, point cloud or Gaussian splat'], ['dots.pcd', 'point cloud'], ['room.spz', 'Gaussian splat'], ['wall.jpg', 'image'], ['old.jpg', 'image'], ['sky.jpg', 'panorama'], ['film.mp4', 'video'], ['round.mp4', 'panorama video'], ['a.webm', undefined], ['loom.png', 'image'], ['', undefined]]);
  for (const [, kind] of kinds) assert.ok(!['3D', 'IMAGE', 'VIDEO', 'SOUND', 'TEXT'].includes(kind));
  assert.deepEqual(graph.filter((n) => 'edm:type' in n).map((n) => [n['@type'], n['edm:type']]), [['edm:ProvidedCHO', '3D'], ['edm:ProvidedCHO', 'SOUND']]);
});

test('a period keeps its address in every export, whatever notes come before it, and two periods never share one', () => {
  const fifties = { from: '1950', to: '1959' }, mill = { label: 'the mill years' }, a = note('a', { period: fifties }), b = note('b', { period: mill }), c = note('c', { period: { ...mill } });
  const at = (notes, id) => graphOf(notes).find((n) => n['@id'].endsWith(`/annotations/${id}`))['dcterms:temporal'];
  assert.match(at([a, b], 'b'), /^http:\/\/h\.example\/api\/projects\/p1\/export#timespan-[0-9a-f]{16}$/);
  assert.equal(at([a, b], 'b'), at([a, b], 'b')); assert.equal(at([a, b], 'b'), at([b], 'b')); assert.equal(at([note('new', { period: { from: '1900' } }), a, b, c], 'a'), at([a], 'a')); assert.equal(at([a, b, c], 'c'), at([b], 'b'));
  const every = [fifties, mill, { from: '1950' }, { to: '1950' }, { label: '1950' }, { from: '1950', label: '1959' }].map((period) => at([note('x', { period })], 'x'));
  assert.equal(new Set(every).size, every.length); assert.equal(graphOf([a, b, c]).filter((n) => n['@type'] === 'edm:TimeSpan').length, 2);
});
