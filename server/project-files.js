// The files of a deleted project. A project is deleted in two steps, as a model is (server/models.js). First its row is
// marked: from then on the project is gone for every request, and whatever still arrives for it is refused. Then its files
// are deleted, and only after that its rows, which say what the files were. So a stop or an error in between leaves a mark,
// and the server goes on at its next start or within the hour. Nothing is deleted because of what is found on the disk.
//
// A file that a project which still exists names as well is never deleted.
import fsp from 'node:fs/promises';
import path from 'node:path';

const low = (s) => s.toLowerCase();   // the disk may not tell upper from lower case, so comparing does not either
/** Whether a name is one step below a folder: it cannot lead out of the folder, and is not the folder itself. */
const plain = (p) => typeof p === 'string' && p !== '' && p !== '.' && p !== '..' && !/[\\/\0]/.test(p);
const nameOf = (url) => path.posix.basename(String(url));

/** The folders under the data folder that hold a folder for each project, beside `models`. A new kind belongs in this list. */
export const PROJECT_FOLDERS = ['session-audio', 'traces', 'proposal-audio'];

/**
 * @param {{ dataDir: string, projects: object, modelFiles: object, rm?: typeof fsp.rm, warn?: (text: string) => void }} o
 *   projects: the project functions of server/db.js; modelFiles: server/models.js; rm: deletes a file or a folder
 */
export function createProjectFiles({ dataDir, projects, modelFiles, rm = fsp.rm, warn = console.warn }) {
  /** The names in `audio/` that belong to the project alone: its notes, its replies and its spoken messages. */
  function soundsOf(id) {
    const shared = new Set(projects.liveSounds().map((u) => low(nameOf(u))));
    return projects.sounds(id).map(nameOf).filter((n) => plain(n) && !shared.has(low(n)));
  }
  /** The list that notes from before the database were imported from is kept beside it, and holds their text. */
  async function dropImported(id) {
    const file = path.join(dataDir, 'annotations.json.imported'), own = new Set(projects.sounds(id));
    let rows; try { rows = JSON.parse(await fsp.readFile(file, 'utf8')); } catch { return; }   // none, or none that can be read
    if (Array.isArray(rows) && rows.some((r) => own.has(r?.audioUrl))) await rm(file, { force: true });
  }
  async function dropAll(id) {
    for (const name of soundsOf(id)) await rm(path.join(dataDir, 'audio', name), { force: true });
    await dropImported(id);
    if (!plain(id)) return warn(`projects: ${JSON.stringify(id)} cannot name a folder, so none is deleted for it`);
    // Retried: an upload that was under way may put a last file into a folder while it is being emptied.
    for (const folder of PROJECT_FOLDERS) await rm(path.join(dataDir, folder, id), { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    await modelFiles.dropProject(id, projects.liveModelUrls());
  }
  return {
    /** Finishes the deletion of marked projects, each by itself: of `ids`, or of all. Resolves with whether all are gone, and never rejects; what fails is logged and stays marked. */
    async finish(ids) {
      let all = true;
      if (!ids) try { ids = projects.deleting(); } catch (e) { warn(`projects: deleting is put off (${e.message})`); return false; }
      for (const id of ids) {
        try { await dropAll(id); projects.forget(id); } catch (e) { all = false; warn(`projects: ${id} is not deleted completely yet (${e.message})`); }
      }
      try { if (!projects.emptyLog()) warn('projects: glossy.db-wal is in use: it and glossy.db may hold deleted text until a later run finds no reader'); } catch (e) { warn(`projects: glossy.db-wal is not emptied (${e.message})`); }
      return all;
    },
    /** Whether a file under `/audio` or `/models` must not answer, because its project is deleted and the file is not yet. */
    heldBack(kind, pathname) {
      const gone = projects.deleting();
      if (!gone.length) return false;
      const at = path.posix.normalize(pathname).split('/').filter(Boolean).map(low);
      // the sounds of all other projects are read only for a name that is the deleted project's
      if (kind === 'audio') return gone.some((id) => projects.sounds(id).some((u) => low(nameOf(u)) === at[0]) && soundsOf(id).some((n) => low(n) === at[0]));
      return gone.some((id) => low(id) === at[0]) && !modelFiles.usedBy(at, projects.liveModelUrls());
    },
  };
}
