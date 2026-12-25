// Glossy XR server.
//
// Same job as the 2016 index.js: accept an audio annotation with a position,
// persist it, and push it to every connected client; send the full set to a
// client when it connects. Since then:
//   - audio and models live on disk as files, metadata in SQLite (node:sqlite)
//   - a project owns one model (GLB/glTF, PLY, PCD, OBJ, splat) and its annotations
//   - every annotation carries author, timestamp, spatial anchor, stage and an
//     optional temporal reference (period), so a set can be filtered, reviewed
//     and exported without the viewer; a reply carries its parent; a clip made
//     in interview mode carries the question it answers; the author's head pose
//     over the clip is stored alongside
//   - the "lagging one behind" bug is gone: the server emits the record it just
//     saved, not the last record in the table
//   - GET /api/projects/:id/export returns one project as a JSON document

import express from 'express';
import http from 'node:http';
import { Server as SocketServer } from 'socket.io';
import multer from 'multer';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { openDb } from './db.js';
import { createTranscriber } from './transcribe.js';
import { createSpeaker, SPEECH_MAX_CHARS } from './speech.js';
import { parseNearObjects } from '../shared/name-words.js';
import { carry, isPlaced } from '../shared/transform.js';
import { applyWords } from './words.js';
import { parseMeta, StepError } from './steps.js';
import { LayerError, parseGroup, parsePeriod } from './layers.js';
import { createModelFiles, gatherGltf } from './models.js';
import { createProjectFiles } from './project-files.js';
import { unclearReason } from '../shared/text.js';
import { toEdm } from './edm.js';
import { createOriginCheck, parseOrigins } from './origin.js';
import { createVoiceFree, namesInAddresses, FORMS } from './voice-free.js';
import { checkProposals, reviewOf, statsOf, labelOf, createCutter } from './proposals.js';
import { fillGaps } from '../shared/hands-fill.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = process.env.GLOSSY_DATA || path.join(ROOT, 'data');
const AUDIO_DIR = path.join(DATA_DIR, 'audio');
const MODEL_DIR = path.join(DATA_DIR, 'models');
const PORT = Number(process.env.PORT || 3000);
const MAX_MODEL_BYTES = Number(process.env.GLOSSY_MAX_MODEL_MB || 1024) * 1024 * 1024;

for (const d of [AUDIO_DIR, MODEL_DIR]) fs.mkdirSync(d, { recursive: true });
const db = openDb(DATA_DIR);
const imported = db.importLegacyJson(path.join(DATA_DIR, 'annotations.json'));
if (imported) console.log(`imported ${imported} annotations from annotations.json`);
if (db.projects.list().length === 0) db.projects.create({ name: 'default' });

// ---- transcription -----------------------------------------------------------
// Clips are transcribed off the request path; clients get `annotation:updated`
// when the text lands. Jobs left pending by a previous run are picked up on boot.

// A clip may go to the cloud backend only when the project allows it, the
// clip still has consent, and the contributor agreed to cloud transcription
// when it was saved (cloudConsent is only ever true if the project allowed it
// then too). The transcriber asks this after the local result was rejected as
// unclear, reading both records afresh, so a change made while the clip waited
// in the queue counts.

const transcriber = createTranscriber({ log: console });
function queueTranscription(record) {
  if (!transcriber.enabled) return;
  const file = path.join(AUDIO_DIR, path.basename(record.audioUrl));
  const project = db.projects.get(record.project);
  if (!project) return;                                      // deleted, and its files are not all deleted yet
  // language: the clip's own setting, else the project's, else the backend detects
  const language = record.language || project?.language || undefined;
  const allowCloud = () => {
    const a = db.annotations.get(record.project, record.id), p = db.projects.get(record.project);
    return !!(a && a.consent && a.cloudConsent && p?.cloudFallback);
  };
  // the names of the objects that came near the head ray during the note go to Whisper as a prompt, so it spells them as the model does
  const names = (record.nearObjects || []).map((o) => o?.objectId).filter(Boolean);
  transcriber.enqueue(record.id, file, { language, allowCloud, names }, (err, result) => {
    const cur = db.annotations.get(record.project, record.id);
    if (!cur || !db.projects.get(record.project)) return;    // deleted while queued, the note or its project
    const unclear = err ? null : unclearReason(result.text);      // the model looped, or transcribed silence as a subtitle credit: keep the raw text in meta, store no transcript
    const cloud = result?.cloud ? { cloud: result.cloud } : {};      // the local text was rejected and the clip was sent to the cloud backend (with `error` if that failed)
    const updated = err
      ? db.annotations.setTranscript(record.project, record.id, { transcript: cur.transcript, status: 'failed', meta: { error: err.message } })
      : unclear
        ? db.annotations.setTranscript(record.project, record.id, { transcript: '', status: 'done', meta: { words: [], language: result.language, detected: !!result.detected, heard: result.heard || null, backend: result.backend, model: result.model, ms: result.ms, ...cloud, unclear, raw: result.text } })
        : db.annotations.setTranscript(record.project, record.id, { transcript: result.text, status: 'done', meta: { words: result.words, language: result.language, detected: !!result.detected, heard: result.heard || null, backend: result.backend, model: result.model, ms: result.ms, ...cloud } });
    // The words: a note whose transcript names an object that came within 30 degrees of the head ray may move to it
    // (server/words.js). The anchor it was saved with stays in the record. A transcript run again judges the note again
    // from that anchor.
    const moved = !err && !unclear ? applyWords(db, record.project, record.id) : null;
    if (result?.cloud) {
      const { from, reason, error } = result.cloud;
      db.events.add(record.project, 'server', [{ t: 0, at: new Date().toISOString(), kind: 'transcribe:fallback',
        data: { id: record.id, from, to: error ? transcriber.info().cloud?.backend : result.backend, reason, ...(error ? { error } : {}) } }]);
    }
    io.to(record.project).emit('annotation:updated', moved || updated);
  });
}

// ---- model types -----------------------------------------------------------

// extension -> how the client should load it
export const MODEL_TYPES = {
  '.glb': 'gltf', '.gltf': 'gltf',
  '.ply': 'ply',            // mesh, point cloud, or 3DGS; the client sniffs the header
  '.pcd': 'pcd',
  '.obj': 'obj',
  '.splat': 'splat', '.ksplat': 'splat', '.spz': 'splat', '.sog': 'splat',
  '.png': 'image', '.jpg': 'image', '.jpeg': 'image', '.webp': 'image', '.avif': 'image',   // flat plane, or 360 sphere via options.mode
  '.mp4': 'video', '.webm': 'video', '.mov': 'video',
};
const safeName = (n) => path.basename(n).replace(/[^\w.\-]+/g, '_').slice(0, 120);

// ---- validation ------------------------------------------------------------

const LANG_RE = /^[a-z]{2,3}$/;             // Whisper takes bare ISO codes (tr, en), not region tags
const MAX_POSE_SAMPLES = 6000;                  // 10 Hz for ten minutes
const MAX_HAND_FRAMES = 2400;                   // 20 Hz for two minutes
const MAX_HAND_JOINTS = 25;                     // WebXR hand joints

/** Links: up to 20 attachments, each { kind: image|document|url, asset?: project asset id, url?, title? }. */
function parseLinks(v) {
  const arr = typeof v === 'string' ? JSON.parse(v) : v;
  if (arr === null) return [];
  if (!Array.isArray(arr)) throw new Error('links must be an array');
  return arr.slice(0, 20).map((l) => {
    if (!l || typeof l !== 'object') throw new Error('each link must be an object');
    const s = (k, n) => (l[k] === undefined || l[k] === null ? undefined : String(l[k]).trim().slice(0, n) || undefined);
    const out = { kind: ['image', 'document', 'url'].includes(l.kind) ? l.kind : 'url', asset: s('asset', 80), url: s('url', 2000), title: s('title', 200) };
    if (!out.asset && !out.url) throw new Error('a link needs an asset id or a url');
    return out;
  });
}

/** Head pose over the clip: [{t, p:[x,y,z], q:[x,y,z,w]}], t in ms from the start of recording. */
function parsePose(v) {
  if (v === undefined || v === null || v === '') return [];
  const arr = typeof v === 'string' ? JSON.parse(v) : v;
  if (!Array.isArray(arr)) throw new Error('pose must be an array');
  const r3 = (n) => Math.round(Number(n) * 1000) / 1000, r4 = (n) => Math.round(Number(n) * 10000) / 10000;
  return arr.slice(0, MAX_POSE_SAMPLES).map((s) => {
    if (!s || !Array.isArray(s.p) || s.p.length !== 3 || !Array.isArray(s.q) || s.q.length !== 4) throw new Error('pose sample must have p[3] and q[4]');
    const out = { t: Math.max(0, Math.round(Number(s.t) || 0)), p: s.p.map(r3), q: s.q.map(r4) };
    if ([...out.p, ...out.q].some((n) => !Number.isFinite(n))) throw new Error('pose values must be numbers');
    return out;
  });
}

