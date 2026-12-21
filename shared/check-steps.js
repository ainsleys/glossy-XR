// The steps of the thumb check (client/check.html): what the seated wearer is asked to do, for how long, and with which
// hand. Shared by the page, which shows them in order, and test/embodied/check-report.mjs, which reads a logged check
// back by step. `kind` names what a step asks for so the report can group the repeats; `phase` is what the page logs.
//
// Holds are 6 s and rests 3 s: a wearer's thumb reached its place two to three seconds after the prompt, and the report
// reads the last 2.5 s of each hold. The whole list takes 248 s.

const HOLD_S = 6, REST_S = 3;

/** @returns {{text: string, hand: 'left'|'right'|null, phase: 'intro'|'hold'|'rest'|'done', kind: string, s: number}[]} */
export function checkSteps() {
  const steps = [];
  const add = (text, hand, phase, kind, s) => steps.push({ text, hand, phase, kind, s });
  const holds = (text, hand, kind, times) => { for (let i = 0; i < times; i++) { add(text, hand, 'hold', kind, HOLD_S); add('Rest.', hand, 'rest', 'rest', REST_S); } };
  add('Sit comfortably. Rest your hands in your lap, palms down, and look straight ahead.', null, 'intro', 'intro', 6);
  for (const [hand, name] of [['right', 'Right'], ['left', 'Left']]) {
    add(`${name} hand: rest, thumb relaxed.`, hand, 'rest', 'rest', 4);
    holds(`${name} hand: slide your thumb toward the fingertip and HOLD it there.`, hand, 'tip', 3);
    holds(`${name} hand: slide your thumb toward the knuckle and HOLD.`, hand, 'knuckle', 3);
  }
  holds('Left hand: show me how you would TURN RIGHT with your thumb, and hold.', 'left', 'turn-right', 2);
  holds('Left hand: show me how you would TURN LEFT with your thumb, and hold.', 'left', 'turn-left', 2);
  holds('Right hand: do what feels like BACK UP with your thumb, and hold.', 'right', 'back-up', 2);
  holds('Right hand: tilt your whole hand forward (fingers down) and hold.', 'right', 'tilt-forward', 2);
  holds('Right hand: tilt your whole hand back (fingers up) and hold.', 'right', 'tilt-back', 2);
  holds('Left hand: roll your hand to the right and hold.', 'left', 'roll-right', 2);
  holds('Left hand: roll your hand to the left and hold.', 'left', 'roll-left', 2);
  add('Done. Thank you.', null, 'done', 'done', 0);
  return steps;
}
