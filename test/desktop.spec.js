// Desktop path: render, walk with collision, record an annotation through the
// fake microphone, play it back, delete it, and confirm persistence over the API.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { API, openProject, prepareRecording, lockPointer, camera, markerCount, status, holdKey, aimCamera, recordWithMouse, exportProject, listAnnotations, aimAtMarker } from './helpers.js';
import { STRINGS } from '../shared/strings.js';

test('renders the default room with a working WebGL context', async ({ page, request }) => {
  await openProject(page, request, 'render');
  const info = await page.evaluate(() => {
    const g = window.__glossy, gl = g.renderer.getContext();
    return { renderer: gl.getParameter(gl.RENDERER), room: g.room.visible, calls: g.renderer.info.render.calls, tris: g.renderer.info.render.triangles };
  });
  expect(info.room).toBe(true);
  expect(info.calls).toBeGreaterThan(0);
  expect(info.tris).toBeGreaterThan(0);
  const shot = await page.screenshot({ path: 'test-results/default-room.png' });
  expect(shot.length).toBeGreaterThan(10_000);          // not a blank frame
});

test('walks forward and is stopped by a wall of the default room', async ({ page, request }) => {
  await openProject(page, request, 'walk');
  await lockPointer(page);
  await expect(page.locator('#crosshair')).toBeVisible();
  // face -Z (toward the table) so W walks into the far wall at z = -3
  await page.evaluate(() => { const c = window.__glossy.camera; c.position.set(0, 1.6, 2); c.lookAt(0, 1.6, -10); });
  const start = await camera(page);
  await holdKey(page, 'KeyW', 2500);                    // 1.8 m/s * 2.5 s = 4.5 m requested; wall is 5 m away minus body radius
  const mid = await camera(page);
  expect(mid[2]).toBeLessThan(start[2] - 2);            // actually moved
  expect(mid[1]).toBeCloseTo(1.6, 1);                   // eye height held by floor following
  await holdKey(page, 'KeyW', 3000);                    // keep pushing: must stop at the wall, not pass through
  const end = await camera(page);
  expect(end[2]).toBeGreaterThan(-3 + 0.3);             // BODY_RADIUS keeps us inside
  expect(end[2]).toBeLessThan(-2.2);
  await page.screenshot({ path: 'test-results/walk-at-wall.png' });
});

test('records, saves, plays back, and deletes an annotation', async ({ page, request }) => {
  const project = await openProject(page, request, 'annotate');
  await prepareRecording(page, 'Tester');
  await lockPointer(page);
  await aimCamera(page, [0.4, 1.6, 0.6], [0.4, 0.79, -1.2]);   // at the table top, beside the pot
  const aim = await page.evaluate(() => { const a = window.__glossy.aimPoint(window.__glossy.camera); return { p: a.point.toArray(), id: a.objectId }; });
  expect(aim.id).toBe('table');

  await recordWithMouse(page, 2600);                   // long enough to catch a full sentence from the looping fake mic
  expect(await markerCount(page)).toBe(1);

  const list = await (await request.get(`${API}/api/projects/${project.id}/annotations`)).json();
  expect(list).toHaveLength(1);
  const a = list[0];
  expect(a.author).toBe('Tester');
  expect(a.anchor.objectId).toBe('table');
  expect(a.durationMs).toBeGreaterThanOrEqual(2400);
  expect(a.consent).toBe(true);
  expect(a.mode).toBe('walk');
  expect(a.parent).toBeNull();
  expect(a.period).toBeNull();
  // the author's head pose was sampled over the clip, starting where the camera stood
  expect(a.pose.length).toBeGreaterThanOrEqual(20);          // 10 Hz over 2.6 s, plus the first and last samples
  expect(a.pose[0].t).toBe(0);
  expect(a.pose.at(-1).t).toBeGreaterThanOrEqual(2400);
  expect(a.pose[0].p[0]).toBeCloseTo(0.4, 1);
  expect(a.pose[0].p[1]).toBeCloseTo(1.6, 1);
  expect(a.pose[0].q).toHaveLength(4);
  expect(a.poseSource).toBe('desktop');
  // the mark was placed at release, before the clip was encoded or uploaded
  const placement = await page.evaluate(() => window.__glossy.lastPlacementMs);
  console.log('placement latency ms', placement);
  expect(placement).toBeLessThan(100);
  expect(await page.evaluate(() => window.__glossy.pending)).toBe(0);   // provisional marker replaced by the saved one
  const audio = await request.get(`${API}${a.audioUrl}`);
  expect(audio.ok()).toBeTruthy();
  expect((await audio.body()).length).toBeGreaterThan(2000);     // ~1.2 s of opus from the fake mic, not an empty container
  expect(fs.existsSync(`.test-data/audio/${a.id}.webm`)).toBe(true);

  // transcription runs off the request path and arrives over the socket
  expect(a.transcription.status).toBe('pending');
  await expect.poll(async () => (await (await request.get(`${API}/api/projects/${project.id}/annotations`)).json())[0].transcription.status, { timeout: 120_000 }).toBe('done');
  const done = (await (await request.get(`${API}/api/projects/${project.id}/annotations`)).json())[0];
  expect(done.transcription.backend).toBe('local');
  expect(Array.isArray(done.transcription.words)).toBe(true);
  if (process.env.GLOSSY_TEST_SPEECH) {
    expect(done.transcript).toMatch(/lamp|table|broken/i);
    expect(done.transcription.words.length).toBeGreaterThan(2);
    expect(done.transcription.words[0].s).toBeGreaterThanOrEqual(0);
    await expect(page.locator('#annList li .text')).toHaveText(/lamp|table|broken/i);
  } else {
    await expect(page.locator('#annList li .text')).not.toHaveText(/transcribing/);
  }

  // hover feedback + Space plays
  await page.evaluate(() => { const g = window.__glossy; g.camera.lookAt([...g.markers.values()][0].mesh.position); g.camera.updateMatrixWorld(true); });
  await expect.poll(() => page.evaluate(() => window.__glossy.aimMarker(window.__glossy.camera))).toBe(a.id);
  await expect(page.locator('#crosshair')).toHaveClass(/hover/);
  await page.keyboard.press('Space');
  await expect.poll(() => page.evaluate(() => window.__glossy.playingId), { timeout: 10_000 }).toBe(a.id);
  await expect(page.locator('#annList li.playing')).toHaveCount(1);
  await page.screenshot({ path: 'test-results/annotation-playing.png' });
  // a desktop pose is where the mouse pointed, not a gaze: no viewpoint is drawn, and the log says so
  expect(await page.evaluate(() => window.__glossy.viewpoint.visible)).toBe(false);
  await page.evaluate(() => window.__glossy.log.flush());
  let playStart;
  await expect.poll(async () => (playStart = (await (await request.get(`${API}/api/projects/${project.id}/events`)).json()).find((e) => e.kind === 'play:start')?.data), { timeout: 10_000 }).toBeTruthy();
  expect(playStart.viewpoint).toBe(false);

  // the export carries attribution, timestamp, spatial anchor and temporal reference on every contribution
  const exp = await exportProject(request, project.id);
  expect(exp.schema).toBe('glossy-xr/project/0.5');
  expect(exp.contributions).toHaveLength(1);
  const c = exp.contributions[0];
  expect(c).toMatchObject({ id: a.id, attribution: 'Tester', timestamp: a.createdAt, stage: 'default', anchor: a.anchor, period: null, mode: 'walk', parent: null });
  expect(c.words.length).toBe(done.transcription.words.length);
  expect(c.pose.length).toBe(a.pose.length);
  // the same contribution as an EDM record: provided CHO, audio web resource, aggregation
  const edmRes = await request.get(`${API}/api/projects/${project.id}/export?format=edm`);
  expect(edmRes.headers()['content-type']).toContain('application/ld+json');
  const edm = await edmRes.json();
  expect(edm['@context'].edm).toBe('http://www.europeana.eu/schemas/edm/');
  const choId = `${API}/api/projects/${project.id}/annotations/${a.id}`;
  const cho = edm['@graph'].find((n) => n['@id'] === choId);
  expect(cho).toMatchObject({ '@type': 'edm:ProvidedCHO', 'dc:creator': 'Tester', 'dcterms:created': a.createdAt, 'edm:type': 'SOUND', 'dcterms:isPartOf': `${API}/api/projects/${project.id}` });
  expect(cho['glossy:anchor']).toMatchObject({ x: a.anchor.x, y: a.anchor.y, z: a.anchor.z });
  expect(cho['dc:description']['@value']).toBe(done.transcript);
  const agg = edm['@graph'].find((n) => n['edm:aggregatedCHO'] === choId);
  expect(agg).toMatchObject({ '@type': 'ore:Aggregation', 'edm:ugc': 'true', 'edm:isShownBy': `${API}${a.audioUrl}`, 'edm:rights': 'http://creativecommons.org/licenses/by/4.0/' });
  const web = edm['@graph'].find((n) => n['@id'] === `${API}${a.audioUrl}`);
  expect(web).toMatchObject({ '@type': 'edm:WebResource', 'dc:format': 'audio/webm' });
  expect(web['dcterms:provenance']).toContain('Transcribed by');
  const place = edm['@graph'].find((n) => n['@id'] === `${API}/api/projects/${project.id}`);
  expect(place['dcterms:hasPart']).toEqual([choId]);

  // Delete twice removes it everywhere: row, audio file, export
  await page.keyboard.press('Delete');
  await expect.poll(() => status(page)).toMatch(/press Delete again/);
  await page.keyboard.press('Delete');
  await expect.poll(() => markerCount(page)).toBe(0);
  const after = await (await request.get(`${API}/api/projects/${project.id}/annotations`)).json();
  expect(after).toHaveLength(0);
  expect(fs.existsSync(`.test-data/audio/${a.id}.webm`)).toBe(false);
  expect((await exportProject(request, project.id)).contributions).toHaveLength(0);
});

