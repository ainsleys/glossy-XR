// Which object of the model a note's words name. The server runs this when a transcript arrives (server/words.js).
// The client sends, with a head note, the objects whose nearest part came within 30 degrees of the head ray while the
// note was recorded (nearObjects). When the transcript names one of them, the note may move to it (wordsTarget says
// when). Matching is on the object names as they are in the model, so it works only when the model's names are in the
// language that was spoken.

// Exporters name parts mesh_0, Object_12, node3 and the like. Such a name says nothing about the thing. The page
// (client/src/playback.js) uses the same pattern to name what a ray hits.
export const GENERIC_NAME = /^(mesh|object|node|group|geometry|default|scene)[_\-]?\d*$/i;

// Name parts and spoken words that never match. Direction and position words: "wall-north" is a wall, and "the left
// one" names nothing. Common words that are sometimes object names but are said all the time: "this one here" must
// not move a note to an object called "one", nor "the light was low" to one called "light". Turkish ones are as they
// are after folding (fold below): bir, bu, şu, şey, yer.
export const PLACE_WORDS = new Set(['north', 'south', 'east', 'west', 'left', 'right', 'near', 'far', 'upper', 'lower', 'top', 'bottom', 'front', 'back', 'middle', 'centre', 'center']);
export const STOP_WORDS = new Set(['light', 'one', 'side', 'part', 'piece', 'thing', 'here', 'there', 'this', 'that', 'bir', 'bu', 'su', 'sey', 'yer']);

// Shorter words ("on", "a") are ignored: they match too much.
const MIN_LETTERS = 3;
// The English plural rule (lamps, boxes, shelves) applies only to words of PLURAL_MIN letters or more. Shorter words
// that end in s are mostly not plurals ("this", "was", "bus"), and "this" lost its s and met a part named "thi".
const PLURAL_MIN = 5;
// In Turkish the word carries suffixes: lamba, lambası, lambalar, lambanın. A transcript word that begins with a name
// part of PREFIX_MIN letters or more names it. Shorter parts would match too much: "su" (water) begins "sunu", "sus".
const PREFIX_MIN = 4;

/**
 * Text as it is compared: decomposed (NFKD), combining marks dropped, lower case, dotless ı as i. So İbrik, IŞIK, ışık
 * and Isik are the same word, and a name typed without Turkish letters meets a transcript written with them.
 */
export function fold(s) {
  return String(s || '').normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase().replace(/ı/g, 'i');
}
const usable = (w) => w.length >= MIN_LETTERS && !PLACE_WORDS.has(w) && !STOP_WORDS.has(w);

/** The parts of an object name that can be matched: split at hyphens, underscores, dots, spaces and lower-to-upper case changes, digits dropped, folded. */
export function nameParts(name) {
  return String(name || '')
    .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
    .split(/[^\p{L}\p{N}\p{M}]+/u)
    .map((p) => fold(p.replace(/\p{N}+/gu, '')))
    .filter(usable);
}

/** The words of a transcript that can be matched, folded. */
export function transcriptWords(text) {
  return (fold(text).match(/\p{L}+/gu) || []).filter(usable);
}

/** A word and its singular forms: "lamps" gives lamps and lamp, "boxes" gives box, "shelves" gives shelf, "bodies" gives body. */
function forms(w) {
  const out = new Set([w]);
  if (w.length < PLURAL_MIN) return out;
  if (w.endsWith('ies')) out.add(w.slice(0, -3) + 'y');
  if (w.endsWith('ves')) { out.add(w.slice(0, -3) + 'f'); out.add(w.slice(0, -3) + 'fe'); }
  if (w.endsWith('es')) out.add(w.slice(0, -2));
  if (w.endsWith('s') && !w.endsWith('ss')) out.add(w.slice(0, -1));
  return out;
}
/**
 * Whether a spoken word and a name part are the same word: equal, singular and plural, or, for a Turkish transcript,
 * the word begins with a part of PREFIX_MIN letters or more. Both are folded already.
 */
export function sameWord(word, part, language) {
  if (language === 'tr' && part.length >= PREFIX_MIN && word.startsWith(part)) return true;
  const a = forms(word), b = forms(part);
  for (const x of a) if (b.has(x)) return true;
  return false;
}

// A note on an object the centre ray hit moves only to a thing much smaller than that object, and only one the head
// came close to: its largest side under SMALLER of the object's, within CLOSE_DEG of the head ray (the cone of the
// head aim in client/src/playback.js). That is a small thing standing on furniture. Without this, "the lamp on the
// table" said while looking at a pot moved the note from the pot to the table (15 Dec 2026).
export const SMALLER = 0.5, CLOSE_DEG = 10;

