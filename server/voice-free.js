// The voice-free form of what the server gives out, for publishing: `?voice=0` on the exports, the session log, the
// steps, the chat and the labels. It holds no address of a recording, no loudness and no name of a person, and leaves out
// what was withdrawn. The words stay as they are: they are the content, and nothing here reads them. docs/SCHEMA.md,
// "Voice-free form", describes it for each address.
//
// A field that the server knows is taken over by name. What a page or a program sent in a shape of its own (event data, a
// step's `knew`, a header, a remark) is walked: a key that holds sound is dropped, and a text loses names and recordings.
// Names are replaced in values that are texts, never in a key or a number.
//
// `?voice=0&movement=0` goes one level further: nothing that records how a body moved. The samples of a head or a hand can
// come under any key, in any shape, so there the rule is turned round. What may stay is listed below, and the rest goes:
// an event or a key that somebody adds later is left out until it is listed.

/** What a file says of itself, by level. */
export const FORMS = { voice: 'voice-free', movement: 'voice-and-movement-free' };

const keys = (s) => s.split(' ');
const OF_NOTE = ['pose', 'poseSource', 'hands', 'nearObjects'];               // the samples, what they are, and the angles to the head ray
const OF_REMARK = keys('id project session t0 t1 text words blind proposal madeBy loadedAt rev inFile revealed state review blindReview');
// Not here: `points`, which may be where a head or a hand pointed, and `why` and `guess`, in which a pipeline may tell what they did.
const OF_PROPOSAL = keys('kind keep object ranked asset relation confidence objects main_told part absent carries_on');
const OF_STEP = keys('n t at kind who request item before after undoes text closes stays state cleared');
const OF_STATE = keys('name on relation pos rot scale visible timeLayers perspectives');              // where a thing of the room is, not a person
const OF_GROUP = keys('id project name names period description sort'), OF_PERIOD = keys('from to label');   // a time layer or a perspective of the project
const OF_SESSION = keys('session started ended events ua visitor viewport href');
// The session log. Not here, because each tells what a head or a hand did: input:*, move, pinch, derived:look,
// derived:answer (which proposed note's card was up longest while a remark was spoken), record:start-unseen,
// record:paused, record:resumed, xr:ended-by-page.
const OF_EVENT = {
  'session:start': keys('ua visitor viewport href'), 'session:end': [], 'project:open': keys('id name assets'), 'xr:start': [], 'xr:end': [], 'xr:visibility': ['state'], 'page:visibility': ['state'], 'trace:failed': keys('frames error'), 'trace:lost': ['frames'], 'log:lost': keys('events error'),
  'model:load': keys('asset type fetch parse index prepare draw total gap bytes vertices triangles meshes textures texture_max'),
  'fog:timeout': ['id'], 'fog:refused': keys('id why'), 'fog:splats': ['covered'], error: keys('message source'), 'consent:reset': ['project'],
  'mic:ready': ['via'], 'mic:error': ['error'], 'mic:ended': ['recording'], 'mic:settings': keys('echoCancellation noiseSuppression autoGainControl channelCount sampleRate labelKind agc'),
  'record:start': keys('source question layer presenting'), 'record:late-start': ['source'], 'record:blocked': keys('reason via error held'), 'record:end': keys('reason source durationMs'),
  'record:saved': keys('id source durationMs quiet objectId reply question'), 'record:discarded': keys('reason source durationMs error'),
  'session-audio:start': keys('part t0 mime'), 'session-audio:lost': keys('part seq error'), 'transcribe:fallback': keys('id from to reason error'),
  'chat:open': [], 'chat:listen': ['via'], 'chat:sent': keys('id ms'), 'chat:received': ['id'], 'chat:discarded': keys('reason ms'), 'chat:cap': ['ms'],
  'chat:spoken': keys('id ms'), 'chat:spoken-failed': keys('id error'), 'chat:spoken-stuck': keys('id context'),
  'play:start': ['id'], 'play:stop': keys('id reason'), 'derived:unknown-thing': keys('id thing'), 'derived:no-place': ['id'], 'question:ask': keys('index result'), 'question:step': ['index'], stats: keys('presenting recording fps'), control: ['action'],
};

