// Numbered steps. Every change of a project's room (an asset added, moved, hidden, shown or removed) is written as a step
// with the asset's state before and after, in the same transaction as the change, so that it can be taken back and so that
// a session can be read afterwards. A program that changes the room on somebody's words adds steps of its own (what was
// heard, said, asked) and a header; they are numbered with the rest. docs/SCHEMA.md describes the records.
//
// What a program removes can be brought back until any `end` step in the project or for 24 hours, whichever comes first; while it
// is removed its file does not answer (server/models.js); after that it is deleted for good.
import { isPlaced } from '../shared/transform.js';
import { WHO } from '../shared/who.js';
import { sameGroups } from './layers.js';

const SERVER_KINDS = ['add', 'move', 'hide', 'show', 'remove', 'undo'];   // written by the server only
const TEXT_MAX = 40, NAME_MAX = 200, STEP_MAX = 16 * 1024, KNEW_MAX = 8 * 1024, DEPTH_MAX = 64;
const KEEP_MS = 24 * 60 * 60 * 1000;   // how long a removed asset can be brought back
const WRITTEN = ['n', 'at', 't', 'kind', 'item', 'before', 'after', 'undoes'];   // of a change: the server's to say, so not taken from a request

/** What a request got wrong: a plain message for the answer, and its `status`. */
export class StepError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const bytes = (v) => Buffer.byteLength(JSON.stringify(v));
function text(v, name, max = TEXT_MAX) {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string' || v.length > max) throw new StepError(`${name} must be a text of at most ${max} characters`);
  return v;
}
/** `who`: a short lowercase word. */
function word(v) {
  if (v === undefined || v === null) return WHO.program;
  if (typeof v !== 'string' || !/^[a-z][a-z0-9_-]{0,19}$/.test(v)) throw new StepError('who must be a lowercase word of at most 20 characters');
  return v;
}
/** Refuses a value that is nested so deep that writing it as JSON would fail. */
function shallow(v, left = DEPTH_MAX) {
  if (!v || typeof v !== 'object') return;
  if (!left) throw new StepError(`a step or a header may be nested at most ${DEPTH_MAX} deep`);
  for (const k of Object.keys(v)) shallow(v[k], left - 1);
}
/** The keys that every step shares, checked. */
function common(o) {
  shallow(o);
  if (bytes(o) > STEP_MAX) throw new StepError(`a step may hold at most ${STEP_MAX / 1024} KB`);
  const { request, who, knew, ...rest } = o;
  if (knew !== undefined && knew !== null && !isObject(knew)) throw new StepError('knew must be a JSON object');
  if (knew && bytes(knew) > KNEW_MAX) throw new StepError(`knew may hold at most ${KNEW_MAX / 1024} KB`);
  return { request: text(request, 'request'), who: word(who), knew: knew || {}, rest };
}
/** The `step` that comes with a change: an object, or its JSON text in a multipart field. */
export function parseMeta(v = {}) {
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch { v = null; } }
  if (!isObject(v)) throw new StepError('step must be a JSON object');
  const { rest, ...meta } = common(v), { on, relation, ...extra } = rest;
  if (on !== undefined) meta.on = text(on, 'on', NAME_MAX);
  if (relation !== undefined) meta.relation = text(relation, 'relation', NAME_MAX);
  if (extra.closes !== undefined && extra.closes !== null && !Number.isInteger(extra.closes)) throw new StepError('closes must be the number of a step');
  for (const k of WRITTEN) delete extra[k];
  return { ...meta, extra };
}
const sameTransform = (a, b) => isPlaced(a) === isPlaced(b) && (!isPlaced(a) || ['x', 'y', 'z', 'rotX', 'rotY', 'rotZ', 'scale'].every((k) => a[k] === b[k]));

const LISTS = ['timeLayers', 'perspectives'];

/**
 * @param {object} o
 * @param {import('node:sqlite').DatabaseSync} o.db
 * @param {<T>(fn: () => T) => T} o.tx runs fn in one transaction; called inside another it joins that one
 * @param {object} o.assets the plain asset functions of server/db.js, which write no steps
 * @param {{ timeLayers: object, perspectives: object }} o.groups the functions of server/layers.js for each kind
 * @param {(projectId: string, assetId: string) => string[]} o.notesOn ids of the notes on an asset
 * @param {() => string} o.now
 */
