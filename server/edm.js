// A project's contributions as a Europeana Data Model (EDM) record set in
// JSON-LD, alongside the native export. This is the "feed back into the asset
// metadata" shape: an institution that already describes the scanned place
// with EDM (or Dublin Core, which EDM reuses) can take these records as they
// are, and the CIDOC-CRM view is one mapping away because every statement is
// a plain triple.
//
// One record per clip, following EDM's one-to-one principle as restated in
// Europeana's "Review of EDM to support 3D" (Isaac ed., 2024, v1.2):
//
//   edm:ProvidedCHO  the contribution itself: who said it (dc:creator), when
//                    (dcterms:created), where in the place (dcterms:spatial
//                    and the scene anchor), the time it talks about
//                    (dcterms:temporal -> edm:TimeSpan), its perspectives
//                    (dc:subject -> skos:Concept), what was said
//                    (dc:description, language-tagged), what question it
//                    answers, what it replies to (edm:isRelatedTo).
//   edm:WebResource  the audio file with its technical data and paradata
//                    (dc:format, ebucore:duration, dcterms:extent, dcterms:provenance: how
//                    it was recorded, how it was transcribed), and each
//                    photograph a reviewer linked to the clip.
//   ore:Aggregation  ties them together, names the data provider, states the
//                    rights (one licence for the whole set, see GLOSSY_RIGHTS),
//                    marks the record as user-generated (edm:ugc), and points
//                    at the audio (edm:isShownBy), the photographs
//                    (edm:hasView) and the clip in the scene (edm:isShownAt).
//
// The project is a ProvidedCHO of its own (edm:type 3D) with dcterms:hasPart
// to every contribution and the scene assets as its web resources.
//
// A time layer of the project is an edm:TimeSpan and a perspective a
// skos:Concept, each at its lasting address on the server. A contribution and
// a file name their time layers under `glossy:`, because a layer says when the
// thing is shown and not what time it is about. A file names its perspectives
// there too, because EDM lists no such property on a web resource.
//
// What EDM has no place for stays under the `glossy:` namespace (the scene
// anchor, the stage, the mode, the question, a pointer to the full native
// record with pose trace and word timings). Clips whose author withdrew
// consent are left out; the project node says how many.
//
// With `form`, the name of a voice-free form, the records hold the words and not the recording: no audio web resource and no edm:isShownBy, and the
// provenance is on the contribution. Notes without samples of head and hands are said to have none. The caller passes records whose names are codes already (server/voice-free.js).

import path from 'node:path';
import { createHash } from 'node:crypto';

const GLOSSY = 'https://github.com/ainsleys/glossy-XR#glossy-';
const CONTEXT = {
  dc: 'http://purl.org/dc/elements/1.1/',
  dcterms: 'http://purl.org/dc/terms/',
  edm: 'http://www.europeana.eu/schemas/edm/',
  ore: 'http://www.openarchives.org/ore/terms/',
  skos: 'http://www.w3.org/2004/02/skos/core#',
  ebucore: 'http://www.ebu.ch/metadata/ontologies/ebucore/ebucore#',
  // JSON-LD 1.1 takes a plain term for a prefix only when its address ends in one of : / ? # [ ] @, so this one says that it is one
  glossy: { '@id': GLOSSY, '@prefix': true },
  'glossy:anchor': { '@context': { '@vocab': GLOSSY } },   // its keys (x, y, z, objectId …) stand under glossy: as well
  'edm:aggregatedCHO': { '@type': '@id' },
  'edm:isShownBy': { '@type': '@id' },
  'edm:isShownAt': { '@type': '@id' },
  'edm:hasView': { '@type': '@id' },
  'edm:isRelatedTo': { '@type': '@id' },
  'edm:rights': { '@type': '@id' },
  'dc:subject': { '@type': '@id' },
  'dcterms:temporal': { '@type': '@id' },
  'dcterms:isPartOf': { '@type': '@id' },
  'dcterms:hasPart': { '@type': '@id' },
  'glossy:replyTo': { '@type': '@id' },
  'glossy:timeLayer': { '@type': '@id' },
  'glossy:perspective': { '@type': '@id' },
  'glossy:nativeRecord': { '@type': '@id' },
};