// hands: { joints: [name…], rate, frames: [{ t, l: [x,y,z × joints] | null, r: … | null }] } in scene metres
function parseHands(v) {
  if (v === undefined || v === null || v === '') return null;
  const h = typeof v === 'string' ? JSON.parse(v) : v;
  if (!h || !Array.isArray(h.joints) || !Array.isArray(h.frames)) throw new Error('hands must have joints[] and frames[]');
  const joints = h.joints.slice(0, MAX_HAND_JOINTS).map((j) => String(j).slice(0, 40));
  const n = joints.length * 3;
  const r3 = (x) => Math.round(Number(x) * 1000) / 1000;
  const hand = (a) => {
    if (a === null || a === undefined) return null;
    if (!Array.isArray(a) || a.length !== n) throw new Error(`a hand needs ${n} numbers or null`);
    const out = a.map(r3);
    if (out.some((x) => !Number.isFinite(x))) throw new Error('hand values must be numbers');
    return out;
  };
  const frames = h.frames.slice(0, MAX_HAND_FRAMES).map((f) => ({ t: Math.max(0, Math.round(Number(f.t) || 0)), l: hand(f.l), r: hand(f.r) }));
  if (!frames.some((f) => f.l || f.r)) return null;
  // short tracking gaps are reconstructed here, once, and every reconstructed frame is flagged (shared/hands-fill.js)
  return fillGaps({ joints, rate: Math.min(120, Math.max(1, Math.round(Number(h.rate) || 20))), frames });
}

// levels: { mean, peak, floor } over the clip's voiced part, from the client's level meter (0 to 1); floor is null where the
// client does not follow the room's level. null when the client sent none (no meter ran, no frame reached the pause
// level, or an older client). It throws on a malformed value; validateAnnotation then stores null and keeps the note.
function parseLevels(v) {
  if (v === undefined || v === null || v === '') return null;
  const o = typeof v === 'string' ? JSON.parse(v) : v;
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error('levels must be an object');
  const r3 = (x) => { const n = Number(x); if (x === null || x === '' || !Number.isFinite(n) || n < 0 || n > 1) throw new Error('levels must be numbers from 0 to 1'); return Math.round(n * 1000) / 1000; };
  return { mean: r3(o.mean), peak: r3(o.peak), floor: o.floor === null || o.floor === undefined ? null : r3(o.floor) };
}

/** The length of a clip as whole milliseconds; null when none was sent that makes sense. */
const wholeMs = (v) => { const ms = typeof v === 'string' ? Math.round(Number(v)) : 0; return Number.isSafeInteger(ms) && ms > 0 ? ms : null; };
/**
 * A note's stage: a free label (draft, review), `default` when it is empty. It was called `layer` before, and a request may
 * still say that. undefined when a change has neither; one that says two different things is refused.
 */
function stageOf(body) {
  const [stage, layer] = [body?.stage, body?.layer].map((v) => (v === undefined ? undefined : String(v ?? '').trim().slice(0, 120) || 'default'));
  if (stage !== undefined && layer !== undefined && stage !== layer) throw new Error('stage and layer are two names of one field: send one of them');
  return stage ?? layer;
}

/** The stage of a note that arrives. A recording is not lost for a label: what cannot be read counts as empty, and of two different words `stage` is taken. `say` is told about both. */
function stageOfNew(body, say) {
  const [stage, layer] = ['stage', 'layer'].map((k) => {
    if (body[k] !== undefined && typeof body[k] !== 'string') say(`${k}: it is no text`);
    return typeof body[k] === 'string' ? body[k].trim().slice(0, 120) : '';
  });
  if (stage && layer && stage !== layer) say(`stage and layer differ: ${JSON.stringify(stage)} is taken, ${JSON.stringify(layer)} is not`);
  return stage || layer || 'default';
}

function validateAnnotation(body, projectId) {
  const errors = [];
  const num = (v) => (v === undefined || v === null || v === '' ? NaN : Number(v));
  const x = num(body.x), y = num(body.y), z = num(body.z);
  if ([x, y, z].some(Number.isNaN)) errors.push('anchor x/y/z must be numbers');
  const author = String(body.author || '').trim().slice(0, 120);
  if (!author) errors.push('author is required');
  const say = (why) => console.warn(`annotation in project ${projectId}: ${why}`);   // a part that cannot be used is left out and told here: it must not cost the recording
  const stage = stageOfNew(body, say);
  const objectId = body.objectId ? String(body.objectId).slice(0, 200) : undefined;
  const onAsset = (id) => (typeof id === 'string' && id && db.assets.getKept(projectId, id) ? id : null);   // the asset a point lies on, when the project has it; also a removed one, which may come back with its notes
  const assetId = onAsset(body.assetId);
  const consent = body.consent === 'true' || body.consent === true;
  if (!consent) errors.push('consent must be true');
  const cloudConsent = body.cloudConsent === 'true' || body.cloudConsent === true;
  // replies are one level deep: a reply to a reply attaches to the original
  let parent = body.parent ? String(body.parent).slice(0, 80) : null;
  if (parent) {
    const p = db.annotations.get(projectId, parent);
    if (!p) { say(`parent: there is no note ${JSON.stringify(parent)}, and the reply is saved as a note of its own`); parent = null; }   // erased while the reply was made
    else if (p.parent) parent = p.parent;
  }
  let period = null, pose = [];
  try { period = parsePeriod(body.period) ?? null; } catch { say('period: it cannot be read, and the note is saved without one'); }
  try { pose = parsePose(body.pose); } catch { say('pose: it cannot be read, and the note is saved without one'); }
  let hands = null;
  try { hands = parseHands(body.hands); } catch { say('hands: they cannot be read, and the note is saved without them'); }
  let levels = null;
  try { levels = parseLevels(body.levels); } catch (e) { console.warn(`annotation in project ${projectId}: levels ignored (${e.message})`); }   // a measurement, not the note: a bad value must not cost the recording
  // how a head note's object was chosen (cone: by the cone around the head ray), its size and whether it is background
  const anchorBy = objectId && body.anchorBy === 'cone' ? 'cone' : null;
  const size = Number(body.objectSize), objectSize = objectId && Number.isFinite(size) && size > 0 && size < 1e4 ? Math.round(size * 1000) / 1000 : null;
  const objectBackground = !!objectId && (body.objectBackground === 'true' || body.objectBackground === true);
  let nearObjects = [];
  // objects that came within 30 degrees of the head ray (headAim in client/src/playback.js), checked one by one
  try { nearObjects = parseNearObjects(body.nearObjects).map(({ assetId: a, ...o }) => (onAsset(a) ? { ...o, assetId: a } : o)); } catch (e) { console.warn(`annotation in project ${projectId}: nearObjects ignored (${e.message})`); }
  // The transform each named asset had when the points were measured, as the client drew it. The asset may be stored
  // elsewhere by now: it moved while the clip was made or uploaded. Each point is carried to where its asset is stored.
  let at = { x, y, z };
  try {
    const measured = body.assetTransforms ? JSON.parse(body.assetTransforms) : {};
    const place = (id, p) => (id && Object.hasOwn(measured, id) ? { ...p, ...carry(p, sanitizeTransform(measured[id]), db.assets.getKept(projectId, id).transform) } : p);
    if (!errors.length) { at = place(assetId, at); nearObjects = nearObjects.map((o) => place(o.assetId, o)); }
  } catch (e) { console.warn(`annotation in project ${projectId}: assetTransforms ignored (${e.message})`); }   // the points then stay as sent
  const prompt = body.prompt ? String(body.prompt).trim().slice(0, 500) : null;
  const mode = body.mode === 'interview' ? 'interview' : 'walk';
  const language = body.language && LANG_RE.test(String(body.language)) ? String(body.language) : null;
  const poseSource = body.poseSource === 'xr' ? 'xr' : 'desktop';
  const [timeLayers, perspectives] = [db.timeLayers, db.perspectives].map((g) => g.arriving(projectId, body[g.field], (why) => console.warn(`annotation in project ${projectId}: ${g.field}: ${why}`)));
  return { errors, ...at, author, timeLayers, perspectives, stage, objectId, consent, cloudConsent, parent, period, pose, poseSource, hands, levels, nearObjects, anchorBy, objectSize, objectBackground, assetId, prompt, mode, language };
}

// ---- http ------------------------------------------------------------------

const app = express();
const server = http.createServer(app);
// Idle keep-alive sockets are closed after 65 s rather than Node's 5 s, so a
// client that reuses a connection a few seconds after its last request (the
// Playwright request context, a browser between polls) does not hit a socket
// the server has just closed and see ECONNRESET.
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;

