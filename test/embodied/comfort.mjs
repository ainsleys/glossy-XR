// Comfort proxies for a session: how much the view was carried and turned artificially, and the motions known to bring
// on nausea (test/embodied/comfort-rules.mjs). Reads a trace file, or a session's trace from a server.
//
//   node test/embodied/comfort.mjs <trace.ndjson>
//   node test/embodied/comfort.mjs --api-port 3380 [--project <id>] [--session <id>]   (the latest trace when not named)
//
// Prints one JSON object: the measures, and `flags` for each proxy threshold passed. It measures and does not pass or fail.
import fs from 'node:fs';
import { comfort, framesOf } from './comfort-rules.mjs';

const arg = (name, dflt) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : dflt; };
const file = process.argv.slice(2).find((a) => !a.startsWith('--') && process.argv[process.argv.indexOf(a) - 1]?.startsWith('--') === false);
let text;
if (file && !fs.existsSync(file)) { console.error(`no such file: ${file}`); process.exit(1); }
if (file) text = fs.readFileSync(file, 'utf8');
else {
  const api = `http://localhost:${arg('api-port', 3310)}`;
  let project = arg('project', null);
  if (!project) { const list = await (await fetch(`${api}/api/projects`)).json(); if (!list.length) { console.error('no project on that server'); process.exit(1); } project = list[0].id; }
  let session = arg('session', null);
  if (!session) { const traces = await (await fetch(`${api}/api/projects/${project}/traces`)).json(); if (!traces.length) { console.error('no trace for that project'); process.exit(1); } session = traces.sort((a, b) => a.modified < b.modified ? 1 : -1)[0].session; }
  text = await (await fetch(`${api}/api/projects/${project}/traces/${session}`)).text();
}
console.log(JSON.stringify(comfort(framesOf(text)), null, 1));