const IMAGE = /^(png|jpe?g|webp|gif)$/i, VIDEO = /^(mp4|webm|mov)$/i;
const assetKind = (type) => (type === 'image' || IMAGE.test(type || '') ? 'IMAGE' : type === 'video' || VIDEO.test(type || '') ? 'VIDEO' : '3D');   // asset types are glb, ply, splat, image, video …
// What a file is, in words, for dc:type. A .ply can hold any of three things and only the page looks inside; and of a
// picture that was not marked as a panorama the server knows only that it is an image.
const KIND_WORDS = { gltf: '3D model', obj: '3D model', ply: '3D model, point cloud or Gaussian splat', pcd: 'point cloud', splat: 'Gaussian splat' };
const kindWord = (as) => ({ IMAGE: as.options?.mode === 'sphere' ? 'panorama' : 'image', VIDEO: as.options?.mode === 'sphere' ? 'panorama video' : 'video' }[assetKind(as.type)] || KIND_WORDS[as.type] || '3D model');
// A clip's media type from the stored file's extension, the inverse of the
// naming in audioUpload's filename in server/index.js; anything else (rows
// imported from the old JSON store, say) is application/octet-stream.
const AUDIO_TYPES = { '.webm': 'audio/webm', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4' };
const audioFormat = (audioUrl) => AUDIO_TYPES[path.extname(audioUrl || '').toLowerCase()] || 'application/octet-stream';
const isoDuration = (ms) => `PT${(ms / 1000).toFixed(3).replace(/\.?0+$/, '')}S`;   // exact for whole milliseconds
const firstWords = (text, n = 8) => { const w = text.trim().split(/\s+/); return w.slice(0, n).join(' ') + (w.length > n ? ' …' : ''); };

/** One value as itself, several as a list, none as nothing. */
const oneOrMany = (list) => (list.length > 1 ? list : list[0]);
/** A year or a date, year first (1950, 1950-06, 1950-06-30), that the calendar has. */
function isDate(s) {
  const m = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(s ?? '');
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2] ?? 1), Number(m[3] ?? 1)], at = new Date(Date.UTC(2000, mo - 1, d));
  at.setUTCFullYear(y, mo - 1, d);
  return at.getUTCMonth() === mo - 1 && at.getUTCDate() === d;
}
/** What a TimeSpan says of a period: edm:begin and edm:end for a year or a date, and a note for any other text. `label`: the period's label, when the span's name is another. */
function spanTimes(period, label) {
  const { from, to } = period || {}, notes = [label, from && !isDate(from) && `from: ${from}`, to && !isDate(to) && `to: ${to}`].filter(Boolean);
  return { ...(isDate(from) ? { 'edm:begin': from } : {}), ...(isDate(to) ? { 'edm:end': to } : {}), ...(notes.length ? { 'skos:note': oneOrMany(notes) } : {}) };
}
/** skos:prefLabel: the name, which says no language of its own, and the names by language. */
const labels = (g) => oneOrMany([...(Object.values(g.names || {}).includes(g.name) ? [] : [g.name]), ...Object.entries(g.names || {}).map(([code, name]) => ({ '@value': name, '@language': code }))]);

