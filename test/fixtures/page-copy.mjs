// A copy of what the page server needs, for the tests that start one: the page, the shared code, vite.config.js, and
// the files that the config imports from the repository, directly or through each other. Nothing else is copied.
import fs from 'node:fs';
import path from 'node:path';
import { loadConfigFromFile } from 'vite';

const ROOT = path.resolve(import.meta.dirname, '../..');

/** Fills `dir` and gives the paths, relative to it, of vite.config.js and the files it imports. */
export async function copyPage(dir) {
  // Vite bundles the config to load it, and names every file of the repository that went into the bundle
  const { dependencies } = await loadConfigFromFile({ command: 'serve', mode: 'development' }, path.join(ROOT, 'vite.config.js'), ROOT, 'silent');
  const config = [...new Set(['vite.config.js', ...dependencies.map((file) => path.relative(ROOT, path.resolve(ROOT, file)))])];
  for (const part of ['client', 'shared', ...config]) fs.cpSync(path.join(ROOT, part), path.join(dir, part), { recursive: true });
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'junction');
  return config;
}
