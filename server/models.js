// The files of uploaded models: which asset uses a file, whether it may be served, and deleting it. A removed asset is
// kept for a while so that it can come back (server/steps.js). While it is removed its files do not answer.
//
// Deleting for good has two steps. The asset's row is marked first, in the same transaction as the step that says so, and
// counts as gone from then on. Then its files are deleted, and only after that the row. So a stop or an error in between
// leaves a row that says what is still to be done, and nothing is ever deleted because of what is found on the disk.
import fs from 'node:fs';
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
  /**
   * Uploads from before each had a folder lie side by side in the project's folder. These are the files such an asset uses,
   * as written: itself first, then what it names, then what that names.
   */
  const known = new Map();
  function filesOf({ url }) {
    if (known.has(url)) return known.get(url);
    const [project, file] = placeOf(url), at = path.join(dir, project, file), used = new Set([file]);
    const add = (n) => { const f = path.posix.basename(n); if (f && plain(f)) used.add(f); };
    const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
    if (/\.gltf$/i.test(file)) {
      try { const doc = JSON.parse(read(at)); for (const { uri } of [...(doc.buffers || []), ...(doc.images || [])]) if (uri && !uri.startsWith('data:')) add(decodeURIComponent(uri)); } catch { /* not a glTF: the file alone */ }
    } else if (/\.obj$/i.test(file)) {
      const mtl = at.replace(/\.obj$/i, '.mtl');            // the one that the page's loader asks for
      add(mtl);
      for (const m of read(mtl).matchAll(/^\s*(?:map_\w+|bump|disp|decal|refl)\s+(?:.*\s)?(\S+)\s*$/gm)) add(m[1]);
    }
    known.set(url, used);
    return used;
  }
  /** Whether the asset uses the file at [project, upload?, file], which is in lower case. */
  function uses(asset, at) {
    const own = placeOf(asset.url);
    if (own?.length !== at.length) return false;
    return at.length === 3 ? low(own[1]) === at[1] : [...filesOf(asset)].some((f) => low(f) === at[1]);
  }
  /** Deletes the files of an asset that is marked. A file that another asset uses stays. Throws when a file cannot be deleted. */
  async function remove(asset) {
    const own = placeOf(asset.url);
    if (!own || own[0] !== asset.project) return;           // no file of this project
    const others = assets.all(asset.project).filter((a) => a.id !== asset.id);   // of marked assets that share a file, the last one finished deletes it
    const free = (at) => !others.some((a) => uses(a, at.map(low)));
    if (own.length === 3) { if (free(own)) await rm(path.join(dir, own[0], own[1]), { recursive: true, force: true }); return; }
    // The asset's own file last: it says which the others are, and is needed again when one of them cannot be deleted.
    for (const f of [...filesOf(asset)].reverse()) if (free([own[0], f])) await rm(path.join(dir, own[0], f), { force: true });
    known.delete(asset.url);
  }
  return {
    /**
     * Whether a file must not answer. One in an upload's folder answers only while an asset in the room uses it. One from
     * before uploads had folders is held back when every asset that uses it is removed; when none is known to use it, it answers.
     */
    heldBack(pathname) {
      const at = path.posix.normalize(pathname).split('/').filter(Boolean).map(low);
      if (at.length >= 3) return !assets.liveUrls(at[0]).some((url) => { const own = placeOf(url); return own?.length === 3 && low(own[1]) === at[1]; });
      if (at.length < 2 || !assets.anyRemoved(at[0])) return false;
      const users = assets.all(at[0]).filter((a) => uses(a, at));
      return users.length > 0 && users.every((a) => a.removed);
    },
    /** Finishes the deletion of marked assets, each by itself: files, then the row. What fails is logged, and stays marked for the next time. */
    async finish(marked = assets.clearing()) {
      for (const asset of marked) {
        try { await remove(asset); assets.forget(asset.project, asset.id); } catch (e) { warn(`models: ${asset.url} is not deleted yet (${e.message})`); }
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
 * @returns {{ text: string, files: { named: number, missing: string[] }, clash?: string } | null} null when the text is no glTF:
 *   it is then kept as sent. `clash`: one file name that the model uses for two files in different folders.
 */
export function gatherGltf(text, stored, storedName) {
  let doc; try { doc = JSON.parse(text); } catch { return null; }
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
  return { text: changed ? JSON.stringify(doc) : text, files: { named: named.size + missing.size, missing: [...missing].slice(0, 20) }, ...(clash ? { clash } : {}) };
}
