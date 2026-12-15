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
| A thin object in front of a wall often loses the note to the wall behind it. Examples are a water pipe, a vase, a lamp and plates hung on a wall. | Emulated headset runs, on every run | High |
| A speaker who is only a little louder than a noisy room gets no live note, and the page does not say so. The words are still in the session recording. | Code review | Medium |
| Uneven noise, such as a street or other voices, can start a note. It can also hold a note open until the 90 second limit. | Code review | Medium |
| A sentence that names two things attaches the note to one of them. | Emulated headset run | Medium |
| If the headset is taken off during a note, the frame loop stops. The note does not end until the headset is worn again. | Code review; not yet reproduced | Low |
| During silence, nothing on the page shows that it is listening. This may be intended, and the design choice needs to be confirmed. | Emulated headset run | Low |
| The 2 second pause that ends a note has not been tested on a person's speech. | Not yet tested | Unknown |
| Echo from playback into the microphone has not been tested on a headset. | Not yet tested | Unknown |
| In the wrist microphone mode, a hand raised to the temple starts a recording. | Emulated headset run | Low |
| Two cases have no test of their own: a message started during a note, and controllers picked up after hands. | Not yet tested | Low |
| Sending the session audio has not been tested during a network outage. | Not yet tested | Unknown |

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

- It cannot simulate a network outage.
- It has one voice. A second voice in the room cannot be simulated.
- Its speech comes from a text-to-speech voice, so its timing differs from a person's speech.