test('a reply is a clip anchored to another clip', async ({ page, request, browser }) => {
  const project = await openProject(page, request, 'reply');
  const other = await browser.newPage();                    // a second client watches the counts
  await other.goto(`/?project=${project.id}`);
  await other.waitForFunction((id) => window.__glossy?.project?.id === id, project.id);
  await prepareRecording(page, 'Author');
  await lockPointer(page);
  await aimCamera(page, [0.4, 1.6, 0.6], [0.4, 0.79, -1.2]);
  await recordWithMouse(page, 700);
  const [first] = await listAnnotations(request, project.id);
  // hold R while aiming at the marker: records a reply instead of playing or placing
  await page.fill('#author', 'Visitor'); await page.locator('#author').dispatchEvent('change');
  await page.locator('#author').blur();                     // keys typed into the HUD never reach the scene
  await page.mouse.move(640, 400);
  await aimAtMarker(page, first.id);
  await page.keyboard.down('KeyR');
  await expect.poll(() => status(page), { timeout: 10_000 }).toMatch(/recording a reply/);
  await page.waitForTimeout(700);
  await page.keyboard.up('KeyR');
  await expect.poll(() => markerCount(page), { timeout: 10_000 }).toBe(2);
  const list = await listAnnotations(request, project.id);
  const reply = list.find((r) => r.id !== first.id);
  expect(reply.parent).toBe(first.id);
  expect(reply.author).toBe('Visitor');
  expect(reply.anchor).toEqual(first.anchor);                // a reply shares its parent's anchor
  expect(list.find((r) => r.id === first.id).replies).toBe(1);
  await expect(page.locator('#annList li.reply')).toHaveCount(1);
  await expect(page.locator('#annList .badge')).toHaveText(/1/);
  await expect(other.locator('#annList .badge')).toHaveText(/1/);           // the count reached the other client too
  await expect(other.locator('#annList li.reply')).toHaveCount(1);
  // a reply whose parent is gone is kept, as a note of its own
  const clip = { audio: { name: 'c.webm', mimeType: 'audio/webm', buffer: Buffer.from('x') }, x: '0', y: '0', z: '0', author: 'x', consent: 'true' };
  const orphan = await request.post(`${API}/api/projects/${project.id}/annotations`, { multipart: { ...clip, parent: 'nope' } });
  expect(orphan.status()).toBe(201);
  const alone = await orphan.json();
  expect(alone.parent).toBeNull();
  expect((await request.delete(`${API}/api/projects/${project.id}/annotations/${alone.id}`)).status()).toBe(204);
  // a reply to a reply attaches to the original: one level deep
  const nested = await (await request.post(`${API}/api/projects/${project.id}/annotations`, { multipart: { ...clip, parent: reply.id } })).json();
  expect(nested.parent).toBe(first.id);
  await expect(page.locator('#annList .badge')).toHaveText(/2/);
  await expect(page.locator('#annList li.reply')).toHaveCount(2);
  // deleting a reply moves the count down everywhere
  expect((await request.delete(`${API}/api/projects/${project.id}/annotations/${nested.id}`)).status()).toBe(204);
  await expect(page.locator('#annList .badge')).toHaveText(/1/);
  await expect(other.locator('#annList .badge')).toHaveText(/1/);
  // a malformed pose costs the note its pose and not the recording; a region-tagged project language is refused
  const unposed = await (await request.post(`${API}/api/projects/${project.id}/annotations`, { multipart: { ...clip, pose: '[{"t":0,"p":[1,2],"q":[0,0,0,1]}]' } })).json();
  expect(unposed.pose).toEqual([]);
  expect((await request.delete(`${API}/api/projects/${project.id}/annotations/${unposed.id}`)).status()).toBe(204);
  expect((await request.patch(`${API}/api/projects/${project.id}`, { data: { language: 'tr-TR' } })).status()).toBe(400);
  // erasing the parent keeps the reply, detached as a root at its own anchor
  expect((await request.delete(`${API}/api/projects/${project.id}/annotations/${first.id}`)).status()).toBe(204);
  await expect.poll(() => markerCount(page)).toBe(1);
  const [left] = await listAnnotations(request, project.id);
  expect(left.id).toBe(reply.id);
  expect(left.parent).toBeNull();
  await expect.poll(() => page.evaluate(() => { const m = [...window.__glossy.markers.values()][0]; return [m.record.parent, m.mesh.userData.reply, m.mesh.position.y]; })).toEqual([null, false, first.anchor.y]);
  await expect(page.locator('#annList li.reply')).toHaveCount(0);
  await expect(other.locator('#annList li.reply')).toHaveCount(0);
  // a stage change from the API, under the field's older name, recolours the marker on an open client
  await request.patch(`${API}/api/projects/${project.id}/annotations/${reply.id}`, { data: { layer: 'final' } });
  await expect.poll(() => page.evaluate(() => [...window.__glossy.markers.values()][0].record.stage)).toBe('final');
  await other.close();
});

// The recorder's stop event comes a little after the release. R held through that gap begins its reply when the stop is done.
test('R held while the note before is still stopping begins its reply after that; let go before, it begins nothing', async ({ page, request }) => {
  await page.addInitScript(() => {                             // the stop event comes 400 ms late
    const d = Object.getOwnPropertyDescriptor(MediaRecorder.prototype, 'onstop');
    Object.defineProperty(MediaRecorder.prototype, 'onstop', { ...d, set(f) { d.set.call(this, f && ((e) => setTimeout(() => f.call(this, e), 400))); } });
  });
  const project = await openProject(page, request, 'reply-in-gap');
  try {
    await prepareRecording(page);
    await lockPointer(page);
    await aimCamera(page, [0.4, 1.6, 0.6], [0.4, 0.79, -1.2]);
    await recordWithMouse(page, 700);
    const [first] = await listAnnotations(request, project.id);
    await aimAtMarker(page, first.id);
    const count = async () => (await listAnnotations(request, project.id)).length, recording = () => page.evaluate(() => window.__glossy.recorder.isRecording);
    const reply = async () => { await page.keyboard.down('KeyR'); await expect.poll(recording, { timeout: 10_000 }).toBe(true); await page.waitForTimeout(700); };
    await reply();
    await page.keyboard.up('KeyR');
    await page.keyboard.down('KeyR');                          // in the gap, and held
    await expect.poll(count, { timeout: 10_000 }).toBe(2);
    await expect.poll(recording).toBe(true);
    await page.waitForTimeout(700);
    await page.keyboard.up('KeyR');
    await page.keyboard.down('KeyR'); await page.keyboard.up('KeyR');   // in the gap, and let go
    await expect.poll(count, { timeout: 10_000 }).toBe(3);
    await page.waitForTimeout(1000);
    expect(await recording()).toBe(false);
    expect(await count()).toBe(3);
    expect((await listAnnotations(request, project.id)).filter((n) => n.parent === first.id)).toHaveLength(2);
  } finally {
    await page.goto('about:blank');
    await request.delete(`${API}/api/projects/${project.id}`);
  }
});

