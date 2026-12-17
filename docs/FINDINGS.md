# Open findings

This file lists problems found in testing that are not yet fixed. It is grouped by area. Each row gives the finding, how it was seen, and a severity.

How it was seen is one of these:

- an emulated headset run (`test/embodied/driver.mjs`);
- code review;
- not yet reproduced;
- not yet tested, where the finding is a question that no test has answered;
- not recorded, where the source of the finding was not written down.

Severity is high, medium, low or unknown.

To add a finding, add a row to the table for its area. To remove a finding, delete its row in the pull request that fixes it.

## Capture

| Finding | How it was seen | Severity |
|---|---|---|
| A thin object in front of a wall lost the note to the wall behind it. Examples are a water pipe, a vase, a lamp and plates hung on a wall. An object that looks thin from the head and lies within 10 degrees of the head ray now takes the note when the ray hits background. In a furnished room, notes on the right thin object aimed within 9 degrees of it went from 10 of 28 to 21 of 28. The remaining misses are a thin object in front of another object, where the ray hits that object and the cone does not run, and aims 9 degrees off. A thin object in a corner, with the side wall nearer than the object, is now allowed up to 1 m beyond the centre hit; this has not been measured in that room. When the head is more than 10 degrees from the object, the wall still takes the note. | Emulated headset runs, on every run | Medium |
| On a wall with many objects on it, such as pictures or plates, most of the bare wall is within 10 degrees of one of them, so a note about the wall itself goes to the nearest object. At 3 m, 10 degrees is about half a metre. The words cannot move such a note back to the wall, because background objects are not in `nearObjects`. | Code review | Unknown |
| Background is decided against the whole model: an object whose box spans more than half of the model's extent on two axes. In a model of several rooms, the wall of one room may span less than that, so it is not background. When the head ray hits such a wall, the cone does not run, and a thin object in front of it loses the note as before. | Code review | Unknown |
| A speaker who is only a little louder than a noisy room gets no live note, and the page does not say so. The words are still in the session recording. | Code review | Medium |
| Uneven noise, such as a street or other voices, can start a note. It can also hold a note open until the 90 second limit. | Code review | Medium |
| Whisper wrote an object's name as a commoner word that sounds the same (an instrument's name came back as a common word), so the words rule could not match the object. The names of the objects near the head ray now go to the local model as a prompt, and a test clip went from "liar" and "sensor" to "lyre" and "censer". Only one synthetic voice and one pair of words were tried; a name that is not near the head ray during the note gets no help, and an English-only checkpoint gets no prompt. A transcript that repeats only the prompt's names would pass the words rule; it was not seen in ten probe decodes (speech, silence, noise, Turkish) but is not guarded against. | Emulated headset run, 16 Dec 2026; unit test on a `say` clip | Medium |
| Another person talking in the room becomes a note. With a second voice at 0.35 of the wearer's level and no room noise, each of 7 sentences started a note, and each was transcribed and attached to what the head faced. Lower levels have not been measured. | Emulated headset run (`--second-voice 8`) | High |
| A sentence that names two things attaches the note to one of them. | Emulated headset run | Medium |
| If the headset is taken off during a note, the frame loop stops. The note does not end until the headset is worn again. | Code review; not yet reproduced | Low |
| The 2 second pause that ends a note has not been tested on a person's speech. | Not yet tested | Unknown |
| Echo from playback into the microphone has not been tested on a headset. | Not yet tested | Unknown |
| In the wrist microphone mode, a hand raised to the temple starts a recording. | Emulated headset run | Low |

## Travel

