// Downloads the Poly Haven models and textures that test/fixtures/assemble-interiors.mjs places, once each, and checks
// every file against the md5 that Poly Haven's API gives for it.
//
//   node test/fixtures/fetch-polyhaven.mjs --assets ~/xr-annotation/test-assets/polyhaven
//
// Models go to <assets>/models/<id>/ with the layout their .gltf expects (<id>_1k.gltf, <id>.bin, textures/*.jpg), at
// the 1k texture size. Textures for the room shell go to <assets>/textures/<id>/<id>_diff_1k.jpg (the colour map only).
// A file that is already there with the right md5 is not fetched again. <assets>/SOURCES.md lists every asset with its
// Poly Haven page and licence. Everything on Poly Haven is CC0. The script sends nothing but the GET requests for
// these files and the API's file lists.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MODEL_IDS, TEXTURE_IDS } from './assemble-interiors.mjs';

const API = 'https://api.polyhaven.com';
// The API's answer names where each file is served from and where it goes on disk; both are checked before use, since
// the answer is data from a server: only Poly Haven's own download host, and no path that climbs out of the model's folder.
const DL_HOSTS = new Set(['dl.polyhaven.org', 'dl.polyhaven.com']);
function safeUrl(u) { const h = new URL(u).host; if (!DL_HOSTS.has(h)) throw new Error(`download from an unexpected host: ${h}`); return u; }
function safeJoin(dir, rel) { const p = path.resolve(dir, rel); if (!p.startsWith(path.resolve(dir) + path.sep)) throw new Error(`a file path that leaves the folder: ${rel}`); return p; }
const md5 = (buf) => crypto.createHash('md5').update(buf).digest('hex');

async function getJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
}

/** Fetches `url` to `file` unless the file is already there with the md5 `sum`; throws when the download's md5 differs. */
async function fetchFile(url, file, sum) {
  if (fs.existsSync(file) && md5(fs.readFileSync(file)) === sum) return false;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (md5(buf) !== sum) throw new Error(`${url}: md5 ${md5(buf)}, expected ${sum}`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buf);
  return true;
}

export async function fetchAll(assets) {
  const rows = [];
  let fetched = 0;
  for (const id of MODEL_IDS) {
    const files = await getJson(`${API}/files/${id}`);
    const g = files.gltf?.['1k']?.gltf;
    if (!g) throw new Error(`${id}: no 1k glTF on Poly Haven`);
    const dir = path.join(assets, 'models', id);
    if (await fetchFile(safeUrl(g.url), path.join(dir, path.basename(new URL(g.url).pathname)), g.md5)) fetched++;
    for (const [rel, f] of Object.entries(g.include || {})) if (await fetchFile(safeUrl(f.url), safeJoin(dir, rel), f.md5)) fetched++;
    rows.push({ id, type: 'model' });
  }
  for (const id of TEXTURE_IDS) {
    const files = await getJson(`${API}/files/${id}`);
    const f = files.Diffuse?.['1k']?.jpg;
    if (!f) throw new Error(`${id}: no 1k diffuse JPEG on Poly Haven`);
    if (await fetchFile(f.url, path.join(assets, 'textures', id, `${id}_diff_1k.jpg`), f.md5)) fetched++;
    const info = await getJson(`${API}/info/${id}`);
    rows.push({ id, type: 'texture', dimensions: info.dimensions });
  }
  const lines = ['# Poly Haven assets', '', 'Downloaded by test/fixtures/fetch-polyhaven.mjs for test/fixtures/assemble-interiors.mjs. Every file was checked against the md5 that the Poly Haven API gives. All are CC0 (public domain), https://polyhaven.com/license.', '', '| id | type | page | licence |', '| --- | --- | --- | --- |'];
  for (const r of rows) lines.push(`| ${r.id} | ${r.type} | https://polyhaven.com/a/${r.id} | CC0 |`);
  fs.writeFileSync(path.join(assets, 'SOURCES.md'), lines.join('\n') + '\n');
  // texture sizes in metres, which the shell's UVs need
  const sizes = Object.fromEntries(rows.filter((r) => r.type === 'texture').map((r) => [r.id, (r.dimensions || [1000, 1000]).map((d) => d / 1000)]));
  fs.writeFileSync(path.join(assets, 'textures', 'sizes.json'), JSON.stringify(sizes, null, 2) + '\n');
  return { models: MODEL_IDS.length, textures: TEXTURE_IDS.length, fetched };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--assets');
  if (i < 0 || !process.argv[i + 1]) { console.error('usage: node test/fixtures/fetch-polyhaven.mjs --assets <folder>'); process.exit(1); }
  const r = await fetchAll(path.resolve(process.argv[i + 1]));
  console.log(`${r.models} models and ${r.textures} textures in place, ${r.fetched} files fetched`);
}
