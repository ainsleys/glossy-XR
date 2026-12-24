// The voice-free form of what the server gives out, for publishing: `?voice=0` on the exports, the session log, the
// steps, the chat and the labels. It holds no address of a recording, no loudness and no name of a person, and leaves out
// what was withdrawn. The words stay as they are: they are the content, and nothing here reads them. docs/SCHEMA.md,
// "Voice-free form", describes it for each address.
//
// A field that the server knows is taken over by name. What a page or a program sent in a shape of its own (event data, a
// step's `knew`, a header, a remark) is walked: a key that holds sound is dropped, and a text loses names and recordings.
//
// `?voice=0&movement=0` goes one level further: nothing that records how a body moved. The samples of a head or a hand can
// come under any key, in any shape, so there the rule is turned round. What may stay is listed below, and the rest goes:
// an event or a key that somebody adds later is left out until it is listed.

/** What a file says of itself, by level. */
export const FORMS = { voice: 'voice-free', movement: 'voice-and-movement-free' };

const keys = (s) => s.split(' ');
const OF_NOTE = ['pose', 'poseSource', 'hands', 'nearObjects'];               // the samples, what they are, and the angles to the head ray
const OF_REMARK = keys('id project session t0 t1 text words blind proposal madeBy loadedAt rev inFile revealed state review blindReview');
const OF_PROPOSAL = keys('kind keep object ranked asset relation confidence');
const OF_STEP = keys('n t at kind who request item before after undoes text closes stays state cleared');
const OF_STATE = keys('name on relation pos rot scale visible timeLayers perspectives');              // where a thing of the room is, not a person
const OF_GROUP = keys('id project name names period description sort'), OF_PERIOD = keys('from to label');   // a time layer or a perspective of the project
const OF_SESSION = keys('session started ended events ua visitor viewport href');
// The session log. Not here, because each tells what a head or a hand did: input:*, move, pinch, record:start-unseen.
const OF_EVENT = {
  'session:start': keys('ua visitor viewport href'), 'session:end': [], 'project:open': keys('id name assets'), 'xr:start': [], 'xr:end': [],
  'model:load': keys('asset type fetch parse index draw total gap bytes vertices triangles meshes textures texture_max'),
  'fog:timeout': ['id'], 'fog:refused': keys('id why'), 'fog:splats': ['covered'], error: keys('message source'), 'consent:reset': ['project'],
  'mic:ready': ['via'], 'mic:error': ['error'], 'mic:ended': ['recording'], 'mic:settings': keys('echoCancellation noiseSuppression autoGainControl channelCount sampleRate labelKind agc'),
  'record:start': keys('source question layer presenting'), 'record:blocked': keys('reason via error'), 'record:end': keys('reason source durationMs'),
  'record:saved': keys('id source durationMs quiet objectId reply question'), 'record:discarded': keys('reason source durationMs error'),
  'session-audio:start': keys('part t0 mime'), 'session-audio:lost': keys('part seq error'), 'transcribe:fallback': keys('id from to reason error'),
  'chat:open': [], 'chat:listen': ['via'], 'chat:sent': keys('id ms'), 'chat:received': ['id'], 'chat:discarded': keys('reason ms'), 'chat:cap': ['ms'],
  'chat:spoken': keys('id ms'), 'chat:spoken-failed': keys('id error'), 'chat:spoken-stuck': keys('id context'),
  'play:start': ['id'], 'play:stop': keys('id reason'), 'question:ask': keys('index result'), 'question:step': ['index'], stats: keys('presenting recording fps'), control: ['action'],
};

const SOUND = new Set(['audio', 'audiourl', 'audio_url', 'clip', 'levels', 'level', 'loudness', 'rms']);   // keys, in lower case
const WORDS = new Set(['text', 'transcript', 'words', 'w', 'prompt']);        // what somebody said or asked: kept as it is
const FIXED = new Set(['kind', 'action', 'state', 'type']);                   // values from a list, never a name
const RECORDING = [/\/(session-)?audio(\/|\?|$)/i, /\/proposals\/[^/]+\/audio\b/i, /\.(webm|ogg|oga|opus|m4a|mp3|wav|aac|flac)(?![\p{L}\p{N}])/iu];
/** Whether a text without spaces is the address or the file name of a recording. A model's file is none: a video in the room may end in .webm. */
const isRecording = (s) => !/\/models\//.test(s) && RECORDING.some((r) => r.test(s));
const IMAGE = /\.(png|jpe?g|webp|avif|gif)(?![\p{L}\p{N}])/iu;                 // in the name of a file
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
 * @param {object[]} o.assets every asset of the projects, also the removed ones that are kept
 * @param {(note: object) => string | undefined} o.sessionOf the session in which a note was recorded, when the log tells
 * @param {boolean} o.still whether movement is left out too
 */
