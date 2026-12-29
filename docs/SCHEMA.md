# Record, export and EDM reference

This document describes the data Glossy XR stores and hands out: the annotation record as the API returns it, the project, asset, time layer and perspective records, the native export (`glossy-xr/project/0.5`), and the Europeana Data Model (EDM) serialisation. It is written from `server/db.js`, `server/index.js`, `server/layers.js` and `server/edm.js`. The field list at the end is checked against a running server by `test/unit/schema.test.mjs`, so a field added, renamed or removed in the code without a change here fails the unit tests.

Names in the tables are key paths: `anchor.x` is the `x` key of the `anchor` object, and `pose[].t` is the `t` key of each element of the `pose` array.

## Conventions

- **Coordinates** are scene metres in the project's scene, Y up, the same frame the assets' transforms are applied in.
- **Rotations** are quaternions `[x, y, z, w]`.
- **Clip time** (`pose[].t`, `hands.frames[].t`) is integer milliseconds from the start of the recording. Word timings (`words[].s`, `words[].e`) are seconds from the start of the clip, as the transcriber reports them.
- **Timestamps** (`createdAt`, `exportedAt`) are ISO 8601 strings in UTC, as `Date.prototype.toISOString` writes them.
- **Hands** use the 25 WebXR hand joints in the fixed order of `JOINTS` in `client/src/hands.js`: `wrist`; `thumb-metacarpal`, `thumb-phalanx-proximal`, `thumb-phalanx-distal`, `thumb-tip`; then for each of `index-finger`, `middle-finger`, `ring-finger` and `pinky-finger`: `-metacarpal`, `-phalanx-proximal`, `-phalanx-intermediate`, `-phalanx-distal`, `-tip`. A hand in a frame is a flat array of `x, y, z` per joint in that order (three numbers per joint, 75 for the full 25; the server accepts a trace with fewer joints).
- **Absent and null.** A field marked "absent when unset" is left out of the JSON; a field marked "null" is present with the value `null`. Numbers the server rounds are rounded to millimetres for positions and to four decimals for quaternion components.
- **Source** says who sets a field: the *client* that recorded the clip (sent with the upload), the *server*, a *reviewer* (by `PATCH /api/projects/:id/annotations/:aid`), or the *transcriber* (written when a transcription job finishes).

## Annotation record

`GET /api/projects/:id/annotations` returns an array of these, oldest first; the same object is pushed over the socket as `annotation:new`, `annotation:updated` and `annotation:all`. Each record is one row of the `annotations` table in SQLite. Structured fields (`period`, `pose`, `hands`, `levels`, `links`, `timeLayers`, `perspectives`, and the transcription details) are stored as JSON text in their own columns and parsed on read.

### Identity and authorship

| Field | Type | Null or absent | Source | Meaning |
|---|---|---|---|---|
| `id` | string | never | server | Unique id. For a clip uploaded through the API it is the UUID the audio file is named after. |
| `project` | string | never | server | The project's id. |
| `author` | string | never | client | Who spoke: the name the contributor gave, up to 120 characters. Required. |
| `createdAt` | string | never | server | When the clip was saved, ISO 8601. |
| `updatedAt` | string | null when the record has not changed since it was saved, and on records from before this field until they change | server | When the record last changed, ISO 8601: a field that a reviewer changed, consent, the words when they arrive, the place when the note moves, and for a reply the loss of its parent. A request that changes nothing does not move it. |
| `stage` | string | never | client, reviewer | How far the note has come: a free label (draft, review, final), up to 120 characters; `default` when none is given. Called `layer` before version 0.5. |
| `consent` | boolean | never | client, reviewer | The contributor's consent. A clip can only be created with `true`; a reviewer sets `false` when consent is withdrawn. |
| `cloudConsent` | boolean | never | client, server | The contributor also agreed to cloud transcription. Set at creation only: `true` when the client sent `cloudConsent: true` and the project's `cloudFallback` was on at that moment, otherwise `false`. The annotation `PATCH` cannot change it. |

### Audio and place

