// Checks that a limited actor stayed inside its limits. Reads the agent's
// transcript (JSON lines) and lists every tool call that was not a curl to the
// driver's /act or /frame, or a read of a frame PNG.
//
//   node test/embodied/audit-actor.mjs <transcript.jsonl> <driver port>
import fs from 'node:fs';
const [file, port] = process.argv.slice(2);
const calls = [];
const walk = (o) => { if (!o || typeof o !== 'object') return; if (o.type === 'tool_use' && o.name) calls.push(o); for (const v of Array.isArray(o) ? o : Object.values(o)) walk(v); };
for (const line of fs.readFileSync(file, 'utf8').split('\n')) { if (!line.trim()) continue; try { walk(JSON.parse(line)); } catch {} }
const seen = new Set(), bad = []; let acts = 0, frames = 0, reads = 0, discarded = 0;
const curl = new RegExp(`^curl -s (-X POST )?["']?(http://)?localhost:${port}/(act|frame)["']?( -d '[^']*')?( -H '[^']*')?( ?> ?/dev/null)?\\s*$`);   // a reply thrown away is still a body command; it is counted below
for (const c of calls) {
  if (c.id && seen.has(c.id)) continue; seen.add(c.id);
  if (c.name === 'Bash') {
    const cmd = String(c.input?.command || '').trim();
    // several curl commands in one call are fine, joined by newlines, ; or && (with echo between them)
    const parts = cmd.split(/\n|;|&&/).map((s) => s.trim()).filter((s) => s && !/^echo( ""| ''|)?$/.test(s) && !/^sleep \d+(\.\d+)?$/.test(s));
    for (const p of parts) { if (curl.test(p)) { if (p.includes('/act')) acts++; else frames++; if (/\/dev\/null/.test(p)) discarded++; } else bad.push({ tool: 'Bash', what: p.slice(0, 200) }); }
  } else if (c.name === 'Read') {
    const p = String(c.input?.file_path || '');
    if (/\/test-results\/embodied\/[\w-]+\/(frame|sharp)-\d+\.png$/.test(p) || /\/test-results\/embodied\/(frame|sharp)-\d+\.png$/.test(p)) reads++; else bad.push({ tool: 'Read', what: p });
  } else if (c.name !== 'SubagentHandback') bad.push({ tool: c.name, what: JSON.stringify(c.input || {}).slice(0, 200) });   // the hand-back is the actor's report
}
console.log(JSON.stringify({ actions: acts, extraFrames: frames, framesLookedAt: reads, repliesThrownAway: discarded, outsideLimits: bad }, null, 1));
