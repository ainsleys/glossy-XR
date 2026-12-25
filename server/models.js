// The files of uploaded models: which asset uses a file, whether it may be served, and deleting it. A removed asset is
// kept for a while so that it can come back (server/steps.js). While it is removed its files do not answer.
//
// An upload has a folder of its own, which is held back and deleted as a whole. Uploads from before that lie side by side in
// the project's folder. Of those only the asset's own file, the one its address names, is held back and deleted. Files
// beside it (buffers, textures) stay and answer, because only the old model files say whose they are, and what is read out of
// those is no ground for deleting something.
//
// Deleting for good has two steps. The asset's row is marked first, in the same transaction as the step that says so, and
// counts as gone from then on. Then its files are deleted, and only after that the row. So a stop or an error in between
// leaves a row that says what is still to be done, and nothing is ever deleted because of what is found on the disk.
import fsp from 'node:fs/promises';
import path from 'node:path';

const low = (s) => s.toLowerCase();  // the disk may not tell upper from lower case, so comparing does not either
const plain = (p) => p !== '.' && p !== '..' && !/[\\/\0]/.test(p);
/** [project, file] or [project, upload, file] of an asset's address; null when it is no address of an uploaded file. */
function placeOf(url) {
  const [first, ...rest] = String(url).split('/').filter(Boolean);
  return first === 'models' && (rest.length === 2 || (rest.length === 3 && /^[0-9a-f]{8}$/i.test(rest[1]))) && rest.every(plain) ? rest : null;
}

/**
 * @param {{ dir: string, assets: object, rm?: typeof fsp.rm, warn?: (text: string) => void }} o
 *   dir: where the files are; assets: the asset functions of server/db.js; rm: deletes a file or a folder
 */
export function createModelFiles({ dir, assets, rm = fsp.rm, warn = console.warn }) {
  /** Whether the asset uses the file at [project, upload?, file], which is in lower case. */
  function uses(asset, at) {
    const own = placeOf(asset.url);
    return own?.length === at.length && low(own[1]) === at[1];
  }
  /** Deletes the file or folder of an asset that is marked, unless another asset uses it that is not marked. Throws when it cannot be deleted. */
  async function remove(asset) {
    const own = placeOf(asset.url);
    if (!own || own[0] !== asset.project) return;           // no file of this project
    if (assets.all(asset.project).some((a) => !a.clearing && uses(a, own.map(low)))) return;
    await rm(path.join(dir, own[0], own[1]), own.length === 3 ? { recursive: true, force: true } : { force: true });
  }
  async function finishAll(marked) {
    for (const asset of marked) {
      try { await remove(asset); assets.forget(asset.project, asset.id); } catch (e) { warn(`models: ${asset.url} is not deleted yet (${e.message})`); }
    }
  }
  let last = Promise.resolve();      // deletions run one after the other, also when several requests ask for them
  return {
    /**
     * Whether a file must not answer. One in an upload's folder answers only while an asset in the room uses it. One from
     * before uploads had folders is held back when it is the own file of assets that are all removed; every other one answers.
     */
    heldBack(pathname) {
      const at = path.posix.normalize(pathname).split('/').filter(Boolean).map(low);
      if (at.length >= 3) return !assets.liveUrls(at[0]).some((url) => { const own = placeOf(url); return own?.length === 3 && low(own[1]) === at[1]; });
      if (at.length < 2 || !assets.anyRemoved(at[0])) return false;
      const users = assets.all(at[0]).filter((a) => uses(a, at));
      return users.length > 0 && users.every((a) => a.removed);
    },
    /** Finishes the deletion of marked assets, each by itself: files, then the row. What fails is logged, and stays marked for the next time. */
    finish(marked) {
      if (marked?.length === 0) return Promise.resolve();     // nothing to delete: no reason to wait for those who have
      // Never fails: a failure here would end the queue, and with it every later deletion. The marks stay for the next time.
      return (last = last.then(async () => {
        try { await finishAll(marked ?? assets.clearing()); } catch (e) { warn(`models: deleting is put off (${e.message})`); }
      }));
    },
    /** Whether one of the addresses in `urls` names the file at [project, upload?, file], which is in lower case. */
    usedBy: (at, urls) => urls.some((url) => { const own = placeOf(url); return !!own && own.map(low).join('/') === at.join('/'); }),
    /**
     * Deletes a project's folder. `live`: the addresses of the models of the projects that still exist. No upload gives a
     * project a model in another one's folder; should a row say so all the same, that upload stays, or, when it is a file
     * from before uploads had folders, all such files, because the files beside a model cannot be told apart.
     */
    async dropProject(project, live) {
      const folder = path.join(dir, project), all = { recursive: true, force: true, maxRetries: 5, retryDelay: 50 };
      const used = live.map(placeOf).filter((own) => own && low(own[0]) === low(project));
      if (!used.length) return rm(folder, all);
      warn(`models: files of the deleted project ${project} stay, because another project uses them`);
      for (const e of await fsp.readdir(folder, { withFileTypes: true }).catch(() => [])) {
        if (!used.some((own) => (own.length === 3 ? low(own[1]) === low(e.name) : e.isFile()))) await rm(path.join(folder, e.name), all);
      }
    },
    /** Deletes the folder of an upload that was refused, and has no row. */
    dropUpload: (project, upload) => rm(path.join(dir, project, upload), { recursive: true, force: true }).catch((e) => warn(`models: a refused upload is not deleted (${e.message})`)),
  };
}

/**
 * A .gltf names its buffers and images, often in a folder (textures/wood.jpg). An upload's files are stored side by side,
 * under names that `storedName` gives, so the names in the .gltf are changed to those. Only a name whose file was sent is
 * changed; an address elsewhere (http:, data:) is not a file of the upload. A .glb carries its files inside.
 * @param {string} text the .gltf as sent
 * @param {string[]} stored the names under which the upload's files are stored
 * @param {(name: string) => string} storedName
 * @returns {{ text: string, files: { named: number, missing: string[] }, clash?: string } | null} null when the text is no glTF,
 *   or none that can be written again: it is then kept as sent. `clash`: one file name that the model uses for two files in different folders.
 */
export function gatherGltf(text, stored, storedName) {
  let doc; try { doc = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { return null; }   // a byte order mark is allowed in front, and no part of the JSON
  const parts = [doc?.buffers, doc?.images].filter(Array.isArray).flat().filter((x) => typeof x?.uri === 'string' && x.uri && !/^([a-z][a-z0-9+.-]*:|\/\/)/i.test(x.uri));
  const have = new Set(stored), named = new Map(), missing = new Set();
  let changed = false, clash;
  for (const part of parts) {
    let uri = part.uri; try { uri = decodeURIComponent(uri); } catch { /* a stray %: the name as it is */ }
    const whole = path.posix.normalize(uri.replaceAll('\\', '/')), bare = path.posix.basename(whole);
    const file = storedName(bare);
    if (!have.has(file)) { missing.add(whole); continue; }
    if (named.has(file) && named.get(file) !== whole) clash = bare;
    named.set(file, whole);
    if (part.uri !== file) { part.uri = file; changed = true; }
  }
  if (changed) try { text = JSON.stringify(doc); } catch { return null; }   // nested too deep to be written again
  return { text, files: { named: named.size + missing.size, missing: [...missing].slice(0, 20) }, ...(clash ? { clash } : {}) };
}