export function toEdm(project, annotations, { base, provider, rights, form = null, nativeQuery = '' }) {
  const pid = project.id;
  const abs = (p) => (/^https?:\/\//.test(p) ? p : base + p);
  const choOf = (id) => abs(`/api/projects/${pid}/annotations/${id}`);
  const projectCho = abs(`/api/projects/${pid}`);
  const nativeRecord = abs(`/api/projects/${pid}/export${nativeQuery}`);
  const included = annotations.filter((a) => a.consent !== false);
  const ids = new Set(included.map((a) => a.id));
  const graph = [];

  // one edm:TimeSpan per distinct period; its address is made from the period's text, so it stays when other notes come or go
  const spans = new Map();
  const spanFor = (period) => {
    if (!period || !(period.from || period.to || period.label)) return null;
    const key = JSON.stringify([period.from || '', period.to || '', period.label || '']);
    if (!spans.has(key)) {
      const node = { '@id': abs(`/api/projects/${pid}/export#timespan-${createHash('sha256').update(key).digest('hex').slice(0, 16)}`), '@type': 'edm:TimeSpan', 'skos:prefLabel': period.label || [period.from, period.to].filter(Boolean).join('–') };
      spans.set(key, Object.assign(node, spanTimes(period)));
    }
    return spans.get(key)['@id'];
  };

  // the project's time layers and perspectives, also the ones that nothing uses
  const layerAt = (id) => abs(`/api/projects/${pid}/time-layers/${id}`), perspectiveAt = (id) => abs(`/api/projects/${pid}/perspectives/${id}`);
  const layers = (project.timeLayers || []).map((l, i) => ({ '@id': layerAt(l.id), '@type': 'edm:TimeSpan', 'skos:prefLabel': labels(l), ...spanTimes(l.period, l.period?.label), 'glossy:sort': l.sort, 'glossy:position': i }));   // the order in which the project shows them, no claim about time; the position tells it also where two have one sort
  const perspectives = (project.perspectives || []).map((p, i) => ({ '@id': perspectiveAt(p.id), '@type': 'skos:Concept', 'skos:prefLabel': labels(p), ...(p.description ? { 'skos:note': p.description } : {}), 'glossy:sort': p.sort, 'glossy:position': i }));
  /** An empty list says that the thing always belongs; without a list nobody has said. A property without a value would be lost, so the first is said outright. */
  const always = (x) => ({ ...(x.timeLayers?.length === 0 ? { 'glossy:everyTimeLayer': true } : {}), ...(x.perspectives?.length === 0 ? { 'glossy:everyPerspective': true } : {}) });

  // the place: the project with its scene assets
  const assets = project.assets || [];
  graph.push({
    '@id': projectCho, '@type': 'edm:ProvidedCHO',
    ...(form ? { 'glossy:form': form } : {}),
    'dc:title': project.name,
    'dc:type': 'place with voice annotations',
    'edm:type': '3D',
    'dcterms:created': project.createdAt,
    'dcterms:modified': project.updatedAt,
    'dcterms:hasPart': included.map((a) => choOf(a.id)),
    'glossy:contributions': included.length,
    'glossy:withheldForConsent': annotations.length - included.length,
    'glossy:nativeRecord': nativeRecord,
  });
  for (const as of assets) graph.push({ '@id': abs(as.url), '@type': 'edm:WebResource', 'dc:title': as.name, 'dc:format': as.type, 'dc:type': kindWord(as), 'dcterms:created': as.createdAt, 'edm:rights': rights,
    ...(as.timeLayers?.length ? { 'glossy:timeLayer': oneOrMany(as.timeLayers.map(layerAt)) } : {}), ...(as.perspectives?.length ? { 'glossy:perspective': oneOrMany(as.perspectives.map(perspectiveAt)) } : {}), ...always(as) });
  const scene = assets.find((as) => assetKind(as.type) === '3D') || assets[0];
  graph.push({
    '@id': projectCho + '#aggregation', '@type': 'ore:Aggregation',
    'edm:aggregatedCHO': projectCho,
    'edm:dataProvider': provider, 'edm:provider': provider,
    'edm:rights': rights,
    'edm:isShownAt': abs(`/?project=${pid}`),
    ...(scene ? { 'edm:isShownBy': abs(scene.url) } : {}),
    ...(assets.length > 1 ? { 'edm:hasView': assets.filter((as) => as !== scene).map((as) => abs(as.url)) } : {}),
  });

  // one record per contribution
  for (const a of included) {
    const cho = choOf(a.id), audio = form ? null : abs(a.audioUrl);
    const tr = a.transcription || {};
    const lang = tr.language || a.language || null;
    const text = tr.unclear ? '' : (a.transcript || '');
    const photos = (a.links || []).filter((l) => l.url);
    const node = {
      '@id': cho, '@type': 'edm:ProvidedCHO',
      'dc:title': a.prompt ? `Answer to “${a.prompt}”` : text ? firstWords(text) : `Voice annotation by ${a.author}`,
      'dc:creator': a.author,
      'dcterms:created': a.createdAt,
      'dc:type': a.parent ? 'reply to a voice annotation' : a.mode === 'interview' ? 'interview answer' : 'voice annotation',
      'edm:type': form ? 'TEXT' : 'SOUND',
      'dcterms:isPartOf': projectCho,
      'dcterms:spatial': [project.name, a.anchor?.objectId ? `on ${a.anchor.objectId}` : ''].filter(Boolean).join(', '),
      'glossy:anchor': { x: a.anchor?.x, y: a.anchor?.y, z: a.anchor?.z, ...(a.anchor?.objectId ? { objectId: a.anchor.objectId } : {}), ...(a.anchor?.assetId ? { assetId: a.anchor.assetId } : {}), ...(a.anchor?.itemGone ? { itemGone: true } : {}) },
      'glossy:mode': a.mode || 'walk',
      'glossy:stage': a.stage,
      ...(a.hands ? { 'glossy:gesture': true } : {}),
      'glossy:nativeRecord': nativeRecord,
    };
    if (text) node['dc:description'] = lang ? { '@value': text, '@language': lang } : text;
    if (lang) node['dc:language'] = lang;
    if (a.prompt) node['glossy:prompt'] = a.prompt;
    const ts = spanFor(a.period);
    if (ts) node['dcterms:temporal'] = ts;                 // the time the note speaks about, as the note itself says it
    if (a.timeLayers?.length) node['glossy:timeLayer'] = oneOrMany(a.timeLayers.map(layerAt));   // where it is shown, and no claim about what it is about
    if (a.perspectives?.length) node['dc:subject'] = oneOrMany(a.perspectives.map(perspectiveAt));
    Object.assign(node, always(a));
    if (a.parent && ids.has(a.parent)) { node['edm:isRelatedTo'] = choOf(a.parent); node['glossy:replyTo'] = choOf(a.parent); }
    graph.push(node);

    const provenance = [
      form && !a.pose ? 'Recorded in Glossy XR at the scene anchor; the movement of head and hands is left out.' : `Recorded in Glossy XR ${a.poseSource === 'xr' ? 'in a headset' : 'on a desktop'} at the scene anchor; the viewpoint trace${a.hands ? ` and a hand-gesture trace of ${a.hands.frames.length} frames` : ''} ${a.hands ? 'are' : 'is'} in the native record.`,
      a.hands?.filled && (a.hands.filled.l || a.hands.filled.r) ? `${a.hands.filled.l + a.hands.filled.r} of the gesture frames were reconstructed across ${a.hands.filled.gaps} tracking gap${a.hands.filled.gaps === 1 ? '' : 's'} of up to ${a.hands.filled.maxGapMs} ms by kinematic interpolation and are flagged as such in the native record.` : '',
      tr.status === 'done' && tr.model ? `Transcribed by ${tr.model} (${tr.backend})${tr.cloud && !tr.cloud.error ? ` after the ${tr.cloud.from} transcription was rejected as ${tr.cloud.reason}` : ''}${lang ? `, language ${lang} ${tr.detected ? 'detected' : 'set by the project'}` : ''}${tr.unclear ? '; the transcript was rejected as unclear' : ''}${tr.cloud?.error ? '; a cloud transcription was attempted and failed' : ''}.` : tr.status === 'failed' ? 'Transcription failed.' : 'Not transcribed.',
    ].filter(Boolean).join(' ');
    if (form) node['dcterms:provenance'] = `${provenance} The recording is not in this file.`;
    else graph.push({
      '@id': audio, '@type': 'edm:WebResource',
      'dc:format': audioFormat(a.audioUrl),
      ...(a.durationMs ? { 'ebucore:duration': Math.round(a.durationMs), 'dcterms:extent': isoDuration(Math.round(a.durationMs)) } : {}),   // milliseconds as a number, and as an ISO 8601 duration
      'dcterms:created': a.createdAt,
      'dc:creator': a.author,
      'edm:rights': rights,
      'dcterms:provenance': provenance,
    });
    for (const l of photos) graph.push({ '@id': abs(l.url), '@type': 'edm:WebResource', 'dc:title': l.title || l.url, ...(l.kind === 'image' ? { 'dc:type': 'image' } : {}), 'edm:rights': rights });

    graph.push({
      '@id': cho + '#aggregation', '@type': 'ore:Aggregation',
      'edm:aggregatedCHO': cho,
      'edm:dataProvider': provider, 'edm:provider': provider,
      'edm:rights': rights,
      'edm:ugc': 'true',
      ...(form ? {} : { 'edm:isShownBy': audio }),
      'edm:isShownAt': abs(`/?project=${pid}&focus=${a.id}`),
      ...(photos.length ? { 'edm:hasView': photos.map((l) => abs(l.url)) } : {}),
    });
  }
  graph.push(...layers, ...spans.values(), ...perspectives);
  return { '@context': CONTEXT, '@graph': graph };
}
