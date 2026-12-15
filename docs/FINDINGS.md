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
| A thin object in front of a wall lost the note to the wall behind it. Examples are a water pipe, a vase, a lamp and plates hung on a wall. An object within 10 degrees of the head ray now takes the note when the ray hits background. In a furnished room the first version helped in 1 of 24 aims, because it checked a point of the object's box, which for a vase or a lamp is mostly empty. It now looks for a point of the object itself, and in the furnished room notes on the right object at 3 and 6 degrees off went from 6 of 16 to 14 of 16. At 9 degrees off it was still 0 of 4. For a frame on a wall, that was a ray toward the frame's edge passing it by a rounding error, now fixed; the furnished room has not been measured again since. Only objects that look narrower than 15 degrees from the head take part, so a large piece of furniture no longer takes notes about the bare wall beside it. When the head is more than 10 degrees from the object, the wall still takes the note. | Emulated headset runs, on every run | Medium |
| On a wall with many objects on it, such as pictures or plates, most of the bare wall is within 10 degrees of one of them, so a note about the wall itself goes to the nearest object. At 3 m, 10 degrees is about half a metre. The words cannot move such a note back to the wall, because background objects are not in `nearObjects`. | Code review | Unknown |
| Background is decided against the whole model: an object whose box spans more than half of the model's extent on two axes. In a model of several rooms, the wall of one room may span less than that, so it is not background. When the head ray hits such a wall, the cone does not run, and a thin object in front of it loses the note as before. | Code review | Unknown |
| A speaker who is only a little louder than a noisy room gets no live note, and the page does not say so. The words are still in the session recording. | Code review | Medium |
| Uneven noise, such as a street or other voices, can start a note. It can also hold a note open until the 90 second limit. | Code review | Medium |
| Another person talking in the room becomes a note. With a second voice at 0.35 of the wearer's level and no room noise, each of 7 sentences started a note, and each was transcribed and attached to what the head faced. Lower levels have not been measured. | Emulated headset run (`--second-voice 8`) | High |
| A sentence that names two things attaches the note to one of them. | Emulated headset run | Medium |
| If the headset is taken off during a note, the frame loop stops. The note does not end until the headset is worn again. | Code review; not yet reproduced | Low |
| During silence, nothing on the page shows that it is listening. This may be intended, and the design choice needs to be confirmed. | Emulated headset run | Low |
| The 2 second pause that ends a note has not been tested on a person's speech. | Not yet tested | Unknown |
| Echo from playback into the microphone has not been tested on a headset. | Not yet tested | Unknown |
| In the wrist microphone mode, a hand raised to the temple starts a recording. | Emulated headset run | Low |

## Travel

| Finding | How it was seen | Severity |
|---|---|---|
| The distance travelled for one thumb swipe varies from about 1 m to nearly 2 m. | Emulated headset runs | Medium |
| The wearer can stand inside a low tray and can enter a narrow gap between chairs. This is partly a property of the model. | Emulated headset run | Low |
| The wearer can travel backward, but no hint says how. | Not recorded | Low |
| One run reported that, for one frame after travel, the view still faced the old direction. | Not yet reproduced | Unknown |

## Playback

| Finding | How it was seen | Severity |
|---|---|---|
| A pinch at close range moves the ray off the note. | Emulated headset run | Medium |
| A note played from across the room is very quiet. | Emulated headset run | Medium |
| The left hand's ray can take the hover label away from the right hand's ray. | Emulated headset run | Low |
| A note's text card may block the ray to the note's mark. | Not yet reproduced | Low |

## How a note is shown

| Finding | How it was seen | Severity |
|---|---|---|
| Internal object names, such as `wall-east`, are shown to the wearer. | Not recorded | Medium |
| The marks on one object look alike until one is hovered. | Not recorded | Low |
| The card "near: point and pinch to play" appears when the wearer is not aiming at anything. | Not recorded | Low |
| A note's length includes the listening lead-in and the closing pause. So the "saved" line gives a longer time than the speech took. | Not recorded | Low |
| Terms such as "gesture" and "with your hand movements" are shown without an explanation. | Not recorded | Low |

## Hints and the panel

| Finding | How it was seen | Severity |
|---|---|---|
| There is no hint for turning, for going backward, or for playing a note. | Not recorded | Medium |
| A hint disappears for good after it is used once. | Not recorded | Low |
| The "talking about … 5s" line covers other messages, such as a "blocked" message. | Not recorded | Medium |
| The "saved" line is covered by a hover label or by the next note. | Not recorded | Medium |

## Limits of the emulated headset

These are limits of `test/embodied/driver.mjs`, not faults in the page. They mark what a run in the emulated headset cannot show.

- Its speech comes from a text-to-speech voice, so its timing differs from a person's speech.
