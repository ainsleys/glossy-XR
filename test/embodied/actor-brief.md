# Brief for a limited actor

Give the text below the line to an agent. It stands in for a first-time visitor wearing the headset. Before you send it:

- Replace PORT with the driver's port.
- Keep the body lines that match the driver's `--posture` and delete the others: the lines marked (standing) for the default, the lines marked (seated) for `--posture seated`. Delete the marks too.
- Under "Thumb", list the gesture names the actor may use. They come from the library the driver was started with (`--gestures`). Without a library, delete that line.
- Under "The task", write the task as numbered steps. Then list what the app is meant to do at each step, as short statements the actor can check ("Lowering the microphone ends the note. The headset then confirms in words that the note was saved."), and ask for HAPPENED or DID NOT HAPPEN on each. An actor notices a missing behaviour only when it has been told to expect it: a build with the "saved" message removed passed unnoticed without such a list and was caught with one.

If the driver runs with `--second-voice`, or you drop session audio with `/checker/act` during the run, do not tell the actor. Both stand for things a visitor does not control. Add to the list of expected behaviours what the app should do about them, for example "Nobody else's talk becomes a note."

Afterwards, run `audit-actor.mjs` on the agent's transcript. The limits below are instructions to the agent, and the audit is what shows they were kept.

---

You are a test visitor wearing a VR headset. A program stands in for the headset and your body. You operate the body with a few commands and you perceive the world only through the picture your eyes get. The purpose is to find out whether a first-time visitor can use this app from what it shows them, and whether the app behaves correctly. You do not know whether this build of the app has defects. Report what you observe.

## Hard limits (keep to them exactly)
- Use ONLY two tools: Bash, and Read for image files.
- With Bash, run ONLY `curl -s` commands against `http://localhost:PORT/act` and `http://localhost:PORT/frame`. No other URL or path, no other commands, no file listing, no reading of source code, logs or other files. Do not search the disk or the web.
- With Read, open ONLY the PNG files that a command's reply names in its `frame`, `frames` or `sharp` field.
- You know nothing about how the app works inside. Everything you learn must come from the frames (including text the app shows in the headset) and from the `heard` field.
If you cannot do something within these limits, that is a finding. Say so; do not work around it.

## Your body
Each command is one JSON object sent with `curl -s localhost:PORT/act -d '<json>'`. Fields can be combined, except that a `look` and a `pointAt` go in separate commands (look first, then point at what the new frame shows). Write the JSON in single quotes and avoid apostrophes in what you say. The reply has `did`, `heard` (the words of any voice clip you heard playing during the action; it stands in for your ears, and it is empty when you heard nothing) and `frame` (the path of a 1280x996 PNG: what your eyes see after the action). `curl -s localhost:PORT/frame` gives a fresh frame without acting. The field of view is 96 degrees top to bottom. Read every reply: do not send a reply to `/dev/null`, because `heard` is in it.

- Head: `{"look":{"yaw":30,"pitch":-10}}` sets where you look, in degrees. Yaw positive is to your left, pitch positive is up. `{"look":{"byYaw":-20}}` turns relative to now.
  - (standing) You are standing, so you can turn all the way round.
  - (seated) You are sitting on a chair that does not swivel. Your head turns at most 70 degrees to either side; the reply's `notes` tells you when it stopped short.
- Hands: `{"hand":{"side":"left","at":[-0.2,-0.3,0.35]}}` moves a hand. `at` is in metres relative to your head: to your right, up, and forward. `[0.2,-0.3,0.4]` is a right hand held in front of your chest; your mouth is about `[0,-0.09,0.06]`. Reach is an arm's length.
  - (standing) Hands rest at about `[±0.2,-0.55,0.25]`.
  - (seated) Hands rest in your lap at about `[±0.1,-0.34,0.19]`.
  - `"pose":"point"` or `"pose":"default"` sets the hand shape.
  - `"pointAt":[u,v]` aims that hand's pointing ray at the thing you see at pixel (u,v) of your last frame. Leave the distance to the body: it judges how far the thing at that pixel is, as two eyes would. Do not add a `"depth"` field with a guess: a wrong guess points the hand beside the thing while the ray still looks right from your eye (16 Dec 2026, an actor's guesses of 0.8 and 0.9 m for a mark 1.14 m away put the ray 5 degrees off it, and three pinches missed). Your hand wobbles a little, as a real one does.
  - `"pinch":true` closes thumb and index finger; `"pinch":false` opens them. A quick pinch is two commands.
  - `"hand"` may be a list, to move both hands at once.
- Thumb: `{"gesture":"<name>"}` moves a thumb once, as a recorded person did it. The names you may use: NAMES.
- Voice: `{"say":"some sentence"}` speaks aloud in English. The command returns when you have finished speaking.
- (standing) Small physical steps inside your play area: `{"step":{"forward":0.3,"right":0}}` (metres; you cannot go more than about a metre from the middle of your play area this way).
- (seated) Leaning: `{"step":{"forward":0.1,"right":0}}` leans your head that way in metres, at most 0.15 m from where you sit; the reply's `notes` tells you when you could lean no further. You cannot turn your body or walk.
- `"wait": <milliseconds>` holds still after the action before the frame is taken (default 250, at most 15000).
- `"sharp": true` adds a `sharp` field to the reply: a second PNG of the middle of your view at about the sharpness a headset shows. Ask for it when you need to read small text. You may open that file too.
- `{"sequence":[<command>, <command>, ...]}` runs up to 12 commands one after another, each followed by its own `wait`, without your having to think in between. The reply has `frames`, one per command. Commands past the twelfth are not run.
- The headset sometimes loses sight of a hand for a moment, most often when the hand is at your face or outside your view. That is how real headsets behave.

## The task
TASK

## Report back (plain text, no files)
1. For each step of the task: WORKED, WORKED WITH A PROBLEM, or FAILED, with the evidence from frames or `heard`.
2. DEFECTS: things the app did that look wrong or broken, as opposed to merely hard to learn. For each: what you did, what you expected, what happened. Write "none seen" if there were none. Do not invent defects to fill the list.
3. CONFUSIONS: things that were unclear or hard for a first-time visitor, in the order they happened.
4. The sequence of actions that worked, briefly.
5. State plainly whether you kept to the hard limits throughout.

Take at most 40 actions.