// Requests from other websites are refused before anything is read or stored (server/origin.js).
const { origins: named, bad: badOrigins } = parseOrigins(process.env.GLOSSY_ORIGINS);
for (const o of badOrigins) console.warn(`GLOSSY_ORIGINS: ${JSON.stringify(o)} is ignored; an origin looks like https://glossy.example.org`);
const originCheck = createOriginCheck({ named });
// A caller can still choose the words inside a host name, so a name in this log line is the caller's text and not the server's.
const refusedBefore = new Set(), REFUSALS_LOGGED = 50;
function refusal(req) {
  const why = originCheck.refusal(req);
  if (!why) return null;
  if (refusedBefore.size < REFUSALS_LOGGED && !refusedBefore.has(why)) {   // each reason once, so a page that asks again and again does not fill the log
    refusedBefore.add(why);
    console.warn(`refused a request: ${JSON.stringify(why)}. If the page is meant to be reached that way, name its origin in GLOSSY_ORIGINS.`);
    if (refusedBefore.size === REFUSALS_LOGGED) console.warn(`refused requests: ${REFUSALS_LOGGED} different reasons are logged; further ones are not logged until the server starts again. The answer to a refused request still says why.`);
  }
  return `${why}; the server's GLOSSY_ORIGINS setting can name it`;
}
const io = new SocketServer(server, {
  cors: { origin: (origin, cb) => cb(null, originCheck.known(origin)) },
  maxHttpBufferSize: 1e6,
});
// Every request of the live connection is judged here: the first one, each later one of a session, and the change to a
// WebSocket. The cross-origin header alone would not refuse them, and the library's allowRequest sees only the first.
// The library also answers polling as a script when the query has `j`, for browsers without cross-origin requests. It has
// no option against that, and a script element of any website could read the answer, often with no header that says
// where it is. So `j` is refused, in the query as the library parsed it, whatever its spelling.
io.engine.use((req, res, next) => {
  const why = req._query.j !== undefined ? 'the live connection is not answered as a script' : refusal(req);
  if (!why) next();
  else if (res instanceof http.ServerResponse) res.writeHead(403, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: why }));
  else next(new Error(why));                                         // a WebSocket: the library answers 400 and closes
});
app.use((req, res, next) => { const why = refusal(req); if (why) res.status(403).json({ error: why }); else next(); });

const modelFiles = createModelFiles({ dir: MODEL_DIR, assets: db.assets });
const projectFiles = createProjectFiles({ dataDir: DATA_DIR, projects: db.projects, modelFiles });
const unlessHeldBack = (held) => (req, res, next) => {
  let at; try { at = decodeURIComponent(req.path); } catch { return next(); }   // express.static answers a malformed address
  if (held(at)) return res.status(404).end();
  next();
};
app.use('/audio', unlessHeldBack((at) => projectFiles.heldBack('audio', at)));
app.use('/audio', express.static(AUDIO_DIR, { maxAge: '1h' }));
app.use('/models', unlessHeldBack((at) => modelFiles.heldBack(at) || projectFiles.heldBack('models', at)));
// max-age 0: a re-uploaded file keeps its name, so browsers must revalidate (the ETag changes) instead of showing yesterday's model for a day
app.use('/models', express.static(MODEL_DIR, { maxAge: 0, setHeaders: (res, p) => {
  if (p.endsWith('.gltf')) res.setHeader('Content-Type', 'model/gltf+json');
  if (p.endsWith('.glb')) res.setHeader('Content-Type', 'model/gltf-binary');
} }));
app.post('/api/projects/:id/proposals', express.json({ limit: '8mb' }));   // a proposals file holds a time for every word of a session
app.use(express.json({ limit: '1mb' }));   // event batches from the session log can pass the 100 kB default

const audioUpload = multer({
  storage: multer.diskStorage({
    destination: AUDIO_DIR,
    filename: (_req, file, cb) => {
      // audioFormat in server/edm.js maps these extensions back to media types for the EDM export
      const ext = file.mimetype.includes('ogg') ? 'ogg' : file.mimetype.includes('mp4') ? 'm4a' : 'webm';
      cb(null, `${randomUUID()}.${ext}`);
    },
  }),
  limits: { fileSize: 25 * 1024 * 1024, fieldSize: 8 * 1024 * 1024 },   // fieldSize: the pose and hand traces ride along as JSON fields
  // Browsers send audio/webm or audio/ogg; some clients label the same bytes
  // video/webm or application/octet-stream, so accept those containers too.
  fileFilter: (_req, file, cb) => cb(null,
    file.mimetype.startsWith('audio/')
    || ['video/webm', 'video/ogg', 'application/ogg', 'application/octet-stream'].includes(file.mimetype)),
});

const modelUpload = multer({
  storage: multer.diskStorage({
    // A folder for each upload, so that two uploads with one file name do not share a file. The names inside stay as they
    // were, because a model names its sidecars by them.
    destination: (req, _file, cb) => {
      if (!db.projects.get(req.params.id)) return cb(new Error('project not found'));   // deleted since the upload began: its folder is not made again
      req.uploadId ||= randomUUID().slice(0, 8);
      const dir = path.join(MODEL_DIR, req.params.id, req.uploadId);
      fs.mkdirSync(dir, { recursive: true });
      cb(null, dir);
    },
    filename: (_req, file, cb) => cb(null, safeName(file.originalname)),
  }),
  limits: { fileSize: MAX_MODEL_BYTES },
  fileFilter: (_req, file, cb) => cb(null, path.extname(file.originalname).toLowerCase() in MODEL_TYPES
    || /\.(bin|png|jpe?g|webp|ktx2|mtl)$/i.test(file.originalname)),   // glTF sidecars
});

const projectOr404 = (req, res, next) => {
  req.project = db.projects.get(req.params.id);
  if (!req.project) return res.status(404).json({ error: 'project not found' });
  next();
};
// For the routes that receive a body in pieces: the project may have been deleted while it came. The sound that was stored
// meanwhile is deleted again. Between this check and the end of the route nothing may wait before the row is written.
const stillThere = async (req, res, next) => {
  if (db.projects.get(req.params.id)) return next();
  if (req.file) await fsp.rm(req.file.path, { force: true }).catch((e) => console.warn(`audio: ${req.file.filename} is not deleted (${e.message})`));
  res.status(404).json({ error: 'project not found' });
};

// `?voice=0` asks for the voice-free form, `?voice=0&movement=0` for the one that also has no movement of a body
// (server/voice-free.js). An address without that form refuses, so that nobody takes a fuller form for it.
const VOICE_FREE_AT = /^\/(export|projects\/[^/]+\/(export|events|sessions|chat|steps|steps\.jsonl|traces(\/[^/]+)?|proposals\/labels))\/?$/i;
const TRACES_AT = /\/traces(\/|$)/i;                                            // nothing but movement
app.use('/api', (req, res, next) => {
  const { voice, movement } = req.query, no = (error) => res.status(400).json({ error });
  const near = Object.keys(req.query).find((k) => !['voice', 'movement'].includes(k) && ['voice', 'movement'].includes(k.toLowerCase().replace(/[^a-z]/g, '')));
  if (near) return no(`${near} is not understood: write voice=0 or voice=0&movement=0`);   // else the full form would go out without a word
  if (voice === undefined && movement === undefined) return next();
  if (movement !== undefined && movement !== '0') return no('movement must be 0, for the form without the movement of head and hands, or be left out');
  if (voice === undefined) return no('movement=0 needs voice=0 beside it: there is no form with the voice and without the movement');
  if (voice !== '0') return no('voice must be 0, for the form without the voice, or be left out');
  if (req.method !== 'GET' || !VOICE_FREE_AT.test(req.path)) return no('this address has no voice-free form');
  if (movement === '0' && TRACES_AT.test(req.path)) return no('a trace is the movement of a body: there is no form without it');
  next();
});
/** The form a request asks for, and the query that asks for it; null when it asks for all. */
const formOf = (req) => (req.query.voice !== '0' ? null : req.query.movement === '0' ? { name: FORMS.movement, query: '?voice=0&movement=0' } : { name: FORMS.voice, query: '?voice=0' });
/** The voice-free form for one project or for several in one file; null when the request does not ask for it. */
function voiceFreeOf(req, ...projectIds) {
  if (!formOf(req)) return null;
  const notes = projectIds.flatMap((id) => db.annotations.list(id));
  const reviewers = projectIds.flatMap((id) => db.proposals.list(id).flatMap((p) => [p.blindReview?.by, p.review?.by]));
  const inAddresses = projectIds.flatMap((id) => namesInAddresses(db.events.sessions(id)));
  const recordings = [...notes.map((n) => n.audioUrl), ...projectIds.flatMap((id) => [...db.chat.list(id, { limit: -1 }).map((m) => m.audioUrl), ...db.proposals.files(id).flatMap((f) => [f.audio].flat().map((a) => a.file))])];
  return createVoiceFree({ notes, recordings, steps: projectIds.flatMap((id) => db.steps.list(id).steps), erased: projectIds.flatMap((id) => db.events.erasedNotes(id)), others: [...reviewers, ...inAddresses], assets: projectIds.flatMap((id) => db.assets.all(id)), pastTies: projectIds.flatMap((id) => db.assets.pastTies(id)), sessionOf: (n) => db.events.sessionOfNote(n.project, n.id), still: req.query.movement === '0' });
}
/** What a voice-free file says at its head: the first keys of a JSON file, the first line of JSON lines. */
const voiceFreeHead = (req, what, projectId) => ({ form: formOf(req).name, schema: `glossy-xr/${what}/${formOf(req).name}/${['project', 'all'].includes(what) ? '0.2' : '0.1'}`, exportedAt: new Date().toISOString(), ...(projectId ? { project: projectId } : {}) });
const jsonLines = (list) => list.map((l) => JSON.stringify(l) + '\n').join('');

