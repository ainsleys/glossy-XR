// The voice-free form of what the server gives out, for publishing: `?voice=0` on the exports, the session log, the
// steps, the chat and the labels. It holds no address of a recording, no loudness and no name of a person, and leaves out
// what was withdrawn. The words stay as they are: they are the content, and nothing here reads them. docs/SCHEMA.md,
// "Voice-free form", describes it for each address.
//
// A field that the server knows is taken over by name. What a page or a program sent in a shape of its own (event data, a
// step's `knew`, a header, a remark) is walked: a key that holds sound is dropped, and a text loses names and recordings.

export const FORM = 'voice-free';

const SOUND = new Set(['audio', 'audiourl', 'audio_url', 'clip', 'levels', 'level', 'loudness', 'rms']);   // keys, in lower case
const WORDS = new Set(['text', 'transcript', 'words', 'w', 'prompt']);        // what somebody said or asked: kept as it is
const FIXED = new Set(['kind', 'action', 'state', 'type']);                   // values from a list, never a name
const RECORDING = [/\/(session-)?audio(\/|\?|$)/i, /\/proposals\/[^/]+\/audio\b/i, /\.(webm|ogg|oga|opus|m4a|mp3|wav|aac|flac)(?![\p{L}\p{N}])/iu];
/** Whether a text without spaces is the address or the file name of a recording. A model's file is none: a video in the room may end in .webm. */
const isRecording = (s) => !/\/models\//.test(s) && RECORDING.some((r) => r.test(s));
const NAME_PARAM = /(^|[?&#;])[\w.-]*(?:name|author)=([^&#;\s"']*)/gi;         // a name in a page's address

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const fold = (name) => name.normalize('NFC').trim().toLowerCase();
const quoted = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const decoded = (s) => { try { return decodeURIComponent(s.replace(/\+/g, ' ')); } catch { return s; } };
/** The ways one name is written: as given, taken apart into letters and marks, in an address, and in the file name of an upload (safeName in server/index.js). */
const spellings = (name) => [name.normalize('NFC'), name.normalize('NFD')].flatMap((n) => [n, encodeURIComponent(n), encodeURIComponent(n).replace(/%20/g, '+'), n.replace(/[^\w.\-]+/g, '_')]).filter((s) => /[\p{L}\p{N}]/u.test(s));

/** The names in the page addresses that a project's sessions began with. `sessions`: the rows of events.sessions in server/db.js. */
export const namesInAddresses = (sessions) => sessions.flatMap((s) => (typeof s.href === 'string' ? [...s.href.matchAll(NAME_PARAM)].map((m) => decoded(m[2])) : []));

/**
 * @param {object} o
 * @param {object[]} o.notes every note that the file may speak of, as records; the codes follow the order of their times
 * @param {string[]} o.others other names that may occur: reviewers, and names in page addresses
 * @param {(note: object) => string | undefined} o.sessionOf the session in which a note was recorded, when the log tells
 */
export function createVoiceFree({ notes, others = [], sessionOf }) {
  const withdrawn = notes.filter((n) => !n.consent), withdrawnIds = new Set(withdrawn.map((n) => n.id));
  const codes = new Map(), known = new Map();                                 // folded name -> code; folded spelling -> code
  const inTime = notes.toSorted((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
  for (const name of [...inTime.filter((n) => n.consent), ...inTime.filter((n) => !n.consent)].map((n) => n.author).concat(others)) {
    if (typeof name !== 'string' || !name.trim()) continue;
    if (!codes.has(fold(name))) codes.set(fold(name), `P${codes.size + 1}`);
    for (const s of spellings(name.trim())) if (!known.has(fold(s))) known.set(fold(s), { s, code: codes.get(fold(name)) });
  }
  const written = [...known.values()].map((k) => k.s).sort((a, b) => b.length - a.length);     // the longest first: a name may hold another
  // whole names only; an escaped character of an address (%20) may stand right before one
  const anyName = written.length ? new RegExp(`(?:(?<![\\p{L}\\p{N}])|(?<=%[0-9a-f]{2}))(?:${written.map(quoted).join('|')})(?![\\p{L}\\p{N}\\p{M}])`, 'giu') : null;

  const code = (name) => (typeof name === 'string' && name.trim() ? codes.get(fold(name)) ?? 'P?' : null);
  function names(s) {
    if (typeof s !== 'string') return s;
    const out = s.replace(NAME_PARAM, (_all, before, name) => `${before}who=${code(decoded(name)) ?? ''}`);
    return anyName ? out.replace(anyName, (hit) => known.get(fold(hit))?.code ?? 'P?') : out;
  }
  const noRecording = (s) => s.replace(/\S+/g, (part) => (isRecording(part) ? '(recording)' : part));
  /** A value of any shape without sound and names. `keepNames` for what is words throughout. */
  function walk(v, key = '', keepNames = false) {
    if (typeof v === 'string') return WORDS.has(key) || FIXED.has(key) ? v : keepNames ? noRecording(v) : names(noRecording(v));
    if (Array.isArray(v)) return v.map((e) => walk(e, key, keepNames));
    if (!isObject(v)) return v;
    return Object.fromEntries(Object.entries(v).filter(([k]) => !SOUND.has(k.toLowerCase())).map(([k, x]) => [names(k), walk(x, k, keepNames)]));
  }

  const asset = (a) => ({ ...a, name: names(a.name), url: names(a.url), on: names(a.on), relation: names(a.relation) });
  const state = (s) => (isObject(s) ? { ...walk(s), ...('name' in s ? { name: names(s.name) } : {}) } : walk(s));   // an asset's name may end as a recording's does
  const review = (r) => r && { ...walk(r), by: code(r.by) };
  // A remark is read out of the recording of a whole session, so it may hold the words of a withdrawn note. Which remark
  // does is not stored: every remark of that session is left out, and every one of the project when the log does not tell the session.
  const closed = new Map();                                                   // project -> its sessions with a withdrawn note; null for all
  for (const n of withdrawn) {
    const session = sessionOf(n);
    if (!session) closed.set(n.project, null);
    else if (closed.get(n.project) !== null) closed.set(n.project, (closed.get(n.project) || new Set()).add(session));
  }

  return {
    code,
    project: (p) => ({
      ...p, name: names(p.name), assets: p.assets.map(asset),
      script: p.script && { ...walk({ ...p.script, questions: undefined }), questions: walk(p.script.questions, '', true) },
    }),
    /** A note as a record, for the native export and for EDM. A withdrawn one keeps `consent: false`; the caller leaves it out. */
    note: (n) => {
      const { audioUrl, levels, ...rest } = n;
      return {
        ...rest, author: code(n.author), layer: walk(n.layer), anchor: walk(n.anchor), period: walk(n.period),
        parent: withdrawnIds.has(n.parent) ? null : n.parent,
        links: (n.links || []).filter((l) => !isRecording(l.url || '')).map((l) => walk(l)),
      };
    },
    /** The proposals that may be given out: none of a session that holds a withdrawn note. */
    openProposals: (list) => list.filter((p) => !closed.has(p.project) || (closed.get(p.project) !== null && !closed.get(p.project).has(p.session))),
    proposal: (p) => ({ ...walk(p), review: review(p.review), blindReview: review(p.blindReview) }),
    label: (l) => ({ ...walk(l), reviewer: code(l.reviewer), later: l.later && { ...walk(l.later), reviewer: code(l.later.reviewer) } }),
    /** The session log without the voice samples and without the lines that name a withdrawn note. */
    events: (list) => list.filter((e) => e.kind !== 'session:voice-sample' && ![...withdrawnIds].some((id) => JSON.stringify(e.data).includes(id))).map((e) => ({ ...e, data: walk(e.data) })),
    session: (s) => walk(s),
    /** A step, or a header (which has no `n`). */
    step: (s) => ({
      ...walk(s), ...('before' in s ? { before: state(s.before) } : {}), ...('after' in s ? { after: state(s.after) } : {}),
      ...(Array.isArray(s.state) ? { state: s.state.map(state) } : {}),
    }),
    message: ({ audioUrl, ...m }) => walk(m),
  };
}
