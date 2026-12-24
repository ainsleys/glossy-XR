// node --test: time layers and perspectives in both exports, native and EDM, in full and in the two reduced forms
// (?voice=0, and with &movement=0), through the running server.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openDb } from '../../server/db.js';
import { toEdm } from '../../server/edm.js';
import { createVoiceFree } from '../../server/voice-free.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FORMS = ['', 'voice=0', 'voice=0&movement=0'];
let dir, server, base, pid, layers, views, ids, docs, edms;
const get = async (at) => { const r = await fetch(`${base}/api${at}`); assert.equal(r.status, 200, at); return r.json(); };
before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glossy-layer-export-'));
  const db = openDb(dir); pid = db.projects.create({ name: 'layers' }).id;
  // a layer and a perspective that share a word with an author, and a language whose code is that word too
  const morning = db.timeLayers.create(pid, { name: 'Morning', names: { tr: 'Sabah', ada: 'Ada' }, period: { from: '1950', to: '1959-12-31', label: 'the fifties of Ada' } });
  const evening = db.timeLayers.create(pid, { name: 'Evening', period: { from: 'after the war', to: '1960' }, sort: 9 }), noon = db.timeLayers.create(pid, { name: 'Ada', sort: 5 });
  layers = [morning, noon, evening];
  views = [db.perspectives.create(pid, { name: 'Ada', names: { ada: 'Kitchen' }, description: 'who cooked for Ada' }), db.perspectives.create(pid, { name: 'Stable' })];
  const note = (id, lists, more = {}) => db.annotations.create(pid, { id, author: 'Ada', x: 0, y: 1, z: 0, audioUrl: `/audio/${id}.webm`, durationMs: 1250, consent: true, ...lists, ...more }).id;
  const asset = (name, lists, type = 'obj') => db.assets.create(pid, { url: `/models/${pid}/${name}`, type, name, transform: { x: 1 }, ...lists }).id;
  const some = { timeLayers: [morning.id, evening.id], perspectives: [views[1].id, views[0].id] }, always = { timeLayers: [], perspectives: [] };
  ids = {
    some: note('n-some', some, { period: { from: '1955' } }), always: note('n-always', always), unsaid: note('n-unsaid', {}), one: note('n-one', { timeLayers: [noon.id], perspectives: [views[0].id] }), gone: note('n-gone', some),
    model: asset('some.obj', some), alwaysModel: asset('always.obj', always), unsaidModel: asset('unsaid.obj', {}),
  };
  db.annotations.update(pid, ids.gone, { consent: false });
  db.annotations.update(pid, ids.some, { language: 'en' });
  db.close();
  const port = await new Promise((resolve, reject) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }).on('error', reject); });
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], { env: { ...process.env, PORT: String(port), GLOSSY_DATA: dir, GLOSSY_TRANSCRIBE: 'none', NODE_ENV: 'test' }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 100 && !up && server.exitCode === null; i++) { up = await fetch(`${base}/api/health`).then((r) => r.ok, () => false); if (!up) await new Promise((r) => setTimeout(r, 100)); }
  assert.ok(up, 'the server answers');
  docs = await Promise.all(FORMS.map((f) => get(`/projects/${pid}/export?${f}`)));
  edms = await Promise.all(FORMS.map((f) => get(`/projects/${pid}/export?format=edm&${f}`)));
});
after(() => { server?.kill(); if (dir) fs.rmSync(dir, { recursive: true, force: true }); });

test('native: the project lists its layers and perspectives in every form, whole, with keys and texts as they were given', async () => {
  for (const [i, doc] of docs.entries()) {
    assert.deepEqual(doc.project.timeLayers, layers, FORMS[i]); assert.deepEqual(doc.project.perspectives, views, FORMS[i]);
  }
  for (const f of FORMS) { const all = (await get(`/export?${f}`)).projects[0]; assert.deepEqual([all.project.timeLayers, all.project.perspectives], [layers, views]); assert.deepEqual(all.contributions.find((c) => c.id === ids.always).timeLayers, []); }
});

