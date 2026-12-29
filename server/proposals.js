// Proposals: what an offline pipeline read out of a recorded session, one proposal for each remark, and what a person
// at the review page did with it. This module holds the parts that need no database and no HTTP: the check of a
// proposals file (schema glossy-xr/proposals/0), the review an action makes, the counts, the labels lines, and the cut
// of one remark out of the session recording. The format is described in docs/SCHEMA.md, "Proposals".
//
// Environment:
//   FFMPEG   path to ffmpeg if not on PATH

import { execFile as nodeExecFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

export const PROPOSALS_SCHEMA = 'glossy-xr/proposals/0';
export const KINDS = ['note', 'placement', 'aside', 'to_other', 'fragment'];
export const TARGETS = ['object', 'none', 'region', 'absent', 'tool-talk'];   // what a remark is about
export const STATES = ['proposed', 'accepted', 'edited', 'rejected'];
const MAX_ERRORS = 10;                          // a refusal names at most this many faults
const MAX_REMARKS = 5000, MAX_WORDS = 2000, MAX_TEXT = 20_000, MAX_MADE_BY = 8 * 1024;   // a file over one of these is refused; MAX_MADE_BY is in bytes of JSON
const MAX_NAME = 200, MAX_PARTS = 100;          // a session, an id or a file name; the recordings of one session
const MAX_TIME = 1e10, MAX_REMARK_MS = 600_000; // about 115 days on the page clock; ten minutes for one remark
const MAX_THINGS = 20;                          // the things one remark is about together
const MAX_SAID = { part: 200, absent: 200, why: 500, guess: 200 };   // the short texts of a proposal, in characters
const MARGIN_MS = 500;                         // sound kept on either side of a remark

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isNumber = (v) => typeof v === 'number' && Number.isFinite(v);
const isText = (v) => typeof v === 'string' && v.trim() !== '';
/** A name that is stored, compared and put into an address: no half of a character pair, no control characters, and not a step in a path. */
const isName = (v) => isText(v) && v.length <= MAX_NAME && v.isWellFormed() && !/[\u0000-\u001f\u007f]/.test(v) && v !== '.' && v !== '..';
const NAME = `well-formed text of at most ${MAX_NAME} characters`;
const isTime = (v) => isNumber(v) && v >= 0 && v <= MAX_TIME;
const absent = (v) => v === undefined || v === null;
/** The recordings of a file's `audio`, which is one of them or a list. */
const partsOf = (audio) => (Array.isArray(audio) ? audio : [audio]);
/** The recordings of a file's `audio` with nothing but their `file` and `t0`, in the same shape. */
export const audioOf = (audio) => { const parts = partsOf(audio).map(({ file, t0 }) => ({ file, t0 })); return Array.isArray(audio) ? parts : parts[0]; };
/** The one recording a remark is in: the latest that began by its start. A remark from before the first may still reach into that one. */
export const partOf = (audio, start) => { const parts = partsOf(audio).toSorted((a, b) => a.t0 - b.t0); return parts.findLast((a) => a.t0 <= start) || parts[0]; };
/** Words as they are compared: line breaks of every kind as \n, and nothing on either side. A form field changes both without anybody typing. */
const plain = (text) => text.replace(/\r\n?|[\u0085\u2028\u2029]/g, '\n').trim();

/**
 * Checks a proposals file for one project. Returns a list of faults, empty when the file can be stored. Each fault
 * names the remark (its place in the file and its id) and the field. Keys the format does not have are not faults.
 */
export function checkProposals(file, projectId) {
  if (!isObject(file)) return ['the body must be a proposals file (a JSON object)'];
  const errors = [];
  // want: the test a present value must pass, and the words for it
  const field = (where, name, v, ok, want) => { if (absent(v)) errors.push(`${where}${name} is missing`); else if (!ok(v)) errors.push(`${where}${name} must be ${want}`); };
  const optional = (where, name, v, ok, want) => { if (!absent(v) && !ok(v)) errors.push(`${where}${name} must be ${want}`); };

  if (file.schema !== PROPOSALS_SCHEMA) errors.push(`schema must be ${PROPOSALS_SCHEMA}`);
  if (file.project !== projectId) errors.push('project is not this project');
  field('', 'session', file.session, isName, NAME);
  if (Array.isArray(file.audio) && !file.audio.length) errors.push('audio must hold at least one recording');
  if (partsOf(file.audio).length > MAX_PARTS) return [...errors, `audio must hold at most ${MAX_PARTS} recordings`];
  partsOf(file.audio).forEach((a, i) => {                                   // one recording, or a list of them
    const where = Array.isArray(file.audio) ? `audio[${i}]` : 'audio';
    field('', `${where}.file`, a?.file, isName, `a file name, ${NAME}`);
    field('', `${where}.t0`, a?.t0, isNumber, 'a number');
  });
  optional('', 'objects', file.objects, (v) => Array.isArray(v) && v.every((o) => isObject(o) && isText(o.id)), 'a list of objects with an id');
  optional('', 'left_out', file.left_out, (v) => Array.isArray(v) && v.every(isObject), 'a list');
  if (!absent(file.made_by) && Buffer.byteLength(JSON.stringify(file.made_by)) > MAX_MADE_BY) errors.push('made_by must be at most 8 KB as JSON');
  if (!Array.isArray(file.remarks)) return [...errors, 'remarks must be a list'];
  if (file.remarks.length > MAX_REMARKS) return [...errors, `remarks must be at most ${MAX_REMARKS}`];

  const seen = new Set(), ids = new Set(file.remarks.map((r) => r?.id).filter(isText));
  for (const [i, r] of file.remarks.entries()) {
    if (errors.length >= MAX_ERRORS) break;
    if (!isObject(r)) { errors.push(`remark ${i + 1}: must be an object`); continue; }
    const where = `remark ${i + 1}${isText(r.id) ? ` (${r.id.slice(0, 80)})` : ''}: `;
    field(where, 'id', r.id, isName, NAME);
    if (seen.has(r.id)) errors.push(`${where}id is used twice in this file`);
    if (isText(r.id)) seen.add(r.id);
    for (const k of ['t0', 't1']) field(where, k, r[k], isTime, `a number from 0 to ${MAX_TIME}`);
    if (isNumber(r.t0) && isNumber(r.t1) && r.t1 < r.t0) errors.push(`${where}t1 must not be before t0`);
    if (isTime(r.t0) && isTime(r.t1) && r.t1 - r.t0 > MAX_REMARK_MS) errors.push(`${where}t1 must be at most ${MAX_REMARK_MS} ms after t0`);
    field(where, 'text', r.text, (v) => typeof v === 'string' && v.length <= MAX_TEXT, `text of at most ${MAX_TEXT} characters`);
    optional(where, 'words', r.words, (v) => Array.isArray(v) && v.length <= MAX_WORDS, `a list of at most ${MAX_WORDS}`);
    const bad = Array.isArray(r.words) ? r.words.slice(0, MAX_WORDS).findIndex((w) => !isObject(w) || typeof w.w !== 'string' || !isNumber(w.t)) : -1;
    if (bad >= 0) errors.push(`${where}words[${bad}] must have a text w and a number t`);
    optional(where, 'blind', r.blind, (v) => typeof v === 'boolean', 'true or false');
    if (!isObject(r.proposal)) { errors.push(`${where}proposal is missing`); continue; }
    const p = r.proposal;
    field(where, 'proposal.kind', p.kind, (v) => KINDS.includes(v), `one of ${KINDS.join(', ')}`);
    field(where, 'proposal.keep', p.keep, (v) => typeof v === 'boolean', 'true or false');
    optional(where, 'proposal.object', p.object, isText, 'an object id or null');
    optional(where, 'proposal.ranked', p.ranked, (v) => Array.isArray(v) && v.every(isText), 'a list of object ids');
    for (const k of ['asset', 'relation']) optional(where, `proposal.${k}`, p[k], (v) => typeof v === 'string' && v.length <= MAX_TEXT, 'text or null');
    optional(where, 'proposal.confidence', p.confidence, isNumber, 'a number');
    // what the remark is about, more closely than one thing: all of it may be left out
    const several = (v) => Array.isArray(v) && v.length >= 2 && v.length <= MAX_THINGS && v.every(isText);
    optional(where, 'proposal.objects', p.objects, several, `a list of 2 to ${MAX_THINGS} object ids`);
    if (several(p.objects) && !p.objects.includes(p.object)) errors.push(`${where}proposal.object must be one of proposal.objects`);
    optional(where, 'proposal.main_told', p.main_told, (v) => typeof v === 'boolean', 'true or false');
    optional(where, 'proposal.points', p.points, (v) => Array.isArray(v) && (v.length === 1 || v.length === 2), 'a list of 1 or 2 points');
    if (Array.isArray(p.points)) p.points.slice(0, 2).forEach((at, n) => { if (!isObject(at) || !isText(at.on) || !Array.isArray(at.at) || at.at.length !== 3 || !at.at.every(isNumber)) errors.push(`${where}proposal.points[${n}] must have an object id on and three numbers at`); });
    for (const [k, most] of Object.entries(MAX_SAID)) optional(where, `proposal.${k}`, p[k], (v) => typeof v === 'string' && v.length <= most, `text of at most ${most} characters`);
    optional(where, 'proposal.carries_on', p.carries_on, (v) => ids.has(v), 'the id of a remark of this file');
  }
  return errors.slice(0, MAX_ERRORS);
}

const fold = (name) => name.trim().toLowerCase();
/** An object as a person named it, in the spelling of the file's `objects` when it is one of them, outer spaces and letter case aside; otherwise as typed, trimmed. */
function objectNamed(typed, objects) {
  const name = typed.trim(), ids = objects.map((o) => o.id);
  return ids.includes(name) ? name : ids.find((id) => fold(id) === fold(name)) ?? name.slice(0, 200);
}

/** The values a remark was loaded with, in the shape of a review. A proposal without an object says the remark is about none. */
export function proposedValues(remark) {
  const p = remark.proposal, object = p.object?.trim() || null;
  return { target: object === null ? 'none' : 'object', object, text: remark.text, kind: p.kind, keep: p.keep, asset: p.asset || null, relation: p.relation || null };
}
/** Only a placement has an item (`asset`) and a "where" (`relation`). */
const placed = (v) => (v.kind === 'placement' ? v : { ...v, asset: null, relation: null });
/** The values of a stored review. One from before the item and the "where" were reviewed has them as they were proposed. */
const reviewedValues = (p, r = p.review) => { const was = placed({ ...proposedValues(p), kind: r.kind }); return Object.fromEntries(Object.keys(was).map((k) => [k, r[k] === undefined ? was[k] : r[k]])); };

/**
 * Whether an action may say that it was decided before the proposal was shown: only the first review of a blind remark.
 * An accept agrees with a proposal, so it is never blind.
 */
const mayBeBlind = (cur, action) => cur.blind === true && cur.state === 'proposed' && !cur.revealed && action !== 'accept';
/** How a blind answer compares with the proposal, as a state. A plain delete holds no words. */
const blindState = (cur, answer) => { const was = proposedValues(cur); return answer.text === undefined ? 'rejected' : ['target', 'object', 'kind', 'keep'].every((k) => answer[k] === was[k]) ? 'accepted' : answer.keep ? 'edited' : 'rejected'; };

/**
 * What one action does to a stored proposal `cur` (the record of GET …/proposals). Returns { state, review }, or
 * { error } for a body that cannot be stored. A value an edit does not send keeps what an earlier edit made of it, or
 * else what was proposed. `objects` are those of the remark's file. `now` is a seam for the unit test.
 */
export function reviewOf(cur, body, objects = [], now = new Date()) {
  const { action } = body || {};
  if (action === 'reopen') return { state: 'proposed', review: null };
  if (!['accept', 'edit', 'reject'].includes(action)) return { error: 'action must be one of accept, edit, reject, reopen' };
  const { seconds, opened_at: opened, by } = body;
  if (!absent(seconds) && !(isNumber(seconds) && seconds >= 0)) return { error: 'seconds must be a number, 0 or more' };
  if (!absent(opened) && !(typeof opened === 'string' && Number.isFinite(Date.parse(opened)))) return { error: 'opened_at must be a time' };
  if (!absent(by) && typeof by !== 'string') return { error: 'by must be text' };
  const about = { at: now.toISOString(), openedAt: absent(opened) ? null : new Date(opened).toISOString(), by: absent(by) ? null : by.trim().slice(0, 120) || null, seconds: seconds ?? null, shownFirst: body.shown_first === 'blind' && mayBeBlind(cur, action) ? 'blind' : 'proposal' };
  about.order = about.shownFirst === 'blind' && body.order === 'blind-first' ? 'blind-first' : null;      // given while the page drew nothing but blind remarks
  if (action === 'accept') return { state: 'accepted', review: { ...placed(proposedValues(cur)), ...about } };

  const { target, object, text, kind, keep, asset, relation } = body;
  if (!absent(target) && !TARGETS.includes(target)) return { error: `target must be one of ${TARGETS.join(', ')}` };
  if (!absent(kind) && !KINDS.includes(kind)) return { error: `kind must be one of ${KINDS.join(', ')}` };
  if (!absent(object) && !isText(object)) return { error: 'object must be an object id or null' };
  if (action === 'reject') {                                                // kind and target say what a rejected remark was, when a reason was given
    const known = about.shownFirst === 'blind' ? null : proposedValues(cur).object;      // a blind delete holds only what the person gave
    const named = target !== 'object' ? null : absent(object) ? known : objectNamed(object, objects);
    if (target === 'object' && !named) return { error: 'object is required when target is object, unless one was proposed and shown' };
    return { state: 'rejected', review: { target: target ?? null, object: named, kind: kind ?? null, ...about } };
  }
  if ([target, text, kind, keep].every(absent) && [object, asset, relation].every((v) => v === undefined)) return { error: 'edit needs at least one of target, object, text, kind, keep, asset, relation' };
  const blind = about.shownFirst === 'blind', was = proposedValues(cur), out = { ...was };
  if (blind) {                                                              // nothing the person did not say may be filled in from the proposal
    if ([target, kind, keep].some(absent)) return { error: 'a blind review needs target, kind and keep' };
    out.asset = out.relation = null;
  }
  if (cur.state === 'edited') Object.assign(out, reviewedValues(cur), cur.review.kind === 'placement' ? {} : { asset: was.asset, relation: was.relation });
  if (target === 'object' && absent(object)) return { error: 'object is required when target is object' };
  if (!absent(target) || object !== undefined) {
    out.target = target ?? (object === null ? 'none' : 'object');           // an object sent without a target names it
    out.object = out.target === 'object' ? objectNamed(object, objects) : null;
  }
  if (!absent(text)) { if (typeof text !== 'string') return { error: 'text must be text' }; out.text = plain(text) === plain(cur.text) ? cur.text : plain(text); }   // the same words are not a correction
  if (!absent(kind)) out.kind = kind;
  if (!absent(keep)) { if (typeof keep !== 'boolean') return { error: 'keep must be true or false' }; out.keep = keep; }
  for (const [k, v] of Object.entries({ asset, relation })) {
    if (v === undefined) continue;
    if (v !== null && typeof v !== 'string') return { error: `${k} must be text or null` };
    out[k] = v && was[k] && plain(v) === plain(was[k]) ? was[k] : plain(v || '') || null;
  }
  return { state: blind ? blindState(cur, out) : 'edited', review: { ...placed(out), ...about } };
}

/** Counts over stored proposals. The median is over the reviews that carry a time; null when none does. */
export function statsOf(list) {
  const states = Object.fromEntries(STATES.map((s) => [s, 0]));
  let acceptedAsProposed = 0, objectChanged = 0;
  const seconds = [];
  for (const p of list) {
    states[p.state]++;
    if (!p.review) continue;
    if (p.review.seconds !== null) seconds.push(p.review.seconds);
    if (p.state === 'rejected') continue;
    const was = placed(proposedValues(p)), now = reviewedValues(p);
    if (p.state === 'accepted' && Object.keys(was).every((k) => was[k] === now[k])) acceptedAsProposed++;
    if (was.object !== p.review.object) objectChanged++;
  }
  seconds.sort((a, b) => a - b);
  const m = seconds.length >> 1;
  return { total: list.length, states, acceptedAsProposed, objectChanged, medianSeconds: !seconds.length ? null : seconds.length % 2 ? seconds[m] : (seconds[m - 1] + seconds[m]) / 2 };
}

/**
 * What a labels line says of one review `r` of a remark. A deleted remark is not to be kept, and has a target and a kind
 * only when a reason or a blind answer gave them; a plain delete reviews no words (`text`), item or "where".
 */
function lineOf(p, state, r) {
  const gone = state === 'rejected', changed = r.text !== undefined && plain(r.text) !== plain(p.text);
  const { asset, relation } = r.text !== undefined && r.kind === 'placement' ? reviewedValues(p, r) : { asset: null, relation: null };
  return { action: gone ? 'deleted' : state, target: r.target, object: r.object, kind: r.kind, keep: gone ? false : r.keep, text: changed ? r.text : null, asset, relation };
}
/**
 * The labels line of a reviewed remark. A blind answer is kept for good, and the line is always that answer; what was
 * stored after it, with the proposal in sight, goes under `later` when it says anything else.
 */
export function labelOf(p) {
  const r = p.blindReview || p.review, said = lineOf(p, p.blindReview ? blindState(p, r) : p.state, r);
  const now = p.blindReview && p.review ? lineOf(p, p.state, p.review) : null, differs = !!now && Object.keys(said).some((k) => said[k] !== now[k]);
  const was = proposedValues(p), placement = r.text !== undefined && r.kind === 'placement';
  return {
    remark: p.id, session: p.session, ...said, text_changed: said.text !== null, asset_changed: placement && said.asset !== was.asset, relation_changed: placement && said.relation !== was.relation,
    shown_first: r.shownFirst || 'proposal', order: r.order || null, opened_at: r.openedAt, decided_at: r.at, seconds: r.seconds, reviewer: r.by,
    cut: p.madeBy?.cut ?? null,                                             // of the file this remark was loaded from
    later: differs ? { ...now, decided_at: p.review.at, reviewer: p.review.by } : null,
  };
}

/**
 * Cuts remarks out of session recordings. `sessionDir` holds a folder of recordings for each project (the session-audio
 * routes write it); the cut files go to a folder for each project under `cutDir` and are used again. `exists` says whether a
 * project is still there: for a deleted one no folder is made.
 */
export function createCutter({ sessionDir, cutDir, exists = () => true, ffmpeg = process.env.FFMPEG || 'ffmpeg', execFile = nodeExecFile }) {
  const run = (args) => new Promise((resolve, reject) => execFile(ffmpeg, ['-v', 'error', ...args], { timeout: 60_000 },
    (err, stdout, stderr) => (err ? reject(new Error(`ffmpeg failed: ${String(stderr || '').trim() || err.message}`)) : resolve(String(stdout)))));
  const lengths = new Map();   // recording -> { stamp, ms }: a promise of its length, kept until the file changes
  /** The length of a recording in ms, or null when ffmpeg cannot read it. A browser's recording does not state its length, so ffmpeg reads the file through without decoding it. */
  async function lengthOf(recording) {
    const st = await fsp.stat(recording).catch(() => null);
    if (!st) return null;                                                   // deleted since it was looked for
    const stamp = `${st.size} ${st.mtimeMs}`, known = lengths.get(recording);
    if (known?.stamp === stamp) return known.ms;
    const ms = run(['-i', recording, '-map', '0:a:0', '-c', 'copy', '-progress', 'pipe:1', '-f', 'null', '-']).then((out) => {
      const us = Number(out.match(/out_time_us=(\d+)/g)?.at(-1).split('=')[1]);
      if (!Number.isFinite(us)) throw new Error('ffmpeg gave no length');
      return us / 1000;
    }).catch((e) => { console.warn(`proposals: ${path.basename(recording)}: ${e.message}`); lengths.delete(recording); return null; });   // asked again next time
    lengths.set(recording, { stamp, ms });
    return ms;
  }
  /** The recording of a proposal and the stretch to cut from it, in ms from its beginning; null when there is none. */
  async function stretch(p) {
    const { file, t0 } = partOf(p.audio, p.t0), name = path.basename(file);
    const recording = path.join(sessionDir, p.project, name);
    if (!/\.(webm|ogg|m4a)$/.test(name) || !fs.existsSync(recording)) return null;
    const from = Math.max(0, Math.round(p.t0 - MARGIN_MS - t0)), to = Math.round(p.t1 + MARGIN_MS - t0);
    if (to <= from) return null;                                            // it ended before the recording began
    const length = await lengthOf(recording);
    return length !== null && from < length ? { recording, name, t0, from, to } : null;
  }
  /** Resolves with the path of the cut file, or null when the recording is missing or does not reach the remark. */
  async function cut(p) {
    const s = await stretch(p);
    if (!s) return null;
    const dir = path.join(cutDir, p.project), file = path.join(dir, `${s.name}-${s.from}-${s.to}.m4a`);
    // a recording that has grown since the cut was made may hold more of the stretch, so it is cut again
    try { if ((await fsp.stat(file)).mtimeMs >= (await fsp.stat(s.recording)).mtimeMs) return file; } catch {}
    if (!exists(p.project)) return null;                                    // deleted while the recording was looked at
    fs.mkdirSync(dir, { recursive: true });                                 // at once, so that no deletion comes in between
    const tmp = path.join(dir, `${randomUUID()}.tmp`);                      // renamed when complete, so no request is sent half a file
    try {
      await run(['-y', '-ss', String(s.from / 1000), '-i', s.recording, '-t', String((s.to - s.from) / 1000), '-vn', '-ac', '1', '-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart', '-f', 'mp4', tmp]);
      await fsp.rename(tmp, file);
      return file;
    } catch (e) {
      await fsp.unlink(tmp).catch(() => {});
      throw e;
    }
  }
  return {
    cut,
    /** Where the page finds the sound of a proposal, and the page time at which that sound begins; null when there is none. */
    clip: async (p) => { const s = await stretch(p); return s && { url: `/api/projects/${p.project}/proposals/${encodeURIComponent(p.id)}/audio`, t0: s.t0 + s.from }; },
  };
}
