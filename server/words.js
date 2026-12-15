// The words rule on the server: when a note's transcript is stored, it may move the note to an object the words name
// (shared/name-words.js). Kept apart from index.js so the unit tests can run it against a database without a server.
import { wordsDecision } from '../shared/name-words.js';

/**
 * Applies the words rule to a note whose transcript was just stored. A reply shares its parent's anchor and is left
 * alone. Returns the record as it is afterwards, or null when nothing changed.
 */
export function applyWords(db, projectId, id) {
  const rec = db.annotations.get(projectId, id);
  if (!rec || rec.parent || rec.transcription?.status !== 'done') return null;
  const d = wordsDecision(rec.transcript, rec.anchor, rec.nearObjects, rec.transcription.language);
  if (!d) return null;
  return d.restore ? db.annotations.restoreAnchor(projectId, id) : db.annotations.moveAnchor(projectId, id, d.move);
}