test('native: a list, the empty list and null stay three values on every note and asset in every form, and a note tells when it changed', () => {
  const of = (x) => [x.timeLayers, x.perspectives], some = [[layers[0].id, layers[2].id], [views[1].id, views[0].id]];
  for (const doc of docs) {
    const note = (id) => doc.contributions.find((c) => c.id === id), asset = (id) => doc.project.assets.find((a) => a.id === id);
    assert.deepEqual([note(ids.some), note(ids.always), note(ids.unsaid)].map(of), [some, [[], []], [null, null]]);
    assert.deepEqual([asset(ids.model), asset(ids.alwaysModel), asset(ids.unsaidModel)].map(of), [some, [[], []], [null, null]]);
    assert.match(note(ids.some).updatedAt, /^\d{4}-.*Z$/); assert.equal(note(ids.unsaid).updatedAt, null);
  }
});

test('without movement a key that is not on the list goes, at every depth of a layer and of a perspective', () => {
  const g = { id: 'a', name: 'Morning', names: { tr: 'Sabah', x: { ray: [1] } }, sort: 0, gaze: [1] }, layer = { ...g, period: { from: '1950', ray: [1] } }, view = { ...g, description: 'd' };
  const p = createVoiceFree({ notes: [], still: true }).project({ name: 'x', script: null, assets: [], timeLayers: [layer], perspectives: [view] }), want = { id: 'a', name: 'Morning', names: { tr: 'Sabah' }, sort: 0 };
  assert.deepEqual([p.timeLayers, p.perspectives], [[{ ...want, period: { from: '1950' } }], [{ ...want, description: 'd' }]]);
});

// ---- EDM ------------------------------------------------------------------------
const layerAt = (l) => `${base}/api/projects/${pid}/time-layers/${l.id}`, viewAt = (v) => `${base}/api/projects/${pid}/perspectives/${v.id}`;
const node = (graph, id, type) => graph.find((n) => n['@id'] === id && (!type || n['@type'] === type));

test('EDM: a time layer is a TimeSpan and a perspective a Concept, at an address that answers, with a label for each language and the project\'s own order, which is no statement about time', async () => {
  for (const edm of edms) {
    const graph = edm['@graph'], [morning, noon, evening] = layers;
    assert.deepEqual(layers.map((l) => node(graph, layerAt(l))), [
      { '@id': layerAt(morning), '@type': 'edm:TimeSpan', 'skos:prefLabel': ['Morning', { '@value': 'Sabah', '@language': 'tr' }, { '@value': 'Ada', '@language': 'ada' }], 'edm:begin': '1950', 'edm:end': '1959-12-31', 'skos:note': 'the fifties of Ada', 'glossy:sort': 0, 'glossy:position': 0 },
      { '@id': layerAt(noon), '@type': 'edm:TimeSpan', 'skos:prefLabel': 'Ada', 'glossy:sort': 5, 'glossy:position': 1 },
      { '@id': layerAt(evening), '@type': 'edm:TimeSpan', 'skos:prefLabel': 'Evening', 'edm:end': '1960', 'skos:note': 'from: after the war', 'glossy:sort': 9, 'glossy:position': 2 }]);
    assert.deepEqual(views.map((v) => node(graph, viewAt(v))), [
      { '@id': viewAt(views[0]), '@type': 'skos:Concept', 'skos:prefLabel': ['Ada', { '@value': 'Kitchen', '@language': 'ada' }], 'skos:note': 'who cooked for Ada', 'glossy:sort': 0, 'glossy:position': 0 }, { '@id': viewAt(views[1]), '@type': 'skos:Concept', 'skos:prefLabel': 'Stable', 'glossy:sort': 1, 'glossy:position': 1 }]);
    assert.ok(!JSON.stringify(edm).includes('isNextInSequence'));
    for (const k of ['dc:subject', 'dcterms:temporal', 'glossy:timeLayer', 'glossy:perspective']) assert.deepEqual(edm['@context'][k], { '@type': '@id' }, k);
  }
  assert.deepEqual([(await (await fetch(layerAt(layers[0]))).json()), (await (await fetch(viewAt(views[0]))).json())], [layers[0], views[0]]);
});

