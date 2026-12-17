// The pinch that the driver reads off a replayed hand. Recorded traces hold joints and no pinch events, so the driver
// infers the pinch from the gap between the thumb tip and the index tip.
//
// The pinch starts when the gap falls below PINCH_CONTACT_M after a fast fall (PINCH_FALL_M within PINCH_FALL_MS, when the
// samples carry a time, which the driver's always do) and ends when it rises above PINCH_RELEASE_M. Between the two the
// state holds, so a gap that wavers around the contact threshold gives one pinch. A hand that drifts down to rest just
// under the contact threshold is not pinching, and a hand that rests there, or began the replay there, and then closes
// fast is. Without a time the fall is not checked, and a replay whose first gap is already below the contact threshold
// does not pinch until the gap has first risen above the release threshold.
//
// The page gets the select PINCH_DELAY_MS after the contact (pinchDelay below). A contact that opens again above the
// release threshold before the delay is over gives no select.
//
// This file is the only copy of the rule. driver.mjs puts pinchStep and pinchDelay into the page as source text, so they
// must not use anything from outside their own bodies except the five constants, which the driver defines next to them.
//
// The contact threshold comes from worn sessions of Oct 2026. The page logged 10 right-hand selects (play:start) in
// sessions that have a trace. At the moment of each select, the gap interpolated between the trace frames on either
// side was 13 mm or less in 9 of them, with a median of 11 mm. The tenth was 23 mm.
// The release threshold is a guess that leaves room for tracking noise. None of those sessions logged a select end.
// The fall rule (pinch-rule-over-traces.mjs measures it; 17 Dec 2026, right hand, replayed at 90 Hz as the driver does):
// over the whole worn traces of Oct 2026 the contact threshold alone gave 123 pinch starts where the headset logged 10
// right-hand selects (the log holds only selects that did something, so the true count is higher); the fall rule
// removed 18 of them and still matched the same 6 logged selects. In one of the seven cut pinch clips the hand rests at
// 11 to 18 mm, never opens above 30 mm, and then closes to 5 mm, and the headset gave a select there: before the fall
// rule the replay gave none, because the hand never rose above the release threshold; with it the contact comes 11 ms
// before the headset's select. A close that never falls 10 mm within 150 ms, a very slow one, gives no pinch; none of
// the recorded pinches is that slow (their falls are 20 to 40 mm in 50 to 100 ms). A hand lost in the middle of a fall
// keeps its window: the samples before the loss count when the hand comes back within the window.
export const PINCH_CONTACT_M = 0.015;
export const PINCH_RELEASE_M = 0.030;
export const PINCH_FALL_M = 0.010, PINCH_FALL_MS = 150;
// The delay from contact to the select. On the headset the select came 40 to 82 ms after the steepest fall of the gap
// (7 recorded right-hand pinches). The contact rule alone started 31 to 71 ms before the headset's select on 6 of them,
// with a median of 64 ms.
export const PINCH_DELAY_MS = 50;

// One step of the rule for one hand. `state` is an object the caller keeps per hand, empty at the start of a replay.
// `gap` is in metres; null (a lost hand) leaves the state as it is. `t` is the sample's time in ms on the replayed
// trace's clock, for the fall rule (the window is on that clock, so it holds at any replay speed); without it the fall is not checked. Returns 'start', 'end' or null.
// After the call, state.down is true while the hand pinches.
export function pinchStep(state, gap, t) {
  if (gap == null || !Number.isFinite(gap)) return null;
  if (state.phase == null) { state.phase = gap < PINCH_CONTACT_M ? 'held' : 'open'; state.down = false; }
  let steep = t == null;
  if (t != null) {   // the gaps of the last PINCH_FALL_MS
    const r = state.recent ??= [];
    r.push([t, gap]); while (r.length && t - r[0][0] > PINCH_FALL_MS) r.shift();
    let hi = gap; for (const [, g] of r) if (g > hi) hi = g;
    steep = hi - gap >= PINCH_FALL_M;
  }
  if (state.phase !== 'closed' && gap < PINCH_CONTACT_M && steep && (t != null || state.phase === 'open')) {
    state.phase = 'closed';
    state.down = true;
    return 'start';
  }
  if (state.phase !== 'open' && gap > PINCH_RELEASE_M) {
    const was = state.phase;
    state.phase = 'open';
    state.down = false;
    return was === 'closed' ? 'end' : null;
  }
  return null;
}

// The select after a contact. `state` is a second object the caller keeps per hand. `event` is what pinchStep returned
// for this sample, and `t` is the sample's time in ms on the replayed trace's clock, so the delay scales with the replay
// speed. Returns 'start' when the select starts, 'end' when it ends, or null. The end is not delayed. A contact that
// ends before the delay is over gives neither. state.contactT is the time of the contact that the select belongs to.
export function pinchDelay(state, event, t) {
  if (event === 'start') { state.pending = true; state.contactT = t; }
  if (event === 'end') {
    state.pending = false;
    if (state.down) { state.down = false; return 'end'; }
    return null;
  }
  if (state.pending && t - state.contactT >= PINCH_DELAY_MS) { state.pending = false; state.down = true; return 'start'; }
  return null;
}
