// Time layers and perspectives: two kinds of named group in a project, to which its notes and its assets belong. A time
// layer says when a thing is shown, a perspective from which side. Both are stored alike, so one set of functions serves
// both. docs/SCHEMA.md, "Time layers and perspectives", describes the records.
//
// A note and an asset hold a list of ids for each kind. null: nobody has said. An empty list: somebody said "always".
// Both mean that the thing always belongs, and they stay two different values.
import { randomUUID } from 'node:crypto';

/** What a request got wrong: a plain message for the answer, and its `status`. */
export class LayerError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }

export const PER_PROJECT = 200, PER_THING = 50;   // of each kind
const NAME_MAX = 120, DESCRIPTION_MAX = 2000, LANGUAGES_MAX = 20, SORT_MAX = 1e9;
/** A language: two or three small letters, then a script and a region when they matter (tr, zh-Hans, pt-BR), in this letter case only, so that one language is not named twice. */
const LANGUAGE = /^[a-z]{2,3}(-[A-Z][a-z]{3})?(-([A-Z]{2}|\d{3}))?$/;

export const json = (v) => (v === null || v === undefined ? null : JSON.stringify(v));
export const parsed = (t) => (t === null || t === undefined ? null : JSON.parse(t));
/** A list as a request gives it, also as JSON text: null, or its entries, each once. undefined when it is neither. */
function idsOf(v) {
  if (typeof v === 'string') try { v = JSON.parse(v); } catch { return undefined; }
  return v === null ? null : Array.isArray(v) ? [...new Set(v)] : undefined;
}
/** An entry of a list, for a message. Anything but a text is only named by its type: it may be nested too deep to be written. */
const shown = (id) => (typeof id === 'string' ? JSON.stringify(id.slice(0, 80)) : typeof id);
/** Whether two lists name the same groups, in any order. null and the empty list differ. */
export const sameGroups = (a, b) => (a === null || b === null ? a === b : a.length === b.length && a.every((id) => b.includes(id)));

/** Temporal reference: { from, to, label } with free-form strings (years, dates, "always"); null clears it. */
export function parsePeriod(v) {
  if (v === undefined) return undefined;
  if (v === null || v === '' || v === 'null') return null;
  const o = typeof v === 'string' ? JSON.parse(v) : v;
  if (!o || typeof o !== 'object') throw new Error('period must be an object');
  const str = (k) => (o[k] === undefined || o[k] === null ? undefined : String(o[k]).trim().slice(0, 60) || undefined);
  const out = { from: str('from'), to: str('to'), label: str('label') };
  if (!out.from && !out.to && !out.label) return null;
  return out;
}

function text(v, field, max) {
  if (typeof v !== 'string' || !v.trim() || v.trim().length > max || v.includes('\0')) throw new LayerError(`${field} must be a text of 1 to ${max} characters`);
  return v.trim();
}
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
/** Names by language: { tr: 'Sabah' }. An empty object is none. */
function namesOf(v) {
  if (v === null) return null;
  if (!isObject(v)) throw new LayerError('names must be an object of names by language, such as {"tr":"Sabah"}, or null');
  const entries = Object.entries(v);
  if (entries.length > LANGUAGES_MAX) throw new LayerError(`names may hold at most ${LANGUAGES_MAX} languages`);
  for (const [code] of entries) if (!LANGUAGE.test(code)) throw new LayerError(`names: "${code.slice(0, 20)}" is not a language code such as tr, zh-Hans or pt-BR`);
  return entries.length ? Object.fromEntries(entries.map(([code, name]) => [code, text(name, `names.${code}`, NAME_MAX)])) : null;
}
/** The period of a layer. Stricter than a note's, where a recording hangs on it: a key or a value that would be lost is refused. */
function periodOf(v) {
  if (v === null) return null;
  if (!isObject(v)) throw new LayerError('period must be an object with from, to and label, or null');
  for (const [k, x] of Object.entries(v)) {
    if (!['from', 'to', 'label'].includes(k)) throw new LayerError(`period: it has from, to and label, and no "${k.slice(0, 20)}"`);
    if (x !== null && !Number.isFinite(x) && (typeof x !== 'string' || x.trim().length > 60 || x.includes('\0'))) throw new LayerError(`period.${k} must be a text of at most 60 characters`);
  }
  return parsePeriod(v);
}
/** What a request says of a time layer or a perspective, checked. `whole`: it makes a new one, so it needs a name. */
export function parseGroup(key, body, { whole = false } = {}) {
  if (!isObject(body)) throw new LayerError('the body must be a JSON object');
  const out = {};
  if (whole || body.name !== undefined) out.name = text(body.name, 'name', NAME_MAX);
  if (body.names !== undefined) out.names = namesOf(body.names);
  if (body.sort !== undefined) {
    if (!Number.isInteger(body.sort) || Math.abs(body.sort) > SORT_MAX) throw new LayerError(`sort must be a whole number of at most ${SORT_MAX} either way`);
    out.sort = body.sort;
  }
  if (key === 'timeLayers' && body.period !== undefined) out.period = periodOf(body.period);
  if (key === 'perspectives' && body.description !== undefined) out.description = body.description === null ? null : text(body.description, 'description', DESCRIPTION_MAX);
  return out;
}