test('EDM: a note names its layers under glossy: alone, its own period as its time, and its perspectives; a model and a photograph name theirs under glossy:; always and nobody-has-said stay two', () => {
  for (const { '@graph': graph } of edms) {
    const cho = (id) => node(graph, `${base}/api/projects/${pid}/annotations/${id}`), web = (name) => node(graph, `${base}/models/${pid}/${name}`), keys = ['dcterms:temporal', 'dc:subject', 'glossy:timeLayer', 'glossy:perspective', 'glossy:everyTimeLayer', 'glossy:everyPerspective'];
    const said = (n) => Object.fromEntries(keys.filter((k) => k in n).map((k) => [k, n[k]]));
    const span = cho(ids.some)['dcterms:temporal']; assert.equal(typeof span, 'string'); assert.equal(node(graph, span)['edm:begin'], '1955');   // one address, of its own period
    for (const n of graph) assert.ok(![n['dcterms:temporal']].flat().some((t) => t?.includes('/time-layers/')), n['@id']);
    assert.deepEqual(cho(ids.some)['dc:subject'], [viewAt(views[1]), viewAt(views[0])]);
    assert.deepEqual(said(cho(ids.one)), { 'dc:subject': viewAt(views[0]), 'glossy:timeLayer': layerAt(layers[1]) });
    assert.deepEqual(cho(ids.some)['glossy:timeLayer'], [layerAt(layers[0]), layerAt(layers[2])]);
    assert.deepEqual([said(cho(ids.always)), said(cho(ids.unsaid))], [{ 'glossy:everyTimeLayer': true, 'glossy:everyPerspective': true }, {}]);
    assert.deepEqual(said(web('some.obj')), { 'glossy:timeLayer': [layerAt(layers[0]), layerAt(layers[2])], 'glossy:perspective': [viewAt(views[1]), viewAt(views[0])] });
    assert.deepEqual([said(web('always.obj')), said(web('unsaid.obj'))], [{ 'glossy:everyTimeLayer': true, 'glossy:everyPerspective': true }, {}]);
    assert.equal(cho(ids.gone), undefined); assert.ok(!JSON.stringify(graph).includes(ids.gone));           // withdrawn
  }
});

test('EDM: begin and end are a year or a date with the year first, and any other text of a period is a note', () => {
  const project = { id: 'p', name: 'x', createdAt: '', updatedAt: '', assets: [] }, a = { id: 'a', author: 'A', consent: true, createdAt: '', durationMs: 1, audioUrl: '/audio/a.webm', anchor: {} };
  const of = (period) => { const g = toEdm(project, [{ ...a, period }], { base: 'http://h.example', provider: 'x', rights: 'y' })['@graph']; const { '@id': _, '@type': __, ...rest } = g.find((n) => n['@type'] === 'edm:TimeSpan'); return rest; };
  assert.deepEqual(of({ from: '1950', to: '1951-02-28' }), { 'skos:prefLabel': '1950–1951-02-28', 'edm:begin': '1950', 'edm:end': '1951-02-28' });
  assert.deepEqual(of({ from: '1950-06', to: '0099', label: 'long' }), { 'skos:prefLabel': 'long', 'edm:begin': '1950-06', 'edm:end': '0099' });
  assert.deepEqual(of({ from: '2000-02-29' }), { 'skos:prefLabel': '2000-02-29', 'edm:begin': '2000-02-29' });
  for (const text of ['always', '1950s', '12.06.1950', '06/1950', '1950-13', '1950-02-30', '1951-02-29', '1950-00', '950', '1950 ', 'c. 1950']) {
    assert.deepEqual(of({ from: text, label: 'l' }), { 'skos:prefLabel': 'l', 'skos:note': `from: ${text}` }); assert.deepEqual(of({ to: text, label: 'l' }), { 'skos:prefLabel': 'l', 'skos:note': `to: ${text}` });
  }
  assert.deepEqual(of({ from: 'spring', to: 'autumn' })['skos:note'], ['from: spring', 'to: autumn']);
});

