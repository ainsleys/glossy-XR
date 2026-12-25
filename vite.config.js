import { defineConfig, isFileLoadingAllowed, normalizePath } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';
import fs from 'node:fs';
import path from 'node:path';
import { noticesPlugin } from './scripts/third-party.mjs';

// WebXR and getUserMedia need a secure context. http://localhost already
// counts as one, so plain HTTP is the default for desktop work. A headset on
// the LAN hits the machine by IP, which is not secure, so for that run
//   HTTPS=1 npm run client
// and accept the self-signed certificate once in the headset browser.
// The API server (Express + Socket.IO) runs on :3000 and is proxied here, so
// the client only ever talks to one origin.
const useHttps = process.env.HTTPS === '1';
const api = `http://localhost:${process.env.API_PORT || 3000}`;   // the test harness runs a second API on another port
const port = Number(process.env.VITE_PORT || 5173);

// The only folders the page server hands files out of. Without this list Vite
// hands out any file below the folder that holds package.json, so anybody who
// can open the page could also fetch the database and the recordings in data/.
// It is a list of what is allowed, so a file or folder added later is refused
// until it is named here. Vite's own refusals (.env files, keys, .git) still
// apply inside these folders. node_modules is allowed whole: it holds public
// packages and Vite's cache of them, and which files a page asks for changes with each
// update. Its real path is there for a checkout whose node_modules is a link.
const here = import.meta.dirname;
const real = (p) => (fs.existsSync(p) ? fs.realpathSync.native(p) : p);
const packages = path.join(here, 'node_modules');
const served = [path.join(here, 'client'), path.join(here, 'shared'), packages, real(packages)];

// A data folder inside one of those would be handed out, and one inside
// client/public would be copied into the build, so neither starts. The same for
// dist/, which vite preview and the production server hand out whole, and which
// a build empties. The data folder may not exist yet: then the nearest folder
// above it that does exist says where it will be.
const place = (p) => (fs.existsSync(p) || p === path.dirname(p) ? real(p) : path.join(place(path.dirname(p)), path.basename(p)));
const data = path.resolve(process.env.GLOSSY_DATA || path.join(here, 'data'));
const under = (p) => `${p}${path.sep}`.toLowerCase();   // some file systems ignore letter case
const holder = [...served, path.join(here, 'dist')].find((dir) => under(place(data)).startsWith(under(place(dir))));
if (holder) throw new Error(`GLOSSY_DATA is inside ${path.basename(holder)}/, which is handed out to anyone who opens the page. Name another folder.`);

// Two things a Vite server does on request that no visitor of the page has
// business with. /__open-in-editor?file= starts an editor on this machine with
// any file that exists here. It is refused for every caller, not only for other
// machines: a headset on a USB cable, and any web page open in this machine's
// browser, arrive from this machine's own address too. And the live-reload
// WebSocket acts on messages, where one malformed message stops the server. The
// page only listens there, so the server hears nothing; reloading still works.
const noRemoteControl = {
  name: 'no-remote-control',
  configureServer(server) {
    server.middlewares.use('/__open-in-editor', (_req, res) => { res.statusCode = 403; res.end('The page server does not open files in an editor.'); });
    server.ws.on('connection', (socket) => { socket.removeAllListeners('message'); });   // runs after Vite's own listener for a new connection has added its message handler
  },
};

// Vite checks the list above before most of its loaders read a file, but not
// before its wasm loader, which puts parts of the file into an error text. This
// hook runs before every loader. It checks the path as a loader would open it:
// ../ resolved, a relative name taken from the working folder, and with or
// without what follows a ? or #. A name with no file behind it goes on to Vite.
const checkBeforeLoading = {
  name: 'check-before-loading',
  apply: 'serve',
  load: {
    order: 'pre',
    handler(id) {
      if (id.startsWith('\0')) return;   // a module that a plugin makes up, not a file
      const config = this.environment.getTopLevelConfig();
      for (const name of new Set([id, id.split('?')[0], id.split(/[?#]/)[0]])) {
        const file = path.resolve(name);
        if (fs.existsSync(file) && !isFileLoadingAllowed(config, normalizePath(file))) throw Object.assign(new Error('Not a file of the page'), { code: 'ERR_DENIED_ID', id: file });   // the code Vite answers with 403
      }
    },
  },
};

export default defineConfig({
  root: path.join(here, 'client'),
  plugins: [noRemoteControl, checkBeforeLoading, ...(useHttps ? [basicSsl()] : []), noticesPlugin()],
  server: {
    port,
    strictPort: true,
    fs: { allow: served },
    forwardConsole: false,   // the page would send its console lines over that WebSocket
    proxy: {
      '/api': { target: api, changeOrigin: false },
      '/audio': { target: api, changeOrigin: false },
      '/models': { target: api, changeOrigin: false },
      '/socket.io': { target: api, ws: true, changeOrigin: false },
    },
  },
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    rollupOptions: { input: { room: path.join(here, 'client/index.html'), review: path.join(here, 'client/review.html') } },   // the main page and the review page
  },
});
