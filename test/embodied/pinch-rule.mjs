// The pinch that the driver reads off a replayed hand. Recorded traces hold joints and no pinch events, so the driver
// infers the pinch from the gap between the thumb tip and the index tip.
//
// The pinch starts when the gap falls below PINCH_CONTACT_M and ends when it rises above PINCH_RELEASE_M. Between the
// two the state holds, so a gap that wavers around the contact threshold gives one pinch. A replay whose first gap is
// already below the contact threshold does not pinch until the gap has first risen above the release threshold,
// because the start of that pinch was before the replay.
//
// The page gets the select PINCH_DELAY_MS after the contact (pinchDelay below). A contact that opens again above the
// release threshold before the delay is over gives no select.
//
// This file is the only copy of the rule. driver.mjs puts pinchStep and pinchDelay into the page as source text, so they
// must not use anything from outside their own bodies except the three constants, which the driver defines next to them.
//
// The contact threshold comes from worn sessions of Oct 2026. The page logged 10 right-hand selects (play:start) in
// sessions that have a trace. At the moment of each select, the gap interpolated between the trace frames on either
// side was 13 mm or less in 9 of them, with a median of 11 mm. The tenth was 23 mm.
// The release threshold is a guess that leaves room for tracking noise. None of those sessions logged a select end.
// A known gap: in one recorded clip the hand rests at 13 to 18 mm, never opens above 30 mm, and then closes to 5 mm.
// The headset gave a select there. This rule gives none, because the hand never rose above the release threshold.
// One clip is not enough evidence to lower the release threshold.
export const PINCH_CONTACT_M = 0.015;
export const PINCH_RELEASE_M = 0.030;
// The delay from contact to the select. On the headset the select came 40 to 82 ms after the steepest fall of the gap
// (7 recorded right-hand pinches). The contact rule alone started 31 to 71 ms before the headset's select on 6 of them,
// with a median of 64 ms.
export const PINCH_DELAY_MS = 50;

// One step of the rule for one hand. `state` is an object the caller keeps per hand, empty at the start of a replay.
// `gap` is in metres; null (a lost hand) leaves the state as it is. Returns 'start', 'end' or null.
// After the call, state.down is true while the hand pinches.
export function pinchStep(state, gap) {
  if (gap == null || !Number.isFinite(gap)) return null;
  if (state.phase == null) {
    state.phase = gap < PINCH_CONTACT_M ? 'held' : 'open';
    state.down = false;
    return null;
  }
  if (state.phase === 'open' && gap < PINCH_CONTACT_M) {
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
