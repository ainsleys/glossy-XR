// A clock for unit tests that wait: import this file first. setTimeout, setInterval and performance.now run on a time of their
// own, which jumps to the next timer as soon as everything that is ready has run. A test that waits three seconds takes a
// few milliseconds, the timers still run in their order, and the code under test reads a clock that agrees with them.
// The clock stands still while nothing waits. It does not change timers inside Node, such as AbortSignal.timeout.
const timers = new Map();                                      // id -> { at, run, every }
let now = 1000, last = 0, running = false;                     // not from 0: the page's code reads 0 as "never"
const soon = setImmediate;
function add(run, ms, every) {
  const id = ++last, wait = Math.max(1, Number(ms) || 0);
  timers.set(id, { at: now + wait, run, every: every ? wait : 0 });
  if (!running) { running = true; soon(step); }
  return id;
}
function step() {
  let next = null, id;
  for (const [k, t] of timers) if (!next || t.at < next.at) { next = t; id = k; }   // of two at one time the older runs first
  if (!next) { running = false; return; }
  now = next.at;
  if (next.every) next.at += next.every; else timers.delete(id);
  try { next.run(); } finally { soon(step); }                  // setImmediate: the promises this timer settled go on before the next one
}
globalThis.setTimeout = (run, ms, ...args) => add(() => run(...args), ms, false);
globalThis.setInterval = (run, ms, ...args) => add(() => run(...args), ms, true);
globalThis.clearTimeout = globalThis.clearInterval = (id) => { timers.delete(id); };
performance.now = () => now;