export function createVoiceFree({ notes, others = [], assets = [], sessionOf, still = false }) {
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

  const pick = (o, allowed) => (still && isObject(o) ? Object.fromEntries(Object.entries(o).filter(([k]) => allowed.includes(k))) : o);
  /** Of an object in a shape of its own: its texts and yes-or-no values. Movement is numbers. */
  const plain = (o) => (still && isObject(o) ? Object.fromEntries(Object.entries(o).filter(([, v]) => ['string', 'boolean'].includes(typeof v))) : o);
  /** Of a listed key, the value when it is a single one: no object and no list can come in under a known name. */
  const single = (o) => (still && isObject(o) ? Object.fromEntries(Object.entries(o).filter(([k, v]) => k === 'viewport' || typeof v !== 'object' || v === null)) : o);
  const eventData = (e) => (e.kind === 'setting' ? plain(e.data) : single(pick(e.data, OF_EVENT[e.kind])));
  const remark = (p) => (still ? { ...pick(p, OF_REMARK), madeBy: plain(p.madeBy), proposal: pick(p.proposal, OF_PROPOSAL), ...(p.words ? { words: p.words.map((w) => pick(w, ['w', 't', 't1'])) } : {}) } : p);

  // The review page names a photograph after its file and the author of the note it was attached to, and the author may be
  // nobody the server still knows once the note is erased. So an image goes by its id. Any other thing keeps its name.
  const ending = (s) => /\.[a-z0-9]+$/i.exec(s || '')?.[0].toLowerCase() ?? '';
  const images = new Map(assets.filter((a) => a.type === 'image').map((a) => [a.id, a.id + ending(a.url)]));
  const imageNames = new Map(assets.filter((a) => images.has(a.id)).map((a) => [a.name, images.get(a.id)]));
  const thingName = (name, id) => images.get(id) ?? imageNames.get(name) ?? (IMAGE.test(name) ? (id ? id + IMAGE.exec(name)[0].toLowerCase() : '(image)') : names(name));
  // An address that holds a known name is given by the id too. It opens nothing, but a link and its asset still have the same one.
  const address = (url, project, id) => (id && names(url) !== url ? `/models/${project}/${id}${ending(url)}` : names(url));
  const link = (project) => (l) => ({ ...walk(l), ...(l.url ? { url: address(l.url, project, l.asset) } : {}), ...(l.asset && l.title ? { title: thingName(l.title, l.asset) } : {}) });

  const asset = (a) => ({ ...a, name: thingName(a.name, a.id), url: address(a.url, a.project, a.id), on: names(a.on), relation: names(a.relation), noteId: withdrawnIds.has(a.noteId) ? null : a.noteId });
  /** The lists of time layers and perspectives in a state: ids and nothing else, also when a program sent the state. */
  const groupIds = (s) => Object.fromEntries(['timeLayers', 'perspectives'].filter((k) => k in s).map((k) => [k, Array.isArray(s[k]) ? walk(s[k].filter((id) => typeof id === 'string')) : null]));
  const state = (s, id) => (isObject(s) ? { ...walk(pick(s, OF_STATE)), ...groupIds(pick(s, OF_STATE)), ...(typeof s.name === 'string' ? { name: thingName(s.name, id) } : {}) } : still ? null : walk(s));   // an asset's name may end as a recording's does
  const review = (r) => r && { ...walk(r), by: code(r.by) };
  // A remark is read out of the recording of a whole session, so it may hold the words of a withdrawn note. Which remark
  // does is not stored: every remark of that session is left out, and every one of the project when the log does not tell the session.
  const closed = new Map();                                                   // project -> its sessions with a withdrawn note; null for all
  for (const n of withdrawn) {
    const session = sessionOf(n);
    if (!session) closed.set(n.project, null);
    else if (closed.get(n.project) !== null) closed.set(n.project, (closed.get(n.project) || new Set()).add(session));
  }

  /** A time layer or a perspective. Its texts are the project's own content, like the words of a note: nothing here reads them for names. */
  const group = (g) => { const kept = pick(g, OF_GROUP); return { ...kept, names: plain(kept.names), ...('period' in kept ? { period: pick(kept.period, OF_PERIOD) } : {}) }; };
  return {
    code,
    project: (p) => ({
      ...p, name: names(p.name), assets: p.assets.map(asset), timeLayers: (p.timeLayers || []).map(group), perspectives: (p.perspectives || []).map(group),
      script: p.script && { ...walk(plain({ ...p.script, questions: undefined })), questions: walk((p.script.questions || []).map(plain), '', true) },
    }),
    /** A note as a record, for the native export and for EDM. A withdrawn one keeps `consent: false`; the caller leaves it out. */
    note: (n) => {
      const { audioUrl, levels, ...rest } = n, { original, ...place } = n.anchor;
      // With `still` the place stays without `original`, which is where the head pointed before the words moved the note.
      if (still) for (const k of OF_NOTE) delete rest[k];
      return {
        ...rest, author: code(n.author), stage: walk(n.stage), anchor: walk(still ? place : n.anchor), period: walk(n.period),
        parent: withdrawnIds.has(n.parent) ? null : n.parent,
        links: (n.links || []).filter((l) => !isRecording(l.url || '')).map(link(n.project)),
      };
    },
    /** The proposals that may be given out: none of a session that holds a withdrawn note. */
    openProposals: (list) => list.filter((p) => !closed.has(p.project) || (closed.get(p.project) !== null && !closed.get(p.project).has(p.session))),
    proposal: (p) => ({ ...walk(remark(p)), review: review(p.review), blindReview: review(p.blindReview) }),
    label: (l) => ({ ...walk(l), reviewer: code(l.reviewer), later: l.later && { ...walk(l.later), reviewer: code(l.later.reviewer) } }),
    /** The session log without the voice samples and without the lines that name a withdrawn note. */
    events: (list) => list.filter((e) => e.kind !== 'session:voice-sample' && ![...withdrawnIds].some((id) => JSON.stringify(e.data).includes(id)))
      .filter((e) => !still || e.kind === 'setting' || Object.hasOwn(OF_EVENT, e.kind)).map((e) => ({ ...e, data: walk(eventData(e)) })),
    session: (s) => walk(single(pick(s, OF_SESSION))),
    /** A step, or a header (which has no `n`). */
    step: (s) => ({
      ...walk(single(pick(s, 'n' in s ? OF_STEP : ['session']))), ...('before' in s ? { before: state(s.before, s.item) } : {}), ...('after' in s ? { after: state(s.after, s.item) } : {}),
      ...(Array.isArray(s.state) ? { state: s.state.map((x) => state(x)) } : {}),
    }),
    message: ({ audioUrl, ...m }) => walk(m),
  };
}
