// The files of uploaded models: which asset uses a file, whether it may be served, and deleting it. A removed asset is
// kept for a while so that it can come back (server/steps.js). While it is removed its files do not answer.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const name = (p) => path.posix.basename(p).toLowerCase();   // the disk may not tell upper from lower case, so this does not either
const parts = (url) => url.split('/').filter(Boolean).slice(1);   // /models/<project>/[<upload>/]<file>

/** @param {{ dir: string, assets: object }} o dir: where the files are; assets: the asset functions of server/db.js */
export function createModelFiles({ dir, assets }) {
  /** Uploads from before each had a folder lie side by side in the project's folder. These are the files such an asset uses. */
  const known = new Map();
  function filesOf(asset) {
    if (known.has(asset.url)) return known.get(asset.url);
    const [project, file] = parts(asset.url), at = path.join(dir, project, file), used = new Set([name(file)]);
    const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
    if (/\.gltf$/i.test(file)) {
      try { const doc = JSON.parse(read(at)); for (const { uri } of [...(doc.buffers || []), ...(doc.images || [])]) if (uri && !uri.startsWith('data:')) used.add(name(decodeURIComponent(uri))); } catch { /* not a glTF: the file alone */ }
    } else if (/\.obj$/i.test(file)) {
      const mtl = at.replace(/\.obj$/i, '.mtl');            // the one that the page's loader asks for
      used.add(name(mtl));
      for (const m of read(mtl).matchAll(/^\s*(?:map_\w+|bump|disp|decal|refl)\s+(?:.*\s)?(\S+)\s*$/gm)) used.add(name(m[1]));
    }
    known.set(asset.url, used);
    return used;
  }
  /** Whether the asset uses the file at [project, upload?, file]. */
  function uses(asset, at) {
    const own = parts(asset.url);
    if (own.length !== at.length) return false;
    return at.length === 3 ? own[1].toLowerCase() === at[1] : filesOf(asset).has(at[1]);
  }
  return {
    /** Whether every asset that uses this file is removed. A file that no asset uses is not held back. */
    heldBack(pathname) {
      const at = path.posix.normalize(pathname).split('/').filter(Boolean).map((p) => p.toLowerCase());
      if (at.length < 2 || at.length > 3 || !assets.anyRemoved(at[0])) return false;
      const users = assets.all(at[0]).filter((a) => uses(a, at));
      return users.length > 0 && users.every((a) => a.removed);
    },
    /** Deletes the files of an asset whose row is gone. A file that another asset uses stays. */
    async remove(asset) {
      const [project, ...rest] = parts(asset.url), others = assets.all(project.toLowerCase()).filter((a) => a.id !== asset.id);
      if (rest.length === 2) {
        if (!others.some((a) => uses(a, [project, rest[0].toLowerCase(), name(rest[1])]))) await fsp.rm(path.join(dir, project, path.basename(rest[0])), { recursive: true, force: true }).catch(() => {});
        return;
      }
      for (const f of filesOf(asset)) if (!others.some((a) => uses(a, [project, f]))) await fsp.rm(path.join(dir, project, f), { force: true }).catch(() => {});
      known.delete(asset.url);
    },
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
    // multer reads a file name as Latin-1, so a name with other letters may be stored under what those bytes gave
    const file = [bare, Buffer.from(bare).toString('latin1')].map(storedName).find((n) => have.has(n));
    if (!file) { missing.add(whole); continue; }
    if (named.has(file) && named.get(file) !== whole) clash = bare;
    named.set(file, whole);
    if (part.uri !== file) { part.uri = file; changed = true; }
  }
  return { text: changed ? JSON.stringify(doc) : text, files: { named: named.size + missing.size, missing: [...missing].slice(0, 20) }, ...(clash ? { clash } : {}) };
}