// A press that waits for the recorder is forgotten when its release may go unheard by the canvas.
for (const [says, how] of [['the mouse button is let go over the side panel', 'mouseup'], ['the window loses the focus', 'blur']]) test(`${says} while a press waits for the recorder: it begins no note`, async ({ page, request }) => {
  await page.addInitScript(() => {                             // the recorder's stop event comes 1.5 s late
    const d = Object.getOwnPropertyDescriptor(MediaRecorder.prototype, 'onstop');
    Object.defineProperty(MediaRecorder.prototype, 'onstop', { ...d, set(f) { d.set.call(this, f && ((e) => setTimeout(() => f.call(this, e), 1500))); } });
  });
  const project = await openProject(page, request, `press-in-gap-${how}`);
  try {
    await prepareRecording(page);
    await lockPointer(page);
    const recording = () => page.evaluate(() => window.__glossy.recorder.isRecording), count = async () => (await listAnnotations(request, project.id)).length;
    const box = await page.locator('#author').boundingBox();
    await page.mouse.move(640, 400);
    await page.mouse.down();
    await expect.poll(recording, { timeout: 10_000 }).toBe(true);
    await page.waitForTimeout(800);
    await page.mouse.up();
    await page.mouse.down();                                   // in the gap, and held
    if (how === 'mouseup') { await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.up(); }
    else await page.evaluate(() => window.dispatchEvent(new Event('blur')));   // headless Chromium never takes the focus away by itself
    expect(await page.evaluate(() => window.__glossy.recorder.stopping)).toBe(true);   // it did happen in the gap
    await expect.poll(count, { timeout: 10_000 }).toBe(1);
    await page.waitForTimeout(1500);
    expect(await recording()).toBe(false);
    expect(await count()).toBe(1);
    await page.evaluate(() => window.__glossy.log.flush());
    const ev = await (await request.get(`${API}/api/projects/${project.id}/events`)).json();
    expect(ev.filter((e) => e.kind === 'record:blocked').map((e) => [e.data.reason, e.data.held])).toEqual([['still stopping', true]]);
    expect(ev.filter((e) => e.kind === 'record:late-start')).toHaveLength(0);
  } finally {
    await page.goto('about:blank');
    await request.delete(`${API}/api/projects/${project.id}`);
  }
});

test('the server refuses a clip without consent and stores nothing', async ({ request }) => {
  const project = await (await request.post(`${API}/api/projects`, { data: { name: 'no-consent' } })).json();
  const clip = { audio: { name: 'c.webm', mimeType: 'audio/webm', buffer: Buffer.from('x') }, x: '0', y: '0', z: '0', author: 'x' };
  const audioFiles = () => fs.readdirSync('.test-data/audio').length;   // shared by the whole run: count, not emptiness
  const before = audioFiles();
  for (const multipart of [clip, { ...clip, consent: 'false' }]) {
    const res = await request.post(`${API}/api/projects/${project.id}/annotations`, { multipart });
    expect(res.status()).toBe(400);
    expect((await res.json()).error).toMatch(/consent/);
  }
  expect(await listAnnotations(request, project.id)).toHaveLength(0);
  expect(audioFiles()).toBe(before);                                   // the uploaded file is deleted before the 400
  // the same request with consent is accepted
  expect((await request.post(`${API}/api/projects/${project.id}/annotations`, { multipart: { ...clip, consent: 'true' } })).status()).toBe(201);
  expect(await listAnnotations(request, project.id)).toHaveLength(1);
});

test('interview mode records each clip as the answer to the current question', async ({ page, request }) => {
  const project = await openProject(page, request, 'interview');
  const script = { questions: [{ id: 'eat', text: 'Where did the family eat in summer?' }, { text: 'What was kept in the cool room?' }] };
  const patched = await (await request.patch(`${API}/api/projects/${project.id}`, { data: { script, language: 'en' } })).json();
  expect(patched.script.questions.map((q) => q.id)).toEqual(['eat', 'q2']);
  expect(patched.language).toBe('en');
  await expect.poll(() => page.evaluate(() => window.__glossy.project.script?.questions?.length)).toBe(2);   // project:updated reached the page
  await expect(page.locator('#language')).toHaveValue('en');
  await page.check('#interview');
  await expect(page.locator('#question')).toHaveText(/1\/2 · Where did the family eat/);
  await prepareRecording(page, 'Guest');
  await lockPointer(page);
  await aimCamera(page, [0, 1.6, 0.6], [-2, 0.4, 0.5]);              // the chest
  await recordWithMouse(page, 700);
  await expect(page.locator('#question')).toHaveText(/2\/2 · What was kept/);
  await aimCamera(page, [0.4, 1.6, 0.6], [0.4, 0.79, -1.2]);          // the table: a fresh spot, not the marker just made
  await recordWithMouse(page, 700);
  await expect(page.locator('#question')).toHaveText(/all questions answered/);
  const list = await listAnnotations(request, project.id);
  expect(list.map((r) => [r.mode, r.prompt])).toEqual([
    ['interview', 'Where did the family eat in summer?'],
    ['interview', 'What was kept in the cool room?'],
  ]);
  await expect(page.locator('#annList .prompt')).toHaveCount(2);
  // the per-project language reaches the transcriber
  await expect.poll(async () => (await listAnnotations(request, project.id))[0].transcription.status, { timeout: 120_000 }).toBe('done');
  const done = (await listAnnotations(request, project.id))[0];
  expect(done.transcription.language).toBe('en');
  expect(done.transcription.detected).toBe(false);
  // off again: the next clip is a plain walk-mode clip
  await page.uncheck('#interview');
  await aimCamera(page, [0, 1.6, 0.6], [0, 1.4, -2.9]);               // the far wall
  await recordWithMouse(page, 600);
  expect((await listAnnotations(request, project.id)).at(-1).mode).toBe('walk');
});

test('a reviewer can set the temporal reference after the fact', async ({ page, request }) => {
  const project = await openProject(page, request, 'period');
  await prepareRecording(page);
  await lockPointer(page);
  await recordWithMouse(page, 600);
  const [a] = await listAnnotations(request, project.id);
  const res = await request.patch(`${API}/api/projects/${project.id}/annotations/${a.id}`, { data: { period: { from: '1950', to: '1965', label: 'harvest years' } } });
  expect(res.ok()).toBeTruthy();
  expect((await res.json()).period).toEqual({ from: '1950', to: '1965', label: 'harvest years' });
  await expect(page.locator('#annList .period')).toHaveText('harvest years');     // annotation:updated reached the page
  expect((await exportProject(request, project.id)).contributions[0].period).toEqual({ from: '1950', to: '1965', label: 'harvest years' });
  const cleared = await request.patch(`${API}/api/projects/${project.id}/annotations/${a.id}`, { data: { period: null } });
  expect((await cleared.json()).period).toBeNull();
  const bad = await request.patch(`${API}/api/projects/${project.id}/annotations/${a.id}`, { data: { period: 'not an object' } });
  expect(bad.status()).toBe(400);
});