const OF_FRAME = { t: 'number', push: 'number', head: 7, rig: 4, l: 'numbers', r: 'numbers', lray: 6, rray: 6 };   // a frame of a trace
const MOVES = /^(input:[a-z]+|move|pinch|derived:look|derived:answer|record:start-unseen|record:paused|record:resumed|xr:ended-by-page|setting|session:voice-sample)$/;   // the kinds the page writes besides those of OF_EVENT
const STEP_KINDS = new Set(keys('add move hide show remove undo heard say ask confirm end'));
const BY_ROOM = new Set(keys('add move hide show remove undo'));               // steps that only the server writes, with an asset's state in `before` and `after`

const SOUND = new Set(['audio', 'audiourl', 'audio_url', 'clip', 'levels', 'level', 'loudness', 'loudness_db', 'rms', 'peak', 'mean']);   // keys, in lower case
const WORDS = new Set(['text', 'transcript', 'words', 'w', 'prompt']);        // what somebody said or asked: no name is looked for in it
const IDS = new Set(['id', 'session', 'project', 'item', 'parent', 'assetId', 'remark', 'request', 'carries_on']);
const RECORDING = [/\/(session-)?audio(\/|\?|$)/i, /\/proposals\/[^/]+\/audio\b/i, /data:(audio|video)\//i];
const SOUND_FILE = /\.(webm|weba|ogg|oga|opus|spx|m4a|m4b|m4r|mp3|mp2|mpga|wav|wave|aac|ac3|flac|aiff?|aifc|wma|amr|caf|mka|mp4|m4v|mov|mkv|avi|ogv|wmv|flv|mpe?g|3gp|3g2)(?![\p{L}\p{N}])/iu;
const ROOM_VIDEO = /\.(webm|mp4|mov)(?![\p{L}\p{N}])/iu;                       // the endings a video in the room can have (MODEL_TYPES in server/index.js)
const IMAGE = /\.(png|jpe?g|webp|avif|gif)(?![\p{L}\p{N}])/iu;                 // in the name of a file
const NAME_PARAM = /(^|[?&#;])[\w.-]*(?:name|author)=([^&#;\s"']*)/gi;         // a name in a page's address
const PAGE_ID = /^[0-9a-f]{8}(-r?\d+)*$/;                                     // a session as the page names it (client/src/session-log.js), or a remark of one
const JOINT = /^(wrist|(thumb|(index|middle|ring|pinky)-finger)-(metacarpal|phalanx-(proximal|intermediate|distal)|tip))$/;   // JOINTS in client/src/hands.js
const TIME = /^\d{4}-\d\d-\d\dT[\d:.]+Z$/;

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isSingle = (v) => v === null || ['string', 'number', 'boolean'].includes(typeof v);
/** A test for null or a list of n numbers; of any length when n is no number. */
const numbers = (n) => (v) => v === null || (Array.isArray(v) && (typeof n !== 'number' || v.length === n) && v.every(Number.isFinite));
/** One letter with its marks as it is compared: put together, in no letter case, and the four letters I, ı, İ and i as one. */
const foldLetter = (c) => c.normalize('NFC').toUpperCase().toLowerCase().replace(/i\u0307/g, 'i');
/** A text as names are looked for in it, and for each character of that the place in `s` where its letter begins and ends. */
function folded(s) {
  let text = ''; const from = [], to = [];
  for (const { 0: c, index } of s.matchAll(/\P{M}\p{M}*|\p{M}+/gu)) { const f = foldLetter(c); text += f; for (let i = 0; i < f.length; i++) { from.push(index); to.push(index + c.length); } }
  return { text, from, to };
}
const fold = (name) => folded(name.trim()).text;
const quoted = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const decoded = (s) => { try { return decodeURIComponent(s.replace(/\+/g, ' ')); } catch { return s; } };
const inCases = (s) => [s, s.toUpperCase(), s.toLowerCase(), s.toLocaleUpperCase('tr'), s.toLocaleLowerCase('tr')];
/**
 * The ways a stored text can hold a name other than in its own letters: in an address, in the file name of an upload (safeName in
 * server/index.js), and as the letters that come out when UTF-8 is read as Latin-1, as an upload's file name is.
 */
const disguises = (name) => {
  const all = inCases(name).flatMap((n) => [n.normalize('NFC'), n.normalize('NFD')]).flatMap((n) => {
    const bytes = Buffer.from(n, 'utf8'), latin = [bytes.toString('latin1'), new TextDecoder('windows-1252').decode(bytes)];
    return [encodeURIComponent(n), encodeURIComponent(n).replace(/%20/g, '+'), n.replace(/[^\w.\-]+/g, '_'), ...latin, ...latin.map(encodeURIComponent)];
  });
  return [...new Map(all.map((s) => [s.toLowerCase(), s])).values()].filter((s) => /[\p{L}\p{N}]/u.test(s) && s.toLowerCase() !== name.toLowerCase());
};

/** The names in the page addresses that a project's sessions began with. `sessions`: the rows of events.sessions in server/db.js. */
export const namesInAddresses = (sessions) => sessions.flatMap((s) => (typeof s.href === 'string' ? [...s.href.matchAll(NAME_PARAM)].map((m) => decoded(m[2])) : []));

/**
 * @param {object} o
 * @param {object[]} o.notes every note that the file may speak of, as records; the codes follow the order of their times
 * @param {string[]} o.others other names that may occur: reviewers, and names in page addresses
 * @param {object[]} o.assets every asset of the projects, also the removed ones that are kept
 * @param {{ id: string, noteId: string }[]} o.pastTies which note an asset belonged to that was deleted for good
 * @param {{ id: string, project: string, session: string }[]} o.erased notes that the session log says were saved and that are gone
 * @param {string[]} o.recordings addresses or file names of recordings that the server knows
 * @param {object[]} o.steps every step of the projects
 * @param {(note: object) => string | undefined} o.sessionOf the session in which a note was recorded, when the log tells
 * @param {boolean} o.still whether movement is left out too
 */
export function createVoiceFree({ notes, others = [], assets = [], pastTies = [], erased = [], recordings = [], steps = [], sessionOf, still = false }) {
  const withdrawn = notes.filter((n) => !n.consent), withdrawnIds = new Set(withdrawn.map((n) => n.id));
  const erasedIds = new Set(erased.map((n) => n.id));
  const codes = new Map(), known = new Map();                                 // folded name -> code; folded spelling -> { spelt, code, long, loose }
  const inTime = notes.toSorted((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
  for (const name of [...inTime.filter((n) => n.consent), ...inTime.filter((n) => !n.consent)].map((n) => n.author).concat(others)) {
    if (typeof name !== 'string' || !name.trim() || codes.has(fold(name))) continue;
    codes.set(fold(name), `P${codes.size + 1}`);
    for (const s of [name.trim(), ...disguises(name.trim())]) {
      const spelt = fold(s), signs = (spelt.match(/[\p{L}\p{N}]/gu) || []).length;
      if (signs && !known.has(spelt)) known.set(spelt, { spelt, code: codes.get(fold(name)), long: signs >= 3, loose: signs >= 2 });
    }
  }
  const byStart = new Map();                                                  // the first three characters of a spelling -> those spellings, the longest first: a name may hold another
  for (const k of [...known.values()].sort((a, b) => b.spelt.length - a.spelt.length)) { const start = k.spelt.slice(0, 3); byStart.set(start, [...(byStart.get(start) || []), k]); }
  const SIGN = /[\p{L}\p{N}\p{M}]/u;
  // The ids that the server gave: of projects, notes and things, also of things whose row is gone, and of the folders of uploads.
  const ids = Map.groupBy([...new Set([...notes.flatMap((n) => [n.id, n.project, ...(n.links || []).map((l) => l.asset)]), ...erased.flatMap((n) => [n.id, n.project]), ...steps.map((s) => s.item),
    ...assets.flatMap((a) => [a.id, a.project, ...(a.url || '').split('/').slice(2, -1)])])].filter((id) => /^[0-9a-f-]{8,}$/.test(id)), (id) => id.slice(0, 3));
  /** The end of the id that begins at `i` in a folded text; 0 when none does. */
  const idAt = (text, i) => { const id = ids.get(text.slice(i, i + 3))?.find((x) => text.startsWith(x, i) && !SIGN.test(text[i + x.length] ?? ' ')); return id ? i + id.length : 0; };
  /**
   * A text with a code for each known name in it, whole names only, and never one inside an id. An escaped character of an address (%20) may stand right
   * before one. In a file name a "_" can stand for a letter of the name and for what was beside it, so there no edge is asked for.
   */
  function coded(s, onlyLong = false) {
    const { text, from, to } = folded(s);
    let out = '', done = 0;
    for (let i = 0; i < text.length; i++) {
      const edge = i === 0 || !SIGN.test(text[i - 1]) || /%[0-9a-f]{2}$/.test(text.slice(Math.max(0, i - 3), i));
      if (!edge && text[i] !== '_') continue;
      const past = edge && idAt(text, i);
      if (past) { i = past - 1; continue; }
      const hit = [3, 2, 1].flatMap((n) => (i + n <= text.length ? byStart.get(text.slice(i, i + n)) ?? [] : [])).find((k) => {
        const end = i + k.spelt.length;
        return (k.long || !onlyLong) && text.startsWith(k.spelt, i)
          && (edge || k.loose) && (end === text.length || !SIGN.test(text[end]) || (k.loose && k.spelt.endsWith('_')));
      });
      if (!hit) continue;
      const end = i + hit.spelt.length;
      out += s.slice(done, from[i]) + hit.code; done = to[end - 1]; i = end - 1;
    }
    return done ? out + s.slice(done) : s;
  }

  const code = (name) => (typeof name === 'string' && name.trim() ? codes.get(fold(name)) ?? 'P?' : null);
  const seen = new Map();                                                     // a log says the same few texts thousands of times
  /** A text with a code for each known name in it. Only values come here, never a key. */
  function names(s) {
    if (typeof s !== 'string' || TIME.test(s)) return s;
    if (!seen.has(s)) seen.set(s, coded(s.replace(NAME_PARAM, (_all, before, name) => `${before}who=${code(decoded(name)) ?? ''}`)));
    return seen.get(s);
  }

  // What belongs to a withdrawn note goes with it, unless a note that stays has it in its links. The thing's own `noteId` tells
  // it, whatever kind of file it is, also when the link was taken off the note. A link alone tells it for an image only: a note can link
  // to any other thing of the room without owning it.
  const byId = new Map(assets.map((a) => [a.id, a])), byUrl = new Map(assets.map((a) => [a.url, a]));
  const attached = (list) => new Map(list.flatMap((n) => (n.links || []).map((l) => [byUrl.get(l.url)?.id ?? l.asset, l])).filter(([id]) => id));
  const staying = attached(notes.filter((n) => n.consent));
  const tied = new Map([...assets, ...pastTies].filter((a) => withdrawnIds.has(a.noteId)).map((a) => [a.id, {}]));
  // What the server's own steps say of each thing outlives its row: the names and the places it had.
  const placeOf = (s) => (isObject(s) && s.pos ? JSON.stringify([s.pos, s.rot, s.scale]) : null);
  const told = steps.filter((s) => BY_ROOM.has(s.kind) && s.item).flatMap((s) => [s.before, s.after].filter(isObject).map((x) => ({ item: s.item, name: x.name, place: placeOf(x) })));
  const toldOf = Map.groupBy(told, (x) => x.item);
  const goneThings = new Map([...tied, ...attached(withdrawn)].filter(([id, l]) => !staying.has(id) && (tied.has(id) || (byId.has(id) ? byId.get(id).type === 'image' : l.kind === 'image' || (toldOf.get(id) || []).some((x) => IMAGE.test(x.name))))));
  const goneNames = new Set([...goneThings].flatMap(([id, l]) => [byId.get(id)?.name, l.title, l.title && Buffer.from(l.title, 'utf8').toString('latin1'), ...(toldOf.get(id) || []).map((x) => x.name)]).filter(Boolean));
  const placeNow = ({ transform: t = {} }) => placeOf({ pos: [t.x, t.y, t.z], rot: [t.rotX, t.rotY, t.rotZ], scale: t.scale });
  const placesOf = (isIt) => new Set([...told.filter((x) => isIt(x.item)).map((x) => x.place), ...assets.filter((a) => isIt(a.id)).map(placeNow)].filter(Boolean));
  const roomPlaces = placesOf((id) => !goneThings.has(id)), gonePlaces = placesOf((id) => goneThings.has(id));
  // Two things of the room can have one name, a model's above all: a state that the server noted of a thing that stays is that thing's.
  const seenAs = (name, place) => JSON.stringify([name, place]);
  const roomStates = new Set([...told.filter((x) => !goneThings.has(x.item)).map((x) => seenAs(x.name, x.place)), ...assets.filter((a) => !goneThings.has(a.id)).map((a) => seenAs(a.name, placeNow(a)))]);
  /** Whether an asset's state in a list, where no id stands, is of a thing that went with a withdrawn note: by a name or by a place that only it had. */
  const isGoneThing = (s) => (goneNames.has(s?.name) && !roomStates.has(seenAs(s.name, placeOf(s)))) || (gonePlaces.has(placeOf(s)) && !roomPlaces.has(placeOf(s)));
  const goneIds = [...withdrawnIds, ...erasedIds, ...goneThings.keys()].filter((id) => typeof id === 'string' && id.length >= 6);
  const goneId = goneIds.length ? new RegExp(goneIds.map(quoted).join('|'), 'g') : null;
  const speaksOfGone = (v) => { const s = JSON.stringify(v) ?? ''; return goneIds.some((id) => s.includes(id)); };

  const files = new Set(recordings.filter((f) => typeof f === 'string').map((f) => f.split('/').pop().toLowerCase()).filter((f) => f.length >= 5));
  /** Whether a text without spaces is or holds the address or the file name of a recording. */
  const isRecording = (s) => RECORDING.some((r) => r.test(s)) || SOUND_FILE.test(s) || (files.size > 0 && s.toLowerCase().split(/[^\p{L}\p{N}_.-]+/u).some((part) => files.has(part)));
  const isRoomVideo = (s) => ROOM_VIDEO.test(s) && !RECORDING.some((r) => r.test(s)) && !files.has(s.toLowerCase());
  const noRecording = (s) => { const out = s.replace(/\S+/g, (part) => (isRecording(part) ? '(recording)' : part)); return goneId ? out.replace(goneId, '(withdrawn)') : out; };
  const text = (s) => (typeof s === 'string' ? names(noRecording(s)) : s);
  /** What somebody said or typed. It is not read for names, but an address or a file name of one of the server's recordings is no word. */
  const words = (s) => (typeof s === 'string' ? s.replace(/\S+/g, (part) => (RECORDING.some((r) => r.test(part)) || part.toLowerCase().split(/[^\p{L}\p{N}_.-]+/u).some((x) => files.has(x) || files.has(x.replace(/\.+$/, ''))) ? '(recording)' : part)) : s);
  /** An id, or a session's name. The ids that the server or a page gives stay whole; a program can choose any text for one, so there a name goes. Only names of three letters or more are looked for: a shorter one is part of an id by chance. */
  const ident = (s) => { if (typeof s !== 'string') return s; const out = noRecording(s); return PAGE_ID.test(out) ? out : coded(out, true); };
  /** A key of somebody's own data that holds a name of three letters or more, or a recording, and is no word of a program. Such an entry goes. */
  const isOpenKey = (k) => !/^[a-z][\w:-]*$/.test(k) && ident(k) !== k;
  /** A value of any shape without sound and names. Keys and numbers stay as they are. `keepNames` for what is words throughout. */
  function walk(v, key = '', keepNames = false) {
    if (typeof v === 'string') return IDS.has(key) ? ident(v) : keepNames || WORDS.has(key) ? noRecording(v) : text(v);
    if (Array.isArray(v)) return v.map((e) => walk(e, key, keepNames));
    if (!isObject(v)) return v;
    return Object.fromEntries(Object.entries(v).filter(([k]) => !SOUND.has(k.toLowerCase()) && !isOpenKey(k)).map(([k, x]) => [k, walk(x, k, keepNames)]));
  }
  /** The named values of `o` as they are: words, and values that the server itself chose or checked against a list. */
  const asStored = (o, list) => Object.fromEntries(list.filter((k) => k in o).map((k) => [k, o[k]]));

  /**
   * Without movement: of an object, the listed keys, each with a single value or with the shape that `shapes` asks for.
   * What is no object, a list for one, becomes null. With movement the value stays as it is.
   */
  const only = (o, allowed, shapes = {}) => (!still ? o : !isObject(o) ? null : Object.fromEntries(Object.entries(o).filter(([k, v]) => allowed.includes(k) && (shapes[k] || isSingle)(v))));
  /** Of an object in a shape of its own: its texts and yes-or-no values. Movement is numbers. */
  const plain = (o) => (!still ? o : !isObject(o) ? null : Object.fromEntries(Object.entries(o).filter(([, v]) => ['string', 'boolean'].includes(typeof v))));
  const eventData = (e) => (e.kind === 'setting' ? plain(e.data) : only(e.data, OF_EVENT[e.kind] || [], { viewport: numbers(2) }));
  const WORD = { w: (v) => typeof v === 'string', t: Number.isFinite, t1: Number.isFinite };
  const isNames = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');
  /** What a proposal holds of the speaker's own words, beside the remark's text. */
  const saidIn = (o) => Object.fromEntries(['part', 'absent'].filter((k) => typeof o?.[k] === 'string').map((k) => [k, words(o[k])]));
  const remark = (p) => (still ? {
    ...only(p, OF_REMARK), madeBy: plain(p.madeBy), proposal: only(p.proposal, OF_PROPOSAL, { ranked: isNames, objects: isNames }),
    ...(Array.isArray(p.words) ? { words: p.words.map((w) => only(w, ['w', 't', 't1'], WORD)) } : {}),
  } : p);
  /** A question of the script: its text and the translations of it are words, any other key is not. */
  const question = (q) => (isObject(q) ? { ...walk(plain(q)), ...Object.fromEntries(Object.entries(q).filter(([k, v]) => typeof v === 'string' && /^(text([_-]?[a-z]{2}|[A-Z][a-z])?|en|tr)$/.test(k)).map(([k, v]) => [k, words(v)])) } : null);

  // The review page names a photograph after its file and the author of the note it was attached to, and the author may be
  // nobody the server still knows once the note is erased. So an image goes by its id. Any other thing keeps its name.
  const ending = (s) => /\.[a-z0-9]+$/i.exec(s || '')?.[0].toLowerCase() ?? '';
  const images = new Map(assets.filter((a) => a.type === 'image').map((a) => [a.id, a.id + ending(a.url)]));
  const imageNames = new Map(assets.filter((a) => images.has(a.id)).map((a) => [a.name, images.get(a.id)]));
  const roomNames = new Set(assets.map((a) => a.name));
  /** `ofRoom`: the server wrote this as an asset's name, so an ending such as .webm is a video's. */
  const thingName = (name, id, ofRoom) => images.get(id) ?? imageNames.get(name) ?? (IMAGE.test(name) ? (id ? id + IMAGE.exec(name)[0].toLowerCase() : '(image)') : (ofRoom || roomNames.has(name)) && isRoomVideo(name) ? names(name) : text(name));
  // An address that holds a known name is given by the id too. It opens nothing, but a link and its asset still have the same one.
  const address = (url, project, id) => (id && names(url) !== url ? `/models/${project}/${id}${ending(url)}` : names(url));
  const isOfRoom = (url) => byUrl.has(url) || (/^\/models\//.test(url) && isRoomVideo(url));
  const link = (project) => (l) => ({ kind: l.kind, ...(l.asset ? { asset: ident(l.asset) } : {}), ...(l.url ? { url: address(l.url, project, l.asset) } : {}), ...(l.title ? { title: l.asset ? thingName(l.title, l.asset) : text(l.title) } : {}) });
  const links = (n) => (n.links || []).filter((l) => !speaksOfGone(l) && (!l.url || isOfRoom(l.url) || !isRecording(l.url))).map(link(n.project));

  /** Of an asset's options, the one that the server knows. */
  const options = (o) => (['plane', 'sphere'].includes(o?.mode) ? { mode: o.mode } : {});
  // Time layers and perspectives. Their texts are the project's own content, like the words of a note: no name is looked for in
  // them. An address of a recording goes, and so does the id of a withdrawn note, as in every text that somebody wrote.
  const groupText = (v) => { const s = words(v); return goneId && typeof s === 'string' ? s.replace(goneId, '(withdrawn)') : s; };
  const groupTexts = (o) => (isObject(o) ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, groupText(v)])) : o);
  const idList = (v) => v === null || (Array.isArray(v) && v.every((id) => typeof id === 'string'));
  const orNull = (v) => v === null || isObject(v);
  const group = (g) => { const kept = only(g, OF_GROUP, { names: orNull, period: orNull }); return { ...kept, name: groupText(kept.name), names: groupTexts(plain(kept.names)), ...('period' in kept ? { period: groupTexts(only(kept.period, OF_PERIOD)) } : {}), ...('description' in kept ? { description: groupText(kept.description) } : {}) }; };
  /** The two lists of ids that a note or a state of an asset has. */
  const groupIds = (o) => Object.fromEntries(['timeLayers', 'perspectives'].filter((k) => idList(o[k])).map((k) => [k, o[k] && o[k].map(ident)]));
  /** A point of a note without the id and the name of a thing that this file leaves out: it only says that the thing is gone. A mesh without a name of its own is called after the thing's file, so the name goes with the id. */
  const pointOf = ({ assetId, objectId, ...p }) => (goneThings.has(assetId) ? { ...p, itemGone: true } : { ...(objectId === undefined ? {} : { objectId }), ...p, ...(assetId === undefined ? {} : { assetId }) });
  // The line of the log in which a page says that it saved a note names the thing the note was saved on, before its words moved it.
  const savedOnGone = new Set(notes.filter((n) => goneThings.has((n.anchor?.original ?? n.anchor)?.assetId)).map((n) => n.id));
  const savedLine = (e) => (e.kind === 'record:saved' && savedOnGone.has(e.data?.id) ? { ...e, data: Object.fromEntries(Object.entries(e.data).filter(([k]) => k !== 'objectId')) } : e);
  const givenIds = new Set(notes.filter((n) => n.consent).map((n) => n.id));
  const asset = (a) => ({ ...a, noteId: givenIds.has(a.noteId) ? a.noteId : null, name: thingName(a.name, a.id, true), url: address(a.url, a.project, a.id), on: text(a.on), relation: text(a.relation), options: options(a.options) });
  const state = (s, id, ofRoom) => (isObject(s) ? { ...walk(only(s, OF_STATE, { pos: numbers(3), rot: numbers(3), timeLayers: idList, perspectives: idList })), ...groupIds(s), ...(typeof s.name === 'string' ? { name: thingName(s.name, id, ofRoom) } : {}) } : still ? null : walk(s));
  const who = (w) => (['person', 'agent', 'page'].includes(w) ? w : text(w));
  const CHOSEN = ['action', 'target', 'kind', 'shownFirst', 'shown_first', 'order'];   // of a review or a label: each from a list
  const review = (r) => r && { ...walk(r), ...asStored(r, CHOSEN), ...('text' in r ? { text: words(r.text) } : {}), by: code(r.by) };
  const label = (l) => l && { ...walk(l), ...asStored(l, CHOSEN), text: words(l.text), reviewer: code(l.reviewer) };
  // A remark is read out of the recording of a whole session, so it may hold the words of a withdrawn or an erased note.
  // Which remark does is not stored: every remark of that session is left out, and every one of the project when the log
  // does not tell the session of a withdrawn note.
  const plainly = (session) => session.replace(/[^a-z0-9-]/gi, '').slice(0, 40);   // as the recordings are named (sessionName in server/index.js)
  const closed = new Map();                                                   // project -> its sessions with such a note; null for all
  for (const { project, session } of [...withdrawn.map((n) => ({ project: n.project, session: sessionOf(n) })), ...erased]) {
    if (!session) closed.set(project, null);
    else if (closed.get(project) !== null) closed.set(project, (closed.get(project) || new Set()).add(plainly(session)));
  }

  return {
    code,
    project: (p) => ({
      ...p, name: text(p.name), assets: p.assets.filter((a) => !goneThings.has(a.id)).map(asset), timeLayers: (p.timeLayers || []).map(group), perspectives: (p.perspectives || []).map(group),
      script: p.script && { ...walk(plain({ ...p.script, questions: undefined })), questions: (p.script.questions || []).map(question) },
    }),
    /** A note as a record, for the native export and for EDM. A withdrawn one keeps `consent: false`; the caller leaves it out. */
    note: (n) => {
      const { audioUrl, levels, ...rest } = n, { original, ...place } = n.anchor, at = (a) => { const p = pointOf(a); return { ...p, ...(p.objectId ? { objectId: text(p.objectId) } : {}) }; };
      // With `still` the place stays without `original`, which is where the head pointed before the words moved the note.
      if (still) for (const k of OF_NOTE) delete rest[k];
      return {
        ...rest, prompt: words(n.prompt), transcript: words(n.transcript), ...(rest.hands ? { hands: { ...rest.hands, joints: rest.hands.joints.map((j) => (JOINT.test(j) ? j : text(j))) } } : {}), author: code(n.author), stage: text(n.stage), ...asStored(n, ['updatedAt']), ...groupIds(n), ...(rest.nearObjects ? { nearObjects: rest.nearObjects.map(pointOf) } : {}), anchor: { ...at(place), ...(original && !still ? { original: at(original) } : {}) }, period: walk(n.period),
        parent: withdrawnIds.has(n.parent) ? null : n.parent, links: links(n),
      };
    },
    /** The proposals that may be given out: none of a session that holds a withdrawn or an erased note. */
    openProposals: (list) => list.filter((p) => !closed.has(p.project) || (closed.get(p.project) !== null && !closed.get(p.project).has(plainly(p.session)))),
    proposal: (p) => ({ ...walk(remark(p)), ...asStored(p, ['project', 'state']), text: words(p.text), proposal: { ...walk(remark(p).proposal), ...saidIn(p.proposal), kind: p.proposal.kind }, review: review(p.review), blindReview: review(p.blindReview) }),
    label: (l) => ({ ...label(l), later: label(l.later) }),
    /** The session log without the voice samples and without the lines that name a withdrawn or an erased note. */
    events: (list) => list.filter((e) => e.kind !== 'session:voice-sample' && !speaksOfGone(e.data))
      .filter((e) => !still || e.kind === 'setting' || Object.hasOwn(OF_EVENT, e.kind))
      .map(savedLine).map((e) => ({ ...e, session: ident(e.session), kind: Object.hasOwn(OF_EVENT, e.kind) || MOVES.test(e.kind) ? e.kind : text(e.kind), data: walk(eventData(e)) })),
    session: (s) => walk(only(s, OF_SESSION, { viewport: numbers(2) })),
    /** A step. One about a thing that went with a withdrawn note keeps its number and its time, and tells nothing else. */
    step: (s) => {
      if (goneThings.has(s.item)) return { n: s.n, t: s.t, at: s.at, kind: s.kind, who: who(s.who), request: null, item: null, before: null, after: null, ...('undoes' in s ? { undoes: s.undoes } : {}), ...(still ? {} : { knew: {} }) };
      // A place that a program wrote may be anybody's. Without movement `before` and `after` are the server's own or null, and a
      // state in a list keeps its place only where the server says that a thing of the room stood there.
      const ofRoom = BY_ROOM.has(s.kind), one = (x) => (still && !ofRoom ? null : state(x, s.item, ofRoom));
      const listed = (x) => state(still && isObject(x) && !roomPlaces.has(placeOf(x)) ? { name: x.name, on: x.on, relation: x.relation, visible: x.visible, timeLayers: x.timeLayers, perspectives: x.perspectives } : x, undefined, false);
      const states = Array.isArray(s.state) ? { state: s.state.filter((x) => !isGoneThing(x)).map(listed) } : {};
      return { ...walk(only(s, OF_STEP)), kind: STEP_KINDS.has(s.kind) ? s.kind : text(s.kind), who: who(s.who), before: one(s.before), after: one(s.after), ...states };
    },
    /** The header of a session of steps. What it says of its own form goes: only the server says that. */
    header: ({ form, ...h }) => walk(only(h, ['session'])),
    message: ({ audioUrl, ...m }) => ({ ...m, text: words(m.text), session: ident(m.session) }),
    /** A frame of a trace: what the page writes, and only as numbers. */
    frame: (f) => (isObject(f) ? Object.fromEntries(Object.entries(f).filter(([k, v]) => Object.hasOwn(OF_FRAME, k) && (OF_FRAME[k] === 'number' ? Number.isFinite(v) : numbers(OF_FRAME[k])(v)))) : {}),
    ident,
  };
}