/** After a wait: whether the project was deleted meanwhile. The answer is then 404, given here, and whatever was read before the wait is not sent. */
const goneMeanwhile = (req, res) => !db.projects.get(req.params.id) && !!res.status(404).json({ error: 'project not found' });

app.get('/api/health', (_req, res) => res.json({ ok: true, projects: db.projects.list().length, transcription: transcriber.info() }));
app.get('/api/model-types', (_req, res) => res.json(MODEL_TYPES));

// projects
app.get('/api/projects', (_req, res) => res.json(db.projects.list()));
app.post('/api/projects', (req, res) => {
  const name = String(req.body?.name || '').trim().slice(0, 120);
  if (!name) return res.status(400).json({ error: 'name is required' });
  const p = db.projects.create({ name, transform: req.body?.transform || {} });
  io.emit('project:created', p);
  res.status(201).json(p);
});
app.get('/api/projects/:id', projectOr404, (req, res) => res.json(req.project));
app.patch('/api/projects/:id', projectOr404, (req, res) => {
  const name = req.body?.name !== undefined ? String(req.body.name).trim().slice(0, 120) : undefined;
  const transform = req.body?.transform !== undefined ? sanitizeTransform(req.body.transform) : undefined;
  let language, script, cloudFallback, uiLanguage;
  if (req.body?.uiLanguage !== undefined) {                      // the page's interface language; separate from transcription
    if (!['en', 'tr'].includes(req.body.uiLanguage)) return res.status(400).json({ error: 'uiLanguage must be en or tr' });
    uiLanguage = req.body.uiLanguage;
  }
  if (req.body?.cloudFallback !== undefined) {
    if (typeof req.body.cloudFallback !== 'boolean') return res.status(400).json({ error: 'cloudFallback must be true or false' });
    cloudFallback = req.body.cloudFallback;
  }
  if (req.body?.language !== undefined) {
    language = req.body.language ? String(req.body.language) : null;
    if (language && !LANG_RE.test(language)) return res.status(400).json({ error: 'language must be an ISO code such as en or tr' });
  }
  if (req.body?.script !== undefined) {
    script = req.body.script ? sanitizeScript(req.body.script) : null;
    if (script === false) return res.status(400).json({ error: 'script must be { questions: [{ text }] }' });
  }
  const p = db.projects.update(req.params.id, { name, transform, language, script, cloudFallback, uiLanguage });
  io.emit('project:updated', p);
  res.json(p);
});

// Interview script: an ordered list of questions the client asks before each
// clip. Each question keeps `text` and an optional `id`; extra keys (e.g.
// translations) are kept as given.
function sanitizeScript(sc) {
  if (!sc || typeof sc !== 'object' || !Array.isArray(sc.questions)) return false;
  const questions = sc.questions.slice(0, 200).map((q, i) => {
    const o = typeof q === 'string' ? { text: q } : q;
    if (!o || typeof o !== 'object' || !o.text) return null;
    return { ...o, id: String(o.id || `q${i + 1}`).slice(0, 40), text: String(o.text).trim().slice(0, 500) };
  }).filter(Boolean);
  return { ...sc, questions };
}
app.delete('/api/projects/:id', projectOr404, async (req, res) => {
  db.projects.markDeleted(req.params.id);                          // first, so that nothing new is stored while the files go
  io.emit('project:deleted', { id: req.params.id });
  if (await projectFiles.finish([req.params.id])) return res.status(204).end();
  res.status(500).json({ error: 'the project is deleted, but not yet all of its files: the server tries again within the hour' });
});

// assets: a project holds any number (meshes, clouds, splats, images, video), each with its own transform
// upload: field "model" (the main file) plus optional sidecar files in "files" and an optional "transform" (JSON text)
app.post('/api/projects/:id/assets', projectOr404, modelUpload.fields([{ name: 'model', maxCount: 1 }, { name: 'files', maxCount: 50 }]), stillThere, (req, res) => {
  const main = req.files?.model?.[0];
  const refuse = (error) => {                                      // a refused upload leaves no file
    if (req.uploadId) modelFiles.dropUpload(req.params.id, req.uploadId);
    res.status(400).json({ error });
  };
  if (!main) return refuse('file is required (' + Object.keys(MODEL_TYPES).join(' ') + ')');
  const type = MODEL_TYPES[path.extname(main.originalname).toLowerCase()];
  if (!type) return refuse('unsupported asset type');
  const options = {};
  if (type === 'image' && req.body?.mode) options.mode = req.body.mode === 'sphere' ? 'sphere' : 'plane';
  let transform = {};                                              // without the field, the page that shows the asset first places it
  if (req.body?.transform !== undefined) {
    try { transform = JSON.parse(req.body.transform); } catch { transform = null; }
    if (!transform || typeof transform !== 'object' || Array.isArray(transform)) return refuse('transform must be a JSON object such as {"x":1,"y":0,"z":-2}');
    transform = sanitizeTransform(transform);
  }
  let meta;
  let lists, noteId;
  try { meta = parseMeta(req.body?.step); lists = listsOf(req); noteId = noteIdOf(req); } catch (e) { return refuse(e.message); }
  const name = (typeof req.body?.name === 'string' && req.body.name.trim().slice(0, 120)) || main.originalname;
  const sent = [main, ...(req.files?.files || [])], names = sent.map((f) => f.filename);
  const twice = names.find((n, i) => names.findIndex((m) => m.toLowerCase() === n.toLowerCase()) !== i);   // the second took the place of the first
  if (twice) return refuse(`two files of this upload are called ${twice}: they are stored side by side, so each needs a name of its own`);
  let files;                                                       // of a .gltf: how many files it names, and which of them were not sent
  if (/\.gltf$/i.test(main.filename)) {
    const text = fs.readFileSync(main.path, 'utf8'), g = gatherGltf(text, names, safeName);
    if (g?.clash) return refuse(`the model names two files called ${g.clash} in different folders: they are stored side by side, so each needs a name of its own`);
    if (g && g.text !== text) fs.writeFileSync(main.path, g.text);
    files = g?.files;
  }
  // Sidecars are stored flat next to the model, so point MTL texture references
  // at bare file names (archives often use textures/foo.png).
  for (const f of sent) {
    if (!/\.mtl$/i.test(f.filename)) continue;
    const mtl = fs.readFileSync(f.path, 'utf8').replace(/^(\s*map_\w+|\s*bump|\s*disp|\s*decal|\s*refl)(\s+(?:-\S+\s+\S+\s+)*)(.*?)$/gm,
      (_m, key, opts, file) => `${key}${opts || ' '}${safeName(file.trim().split(/[\\/]/).pop())}`);
    fs.writeFileSync(f.path, mtl);
  }
  const { asset, step } = db.steps.add(req.params.id, { url: `/models/${req.params.id}/${req.uploadId}/${main.filename}`, type, name, transform, options, ...lists, noteId }, meta);
  sendChange(req.params.id, step);
  res.status(201).json({ ...asset, step: brief(step), ...(files ? { files } : {}) });
});
app.get('/api/projects/:id/assets', projectOr404, (req, res) => res.json(db.assets.list(req.params.id)));
app.patch('/api/projects/:id/assets/:aid', projectOr404, (req, res) => {
  const meta = parseMeta(req.body?.step), patch = {};
  if (req.body?.name !== undefined) patch.name = String(req.body.name).trim().slice(0, 120);
  if (req.body?.transform !== undefined) {
    const placed = isPlaced(db.assets.get(req.params.id, req.params.aid)?.transform);
    if (!placed || req.body.ifUnplaced !== true) patch.transform = sanitizeTransform(req.body.transform);   // ifUnplaced: a page's first fit, which must not undo a place given meanwhile
    if (placed && patch.transform && !isPlaced(patch.transform)) return res.status(400).json({ error: 'transform must have at least one of its keys: this asset is placed, and its notes are placed by it' });
  }
  if (req.body?.options !== undefined && typeof req.body.options === 'object') patch.options = req.body.options;
  if (req.body?.visible !== undefined) patch.visible = !!req.body.visible;
  Object.assign(patch, listsOf(req));
  if (req.body?.noteId !== undefined) patch.noteId = noteIdOf(req);
  if (req.body?.sort !== undefined) patch.sort = Number(req.body.sort) || 0;
  if (req.body?.ifUnplaced === true && !Object.keys(patch).length) {     // nothing to change, so nobody is told and no step is written
    const cur = db.assets.get(req.params.id, req.params.aid);
    return cur ? res.json({ ...cur, step: null }) : res.status(404).json({ error: 'asset not found' });
  }
  const done = db.steps.change(req.params.id, req.params.aid, patch, meta);
  if (!done) return res.status(404).json({ error: 'asset not found' });
  sendChange(req.params.id, done.step, done.moved);
  res.json({ ...done.asset, step: brief(done.step) });
});
app.delete('/api/projects/:id/assets/:aid', projectOr404, async (req, res) => {
  const purge = req.query.purge === '1';                           // for good, with its file; else it is kept, so that the removal can be taken back
  const done = db.steps.remove(req.params.id, req.params.aid, parseMeta(req.body?.step), { purge });
  if (!done) return res.status(404).json({ error: 'asset not found' });
  sendChange(req.params.id, done.step, db.annotations.onAsset(req.params.id, req.params.aid));   // the notes stay, now marked with anchor.itemGone
  if (purge) await modelFiles.finish([done.asset]);
  res.json({ step: brief(done.step) });
});
/** What was removed is kept for a day (server/steps.js), and a deletion may be unfinished. Looked at now, and then every hour. */
async function clearOld() {
  try { db.steps.clearOld(); } catch (e) { console.warn(`models: ${e.message}`); }
  await projectFiles.finish();
  await modelFiles.finish();                                       // also what an earlier run, or a server that was stopped, did not finish
}
clearOld();
setInterval(clearOld, 60 * 60 * 1000).unref();
const brief = (step) => step && { n: step.n, at: step.at };
/**
 * Tell the pages about a change: the project, with the step's number and item for the page that reports when it drew it;
 * then the notes that moved, came or went, because a page reads a note's place against the transform it last heard; then
 * the step itself.
 */
