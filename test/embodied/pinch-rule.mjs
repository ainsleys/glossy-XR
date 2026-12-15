// The pinch that the driver reads off a replayed hand. Recorded traces hold joints and no pinch events, so the driver
// infers the pinch from the gap between the thumb tip and the index tip.
//
// The pinch starts when the gap falls below PINCH_CONTACT_M and ends when it rises above PINCH_RELEASE_M. Between the
// two the state holds, so a gap that wavers around the contact threshold gives one pinch. A replay whose first gap is
// already below the contact threshold does not pinch until the gap has first risen above the release threshold,
// because the start of that pinch was before the replay.
//
// This file is the only copy of the rule. driver.mjs puts pinchStep into the page as source text, so pinchStep must not
// use anything from outside its own body except the two constants, which the driver defines next to it.
//
// The contact threshold comes from worn sessions of Oct 2026. The page logged 10 right-hand selects (play:start) in
// sessions that have a trace. At the moment of each select, the gap interpolated between the trace frames on either
// side was 13 mm or less in 9 of them, with a median of 11 mm. The tenth was 23 mm.
// The release threshold is a guess that leaves room for tracking noise. None of those sessions logged a select end.
// On the headset the select came 40 to 80 ms after the steepest fall of the gap. This rule starts within about 30 ms
// of that fall, so a replayed pinch starts 30 to 70 ms earlier than the headset's would.
export const PINCH_CONTACT_M = 0.015;
export const PINCH_RELEASE_M = 0.030;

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
