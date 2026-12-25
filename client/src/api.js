import { io } from 'socket.io-client';

async function json(res) {
  if (!res.ok) { const body = await res.json().catch(() => ({})); throw Object.assign(new Error(body.error || res.statusText), { status: res.status, body }); }
  return res.status === 204 ? null : res.json();
}

export const projects = {
  list: () => fetch('/api/projects').then(json),
  get: (id, { signal } = {}) => fetch(`/api/projects/${id}`, { signal }).then(json),
  create: (name) => fetch('/api/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) }).then(json),
  update: (id, patch) => fetch(`/api/projects/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch) }).then(json),
  remove: (id) => fetch(`/api/projects/${id}`, { method: 'DELETE' }).then(json),
};

export const assets = {
  list: (project) => fetch(`/api/projects/${project}/assets`).then(json),
  update: (project, id, patch, { signal } = {}) => fetch(`/api/projects/${project}/assets/${id}`, { signal, method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch) }).then(json),
  /** Deletes the asset and its file for good. step: who made the change; the server writes it into the step's record. */
  remove: (project, id, step) => fetch(`/api/projects/${project}/assets/${id}?purge=1`, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ step }) }).then(json),
  /** @param {File} model main file; @param {File[]} files sidecars (.bin, textures, .mtl); extra: { mode } for images */
  upload: (project, model, files = [], onProgress, extra = {}) => new Promise((resolve, reject) => {
    const fd = new FormData();
    fd.append('model', model, model.name);
    for (const f of files) fd.append('files', f, f.name);
    for (const [k, v] of Object.entries(extra)) fd.append(k, v);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/projects/${project}/assets`);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
    xhr.onload = () => (xhr.status < 300 ? resolve(JSON.parse(xhr.responseText)) : reject(new Error(JSON.parse(xhr.responseText || '{}').error || xhr.statusText)));
    xhr.onerror = () => reject(new Error('upload failed'));
    xhr.send(fd);
  }),
};

export const steps = {
  /** This page first drew the change numbered n at page time t (client/src/drawn.js). */
  drawn: (project, n, body) => fetch(`/api/projects/${project}/steps/${n}/drawn`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(json),
};

export const annotations = {
  list: (project) => fetch(`/api/projects/${project}/annotations`).then(json),
  remove: (project, id) => fetch(`/api/projects/${project}/annotations/${id}`, { method: 'DELETE' }).then(json),
  /** body: { language } to set the clip's transcription language ('' = detect) before re-running */
  transcribe: (project, id, body) => fetch(`/api/projects/${project}/annotations/${id}/transcribe`, { method: 'POST', ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) }).then(json),
  update: (project, id, patch) => fetch(`/api/projects/${project}/annotations/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch) }).then(json),
  /** about: {by, size, background} of a head note's object (by 'cone' when the cone chose it; size: largest side of its box, metres); nearObjects: [{objectId, angle, x, y, z, size}] objects that came within 30 degrees of the head ray during the note; parent: id of the annotation this one replies to; pose: head samples over the clip; hands: joint trace over the clip; levels: {mean, peak, floor} of the voiced part; prompt/mode: interview question answered; cloudConsent: the label ticked named the cloud transcriber */
  create: async ({ project, blob, durationMs, anchor, author, stage, consent, objectId, assetId, assetTransforms, about, nearObjects, parent, period, pose, poseSource, hands, levels, prompt, mode, language, cloudConsent }) => {
    const fd = new FormData();
    fd.append('audio', blob, 'clip');
    fd.append('x', anchor.x); fd.append('y', anchor.y); fd.append('z', anchor.z);
    if (objectId) fd.append('objectId', objectId);
    if (assetId) fd.append('assetId', assetId);              // the project's asset the anchor lies on; the note moves with it
    if (assetTransforms && Object.keys(assetTransforms).length) fd.append('assetTransforms', JSON.stringify(assetTransforms));   // {assetId: transform} as drawn when the anchor and the near objects were measured
    if (about?.by) fd.append('anchorBy', about.by);
    if (about?.size) fd.append('objectSize', about.size);
    if (about?.background) fd.append('objectBackground', 'true');
    if (nearObjects?.length) fd.append('nearObjects', JSON.stringify(nearObjects));
    fd.append('author', author);
    fd.append('stage', stage);
    fd.append('consent', String(consent));
    fd.append('durationMs', durationMs);
    if (parent) fd.append('parent', parent);
    if (period) fd.append('period', JSON.stringify(period));
    if (pose?.length) { fd.append('pose', JSON.stringify(pose)); fd.append('poseSource', poseSource || 'desktop'); }
    if (hands?.frames?.length) fd.append('hands', JSON.stringify(hands));
    if (levels) fd.append('levels', JSON.stringify(levels));
    if (prompt) fd.append('prompt', prompt);
    if (mode) fd.append('mode', mode);
    if (language) fd.append('language', language);
    if (cloudConsent) fd.append('cloudConsent', 'true');
    return fetch(`/api/projects/${project}/annotations`, { method: 'POST', body: fd }).then(json);
  },
};

export const proposals = {
  list: (project) => fetch(`/api/projects/${project}/proposals`).then(json),
  files: (project) => fetch(`/api/projects/${project}/proposals/files`).then(json),
  /** body: { action: accept | edit | reject | reopen, rev, target, object, text, kind, keep, asset, relation, by, opened_at, seconds, shown_first, order }; rev is the counter of the record the page shows, and an error with status 409 has the present record in body.current */
  review: (project, id, body) => fetch(`/api/projects/${project}/proposals/${encodeURIComponent(id)}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(json),
};

export const chat = {
  list: (project, after = 0) => fetch(`/api/projects/${project}/chat?after=${after}`).then(json),
  send: (project, body) => fetch(`/api/projects/${project}/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(json),
  sendAudio: (project, blob, fields = {}) => { const fd = new FormData(); fd.append('audio', blob, 'message.webm'); for (const [k, v] of Object.entries(fields)) if (v != null) fd.append(k, v); return fetch(`/api/projects/${project}/chat/audio`, { method: 'POST', body: fd }).then(json); },
};

export function connect(handlers) {
  const socket = io({ transports: ['websocket', 'polling'] });
  socket.on('connect', () => handlers.onStatus?.('connected'));
  socket.on('disconnect', () => handlers.onStatus?.('disconnected'));
  socket.on('annotation:all', handlers.onAll);
  socket.on('annotation:new', handlers.onNew);
  socket.on('annotation:deleted', handlers.onDeleted);
  socket.on('annotation:updated', handlers.onUpdated);
  socket.on('proposal:updated', (p) => handlers.onProposal?.(p));
  socket.on('proposals:loaded', (f) => handlers.onProposalsLoaded?.(f));
  socket.on('project:updated', (p, step) => { if (p) handlers.onProjectUpdated(p, step); });   // without one there is nothing to update
  socket.on('project:created', handlers.onProjectsChanged);
  socket.on('project:deleted', handlers.onProjectsChanged);
  socket.on('control', (c) => handlers.onControl?.(c));
  socket.on('chat', (m) => handlers.onChat?.(m));
  /** notes: false puts the page into the project's room, where control and chat messages reach it, without asking for the notes */
  const join = (project, { notes = true } = {}) => socket.emit('join', { project, ...(notes ? {} : { notes: false }) });
  return { socket, join };
}