function sendChange(projectId, step, notes = []) {
  io.emit('project:updated', db.projects.get(projectId), step ? { n: step.n, item: step.item, hides: !!step.before?.visible && step.after?.visible === false } : undefined);
  for (const id of notes) io.to(projectId).emit('annotation:updated', db.annotations.get(projectId, id));
  if (step) io.to(projectId).emit('step', step);
}

// steps (server/steps.js): what happened to the room, in order, with a program's own steps between them
app.get('/api/projects/:id/steps', projectOr404, (req, res) => {
  const given = req.query.after ?? '0', after = Number(given);
  if (typeof given !== 'string' || !/^\d{1,15}$/.test(given)) return res.status(400).json({ error: 'after must be the number of a step' });
  const { steps, last } = db.steps.list(req.params.id, after), vf = voiceFreeOf(req, req.params.id);
  res.json(vf ? { ...voiceFreeHead(req, 'steps', req.params.id), steps: steps.map(vf.step), last } : { steps, last });
});
app.post('/api/projects/:id/steps', projectOr404, async (req, res) => {
  const { step, cleared } = db.steps.post(req.params.id, req.body);
  io.to(req.params.id).emit('step', step);                         // before the files are deleted: the messages keep the order of the numbers
  await modelFiles.finish(cleared);
  res.status(201).json(brief(step));
});
app.post('/api/projects/:id/steps/header', projectOr404, (req, res) => res.status(201).json(db.steps.header(req.params.id, req.body)));
app.post('/api/projects/:id/steps/undo', projectOr404, (req, res) => {
  const { step, notes } = db.steps.undo(req.params.id, req.body ?? {});
  sendChange(req.params.id, step, notes);
  res.status(201).json(step);
});
app.post('/api/projects/:id/steps/:n/drawn', projectOr404, (req, res) => {   // from a page: when it first drew this change
  const t = db.steps.drawn(req.params.id, Number(req.params.n), req.body);
  if (t === undefined) return res.status(404).json({ error: 'no such change' });
  res.json({ t });
});
app.get('/api/projects/:id/steps.jsonl', projectOr404, (req, res) => {
  const lines = db.steps.session(req.params.id, req.query.session ? String(req.query.session) : undefined);
  if (!lines) return res.status(404).json({ error: req.query.session ? 'no header names this session' : 'no header was posted' });
  // The first line is the session's header. `form` is the server's word: one that a program put into a header is not given out as if it were.
  const vf = voiceFreeOf(req, req.params.id), own = ({ form, ...h }) => (form === undefined ? h : { ...h, form_as_sent: form });
  res.type('application/x-ndjson').send(jsonLines(lines.map(({ header, line }, i) => (!header ? (vf ? vf.step(line) : line) : vf ? { ...(i ? {} : { form: formOf(req).name }), ...vf.header(line) } : own(line)))));
});

/** The note that an asset is tied to, as a request says it, checked: undefined when nothing was sent, null for none. A form has only texts, so there an empty one and `null` are none. */
function noteIdOf(req) {
  const sent = req.body?.noteId, v = req.is('multipart/form-data') && ['', 'null'].includes(sent) ? null : sent;
  if (v === undefined || v === null) return v;
  if (typeof v !== 'string' || !db.annotations.get(req.params.id, v)) throw new LayerError('noteId must be the id of a note of this project, or null');
  return v;
}
// time layers and perspectives (server/layers.js). The address of a single one is lasting: the EDM file names it by that.
function groupRoutes(at, groups) {
  const key = groups.field;
  const tell = (projectId) => io.to(projectId).emit(`${key}:updated`, { project: projectId, [key]: groups.list(projectId) });   // the whole list, in its order
  const missing = (res) => res.status(404).json({ error: `${groups.word} not found` });
  app.get(at, projectOr404, (req, res) => res.json(groups.list(req.params.id)));
  app.post(at, projectOr404, (req, res) => {
    const g = groups.create(req.params.id, parseGroup(key, req.body, { whole: true }));
    tell(req.params.id);
    res.status(201).json(g);
  });
  app.get(`${at}/:gid`, projectOr404, (req, res) => { const g = groups.get(req.params.id, req.params.gid); if (g) res.json(g); else missing(res); });
  app.patch(`${at}/:gid`, projectOr404, (req, res) => {
    const g = groups.update(req.params.id, req.params.gid, parseGroup(key, req.body));
    if (!g) return missing(res);
    tell(req.params.id);
    res.json(g);
  });
  app.delete(`${at}/:gid`, projectOr404, (req, res) => {
    const done = groups.remove(req.params.id, req.params.gid);
    if (!done) return missing(res);
    if (!done.deleted) return res.status(409).json({ error: `this ${groups.word} is in use: take it off the notes and assets that belong to it first (removedAssets are out of the room and kept for a while)`, ...done.uses });
    tell(req.params.id);
    res.status(204).end();
  });
}
/** The lists of time layers and perspectives that a request sent for a note or an asset, checked. A list that was not sent has no key. */
const listsOf = (req) => Object.fromEntries([db.timeLayers, db.perspectives].map((g) => [g.field, g.asked(req.params.id, req.body?.[g.field])]).filter(([, ids]) => ids !== undefined));
groupRoutes('/api/projects/:id/time-layers', db.timeLayers);
groupRoutes('/api/projects/:id/perspectives', db.perspectives);

function sanitizeTransform(t) {
  if (!t || typeof t !== 'object' || Object.keys(t).length === 0) return {};   // {} means "not set yet": client auto-fits on first load
  const n = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
  return {
    scale: n(t.scale, 1) || 1,
    rotX: n(t.rotX), rotY: n(t.rotY), rotZ: n(t.rotZ),
    x: n(t.x), y: n(t.y), z: n(t.z),
    pointSize: n(t.pointSize, 0.01) || 0.01,
  };
}

// annotations (scoped to a project)
app.get('/api/projects/:id/annotations', projectOr404, (req, res) => res.json(db.annotations.list(req.params.id)));

app.post('/api/projects/:id/annotations', projectOr404, audioUpload.single('audio'), stillThere, async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'audio file is required' });
  const v = validateAnnotation(req.body, req.params.id);
  if (v.errors.length) {
    await fsp.unlink(req.file.path).catch(() => {});
    return res.status(400).json({ error: v.errors.join('; ') });
  }
  const record = db.annotations.create(req.params.id, {
    id: path.parse(req.file.filename).name,
    author: v.author, x: v.x, y: v.y, z: v.z, objectId: v.objectId, stage: v.stage,
    audioUrl: `/audio/${req.file.filename}`, durationMs: wholeMs(req.body.durationMs), consent: true,
    cloudConsent: v.cloudConsent && req.project.cloudFallback === true,   // a project switched on later never applies to this clip
    transcriptStatus: transcriber.enabled ? 'pending' : 'skipped',
    parent: v.parent, period: v.period, pose: v.pose, poseSource: v.poseSource, hands: v.hands, levels: v.levels, nearObjects: v.nearObjects, anchorBy: v.anchorBy, objectSize: v.objectSize, objectBackground: v.objectBackground, assetId: v.assetId, timeLayers: v.timeLayers, perspectives: v.perspectives, prompt: v.prompt, mode: v.mode, language: v.language,
  });
  io.to(req.params.id).emit('annotation:new', record);     // the record we just saved, to everyone in the project
  if (record.parent) io.to(req.params.id).emit('annotation:updated', db.annotations.get(req.params.id, record.parent));   // its reply count moved
  res.status(201).json(record);
  queueTranscription(record);
});

