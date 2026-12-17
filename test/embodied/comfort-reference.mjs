// Builds the comfort reference from worn sessions' traces: each session's comfort rates (comfort-rules.mjs) and the
// envelope, the largest of each rate among the sessions that carried the view at all. A run's `comfort.reference` in the
// driver's /checker/state and comfort.mjs's output then say which of its rates lie beyond anything a wearer has been
// through with this page.
//
//   node test/embodied/comfort-reference.mjs --out test/embodied/comfort-reference.json [--note "..."] <trace.ndjson>...
//
// The traces themselves stay where they are; the file holds session ids (the first eight characters of each file name),
// durations, metres and rates, nothing else. The wearer's own account of each session is not in the traces: put what is
// known in the note, and in docs/FINDINGS.md.
import fs from 'node:fs';
import path from 'node:path';
import { comfort, framesOf, makeReference } from './comfort-rules.mjs';

const args = process.argv.slice(2);
const arg = (name, dflt) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : dflt; };
const files = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
if (!files.length) { console.error('usage: node comfort-reference.mjs --out <file.json> [--note "..."] <trace.ndjson>...'); process.exit(1); }
const sessions = files.map((f) => ({ id: path.basename(f).slice(0, 8), result: comfort(framesOf(fs.readFileSync(f, 'utf8'))) }));
const ref = { made: new Date().toISOString().slice(0, 10), ...makeReference(sessions, arg('note', '')) };
const out = arg('out', null);
if (out) { fs.writeFileSync(out, JSON.stringify(ref, null, 1) + '\n'); console.error(`wrote ${out}: ${ref.sessions.length} sessions, ${ref.travelled} with travel`); }
else console.log(JSON.stringify(ref, null, 1));
