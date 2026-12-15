// Which object of the model a note's words name. The server runs this when a transcript arrives (server/index.js).
// The client sends, with a head note, the objects whose nearest part came within 30 degrees of the head ray while the
// person spoke (nearObjects). When the transcript names one of them, the note may move to it (wordsTarget says when).
// Matching is on the object names as they are in the model, so it works only when the model's names are
// in the language that was spoken.

// Exporters name parts mesh_0, Object_12, node3 and the like. Such a name says nothing about the thing. The page
// (client/src/playback.js) uses the same pattern to name what a ray hits.
export const GENERIC_NAME = /^(mesh|object|node|group|geometry|default|scene)[_\-]?\d*$/i;

// Name parts and spoken words that give a direction or a position, not a thing. "wall-north" is a wall, and "the left
// one" names nothing.
export const PLACE_WORDS = new Set(['north', 'south', 'east', 'west', 'left', 'right', 'near', 'far', 'upper', 'lower', 'top', 'bottom', 'front', 'back', 'middle', 'centre', 'center']);

// Shorter words ("on", "a") are ignored: they match too much.
const MIN_LETTERS = 3;

const usable = (w) => w.length >= MIN_LETTERS && !PLACE_WORDS.has(w);

/** The parts of an object name that can be matched: split at hyphens, underscores, dots, spaces and lower-to-upper case changes, digits dropped, lower case. */
export function nameParts(name) {
  return String(name || '')
    .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
    .split(/[^\p{L}\p{N}]+/u)
    .map((p) => p.replace(/\p{N}+/gu, '').toLowerCase())
    .filter(usable);
}

/** The words of a transcript that can be matched, lower case. */
export function transcriptWords(text) {
  return (String(text || '').toLowerCase().match(/\p{L}+/gu) || []).filter(usable);
}

/** A word and its singular forms: "lamps" gives lamps and lamp, "boxes" gives box, "shelves" gives shelf, "bodies" gives body. */
function forms(w) {
  const out = new Set([w]);
  if (w.endsWith('ies') && w.length > 4) out.add(w.slice(0, -3) + 'y');
  if (w.endsWith('ves') && w.length > 4) { out.add(w.slice(0, -3) + 'f'); out.add(w.slice(0, -3) + 'fe'); }
  if (w.endsWith('es') && w.length > 3) out.add(w.slice(0, -2));
  if (w.endsWith('s') && !w.endsWith('ss') && w.length > 3) out.add(w.slice(0, -1));
  return out;
}
/** Whether a spoken word and a name part are the same word, singular or plural. */
export function sameWord(word, part) {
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
 * z, size}], the objects that came within 30 degrees of the head ray.
 * An object is named when a part of its name is a word of the transcript. The objects with the most named parts are
 * kept. They must all be one thing (the same parts once digits and direction words are dropped: lamp_1 and lamp_2,
 * or lamp-left and lamp-right); two different things named leave the note where it is. Of several of the one thing,
 * the one nearest the head ray is taken. The note moves to it only when the note's own object is not named, and
 *   (a) the note is on nothing or on background, or
 *   (b) the cone chose the note's object, not the centre ray (`by: 'cone'`), or
 *   (c) the named thing's largest side is under SMALLER of the note's object's, and it came within CLOSE_DEG.
 */
export function wordsTarget(transcript, anchor, near) {
  const words = transcriptWords(transcript);
  if (!words.length || !Array.isArray(near)) return null;
  const named = (name) => nameParts(name).filter((p) => words.some((w) => sameWord(w, p))).length;
  const own = anchor?.objectId;
  if (own && !GENERIC_NAME.test(own) && named(own)) return null;           // the words name what the note is on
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
  return { objectId: chosen.objectId, x: chosen.x, y: chosen.y, z: chosen.z, ...(chosen.size ? { size: chosen.size } : {}) };
}