// edit the fields a reviewer may change after the fact: stage, period (temporal reference), consent, links (photos and documents attached to the clip), language (for the next transcription), timeLayers, perspectives
app.patch('/api/projects/:id/annotations/:aid', projectOr404, (req, res) => {
  const patch = {};
  try { patch.stage = stageOf(req.body); } catch (e) { return res.status(400).json({ error: e.message }); }
  if (req.body?.consent !== undefined) patch.consent = !!req.body.consent;
  try { if (req.body?.period !== undefined) patch.period = parsePeriod(req.body.period); } catch (e) { return res.status(400).json({ error: 'period: ' + e.message }); }
  try { if (req.body?.links !== undefined) patch.links = parseLinks(req.body.links); } catch (e) { return res.status(400).json({ error: 'links: ' + e.message }); }
  if (req.body?.language !== undefined) patch.language = req.body.language && LANG_RE.test(String(req.body.language)) ? String(req.body.language) : null;
  Object.assign(patch, listsOf(req));
  const a = db.annotations.update(req.params.id, req.params.aid, patch);
  if (!a) return res.status(404).end();
  io.to(req.params.id).emit('annotation:updated', a);
  res.json(a);
});

// (re)run speech-to-text for one annotation
app.post('/api/projects/:id/annotations/:aid/transcribe', projectOr404, (req, res) => {
  const cur = db.annotations.get(req.params.id, req.params.aid);
  if (!cur) return res.status(404).end();
  if (!transcriber.enabled) return res.status(503).json({ error: 'transcription disabled', ...transcriber.info() });
  if (req.body?.language !== undefined) {                      // '' = detect; a code = force it for this clip from now on
    const language = req.body.language && LANG_RE.test(String(req.body.language)) ? String(req.body.language) : null;
    db.annotations.update(req.params.id, cur.id, { language });
  }
  const record = db.annotations.setTranscript(req.params.id, cur.id, { transcript: cur.transcript, status: 'pending', meta: {} });
  io.to(req.params.id).emit('annotation:updated', record);
  res.status(202).json(record);
  queueTranscription(record);
});

// Erase: the row, its audio file and its derived data go together. Replies to
// the erased clip stay, detached, as roots.
app.delete('/api/projects/:id/annotations/:aid', projectOr404, async (req, res) => {
  const gone = db.annotations.remove(req.params.id, req.params.aid);
  if (!gone) return res.status(404).end();
  await fsp.unlink(path.join(AUDIO_DIR, path.basename(gone.audioUrl))).catch(() => {});
  io.to(req.params.id).emit('annotation:deleted', { id: gone.id });
  const left = db.projects.get(req.params.id);                     // the project, and each note below, may be gone since the file was waited for
  if (left && gone.untied) io.emit('project:updated', left);
  for (const id of left ? [...gone.detached, gone.parent] : []) {  // the replies are roots now, and the parent has one reply fewer
    const a = id && db.annotations.get(req.params.id, id);
    if (a) io.to(req.params.id).emit('annotation:updated', a);
  }
  res.status(204).end();
});