export function createSteps({ db, tx, assets, groups, notesOn, now }) {
  const q = {
    last: db.prepare(`SELECT COALESCE(MAX(n), 0) AS n FROM steps WHERE project_id = ?`),
    insert: db.prepare(`INSERT INTO steps (project_id, n, at, t, kind, who, request, item, before, after, undoes, knew, extra) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    header: db.prepare(`INSERT INTO steps (project_id, at, session, header) VALUES (?, ?, ?, ?)`),
    get: db.prepare(`SELECT * FROM steps WHERE project_id = ? AND n = ?`),
    list: db.prepare(`SELECT * FROM steps WHERE project_id = ? AND n > ? ORDER BY n`),
    all: db.prepare(`SELECT * FROM steps WHERE project_id = ? ORDER BY id`),
    changes: db.prepare(`SELECT * FROM steps WHERE project_id = ? AND kind IN ('add', 'move', 'hide', 'show', 'remove', 'undo') ORDER BY n`),
    newestHeader: db.prepare(`SELECT * FROM steps WHERE project_id = ? AND header IS NOT NULL ORDER BY id DESC LIMIT 1`),
    taken: db.prepare(`UPDATE steps SET taken = ? WHERE project_id = ? AND n = ?`),
    drawn: db.prepare(`UPDATE steps SET t = ? WHERE project_id = ? AND n = ? AND t IS NULL`),
  };
  const json = (t) => (t === null ? null : JSON.parse(t));
  const stepRow = (r) => ({
    n: r.n, t: r.t, at: r.at, kind: r.kind, who: r.who, request: r.request, item: r.item, before: json(r.before), after: json(r.after),
    ...(r.undoes === null ? {} : { undoes: r.undoes }), ...JSON.parse(r.extra), knew: JSON.parse(r.knew),
  });
  /** An asset as a step tells it. An asset that has no place yet has null for place, turn and size. */
  function stateOf(a) {
    const t = a.transform, placed = isPlaced(t);
    return { name: a.name, on: a.on, relation: a.relation, pos: placed ? [t.x, t.y, t.z] : null, rot: placed ? [t.rotX, t.rotY, t.rotZ] : null, scale: placed ? t.scale : null, visible: a.visible, timeLayers: a.timeLayers, perspectives: a.perspectives };
  }
  function write(projectId, kind, { who, request, knew, extra = {} }, { t = null, item = null, before = null, after = null, undoes = null } = {}) {
    const n = q.last.get(projectId).n + 1, j = (v) => (v === null || v === undefined ? null : JSON.stringify(v));
    q.insert.run(projectId, n, now(), t, kind, who, request, item, j(before), j(after), undoes, JSON.stringify(knew), JSON.stringify(extra));
    return stepRow(q.get.get(projectId, n));
  }
  // `taken` holds the number of the undo that took a step back, and is null while the step stands. Taking back an undo makes
  // the step it took back stand again, and so on down the chain.
  function take(projectId, s, by) { q.taken.run(by, projectId, s.n); if (s.undoes !== null) stand(projectId, q.get.get(projectId, s.undoes)); }
  function stand(projectId, s) { q.taken.run(null, projectId, s.n); if (s.undoes !== null) take(projectId, q.get.get(projectId, s.undoes), s.n); }
  /** The first placing of an asset that came without a place belongs to its adding, and is not taken back by itself. One that changed something else too is a change like any other: taking it back leaves the place. */
  function firstPlacing(s) {
    if (s.kind !== 'move') return false;
    const [before, after] = [s.before, s.after].map((t) => JSON.parse(t)), rest = ({ name, pos, rot, scale, ...r }) => JSON.stringify(r);
    return before.pos === null && after.pos !== null && rest(before) === rest(after);
  }

  /** The step that an undo takes back: the one named, or the newest change that stands. */
  function toTakeBack(projectId, undoes) {
    const changes = q.changes.all(projectId);
    if (!undoes) {
      const s = changes.findLast((c) => c.kind !== 'undo' && c.taken === null && !firstPlacing(c) && assets.getKept(projectId, c.item));   // what was deleted for good is passed over
      if (!s) throw new StepError('nothing is left to take back', 409);
      return s;
    }
    const s = changes.find((c) => c.n === undoes);
    if (!s) throw q.get.get(projectId, undoes) ? new StepError(`step ${undoes} is no change of the room`, 409) : new StepError(`there is no step ${undoes}`, 404);
    if (s.taken !== null) throw new StepError(`step ${undoes} was taken back already, by step ${s.taken}`, 409);
    if (firstPlacing(s)) throw new StepError(`step ${undoes} is the first placing of an asset that came without a place: take back its adding instead`, 409);
    // A later undo counts only when it took back something from before this step. Else it and that something cancel out.
    const later = changes.findLast((c) => c.n > s.n && c.item === s.item && c.taken === null && !firstPlacing(c) && (c.kind !== 'undo' || c.undoes < s.n));
    if (later) throw new StepError(`step ${later.n} changed the same thing later and still stands`, 409);
    return s;
  }

  return {
    /** Adds an asset. Returns { asset, step }. */
    add: (projectId, asset, meta) => tx(() => {
      let a = assets.create(projectId, asset);
      if (meta.on || meta.relation) a = assets.relate(projectId, a.id, { on: meta.on ?? null, relation: meta.relation ?? null });
      return { asset: a, step: write(projectId, 'add', meta, { item: a.id, after: stateOf(a) }) };
    }),
    /**
     * Changes an asset. Returns null when there is none, else { asset, step, moved }: `step` is null when nothing changed
     * that a step tells (only the name, the options or the order, or the same place again); `moved` is as in assets.update.
     */
    change: (projectId, id, patch, meta) => tx(() => {
      const cur = assets.get(projectId, id), moved = [];
      if (!cur) return null;
      const on = meta.on === undefined ? cur.on : meta.on, relation = meta.relation === undefined ? cur.relation : meta.relation;
      const related = on !== cur.on || relation !== cur.relation;
      const regrouped = LISTS.some((k) => patch[k] !== undefined && !sameGroups(patch[k], cur[k]));
      const kind = related || regrouped || (patch.transform && !sameTransform(patch.transform, cur.transform)) ? 'move'
        : patch.visible !== undefined && patch.visible !== cur.visible ? (patch.visible ? 'show' : 'hide') : null;
      assets.update(projectId, id, patch, moved);
      if (related) assets.relate(projectId, id, { on, relation });
      const a = assets.get(projectId, id);
      return { asset: a, moved, step: kind && write(projectId, kind, meta, { item: id, before: stateOf(cur), after: stateOf(a) }) };
    }),
    /**
     * Removes an asset: it is kept and marked, so that it can come back. With `purge` it is deleted for good, also when it
     * was removed before; then no step is written, because the room does not change. Returns null when there is no such
     * asset, else { asset, step }.
     */
    remove: (projectId, id, meta, { purge = false } = {}) => tx(() => {
      const cur = assets.get(projectId, id), a = cur || (purge ? assets.getKept(projectId, id) : null);
      if (!a) return null;
      if (purge) assets.purge(projectId, id); else assets.remove(projectId, id);
      return { asset: a, step: cur ? write(projectId, 'remove', meta, { item: id, before: stateOf(cur) }) : null };
    }),
    /**
     * A step from outside, of any kind that is not the server's. Every key that is not known here is kept as sent. An `end`
     * deletes for good what is removed and kept, and says how many in `cleared`. Returns { step, cleared }: the assets deleted.
     */
    post: (projectId, body) => {
      if (!isObject(body)) throw new StepError('a step must be a JSON object');
      const { rest, ...meta } = common(body), { n: _n, at: _at, kind, t = null, item, before = null, after = null, ...extra } = rest;
      if (typeof kind !== 'string' || !kind || kind.length > TEXT_MAX) throw new StepError(`kind must be a text of at most ${TEXT_MAX} characters`);
      if (SERVER_KINDS.includes(kind)) throw new StepError(`the server writes "${kind}" itself, when the room changes`);
      if (t !== null && !Number.isFinite(t)) throw new StepError('t must be a number of milliseconds or null');
      const about = text(item, 'item', NAME_MAX);
      return tx(() => {
        let cleared = [];
        if (kind === 'end') {
          if (extra.state === undefined) extra.state = assets.list(projectId).map(stateOf);
          cleared = assets.clear(now(), projectId);
          extra.cleared = cleared.length;
        }
        return { step: write(projectId, kind, { ...meta, extra }, { t, item: about, before, after }), cleared };
      });
    },
    header: (projectId, body) => {
      if (!isObject(body)) throw new StepError('the header must be a JSON object');
      shallow(body);
      const session = text(body.session, 'session', NAME_MAX), at = now();
      q.header.run(projectId, at, session, JSON.stringify(body));
      return { at };
    },
    /** Takes back a change. Returns { step, notes }: `notes` are the ids of the notes that moved, came or went. */
    undo: (projectId, body) => {
      if (!isObject(body)) throw new StepError('an undo must be a JSON object');
      const { undoes, ...given } = body, meta = parseMeta(given);
      if (undoes !== undefined && undoes !== null && !(Number.isInteger(undoes) && undoes > 0)) throw new StepError('undoes must be the number of a step');
      return tx(() => {
        const s = toTakeBack(projectId, undoes), kept = assets.getKept(projectId, s.item);
        if (!kept) throw new StepError(`step ${s.n} cannot be taken back: the thing was deleted for good`, 409);
        const was = assets.get(projectId, s.item), target = json(s.before), notes = [];
        if (!target) assets.remove(projectId, s.item);
        else {
          if (!was) assets.bringBack(projectId, s.item);
          const [x, y, z] = target.pos || [], [rotX, rotY, rotZ] = target.rot || [];
          const transform = target.pos ? { scale: target.scale, rotX, rotY, rotZ, x, y, z, pointSize: kept.transform.pointSize ?? 0.01 } : kept.transform;   // a state from before the asset had a place: it keeps the one it has, and its notes with it
          // A state from before the lists has neither key: the asset keeps the ones it has. A group that was deleted since is left out.
          const lists = Object.fromEntries(LISTS.filter((k) => k in target).map((k) => [k, groups[k].known(projectId, target[k])]));
          assets.update(projectId, s.item, { transform, visible: target.visible, ...lists }, notes);
          assets.relate(projectId, s.item, { on: target.on, relation: target.relation });
        }
        const a = assets.get(projectId, s.item);
        if (!was !== !a) notes.push(...notesOn(projectId, s.item));
        const step = write(projectId, 'undo', meta, { item: s.item, before: was && stateOf(was), after: a && stateOf(a), undoes: s.n });
        take(projectId, s, step.n);
        return { step, notes: [...new Set(notes)] };
      });
    },
    /**
     * A page tells when it first drew a change. With a header, only the page that the newest header names is heard: each
     * page has a clock of its own, and one session's times must be of one clock. The first report stays. Returns the step's
     * time, or undefined when there is no such change.
     */
    drawn: (projectId, n, body) => {
      const { session, t } = isObject(body) ? body : {};
      if (typeof session !== 'string' || !session) throw new StepError('session must be the session id of the page');
      if (typeof t !== 'number' || !Number.isFinite(t) || t < 0) throw new StepError('t must be a number of milliseconds');
      const s = Number.isInteger(n) ? q.get.get(projectId, n) : undefined;
      if (!s || !SERVER_KINDS.includes(s.kind)) return undefined;
      const header = q.newestHeader.get(projectId);
      if (!header || header.session === session) q.drawn.run(t, projectId, n);
      return q.get.get(projectId, n).t;
    },
    /** Deletes for good, in every project, what was removed longer ago than it is kept. Returns those assets. `ms`: the time now. */
    clearOld: (ms = Date.now()) => tx(() => assets.clear(new Date(ms - KEEP_MS).toISOString())),
    list: (projectId, after = 0) => ({ steps: q.list.all(projectId, after).map(stepRow), last: q.last.get(projectId).n }),
    /**
     * One session as lines: its header, then every step up to its last `end`, or up to another session's header. A step that
     * something else wrote in between is in it, so the numbers have no gap. Null when no header names the session.
     * Each line comes as { header, line }: only the server knows for sure which of them a program sent as a header.
     */
    session: (projectId, name) => {
      const rows = q.all.all(projectId), newest = q.newestHeader.get(projectId);
      if (!newest) return null;
      const of = name ?? newest.session, mine = (r) => r.header !== null && r.session === of;
      const from = rows.findIndex(mine), lastMine = rows.findLastIndex(mine);
      if (from < 0) return null;
      const other = rows.findIndex((r, i) => i > lastMine && r.header !== null), stop = other < 0 ? rows.length : other;
      const end = rows.findLastIndex((r, i) => i > lastMine && i < stop && r.kind === 'end');
      return rows.slice(from, end < 0 ? stop : end + 1).filter((r) => r.header === null || mine(r)).map((r) => (r.header === null ? { header: false, line: stepRow(r) } : { header: true, line: JSON.parse(r.header) }));
    },
  };
}