test('re-transcribe endpoint and deleting while a job is queued', async ({ page, request }) => {
  const project = await openProject(page, request, 'retranscribe');
  await prepareRecording(page);
  await lockPointer(page);
  await recordWithMouse(page, 800);
  const [a] = await (await request.get(`${API}/api/projects/${project.id}/annotations`)).json();
  await expect.poll(async () => (await (await request.get(`${API}/api/projects/${project.id}/annotations`)).json())[0].transcription.status, { timeout: 120_000 }).toBe('done');
  const re = await request.post(`${API}/api/projects/${project.id}/annotations/${a.id}/transcribe`);
  expect(re.status()).toBe(202);
  expect((await re.json()).transcription.status).toBe('pending');
  // the old text stays on screen while the job re-runs (it takes well under a second), then the fresh result lands
  await expect.poll(async () => (await (await request.get(`${API}/api/projects/${project.id}/annotations`)).json())[0].transcription.status, { timeout: 120_000 }).toBe('done');
  if (process.env.GLOSSY_TEST_SPEECH) await expect(page.locator('#annList li .text')).toHaveText(/lamp|table|broken/i);
  // queue another and delete it before the job finishes: no crash, no resurrected row
  await aimCamera(page, [0, 1.6, 0.6], [-2, 0.4, 0.5]);   // look at the chest, away from the marker we just made (a click on it would play, not record)
  await recordWithMouse(page, 600);
  const list = await (await request.get(`${API}/api/projects/${project.id}/annotations`)).json();
  const fresh = list.find((r) => r.id !== a.id);
  expect((await request.delete(`${API}/api/projects/${project.id}/annotations/${fresh.id}`)).status()).toBe(204);
  await page.waitForTimeout(3000);
  const after = await (await request.get(`${API}/api/projects/${project.id}/annotations`)).json();
  expect(after.map((r) => r.id)).toEqual([a.id]);
  expect((await (await request.get(`${API}/api/health`)).json()).transcription.backend).toBe('local');
});

test('a click released before the microphone is ready does not leave the recorder stuck', async ({ page, request }) => {
  const project = await openProject(page, request, 'cold-mic');
  await prepareRecording(page);
  await lockPointer(page);
  // consent already opened the microphone: wait for it to be open, then close it, so the press has to wait for it
  await expect.poll(() => page.evaluate(() => window.__glossy.recorder.live), { timeout: 10_000 }).toBe(true);
  await page.evaluate(() => window.__glossy.recorder.release());
  // press and release in the same task, so the release arrives while the microphone is still starting
  await page.evaluate(() => {
    const c = window.__glossy.renderer.domElement, at = { button: 0, bubbles: true };
    c.dispatchEvent(new MouseEvent('mousedown', at)); c.dispatchEvent(new MouseEvent('mouseup', at));
  });
  // the early release is honoured: once the microphone is open again, the recorder is not left recording
  // (isRecording alone is false before the microphone opens, so the poll waits for it to be live)
  await expect.poll(() => page.evaluate(() => { const r = window.__glossy.recorder; return { live: r.live, isRecording: r.isRecording }; }), { timeout: 10_000 }).toEqual({ live: true, isRecording: false });
  // and the clip is dropped quietly, as too short, which the session log records
  await page.evaluate(() => window.__glossy.log.flush());
  const clipEvents = async () => (await (await request.get(`${API}/api/projects/${project.id}/events`)).json()).filter((e) => e.kind === 'record:discarded' || e.kind === 'record:saved');
  await expect.poll(clipEvents, { timeout: 10_000 }).toEqual([expect.objectContaining({ kind: 'record:discarded', data: expect.objectContaining({ reason: 'too short', source: 'mouse' }) })]);
  await recordWithMouse(page, 600);                                      // and a normal hold still works afterwards
  expect(await markerCount(page)).toBe(1);
});

test('without consent a hold does not record and says why; ticking consent lets it record', async ({ page, request }) => {
  const project = await openProject(page, request, 'no-consent-page');
  await page.fill('#author', 'Tester');
  await page.locator('#author').dispatchEvent('change');
  expect(await page.isChecked('#consent')).toBe(false);                // a fresh context: nothing remembered from an earlier visit
  await lockPointer(page);
  await page.mouse.move(640, 400);
  await page.mouse.down();
  await expect.poll(() => status(page), { timeout: 10_000 }).toBe('tick consent first');
  await page.evaluate(() => window.__glossy.log.flush());
  const blocked = async () => (await (await request.get(`${API}/api/projects/${project.id}/events`)).json()).filter((e) => e.kind === 'record:blocked');
  await expect.poll(blocked, { timeout: 10_000 }).toEqual([expect.objectContaining({ data: expect.objectContaining({ reason: 'no consent', via: 'mouse' }) })]);
  // beginRecording ran and returned: nothing is recording, nothing is waiting on the microphone
  // (the hint reads "release to save" while starting is set), and no microphone was opened
  const state = await page.evaluate(() => { const g = window.__glossy; return { isRecording: g.recorder.isRecording, live: g.recorder.live, hint: g.hud.hint.textContent, markers: g.markers.size }; });
  expect(state).toEqual({ isRecording: false, live: false, hint: expect.not.stringMatching(/release to save/), markers: 0 });
  await page.mouse.up();
  await page.check('#consent');
  await recordWithMouse(page, 600);                                    // with consent the same hold records
  expect(await markerCount(page)).toBe(1);
});

test('a second client sees the annotation live', async ({ page, request, browser }) => {
  const project = await openProject(page, request, 'sync');
  const other = await browser.newPage();
  await other.goto(`/?project=${project.id}`);
  await other.waitForFunction((id) => window.__glossy?.project?.id === id, project.id);
  await prepareRecording(page);
  await lockPointer(page);
  await recordWithMouse(page, 800);
  await expect.poll(() => markerCount(other)).toBe(1);
  await expect(other.locator('#annList li')).toHaveCount(1);
  await other.close();
});

test('approach previews a clip instead of playing it, autoplay is opt-in, the list erases on the second click', async ({ page, request }) => {
  const project = await openProject(page, request, 'approach');
  await prepareRecording(page, 'Tester');
  await lockPointer(page);
  await aimCamera(page, [0.4, 1.6, 0.6], [0.4, 0.79, -1.2]);
  await recordWithMouse(page, 1500);
  const [a] = await listAnnotations(request, project.id);
  // the commit is announced and held, even though the new marker sits under the crosshair
  await expect.poll(() => status(page)).toMatch(/^saved/);
  expect(await page.evaluate(() => window.__glossy.playingId)).toBeNull();
  await expect(page.locator('#crosshair')).toHaveClass(/hover/);     // the page has seen it there, so the next step takes the crosshair off a note just saved

  // stand 2.5 m from the marker looking away: not near, nothing said
  const at = async (dy, dz, look) => page.evaluate(([dy, dz, look]) => {
    const g = window.__glossy, m = [...g.markers.values()][0].mesh.position;
    g.camera.position.set(m.x, m.y + dy, m.z + dz); g.camera.lookAt(m.x, m.y + dy, m.z + dz + look); g.camera.updateMatrixWorld(true);
  }, [dy, dz, look]);
  await at(0.8, 2.5, 5);
  // the crosshair leaves a note just saved: its mark keeps its full light
  await expect(page.locator('#crosshair')).not.toHaveClass(/hover/);
  expect(await page.evaluate(() => { const { material, userData } = [...window.__glossy.markers.values()][0].mesh; return { glow: material.emissiveIntensity, fresh: !!userData.freshAt }; })).toEqual({ glow: 1, fresh: true });
  await expect.poll(() => page.evaluate(() => window.__glossy.nearId)).toBeNull();
  await expect.poll(() => status(page), { timeout: 4000 }).toBe('');
  // walk within a metre, still looking away: previewed and lit, not played
  await at(0.6, 0.7, 5);
  await expect.poll(() => page.evaluate(() => window.__glossy.nearId)).toBe(a.id);
  await expect.poll(() => status(page)).toMatch(/^near: Tester · today · 1\.\ds.*click it to play$/);
  await page.waitForTimeout(600);
  expect(await page.evaluate(() => window.__glossy.playingId)).toBeNull();
  const glow = () => page.evaluate(() => [...window.__glossy.markers.values()][0].mesh.material.emissiveIntensity);
  await expect.poll(glow, { timeout: 6000 }).toBe(0.6);              // once it has settled, lit as a note that is near
  // autoplay on: the same approach plays the clip
  await page.evaluate(() => { document.getElementById('settingsPanel').open = true; });
  await page.check('#autoplay');
  await expect.poll(() => page.evaluate(() => window.__glossy.playingId), { timeout: 10_000 }).toBe(a.id);
  await page.uncheck('#autoplay');

  // the list's ✕ asks twice: the first click arms it, the second erases
  await page.click('#annList li .del');
  await expect(page.locator('#annList li .del')).toHaveText('erase?');
  await expect(page.locator('#annList li .del')).toHaveClass(/armed/);
  expect(await markerCount(page)).toBe(1);
  await page.click('#annList li .del');
  await expect.poll(() => markerCount(page)).toBe(0);
  expect(await listAnnotations(request, project.id)).toHaveLength(0);
});