// Session log. Clients post what happened to them in batches (shared
// vocabulary in client/src/session-log.js): the session beginning and ending,
// the headset session, input sources coming and going, each recording's start,
// end and fate with its source and reason, playback, questions asked, errors,
// and once a second while presenting a `stats` line with frame rate, hand
// tracking coverage per hand and microphone level. No audio and no text from
// the clips. The point is that a session in a headset leaves a record that
// can be read at the desk afterwards (scripts/session-report.mjs) instead of
// being reconstructed from memory.
const MAX_EVENTS_PER_POST = 500, MAX_EVENT_DATA = 4096;
app.post('/api/projects/:id/events', projectOr404, (req, res) => {
  const session = String(req.body?.session || '').slice(0, 40);
  const list = Array.isArray(req.body?.events) ? req.body.events.slice(0, MAX_EVENTS_PER_POST) : null;
  if (!session || !list) return res.status(400).json({ error: 'session and events[] are required' });
  const events = [];
  for (const e of list) {
    if (!e || typeof e !== 'object' || !e.kind) continue;
    let data = e.data === undefined ? null : e.data;
    if (data !== null && JSON.stringify(data).length > MAX_EVENT_DATA) data = { truncated: true };
    const at = Number.isFinite(Date.parse(e.at)) ? new Date(e.at).toISOString() : new Date().toISOString();
    events.push({ t: Math.max(0, Math.round(Number(e.t) || 0)), at, kind: String(e.kind).slice(0, 40), data });
  }
  const n = db.events.add(req.params.id, session, events);
  res.status(202).json({ stored: n });
});
// Raw traces: both hands' joints and target rays, the head and the body, 20 Hz, posted by the
// page every second while a headset presents and tracing is on (one frame's keys: traceTick in
// client/src/travel.js, and docs/SCHEMA.md, "Session trace"). Appended as
// NDJSON per session under <data>/traces/<project>/<session>.ndjson, so a worn
// session can be replayed through the detectors and the simulation offline.
const TRACE_DIR = path.join(DATA_DIR, 'traces');
app.post('/api/projects/:id/traces', projectOr404, (req, res) => {
  const { session, frames } = req.body || {};
  if (!session || !Array.isArray(frames) || !frames.length) return res.status(400).json({ error: 'session and frames are required' });
  const dir = path.join(TRACE_DIR, req.params.id); fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${String(session).replace(/[^a-z0-9-]/gi, '').slice(0, 40)}.ndjson`);
  fs.appendFileSync(file, frames.map((f) => JSON.stringify(f)).join('\n') + '\n');
  res.status(202).json({ stored: frames.length });
});
app.get('/api/projects/:id/traces', projectOr404, (req, res) => {
  const dir = path.join(TRACE_DIR, req.params.id);
  if (!fs.existsSync(dir)) return res.json([]);
  const vf = voiceFreeOf(req, req.params.id), list = fs.readdirSync(dir).filter((f) => f.endsWith('.ndjson')).map((f) => { const st = fs.statSync(path.join(dir, f)); return { session: f.replace(/\.ndjson$/, ''), bytes: st.size, modified: st.mtime.toISOString() }; });
  res.json(vf ? list.map((t) => ({ ...t, session: vf.ident(t.session) })) : list);
});
app.get('/api/projects/:id/traces/:session', projectOr404, (req, res) => {
  const file = path.join(TRACE_DIR, req.params.id, `${String(req.params.session).replace(/[^a-z0-9-]/gi, '').slice(0, 40)}.ndjson`);
  if (!fs.existsSync(file)) return res.status(404).json({ error: 'no trace for that session' });
  const vf = voiceFreeOf(req, req.params.id);
  if (vf) {                                                          // the frames are stored as sent, so each is read; what the page writes comes out as it is
    const frames = fs.readFileSync(file, 'utf8').split('\n').flatMap((l) => { try { return l ? [vf.frame(JSON.parse(l))] : []; } catch { return []; } });
    return res.type('application/x-ndjson').send(jsonLines(frames));
  }
  res.type('application/x-ndjson').sendFile(path.resolve(file), { dotfiles: 'allow' });   // as the session-audio route: GLOSSY_DATA may be relative or under a dot directory
});

// Session audio: the whole of a headset session's microphone, sent by the page in pieces while it runs and appended
// to one file per part under <data>/session-audio/<project>/. A part is one unbroken stretch of recording; `t0` is the page's clock
// (the `t` of the trace frames and the session log) when the part began, and `wall` the time of day, so speech can be
// laid beside the trace afterwards. Pieces arrive in order; one that arrives twice is acknowledged and not stored again.
const SESSION_DIR = path.join(DATA_DIR, 'session-audio');
const sessionName = (s) => String(s).replace(/[^a-z0-9-]/gi, '').slice(0, 40);
const SESSION_PART_MAX = 512 * 1024 * 1024;   // one part: about 24 hours of speech at the usual 48 kbit/s
const readSessionMeta = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };   // missing or unreadable: as if the part had not begun
app.post('/api/projects/:id/session-audio/:session', projectOr404, express.raw({ type: () => true, limit: '8mb' }), stillThere, (req, res) => {
  const session = sessionName(req.params.session), part = Number(req.query.part) | 0, seq = Number(req.query.seq) | 0;
  if (!session || !Buffer.isBuffer(req.body) || !req.body.length || part < 0 || seq < 0) return res.status(400).json({ error: 'a session, a part, a seq and a body are required' });
  const dir = path.join(SESSION_DIR, req.params.id); fs.mkdirSync(dir, { recursive: true });
  const mime = String(req.query.mime || 'audio/webm').slice(0, 60);
  const base = `${session}-${part}`, metaFile = path.join(dir, `${base}.json`);
  let meta = readSessionMeta(metaFile);
  if (!meta) {
    if (seq !== 0) return res.status(409).json({ error: 'the first piece of this part has not arrived', expected: 0 });
    meta = { session, part, mime, file: `${base}.${/ogg/.test(mime) ? 'ogg' : /mp4/.test(mime) ? 'm4a' : 'webm'}`, t0: Number(req.query.t0) || 0, wall: Number(req.query.wall) || Date.now(), pieces: 0, bytes: 0 };
    fs.rmSync(path.join(dir, meta.file), { force: true });   // a part that begins again begins empty
  }
  if (seq < meta.pieces) return res.status(200).json({ stored: 0, pieces: meta.pieces });   // sent again after a lost reply
  if (seq > meta.pieces) return res.status(409).json({ error: 'a piece is missing', expected: meta.pieces });
  if (meta.bytes + req.body.length > SESSION_PART_MAX) return res.status(413).json({ error: 'this part is full; start another' });
  // The record of the part is written before the audio and replaced in one step, so a stop between the two leaves a
  // piece counted and missing from the file (a short gap) and never a piece stored twice.
  meta.pieces++; meta.bytes += req.body.length; meta.lastWall = Date.now();
  fs.writeFileSync(`${metaFile}.tmp`, JSON.stringify(meta)); fs.renameSync(`${metaFile}.tmp`, metaFile);
  fs.appendFileSync(path.join(dir, meta.file), req.body);
  res.status(202).json({ stored: req.body.length, pieces: meta.pieces });
});
app.get('/api/projects/:id/session-audio', projectOr404, (req, res) => {
  const dir = path.join(SESSION_DIR, req.params.id);
  if (!fs.existsSync(dir)) return res.json([]);
  res.json(fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => readSessionMeta(path.join(dir, f))).filter(Boolean).sort((a, b) => a.wall - b.wall));
});
app.get('/api/projects/:id/session-audio/:file', projectOr404, (req, res) => {
  const file = path.join(SESSION_DIR, req.params.id, path.basename(req.params.file));
  if (!/\.(webm|ogg|m4a)$/.test(file) || !fs.existsSync(file)) return res.status(404).json({ error: 'no such session audio' });
  res.sendFile(path.resolve(file), { dotfiles: 'allow' });   // the data directory may sit under a dot directory
});

// Proposals: an offline pipeline reads a stored session and writes one file of remarks, each with a proposal (what kind
// of speech it was, which object it is about). The server keeps each as it was loaded, beside what a person at the
// review page did with it (server/proposals.js). `clip` on a record says where its sound is, cut from the session
// recording; it is null when the recording is not here.
const cutter = createCutter({ sessionDir: SESSION_DIR, cutDir: path.join(DATA_DIR, 'proposal-audio'), exists: (id) => !!db.projects.get(id) });
const withClip = async (p) => ({ ...p, clip: await cutter.clip(p) });
const listProposals = (projectId, query) => Promise.all(db.proposals.list(projectId, query).map(withClip));
app.post('/api/projects/:id/proposals', projectOr404, (req, res) => {
  const errors = checkProposals(req.body, req.params.id);
  if (errors.length) return res.status(400).json({ error: errors.join('; ') });
  const { taken, ...ids } = db.proposals.load(req.params.id, req.body);
  if (taken) return res.status(409).json({ error: `remark ${taken.id}: id is already used by session ${taken.session} of this project` });
  io.to(req.params.id).emit('proposals:loaded', { project: req.params.id, session: req.body.session });   // one message for the file; a page reads the list again
  res.status(201).json(Object.fromEntries(Object.entries(ids).map(([k, v]) => [k, v.length])));   // added, replaced, kept, removed, strays
});
app.get('/api/projects/:id/proposals', projectOr404, async (req, res) => {
  const list = await listProposals(req.params.id, { session: req.query.session, state: req.query.state });
  if (!goneMeanwhile(req, res)) res.json(list);
});
app.get('/api/projects/:id/proposals/stats', projectOr404, (req, res) => res.json(statsOf(db.proposals.list(req.params.id))));
app.get('/api/projects/:id/proposals/files', projectOr404, (req, res) => res.json(db.proposals.files(req.params.id)));   // what each file says once: its objects, the stretches left out, what made it
app.get('/api/projects/:id/proposals/labels', projectOr404, (req, res) => {
  const list = db.proposals.list(req.params.id), vf = voiceFreeOf(req, req.params.id), open = vf ? vf.openProposals(list) : list;
  const labels = open.filter((p) => p.review || p.blindReview).map(labelOf);
  res.type('application/x-ndjson').send(jsonLines(vf ? [{ ...voiceFreeHead(req, 'labels', req.params.id), proposalsWithheld: list.length - open.length }, ...labels.map(vf.label)] : labels));
});
app.get('/api/projects/:id/proposals/:pid/audio', projectOr404, async (req, res) => {
  const p = db.proposals.get(req.params.id, req.params.pid);
  const file = p && await cutter.cut(p);
  if (!file) return res.status(404).json({ error: p ? 'the session recording of this proposal is not here' : 'proposal not found' });
  res.type('audio/mp4').sendFile(path.resolve(file), { dotfiles: 'allow' });
});
// `rev` in the body is the counter of the record the sender was looking at, and every action needs it. When the record has moved on, by a load or
// by another review, nothing is stored and the answer holds the record as it is now.
app.patch('/api/projects/:id/proposals/:pid', projectOr404, async (req, res) => {
  const cur = db.proposals.get(req.params.id, req.params.pid);
  if (!cur) return res.status(404).json({ error: 'proposal not found' });
  if (typeof req.body?.rev !== 'number') return res.status(400).json({ error: 'rev is missing: send the rev of the proposal as you read it' });
  if (req.body.rev !== cur.rev) {
    const current = await withClip(cur);
    return goneMeanwhile(req, res) || res.status(409).json({ error: 'the proposal changed or was reviewed elsewhere', current });
  }
  const { error, ...next } = reviewOf(cur, req.body, db.proposals.objects(req.params.id, cur.session));
  if (error) return res.status(400).json({ error });
  const p = await withClip(db.proposals.setReview(req.params.id, cur.id, next));
  if (goneMeanwhile(req, res)) return;
  io.to(req.params.id).emit('proposal:updated', p);
  res.json(p);
});

// Operator chat: a conversation between the person in a headset and someone at
// a laptop (or a script). Operator messages are text; the visitor's are spoken
// in the headset, stored as audio and transcribed like clips. `session`
// addresses one page; without it everyone on the project sees the message.
// With `speak: true` an operator message is also made into speech on this machine (server/speech.js) for talk mode:
// the row goes out at once as text, and again with its audio_url when the sound is ready, a second or two later.
// Where `say` or ffmpeg is missing the row stays text only and one warning is logged.
const speaker = createSpeaker({ dir: AUDIO_DIR });
let speechWarned = false;
async function speakRow(projectId, row) {
  if (!(await speaker.available())) {
    if (!speechWarned) { speechWarned = true; console.warn('speech: the say command or ffmpeg is not available here; operator messages stay text only'); }
    return;
  }
  try {
    const file = await speaker.speak(row.text.slice(0, SPEECH_MAX_CHARS));
    if (!db.projects.get(projectId)) return await fsp.rm(path.join(AUDIO_DIR, file), { force: true });   // deleted while the sound was made
    io.to(projectId).emit('chat', db.chat.setAudio(row.id, { audioUrl: `/audio/${file}` }));
  } catch (e) { console.warn(`speech: chat ${row.id}: ${e.message}`); }
}
app.get('/api/projects/:id/chat', projectOr404, (req, res) => {
  const messages = db.chat.list(req.params.id, { after: Number(req.query.after) || 0, limit: Math.min(500, Number(req.query.limit) || 100) }), vf = voiceFreeOf(req, req.params.id);
  res.json(vf ? { ...voiceFreeHead(req, 'chat', req.params.id), messages: messages.map(vf.message) } : messages);
});
app.post('/api/projects/:id/chat', projectOr404, (req, res) => {
  const text = String(req.body?.text || '').trim().slice(0, 2000);
  if (!text) return res.status(400).json({ error: 'text is required' });
  const row = db.chat.add(req.params.id, { session: req.body?.session ? String(req.body.session).slice(0, 40) : null, role: req.body?.role === 'visitor' ? 'visitor' : 'operator', text, status: 'done' });
  io.to(req.params.id).emit('chat', row);
  res.status(201).json(row);
  if (req.body?.speak === true && row.role === 'operator') speakRow(req.params.id, row);
});
app.post('/api/projects/:id/chat/audio', projectOr404, audioUpload.single('audio'), stillThere, (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'audio file is required' });
  // Where the voice began and its last sound, in page time. Times that make no sense are left out: they must not cost the message.
  const ms = (v) => (typeof v === 'string' && v.trim() && Number(v) >= 0 && Number.isFinite(Number(v)) ? Number(v) : null);
  let t0 = ms(req.body?.t0), t1 = ms(req.body?.t1);
  if (t0 === null || t1 === null || t1 < t0) t0 = t1 = null;
  const row = db.chat.add(req.params.id, { t0, t1, session: req.body?.session ? String(req.body.session).slice(0, 40) : null, role: 'visitor', text: '', audioUrl: `/audio/${req.file.filename}`, status: transcriber.enabled ? 'pending' : 'failed' });
  io.to(req.params.id).emit('chat', row);
  res.status(202).json(row);
  if (!transcriber.enabled) return;
  const language = req.body?.language || db.projects.get(req.params.id)?.language || undefined;
  transcriber.enqueue(`chat-${row.id}`, req.file.path, { language }, (err, result) => {
    if (!db.projects.get(req.params.id)) return;                   // deleted while queued
    const updated = db.chat.setText(row.id, err ? { text: '', status: 'failed' } : { text: result.text, status: 'done' });
    io.to(req.params.id).emit('chat', updated);
  });
});

// Operator control: a message to the pages of a project (or one page, by its
// session id): say something on the panel, play or stop a clip, switch the
// ghost-hand drawing, the project, settings, or reload. For a headset that
// nobody can type into, driven from a laptop, or by an exhibition operator.
const CONTROL_ACTIONS = ['say', 'play', 'stop', 'ghost', 'voiceStart', 'interview', 'ask', 'step', 'project', 'reload', 'exitVR', 'trace', 'fog'];
app.post('/api/projects/:id/control', projectOr404, (req, res) => {
  const { session, action, args } = req.body || {};
  if (!CONTROL_ACTIONS.includes(action)) return res.status(400).json({ error: 'action must be one of ' + CONTROL_ACTIONS.join(' ') });
  const msg = { session: session ? String(session).slice(0, 40) : undefined, action, args: args && typeof args === 'object' ? args : {}, at: new Date().toISOString() };
  const n = io.sockets.adapter.rooms.get(req.params.id)?.size || 0;
  io.to(req.params.id).emit('control', msg);
  res.status(202).json({ sent: n });
});
app.get('/api/projects/:id/sessions', projectOr404, (req, res) => {
  const sessions = db.events.sessions(req.params.id, { strict: !!formOf(req) }), vf = voiceFreeOf(req, req.params.id);
  res.json(vf ? { ...voiceFreeHead(req, 'sessions', req.params.id), sessions: sessions.map(vf.session) } : sessions);
});
app.get('/api/projects/:id/events', projectOr404, (req, res) => {
  const vf = voiceFreeOf(req, req.params.id), stored = db.events.list(req.params.id, { session: req.query.session ? String(req.query.session) : null, after: Number(req.query.after) || 0, limit: Math.min(50000, Number(req.query.limit) || 20000) });
  const events = vf ? vf.events(stored) : stored, head = vf && voiceFreeHead(req, 'events', req.params.id);
  if (req.query.format === 'ndjson') {
    res.setHeader('Content-Disposition', `attachment; filename="glossy-${req.params.id}-events${vf ? `.${formOf(req).name}` : ''}.ndjson"`);
    return res.type('application/x-ndjson').send(jsonLines(vf ? [head, ...events] : events));
  }
  res.json(vf ? { ...head, events } : events);
});

// Export. Every contribution carries attribution (author), timestamp
// (createdAt), spatial anchor (anchor, in the project's scene coordinates) and
// temporal reference (period, null when unspecified), plus transcript, word
// timestamps, the author's viewpoint over the clip with its source (headset
// pose or desktop camera), the loudness of its voiced part (levels), parent
// (for replies), prompt, mode and links (photos or documents a reviewer
// attached to the clip). The voice-free form (`vf`) has no recording, no loudness and no withdrawn note, and codes for names;
// one step further it has no pose and no hands either.
async function exportProject(p, vf) {
  const annotations = db.annotations.list(p.id), given = vf ? annotations.filter((a) => a.consent).map(vf.note) : annotations;
  const proposals = await listProposals(p.id), open = vf ? vf.openProposals(proposals) : proposals;
  return {
    ...(vf ? { withheldForConsent: annotations.length - given.length, proposalsWithheld: proposals.length - open.length } : {}),
    project: vf ? vf.project(p) : p,
    contributions: given.map((a) => ({
      id: a.id, attribution: a.author, timestamp: a.createdAt, updatedAt: a.updatedAt, anchor: a.anchor, period: a.period, timeLayers: a.timeLayers, perspectives: a.perspectives,
      parent: a.parent, mode: a.mode, prompt: a.prompt, stage: a.stage, consent: a.consent, cloudConsent: a.cloudConsent,
      ...(vf ? {} : { audio: a.audioUrl }), durationMs: a.durationMs, language: a.transcription?.language || a.language || null,
      transcript: a.transcript, words: a.transcription?.words || [], ...(a.pose ? { pose: a.pose, poseSource: a.poseSource, hands: a.hands || null } : {}), ...(vf ? {} : { levels: a.levels }), links: a.links || [],
    })),
    proposals: vf ? open.map(vf.proposal) : open,
  };
}
app.get('/api/projects/:id/export', projectOr404, async (req, res) => {
  const vf = voiceFreeOf(req, req.params.id), name = `glossy-${req.params.id}${vf ? `.${formOf(req).name}` : ''}`;
  if (req.query.format === 'edm') {                            // the same contributions as EDM records in JSON-LD (server/edm.js)
    const base = process.env.GLOSSY_BASE_URL || `${req.protocol}://${req.get('host')}`;
    const notes = db.annotations.list(req.params.id);
    const doc = toEdm(vf ? vf.project(req.project) : req.project, vf ? notes.map(vf.note) : notes, { form: formOf(req)?.name, nativeQuery: formOf(req)?.query, base, provider: process.env.GLOSSY_PROVIDER || 'Glossy XR', rights: process.env.GLOSSY_RIGHTS || 'http://creativecommons.org/licenses/by/4.0/' });
    res.setHeader('Content-Disposition', `attachment; filename="${name}.edm.jsonld"`);
    return res.type('application/ld+json').send(JSON.stringify(doc, null, 2));
  }
  const doc = await exportProject(req.project, vf);
  if (goneMeanwhile(req, res)) return;
  res.setHeader('Content-Disposition', `attachment; filename="${name}.json"`);
  res.json({ ...(vf ? voiceFreeHead(req, 'project') : { exportedAt: new Date().toISOString(), schema: 'glossy-xr/project/0.5' }), ...doc });
});
app.get('/api/export', async (req, res) => {
  const projects = db.projects.list(), vf = voiceFreeOf(req, ...projects.map((p) => p.id));
  const docs = (await Promise.all(projects.map((p) => exportProject(p, vf)))).filter((_doc, i) => db.projects.get(projects[i].id));   // without those deleted meanwhile
  res.setHeader('Content-Disposition', `attachment; filename="glossy-all${vf ? `.${formOf(req).name}` : ''}.json"`);
  res.json({ ...(vf ? voiceFreeHead(req, 'all') : { exportedAt: new Date().toISOString(), schema: 'glossy-xr/all/0.5' }), projects: docs });
});

