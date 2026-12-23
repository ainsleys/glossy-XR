// When a change of the room was first drawn. The server numbers every change (server/steps.js) and sends the number with it.
// This page answers with the page time of the first frame that showed the change, on the clock of the session log. It never
// answers before a frame really showed it: an asset that is out of view, or whose file still loads, is waited for. A
// change that another one replaced before any frame showed it gets no answer, and neither does a change of an asset that is
// hidden: only the step that hid it is seen, in the first frame without it.
//
// The person at this page sees a change of their own before the server hears of it. So each asset keeps the time at which
// each state it was in was first drawn, and a change of this page's own is answered with that.

const SEEN_MAX = 100;                // states kept for one asset

/**
 * @param {object} o
 * @param {Map<string, object>} o.loaded the assets in the scene; an entry has group, model, stateKey, seen, fresh and drawnFrame
 * @param {(n: number, t: number) => void} o.report
 */
export function createDrawn({ loaded, report }) {
  let waiting = [];                  // { n, item, what: 'gone' | 'hidden' | 'appear' | 'change', key, own }

  /** Whether the frame that was just rendered drew the entry. Splats have a renderer of their own, which tells nobody: they count as drawn once they are loaded, also out of view. */
  const drew = (e, frame) => e.group.visible && (e.drawnFrame === frame || e.model?.kind === 'splat');

  return {
    /** The entry is in another state from now on. */
    restate(e, key) {
      if (e.stateKey === key) return;
      e.stateKey = key; e.fresh = true; e.seen.delete(key);
      if (e.seen.size > SEEN_MAX) e.seen.delete(e.seen.keys().next().value);
    },
    /** Step n changed an asset, and the page has taken it over. */
    wait(step) {
      waiting = waiting.filter((w) => w.item !== step.item || (w.what === 'appear' && step.what !== 'gone' && step.what !== 'appear'));
      waiting.push(step);
    },
    clear() { waiting = []; },
    /** After each rendered frame: its number and its page time. */
    frame(frame, t) {
      for (const e of loaded.values()) if (e.fresh && (!e.group.visible || drew(e, frame))) { e.fresh = false; e.seen.set(e.stateKey, t); }
      if (!waiting.length) return;
      waiting = waiting.filter((w) => {
        const e = loaded.get(w.item);
        let at;
        if (w.what === 'gone') at = e ? undefined : t;
        else if (!e) return true;
        else if (w.what === 'appear') at = drew(e, frame) ? t : undefined;
        else if (w.own) at = e.seen.get(w.key);
        else if (w.what === 'hidden') at = e.group.visible ? undefined : t;
        else at = e.stateKey === w.key && drew(e, frame) ? t : undefined;
        if (at === undefined) return true;
        report(w.n, at);
        return false;
      });
    },
  };
}