test('a mark the crosshair has left loses its light at the next frame, also when an update of its note comes before that frame', async ({ page, request }) => {
  const project = await openProject(page, request, 'left-then-updated');
  await prepareRecording(page, 'Tester');
  await lockPointer(page);
  await aimCamera(page, [0.4, 1.6, 0.6], [0.4, 0.79, -1.2]);
  await recordWithMouse(page, 1200);
  const [a] = await listAnnotations(request, project.id);
  const mark = () => page.evaluate(() => { const g = window.__glossy, m = [...g.markers.values()][0], u = m.mesh.userData; return { glow: m.mesh.material.emissiveIntensity, aimedAt: !!u.hover, fresh: !!u.freshAt }; });
  await aimAtMarker(page, a.id);
  await expect.poll(mark, { timeout: 10_000 }).toEqual({ glow: 1, aimedAt: true, fresh: false });   // settled: only the crosshair keeps it bright
  // no frame is drawn from here until __drawAgain: the page's requests for one are kept
  await page.evaluate(() => {
    const ask = window.requestAnimationFrame.bind(window), kept = window.__kept = [];
    window.requestAnimationFrame = (f) => kept.push(f);
    window.__drawAgain = () => { window.requestAnimationFrame = ask; kept.splice(0).forEach((f) => ask(f)); };
  });
  await expect.poll(() => page.evaluate(() => window.__kept.length)).toBeGreaterThan(0);
  const frames = await page.evaluate(() => window.__glossy.frames);
  await aimCamera(page, [0.4, 1.6, 0.6], [0.4, 1.6, 5]);
  // the server sends an update of the note as it does when the words are there
  expect((await request.patch(`${API}/api/projects/${project.id}/annotations/${a.id}`, { data: { language: 'tr' } })).ok()).toBe(true);
  await expect.poll(() => page.evaluate((id) => window.__glossy.markers.get(id).record.language, a.id)).toBe('tr');
  expect(await page.evaluate(() => window.__glossy.frames), 'a frame was drawn before the update came').toBe(frames);
  await page.evaluate(() => window.__drawAgain());
  await expect.poll(() => page.evaluate(() => window.__glossy.frames)).toBeGreaterThan(frames);
  expect(await mark()).toEqual({ glow: 0.35, aimedAt: false, fresh: false });
});

test('an armed erase in the list lapses after a pause', async ({ page, request }) => {
  const project = await openProject(page, request, 'arm-lapse');
  await prepareRecording(page, 'Tester');
  await lockPointer(page);
  await aimCamera(page, [0.4, 1.6, 0.6], [0.4, 0.79, -1.2]);
  await recordWithMouse(page, 1200);
  await page.click('#annList li .del');
  await expect(page.locator('#annList li .del')).toHaveText('erase?');
  await expect(page.locator('#annList li .del')).toHaveText('✕', { timeout: 5000 });   // the arm lapses on its own
  await page.click('#annList li .del');                                                   // so this is a first click again
  await page.waitForTimeout(300);
  expect(await markerCount(page)).toBe(1);
  expect(await listAnnotations(request, project.id)).toHaveLength(1);
});

test('visitor mode hides the operator controls, asks the script without a toggle, and cannot erase', async ({ page, request }) => {
  const project = await openProject(page, request, 'visitor', '&mode=visitor');
  await request.patch(`${API}/api/projects/${project.id}`, { data: { script: { questions: [{ text: 'Where did the family eat in summer?' }, { text: 'What grew in the orchard?' }] } } });
  await expect(page.locator('#question')).toHaveText(/1\/2 · Where did the family eat/);   // arrives over the socket, no checkbox needed
  for (const sel of ['#project', '#newProject', '#layer', '#language', '#assetPanel', '#scriptText', '#saveScript', '#interview', '#help', '#walk', '#autoplay']) await expect(page.locator(sel)).toBeHidden();
  for (const sel of ['#author', '#consent', '#timeAll', '#statusText', '#visitorHelp', '#askQ']) await expect(page.locator(sel)).toBeVisible();
  expect(page.url()).toContain('mode=visitor');

  await prepareRecording(page, 'Guest');
  await lockPointer(page);
  await aimCamera(page, [0.4, 1.6, 0.6], [0.4, 0.79, -1.2]);
  await recordWithMouse(page, 1200);
  const [a] = await listAnnotations(request, project.id);
  expect(a.mode).toBe('interview');
  expect(a.prompt).toBe('Where did the family eat in summer?');
  await expect(page.locator('#question')).toHaveText(/2\/2 · What grew/);

  // nothing erasable from this page: no ✕ in the list, Delete at the crosshair is refused
  await expect(page.locator('#annList li')).toHaveCount(1);
  await expect(page.locator('#annList li .del')).toBeHidden();
  await page.evaluate(() => document.activeElement?.blur());
  await aimAtMarker(page, a.id);
  await page.keyboard.press('Delete');
  await page.keyboard.press('Delete');
  await expect.poll(() => status(page)).toMatch(/host/);
  await page.waitForTimeout(300);
  expect(await markerCount(page)).toBe(1);
  expect(await listAnnotations(request, project.id)).toHaveLength(1);
});

test('recording shows a timer and a microphone level, and the selector count keeps up', async ({ page, request }) => {
  const project = await openProject(page, request, 'level');
  await prepareRecording(page, 'Tester');
  await lockPointer(page);
  await expect(page.locator('#hint')).toHaveText(/hold the mouse button: record here/);
  await aimCamera(page, [0.4, 1.6, 0.6], [0.4, 0.79, -1.2]);
  await page.mouse.move(640, 400);
  await page.mouse.down();
  await expect.poll(() => status(page), { timeout: 10_000 }).toMatch(/recording… \(default\) 0s/);
  await expect(page.locator('#hint')).toHaveText(/release to save/);
  await expect(page.locator('#level')).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__glossy.level), { timeout: 5000 }).toBeGreaterThan(0.05);   // the fake microphone is not silent
  await expect.poll(() => status(page), { timeout: 5000 }).toMatch(/recording… \(default\) [12]s/);
  await page.mouse.up();
  await expect.poll(() => markerCount(page), { timeout: 10_000 }).toBe(1);
  await expect(page.locator('#level')).toBeHidden();
  await expect(page.locator('#project option:checked')).toHaveText(/^level \(1\)/);   // not the stale server count
  await expect(page.locator('#hint')).toHaveText(STRINGS.en['hint.hover']);   // the new marker is under the crosshair
  // full markers carry a ring; the distance limit follows the default room
  expect(await page.evaluate(() => { const m = [...window.__glossy.markers.values()][0]; return m.mesh.userData.ring.visible; })).toBe(true);
  expect(await page.evaluate(() => window.__glossy.fullDistance)).toBeCloseTo(4.5, 1);
  expect(await listAnnotations(request, project.id)).toHaveLength(1);
});