| Finding | How it was seen | Severity |
|---|---|---|
| The distance travelled for one thumb swipe varied from about 1 m to nearly 2 m with the five-second fade. With the fade below it carried 1.09 and 1.10 m on two pushes. | Emulated headset runs | Medium, then measured |
| A push used to fade with a 1.5 s time constant and end under 0.03 m/s, about 1.8 m over 5.5 s, most of it a slow creep, and a brake at rest was a reverse push of 0.8 m/s, about 1.2 m backward over five seconds. Now a push has a 1 s time constant and ends at 0.1 m/s, about 1.1 m in 2.5 s, and a brake at rest is a half-metre glide of 220 ms like a step. The same gesture sequence (three pushes, a turn, three back-ups) measured with the comfort proxies, per metre travelled since the two runs covered 6.5 m and 4.8 m: carried 2.9 s/m before and 1.8 s/m after; backward 3.9 s/m before and 0.6 s/m after; longest bout 5.7 s before and 2.5 s after; jolts 1.7/m before and 5/m after. The glide starts at about 4.5 m/s backward, which the jolt proxy counts and the carriage proxies do not; whether a short backward dash is easier on a wearer than five seconds of backward creep is not measured here and needs a headset. | Emulated headset runs with the comfort proxies, 17 Dec 2026 | Design choice, measured in emulation only |
| The wearer climbs onto anything lower than a step (0.4 m), such as the tray of a brazier or a raised rug, and can enter a narrow gap between chairs. Travel stops at anything 0.5 m or taller directly ahead of the head, hollow or not (the checks are single rays from the body's centre, so a rim off to the side is still missed): in the house model a push now ends on the brazier's tray against its dome, where it used to end inside the brazier. The gap is partly a property of the model. | Emulated headset run | Low |
| One run reported that, for one frame after travel, the view still faced the old direction. | Not yet reproduced | Unknown |

## Playback

| Finding | How it was seen | Severity |
|---|---|---|
| Closing the hand for a pinch turns the ray, so a pinch can miss the note it was aimed at. Whether it misses depends on how far the hand turns while it closes. This happens at every distance, not only at close range. | Emulated headset run | Medium |
| A note played from across the room is very quiet. A note at 3.5 m plays at about 13% of its level at 0.6 m. | Emulated headset run | Medium |
| There is no way to go to the next note on one object. Each note in a bunch must be aimed at in turn. | Emulated headset run | Medium |
| Nothing shows how much of a playing note is left. | Emulated headset run | Low |

## How a note is shown

| Finding | How it was seen | Severity |
|---|---|---|
| Internal object names, such as `wall-east`, are shown to the wearer. | Not recorded | Medium |
| The marks on one object look alike until one is hovered. | Not recorded | Low |
| The card "near: point and pinch to play" appears when the wearer is not aiming at anything. | Not recorded | Low |
| A note's length includes the listening lead-in and the closing pause. So the "saved" line gives a longer time than the speech took. | Not recorded | Low |
| Terms such as "gesture" and "with your hand movements" are shown without an explanation. | Not recorded | Low |
| In the always-recording mode nothing showed where a note would go until a voice began, and a first-time wearer took the target to be the exact centre of the view. A small grey mark now shows the head's aim while the page listens and turns into the red cursor when the voice begins; on a thin object chosen by the cone both sit on the object. Whether the mark is visible enough, or too busy, has not been judged in a worn session. | Emulated headset run, 16 Dec 2026 | Medium |

## Hints and the panel

| Finding | How it was seen | Severity |
|---|---|---|
| A hint disappears for good after it is used once. | Not recorded | Low |
| The status panel below the line of sight covered what the wearer looked down at on a table or the floor. It now moves above the line of sight past 25 degrees down and comes back below past 15 degrees down. While the chat panel shows, the status panel stays below, since the chat panel hangs where it would go. The thresholds have not been tried in a worn session. | Emulated headset run, 16 Dec 2026 | Medium |
| With controllers, the sign for an unread message says to pinch. The right trigger is what opens the chat panel there. | Code review | Low |
| The back hint on a headset that uses the page's own thumb reading, and the colour of a held line while a note records, have no test. | Not yet tested | Low |
| Two tests failed once under machine load and passed in every later run: the pose-sample count in the trigger test, and the stop distance in the thumb test. | Test runs | Low |

## Limits of the emulated headset

These are limits of `test/embodied/driver.mjs`, not faults in the page. They mark what a run in the emulated headset cannot show.

- Its speech comes from a text-to-speech voice, so its timing differs from a person's speech.
- A replayed pinch is read off the gap between the thumb tip and the index tip (`test/embodied/pinch-rule.mjs`). A real pinch that the headset labelled while the tracked tips stayed 15 mm or more apart is not replayed as a pinch: of 7 recorded right-hand pinches in the playback measurement of 16 Dec 2026, one (clip 4) is such a pinch, and it counts as a miss at every distance although the ray was on the note throughout.
- It cannot feel discomfort or nausea. `test/embodied/comfort-rules.mjs` reads the motions known to bring them on out of the session trace (artificial carriage and its bouts, jolts, smooth rotation, height bumps, carriage sideways to or against the line of sight) with the frame rate, and `/checker/state` reports them as `comfort`. The thresholds are proxies, not measurements on people; a worn session is the check on them.