/**
 * Where the words move a note, or null to leave it.
 * transcript: the note's text. anchor: the note's anchor {objectId, by, size, background}. near: [{objectId, angle, x, y,
 * z, size}], the objects that came within 30 degrees of the head ray. language: the transcript's language code.
 * An object is named when a part of its name is a word of the transcript. The objects with the most named parts are
 * kept. They must all be one thing (the same parts once digits and direction words are dropped: lamp_1 and lamp_2,
 * or lamp-left and lamp-right); two different things named leave the note where it is. Of several of the one thing,
 * the one nearest the head ray is taken. The note moves to it only when the note's own object is not named (a note on
 * background may name it: "the vase by the wall"), and
 *   (a) the note is on nothing or on background, or
 *   (b) the cone chose the note's object, not the centre ray (`by: 'cone'`), or
 *   (c) the named thing's largest side is under SMALLER of the note's object's, and it came within CLOSE_DEG.
 */
export function wordsTarget(transcript, anchor, near, language) {
  const words = transcriptWords(transcript);
  if (!words.length || !Array.isArray(near)) return null;
  const named = (name) => nameParts(name).filter((p) => words.some((w) => sameWord(w, p, language))).length;
  const own = anchor?.objectId;
  if (own && !anchor.background && !GENERIC_NAME.test(own) && named(own)) return null;   // the words name what the note is on
  let best = 0, found = [];
  for (const o of near) {
    if (!o?.objectId || GENERIC_NAME.test(o.objectId)) continue;
    const score = named(o.objectId);
    if (!score) continue;
    if (score > best) { best = score; found = []; }
    if (score === best) found.push({ ...o, base: nameParts(o.objectId).join(' ') });
  }
  if (!found.length || new Set(found.map((o) => o.base)).size > 1) return null;
  const chosen = found.reduce((a, b) => (b.angle < a.angle ? b : a));
  if (own === chosen.objectId) return null;
  const may = !own || anchor.background || anchor.by === 'cone'
    || (chosen.size > 0 && anchor.size > 0 && chosen.size < SMALLER * anchor.size && chosen.angle <= CLOSE_DEG);
  if (!may) return null;
  return { objectId: chosen.objectId, x: chosen.x, y: chosen.y, z: chosen.z, ...(chosen.size ? { size: chosen.size } : {}), ...(chosen.assetId ? { assetId: chosen.assetId } : {}) };
}

/**
 * What a transcript does to a note's anchor. anchor is the stored anchor, with `original` when the words moved it
 * before. Returns { move: to } to move it, { restore: true } to put back the anchor it was saved with, or null to leave
 * it. A note moved before is judged again from where it was saved, because the first transcript may have been wrong
 * (a forced language, or a cloud transcript in place of a rejected local one): nothing named puts it back, another
 * object named moves it there, and the same object named leaves it.
 */
export function wordsDecision(transcript, anchor, near, language) {
  const from = anchor?.original || anchor;
  const to = wordsTarget(transcript, from, near, language);
  if (!anchor?.original) return to ? { move: to } : null;
  if (!to) return { restore: true };
  return to.objectId === anchor.objectId ? null : { move: to };
}

/**
 * The near objects a client sent, checked one by one: an entry with no name or with a number that is not finite is
 * dropped and the rest are kept. At most 20 entries; positions and sizes rounded to millimetres, angles to a tenth of
 * a degree. Throws only when the value is not an array.
 */
export function parseNearObjects(v) {
  if (v === undefined || v === null || v === '') return [];
  const a = typeof v === 'string' ? JSON.parse(v) : v;
  if (!Array.isArray(a)) throw new Error('nearObjects must be an array');
  const num = (x) => (x === null || x === '' || x === undefined ? NaN : Number(x));
  const mm = (x) => Math.round(x * 1000) / 1000;
  const out = [];
  for (const o of a.slice(0, 20)) {
    if (!o || typeof o !== 'object' || !o.objectId) continue;
    const angle = num(o.angle), x = num(o.x), y = num(o.y), z = num(o.z), size = num(o.size);
    if (![angle, x, y, z].every(Number.isFinite) || !(angle >= 0 && angle <= 180)) continue;
    out.push({ objectId: String(o.objectId).slice(0, 200), angle: Math.round(angle * 10) / 10, x: mm(x), y: mm(y), z: mm(z), ...(Number.isFinite(size) && size > 0 ? { size: mm(size) } : {}), ...(typeof o.assetId === 'string' && o.assetId ? { assetId: o.assetId.slice(0, 40) } : {}) });
  }
  return out;
}