| Field | Type | Null or absent | Source | Meaning |
|---|---|---|---|---|
| `audioUrl` | string | never | server | Path of the recording on this server, `/audio/<id>.webm` (or `.ogg`, `.m4a`, by the uploaded container). |
| `durationMs` | integer | null when the client did not send it | client | Length of the clip in milliseconds. |
| `anchor` | object | never | client, server | Where the clip is pinned in the scene. The server moves it when the asset it lies on moves (see `anchor.assetId`), and once when the transcript names an object in `nearObjects` (see `anchor.by`). |
| `anchor.x` | number | never | client, server | Scene metres. |
| `anchor.y` | number | never | client, server | Scene metres, up. |
| `anchor.z` | number | never | client, server | Scene metres. |
| `anchor.objectId` | string | absent when unset | client, server | The name of the scene object the anchor sits on, up to 200 characters. |
| `anchor.by` | string | absent when the centre ray chose the object, or when the note is on no object | client, server | How the object was chosen. `cone` (client): most of the head's samples on the object came from the 10 degree cone around the head ray, not from the ray hitting it. `words` (server): when the transcript arrived it named an object in `nearObjects`, and the server moved the note to it (`shared/name-words.js`); the anchor is then that object's point in `nearObjects`. When the note is transcribed again it is judged again from `anchor.original`: it goes back there when nothing is named, moves when another object is named, and stays when the same one is named. |
| `anchor.size` | number | absent when unknown | client, server | The largest side of the object's bounding box, metres, as the client measured it for a head note. After a move, the named object's `nearObjects[].size`. |
| `anchor.background` | boolean | absent unless true | client | `true` when the object counts as background: its box spans more than half of the scene's extent on two axes (a wall, a floor, a scan in one piece). |
| `anchor.assetId` | string | absent when the anchor lies on no asset, and on records from before this field | client, server | The id of the asset the anchor lies on. When that asset's transform changes, the server moves `anchor.x`, `.y` and `.z` with it, so they stay the note's place in the scene now. At creation a client may send `assetTransforms`, `{assetId: transform}`, the transforms at which it drew the assets when it measured the points; the server carries `anchor` and `nearObjects[]` from there to where the assets are stored. It is not kept in the record. `pose` and `hands` do not move: they say where the speaker was. |
| `anchor.itemGone` | boolean | absent unless true | server | `true` when the asset in `anchor.assetId` is no longer in the project. The record stays, at its last place; the main page does not draw it. |
| `anchor.original` | object | absent unless moved | server | The anchor the note was saved with, before the words moved it, with the same keys as `anchor` other than `original`. |
| `anchor.original.x` | number | never | server | Scene metres. |
| `anchor.original.y` | number | never | server | Scene metres, up. |
| `anchor.original.z` | number | never | server | Scene metres. |
| `anchor.original.objectId` | string | absent when the note was saved on no object | server | The object the note was saved on. |
| `anchor.original.by` | string | absent when the centre ray chose it | server | `cone` when the cone chose the object the note was saved on. |
| `anchor.original.size` | number | absent when unknown | server | As `anchor.size`, for the object the note was saved on. |
| `anchor.original.assetId` | string | absent when the note was saved on no asset | server | As `anchor.assetId`. This place moves with its own asset, which may be another than the anchor's. |
| `anchor.original.background` | boolean | absent unless true | server | As `anchor.background`, for the object the note was saved on. |
| `nearObjects` | array | empty array when none | client | For a note recorded by the head (the always-recording mode or the wrist microphone), the named objects whose nearest part came within 30 degrees of the head ray while the note was recorded, nearest first, at most 20. In the always-recording mode that is from when the voice began; with the wrist microphone it is the whole clip. The server drops an entry with a missing name or a number that is not finite, and keeps the rest. Objects with generic exporter names and objects counted as background (a box spanning more than half of the scene's extent on two axes) are left out. The server keeps them to match against the transcript. Not exported. |
| `nearObjects[].objectId` | string | never | client | The object's name, as `anchor.objectId` would carry it. Two objects with one name are two entries. |
| `nearObjects[].angle` | number | never | client | Degrees, to a tenth: at the moment during the note when the object's bounding box came nearest the head ray, the angle between the ray and a point of the object itself near it. The point is found by rays cast at the object alone, from the box's nearest point toward its middle; when none finds the object, the point and angle are the box's. |
| `nearObjects[].x` | number | never | client | That point of the object, scene metres. |
| `nearObjects[].y` | number | never | client | As `x`, up. |
| `nearObjects[].z` | number | never | client | As `x`. |
| `nearObjects[].assetId` | string | absent when the object is in no asset | client | The id of the asset the object is in. The point moves with that asset, as the anchor does. |
| `nearObjects[].size` | number | absent when unknown | client | The largest side of the object's bounding box, metres. The server compares it with `anchor.size`: a note on an object the centre ray hit moves only to a named object under half that size which came within 10 degrees. |
| `levels` | object | null when the client measured none, or sent a malformed value | client | How loud the clip's voiced part was, from the client's level meter: four times the RMS of the microphone signal over the analyser's last 512 samples, capped at 1, read once a frame. The voiced part is the frames at or above the level that counts as a pause. Numbers are rounded to three decimals. Null when no level meter ran, when the meter ran but no frame reached the pause level, or when the value the client sent was malformed or out of range (the server stores null and keeps the note). |
| `levels.mean` | number | never | client | Mean level over the voiced frames. |
| `levels.peak` | number | never | client | Highest level over the voiced frames. |
| `levels.floor` | number | null outside the always-recording mode | client | The room's level when the voice began, as the always-recording mode follows it. The other record modes do not follow the room's level. |
| `period` | object | null when unspecified | client, reviewer | The time the clip talks about. Each key is a free string up to 60 characters (a year, a date, "always"); a key with no value is absent, and a period with none of the three is stored as null. A new note whose period cannot be read is saved without one: the answer has `period: null`, and the server logs it. A change with such a period is refused with 400. |
| `period.from` | string | absent when unset | client, reviewer | Start of the period. |
| `period.to` | string | absent when unset | client, reviewer | End of the period. |
| `period.label` | string | absent when unset | client, reviewer | A name for the period. |
| `timeLayers` | string[] | null when nobody has said | client, reviewer | The ids of the time layers the note belongs to. An empty array says "always". |
| `perspectives` | string[] | null when nobody has said | client, reviewer | The ids of the perspectives the note belongs to. An empty array says "always". |

### Viewpoint and gesture

| Field | Type | Null or absent | Source | Meaning |
|---|---|---|---|---|
| `pose` | array | empty array when none | client | The author's head pose over the clip, sampled at 10 Hz, at most 6000 samples. When a new note's trace cannot be read, the note is saved without one and the server logs it. |
| `pose[].t` | integer | never | client | Clip milliseconds. |
| `pose[].p` | number[3] | never | client | Head position `[x, y, z]`, scene metres. |
| `pose[].q` | number[4] | never | client | Head orientation `[x, y, z, w]`. |
| `poseSource` | string | null when `pose` is empty | client | `xr` for a headset pose, `desktop` for the mouse-steered camera. A desktop trace is only where the view was pointed. |
| `hands` | object | null when no hand was tracked | client, server | Hand joints over the clip, recorded in a headset with hand tracking. Short gaps are filled by the server at save time (`shared/hands-fill.js`). When a new note's trace cannot be read, the note is saved without one and the server logs it. |
| `hands.joints` | string[] | never | client | Joint names, at most 25, in the order of the per-frame arrays. |
| `hands.rate` | integer | never | client | Sampling rate in Hz (1 to 120, default 20). |
| `hands.frames` | array | never | client, server | One entry per sample, at most 2400. |
| `hands.frames[].t` | integer | never | client | Clip milliseconds. |
| `hands.frames[].l` | number[] | null when the left hand was not seen | client, server | Left hand: `x, y, z` per joint, scene metres. |
| `hands.frames[].r` | number[] | null when the right hand was not seen | client, server | Right hand, as `l`. |
| `hands.frames[].lf` | boolean | absent unless reconstructed | server | `true` on a frame whose left hand the server reconstructed across a gap. |
| `hands.frames[].rf` | boolean | absent unless reconstructed | server | The same for the right hand. |
| `hands.filled` | object | never | server | What the gap filler did. |
| `hands.filled.l` | integer | never | server | Left-hand frames reconstructed. |
| `hands.filled.r` | integer | never | server | Right-hand frames reconstructed. |
| `hands.filled.gaps` | integer | never | server | Gaps filled, both hands together. |
| `hands.filled.maxGapMs` | integer | never | server | The longest gap the filler would bridge (1000); longer gaps and gaps at either end stay null. |

### Conversation

| Field | Type | Null or absent | Source | Meaning |
|---|---|---|---|---|
| `parent` | string | null for a root clip | client | The id of the clip this one replies to, in the same project. Replies are one level deep: a reply to a reply is attached to the original. Erasing a parent sets its replies' `parent` to null. A reply that arrives after its parent was erased is saved with `parent: null`, as a note of its own, and the server logs it. |
| `replies` | integer | never | server | How many clips reply to this one. Computed on every read, not stored. |
| `mode` | string | never | client | `interview` for an answer to a scripted question, otherwise `walk`. |
| `prompt` | string | null when the client sent none | client | The question the clip answers, up to 500 characters. The server stores whatever the client sends whatever the `mode`; only the client ties a prompt to interview mode. |
| `language` | string | null when unset | client, reviewer | The language requested for transcription, an ISO 639 code of two or three letters (`tr`, `en`). Rarely set; when null the project's language applies, else the transcriber detects. The language actually used is `transcription.language`. |
| `links` | array | empty array when none | reviewer | Photographs, documents or web pages a reviewer attached to the clip, at most 20. |
| `links[].kind` | string | never | reviewer | `image`, `document` or `url` (anything else is stored as `url`). |
| `links[].asset` | string | absent when unset | reviewer | The id of a project asset (a linked photograph is uploaded as an image asset). |
| `links[].url` | string | absent when unset | reviewer | Where the linked thing is. A link has an `asset`, a `url`, or both. |
| `links[].title` | string | absent when unset | reviewer | A caption. |

### Transcription

`transcript` holds the text; `transcription` holds the job's state and details. When a job finishes the server replaces everything under `transcription` except `status` with the new result, so the keys present depend on the last outcome:

- `{status}` alone before any result is stored (`pending`, or `skipped` for clips created with transcription disabled, or `none` for clips from before transcription existed), and again after a retry request (`POST …/annotations/:aid/transcribe`), which clears the details and sets `pending` while the transcript text stays until the new result.
- after a successful job: `words`, `language`, `detected`, `heard`, `backend`, `model`, `ms`, `cloud` when the clip was sent to the cloud fallback, and `unclear` and `raw` when the text was rejected.

**Cloud fallback.** A clip is sent to the cloud backend (`GLOSSY_TRANSCRIBE_FALLBACK`) only when the local result came back without error but was rejected as unclear and, read from the database at that moment, the project's `cloudFallback` is on and the clip's `consent` and `cloudConsent` are both `true`; if that read fails, the clip is not sent. The stored result is then the cloud backend's: `backend` and `model` name it, `cloud` says why the local text was set aside, and if the cloud text is unclear too it is stored as rejected in the same way, with the local text in `cloud.raw`. If the cloud call fails, the local result is stored as it was and `cloud.error` records the attempt, since the audio may have been sent. A local error, an empty clip or a language fallback never goes to the cloud. Each attempt also writes a `transcribe:fallback` event to the project's session log.
- after a failed job: `error` alone.

| Field | Type | Null or absent | Source | Meaning |
|---|---|---|---|---|
| `transcript` | string | null until transcribed; empty when rejected as unclear | transcriber | What was said. A failed job leaves the previous value. |
| `transcription` | object | never | server, transcriber | The job's state and details. |
| `transcription.status` | string | never | server, transcriber | `none` (no job and no text), `pending` (queued or running), `done`, `failed`, or `skipped` (transcription was disabled when the clip was saved). |
| `transcription.words` | array | absent until a result is stored | transcriber | Word timings; empty when the text was rejected. |
| `transcription.words[].w` | string | never | transcriber | The word. |
| `transcription.words[].s` | number | never | transcriber | Start, seconds from the start of the clip. |
| `transcription.words[].e` | number | never | transcriber | End, seconds. |
| `transcription.language` | string | absent until a result is stored | transcriber | The language the text was transcribed in, ISO 639 code. |
| `transcription.detected` | boolean | absent until a result is stored | transcriber | `true` when the transcriber chose the language, `false` when it was set by the clip or the project. |
| `transcription.heard` | string | absent until a result is stored; null unless a language was forced | transcriber | When the language was set, the language the detector would have chosen; clients flag a clip where the two disagree. |
| `transcription.backend` | string | absent until a result is stored | transcriber | `local` or `openai`: the backend that produced the stored text. |
| `transcription.model` | string | absent until a result is stored | transcriber | The model name. |
| `transcription.ms` | integer | absent until a result is stored | transcriber | How long the job took, milliseconds, both backends together when the fallback ran. |
| `transcription.cloud` | object | absent unless the cloud fallback ran | transcriber | Present when the clip was sent to the cloud backend after the local result was rejected. Without `error`, the stored text is the cloud backend's. |
| `transcription.cloud.from` | string | never | transcriber | The backend whose result was rejected, `local`. |
| `transcription.cloud.reason` | string | never | transcriber | Why it was rejected: `silence` or `repetition`. |
| `transcription.cloud.raw` | string | absent unless the cloud text was rejected too | transcriber | The rejected local text; `transcription.raw` then holds the rejected cloud text. |
| `transcription.cloud.error` | string | absent unless the cloud call failed | transcriber | The error of the failed cloud call. The stored result is then the local one (`backend` `local`, rejected as unclear). |
| `transcription.unclear` | string | absent unless rejected | server | Why the text was rejected: `silence` (a subtitle credit or similar for an empty clip) or `repetition` (the model looped). |
| `transcription.raw` | string | absent unless rejected | transcriber | The rejected text, kept for inspection. |
| `transcription.error` | string | absent unless failed | transcriber | The error message of a failed job. |

The local transcriber also returns `retried` (it ran a second pass) and `fallback` (it fell back to English); the server does not store them, so they never appear in a record. That `fallback` is unrelated to the cloud fallback, which is recorded as `cloud`.

## Projects and assets

`GET /api/projects` lists projects, most recently changed first; `GET /api/projects/:id` returns one. The `projects` table still has `model_url`, `model_type`, `model_name` and `transform` columns from before projects held several assets; they are emptied on start and never returned. A project has no transform of its own: each asset has one.

### Project

| Field | Type | Null or absent | Meaning |
|---|---|---|---|
| `id` | string | never | Eight hex characters. |
| `name` | string | never | Up to 120 characters. |
| `createdAt` | string | never | ISO 8601. |
| `updatedAt` | string | never | ISO 8601. Moves when the project is created or edited (`PATCH /api/projects/:id`), a time layer or a perspective is added, edited or deleted, an asset is added or edited, or a clip is added or edited by a reviewer. A finished transcription, an erased clip and a deleted asset do not move it. |
| `language` | string | null to detect | Default transcription language for the project's clips, ISO 639 code. |
| `uiLanguage` | string | never | The language in which the page and the headset panel show contributors and visitors the consent label, status line, hints, clip list and panel text: `en` or `tr`, `en` by default. Set with `PATCH /api/projects/:id {uiLanguage}`; any other value is refused. Independent of `language`, so transcription can detect while the interface is Turkish. `?lang=` in the page's URL overrides it for that page. Operator panels and the review page stay English. |
| `script` | object | null when none | The interview script. Keys other than `questions` are kept as given. |
| `cloudFallback` | boolean | never | Whether clips whose local transcript is rejected as unclear may be sent to the cloud backend, for clips whose contributor agreed (`cloudConsent`). `false` by default; set with `PATCH /api/projects/:id {cloudFallback}`, a boolean. Switching it on does not apply to clips saved before. |
| `script.questions` | array | never | At most 200 questions, each `{id, text, …}`: `id` (`q1`, `q2`, … when not given), `text` up to 500 characters, and any other keys, such as translations, kept as given. |
| `assets` | array | empty array when none | The project's assets in display order, as below. |
| `timeLayers` | array | empty array when none | The project's time layers in their order. |
| `perspectives` | array | empty array when none | The project's perspectives in their order. |
| `annotationCount` | integer | absent except in the list | Number of annotations. Only `GET /api/projects` (and so the all-projects export) carries it. |

`DELETE /api/projects/:id` deletes a project for good: its rows in every table and its files under the data folder. The project is gone for every request at once; the answer comes when its files are deleted too. A file that another project names as well stays. The texts are overwritten in the database file and in `glossy.db-wal` as well; while another program reads the database, both files can keep them, also after the answer 204, until the first later run (after a deletion, at a start of the server, or hourly) that finds no reader. Copies that an earlier version of the server left in the free space of the database stay until somebody runs `VACUUM` on it.

### Asset

An asset is one file in the scene (`GET /api/projects/:id/assets`, or embedded in the project's `assets`):

| Field | Type | Null or absent | Meaning |
|---|---|---|---|
| `id` | string | never | Eight hex characters. |
| `project` | string | never | The project's id. |
| `url` | string | never | Path on this server, `/models/<project>/<upload>/<file>`: each upload has a folder of its own, so two files of one name do not meet. An asset from before that has `/models/<project>/<file>`. |
| `type` | string | never | How the client loads it: `gltf`, `ply`, `pcd`, `obj`, `splat`, `image` or `video`. |
| `name` | string | never | The uploaded file name, or a name given later, up to 120 characters. |
| `sort` | integer | never | Display order. |
| `createdAt` | string | never | ISO 8601. |
| `transform` | object | never | As sent with the upload; otherwise `{}` until the client fits the asset on first load. When set, all eight keys below. |
| `transform.scale` | number | absent while `{}` | Uniform scale (1 when unset). |
| `transform.rotX` | number | absent while `{}` | Rotation about X, degrees. |
| `transform.rotY` | number | absent while `{}` | Rotation about Y, degrees. |
| `transform.rotZ` | number | absent while `{}` | Rotation about Z, degrees. |
| `transform.x` | number | absent while `{}` | Offset, scene metres. |
| `transform.y` | number | absent while `{}` | Offset, scene metres, up. |
| `transform.z` | number | absent while `{}` | Offset, scene metres. |
| `transform.pointSize` | number | absent while `{}` | Point size for point clouds, metres (0.01 when unset). |
| `visible` | boolean | never | Whether the asset is shown. |
| `on` | string | null when nothing was said | What the asset goes with, as the program that placed it says in a step: an id or a name of that program's, up to 200 characters. |
| `relation` | string | null when nothing was said | How it goes with it, such as `on` or `beside`, up to 200 characters. |
| `timeLayers` | string[] | null when nobody has said | As in the annotation record. |
| `perspectives` | string[] | null when nobody has said | As in the annotation record. |
| `noteId` | string | null when it is tied to none | The id of the note that the asset belongs to. The review page sets it for a photograph that is attached to a note. Set at the upload or with `PATCH …/assets/:aid {noteId}`, to a note of the project or to null. Erasing the note removes it; taking the link off the note does not. When the note's consent is withdrawn, the reduced forms leave the asset out with it. The pages do nothing with it yet: whether the asset hides and moves with its note is open. |
| `options` | object | never | Per-asset options; `{}` for anything but an image. |
| `options.mode` | string | absent except on an image | `plane`, or `sphere` for a 360 panorama. |

A removed asset is in no list, and its file does not answer. Its row and its file are kept, so that the removal can be taken back, until any `end` step in the project or for 24 hours, whichever comes first, or until `DELETE …?purge=1`. Notes on it stay, with `anchor.itemGone`.

## Time layers and perspectives

A project can hold time layers and perspectives, two kinds of named group. A time layer says when a thing is shown: a room in the 1950s and the same room in the 1980s are two layers. A perspective says from which side it is told. A note and an asset name the ones they belong to by id, in `timeLayers` and in `perspectives`. The pages do not show or switch either yet: this is the record only.

**Belonging.** The rule is the same for both lists, on a note and on an asset.

| Value | Meaning |
|---|---|
| `["<id>", …]` | The thing belongs to these, one or several. The order says nothing. |
| `[]` | Somebody said "always". |
| `null` | Nobody has said. It also means always. |

The empty list and `null` are two stored values. They stay two in the routes, in the steps and in both exports.

**A layer and a period.** `period` on a note says what time the note is about. A layer says when the note is shown. Neither is worked out from the other.

**Routes.** Each kind has the same ones; `GET /api/projects/:id` has both lists too.

| Method and path | What it does |
|---|---|
| `GET /api/projects/:id/time-layers`, `GET …/perspectives` | All of the project's, in their order: by `sort`, and those with the same `sort` in the order in which they were made, also when that was at the same moment. The project, both exports and the socket messages give the same order. |
| `POST` to the same address | Makes one. `name` is required. Without `sort` it comes last. |
| `GET …/time-layers/:layerId`, `GET …/perspectives/:perspectiveId` | One. This address lasts as long as the thing does, because the id never changes, and the EDM file names it by this address. |
| `PATCH` to the same address | Changes the fields that are sent. `names`, `period` and `description` are replaced whole, and `null` clears them. |
| `DELETE` to the same address | 204. When a note or an asset belongs to it: 409, nothing is deleted, and the answer counts them as `notes`, `assets` and `removedAssets` (out of the room and kept, so that they may come back). |

After each change the pages of the project get the socket message `timeLayers:updated` or `perspectives:updated`, `{project, timeLayers}` or `{project, perspectives}`, with the whole list. A change moves the project's `updatedAt`.

**What is refused.** With 400: a field of another type, an empty name, a name over 120 characters, more than 20 languages, a language that is not written as an ISO 639 code of two or three small letters, with a script and a region when they matter (`tr`, `zh-Hans`, `pt-BR`), a period with another key than `from`, `to` and `label` or a value over 60 characters, a description over 2000 characters, a `sort` that is no whole number or over 1,000,000,000 either way. A project may have at most 200 time layers and 200 perspectives, and a thing may belong to at most 50 of each.

**An id that the project does not have.** An upload of an asset, a change of an asset and a change of a note are refused with 400, and nothing is stored. A new note is saved without that id, and the server logs it, because a recording must not be lost for a label. When no id is left, the note gets `null` and not `[]`: nobody said "always". An undo that goes back to a layer or a perspective that was deleted since does the same.

### Time layer

| Field | Type | Null or absent | Meaning |
|---|---|---|---|
| `id` | string | never | Eight hex characters, made by the server. It never changes. |
| `project` | string | never | The project's id. |
| `name` | string | never | Up to 120 characters. |
| `names` | object | null when none | The name by language, such as `{"tr": "Sabah"}`. |
| `period` | object | null when unspecified | The time it stands for, in the shape of a note's `period`. |
| `period.from` | string | absent when unset | As in a note's period. |
| `period.to` | string | absent when unset | As in a note's period. |
| `period.label` | string | absent when unset | As in a note's period. |
| `sort` | integer | never | Its place in the order. |

### Perspective

A perspective says nothing about the order of its notes.

| Field | Type | Null or absent | Meaning |
|---|---|---|---|
| `id` | string | never | As in a time layer. |
| `project` | string | never | The project's id. |
| `name` | string | never | Up to 120 characters. |
| `names` | object | null when none | As in a time layer. |
| `description` | string | null when none | Up to 2000 characters. |
| `sort` | integer | never | Its place in the order. |

### In the database

The tables are `time_layers` and `perspectives`. The lists are JSON text in the columns `time_layers` and `perspectives` of `annotations` and `assets`: `NULL`, `[]` or the ids. `annotations.updated_at` holds `updatedAt`, `assets.note_id` holds `noteId`, `past_ties` remembers it for an asset that was deleted for good (only the reduced forms read it, and nothing gives it out; erasing the note removes it), and `annotations.layer` holds the note's `stage`, under the field's older name. A database from before opens with every row as it was, and the new columns are `NULL`.

## Steps

What happened to a project's room, in order (`GET /api/projects/:id/steps`, `GET …/steps.jsonl`). The server writes a step for each change, in the same transaction as the change. A change of an asset's time layers or perspectives alone is a step of kind `move`. An undo brings back both lists of the state it goes back to; a state from before the lists has neither key, and the asset then keeps the lists it has. The first placing of an asset that came without a place goes with its adding and is not taken back by itself; one that changed something else in the same request is, and the asset keeps its place. Which layer a page shows is no step. A program writes steps of its own between them. `n` counts for the project, from 1, with no gap. A database from before steps gets an empty list; no step is made up for what is already in the room.

### Step

| Field | Type | Null or absent | Source | Meaning |
|---|---|---|---|---|
| `n` | integer | never | server | The step's number. |
| `t` | number | null until a page reports it, and when no page drew it | client, program | Page time in milliseconds, the clock of the session log. Of a change: the first frame in which the page drew it. While a header is the newest one, only the page whose session id is its `session` is heard, because each page has a clock of its own. A change that was replaced before a frame showed it stays null, and so does a change of an asset that is hidden; the step that hides an asset has the first frame without it. A Gaussian splat counts as drawn once it is loaded, also when it is out of view. On a program's own step: as sent. |
| `at` | string | never | server | The server's clock, ISO 8601, UTC. |
| `kind` | string | never | server, program | `add`, `move` (also a turn, a size, another `on` or `relation`, or other time layers or perspectives), `hide`, `show`, `remove` and `undo` are the server's. Any other, up to 40 characters, is a program's: `heard`, `say`, `end`. |
| `who` | string | never | program, client | `agent` when nothing was said, `page` for a page's first fit of an asset, `person` for what the person did or said. Any lowercase word of up to 20 characters is kept as sent. |
| `request` | string | null when none | program | The program's id of the request the step belongs to, up to 40 characters. |
| `item` | string | null when none | server, program | The asset's id. |
| `before` | object | null on an `add`, and when the asset was not in the room | server, program | The asset's state before, as below. |
| `after` | object | null on a `remove`, and when the asset is no longer in the room | server, program | Its state after. |
| `undoes` | integer | absent except on an `undo` | server | The step that was taken back. |
| `closes` | integer | absent when not sent | program | The step that this change carries out, as sent. |
| `state` | array | absent except on an `end` | server, program | The state of every asset in the room, unless the program sent its own. |
| `cleared` | integer | absent except on an `end` | server | How many removed assets of the project the server deleted for good at this step. |
| `knew` | object | `{}` when none | program | What the program knew, up to 8 KB, as sent. |

Any other key that a program sends is kept as sent, up to 16 KB for the whole step, nested at most 64 deep.

### State

An asset as a step tells it.

| Field | Type | Null or absent | Meaning |
|---|---|---|---|
| `name` | string | never | The asset's name. An undo does not bring back an older name. |
| `on` | string | null when nothing was said | As in the asset. |
| `relation` | string | null when nothing was said | As in the asset. |
| `pos` | array | null while the asset has no place | `[x, y, z]`: where the file's own origin is, scene metres, Y up. |
| `rot` | array | null while the asset has no place | `[rotX, rotY, rotZ]`, degrees. |
| `scale` | number | null while the asset has no place | Uniform scale. |
| `visible` | boolean | never | Whether the asset is shown. |
| `timeLayers` | string[] | null when nobody has said; absent on steps from before the lists | As in the asset. |
| `perspectives` | string[] | null when nobody has said; absent on steps from before the lists | As in the asset. |

### Header

A program that runs a session posts a header (`POST …/steps/header`), any JSON object. It is given back as sent, as a line of its own in `steps.jsonl`, but for one key: `form` says which form a file is and only the server writes it, so a `form` that a program sent comes back as `form_as_sent`. The server reads one key, `session`: the session id of the page that the times are to come from, and the name by which `GET …/steps.jsonl?session=` finds the session. The file runs from the session's first header to its last `end` step, or to the next header of another session. Later headers of the same session are lines at their places.

## Chat message

One message between the laptop and the headset (`GET /api/projects/:id/chat`, and the `chat` socket message).

| Field | Type | Null or absent | Meaning |
|---|---|---|---|
| `id` | integer | never | Rising. |
| `project` | string | never | The project's id. |
| `session` | string | null for everybody | The page it is for or from. |
| `role` | string | never | `operator` (the laptop) or `visitor` (the headset). |
| `text` | string | never | The message, or its transcript once there is one. |
| `audioUrl` | string | null when there is none | The recording, or the spoken form of an operator's message. |
| `status` | string | never | `done`, `pending` or `failed`. |
| `created` | string | never | ISO 8601, the server's clock. |
| `t0` | number | null when the page did not send it | Where the voice began, page time in milliseconds. |
| `t1` | number | null when the page did not send it | Its last sound. The pause that ends a message in talk mode comes after it. |

## Native export

`GET /api/projects/:id/export` returns one project as a JSON document (served as an attachment, `glossy-<id>.json`):

| Key | Meaning |
|---|---|
| `exportedAt` | When the document was made, ISO 8601. |
| `schema` | `glossy-xr/project/0.5`. |
| `project` | The project record as `GET /api/projects/:id` returns it, assets included. |
| `contributions` | One entry per annotation, oldest first, as below. |
| `proposals` | The project's proposals with their reviews, as `GET /api/projects/:id/proposals` returns them ("Proposals", below). Empty for a project that has none. |

`GET /api/export` returns every project in one document: `{exportedAt, schema: "glossy-xr/all/0.5", projects: [{project, contributions, proposals}]}`, where each `project` is in its list form and so carries `annotationCount`. The EDM serialisation exists only per project.

A contribution is the annotation record with some fields renamed and the job details left out. Renamed: `author` is `attribution`, `createdAt` is `timestamp`, `audioUrl` is `audio`, and `transcription.words` is `words`. Left out: `project` (the document says which), `replies` (count the `parent` references), `nearObjects` (the measurement the server matches the transcript against; the result is in `anchor`), and the whole `transcription` object, so `status`, `detected`, `heard`, `backend`, `model`, `ms`, `cloud`, `unclear`, `raw` and `error` are not exported; the EDM serialisation's provenance sentence says which backend transcribed a clip and whether the cloud fallback ran. `language` is the language the clip was transcribed in when there is one, otherwise the requested language.

Clips whose consent was withdrawn stay in the native export with `consent: false`; the EDM serialisation leaves them out. Audio is referenced by path (`audio`), never embedded: fetch it from the same server. An erased clip is gone from both.

| Field | Type | Null or absent | Meaning |
|---|---|---|---|
| `id` | string | never | The record's `id`. |
| `attribution` | string | never | The record's `author`. |
| `timestamp` | string | never | The record's `createdAt`. |
| `updatedAt` | string | null as in the record | As in the record. |
| `stage` | string | never | As in the record. |
| `consent` | boolean | never | As in the record; `false` for a withdrawn clip. |
| `cloudConsent` | boolean | never | As in the record. |
| `audio` | string | never | The record's `audioUrl`, a path on the exporting server. |
| `durationMs` | integer | null when unknown | As in the record. |
| `levels` | object | null when the client measured none, or sent a malformed value | As in the record. |
| `levels.mean` | number | never | As in the record. |
| `levels.peak` | number | never | As in the record. |
| `levels.floor` | number | null outside the always-recording mode | As in the record. |
| `anchor` | object | never | As in the record. |
| `anchor.x` | number | never | Scene metres. |
| `anchor.y` | number | never | Scene metres, up. |
| `anchor.z` | number | never | Scene metres. |
| `anchor.objectId` | string | absent when unset | As in the record. |
| `anchor.by` | string | absent unless set | As in the record. |
| `anchor.size` | number | absent when unknown | As in the record. |
| `anchor.background` | boolean | absent unless true | As in the record. |
| `anchor.assetId` | string | absent when unset | As in the record. |
| `anchor.itemGone` | boolean | absent unless true | As in the record. |
| `anchor.original` | object | absent unless moved | As in the record. |
| `anchor.original.x` | number | never | Scene metres. |
| `anchor.original.y` | number | never | Scene metres, up. |
| `anchor.original.z` | number | never | Scene metres. |
| `anchor.original.objectId` | string | absent when the note was saved on no object | As in the record. |
| `anchor.original.by` | string | absent unless set | As in the record. |
| `anchor.original.size` | number | absent when unknown | As in the record. |
| `anchor.original.assetId` | string | absent when unset | As in the record. |
| `anchor.original.background` | boolean | absent unless true | As in the record. |
| `period` | object | null when unspecified | As in the record. |
| `period.from` | string | absent when unset | As in the record. |
| `period.to` | string | absent when unset | As in the record. |
| `period.label` | string | absent when unset | As in the record. |
| `timeLayers` | string[] | null when nobody has said | As in the record. |
| `perspectives` | string[] | null when nobody has said | As in the record. |
| `parent` | string | null for a root clip | As in the record. |
| `mode` | string | never | As in the record. |
| `prompt` | string | null when the client sent none | As in the record. |
| `language` | string | null when neither is known | `transcription.language`, else the record's `language`. |
| `transcript` | string | null until transcribed | As in the record. |
| `words` | array | empty array when none | `transcription.words`. |
| `words[].w` | string | never | The word. |
| `words[].s` | number | never | Start, seconds. |
| `words[].e` | number | never | End, seconds. |
| `pose` | array | empty array when none | As in the record. |
| `pose[].t` | integer | never | Clip milliseconds. |
| `pose[].p` | number[3] | never | Head position. |
| `pose[].q` | number[4] | never | Head orientation. |
| `poseSource` | string | null when `pose` is empty | As in the record. |
| `hands` | object | null when no hand was tracked | As in the record. |
| `hands.joints` | string[] | never | As in the record. |
| `hands.rate` | integer | never | As in the record. |
| `hands.frames` | array | never | As in the record. |
| `hands.frames[].t` | integer | never | Clip milliseconds. |
| `hands.frames[].l` | number[] | null when not seen | Left hand. |
| `hands.frames[].r` | number[] | null when not seen | Right hand. |
| `hands.frames[].lf` | boolean | absent unless reconstructed | Left hand reconstructed. |
| `hands.frames[].rf` | boolean | absent unless reconstructed | Right hand reconstructed. |
| `hands.filled` | object | never | As in the record. |
| `hands.filled.l` | integer | never | Left-hand frames reconstructed. |
| `hands.filled.r` | integer | never | Right-hand frames reconstructed. |
| `hands.filled.gaps` | integer | never | Gaps filled. |
| `hands.filled.maxGapMs` | integer | never | Longest gap bridged. |
| `links` | array | empty array when none | As in the record. |
| `links[].kind` | string | never | `image`, `document` or `url`. |
| `links[].asset` | string | absent when unset | A project asset id. |
| `links[].url` | string | absent when unset | Where the linked thing is. |
| `links[].title` | string | absent when unset | A caption. |

## Voice-free form

The server gives its files out in three forms, each with less in it than the one before:

| Query | `form` at the head | What the file holds |
|---|---|---|
| none | absent | Everything, as the rest of this document describes it. |
| `?voice=0` | `voice-free` | No recording, no loudness, a code for each name that the server knows, no withdrawn note. The words stay, and so does the movement of the head and the hands. |
| `?voice=0&movement=0` | `voice-and-movement-free` | As `voice=0`, and without the samples of head and hands, the traces, and the log's lines on what a hand or a head did. The places of the room's own things stay, whatever moved them. |

The samples of a head and of hands can point to a person, as a voice can. `movement=0` alone answers 400: a file with the voice and without the movement would look safer than it is, and the query is to say in full what is missing. What follows holds for both forms; "Without movement", below, says what the second one adds.

`GET /api/projects/:id/export?voice=0` is such a file. So are the other addresses in the table. Any other `/api` address answers `voice=0` with 400, and so does any other value of `voice`, and `voice` or `movement` in another spelling (`VOICE=0`, `voice[]=0`), so that nobody takes a fuller form for one of these. Without the option every address answers as described elsewhere in this document.

**What is left out everywhere.** The address and the file name of every recording: of a note, a reply, a whole session, a remark's clip, a spoken message and a spoken answer. A link to a sound or a video file goes too, unless it is a video of the room. A recording is known by the server's own addresses and file names and by its ending (`.webm`, `.mp3`, `.aiff`, `.mp4` and the other usual ones), wherever in a text it stands outside words; `(recording)` takes its place. The loudness: `levels`, and any key named `audio`, `audioUrl`, `clip`, `level`, `loudness`, `loudness_db`, `peak`, `mean` or `rms` in what a page or a program sent. Of an asset's `options` only `mode` is given out. These addresses are under `/api`; the files themselves, under `/audio` and `/models`, have no other form and answer as always.

**Names.** `P1`, `P2` and so on stand for the people, in the order of their first contribution. The authors of withdrawn notes come after the others, then the reviewers, then names that occur only in a page's address in the session log. Spellings that differ only in letter case, or in how a letter and its mark are stored, are one person; I, ı, İ and i count as one letter. All files of one project have the same codes as long as the project does not change; the file of all projects counts through all of them and has its own. A known name is also replaced in the other fields: the project's name, a note's stage, a period's label, an asset's name and address, a link, an object's name, the session log, a step. There the whole name as it was given is looked for, in any letter case, also as it stands in an address or in the file name of an upload; a part of it, such as a first name alone, stays, and so does the name of somebody whom the server knows nowhere as an author, a reviewer or in a page's address.

**Where a name is replaced.** Only in values that are texts. A key of the file, a number, yes or no, null and a time never change, whatever a person is called. The whole value becomes a code in `attribution`, `dc:creator`, `by` and `reviewer`. A name inside a longer text becomes a code, and the rest of the text stays, in every other field that somebody can fill with text of their own, the ones above among them. **An id is never changed**, nor a pointer to one, wherever it stands: the ids that the server gives to notes, projects, assets and the folders of uploads (`id`, `project`, `parent`, `anchor.assetId`, `links[].asset`, a step's `item`, `timeLayers`, `perspectives`, `noteId`, `asset` and `id` in the log, and inside an address or a text), and a session's name as the page makes it, eight characters from 0 to 9 and a to f, with the remarks numbered after it (`session`, `remark`). A program can choose any text for a session, a remark's `id` or a `request`; there a name of three letters or more is replaced, the same way in every file. As they are stay also the values that the server chooses from a list, such as `mode`, `kind` or `state`. An entry whose key is a name goes, when a program wrote it into data of its own; a key that reads as a word of a program (lower case, no spaces) stays.

In a page's address `name=` becomes `who=` with the code. `P?` is a name that belongs to nobody the server knows.

An image goes by its id. The review page names a photograph that is attached to a note after its file and the note's author, `<file> (<author>)`, and once the note is erased the server no longer knows that this is a name. So the name of every image asset, the title of a link to an asset that is an image, and an image's name in a step are `<asset id>.<ending>`; `(image)` stands where a step's list gives no id for one that is gone. Any other asset keeps its name. The address of an asset or a link stays as it is unless it holds a known name; then it is `/models/<project>/<asset id>.<ending>`, the same in the asset, in the links and in EDM. That address opens nothing: the asset's `id` finds the file in the full export. An address may still hold a file name that somebody chose, so read those too before publishing.

**Withdrawn consent.** A note whose consent was withdrawn is left out, as in the EDM serialisation, and a reply to it has `parent: null`. An asset has `noteId` only for a note that is in the file, else null. What belongs to it goes too, with its address and its place, unless a note that stays has it in its `links`. That is every asset that has the note as its `noteId`, whatever kind of file it is, also when its link was taken off the note before, and every image in the note's `links`. Another asset that the note only links to stays, because it is a thing of the room. A note that stays and lies on something that went keeps its place, but not the id: `anchor` and `anchor.original` have `itemGone: true` in the place of `assetId`. `objectId` is left out there too, because a part without a name of its own is called after the file; in EDM `dcterms:spatial` then names the project alone. The line `record:saved` of the session log, in which the page says that it saved the note, has no `objectId` then either. A step about something that went keeps its number, its time, its kind, `who` and `undoes`, and nothing else, and a `state` list does not name it, also after the file was deleted for good. The lines of the session log that hold the note's id, or the asset's, are left out. A remark is read from the recording of a whole session, so it may hold the words of a withdrawn note, and the server cannot tell which one does. So every proposal and label of the session in which that note was saved is left out, and every one of the project when the session log does not say which session it was. `withheldForConsent` and `proposalsWithheld` count what is missing. The chat and the steps are not notes and stay, so they can still hold the words of the person who withdrew the note. Look there before publishing.

**Erased notes.** Of an erased note the server keeps no record, no recording and no words. What it can still know is the line of the session log in which the page said that it saved the note, with the note's id and the session. As long as that line is there, the rule for a withdrawn note holds: the lines with that id are left out, and so are the proposals and labels of that session. What the server cannot do: when the log has no such line, because the note did not come from the page or the line was lost, the remarks of that session stay, and they may hold the note's words. The author's name is then unknown too, unless another note, a review or a page's address has it, and stays where a program wrote it. A photograph that was attached to the note stays in the room, by its id.

**What the option does not do.** It does not read the words: transcripts, their word lists, corrected texts, a proposal's `part` and `absent`, chat messages, and of a question its `text` and the translations of it (`tr`, `text_tr`), and the names, periods and descriptions of the project's time layers and perspectives, which are its content. Words can name people, the speaker included. Read them before publishing. With `voice=0` alone the movement of the head and the hands stays. In both forms so do the times, the length of a clip and the pauses between its words. A video in the room stays by its address, whatever its sound holds. The id of a note is also the name of its recording on the server, without the ending, and `edm:isShownAt` opens the note's page. The file holds no voice, but a reader who can reach the server can still get one there.

An address or a file name of one of the server's own recordings is no word: in all of these `(recording)` takes its place. The name of another sound file, or of an address elsewhere, stays in words as somebody typed it. A key called `text`, `transcript`, `words`, `w` or `prompt` in what a page or a program sent, such as a step's `text`, a header's `prompt` or the `text` in a logged `control`, counts as words too: names in it stay.

The id of a withdrawn or an erased note, or of a thing that is left out with one, becomes `(withdrawn)` where somebody wrote it into a text: in the names, periods and descriptions of time layers and perspectives, in the texts under the keys just named, and in every text outside words. In a transcript, a corrected text, a chat message and a question it stays.

**Limits of replacing a name inside a text.** Outside words the option looks for letters, not for a person:

- A known name inside a longer one is replaced alone. When only "Ann" is known, "Ann Smith" becomes "P1 Smith", which ties the code to a surname.
- A name that is also a word is replaced as a word: with an author Can, "we can see" becomes "we P2 see". So is a value from the log, such as a `reason`, and a period's `from` for somebody who is called like a year.
- Another spelling stays: two spaces or a line break between the parts, a hyphen for a space, another apostrophe, initials written closer together, the parts in another order.
- In a file name a letter outside a to z is stored as `_`, so a short name with such a letter can also match a piece of another file name.
- Loudness is known by the keys above. Under another key of a program's own, such as `volume`, it stays with `voice=0`.
- `hands.joints` holds names of joints. The names of the 25 known ones stay; any other text there is read as a free text.

**Limits of leaving out movement and what was withdrawn.**

- A thing of the room keeps its places over time in the steps. When a program moves a thing along with somebody's head or hand, those steps are the path of that person's movement, and they stay with `movement=0`.
- Movement that somebody wrote as text stays: in words, in an error message, or in a text of a program's own, such as a `setting` with the value `"6.1,2.3"`.
- A photograph whose link was taken off a note before the note was withdrawn stays, with its address, its place and its steps, when nothing else says that the two belonged together: when it was attached before assets had a `noteId`, or its `noteId` was cleared.
- A listed key takes any single value. So `visible` in a `state` list that a program sent can hold a number.

| Address, each with `voice=0` | What the option changes there |
|---|---|
| `/api/projects/:id/export`, `/api/export` | A contribution has no `audio` and no `levels`. A proposal has no `audio` and no `clip`. The file name ends in `.voice-free.json` or `.voice-and-movement-free.json`. |
| `/api/projects/:id/export?format=edm` | No web resource for a recording and no `edm:isShownBy` on a contribution. Its `edm:type` is `TEXT`, and the provenance sentence is on the contribution (`dcterms:provenance`). `glossy:form` is on the project node, the first of the graph. `glossy:nativeRecord` leads to the native export in the same form. |
| `/api/projects/:id/events`, with or without `format=ndjson` | No `session:voice-sample` events, no `level` in `stats`. As JSON the list is under `events`. |
| `/api/projects/:id/sessions` | The page's address without the name. The list is under `sessions`. |
| `/api/projects/:id/steps`, `/api/projects/:id/steps.jsonl` | Names and recordings in what a program sent. In `steps.jsonl` the session's header is the first line and has `form` as its first key, always the server's own; a `form` that a program sent is left out. |
| `/api/projects/:id/chat` | No `audioUrl`. The list is under `messages`. |
| `/api/projects/:id/proposals/labels` | A code as `reviewer`. |
| `/api/projects/:id/traces`, `/api/projects/:id/traces/:session` | With `voice=0` nothing in what the page wrote: it has no voice and no name in it. A key that is not in the table of the session trace, and a value that is no number there, are left out. With `movement=0` the answer is 400: a trace is nothing but movement. |

The head of a file says which form it is. It is the first keys of a JSON file, and a line of its own before the others in the log and the labels as JSON lines.

| Field | Type | Null or absent | Meaning |
|---|---|---|---|
| `form` | string | never | `voice-free` or `voice-and-movement-free`. |
| `schema` | string | absent in `steps.jsonl` and EDM | `glossy-xr/<what>/<form>/0.2` for `project` and `all`, `glossy-xr/<what>/<form>/0.1` for `events`, `sessions`, `steps`, `chat` and `labels`. |
| `exportedAt` | string | absent in `steps.jsonl` and EDM | ISO 8601. |
| `project` | string | absent in `steps.jsonl`, EDM and the file of all projects | The project's id. In the native export of one project it is the project's record. |
| `withheldForConsent` | integer | only in the native export, for each project | How many notes were left out. |
| `proposalsWithheld` | integer | only in the native export, for each project, and in the labels | How many proposals were left out; in the labels, reviewed or not. |

### Left out of a contribution

A contribution in the voice-free form has every field of the table under "Native export" but these.

| Field | Why |
|---|---|
| `audio` | The address of the recording. |
| `levels` | The loudness of the voice. |
| `levels.mean` | As `levels`. |
| `levels.peak` | As `levels`. |
| `levels.floor` | As `levels`. |

### Without movement

`movement=0` works by a list of what may stay. The list holds at every depth: a listed key has a single value, or the shape that is given for it (`viewport` two numbers; `pos` and `rot` three; `words` a list of `w`, `t` and `t1`; `ranked` and `objects` lists of ids), and what has another shape is left out, or null where an object belongs. The samples of a body can come under any key, so an event, a key of a remark or a key of a step that is not on the list is left out, also one that a page or a program adds later. The lists are at the top of `server/voice-free.js`.

**The line.** Where a note is stays, because a note without a place is not a note: `anchor.x`, `.y`, `.z`, the object and the asset, their size, and `anchor.by`. The place of a note is often the point at which the head or the hand pointed. The point is kept. The ray, the head's place and the angles are not in the file. No direction is kept: the scene draws a note from its place alone. That something happened, and when, stays. How a hand or a head did it goes. So the time and the source of a recording stay (`source: "pinch"` says how it was begun), and the pinch itself, with its hand and its length, goes.

| Where movement is stored | What `movement=0` does |
|---|---|
| A note: the head's path (`pose`), the hands (`hands`), the place before the words moved it (`anchor.original`) | Left out, as listed below. |
| EDM | No `glossy:gesture`. The provenance sentence says that the movement is left out, and no longer whether a headset was worn. |
| A session's trace | 400, the list of traces too. |
| The session log: `input:*` (swipes, held thumbs, selections, hands coming and going), `move`, `pinch`, `derived:look` (which proposed note the head was on), `derived:answer` (whose card was up longest while a remark was spoken), `record:start-unseen`, `record:paused`, `record:resumed`, `xr:ended-by-page` (whether the head was still, and in `gapMs` and `visibility` how long no frame had come, in milliseconds and from the start of the headset session when none came in it, and the headset session's visibility at that moment) | The events are left out, and so is any kind that is not on the list. |
| The session log: the other events | Listed keys with single values only. Gone are `thumb` and `hands` in `stats`, `hands` and `about` (where the head rested) in `record:end`, `placementMs`, `waitedMs` (how long a hand held on) in `record:late-start`, the arguments of `control`, and the numbers in `setting`, such as the waiting times of the thumb. |
| Time layers and perspectives, and the lists that name them | They hold no movement and stay. A key of one that this document does not name is left out. |
| Steps: `knew`, any other key of a program's own, the header | Left out; the header keeps `session`. `before` and `after` of a step that the server did not write, an `end` step among them, are null, because a place there can be anybody's. In a `state` list, of a step of any kind, a thing keeps `pos`, `rot` and `scale` only when all three are what the server itself noted of a thing of the room, now or in a step; else it keeps `name`, `on`, `relation`, `visible`, `timeLayers` and `perspectives`. The place, turn and size of the room's things stay, and so does `t`, the time at which a page drew a change: it tells what the page did, not the wearer. |
| Proposals: `points`, `why` and `guess` | Left out. A point may be where a head or a hand pointed, and the two texts may tell what they did. |
| Proposals: keys that this document does not name | Left out. Of `madeBy` only texts and yes-or-no values stay. |
| The project's script | Texts and yes-or-no values stay. |
| The chat, the labels, the list of sessions | They hold no movement. Nothing changes. |

### Left out without movement

A contribution in the form without movement has every field that the voice-free form has but these.

| Field | Why |
|---|---|
| `anchor.original` | Where the head pointed, or the hand, before the words moved the note. `anchor.x`, `.y` and `.z` stay. |
| `anchor.original.x` | As `anchor.original`. |
| `anchor.original.y` | As `anchor.original`. |
| `anchor.original.z` | As `anchor.original`. |
| `anchor.original.objectId` | As `anchor.original`. |
| `anchor.original.by` | As `anchor.original`. |
| `anchor.original.size` | As `anchor.original`. |
| `anchor.original.background` | As `anchor.original`. |
| `anchor.original.assetId` | As `anchor.original`. |
| `pose` | The path of the head. |
| `pose[].t` | As `pose`. |
| `pose[].p` | As `pose`. |
| `pose[].q` | As `pose`. |
| `poseSource` | Says what `pose` is. |
| `hands` | The joints of both hands. |
| `hands.joints` | As `hands`. |
| `hands.rate` | As `hands`. |
| `hands.frames` | As `hands`. |
| `hands.frames[].t` | As `hands`. |
| `hands.frames[].l` | As `hands`. |
| `hands.frames[].r` | As `hands`. |
| `hands.frames[].lf` | As `hands`. |
| `hands.frames[].rf` | As `hands`. |
| `hands.filled` | As `hands`. |
| `hands.filled.l` | As `hands`. |
| `hands.filled.r` | As `hands`. |
| `hands.filled.gaps` | As `hands`. |
| `hands.filled.maxGapMs` | As `hands`. |

## EDM serialisation

`GET /api/projects/:id/export?format=edm` returns the project's contributions as Europeana Data Model records in JSON-LD (`application/ld+json`, attachment `glossy-<id>.edm.jsonld`), made by `toEdm()` in `server/edm.js`. An agent checked the terms for time layers, perspectives, durations, kinds and periods against the published definition (the EDM Definition v5.2.8 and the class pages of the Europeana Knowledge Base). No person who knows EDM has checked them. The document is `{"@context": …, "@graph": [...]}`. Every node's `@id` is a URL on this server. The context needs a reader of JSON-LD 1.1.

Three environment variables configure it:

| Variable | Default | Effect |
|---|---|---|
| `GLOSSY_BASE_URL` | the request's protocol and host | Base of every identifier, for a server behind a proxy. |
| `GLOSSY_PROVIDER` | `Glossy XR` | `edm:dataProvider` and `edm:provider` on every aggregation. |
| `GLOSSY_RIGHTS` | `http://creativecommons.org/licenses/by/4.0/` | `edm:rights` on every aggregation and web resource: one licence for the whole set. |

**Consent.** Clips with `consent: false` are left out entirely: no node, no web resource, no aggregation, and a reply to a withdrawn clip carries no link to it. The project node says how many were left out in `glossy:withheldForConsent`.

### Nodes

| Node | `@id` | Properties |
|---|---|---|
| `edm:ProvidedCHO`, the project | `/api/projects/<id>` | `dc:title` (project name), `dc:type` `place with voice annotations`, `edm:type` `3D`, `dcterms:created`, `dcterms:modified`, `dcterms:hasPart` (every included contribution), `glossy:contributions` (how many are included), `glossy:withheldForConsent`, `glossy:nativeRecord` (the native export). |
| `edm:WebResource`, each asset | the asset's URL | `dc:title` (asset name), `dc:format` (the asset `type`, e.g. `gltf`), `dc:type` (what it is, in one of the words below), `dcterms:created`, `edm:rights`, and `glossy:timeLayer` and `glossy:perspective` when it belongs to any. |
| `ore:Aggregation`, the project | `/api/projects/<id>#aggregation` | `edm:aggregatedCHO`, `edm:dataProvider`, `edm:provider`, `edm:rights`, `edm:isShownAt` (the main page, `/?project=<id>`), `edm:isShownBy` (the first 3D asset, else the first asset; absent with no assets), `edm:hasView` (the other assets, when there is more than one). |
| `edm:ProvidedCHO`, each contribution | `/api/projects/<id>/annotations/<aid>` | `dc:title` (`Answer to “<prompt>”`, else the first eight words of the transcript, else `Voice annotation by <author>`), `dc:creator` (author), `dcterms:created`, `dc:type` (`reply to a voice annotation`, `interview answer` or `voice annotation`), `edm:type` `SOUND`, `dcterms:isPartOf` (the project), `dcterms:spatial` (project name and `on <objectId>`), `dc:description` (the transcript, tagged with its language; absent when empty or rejected as unclear), `dc:language` (when a language is known), `dcterms:temporal` (the TimeSpan of the note's own `period`, and nothing else; absent without one), `glossy:timeLayer` (its time layers), `dc:subject` (its perspectives), `edm:isRelatedTo` and `glossy:replyTo` (the parent, when it is included), and the `glossy:` properties below. |
| `edm:WebResource`, each recording | the audio URL | `dc:format` `audio/webm`, `audio/ogg` or `audio/mp4` by the stored file's extension, else `application/octet-stream`, `ebucore:duration` (milliseconds, a number) and `dcterms:extent` (the same as an ISO 8601 duration, to the millisecond, `PT1.25S`), both absent when the length is not known, `dcterms:created`, `dc:creator`, `edm:rights`, `dcterms:provenance`: a sentence of paradata saying whether the clip was recorded in a headset or on a desktop, whether a hand trace exists and how many of its frames were reconstructed, and which model and backend transcribed it (with "after the local transcription was rejected as <reason>" when the cloud fallback produced the text, or "a cloud transcription was attempted and failed"), whether the language was detected or set, or that transcription failed or was not done. |
| `edm:WebResource`, each linked file | the link's `url` | For every link that has a `url` (photographs, documents and pages alike): `dc:title` (title, else the URL), `dc:type` `image` for a link of kind `image`, `edm:rights`. |
| `ore:Aggregation`, each contribution | `/api/projects/<id>/annotations/<aid>#aggregation` | `edm:aggregatedCHO`, `edm:dataProvider`, `edm:provider`, `edm:rights`, `edm:ugc` `"true"` (a string), `edm:isShownBy` (the audio), `edm:isShownAt` (the clip in the scene, `/?project=<id>&focus=<aid>`), `edm:hasView` (the linked files, when any). |
| `edm:TimeSpan`, one per distinct period | `/api/projects/<id>/export#timespan-<hash>`, 16 hex characters made from the text of `from`, `to` and `label`: the same period has the same address in every export of the project in the same form, also after other notes came or went. In a reduced form a label that holds a contributor's name is written with a code, so its address is another | `skos:prefLabel` (the label, else `from–to`), `edm:begin` and `edm:end` (`from` and `to`, when they are a year or a date), `skos:note` (any other text, as below). |
| `edm:TimeSpan`, one per time layer | `/api/projects/<id>/time-layers/<layerId>` | `skos:prefLabel` (the name, and each of `names` tagged with its language), `edm:begin` and `edm:end` as above, `skos:note` (the period's label, and any text that is no year or date), `glossy:sort`, `glossy:position`. |
| `skos:Concept`, one per perspective | `/api/projects/<id>/perspectives/<perspectiveId>` | `skos:prefLabel` as for a layer, `skos:note` (the description, when there is one), `glossy:sort`, `glossy:position`. |

A property with one value has the value itself, and one with several has a list.

**What a file is.** `dc:type` on a web resource is a word, and not one of the values of `edm:type` (`3D`, `IMAGE`, `VIDEO`), because EDM asks that the two differ.

| `dc:type` | The asset |
|---|---|
| `3D model` | `gltf`, `obj` |
| `point cloud` | `pcd` |
| `Gaussian splat` | `splat` |
| `3D model, point cloud or Gaussian splat` | `ply`: the file can hold any of them, and only the page looks inside |
| `image` | `image`, and a linked file of kind `image`: a photograph, a drawing or a map, which the server cannot tell |
| `panorama` | `image` with `options.mode` `sphere` |
| `video`, `panorama video` | `video`, and with `options.mode` `sphere` |

**Begin and end.** `edm:begin` and `edm:end` are written only for a year or a date with the year first, in digits: `1950`, `1950-06`, `1950-06-30`. Any other text, such as `after the war`, `1950s` or `30.06.1950`, goes into `skos:note` as `from: <text>` or `to: <text>`.

**Order.** `glossy:position` on a time layer and on a perspective is its place in the order in which the project shows them, counted from 0 for each of the two kinds, so that a reader who takes the file as a set keeps the order. `glossy:sort` is the record's `sort`, which two of them can share. The order claims nothing about time, because a project may show a later time first. So `edm:isNextInSequence`, which says that one time follows another, is not written.

### The glossy: namespace

EDM has no place for the scene coordinates, the stage, the recording mode, the interview question, or the traces and word timings, so they are kept under `glossy:` rather than dropped or forced into a property that means something else. On a contribution: `glossy:anchor` (`{x, y, z, objectId?}`, scene metres), `glossy:mode`, `glossy:stage`, `glossy:prompt` (when set), `glossy:gesture` `true` (when a hand trace exists), `glossy:replyTo`, and `glossy:nativeRecord`. EDM lists no property on a web resource for a time layer or a perspective, so a model or a photograph names them with `glossy:timeLayer` and `glossy:perspective`. A contribution names its time layers with `glossy:timeLayer` too, because a layer says when the note is shown and not what time it is about; whoever receives the records can map the layer to a time claim of their own. On a contribution and on an asset, `glossy:everyTimeLayer` `true` and `glossy:everyPerspective` `true` stand for an empty list, where somebody said "always"; a thing about which nobody has said has neither. The tie of a photograph to its note (`noteId`) is not in the EDM file: the note's `edm:hasView` names its photographs. On the project: `glossy:contributions`, `glossy:withheldForConsent` and `glossy:nativeRecord`. The pose and hand traces and the word timings are not in the EDM document at all; `glossy:nativeRecord` points at the native export that has them.

### @context

| Field | Value | Use |
|---|---|---|
| `dc` | `http://purl.org/dc/elements/1.1/` | Dublin Core elements: title, creator, type, format, language, description. |
| `dcterms` | `http://purl.org/dc/terms/` | Dublin Core terms: created, modified, spatial, temporal, extent, provenance, part relations. |
| `edm` | `http://www.europeana.eu/schemas/edm/` | EDM classes and properties. |
| `ore` | `http://www.openarchives.org/ore/terms/` | `ore:Aggregation`. |
| `skos` | `http://www.w3.org/2004/02/skos/core#` | `skos:prefLabel` and `skos:note` on a TimeSpan, and `skos:Concept`. |
| `ebucore` | `http://www.ebu.ch/metadata/ontologies/ebucore/ebucore#` | `ebucore:duration` on a recording. |
| `glossy` | `{"@id": "https://github.com/ainsleys/glossy-XR#glossy-", "@prefix": true}` | The properties EDM has no place for, above. `@prefix` is needed because the address ends in `-`: without it a JSON-LD 1.1 reader leaves `glossy:stage` as a bare text. |
| `glossy:anchor` | `{"@context": {"@vocab": "https://github.com/ainsleys/glossy-XR#glossy-"}}` | The keys inside an anchor (`x`, `y`, `z`, `objectId`, `assetId`, `itemGone`) stand under `glossy:` too. |
| `edm:aggregatedCHO` | `{"@type": "@id"}` | Value is an identifier, not a string. |
| `edm:isShownBy` | `{"@type": "@id"}` | Identifier. |
| `edm:isShownAt` | `{"@type": "@id"}` | Identifier. |
| `edm:hasView` | `{"@type": "@id"}` | Identifier. |
| `edm:isRelatedTo` | `{"@type": "@id"}` | Identifier. |
| `edm:rights` | `{"@type": "@id"}` | Identifier (the licence URI). |
| `dc:subject` | `{"@type": "@id"}` | Identifier (a perspective). |
| `dcterms:temporal` | `{"@type": "@id"}` | Identifier (the TimeSpan of a period). |
| `dcterms:isPartOf` | `{"@type": "@id"}` | Identifier. |
| `dcterms:hasPart` | `{"@type": "@id"}` | Identifier. |
| `glossy:replyTo` | `{"@type": "@id"}` | Identifier. |
| `glossy:timeLayer` | `{"@type": "@id"}` | Identifier (a time layer). |
| `glossy:perspective` | `{"@type": "@id"}` | Identifier (a perspective). |
| `glossy:nativeRecord` | `{"@type": "@id"}` | Identifier. |

## Session trace

While a headset presents, the page posts a trace of the body at 20 Hz (`POST /api/projects/:id/traces`, about once a second). While the recording is paused because the headset seems to be put down or is hidden (README, "Recording with hands in a headset"), no frame is written, so the trace has a gap there. The server appends each frame as one line of NDJSON to `<data>/traces/<project>/<session>.ndjson`; `GET /api/projects/:id/traces` lists the files and `GET /api/projects/:id/traces/:session` returns one. The frames are written by `traceTick` in `client/src/travel.js`; the server stores them as sent. Frames that did not arrive are sent again with a later batch (`client/src/trace-sender.js`), and the page keeps up to a minute of them. When the page is hidden or goes away it sends the frames that wait at once, and those of a send still under way once more. So frames may stand out of order in the file, and one may stand in it more than once: each time that the server stored it and the answer was lost, and each time that it went again in such a last send. Order them by `t` and keep one of each. A frame is not an annotation and is not in the export. Numbers are rounded to millimetres for positions, three decimals for directions and four for quaternion components.

| Key | Type | Null or absent | Meaning |
|---|---|---|---|
| `t` | integer | never | The page clock in milliseconds (`performance.now()`), the clock of the session log's `t` and of the session audio's `t0`. |
| `head` | number[7] | never | The headset `[x, y, z, qx, qy, qz, qw]` in the play area's space (the space the `rig` places in the scene). |
| `rig` | number[4] | never | The play area `[x, y, z, yaw]`: its position in the scene, metres, and its turn about Y, radians. |
| `l` | number[75] | null when the left hand is not tracked | The left hand's 25 joints, `x, y, z` each, scene metres, in the order of the hands convention above. |
| `r` | number[75] | null when the right hand is not tracked | The right hand, as `l`. |
| `lray` | number[6] | null when the left hand is not tracked; absent in traces written before 15 Dec 2026 | The left hand's target ray `[ox, oy, oz, dx, dy, dz]` in scene space: origin in metres and unit direction. It is the ray the page aims with (the input source's target-ray pose). |
| `rray` | number[6] | as `lray`, for the right hand | The right hand's target ray, as `lray`. |
| `push` | number | never | The scooter's speed, metres per second. |

## Session log

The page posts what happened in it in batches (`POST /api/projects/:id/events`), and `GET /api/projects/:id/events` gives the lines in the order in which the server stored them. The kinds and their keys are at the top of `client/src/session-log.js`. Each line has `t`, the page clock in milliseconds, and `at`, the time of day, both from the moment it was written, and `received`, when the server stored it.

A batch that did not arrive is sent again with the next one, the oldest lines first. So `received` can be long after `at`. A line stands in the log twice when the server stored its batch and the answer was lost or came after 8 s. The copies have the same `session`, `t`, `at`, `kind` and `data`, and a new `id` and `received`: keep one of each, and order the lines of a session by `t`. The page keeps up to 1200 lines that wait. When there are more, the oldest go, and lines that the server refuses are not sent again. A `log:lost` line then says how many (`events`) and with which `error`, once for each run of failures, when a send works again or when the page goes away. Lines that wait when the page goes away are sent once more, as far as the browser takes them (64 KiB). They do not wait for a send that is still under way at that moment, so they may be stored before its lines. What does not fit, and what waits in a page that the system closes without notice, is lost with no line about it.

## Proposals

An offline pipeline can read a recorded session and propose, for each remark, what kind of speech it was and which object it is about. It writes one JSON file for each session, and `POST /api/projects/:id/proposals` loads it. A person at the review page then accepts, edits or deletes each proposal. The server keeps the remark as loaded and stores the review beside it.

### Proposals file

Times are milliseconds on the page clock, the clock of the session trace's `t`. Positions are scene metres.

```jsonc
{
  "schema": "glossy-xr/proposals/0", "created": "2030-01-01T08:00:00Z", "project": "<project id>", "session": "<session id>",
  "audio": { "file": "<session>-0.webm", "t0": 1000 },
  "made_by": { "pipeline": "<version>" },
  "left_out": [ { "from": 60000, "to": null, "reason": "silence" } ],
  "objects": [ { "id": "table", "centre": [3, 1, -2], "size": [2, 1, 1] } ],
  "remarks": [ {
    "id": "<session>-1", "t0": 5000, "t1": 8000, "text": "the lamp is broken", "words": [ { "w": "the", "t": 5000, "t1": 5200 } ],
    "proposal": { "kind": "note", "keep": true, "object": "lamp", "ranked": ["lamp", "table"], "confidence": 0.6 }
  } ]
}
```

The server refuses a file (400, with the remark and the field named, and nothing stored) when the `schema` or the `project` is another, when `session` is missing, when a recording in `audio` lacks `file` or `t0`, or when a remark lacks `id`, `t0`, `t1`, `text`, `proposal.kind` or `proposal.keep`. `kind` is `note`, `placement`, `aside`, `to_other` or `fragment`. Everything else may be left out. `audio` is one recording or, for a session in several parts, a list of them; a remark's sound is cut from the part with the latest `t0` that is not after the remark's start. An entry of `words` must have a text `w` and a number `t`; `t1`, when it ends, may be left out. The limits are 8 MB for the file, 8 KB for `made_by` as JSON, 5,000 remarks, 2,000 words and 20,000 characters of text for a remark, 100 recordings, and 200 characters for a session, an id or a recording's file name. `t0` and `t1` are from 0 to 10,000,000,000, and a remark is at most 600,000 ms long. Keys not named here are not checked; those of a remark are stored with it. A remark's `id` must be unique in the project: a file that uses the id of another session's remark is refused (409).

A proposal can say more closely what the remark is about. These keys of `proposal` may all be left out. An object id is the name of a thing in the scene, as in `anchor.objectId`; the server cannot know which names a scene has, so it does not look for them.

| Key of `proposal` | Holds | Refused when |
|---|---|---|
| `objects` | The things spoken of together. `object` is the main one of them, or the first. | It is not a list of 2 to 20 texts, or `object` is not in it. |
| `main_told` | Whether the words single out `object` among `objects`. It says nothing without `objects`. | It is not true or false. |
| `points` | A spot, or the two ends of a stretch: `[{ "on": "<object id>", "at": [x, y, z] }]`, in the frame of a note's `anchor`. | It is not a list of 1 or 2, or one of them lacks the text `on` or the three numbers `at`. |
| `part` | The speaker's own words for a part of `object`, such as "up here". | It is not text, or is over 200 characters. |
| `absent` | A short name for a thing that is not in the scene. `object` is then the wall, the floor or the thing at which it stood. | As `part`. |
| `why` | One line on why the pipeline proposes this. | It is not text, or is over 500 characters. |
| `guess` | What the pipeline could not tell and guessed. | As `part`. |
| `carries_on` | The id of the remark that this one goes on from, when it is about the same thing without naming it. That is meant to be an earlier one. The server only looks for the id in the file: it also takes a later remark's, and the remark's own. | The file has no remark with that id. |

An earlier version of the server stored these eight keys without looking at them. So a file that it took may be refused now, under the same `schema`, for the reasons in the third column. A remark that was stored then stays as it is, and a page that draws proposals in the headset leaves it out when `text`, `object`, `objects`, `points`, `part` or `absent` has another shape.

The keys together say which shape a proposal has:

| The remark is about | Keys |
|---|---|
| one thing | `object` |
| a spot on a thing | `object`, and `points` with one point |
| a part of a thing | `object`, `part`, and `points` when the spot is known |
| several things together | `objects`, `object`, `main_told` |
| a thing that is not there, at a spot | `absent`, `object`, and `points` with one point |
| a thing that is not there, along a stretch | `absent`, `object`, and `points` with two points |
| a thing that is not there, at no known spot | `absent`, `object` |

A page that draws proposals in the headset (README, "Proposals") puts a mark exactly at each of the `points` that is on a thing of the scene, also where two of them are so close that a head cannot choose between their marks, and where the thing has another proposal's mark. Only the place of a mark without a point is the page's own choice, and that mark keeps clear of the others. Of `objects`, a thing without a point gets no mark when another proposal's mark already stands for it, except the main one when `main_told` is true: that one always has its own, larger mark.

The session log of that page has four kinds that name a remark of the file by its `id`. `derived:unknown-thing`, `{id, thing}`, says that the scene does not have a thing that the proposal names, so there is no mark for it. `derived:no-place`, `{id}`, says that a remark which is to be kept has no mark at all, because it names no thing and has no point. Each is written once while the project is open. `derived:look`, `{id, ms}`, says how long the head was on its marks. `derived:answer`, `{id, note, ms}`, pairs what the wearer said with the proposal it answers: `note` is the id of the annotation that the wearer's remark was saved as, `id` the remark whose card was up longest between the first and the last sound of the voice, and `ms` how long that was. The time that the head is on a mark before its card comes up counts in `derived:look` and not here: the wearer could not read the words yet. There is no such line for a remark during which no card was up for 300 ms, for one in which the page heard no voice, or for one that was not saved. The line stays in the log when its note is withdrawn or erased later. The pairing goes by the head alone, not by the words. In the voice-free form all four stay, but for a `derived:answer` whose note was withdrawn or erased; without movement `derived:look` and `derived:answer` are left out, because they tell where the head was.

A remark with `blind: true` is judged before its proposal is shown: its card has the words, the sound and an empty form until then.

Blind remarks are judged first. While any remark of the project with `blind: true` has no review yet, the review page draws only the blind ones, with no proposal, no notes and no plan of the scene. Each has above its own words the `text` of up to four remarks of its session with the latest start before it. A blind remark judged meanwhile shows its answer alone. When the last one is judged, everything is drawn, each blind answer beside its proposal. A load that brings another blind remark starts this again. A review the page sends meanwhile carries `order: "blind-first"`, and the server stores it only with a review that it stores as blind.

A file is the whole set of remarks of its session. Loading one again replaces the remarks that are still `proposed` and leaves the reviewed ones as they are. A stored remark of the session that the new file does not hold is removed while it is `proposed`. A reviewed one stays with its review, has `inFile: false`, and keeps its labels line. The answer to a load counts them: `{added, replaced, kept, removed, strays}`, where `kept` are the reviewed remarks the file holds and `strays` the reviewed ones it does not.

Two known limits. When a remark is removed and a later file holds its id again, it is a new remark: `revealed` is false again, although its proposal may have been seen. And when a load moves a remark's times or removes it, the sound that was cut for it stays on disk until the project is deleted.

### Stored proposal

`GET /api/projects/:id/proposals` (optionally `?session=` and `?state=`) returns the remarks in time order: sessions by when they began in the session log, remarks by `t0`. The same object is pushed over the socket as `proposal:updated` when it is reviewed or reopened. A load sends one `proposals:loaded`, `{project, session}`, and a page then reads the list again. The object is the remark as loaded, with these keys added:

| Key | Meaning |
|---|---|
| `project`, `session`, `madeBy` | From the file the remark was loaded with. |
| `audio` | `{file, t0}`: the one recording of the session that the remark is in. |
| `loadedAt` | When it was loaded, ISO 8601. |
| `rev` | A counter that goes up when a load replaces the remark and when a review is stored or reopened. Every `PATCH …/proposals/:pid` must carry it: without it the answer is 400, and when it is not the present one, the server stores nothing and answers 409 with the record in `current`. |
| `revealed` | True once a review was stored. A blind remark is blind only before that. |
| `blindReview` | The first review that was stored as blind, in the shape of `review`; null when there was none. It is never changed or removed: a reopen leaves it, and a load neither replaces nor removes its remark. |
| `inFile` | False for a reviewed remark that the session's latest file no longer holds. |
| `state` | `proposed`, `accepted`, `edited` or `rejected`. |
| `clip` | `{url, t0}`: where its sound is, and the page time at which that sound begins. Null when the session recording is not on the server, cannot be read, or does not reach the remark: the stretch would end before the recording began, or begin at or after its end. |
| `review` | Null while `proposed`. Otherwise `target`, `object`, `text`, `kind`, `keep`, and for a placement `asset` (the item) and `relation` (the "where") after the review, `at` (when), `openedAt` (when the card became the selected one), `shownFirst` (`blind` or `proposal`), `order` (`blind-first` or null), `by` (a name, when one was sent) and `seconds` (time spent on the card). A rejected one has no `text` or `keep`; its `kind` and `target` are null when no reason was given. |

`target` says what the remark is about: `object` (named in `object`), `none`, `region`, `absent` (something that is not there) or `tool-talk`. A name sent in `object` is compared with the `objects` of the session's file, outer spaces and letter case aside: on a match the file's spelling is stored, otherwise the name as typed, trimmed. `GET …/proposals/files` returns what each file says once for its session: `{session, created, audio, madeBy, leftOut, objects, loadedAt}`.

### Labels

`GET /api/projects/:id/proposals/labels` returns the reviews as JSON lines, one for each remark that has a review or a kept blind answer: `remark` (its id), `session`, `action` (`accepted`, `edited` or `deleted`), `target`, `object`, `kind`, `keep`, `text` (the corrected words, null when they were not changed), `text_changed` (line breaks and the spaces around the words do not count), `asset` and `relation` as reviewed and `asset_changed` and `relation_changed` (for a kept placement; null and false for anything else), `shown_first` (`blind` when a blind remark was judged before its proposal was shown, otherwise `proposal`), `order` (`blind-first` for a blind review made while the page drew only blind remarks, otherwise null), `opened_at`, `decided_at`, `seconds`, `reviewer` and `cut` (`made_by.cut` of the file the remark was loaded from, null when it gave none). An accepted remark whose proposal had no object has `target: "none"` and `object: null`. A deleted remark has `keep: false`, and `kind` and `target` only when a reason was given.

The line of a remark with a `blindReview` is always that answer, also after a reopen. When the present review says something else, the line has it under `later`: `{action, target, object, kind, keep, text, asset, relation, decided_at, reviewer}`. Otherwise `later` is null.

A review of a blind remark carries `shown_first: "blind"` in the `PATCH`, with `target`, `kind` and `keep`, and the server works out the state: `accepted` when target, object, kind and keep all match the proposal, otherwise `rejected` when `keep` is false (its labels line then has the answered target, object and kind), otherwise `edited`. A blind delete (`reject`) stores only the `kind`, `target` and `object` that were sent; on any other remark a delete whose target is `object` may leave the object out, and the proposed one is stored. The server stores `proposal` instead for a remark that is not blind, for one that was reviewed before, and for `accept`.

```jsonc
{ "remark": "<session>-1", "session": "<session id>", "action": "accepted", "target": "object", "object": "lamp", "kind": "note", "keep": true, "text": null, "text_changed": false,
  "asset": null, "relation": null, "asset_changed": false, "relation_changed": false,
  "shown_first": "proposal", "order": null, "opened_at": "2030-01-02T08:00:00.000Z", "decided_at": "2030-01-02T08:00:20.000Z", "seconds": 20, "reviewer": "<name as typed>", "cut": "<name of the cut>", "later": null }
```

## Versioning

No versioning rule has been written down before; this section records the practice the history follows. The `schema` string of the native export (`glossy-xr/project/0.5`, `glossy-xr/all/0.5`) names the export's version. Adding a field keeps the version: `poseSource`, `links` and `hands` were added under 0.4 without a change. Renaming or removing a field, or changing what an existing field means, changes the version. A reader should therefore ignore fields it does not know and check the `schema` string before relying on a field. The EDM serialisation carries no version of its own; it follows the native record.

**0.5** renames `layer` to `stage`, in the record, in both exports and in EDM (`glossy:layer` is `glossy:stage`). The words are the ones that were stored, also those that are not in the page's menu. The reduced forms of `project` and `all` went from 0.1 to 0.2 for the same reason. In a request the server still takes `layer`: it means `stage`. A change that has both with two different values is refused with 400. A new note is never refused for them: `stage` is taken unless it is empty, then `layer`, then `default`, and the server logs it when the two differ or cannot be read. The page's menu still says "Layer", and so does the key in the session log's `record:start`. The version also adds `timeLayers`, `perspectives`, `updatedAt` and `noteId`. In EDM these changed:

- `ebucore:duration` is a number of milliseconds, and the ISO form is `dcterms:extent`, exact to the millisecond. A length that is not known is absent; it was zero.
- `edm:begin` and `edm:end` are written only for a year or a date. They held any text of a period; such text is now in `skos:note`.
- A file's kind is `dc:type` and not `edm:type`, in words of its own (`3D model`, `image`, `panorama`) and no longer `3D`, `IMAGE` or `VIDEO`.
- The address of a period is made from its text and not from its number in the file.
- The context says that `glossy:` is a prefix, so a JSON-LD 1.1 reader expands every `glossy:` term. Before, only the few with an entry of their own were expanded. The coordinates in `glossy:anchor` have an address too; they had none and were dropped.
- New: the TimeSpan of a time layer, the Concept of a perspective, `dc:subject`, and under `glossy:` the terms `timeLayer`, `perspective`, `everyTimeLayer`, `everyPerspective`, `sort` and `position`.

## Field list

The names this document describes, checked against the code by `test/unit/schema.test.mjs`: `record` against the records `GET /api/projects/:id/annotations` returns, `contribution` against the contributions in `GET /api/projects/:id/export`, `context` against the `@context` keys of `toEdm()`, `project` against `GET /api/projects/:id` and `GET /api/projects` together (without the embedded assets, time layers and perspectives, and only the top level of `script`), `asset` against `GET /api/projects/:id/assets`, `timeLayer` and `perspective` against `GET …/time-layers` and `GET …/perspectives`, `step` and `state` against the steps of a short session, `chat` against `GET /api/projects/:id/chat`, `voiceFreeHead` against the heads of the voice-free export and labels, and `voiceFreeLeftOut` against the difference between a contribution with and without `voice=0`, and `movementLeftOut` against what `movement=0` takes away beyond that. Every name here is a row in a table headed `Field` in its section, and every row of those tables is a name here.

```json
{
  "record": [
    "id", "project", "author", "createdAt", "updatedAt", "stage", "consent", "cloudConsent",
    "audioUrl", "durationMs", "levels", "levels.mean", "levels.peak", "levels.floor",
    "anchor", "anchor.x", "anchor.y", "anchor.z", "anchor.objectId",
    "anchor.by", "anchor.size", "anchor.background", "anchor.assetId", "anchor.itemGone",
    "anchor.original", "anchor.original.x", "anchor.original.y", "anchor.original.z", "anchor.original.objectId",
    "anchor.original.by", "anchor.original.size", "anchor.original.background", "anchor.original.assetId",
    "nearObjects", "nearObjects[].objectId", "nearObjects[].angle", "nearObjects[].x", "nearObjects[].y", "nearObjects[].z", "nearObjects[].size", "nearObjects[].assetId",
    "period", "period.from", "period.to", "period.label", "timeLayers", "perspectives",
    "pose", "pose[].t", "pose[].p", "pose[].q", "poseSource",
    "hands", "hands.joints", "hands.rate", "hands.frames",
    "hands.frames[].t", "hands.frames[].l", "hands.frames[].r", "hands.frames[].lf", "hands.frames[].rf",
    "hands.filled", "hands.filled.l", "hands.filled.r", "hands.filled.gaps", "hands.filled.maxGapMs",
    "parent", "replies", "mode", "prompt", "language",
    "links", "links[].kind", "links[].asset", "links[].url", "links[].title",
    "transcript", "transcription", "transcription.status",
    "transcription.words", "transcription.words[].w", "transcription.words[].s", "transcription.words[].e",
    "transcription.language", "transcription.detected", "transcription.heard",
    "transcription.backend", "transcription.model", "transcription.ms",
    "transcription.cloud", "transcription.cloud.from", "transcription.cloud.reason", "transcription.cloud.raw", "transcription.cloud.error",
    "transcription.unclear", "transcription.raw", "transcription.error"
  ],
  "contribution": [
    "id", "attribution", "timestamp", "updatedAt", "timeLayers", "perspectives", "stage", "consent", "cloudConsent", "audio", "durationMs", "levels", "levels.mean", "levels.peak", "levels.floor",
    "anchor", "anchor.x", "anchor.y", "anchor.z", "anchor.objectId",
    "anchor.by", "anchor.size", "anchor.background", "anchor.assetId", "anchor.itemGone",
    "anchor.original", "anchor.original.x", "anchor.original.y", "anchor.original.z", "anchor.original.objectId",
    "anchor.original.by", "anchor.original.size", "anchor.original.background", "anchor.original.assetId",
    "period", "period.from", "period.to", "period.label",
    "parent", "mode", "prompt", "language", "transcript",
    "words", "words[].w", "words[].s", "words[].e",
    "pose", "pose[].t", "pose[].p", "pose[].q", "poseSource",
    "hands", "hands.joints", "hands.rate", "hands.frames",
    "hands.frames[].t", "hands.frames[].l", "hands.frames[].r", "hands.frames[].lf", "hands.frames[].rf",
    "hands.filled", "hands.filled.l", "hands.filled.r", "hands.filled.gaps", "hands.filled.maxGapMs",
    "links", "links[].kind", "links[].asset", "links[].url", "links[].title"
  ],
  "context": [
    "dc", "dcterms", "edm", "ore", "skos", "ebucore", "glossy", "glossy:anchor",
    "edm:aggregatedCHO", "edm:isShownBy", "edm:isShownAt", "edm:hasView", "edm:isRelatedTo", "edm:rights", "dc:subject",
    "dcterms:temporal", "dcterms:isPartOf", "dcterms:hasPart",
    "glossy:replyTo", "glossy:timeLayer", "glossy:perspective", "glossy:nativeRecord"
  ],
  "project": [
    "id", "name", "createdAt", "updatedAt", "language", "uiLanguage", "script", "script.questions", "cloudFallback", "assets", "timeLayers", "perspectives", "annotationCount"
  ],
  "asset": [
    "id", "project", "url", "type", "name", "sort", "createdAt",
    "transform", "transform.scale", "transform.rotX", "transform.rotY", "transform.rotZ",
    "transform.x", "transform.y", "transform.z", "transform.pointSize",
    "visible", "options", "options.mode", "on", "relation", "timeLayers", "perspectives", "noteId"
  ],
  "timeLayer": [
    "id", "project", "name", "names", "period", "period.from", "period.to", "period.label", "sort"
  ],
  "perspective": [
    "id", "project", "name", "names", "description", "sort"
  ],
  "step": [
    "n", "t", "at", "kind", "who", "request", "item", "before", "after", "undoes", "closes", "state", "cleared", "knew"
  ],
  "state": [
    "name", "on", "relation", "pos", "rot", "scale", "visible", "timeLayers", "perspectives"
  ],
  "chat": [
    "id", "project", "session", "role", "text", "audioUrl", "status", "created", "t0", "t1"
  ],
  "voiceFreeHead": [
    "form", "schema", "exportedAt", "project", "withheldForConsent", "proposalsWithheld"
  ],
  "voiceFreeLeftOut": [
    "audio", "levels", "levels.mean", "levels.peak", "levels.floor"
  ],
  "movementLeftOut": [
    "anchor.original", "anchor.original.x", "anchor.original.y", "anchor.original.z", "anchor.original.objectId", "anchor.original.by", "anchor.original.size", "anchor.original.background",
    "anchor.original.assetId", "pose", "pose[].t", "pose[].p", "pose[].q", "poseSource", "hands", "hands.joints",
    "hands.rate", "hands.frames", "hands.frames[].t", "hands.frames[].l", "hands.frames[].r", "hands.frames[].lf", "hands.frames[].rf", "hands.filled",
    "hands.filled.l", "hands.filled.r", "hands.filled.gaps", "hands.filled.maxGapMs"
  ]
}
```
