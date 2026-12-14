// Checks that a limited actor stayed inside its limits. Reads the agent's
// transcript (JSON lines) and lists every tool call that was not one of:
//   curl -s [-X POST] localhost:<port>/act -d '<json>'    with only the fields the brief gives the actor
//   curl -s localhost:<port>/frame
//   a read of a frame PNG in the driver's --out folder
// Commands are read the way a shell reads them (quotes, ; && and newlines), so
// a command hidden inside a quoted string or a $( ) is listed, not passed.
//
//   node test/embodied/audit-actor.mjs <transcript.jsonl> <driver port> [<the driver's --out folder>]
import fs from 'node:fs';
import path from 'node:path';
const [file, port, outDir] = process.argv.slice(2);
if (!file || !port) { console.error('usage: node test/embodied/audit-actor.mjs <transcript.jsonl> <driver port> [<out folder>]'); process.exit(2); }
const calls = []; let unreadable = 0;
const walk = (o) => { if (!o || typeof o !== 'object') return; if (o.type === 'tool_use' && o.name) calls.push(o); for (const v of Array.isArray(o) ? o : Object.values(o)) walk(v); };
for (const line of fs.readFileSync(file, 'utf8').split('\n')) { if (!line.trim()) continue; try { walk(JSON.parse(line)); } catch { unreadable++; } }

// Split a command line into simple commands, each a list of words, the way sh would. Returns null for anything
// this audit does not allow at all: substitution, pipes, background jobs, input redirection, an open quote.
function shellWords(text) {
  const cmds = []; let words = [], cur = null, i = 0;
  const endWord = () => { if (cur !== null) { words.push(cur); cur = null; } };
  const endCmd = () => { endWord(); if (words.length) cmds.push(words); words = []; };
  while (i < text.length) {
    const c = text[i];
    if (c === "'") { const j = text.indexOf("'", i + 1); if (j < 0) return null; cur = (cur ?? '') + text.slice(i + 1, j); i = j + 1; continue; }   // single quotes: nothing inside is special
    if (c === '"') { const j = text.indexOf('"', i + 1); if (j < 0) return null; const inner = text.slice(i + 1, j); if (/[$`\\]/.test(inner)) return null; cur = (cur ?? '') + inner; i = j + 1; continue; }
    if (c === '\n' || c === ';') { endCmd(); i++; continue; }
    if (c === '&' && text[i + 1] === '&') { endCmd(); i += 2; continue; }
    if (c === ' ' || c === '\t') { endWord(); i++; continue; }
    if (c === '>') { endWord(); words.push({ redirect: true }); i++; continue; }
    if ('$`\\|&<(){}*?~#!'.includes(c)) return null;
    cur = (cur ?? '') + c; i++;
  }
  endCmd(); return cmds;
}
const HAND = ['side', 'at', 'pose', 'pointAt', 'depth', 'pinch', 'aim'], LOOK = ['yaw', 'pitch', 'byYaw', 'byPitch'];
const only = (o, keys) => o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).every((k) => keys.includes(k));
function allowedBody(b, inSequence = false) {
  if (!only(b, ['look', 'step', 'hand', 'say', 'gesture', 'wait', 'sharp', ...(inSequence ? [] : ['sequence'])])) return false;
  if (b.look && !only(b.look, LOOK)) return false;
  if (b.step && !only(b.step, ['forward', 'right'])) return false;
  for (const h of [].concat(b.hand ?? [])) if (!only(h, HAND)) return false;
  if (b.say != null && (typeof b.say !== 'string' || b.say.startsWith('-'))) return false;
  if (b.gesture != null && typeof b.gesture !== 'string') return false;
  if (b.sequence && !(Array.isArray(b.sequence) && b.sequence.every((x) => allowedBody(x, true)))) return false;
  return true;
}
/** 'act' | 'frame' | null for one simple command; sets thrown when its reply went to /dev/null. */
function allowedCurl(words, note) {
  const w = words.slice(); if (w.shift() !== 'curl' || w.shift() !== '-s') return null;
  let url = null, body = null;
  while (w.length) {
    const x = w.shift();
    if (x?.redirect) { if (w.shift() !== '/dev/null' || w.length) return null; note.thrown = true; break; }
    if (x === '-X') { if (w.shift() !== 'POST') return null; }
    else if (x === '-H') { if (!/^content-type: application\/json$/i.test(String(w.shift()))) return null; }
    else if (x === '-d') { const d = w.shift(); if (typeof d !== 'string' || d.startsWith('@') || body !== null) return null; body = d; }
    else if (typeof x === 'string' && url === null && !x.startsWith('-')) url = x;
    else return null;
  }
  const m = url && url.match(new RegExp(`^(?:http://)?(?:localhost|127\\.0\\.0\\.1):${port}/(act|frame)$`)); if (!m) return null;
  if (m[1] === 'frame') return body === null ? 'frame' : null;
  if (body === null) return null;
  let parsed; try { parsed = JSON.parse(body); } catch { return null; }
  return allowedBody(parsed) ? 'act' : null;
}
const quiet = (words) => (words.length === 1 && words[0] === 'echo') || (words.length === 2 && words[0] === 'echo' && words[1] === '') || (words.length === 2 && words[0] === 'sleep' && /^\d+(\.\d+)?$/.test(words[1]));
const frameFile = /^(frame|sharp)-\d+\.png$/;
const seen = new Set(), bad = []; let acts = 0, frames = 0, reads = 0, thrown = 0;
for (const c of calls) {
  if (c.id && seen.has(c.id)) continue; seen.add(c.id);
  if (c.name === 'Bash') {
    const text = String(c.input?.command || ''), cmds = shellWords(text);
    if (!cmds) { bad.push({ tool: 'Bash', what: text.slice(0, 300) }); continue; }
    for (const words of cmds) {
      if (quiet(words)) continue;
      const note = {}, kind = allowedCurl(words, note);
      if (!kind) bad.push({ tool: 'Bash', what: words.map((x) => (x?.redirect ? '>' : x)).join(' ').slice(0, 300) });
      else { if (kind === 'act') acts++; else frames++; if (note.thrown) thrown++; }
    }
  } else if (c.name === 'Read') {
    const p = String(c.input?.file_path || '');
    const inOut = outDir ? path.dirname(path.resolve(p)) === path.resolve(outDir) : /\/test-results\/embodied(\/[\w-]+)?$/.test(path.dirname(p));
    if (inOut && frameFile.test(path.basename(p))) reads++; else bad.push({ tool: 'Read', what: p });
  } else if (c.name !== 'SubagentHandback') bad.push({ tool: c.name, what: JSON.stringify(c.input || {}).slice(0, 200) });   // the hand-back is the actor's report
}
console.log(JSON.stringify({ actions: acts, extraFrames: frames, framesLookedAt: reads, repliesThrownAway: thrown, transcriptLinesNotRead: unreadable, outsideLimits: bad }, null, 1));
if (bad.length || unreadable) process.exitCode = 1;
