// For the tests that start a page server. First a copy of what it needs: the page, the shared code, vite.config.js, and
// the files that the config imports from the repository, directly or through each other. Nothing else is copied.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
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

// The page server runs in a process of its own, in the copy's folder, as npm would start it. So the test's own process
// keeps its folder and its environment. The child ends when its input does, so it does not outlive the test.
const CHILD = `import { createServer } from 'vite';
process.stdin.resume().on('end', () => process.exit());
const [cacheDir, logLevel] = process.argv.slice(1);
const server = await createServer({ cacheDir, logLevel, server: { port: 0, strictPort: false, host: '127.0.0.1' } });
await server.listen();
console.log('READY ' + server.httpServer.address().port);`;

/** Starts the page server of the copy in `dir`. Rejects, with what the server printed, when it does not start. */
export async function startPage(dir, { env = {}, logLevel = 'silent', cacheDir = '.cache' } = {}) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', CHILD, cacheDir, logLevel], { cwd: dir, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  const page = {
    child, port: null, output: '',
    // killed, not asked: closing waits for every request that Vite still works on, so one that hangs would keep it for ever
    async stop() { if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await once(child, 'exit'); } },
  };
  const closed = once(child, 'close');
  const ready = new Promise((resolve) => {
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => {
      page.output += d;
      const port = /^READY (\d+)$/m.exec(page.output)?.[1];
      if (port) { page.port = Number(port); resolve(); }
    });
  });
  let timer;
  await Promise.race([ready, closed, new Promise((resolve) => { timer = setTimeout(resolve, 20000); })]);
  clearTimeout(timer);
  if (!page.port) { await page.stop(); throw new Error(`the page server did not start:\n${page.output}`); }
  return page;
}