test('the session log records a session: project open, the clip from start to saved, and a session summary', async ({ page, request }) => {
  const project = await openProject(page, request, 'log');
  await prepareRecording(page, 'Tester');
  await lockPointer(page);
  await recordWithMouse(page, 1200);
  await page.evaluate(() => window.__glossy.log.flush());
  await expect.poll(async () => (await (await request.get(`${API}/api/projects/${project.id}/events`)).json()).map((e) => e.kind), { timeout: 10_000 }).toEqual(expect.arrayContaining(['session:start', 'project:open', 'record:start', 'record:end', 'record:saved']));
  const events = await (await request.get(`${API}/api/projects/${project.id}/events`)).json();
  const kinds = events.map((e) => e.kind);
  expect(kinds.indexOf('record:start')).toBeLessThan(kinds.indexOf('record:end'));
  expect(kinds.indexOf('record:end')).toBeLessThan(kinds.indexOf('record:saved'));
  const start = events.find((e) => e.kind === 'record:start'), end = events.find((e) => e.kind === 'record:end'), saved = events.find((e) => e.kind === 'record:saved');
  expect(start.data.source).toBe('mouse');
  expect(end.data.reason).toBe('release');
  expect(end.data.durationMs).toBeGreaterThan(1000);
  const [a] = await listAnnotations(request, project.id);
  expect(saved.data.id).toBe(a.id);
  expect(saved.data.hands).toBeNull();
  expect(events.filter((e) => e.kind === 'stats').length).toBeGreaterThanOrEqual(1);   // once a second while recording
  for (const e of events) { expect(e.session).toBe(events[0].session); expect(e.t).toBeGreaterThanOrEqual(0); expect(Date.parse(e.at)).toBeGreaterThan(0); }
  // no audio and no text in the log
  expect(JSON.stringify(events)).not.toMatch(/lamp|table is broken|audioUrl|transcript/);
  // the sessions summary and the ndjson export
  const sessions = await (await request.get(`${API}/api/projects/${project.id}/sessions`)).json();
  expect(sessions).toHaveLength(1);
  expect(sessions[0]).toMatchObject({ session: events[0].session, events: events.length, visitor: false });
  const nd = await (await request.get(`${API}/api/projects/${project.id}/events?format=ndjson`)).text();
  expect(nd.trim().split('\n')).toHaveLength(events.length);
  // bad batches are refused, oversize data is truncated rather than stored
  expect((await request.post(`${API}/api/projects/${project.id}/events`, { data: { events: [] } })).status()).toBe(400);
  const big = await request.post(`${API}/api/projects/${project.id}/events`, { data: { session: 'x', events: [{ t: 1, at: new Date().toISOString(), kind: 'test', data: { blob: 'y'.repeat(10000) } }] } });
  expect(big.status()).toBe(202);
  const stored = (await (await request.get(`${API}/api/projects/${project.id}/events?session=x`)).json())[0];
  expect(stored.data).toEqual({ truncated: true });
  // the report script reads the same API
  const { execFileSync } = await import('node:child_process');
  const out = execFileSync('node', ['scripts/session-report.mjs', '--project', project.id, '--api', API], { encoding: 'utf8' });
  expect(out).toMatch(/1 started \(mouse 1\), 1 saved/);
  expect(out).toMatch(/ended by: release 1/);
});

test('a microphone the browser ends under the page is asked for again: before the next clip and in the middle of one', async ({ page, request }) => {
  // Seen on the Quest: the headset sleeps, the OS ends the microphone track, and
  // before this fix MediaRecorder.start on the dead stream threw but left a
  // recorder in the 'recording' state, so every later clip was refused silently
  // while the panel counted seconds.
  const project = await openProject(page, request, 'mic-ended');
  await prepareRecording(page, 'Tester');
  await lockPointer(page);
  await recordWithMouse(page, 800);                                              // a normal clip first, so a stream exists
  await expect.poll(() => markerCount(page)).toBe(1);
  const endMic = () => page.evaluate(() => { for (const t of window.__glossy.recorder.stream.getAudioTracks()) { t.stop(); t.dispatchEvent(new Event('ended')); } });
  // 1. the track ends while nothing records: the next clip re-acquires the microphone and saves
  await endMic();
  await expect.poll(() => page.evaluate(() => window.__glossy.recorder.live)).toBe(false);
  await aimCamera(page, [0, 1.6, 0.6], [-2, 0.4, 0.5]);                          // the chest: a fresh spot, not the marker just made (a click on a marker plays it)
  await recordWithMouse(page, 800);
  await expect.poll(() => markerCount(page), { timeout: 10_000 }).toBe(2);
  expect(await page.evaluate(() => window.__glossy.recorder.live)).toBe(true);
  // 2. the track ends in the middle of a clip: the clip closes as track-ended, nothing hangs, and the clip after it records
  await aimCamera(page, [0.4, 1.6, 0.6], [0.4, 0.79, -1.2]);                     // the table
  await page.mouse.down();
  await expect.poll(() => page.evaluate(() => window.__glossy.recorder.isRecording)).toBe(true);
  await endMic();
  await expect.poll(() => status(page)).toMatch(/microphone stopped/);
  await page.mouse.up();
  await aimCamera(page, [0, 1.6, 0], [2.5, 1.2, 0.3]);                            // the east wall
  await recordWithMouse(page, 800);
  await expect.poll(() => markerCount(page), { timeout: 10_000 }).toBe(3);
  // the log tells the story
  await page.evaluate(() => window.__glossy.log.flush());
  const events = await (await request.get(`${API}/api/projects/${project.id}/events`)).json();
  expect(events.filter((e) => e.kind === 'mic:ended').map((e) => e.data.recording)).toEqual([false, true]);
  expect(events.filter((e) => e.kind === 'mic:ready').map((e) => e.data?.via)).toContain('reacquired');
  expect(events.filter((e) => e.kind === 'record:end').map((e) => e.data.reason)).toEqual(['release', 'release', 'track-ended', 'release']);
  expect(events.filter((e) => e.kind === 'record:saved')).toHaveLength(3);
  expect(events.filter((e) => e.kind === 'record:blocked')).toHaveLength(0);
});

test('an operator can steer a page over the control channel: a panel message, playback, the ghost style, and only the page addressed', async ({ page, request }) => {
  const project = await openProject(page, request, 'control');
  await prepareRecording(page, 'Tester');
  await lockPointer(page);
  await recordWithMouse(page, 800);
  const [a] = await listAnnotations(request, project.id);
  const control = (body) => request.post(`${API}/api/projects/${project.id}/control`, { data: body });
  // a message on the status line (and so on the headset panel), held for a while
  expect((await control({ action: 'say', args: { text: 'look at the pot', holdMs: 8000 } })).status()).toBe(202);
  await expect.poll(() => status(page)).toBe('look at the pot');
  // play and stop a clip
  await expect.poll(() => page.evaluate((id) => !!window.__glossy.markers.get(id)?.sound.buffer, a.id), { timeout: 10_000 }).toBe(true);
  await control({ action: 'play', args: { id: a.id } });
  await expect.poll(() => page.evaluate(() => window.__glossy.playingId)).toBe(a.id);
  await control({ action: 'stop' });
  await expect.poll(() => page.evaluate(() => window.__glossy.playingId)).toBeNull();
  // the ghost drawing and a setting
  await control({ action: 'ghost', args: { style: 'solid', trail: true } });
  await expect.poll(() => page.evaluate(() => [window.__glossy.ghost.style, window.__glossy.ghost.trail])).toEqual(['solid', true]);
  await control({ action: 'voiceStart', args: { on: false } });
  expect(await page.isChecked('#voiceStart')).toBe(false);
  // a message for another session is ignored; one for this session lands; unknown actions are refused
  const session = await page.evaluate(() => window.__glossy.log.session);
  await control({ action: 'say', args: { text: 'not for you' }, session: 'someone-else' });
  await control({ action: 'say', args: { text: 'for you', holdMs: 8000 }, session });
  await expect.poll(() => status(page)).toBe('for you');
  expect((await control({ action: 'format-disk' })).status()).toBe(400);
  // the log keeps what was received
  await page.evaluate(() => window.__glossy.log.flush());
  const events = await (await request.get(`${API}/api/projects/${project.id}/events`)).json();
  expect(events.filter((e) => e.kind === 'control').map((e) => e.data.action)).toEqual(['say', 'play', 'stop', 'ghost', 'voiceStart', 'say']);
});