// How a JSON-LD 1.1 reader turns a key into an address, written here from the W3C text because no processor is in this
// repository: JSON-LD 1.1 Processing Algorithms and API, "Create Term Definition" (when a term gets its prefix flag, and the
// address of a term with a colon) and "IRI Expansion". A key that is no address afterwards is dropped or stays bare.
function expand(key, contexts) {
  const at = (term) => contexts.findLast((c) => Object.hasOwn(c, term))?.[term], address = (d) => (typeof d === 'string' ? d : d?.['@id']);
  const own = at(key), [prefix, suffix] = key.split(/:(.*)/s);
  if (own !== undefined && address(own)) return address(own);
  if (suffix === undefined) { const vocab = contexts.findLast((c) => c['@vocab'])?.['@vocab']; return vocab ? vocab + key : null; }
  const p = at(prefix), flag = typeof p === 'string' ? /[:/?#[\]@]$/.test(p) : p?.['@prefix'] === true;
  return p !== undefined && (own !== undefined || flag) ? address(p) + suffix : key;       // a term with an entry of its own takes the prefix's address without the flag
}
function bareKeys(v, contexts, out = new Set()) {
  if (Array.isArray(v)) { for (const x of v) bareKeys(x, contexts, out); return out; }
  if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) {
    if (k.startsWith('@')) continue;
    if (!/^https?:\/\//.test(expand(k, contexts) ?? '')) out.add(k);
    const scoped = contexts.findLast((c) => Object.hasOwn(c, k))?.[k]?.['@context'];
    bareKeys(x, scoped ? [...contexts, scoped] : contexts, out);
  }
  return out;
}

test('EDM: every key of the file expands to an address by the rule of JSON-LD 1.1, the keys of an anchor too', () => {
  for (const edm of edms) {
    const used = new Set(edm['@graph'].flatMap(Object.keys).filter((k) => k.startsWith('glossy:')));
    for (const k of ['glossy:anchor', 'glossy:stage', 'glossy:mode', 'glossy:everyTimeLayer', 'glossy:everyPerspective', 'glossy:timeLayer', 'glossy:perspective', 'glossy:sort', 'glossy:position', 'glossy:nativeRecord']) assert.ok(used.has(k), k);
    assert.deepEqual([...bareKeys(edm['@graph'], [edm['@context']])], []);
    for (const k of used) assert.equal(expand(k, [edm['@context']]), `https://github.com/ainsleys/glossy-XR#glossy-${k.slice(7)}`);
  }
  const plain = { ...edms[0]['@context'], glossy: 'https://github.com/ainsleys/glossy-XR#glossy-' };        // the check sees the fault it is for
  assert.ok(bareKeys(edms[0]['@graph'], [plain]).has('glossy:stage')); assert.ok(!bareKeys(edms[0]['@graph'], [plain]).has('glossy:timeLayer'));
});

test('no text of a time layer or a perspective takes the address of a recording or a withdrawn note\'s id out, at either level and in any export; a name in it stays', async () => {
  const send = async (method, at, body) => { const r = await fetch(`${base}/api/projects${at}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); assert.ok(r.ok, `${method} ${at} ${r.status}`); return r.json(); };
  const p = (await send('POST', '', { name: 'texts' })).id;
  const note = async (author) => { const fd = new FormData(); fd.append('audio', new Blob([new Uint8Array(64)], { type: 'audio/webm' }), 'c.webm'); for (const [k, v] of Object.entries({ x: 0, y: 1, z: 0, author, consent: 'true' })) fd.append(k, String(v)); return (await fetch(`${base}/api/projects/${p}/annotations`, { method: 'POST', body: fd })).json(); };
  const gone = await note('Wil Drawn'), stays = await note('Ada Quill'), said = (k) => `Ada Quill ${k} ${gone.audioUrl} ${gone.id.slice(0, 36)}`;
  const layer = await send('POST', `/${p}/time-layers`, { name: said('name'), names: { tr: said('tr'), en: `Ada Quill, ${stays.audioUrl}` }, period: { from: gone.audioUrl.slice(0, 60), to: '1960', label: `Ada ${gone.id}` } });
  const view = await send('POST', `/${p}/perspectives`, { name: said('name'), names: { tr: said('tr') }, description: said('description') });
  await send('PATCH', `/${p}/annotations/${gone.id}`, { consent: false });
  const clean = (k) => `Ada Quill ${k} (recording) (withdrawn)`;
  for (const f of FORMS.slice(1)) {
    const doc = await get(`/projects/${p}/export?${f}`), all = (await get(`/export?${f}`)).projects.find((x) => x.project.id === p), edm = await get(`/projects/${p}/export?format=edm&${f}`);
    for (const project of [doc.project, all.project]) {
      assert.deepEqual(project.timeLayers, [{ ...layer, name: clean('name'), names: { tr: clean('tr'), en: 'Ada Quill, (recording)' }, period: { from: '(recording)', to: '1960', label: 'Ada (withdrawn)' } }], f);
      assert.deepEqual(project.perspectives, [{ ...view, name: clean('name'), names: { tr: clean('tr') }, description: clean('description') }], f);
    }
    for (const file of [doc, all, edm]) { const t = JSON.stringify(file); assert.ok(!t.includes('/audio/') && !t.includes(gone.id), f); }
    assert.ok(JSON.stringify(edm).includes(clean('description')) && JSON.stringify(edm).includes(clean('tr')));
  }
  const full = (await get(`/projects/${p}/export`)).project; assert.deepEqual([full.timeLayers, full.perspectives], [[layer], [view]]);   // the full form has them as they were written
});