/**
 * The functions for one kind of group.
 * @param {object} o
 * @param {import('node:sqlite').DatabaseSync} o.db
 * @param {<T>(fn: () => T) => T} o.tx runs fn in one transaction
 * @param {(projectId: string) => void} o.touch marks the project as changed
 * @param {'time_layers' | 'perspectives'} o.table also the name of the column with the list, on annotations and on assets
 * @param {string} o.word what one is called in a message
 * @param {string} o.field the name of the list in a request and in a record
 * @param {{ key: string, column: string, read: (t: string | null) => any, write: (v: any) => string | null }} o.own the field that the other kind does not have
 */
export function createGroups({ db, tx, touch, table, word, field, own }) {
  const using = (rows) => `SELECT COUNT(*) AS n FROM ${rows} t WHERE t.project_id = ?1 AND EXISTS (SELECT 1 FROM json_each(t.${table}) WHERE value = ?2)`;
  const q = {
    list: db.prepare(`SELECT * FROM ${table} WHERE project_id = ? ORDER BY sort, created_at, id`),
    get: db.prepare(`SELECT * FROM ${table} WHERE id = ? AND project_id = ?`),
    counts: db.prepare(`SELECT COUNT(*) AS n, COALESCE(MAX(sort), -1) + 1 AS next FROM ${table} WHERE project_id = ?`),
    insert: db.prepare(`INSERT INTO ${table} (id, project_id, name, names, ${own.column}, sort, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`),
    update: db.prepare(`UPDATE ${table} SET name = ?, names = ?, ${own.column} = ?, sort = ? WHERE id = ? AND project_id = ?`),
    remove: db.prepare(`DELETE FROM ${table} WHERE id = ? AND project_id = ?`),
    notes: db.prepare(using('annotations')),
    assets: db.prepare(`${using('assets')} AND t.removed_at IS NULL`),
    removedAssets: db.prepare(`${using('assets')} AND t.removed_at IS NOT NULL AND t.clearing_at IS NULL`),
  };
  const row = (r) => (r ? { id: r.id, project: r.project_id, name: r.name, names: parsed(r.names), [own.key]: own.read(r[own.column]), sort: r.sort } : null);
  const groups = {
    list: (projectId) => q.list.all(projectId).map(row),
    get: (projectId, id) => row(q.get.get(id, projectId)),
    /** Without `sort` the new one comes last. */
    create: (projectId, g) => tx(() => {
      const { n, next } = q.counts.get(projectId), id = randomUUID().slice(0, 8);
      if (n >= PER_PROJECT) throw new LayerError(`a project may have at most ${PER_PROJECT} ${word}s`);
      q.insert.run(id, projectId, g.name, json(g.names), own.write(g[own.key]), g.sort ?? Math.min(next, SORT_MAX), new Date().toISOString());
      touch(projectId);
      return groups.get(projectId, id);
    }),
    /** Changes the fields that `patch` has. Returns null when there is no such group. */
    update: (projectId, id, patch) => {
      const cur = groups.get(projectId, id);
      if (!cur) return null;
      const g = { ...cur, ...patch };
      q.update.run(g.name, json(g.names), own.write(g[own.key]), g.sort, id, projectId);
      touch(projectId);
      return groups.get(projectId, id);
    },
    /** How many notes and assets belong to it. `removedAssets` are out of the room and kept, so they may come back. */
    uses: (projectId, id) => ({ notes: q.notes.get(projectId, id).n, assets: q.assets.get(projectId, id).n, removedAssets: q.removedAssets.get(projectId, id).n }),
    /** Deletes it unless something belongs to it. Returns null when there is no such group, else { deleted, uses }. */
    remove: (projectId, id) => tx(() => {
      if (!groups.get(projectId, id)) return null;
      const uses = groups.uses(projectId, id), deleted = !Object.values(uses).some(Boolean);
      if (deleted) { q.remove.run(id, projectId); touch(projectId); }
      return { deleted, uses };
    }),
    /** The list without the ids that the project does not have. When none is left the answer is null: an empty list would say "always", and nobody said that. */
    known: (projectId, ids) => {
      const kept = ids && ids.filter((id) => typeof id === 'string' && q.get.get(id, projectId));
      return ids?.length && !kept.length ? null : kept;
    },
    /** The list of a change or an upload, checked: undefined when none was sent. One id that the project does not have refuses it. */
    asked: (projectId, v) => {
      if (v === undefined) return undefined;
      const ids = idsOf(v);
      if (ids === undefined) throw new LayerError(`${field} must be a list of ids, or null`);
      if (ids?.length > PER_THING) throw new LayerError(`${field} may hold at most ${PER_THING} ids`);
      const strange = ids?.find((id) => typeof id !== 'string' || !q.get.get(id, projectId));
      if (strange !== undefined) throw new LayerError(`${field}: this project has no ${word} ${shown(strange)}`);
      return ids;
    },
    /** The list of a note that arrives. A recording is not lost for a label: what cannot be used is left out, and `ignored` is told about it. */
    arriving: (projectId, v, ignored) => {
      if (v === undefined || v === '') return null;
      const ids = idsOf(v);
      if (ids === undefined) { ignored('it is no list of ids'); return null; }
      const kept = groups.known(projectId, ids)?.slice(0, PER_THING) ?? null, left = (ids || []).filter((id) => !kept?.includes(id));
      if (left.length) ignored(`${left.length} of its ids left out: ${left.slice(0, 5).map(shown).join(', ')}`);
      return kept;
    },
    word, field,
  };
  return groups;
}