test('a spoken message to the laptop: the page records it, the server transcribes it, and the laptop answers on the chat panel', async ({ page, request }) => {
  const project = await openProject(page, request, 'chat');
  await prepareRecording(page, 'Tester');
  // laptop → page: a text message, shown on the panel and kept
  expect((await request.post(`${API}/api/projects/${project.id}/chat`, { data: { text: 'look at the pot' } })).status()).toBe(201);
  await expect.poll(() => page.evaluate(() => window.__glossy.chat.messages.map((m) => [m.role, m.text]))).toEqual([['operator', 'look at the pot']]);
  // page → laptop: spoken (the fake microphone is talking), recorded apart from the clips, transcribed by the server
  await page.evaluate(() => window.__glossy.chat.begin());
  await expect.poll(() => page.evaluate(() => window.__glossy.chat.listening)).toBe(true);
  await expect.poll(() => status(page)).toMatch(/listening to you/);
  await page.waitForTimeout(2500);
  await page.evaluate(() => window.__glossy.chat.end());
  await expect.poll(async () => (await (await request.get(`${API}/api/projects/${project.id}/chat`)).json()).filter((m) => m.role === 'visitor').map((m) => m.status), { timeout: 40_000 }).toEqual(['done']);
  const visitor = (await (await request.get(`${API}/api/projects/${project.id}/chat`)).json()).find((m) => m.role === 'visitor');
  expect(visitor.text.length).toBeGreaterThan(5);
  expect(visitor.audioUrl).toMatch(/^\/audio\//);
  expect(await listAnnotations(request, project.id)).toHaveLength(0);                       // a message is not a clip
  await expect.poll(() => page.evaluate(() => window.__glossy.chat.messages.find((m) => m.role === 'visitor')?.text)).toBe(visitor.text);
  // a message for another page is not shown; an empty one is refused; the log notes the exchange without its words
  await request.post(`${API}/api/projects/${project.id}/chat`, { data: { text: 'not for you', session: 'someone-else' } });
  await page.waitForTimeout(400);
  expect(await page.evaluate(() => window.__glossy.chat.messages.some((m) => m.text === 'not for you'))).toBe(false);
  expect((await request.post(`${API}/api/projects/${project.id}/chat`, { data: {} })).status()).toBe(400);
  await page.evaluate(() => window.__glossy.log.flush());
  const events = await (await request.get(`${API}/api/projects/${project.id}/events`)).json();
  expect(events.map((e) => e.kind)).toEqual(expect.arrayContaining(['chat:received', 'chat:listen', 'chat:sent']));
  expect(JSON.stringify(events)).not.toContain('look at the pot');
});

// A clip as a headset would have saved it, created through the API: a tone of `seconds` and the given pose, poseSource 'xr'.
async function headsetClip(page, request, projectId, pose, seconds) {
  const { writeToneWav } = await import('./fixtures/tone.js');
  const os = await import('node:os'), path = await import('node:path');
  const wav = writeToneWav(path.join(os.tmpdir(), `glossy-viewpoint-${seconds}s.wav`), seconds);
  const res = await request.post(`${API}/api/projects/${projectId}/annotations`, { multipart: {
    audio: { name: 'clip.wav', mimeType: 'audio/wav', buffer: fs.readFileSync(wav) },
    x: '0', y: '1', z: '-1', author: 'Walker', consent: 'true', durationMs: String(seconds * 1000), pose: JSON.stringify(pose), poseSource: 'xr',
  } });
  expect(res.ok(), await res.text()).toBeTruthy();
  const clip = await res.json();
  await expect.poll(() => page.evaluate((id) => !!window.__glossy.markers.get(id)?.sound.buffer, clip.id), { timeout: 10_000 }).toBe(true);
  return clip;
}
const viewpoint = (page) => page.evaluate(() => { const v = window.__glossy.viewpoint; return { visible: v.visible, headShown: v.headShown, position: v.position, forward: v.forward }; });

test('a headset clip replays the author\'s viewpoint on the desktop: it moves with the clip, steps aside for a listener in its place, and leaves with an erased clip', async ({ page, request }) => {
  const project = await openProject(page, request, 'viewpoint');
  // the author walks 2 m along x over 6 s at 10 Hz, at eye height, looking down -Z
  const pose = Array.from({ length: 61 }, (_, i) => ({ t: i * 100, p: [-1 + i / 30, 1.6, 0], q: [0, 0, 0, 1] }));
  const clip = await headsetClip(page, request, project.id, pose, 6);
  const [stored] = await listAnnotations(request, project.id);
  expect(stored.poseSource).toBe('xr');

  // the listener stands back from the walk
  await aimCamera(page, [0, 1.6, 2], [0, 1.6, 0]);
  expect((await viewpoint(page)).visible).toBe(false);
  await page.evaluate((id) => window.__glossy.play(id), clip.id);
  await expect.poll(async () => { const v = await viewpoint(page); return [v.visible, v.headShown]; }).toEqual([true, true]);
  // the head moves along the walk, in step with the clip (the render loop under software GL runs behind wall time, so poll)
  await expect.poll(async () => (await viewpoint(page)).position?.[0] ?? -Infinity, { timeout: 5000 }).toBeGreaterThan(pose[0].p[0] + 0.2);
  const later = await viewpoint(page);
  expect(later.visible).toBe(true);
  expect(later.position[1]).toBeCloseTo(1.6, 2);

  // the listener steps into the author's place: the head is not drawn around their eyes, the gaze still is
  await expect.poll(() => page.evaluate(() => new Promise((done) => {
    const g = window.__glossy;
    const follow = () => { const p = g.viewpoint.position; if (p) { g.camera.position.set(p[0] + 0.05, p[1], p[2]); g.camera.updateMatrixWorld(true); } };
    follow();
    requestAnimationFrame(() => { follow(); requestAnimationFrame(() => { follow(); requestAnimationFrame(() => done([g.viewpoint.visible, g.viewpoint.headShown])); }); });
  })), { timeout: 5000 }).toEqual([true, false]);
  // and steps back out: the head returns
  await aimCamera(page, [0, 1.6, 2], [0, 1.6, 0]);
  await expect.poll(() => page.evaluate(() => window.__glossy.viewpoint.headShown)).toBe(true);

  // erased while it plays: the replay goes with it, well before the walk would have ended, and the list row too
  expect(await page.evaluate(() => window.__glossy.playingId)).toBe(clip.id);
  expect((await request.delete(`${API}/api/projects/${project.id}/annotations/${clip.id}`)).status()).toBe(204);
  await expect.poll(() => markerCount(page)).toBe(0);
  expect(await page.evaluate(() => [window.__glossy.viewpoint.visible, window.__glossy.ghost.visible, window.__glossy.playingId])).toEqual([false, false, null]);
  await expect(page.locator('#annList li')).toHaveCount(0);
});

test('the viewpoint leaves when its pose runs out, even while the clip plays on', async ({ page, request }) => {
  const project = await openProject(page, request, 'viewpoint-span');
  // 1 s of pose under 4 s of audio
  const pose = Array.from({ length: 11 }, (_, i) => ({ t: i * 100, p: [0, 1.6, 0], q: [0, 0, 0, 1] }));
  const clip = await headsetClip(page, request, project.id, pose, 4);
  await aimCamera(page, [0, 1.6, 2], [0, 1.6, 0]);
  await page.evaluate((id) => window.__glossy.play(id), clip.id);
  await expect.poll(async () => (await viewpoint(page)).visible).toBe(true);
  await expect.poll(async () => (await viewpoint(page)).visible, { timeout: 3000 }).toBe(false);
  expect(await page.evaluate(() => window.__glossy.playingId)).toBe(clip.id);    // hidden by the span guard, not by the end of the sound
});

test('the viewpoint\'s gaze line points where the author faced', async ({ page, request }) => {
  const project = await openProject(page, request, 'viewpoint-gaze');
  // turned 90° to the left about Y: -Z rotated by +90° yaw faces -X
  const yaw = Math.PI / 2, q = [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)];
  const pose = Array.from({ length: 31 }, (_, i) => ({ t: i * 100, p: [0, 1.6, 0], q }));
  const clip = await headsetClip(page, request, project.id, pose, 3);
  await aimCamera(page, [0, 1.6, 2], [0, 1.6, 0]);
  await page.evaluate((id) => window.__glossy.play(id), clip.id);
  await expect.poll(async () => (await viewpoint(page)).visible).toBe(true);
  const { forward } = await viewpoint(page);
  [-1, 0, 0].forEach((v, i) => expect(Math.abs(forward[i] - v)).toBeLessThan(0.05));
});

