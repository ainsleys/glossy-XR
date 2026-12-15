// Which object of the model a note's words name. The server runs this when a transcript arrives (server/index.js).
// The client sends, with a head note, the objects whose nearest part came within 30 degrees of the head ray while the
// person spoke (nearObjects). When the transcript names one of them and the note is on something else, the note is
// moved to it. Matching is on the object names as they are in the model, so it works only when the model's names are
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

/**
 * Where the words move a note, or null to leave it.
 * transcript: the note's text. objectId: what the note is on now (undefined for nothing). near: [{objectId, angle, x, y, z}].
 * An object is named when a part of its name is a word of the transcript. The objects with the most named parts are
 * kept. They must all be one thing (the same parts once digits and direction words are dropped: lamp_1 and lamp_2,
 * or lamp-left and lamp-right); two different things named leave the note where it is. Of several of the one thing,
 * the one nearest the head ray is taken. A note already on that thing stays.
 */
export function wordsTarget(transcript, objectId, near) {
  const words = transcriptWords(transcript);
  if (!words.length || !Array.isArray(near)) return null;
  let best = 0, named = [];
  for (const o of near) {
    if (!o?.objectId || GENERIC_NAME.test(o.objectId)) continue;
    const parts = nameParts(o.objectId);
    const score = parts.filter((p) => words.some((w) => sameWord(w, p))).length;
    if (!score) continue;
    if (score > best) { best = score; named = []; }
    if (score === best) named.push({ ...o, base: parts.join(' ') });
  }
  if (!named.length || new Set(named.map((o) => o.base)).size > 1) return null;
  const chosen = named.reduce((a, b) => (b.angle < a.angle ? b : a));
  if (objectId === chosen.objectId || (objectId && nameParts(objectId).join(' ') === chosen.base)) return null;
  return { objectId: chosen.objectId, x: chosen.x, y: chosen.y, z: chosen.z };
}
