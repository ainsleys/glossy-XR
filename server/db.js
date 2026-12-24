// SQLite persistence via node:sqlite (built into Node 22.13+ / 23.4+, no
// native build step). Three tables: projects own assets and annotations. Swapping this for Postgres later is a matter of replacing the
// handful of query functions below; the HTTP layer never touches SQL.

import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { audioOf, partOf } from './proposals.js';
import { carry } from '../shared/transform.js';
import { createSteps } from './steps.js';
import { createGroups, json, parsed, sameGroups } from './layers.js';

/**
 * Opens the store in `dataDir`, creates what is missing and brings an older database up to date. With `readOnly` the
 * database file is not changed: a missing database, or one from before a column that the queries below read, is an error.
 * SQLite still puts its helper files `glossy.db-shm` and `glossy.db-wal` beside a closed database, so the folder must be writable.
 */
export function openDb(dataDir, { readOnly = false } = {}) {
  const db = new DatabaseSync(path.join(dataDir, 'glossy.db'), { readOnly });
  const change = readOnly ? () => {} : (sql) => db.exec(sql);   // everything that creates or upgrades goes through here
  db.exec('PRAGMA busy_timeout = 5000');   // wait for a competing writer (a seeding script, a checkpoint) instead of failing with 'database is locked'
  change(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS projects (
      id          TEXT PRIMARY KEY,
      name        TEXT NOT NULL,
      model_url   TEXT,
      model_type  TEXT,
      model_name  TEXT,
      transform   TEXT NOT NULL DEFAULT '{}',
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS annotations (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      author      TEXT NOT NULL,
      created_at  TEXT NOT NULL,
      x REAL NOT NULL, y REAL NOT NULL, z REAL NOT NULL,
      object_id   TEXT,
      layer       TEXT NOT NULL DEFAULT 'default',   -- the record's stage; the column has the field's older name
      audio_url   TEXT NOT NULL,
      duration_ms INTEGER,
      transcript  TEXT,
      consent     INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS annotations_project ON annotations(project_id, created_at);
    CREATE TABLE IF NOT EXISTS assets (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      url         TEXT NOT NULL,
      type        TEXT NOT NULL,
      name        TEXT NOT NULL,
      transform   TEXT NOT NULL DEFAULT '{}',
      options     TEXT NOT NULL DEFAULT '{}',
      visible     INTEGER NOT NULL DEFAULT 1,
      sort        INTEGER NOT NULL DEFAULT 0,
      created_at  TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS assets_project ON assets(project_id, sort, created_at);
    CREATE TABLE IF NOT EXISTS events (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      session     TEXT NOT NULL,
      t           INTEGER NOT NULL,        -- ms since the client session began
      at          TEXT NOT NULL,           -- client wall clock, ISO
      received    TEXT NOT NULL,           -- server wall clock, ISO
      kind        TEXT NOT NULL,
      data        TEXT                     -- JSON
    );
    CREATE INDEX IF NOT EXISTS events_session ON events(project_id, session, id);
    CREATE TABLE IF NOT EXISTS chat (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      session     TEXT,                    -- the page it is for or from; NULL = everyone on the project
      role        TEXT NOT NULL,           -- 'operator' (laptop) | 'visitor' (headset)
      text        TEXT,                    -- the message, or the transcript once it exists
      audio_url   TEXT,
      status      TEXT NOT NULL,           -- done | pending | failed
      created     TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS chat_project ON chat(project_id, id);
    CREATE TABLE IF NOT EXISTS proposals (
      project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      id          TEXT NOT NULL,           -- the remark's id in the proposals file
      session     TEXT NOT NULL,
      t0          REAL NOT NULL,           -- page clock, ms
      t1          REAL NOT NULL,
      remark      TEXT NOT NULL,           -- the remark as loaded, with its proposal: JSON; a review never writes it
      audio       TEXT NOT NULL,           -- the one recording the remark is in: JSON {file, t0} (a row stored earlier may hold the session's whole list)
      made_by     TEXT,                    -- the file's made_by block as given: JSON
      loaded_at   TEXT NOT NULL,
      state       TEXT NOT NULL,           -- proposed | accepted | edited | rejected
      review      TEXT,                    -- what the person did: JSON; NULL while proposed
      PRIMARY KEY (project_id, id)
    );
    CREATE TABLE IF NOT EXISTS proposal_files (   -- what a proposals file says once for its session, from its latest load
      project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      session     TEXT NOT NULL,
      created     TEXT,
      audio       TEXT NOT NULL,
      made_by     TEXT,
      left_out    TEXT,
      objects     TEXT,
      loaded_at   TEXT NOT NULL,
      PRIMARY KEY (project_id, session)
    );
    CREATE TABLE IF NOT EXISTS steps (   -- what happened to the room, in order (server/steps.js); a row is a step or a header
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      n           INTEGER,                 -- the step's number, from 1 for the project, no gaps; NULL on a header
      at          TEXT NOT NULL,           -- server clock, ISO
      t           REAL,                    -- page time in ms; of a change: when a page first drew it
      kind        TEXT, who TEXT, request TEXT,
      item        TEXT,                    -- the asset's id
      before      TEXT, after TEXT,        -- the asset's state: JSON
      undoes      INTEGER,                 -- on an undo: the step it took back
      taken       INTEGER,                 -- the undo that took this step back; NULL while it stands
      knew        TEXT, extra TEXT,        -- as sent: JSON
      session     TEXT, header TEXT,       -- on a header: the session it names, and the header as sent: JSON
      UNIQUE (project_id, n)
    );
    CREATE TABLE IF NOT EXISTS time_layers (   -- server/layers.js
      made        INTEGER PRIMARY KEY AUTOINCREMENT,   -- the order of making: a time can be the same for two
      id          TEXT NOT NULL UNIQUE,
      project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      name        TEXT NOT NULL,
      names       TEXT,                    -- by language: JSON {code: name}
      period      TEXT,                    -- as annotations.period
      sort        INTEGER NOT NULL,
      created_at  TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS time_layers_project ON time_layers(project_id, sort);
    CREATE TABLE IF NOT EXISTS perspectives (
      made        INTEGER PRIMARY KEY AUTOINCREMENT,   -- the order of making: a time can be the same for two
      id          TEXT NOT NULL UNIQUE,
      project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      name        TEXT NOT NULL,
      names       TEXT,
      description TEXT,
      sort        INTEGER NOT NULL,
      created_at  TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS perspectives_project ON perspectives(project_id, sort);
    CREATE TABLE IF NOT EXISTS past_ties (   -- which note an asset belonged to whose row is deleted; read only to leave its steps out of a reduced form, and never given out
      asset_id    TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      note_id     TEXT NOT NULL
    );
  `);
  // Deleted text is overwritten in the file, not only taken out of the tables. A setting of this connection: it writes nothing.
  // Its cost, on a database of 315 MB: 0.2 ms more for each stored transcript or erased note, nothing measurable for a new note or for events.
  db.exec('PRAGMA secure_delete = ON');
  // columns added after the first release
  const addCols = (table, defs) => {
    const have = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
    for (const [name, decl] of defs) if (!have.includes(name)) change(`ALTER TABLE ${table} ADD COLUMN ${name} ${decl}`);
  };
  addCols('annotations', [
    ['transcript_status', 'TEXT'], ['transcript_meta', 'TEXT'],
    ['parent_id', 'TEXT'],          // reply to another annotation in the same project
    ['period', 'TEXT'],             // temporal reference: JSON {from, to, label} or NULL = unspecified
    ['pose', 'TEXT'],               // author viewpoint over the clip: JSON [{t, p:[x,y,z], q:[x,y,z,w]}]
    ['pose_source', 'TEXT'],        // xr (headset pose) | desktop (mouse-steered camera)
    ['prompt', 'TEXT'],             // the question this clip answers (interview mode)
    ['mode', 'TEXT'],               // walk | interview
    ['language', 'TEXT'],           // language requested for transcription; detected language lives in transcript_meta
    ['links', 'TEXT'],              // attachments a reviewer linked to the clip: JSON [{kind, asset, url, title}]
    ['hands', 'TEXT'],              // hand joints over the clip (headset hand tracking): JSON {joints, rate, frames:[{t,l,r}]}
    ['cloud_consent', 'INTEGER NOT NULL DEFAULT 0'],   // the contributor agreed to cloud transcription, and the project allowed it when the clip was saved
    ['levels', 'TEXT'],             // loudness of the clip's voiced part: JSON {mean, peak, floor}; NULL when the client measured none
    ['near_objects', 'TEXT'],       // objects that came within 30 degrees of the head ray during the note: JSON [{objectId, angle, x, y, z, size}]
    ['anchor_original', 'TEXT'],    // the anchor the note was saved with, once the transcript's words moved it: JSON {x, y, z, objectId, by, size, background}
    ['anchor_by', 'TEXT'],          // how the anchor's object was chosen when not by the centre ray: cone (client) | words (server)
    ['object_size', 'REAL'],        // largest side of the anchor object's box, metres, as the client measured it
    ['object_background', 'INTEGER NOT NULL DEFAULT 0'],   // the anchor object spans more than half of the scene on two axes
    ['asset_id', 'TEXT'],           // the asset the anchor lies on: the note moves with it; NULL = on no asset, or saved before the column. Kept when the asset is removed
    ['time_layers', 'TEXT'],        // the time layers the note belongs to: JSON [id]; [] = always, NULL = nobody has said
    ['perspectives', 'TEXT'],       // the same for perspectives
    ['updated_at', 'TEXT'],         // when the note last changed; NULL = never, or not since the column
  ]);
  addCols('projects', [
    ['language', 'TEXT'],           // default transcription language for the project; NULL = detect
    ['script', 'TEXT'],             // interview script: JSON {questions:[{id, text, ...}]}
    ['cloud_fallback', 'INTEGER NOT NULL DEFAULT 0'],  // unclear local transcripts may go to the cloud backend, for clips that consented
    ['ui_language', 'TEXT'],        // language of the contributor strings in the page and headset panel: en | tr; NULL = en
    ['deleted_at', 'TEXT'],         // when the project was deleted: it counts as gone, and its rows go once its files are deleted (server/project-files.js)
  ]);
  addCols('chat', [['t0', 'REAL'], ['t1', 'REAL']]);   // where the voice of a spoken message began, and its last sound: page time, ms
  addCols('assets', [
    ['removed_at', 'TEXT'],         // when the asset was removed: it is kept, and shown nowhere, so that the removal can be taken back
    ['clearing_at', 'TEXT'],        // when it was deleted for good: it counts as gone, and the row goes once its files are deleted (server/models.js)
    ['on_thing', 'TEXT'], ['relation', 'TEXT'],   // what the asset goes with, and how, as the program that placed it says
    ['time_layers', 'TEXT'], ['perspectives', 'TEXT'],   // as on annotations
    ['note_id', 'TEXT'],            // the note that the asset belongs to; NULL = none
  ]);
  addCols('proposals', [
    ['rev', 'INTEGER NOT NULL DEFAULT 1'],       // goes up by one when a load replaces the remark and when a review is stored or reopened
    ['revealed', 'INTEGER NOT NULL DEFAULT 0'],  // 1 once a review was stored: the page then shows the proposal, so a blind remark is no longer blind
    ['blind_review', 'TEXT'],                    // the first review that was stored as blind: JSON; written once, never changed or cleared
    ['in_file', 'INTEGER NOT NULL DEFAULT 1'],   // 0 for a reviewed remark that the session's latest file no longer holds
  ]);
  change(`UPDATE proposals SET blind_review = review WHERE blind_review IS NULL AND json_extract(review, '$.shownFirst') = 'blind'`);   // reviews from before the column
  change(`CREATE INDEX IF NOT EXISTS annotations_parent ON annotations(project_id, parent_id)`);

  // every annotation read carries its reply count in one query
  const ANN = `SELECT a.*, (SELECT COUNT(*) FROM annotations r WHERE r.project_id = a.project_id AND r.parent_id = a.id) AS reply_count,
    (a.asset_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM assets s WHERE s.id = a.asset_id AND s.project_id = a.project_id AND s.removed_at IS NULL)) AS item_gone FROM annotations a`;
  // migrate single-model projects into the assets table
  for (const r of readOnly ? [] : db.prepare(`SELECT id, model_url, model_type, model_name, transform, created_at FROM projects WHERE model_url IS NOT NULL`).all()) {
    db.prepare(`INSERT INTO assets (id, project_id, url, type, name, transform, options, visible, sort, created_at) VALUES (?, ?, ?, ?, ?, ?, '{}', 1, 0, ?)`)
      .run(randomUUID().slice(0, 8), r.id, r.model_url, r.model_type, r.model_name, r.transform || '{}', r.created_at);
    db.prepare(`UPDATE projects SET model_url = NULL, model_type = NULL, model_name = NULL, transform = '{}' WHERE id = ?`).run(r.id);
  }

  const q = {
    listProjects: db.prepare(`
      SELECT p.*, (SELECT COUNT(*) FROM annotations a WHERE a.project_id = p.id) AS annotation_count
      FROM projects p WHERE p.deleted_at IS NULL ORDER BY updated_at DESC`),
    getProject: db.prepare(`SELECT * FROM projects WHERE id = ? AND deleted_at IS NULL`),
    insertProject: db.prepare(`INSERT INTO projects (id, name, transform, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`),
    updateProject: db.prepare(`UPDATE projects SET name = ?, transform = ?, language = ?, script = ?, cloud_fallback = ?, ui_language = ?, updated_at = ? WHERE id = ?`),
    setModel: db.prepare(`UPDATE projects SET model_url = ?, model_type = ?, model_name = ?, updated_at = ? WHERE id = ?`),
    markDeleted: db.prepare(`UPDATE projects SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL`),
    listDeleted: db.prepare(`SELECT id FROM projects WHERE deleted_at IS NOT NULL`),
    deleteProject: db.prepare(`DELETE FROM projects WHERE id = ? AND deleted_at IS NOT NULL`),
    projectSounds: db.prepare(`SELECT audio_url AS url FROM annotations WHERE project_id = ?1 UNION SELECT audio_url FROM chat WHERE project_id = ?1 AND audio_url IS NOT NULL`),
    liveSounds: db.prepare(`SELECT s.audio_url AS url FROM (SELECT project_id, audio_url FROM annotations UNION ALL SELECT project_id, audio_url FROM chat WHERE audio_url IS NOT NULL) s
      JOIN projects p ON p.id = s.project_id WHERE p.deleted_at IS NULL`),
    liveModelUrls: db.prepare(`SELECT a.url FROM assets a JOIN projects p ON p.id = a.project_id WHERE p.deleted_at IS NULL AND a.clearing_at IS NULL`),
    listAnnotations: db.prepare(`${ANN} WHERE a.project_id = ? ORDER BY a.created_at`),
    listNoteFacts: db.prepare(`SELECT id, author, created_at, consent, parent_id FROM annotations WHERE project_id = ? ORDER BY created_at`),
    listAllAnnotations: db.prepare(`${ANN} ORDER BY a.project_id, a.created_at`),
    getAnnotation: db.prepare(`${ANN} WHERE a.id = ? AND a.project_id = ?`),
    listChildren: db.prepare(`SELECT id FROM annotations WHERE parent_id = ? AND project_id = ?`),
    detachChildren: db.prepare(`UPDATE annotations SET parent_id = NULL, updated_at = ? WHERE parent_id = ? AND project_id = ?`),
    insertAnnotation: db.prepare(`
      INSERT INTO annotations (id, project_id, author, created_at, x, y, z, object_id, layer, audio_url, duration_ms, transcript, transcript_status, consent,
                               parent_id, period, pose, pose_source, prompt, mode, language, hands, cloud_consent, levels, near_objects,
                               anchor_by, object_size, object_background, asset_id, time_layers, perspectives)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    updateAnnotation: db.prepare(`UPDATE annotations SET layer = ?, period = ?, consent = ?, links = ?, language = ?, time_layers = ?, perspectives = ?, updated_at = ? WHERE id = ? AND project_id = ?`),
    setTranscript: db.prepare(`UPDATE annotations SET transcript = ?, transcript_status = ?, transcript_meta = ?, updated_at = ? WHERE id = ? AND project_id = ?`),
    moveAnchor: db.prepare(`UPDATE annotations SET x = ?, y = ?, z = ?, object_id = ?, anchor_by = 'words', object_size = ?, object_background = 0, asset_id = ?, anchor_original = ?, updated_at = ? WHERE id = ? AND project_id = ?`),
    restoreAnchor: db.prepare(`UPDATE annotations SET x = ?, y = ?, z = ?, object_id = ?, anchor_by = ?, object_size = ?, object_background = ?, asset_id = ?, anchor_original = NULL, updated_at = ? WHERE id = ? AND project_id = ?`),
    listOnAsset: db.prepare(`SELECT id FROM annotations WHERE project_id = ? AND asset_id = ?`),
    listNaming: db.prepare(`SELECT id, x, y, z, asset_id, anchor_original, near_objects FROM annotations WHERE project_id = ?1 AND (asset_id = ?2 OR instr(anchor_original, ?2) OR instr(near_objects, ?2))`),
    setPlaces: db.prepare(`UPDATE annotations SET x = ?, y = ?, z = ?, anchor_original = ?, near_objects = ?, updated_at = ? WHERE id = ? AND project_id = ?`),
    listByTranscriptStatus: db.prepare(`${ANN} WHERE a.transcript_status = ? ORDER BY a.created_at`),
    deleteAnnotation: db.prepare(`DELETE FROM annotations WHERE id = ? AND project_id = ?`),
    countAnnotations: db.prepare(`SELECT COUNT(*) AS n FROM annotations`),
    touchProject: db.prepare(`UPDATE projects SET updated_at = ? WHERE id = ?`),
    listAssets: db.prepare(`SELECT * FROM assets WHERE project_id = ? AND removed_at IS NULL ORDER BY sort, created_at`),
    getAsset: db.prepare(`SELECT * FROM assets WHERE id = ? AND project_id = ? AND removed_at IS NULL`),
    getKeptAsset: db.prepare(`SELECT * FROM assets WHERE id = ? AND project_id = ? AND clearing_at IS NULL`),
    setRemoved: db.prepare(`UPDATE assets SET removed_at = ? WHERE id = ? AND project_id = ?`),
    setRelation: db.prepare(`UPDATE assets SET on_thing = ?, relation = ? WHERE id = ? AND project_id = ?`),
    allAssets: db.prepare(`SELECT * FROM assets WHERE project_id = ?`),
    anyRemoved: db.prepare(`SELECT 1 AS yes FROM assets WHERE project_id = ? AND removed_at IS NOT NULL LIMIT 1`),
    removedBefore: db.prepare(`SELECT * FROM assets WHERE removed_at <= ? AND clearing_at IS NULL AND (?2 IS NULL OR project_id = ?2)`),
    markClearing: db.prepare(`UPDATE assets SET removed_at = COALESCE(removed_at, ?1), clearing_at = ?1 WHERE id = ?2 AND project_id = ?3`),
    listClearing: db.prepare(`SELECT * FROM assets WHERE clearing_at IS NOT NULL`),
    liveUrls: db.prepare(`SELECT url FROM assets WHERE project_id = ? AND removed_at IS NULL`),
    insertAsset: db.prepare(`INSERT INTO assets (id, project_id, url, type, name, transform, options, visible, sort, created_at, time_layers, perspectives, note_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    updateAsset: db.prepare(`UPDATE assets SET name = ?, transform = ?, options = ?, visible = ?, sort = ?, time_layers = ?, perspectives = ?, note_id = ? WHERE id = ? AND project_id = ?`),
    untie: db.prepare(`UPDATE assets SET note_id = NULL WHERE note_id = ? AND project_id = ?`),
    keepTie: db.prepare(`INSERT OR REPLACE INTO past_ties (asset_id, project_id, note_id) SELECT id, project_id, note_id FROM assets WHERE id = ? AND project_id = ? AND clearing_at IS NOT NULL AND note_id IS NOT NULL`),
    pastTies: db.prepare(`SELECT asset_id, note_id FROM past_ties WHERE project_id = ?`),
    forgetTies: db.prepare(`DELETE FROM past_ties WHERE note_id = ? AND project_id = ?`),
    deleteAsset: db.prepare(`DELETE FROM assets WHERE id = ? AND project_id = ? AND clearing_at IS NOT NULL`),
    countAssets: db.prepare(`SELECT COUNT(*) AS n FROM assets WHERE project_id = ?`),
    insertChat: db.prepare(`INSERT INTO chat (project_id, session, role, text, audio_url, status, created, t0, t1) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    getChat: db.prepare(`SELECT * FROM chat WHERE id = ?`),
    listChat: db.prepare(`SELECT * FROM chat WHERE project_id = ? AND id > ? ORDER BY id LIMIT ?`),
    setChatText: db.prepare(`UPDATE chat SET text = ?, status = ? WHERE id = ?`),
    setChatAudio: db.prepare(`UPDATE chat SET audio_url = ? WHERE id = ?`),
    insertEvent: db.prepare(`INSERT INTO events (project_id, session, t, at, received, kind, data) VALUES (?, ?, ?, ?, ?, ?, ?)`),
    listEvents: db.prepare(`SELECT * FROM events WHERE project_id = ? AND (? IS NULL OR session = ?) AND id > ? ORDER BY id LIMIT ?`),
    listSessions: db.prepare(`
      SELECT session, MIN(at) AS started, MAX(at) AS ended, COUNT(*) AS n,
             (SELECT data FROM events s WHERE s.project_id = e.project_id AND s.session = e.session AND s.kind = 'session:start' ORDER BY id LIMIT 1) AS start_data
      FROM events e WHERE project_id = ? GROUP BY session ORDER BY started DESC`),
    sessionStart: db.prepare(`SELECT at FROM events WHERE project_id = ? AND session = ? ORDER BY id LIMIT 1`),
    savedIn: db.prepare(`SELECT session FROM events WHERE project_id = ? AND kind = 'record:saved' AND json_extract(data, '$.id') = ? ORDER BY id LIMIT 1`),
    savedAndGone: db.prepare(`SELECT DISTINCT session, json_extract(data, '$.id') AS id FROM events WHERE project_id = ? AND kind = 'record:saved' AND json_type(data, '$.id') = 'text' AND NOT EXISTS (SELECT 1 FROM annotations a WHERE a.id = json_extract(events.data, '$.id'))`),
    listProposals: db.prepare(`SELECT * FROM proposals WHERE project_id = ? ORDER BY session, t0, t1, id`),
    getProposal: db.prepare(`SELECT * FROM proposals WHERE project_id = ? AND id = ?`),
    // the counter of a new remark starts at the time of day, so a remark removed and loaded again never repeats one a page still holds
    insertProposal: db.prepare(`INSERT INTO proposals (project_id, id, session, t0, t1, remark, audio, made_by, loaded_at, state, rev) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'proposed', ?)`),
    setInFile: db.prepare(`UPDATE proposals SET in_file = ? WHERE project_id = ? AND id = ?`),
    removeProposal: db.prepare(`DELETE FROM proposals WHERE project_id = ? AND id = ?`),
    replaceProposal: db.prepare(`UPDATE proposals SET rev = rev + 1, t0 = ?, t1 = ?, remark = ?, audio = ?, made_by = ?, loaded_at = ? WHERE project_id = ? AND id = ?`),
    setReview: db.prepare(`UPDATE proposals SET rev = rev + 1, state = ?, review = ?, revealed = MAX(revealed, ?), blind_review = COALESCE(blind_review, ?) WHERE project_id = ? AND id = ?`),
    listProposalFiles: db.prepare(`SELECT * FROM proposal_files WHERE project_id = ? ORDER BY session`),
    getProposalFile: db.prepare(`SELECT * FROM proposal_files WHERE project_id = ? AND session = ?`),
    putProposalFile: db.prepare(`INSERT OR REPLACE INTO proposal_files (project_id, session, created, audio, made_by, left_out, objects, loaded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`),
  };

  const now = () => new Date().toISOString();
  const assetRow = (r) => r && ({
    id: r.id, project: r.project_id, url: r.url, type: r.type, name: r.name,
    transform: JSON.parse(r.transform || '{}'), options: JSON.parse(r.options || '{}'),
    visible: !!r.visible, sort: r.sort, createdAt: r.created_at, on: r.on_thing, relation: r.relation, noteId: r.note_id,
    timeLayers: parsed(r.time_layers), perspectives: parsed(r.perspectives),
  });
  const projectRow = (r) => r && ({
    id: r.id, name: r.name,
    language: r.language || null, uiLanguage: r.ui_language || 'en', script: safeJson(r.script, null), cloudFallback: !!r.cloud_fallback,
    createdAt: r.created_at, updatedAt: r.updated_at,
    assets: q.listAssets.all(r.id).map(assetRow),
    timeLayers: api.timeLayers.list(r.id), perspectives: api.perspectives.list(r.id),
    ...(r.annotation_count !== undefined ? { annotationCount: Number(r.annotation_count) } : {}),
  });
  const annotationRow = (r) => r && ({
    id: r.id, project: r.project_id, author: r.author, createdAt: r.created_at, updatedAt: r.updated_at,
    anchor: {
      x: r.x, y: r.y, z: r.z, ...(r.object_id ? { objectId: r.object_id } : {}), ...(r.anchor_by ? { by: r.anchor_by } : {}),
      ...(r.object_size ? { size: r.object_size } : {}), ...(r.object_background ? { background: true } : {}), ...(r.asset_id ? { assetId: r.asset_id } : {}), ...(r.item_gone ? { itemGone: true } : {}), ...(r.anchor_original ? { original: safeJson(r.anchor_original) } : {}),
    },
    nearObjects: safeJson(r.near_objects, []),
    period: safeJson(r.period, null),
    parent: r.parent_id || null,
    replies: Number(r.reply_count || 0),
    mode: r.mode || 'walk', prompt: r.prompt || null, language: r.language || null,
    pose: safeJson(r.pose, []), poseSource: r.pose_source || null, hands: safeJson(r.hands, null), levels: safeJson(r.levels, null), links: safeJson(r.links, []),
    stage: r.layer, audioUrl: r.audio_url, durationMs: r.duration_ms, transcript: r.transcript, consent: !!r.consent, cloudConsent: !!r.cloud_consent,
    timeLayers: parsed(r.time_layers), perspectives: parsed(r.perspectives),
    transcription: { status: r.transcript_status || (r.transcript ? 'done' : 'none'), ...safeJson(r.transcript_meta) },
  });
  const proposalRow = (r) => r && ({
    ...JSON.parse(r.remark), id: r.id,
    project: r.project_id, session: r.session, audio: JSON.parse(r.audio), madeBy: safeJson(r.made_by, null), loadedAt: r.loaded_at,
    rev: r.rev, inFile: !!r.in_file, revealed: !!r.revealed, state: r.state, review: safeJson(r.review, null), blindReview: safeJson(r.blind_review, null),
  });
  function safeJson(t, empty = {}) { try { return t ? JSON.parse(t) : empty; } catch { return empty; } }

  /**
   * An asset goes from one transform to another: every stored point that lies on it goes along (shared/transform.js). That
   * is the note's anchor, the anchor it was saved with before the words moved it, and the near objects the words may still
   * move it to, each by the asset it lies on itself. Returns the ids of the notes that changed.
   */
  function carryNotes(projectId, assetId, from, to) {
    const ids = [];
    for (const r of q.listNaming.all(projectId, assetId)) {
      const on = (p) => (p?.assetId === assetId ? { ...p, ...carry(p, from, to) } : p);
      const at = r.asset_id === assetId ? carry(r, from, to) : r;
      const original = r.anchor_original && JSON.stringify(on(JSON.parse(r.anchor_original)));
      const near = r.near_objects && JSON.stringify(JSON.parse(r.near_objects).map(on));
      if (at.x === r.x && at.y === r.y && at.z === r.z && original === r.anchor_original && near === r.near_objects) continue;
      q.setPlaces.run(at.x, at.y, at.z, original, near, now(), r.id, projectId);
      ids.push(r.id);
    }
    return ids;
  }

  /** The list to store: the given one, or the stored one when none was given or the same groups are named. */
  const listFor = (given, stored) => (given === undefined || sameGroups(given, stored) ? stored : given);

  let inTx = false;
  /** Runs fn in one transaction. Called inside another, fn joins that one. */
  function tx(fn) {
    if (inTx) return fn();
    db.exec('BEGIN IMMEDIATE'); inTx = true;
    try { const r = fn(); db.exec('COMMIT'); return r; } catch (err) { db.exec('ROLLBACK'); throw err; } finally { inTx = false; }
  }

  const api = {
    projects: {
      list: () => q.listProjects.all().map(projectRow),
      get: (id) => projectRow(q.getProject.get(id)),
      create: ({ name, transform = {} }) => {
        const id = randomUUID().slice(0, 8);
        const t = now();
        q.insertProject.run(id, name, JSON.stringify(transform), t, t);
        return api.projects.get(id);
      },
      update: (id, { name, transform, language, script, cloudFallback, uiLanguage }) => {
        const cur = api.projects.get(id);
        if (!cur) return null;
        const row = q.getProject.get(id);
        q.updateProject.run(name ?? cur.name, JSON.stringify(transform ?? JSON.parse(row.transform || '{}')),
          language === undefined ? row.language : language, script === undefined ? row.script : (script ? JSON.stringify(script) : null),
          (cloudFallback === undefined ? !!row.cloud_fallback : cloudFallback) ? 1 : 0, uiLanguage === undefined ? row.ui_language : uiLanguage, now(), id);
        return api.projects.get(id);
      },
      /** Marks the project as deleted. It counts as gone; projectFiles.finish deletes its files and then calls forget. */
      markDeleted: (id) => q.markDeleted.run(now(), id).changes > 0,
      /** The ids of the projects that are marked, whose files are still to be deleted. */
      deleting: () => q.listDeleted.all().map((r) => r.id),
      /** Deletes the row of a marked project, and with it every row of every table that belongs to it. */
      forget: (id) => { q.deleteProject.run(id); },
      /**
       * Writes the log beside the database (`glossy.db-wal`) into it and empties the log, which else keeps deleted text.
       * Returns false when another program is reading just now. It does not wait for that one: the server would stand still.
       */
      emptyLog: () => {
        db.exec('PRAGMA busy_timeout = 0');
        try { return !db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy; } finally { db.exec('PRAGMA busy_timeout = 5000'); }
      },
      /** The addresses of the sounds of a project's notes and messages, also of a marked one. */
      sounds: (id) => q.projectSounds.all(id).map((r) => r.url),
      /** The same of all projects that are not marked. */
      liveSounds: () => q.liveSounds.all().map((r) => r.url),
      /** The addresses of the models of all projects that are not marked. */
      liveModelUrls: () => q.liveModelUrls.all().map((r) => r.url),
    },
    assets: {
      list: (projectId) => q.listAssets.all(projectId).map(assetRow),
      get: (projectId, id) => assetRow(q.getAsset.get(id, projectId)),
      create: (projectId, { url, type, name, transform = {}, options = {}, timeLayers = null, perspectives = null, noteId = null }) => {
        const id = randomUUID().slice(0, 8);
        const sort = q.countAssets.get(projectId).n;
        q.insertAsset.run(id, projectId, url, type, name, JSON.stringify(transform), JSON.stringify(options), 1, sort, now(), json(timeLayers), json(perspectives), noteId);
        q.touchProject.run(now(), projectId);
        return api.assets.get(projectId, id);
      },
      /** With a changed transform the notes on the asset move with it; the ids of the notes that changed are added to `moved`. */
      update: (projectId, id, patch, moved = []) => {
        const cur = api.assets.get(projectId, id);
        if (!cur) return null;
        tx(() => {
          if (patch.transform) moved.push(...carryNotes(projectId, id, cur.transform, patch.transform));
          q.updateAsset.run(patch.name ?? cur.name, JSON.stringify(patch.transform ?? cur.transform), JSON.stringify(patch.options ?? cur.options),
            (patch.visible ?? cur.visible) ? 1 : 0, patch.sort ?? cur.sort, json(listFor(patch.timeLayers, cur.timeLayers)), json(listFor(patch.perspectives, cur.perspectives)), patch.noteId === undefined ? cur.noteId : patch.noteId, id, projectId);
          q.touchProject.run(now(), projectId);
        });
        return api.assets.get(projectId, id);
      },
      /** The asset, also when it was removed and is kept. */
      getKept: (projectId, id) => assetRow(q.getKeptAsset.get(id, projectId)),
      relate: (projectId, id, { on, relation }) => { q.setRelation.run(on, relation, id, projectId); return api.assets.get(projectId, id); },
      /** Takes the asset out of every list and page. Its row and its file are kept, so that bringBack can undo it. */
      remove: (projectId, id) => { const row = api.assets.get(projectId, id); if (row) q.setRemoved.run(now(), id, projectId); return row; },
      bringBack: (projectId, id) => { q.setRemoved.run(null, id, projectId); },
      /** Marks the asset as deleted for good. It counts as gone; modelFiles.finish deletes its files and then calls forget. */
      purge: (projectId, id) => { q.markClearing.run(now(), id, projectId); },
      /** The assets of all projects that are marked, whose files are still to be deleted. */
      clearing: () => q.listClearing.all().map(assetRow),
      /** Deletes the row of a marked asset. The note it belonged to is remembered. */
      forget: (projectId, id) => tx(() => { q.keepTie.run(id, projectId); q.deleteAsset.run(id, projectId); }),
      /** [{ id, noteId }] of the assets whose rows are deleted. */
      pastTies: (projectId) => q.pastTies.all(projectId).map((r) => ({ id: r.asset_id, noteId: r.note_id })),
      liveUrls: (projectId) => q.liveUrls.all(projectId).map((r) => r.url),
      /** Every asset of a project, each with `removed`: whether it is out of the room, and `clearing`: whether for good. */
      all: (projectId) => q.allAssets.all(projectId).map((r) => ({ ...assetRow(r), removed: r.removed_at !== null, clearing: r.clearing_at !== null })),
      anyRemoved: (projectId) => !!q.anyRemoved.get(projectId),
      /** Marks as deleted for good what was removed at `at` or before, of one project or of all. Returns those assets. */
      clear: (at, projectId = null) => { const rows = q.removedBefore.all(at, projectId); for (const r of rows) q.markClearing.run(now(), r.id, r.project_id); return rows.map(assetRow); },
    },
    annotations: {
      list: (projectId) => q.listAnnotations.all(projectId).map(annotationRow),
      /** Who left each note, when, with what consent and in reply to what: without the transcripts and the recorded movements, which are large. */
      facts: (projectId) => q.listNoteFacts.all(projectId).map((r) => ({ id: r.id, author: r.author, createdAt: r.created_at, consent: !!r.consent, parent: r.parent_id || null })),
      listAll: () => q.listAllAnnotations.all().map(annotationRow),
      get: (projectId, id) => annotationRow(q.getAnnotation.get(id, projectId)),
      /** The ids of the notes on an asset, also after it was removed. */
      onAsset: (projectId, assetId) => q.listOnAsset.all(projectId, assetId).map((r) => r.id),
      create: (projectId, a) => {
        const id = a.id || randomUUID();
        const t = a.createdAt || now();
        q.insertAnnotation.run(id, projectId, a.author, t, a.x, a.y, a.z, a.objectId ?? null, a.stage || 'default',
          a.audioUrl, a.durationMs ?? null, a.transcript ?? null, a.transcriptStatus ?? (a.transcript ? 'done' : 'pending'), a.consent ? 1 : 0,
          a.parent ?? null, a.period ? JSON.stringify(a.period) : null, a.pose?.length ? JSON.stringify(a.pose) : null,
          a.pose?.length ? (a.poseSource || null) : null, a.prompt ?? null, a.mode ?? null, a.language ?? null, a.hands ? JSON.stringify(a.hands) : null, a.cloudConsent ? 1 : 0, a.levels ? JSON.stringify(a.levels) : null,
          a.nearObjects?.length ? JSON.stringify(a.nearObjects) : null, a.anchorBy ?? null, a.objectSize ?? null, a.objectBackground ? 1 : 0, a.assetId ?? null, json(a.timeLayers), json(a.perspectives));
        q.touchProject.run(t, projectId);
        return api.annotations.get(projectId, id);
      },
      /** patch: { stage?, period? (object or null), consent?, links? (array), language? (code or null), timeLayers?, perspectives? (list of ids or null) } */
      update: (projectId, id, patch) => {
        const cur = api.annotations.get(projectId, id);
        if (!cur) return null;
        const period = patch.period === undefined ? cur.period : patch.period;
        const links = patch.links === undefined ? cur.links : patch.links;
        const language = patch.language === undefined ? cur.language : patch.language;
        const next = {
          layer: patch.stage ?? cur.stage, period: period ? JSON.stringify(period) : null, consent: (patch.consent ?? cur.consent) ? 1 : 0, links: links?.length ? JSON.stringify(links) : null, language,
          time_layers: json(listFor(patch.timeLayers, cur.timeLayers)), perspectives: json(listFor(patch.perspectives, cur.perspectives)),
        };
        const row = q.getAnnotation.get(id, projectId), changed = Object.keys(next).some((k) => next[k] !== row[k]);
        q.updateAnnotation.run(...Object.values(next), changed ? now() : row.updated_at, id, projectId);
        q.touchProject.run(now(), projectId);
        return api.annotations.get(projectId, id);
      },
      /** status: pending | done | failed | skipped; meta holds words, model, backend, language, ms, or error */
      setTranscript: (projectId, id, { transcript, status, meta = {} }) => {
        q.setTranscript.run(transcript ?? null, status, JSON.stringify(meta), now(), id, projectId);
        return api.annotations.get(projectId, id);
      },
      /** Moves the note to `to` {x, y, z, objectId, size, assetId} and keeps the anchor it was saved with in `original`. Returns the record, or null when there is no such note. */
      moveAnchor: (projectId, id, to) => {
        const cur = api.annotations.get(projectId, id);
        if (!cur) return null;
        const { original, itemGone, ...was } = cur.anchor;                 // a note moved before keeps the anchor it was saved with
        const n = q.moveAnchor.run(to.x, to.y, to.z, to.objectId ?? null, to.size ?? null, to.assetId ?? null, JSON.stringify(original || was), now(), id, projectId).changes;
        return n ? api.annotations.get(projectId, id) : null;
      },
      /** Puts back the anchor the note was saved with, before the words moved it. Returns the record, or null when it was not moved. */
      restoreAnchor: (projectId, id) => {
        const cur = api.annotations.get(projectId, id);
        const o = cur?.anchor.original;
        if (!o) return null;
        q.restoreAnchor.run(o.x, o.y, o.z, o.objectId ?? null, o.by ?? null, o.size ?? null, o.background ? 1 : 0, o.assetId ?? null, now(), id, projectId);
        return api.annotations.get(projectId, id);
      },
      listByTranscriptStatus: (status) => q.listByTranscriptStatus.all(status).map(annotationRow),
      /** Removes the row; replies to it become roots. An asset that was tied to it loses the tie. Returns the removed record with `detached`: the ids of those replies, and `untied`: how many assets, also removed ones that are kept. */
      remove: (projectId, id) => tx(() => {
        const row = api.annotations.get(projectId, id);
        if (!row) return null;
        const detached = q.listChildren.all(id, projectId).map((c) => c.id);
        q.detachChildren.run(now(), id, projectId);
        q.deleteAnnotation.run(id, projectId);
        q.forgetTies.run(id, projectId);
        return { ...row, detached, untied: Number(q.untie.run(id, projectId).changes) };
      }),
    },
    // Session log: what the clients did, as events (shared/events in the README). Append-only; cascades with the project.
    /** Operator chat: text from the laptop, spoken messages from the headset (transcribed like clips). */
    chat: {
      add: (projectId, { session = null, role, text = '', audioUrl = null, status = 'done', t0 = null, t1 = null }) => {
        const r = q.insertChat.run(projectId, session, role, text, audioUrl, status, now(), t0, t1);
        return api.chat.get(r.lastInsertRowid);
      },
      get: (id) => { const r = q.getChat.get(id); return r ? { id: r.id, project: r.project_id, session: r.session, role: r.role, text: r.text, audioUrl: r.audio_url, status: r.status, created: r.created, t0: r.t0, t1: r.t1 } : null; },
      list: (projectId, { after = 0, limit = 100 } = {}) => q.listChat.all(projectId, after, limit).map((r) => api.chat.get(r.id)),
      setText: (id, { text, status }) => { q.setChatText.run(text, status, id); return api.chat.get(id); },
      /** The spoken form of an operator message (server/speech.js), as an /audio/ URL. */
      setAudio: (id, { audioUrl }) => { q.setChatAudio.run(audioUrl, id); return api.chat.get(id); },
    },
    events: {
      add: (projectId, session, events) => {
        const received = now();
        const tx = db.prepare('BEGIN'), end = db.prepare('COMMIT');
        tx.run();
        try { for (const e of events) q.insertEvent.run(projectId, session, e.t, e.at, received, e.kind, e.data === undefined ? null : JSON.stringify(e.data)); end.run(); }
        catch (err) { db.prepare('ROLLBACK').run(); throw err; }
        return events.length;
      },
      list: (projectId, { session = null, after = 0, limit = 20000 } = {}) => q.listEvents.all(projectId, session, session, after, limit).map((r) => ({ id: r.id, session: r.session, t: r.t, at: r.at, received: r.received, kind: r.kind, data: safeJson(r.data, null) })),
      /** The session whose page says that it saved this note; undefined when none does. */
      sessionOfNote: (projectId, id) => q.savedIn.get(projectId, id)?.session,
      /** The notes that a page says it saved and that no project holds any more: [{ project, session, id }]. */
      erasedNotes: (projectId) => q.savedAndGone.all(projectId).map((r) => ({ project: projectId, session: r.session, id: r.id })),
      /** `strict`: what the server says of a session stands over what the page sent under the same key. */
      sessions: (projectId, { strict = false } = {}) => q.listSessions.all(projectId).map((r) => {
        const own = { session: r.session, started: r.started, ended: r.ended, events: Number(r.n) };
        return { ...own, ...(safeJson(r.start_data, {}) || {}), ...(strict ? own : {}) };
      }),
    },
    // Proposals from the offline pipeline, each beside its review (server/proposals.js checks the file and makes the reviews).
    proposals: {
      /** Every proposal of the project in time order: sessions by when they began in the session log, remarks by the page clock. */
      list: (projectId, { session = null, state = null } = {}) => {
        const began = new Map();
        const start = (s) => { if (!began.has(s)) began.set(s, q.sessionStart.get(projectId, s)?.at || ''); return began.get(s); };
        return q.listProposals.all(projectId).filter((r) => (!session || r.session === session) && (!state || r.state === state)).map(proposalRow)
          .sort((a, b) => (start(a.session) < start(b.session) ? -1 : start(a.session) > start(b.session) ? 1 : 0));   // the sort is stable, so the query's order holds within a session
      },
      get: (projectId, id) => proposalRow(q.getProposal.get(projectId, id)),
      /** The objects of a session's latest file. */
      objects: (projectId, session) => safeJson(q.getProposalFile.get(projectId, session)?.objects, []),
      files: (projectId) => q.listProposalFiles.all(projectId).map((r) => ({ session: r.session, created: r.created, audio: JSON.parse(r.audio), madeBy: safeJson(r.made_by, null), leftOut: safeJson(r.left_out, []), objects: safeJson(r.objects, []), loadedAt: r.loaded_at })),
      /**
       * Stores a checked proposals file as its session's set of remarks. A remark already here is replaced while it is
       * still `proposed` and left alone once it is reviewed. One that the file does not hold is removed while it is
       * `proposed`; a reviewed one stays, marked as no longer in the file. One with a kept blind answer counts as reviewed,
       * also after it was reopened. An id that another session of the project
       * uses stops the load, and nothing is stored.
       * Returns { added, replaced, kept, removed, strays }, each a list of ids, or { taken: { id, session } }.
       */
      load: (projectId, file) => {
        const t = now(), out = { added: [], replaced: [], kept: [], removed: [], strays: [] }, held = new Set(file.remarks.map((r) => r.id));
        const json = (v) => (v === undefined || v === null ? null : JSON.stringify(v));
        const audio = audioOf(file.audio), madeBy = json(file.made_by);
        db.exec('BEGIN');
        try {
          for (const r of file.remarks) {
            const cur = q.getProposal.get(projectId, r.id), part = JSON.stringify(partOf(audio, r.t0));   // a session's whole list of recordings is stored once, below
            if (cur && cur.session !== file.session) { db.exec('ROLLBACK'); return { taken: { id: r.id, session: cur.session } }; }
            if (!cur) { q.insertProposal.run(projectId, r.id, file.session, r.t0, r.t1, JSON.stringify(r), part, madeBy, t, Date.now()); out.added.push(r.id); }
            else if (cur.state === 'proposed' && !cur.blind_review) { q.replaceProposal.run(r.t0, r.t1, JSON.stringify(r), part, madeBy, t, projectId, r.id); out.replaced.push(r.id); }
            else out.kept.push(r.id);
            if (cur) q.setInFile.run(1, projectId, r.id);
          }
          for (const r of q.listProposals.all(projectId)) {
            if (r.session !== file.session || held.has(r.id)) continue;
            if (r.state === 'proposed' && !r.blind_review) { q.removeProposal.run(projectId, r.id); out.removed.push(r.id); }
            else { q.setInFile.run(0, projectId, r.id); out.strays.push(r.id); }
          }
          q.putProposalFile.run(projectId, file.session, typeof file.created === 'string' ? file.created.slice(0, 40) : null, JSON.stringify(audio), madeBy, json(file.left_out), json(file.objects), t);
          q.touchProject.run(t, projectId);
          db.exec('COMMIT');
        } catch (err) { db.exec('ROLLBACK'); throw err; }
        return out;
      },
      /** Stores what a person did: `review` is null when the proposal goes back to `proposed`. */
      setReview: (projectId, id, { state, review }) => {
        q.setReview.run(state, review ? JSON.stringify(review) : null, review ? 1 : 0, review?.shownFirst === 'blind' ? JSON.stringify(review) : null, projectId, id);
        q.touchProject.run(now(), projectId);
        return api.proposals.get(projectId, id);
      },
    },
    /** One-time import of the pre-SQLite JSON store into a project. */
    importLegacyJson(file, projectName = 'default') {
      if (!fs.existsSync(file) || q.countAnnotations.get().n > 0) return 0;
      let rows;
      try { rows = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return 0; }
      if (!Array.isArray(rows) || rows.length === 0) return 0;
      const project = api.projects.list().find((p) => p.name === projectName) || api.projects.create({ name: projectName });
      for (const r of rows) {
        api.annotations.create(project.id, {
          id: r.id, author: r.author, createdAt: r.createdAt,
          x: r.anchor?.x, y: r.anchor?.y, z: r.anchor?.z, objectId: r.anchor?.objectId,
          stage: r.layer || r.timeLayer || 'default', audioUrl: r.audioUrl, durationMs: r.durationMs,
          transcript: r.transcript, consent: r.consent !== false,
        });
      }
      fs.renameSync(file, file + '.imported');
      return rows.length;
    },
    close: () => db.close(),
  };
  const touch = (projectId) => q.touchProject.run(now(), projectId);
  api.timeLayers = createGroups({ db, tx, touch, table: 'time_layers', word: 'time layer', field: 'timeLayers', own: { key: 'period', column: 'period', read: parsed, write: json } });
  api.perspectives = createGroups({ db, tx, touch, table: 'perspectives', word: 'perspective', field: 'perspectives', own: { key: 'description', column: 'description', read: (t) => t, write: (v) => v ?? null } });
  api.steps = createSteps({ db, tx, assets: api.assets, groups: { timeLayers: api.timeLayers, perspectives: api.perspectives }, notesOn: api.annotations.onAsset, now });
  return api;
}