// 15 Dec 2026: at 2.5 m a hand's wobble crossed the edge of the 4° cone, so a note's label came and went.
test('a note that is aimed at stays chosen until the aim is well away from it', async ({ page, request }) => {
  await openProject(page, request, 'sticky-aim');
  await prepareRecording(page);
  await lockPointer(page);
  await aimCamera(page, [0, 1.6, 2], [0, 0.94, -1.2]);
  await recordWithMouse(page);
  const id = await page.evaluate(() => [...window.__glossy.markers.keys()][0]);
  // aim past the mark by a given angle, from 3 m away, and ask which mark the camera's ray chooses
  const aimOff = (deg) => page.evaluate((deg) => {
    const g = window.__glossy, c = g.camera, m = [...g.markers.values()][0].mesh.position;
    c.position.set(m.x, m.y, m.z + 3); c.lookAt(m.x + 3 * Math.tan(deg * Math.PI / 180), m.y, m.z); c.updateMatrixWorld(true);
    return g.aimMarker(c);
  }, deg);
  expect(await aimOff(25)).toBeNull();         // look away first: the mark was under the crosshair when it was made
  expect(await aimOff(6)).toBeNull();          // outside the 4° cone and not chosen before: no catch
  expect(await aimOff(3)).toBe(id);            // inside the cone: chosen
  expect(await aimOff(6)).toBe(id);            // drifted to 6°: still chosen
  expect(await aimOff(8)).toBeNull();          // well away: let go
  expect(await aimOff(6)).toBeNull();          // and coming back to 6° does not catch it again
});

test('a note held with the mouse carries the mean and peak level of its voiced part, with no room level', async ({ page, request }) => {
  const project = await openProject(page, request, 'note-levels-desktop');
  await prepareRecording(page, 'Author');
  await lockPointer(page);
  await aimCamera(page, [0.4, 1.6, 0.6], [0.4, 0.79, -1.2]);
  await recordWithMouse(page, 1200);
  const [note] = await listAnnotations(request, project.id);
  console.log('note levels', JSON.stringify(note.levels));
  expect(note.levels.peak).toBeGreaterThanOrEqual(note.levels.mean);
  expect(note.levels.mean).toBeGreaterThan(0);
  expect(note.levels.floor).toBeNull();                       // only the always-recording mode follows the room's level
});

test('each microphone stream logs the settings the browser gave, and the gain setting decides the autoGainControl constraint', async ({ page, request }) => {
  await page.addInitScript(() => {                           // a spy on what the page asks the browser for
    const md = navigator.mediaDevices, gum = md.getUserMedia.bind(md);
    window.__gum = [];
    md.getUserMedia = (c) => { window.__gum.push(JSON.parse(JSON.stringify(c))); return gum(c); };
  });
  const project = await openProject(page, request, 'mic-settings');
  const asked = () => page.evaluate(() => window.__gum);
  const settingsLogged = async () => { await page.evaluate(() => window.__glossy.log.flush()); return (await (await request.get(`${API}/api/projects/${project.id}/events`)).json()).filter((e) => e.kind === 'mic:settings'); };
  expect(await page.evaluate(() => document.querySelector('#micAgc').value)).toBe('default');

  // the default: the constraint is left out, as before the setting existed
  await prepareRecording(page, 'Author');                    // ticking consent opens the microphone
  await expect.poll(async () => (await asked()).length, { timeout: 10_000 }).toBe(1);
  expect((await asked())[0].audio).toEqual({ echoCancellation: true, noiseSuppression: true });
  await expect.poll(async () => (await settingsLogged()).length, { timeout: 10_000 }).toBe(1);
  const [first] = await settingsLogged();
  console.log('mic:settings', JSON.stringify(first.data));
  expect(first.data).toMatchObject({ echoCancellation: true, noiseSuppression: true, agc: 'default' });
  expect(first.data.labelKind).toBe('other');                // the fake device's label names none of the kinds
  expect('label' in first.data).toBe(false);                  // the label itself may name the owner: not logged
  for (const k of ['autoGainControl', 'channelCount', 'sampleRate']) expect(k in first.data).toBe(true);
  expect('deviceId' in first.data).toBe(false);

  // off: the open microphone is opened again with autoGainControl: false, and a second stream is logged
  await page.evaluate(() => { const s = document.querySelector('#micAgc'); s.value = 'off'; s.dispatchEvent(new Event('change')); });   // the Settings panel may be closed
  await expect.poll(async () => (await asked()).length, { timeout: 10_000 }).toBe(2);
  expect((await asked())[1].audio).toEqual({ echoCancellation: true, noiseSuppression: true, autoGainControl: false });
  await expect.poll(async () => (await settingsLogged()).length, { timeout: 10_000 }).toBe(2);
  expect((await settingsLogged())[1].data).toMatchObject({ agc: 'off' });
  expect(await page.evaluate(() => localStorage.getItem('glossy.mic.agc'))).toBe('off');

  // kept for the next visit: the first stream of a new page asks for it
  await page.reload();
  await page.waitForFunction((id) => window.__glossy?.project?.id === id, project.id);
  expect(await page.evaluate(() => document.querySelector('#micAgc').value)).toBe('off');
  await lockPointer(page);
  await aimCamera(page, [0.4, 1.6, 0.6], [0.4, 0.79, -1.2]);
  await recordWithMouse(page, 700);
  expect((await asked())[0].audio).toEqual({ echoCancellation: true, noiseSuppression: true, autoGainControl: false });

  // two opens at the same time share one request (reopenMic and a recording that is starting, say)
  const before = (await asked()).length;
  await page.evaluate(async () => { const r = window.__glossy.recorder; r.release(); await Promise.all([r.init(), r.init()]); });
  expect((await asked()).length).toBe(before + 1);
  expect(await page.evaluate(() => window.__glossy.recorder.live)).toBe(true);
});

test('a note whose levels are malformed or out of range is saved, with levels null', async ({ request }) => {
  const project = await (await request.post(`${API}/api/projects`, { data: { name: 'bad-levels' } })).json();
  const clip = { audio: { name: 'c.webm', mimeType: 'audio/webm', buffer: Buffer.from('x') }, x: '0', y: '0', z: '0', author: 'x', consent: 'true' };
  for (const levels of ['{not json', '{"mean":2,"peak":3,"floor":0}', '{"mean":"loud","peak":0.5}', '[1,2,3]']) {
    const res = await request.post(`${API}/api/projects/${project.id}/annotations`, { multipart: { ...clip, levels } });
    expect(res.status(), levels).toBe(201);                     // a lost measurement, not a lost note
    expect((await res.json()).levels, levels).toBeNull();
  }
  const good = await (await request.post(`${API}/api/projects/${project.id}/annotations`, { multipart: { ...clip, levels: '{"mean":0.31234,"peak":0.8,"floor":null}' } })).json();
  expect(good.levels).toEqual({ mean: 0.312, peak: 0.8, floor: null });
  expect(await listAnnotations(request, project.id)).toHaveLength(5);
});