// Optional extensions: any server/ext-*.js beside this file (none in this repository) may add routes. A measurement
// harness lays one over a checkout for its own pages and is taken out again afterwards. Loaded before the production
// catch-all and the error handler, so an extension's GET routes are reached and its errors answer as JSON.
for (const f of fs.readdirSync(__dirname).filter((n) => /^ext-.*\.js$/.test(n)).sort()) (await import(`./${f}`)).default?.(app, { DATA_DIR });

// serve the built client in production
if (process.env.NODE_ENV === 'production') {
  const dist = path.join(ROOT, 'dist');
  app.use(express.static(dist));
  app.get('/{*splat}', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
}

// multer and other errors as JSON
app.use((err, req, res, _next) => {
  if (req.project && !db.projects.get(req.project.id)) return res.status(404).json({ error: 'project not found' });   // it failed because the project was deleted meanwhile
  const code = err.code === 'LIMIT_FILE_SIZE' || err.type === 'entity.too.large' ? 413 : err instanceof StepError || err instanceof LayerError || err.type === 'entity.parse.failed' ? err.status : 500;
  res.status(code).json({ error: err.message || 'server error' });
});

// ---- sockets ---------------------------------------------------------------

io.on('connection', (socket) => {
  // Express answers a throwing route with a 500; an exception in a socket handler would end the process, so it is logged here instead.
  // This catches synchronous exceptions only: a handler made async later needs its rejected promise caught as well.
  const on = (event, handler) => socket.on(event, (...args) => {
    try { handler(...args); } catch (e) { console.error(`socket ${event}: message ignored (${e?.message})`); }
  });
  on('join', (msg) => {
    const project = typeof msg?.project === 'string' ? msg.project : null;   // SQLite throws on a value it cannot bind
    for (const r of socket.rooms) if (r !== socket.id) socket.leave(r);
    if (!db.projects.get(project)) return socket.emit('error:project', { project });
    socket.join(project);
    if (msg.notes !== false) socket.emit('annotation:all', db.annotations.list(project));   // a page whose models may be out of date asks for the notes when they are not
  });
  on('presence', (p) => {
    if (!p || Object.getPrototypeOf(p) !== Object.prototype) return;   // plain objects only: a text would be spread into one key per character
    for (const r of socket.rooms) if (r !== socket.id) socket.to(r).emit('presence', { ...p, id: socket.id });   // the id comes last, so a client cannot send another one
  });
  on('disconnect', () => io.emit('presence:left', { id: socket.id }));
});

for (const a of db.annotations.listByTranscriptStatus('pending')) queueTranscription(a);

server.listen(PORT, () => {
  console.log(`glossy-xr server on http://localhost:${PORT}  (${db.projects.list().length} projects, data in ${DATA_DIR})`);
});
