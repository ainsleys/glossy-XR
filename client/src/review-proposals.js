// The Proposals list of the review page: one card for each remark an offline pipeline read out of a session, with what
// it proposed (the kind of speech, the object), and the actions accept, edit and delete. The server keeps the proposal
// as loaded beside the review (server/proposals.js); this module draws both and sends the actions. It has its own
// audio element, so a remark and a note are never taken for each other; review.js stops one when the other plays.
import { proposals as api } from './api.js';

const KINDS = [['note', 'note'], ['placement', 'placement'], ['aside', 'aside'], ['to_other', 'to someone else'], ['fragment', 'fragment']];
const TARGETS = [['object', 'an object'], ['none', 'no object'], ['region', 'a region'], ['absent', 'something absent'], ['tool-talk', 'talk about the tool']];
// why a remark was deleted, in the order of the keys 1 to 4; the last takes the kind and target that were proposed,
// and on a blind remark neither, because the person was not shown them
const REASONS = [
  { label: 'talk about the task', kind: 'aside', target: 'tool-talk' },
  { label: 'talk to someone else', kind: 'to_other', target: 'none' },
  { label: 'too little to tell', kind: 'fragment', target: 'none' },
  { label: 'a real remark, not worth keeping' },
];
const GONE = 'The proposals file no longer holds this remark, so this edit cannot be saved. Copy what you need, then cancel.';
const kindName = (k) => KINDS.find(([v]) => v === k)?.[1] || k;
const aboutName = (target, object) => (target === 'object' && object ? object : TARGETS.find(([v]) => v === target)?.[1] || target);
// words as the server compares them (server/proposals.js): a text field turns line breaks into \n without anybody typing
const plain = (text) => text.replace(/\r\n?|[\u0085\u2028\u2029]/g, '\n').trim();
const ls = { get: (k) => { try { return localStorage.getItem(k) ?? ''; } catch { return ''; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
const NAME_KEY = 'glossy.proposalName';       // not the main page's name, which is the speaker's
const clock = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

/**
 * @param els  { page, main, bar, section } the page's elements: the page takes the class blindFirst, the bar holds the count and the filter, the section the cards
 * @param esc, toast  the page's own helpers
 * @param onPlay  called just before a remark plays
 */
export function createProposals({ els, esc, toast, onPlay }) {
  let projectId = null;
  let items = new Map();            // id -> record, in the server's order
  let files = [];                   // what each session's file says once: objects, stretches left out
  let filter = 'all';               // all | open
  let selectedId = null, playing = null, notesFolded = false;   // playing: { id, key }, the card in the player and the clip it was given
  let editing = null;               // { id, rev, was }: the card with the open form, the counter and the values the form was filled from
  let phase = false;                // a blind remark waits for its answer, so only blind remarks are drawn (inPhase)
  let asking = null;                // { id, time, rev, blind, filled }: a card that offers the reasons of its delete, its clock, its counter (once stored; of a blind one, as it was drawn), and whether its blind form held answers
  let chosen = null;                // the form a choice was last clicked in: Enter still saves it, although the focus has left it
  let known = true;                 // false from opening a project until its proposals were read: whether to show the notes is not known yet
  let fetches = 0;                  // counts the list requests, so only the answer to the latest is used
  const opened = new Map();         // id -> { at, from }: when the card became the selected card
  const notices = new Map();        // id -> a line on the card
  const settled = new Map();        // id -> the counter this page's own last action left
  const pending = new Map();        // id -> the action on its way to the server
  const cards = new Map();          // id -> { el, html, rev, blind, answers }: rev is the counter of the record a card was drawn from, blind says it holds a blind form, answers are kept from one while its delete is on the way
  const audio = new Audio();
  const objectLists = { el: document.createElement('div'), html: '' };   // the completion of the object field, one list for each session

  els.bar.innerHTML = '<b id="proposalCount"></b><button data-filter="all">all</button><button data-filter="open">still to review</button><button id="notesFold"></button>';
  els.section.innerHTML = '<div class="title"><h2>Proposals</h2><label>name <input type="text" id="proposalName" maxlength="120" autocomplete="off" title="stored with what you accept, edit or delete" /></label></div><p class="phase" role="status"></p><div class="leftOut"></div><div class="list"></div><details class="folded"><summary></summary><div class="list"></div></details>';
  const count = els.bar.querySelector('#proposalCount'), leftOut = els.section.querySelector('.leftOut'), phaseLine = els.section.querySelector('.phase');
  const mainList = els.section.querySelector(':scope > .list'), name = els.section.querySelector('#proposalName'), notesFold = els.bar.querySelector('#notesFold'), fold = els.section.querySelector('details'), foldLine = fold.querySelector('summary'), foldList = fold.querySelector('.list');

  els.section.append(objectLists.el);
  name.value = ls.get(NAME_KEY);
  name.addEventListener('input', () => ls.set(NAME_KEY, name.value.trim()));

  const isOpen = (p) => p.state === 'proposed';
  // A blind remark is judged before its proposal is shown. Until then nothing that is drawn may depend on the proposal.
  const isBlind = (p) => p.blind === true && !p.revealed && isOpen(p);
  // While one waits, no other proposal is drawn either, nor what matching it would tell: a judged blind card shows the answer alone.
  const inPhase = () => [...items.values()].some((p) => isBlind(p) && !p.gone);
  const isHidden = (p) => isBlind(p) || phase;
  const isFolded = (p) => p.proposal.keep === false && p.blind !== true;   // as the pipeline marked it, whatever the review says; a blind one stays where it is when it is judged
  const objectOf = (p) => p.proposal.object?.trim() || null;
  const proposed = (p) => ({ target: objectOf(p) ? 'object' : 'none', object: objectOf(p), text: p.text, kind: p.proposal.kind, keep: p.proposal.keep, asset: p.proposal.asset || null, relation: p.proposal.relation || null });
  const passes = (p) => filter === 'all' || isOpen(p) || p.id === asking?.id || p.id === editing?.id || notices.has(p.id);
  /** The cards in the order they are drawn, without those in a closed fold. In the blind phase only blind ones, and none with an ordinary form open: it is kept aside with what is typed in it, because it shows a proposal. */
  const inOrder = () => { const all = [...items.values()]; if (inPhase()) return all.filter((p) => p.blind === true && p.id !== editing?.id); return [...all.filter((p) => !isFolded(p)), ...(fold.open ? all.filter(isFolded) : [])]; };

  // ---- drawing ------------------------------------------------------------------
  const answerHtml = (v) => `${esc(kindName(v.kind))}, about ${esc(aboutName(v.target, v.object))}, ${v.keep ? 'keep' : 'do not keep'}${v.kind === 'placement' ? `, item ${esc(v.asset || 'none')}, where ${esc(v.relation || 'none')}` : ''}`;
  const reasonHtml = (r) => (r.kind ? `${esc(kindName(r.kind))}, about ${esc(aboutName(r.target, r.object))}` : 'no reason given');
  /** The words of up to four remarks of the session said just before this one, and nothing else of them. */
  function beforeHtml(p) {
    const said = [...items.values()].filter((o) => o.session === p.session && o.t0 < p.t0 && o.inFile !== false && !o.gone).sort((a, b) => a.t0 - b.t0).slice(-4);
    return said.length ? `<div class="before">${said.map((o) => `<p>${esc(o.text)}</p>`).join('')}</div>` : '';
  }
  /** The blind answer that is kept, the proposal, and the review that came after, if one did. */
  function keptHtml(p) {
    const say = (r) => (r.text === undefined ? `deleted, ${reasonHtml(r)}` : answerHtml(r));
    const later = p.review && p.review.shownFirst !== 'blind' ? p.review : null, words = later?.text !== undefined && plain(later?.text ?? '') !== plain(p.text);
    return `<span class="change">answered: <b>${say(p.blindReview)}</b></span> <span class="change">proposed: ${answerHtml(proposed(p))}</span>${later ? ` <span class="change">later: <b>${say(later)}${words ? `, words ${esc(later.text)}` : ''}</b></span>` : ''}`;
  }
  function changesHtml(p) {
    const was = proposed(p), r = p.review, out = [];
    if (p.blindReview) return keptHtml(p);
    if (p.state === 'accepted') return 'as proposed';
    if (p.state === 'rejected') return reasonHtml(r);
    const add = (name, a, b) => { if (a !== b) out.push(`<span class="change">${name}: <s>${esc(a)}</s> → <b>${esc(b)}</b></span>`); };
    add('about', aboutName(was.target, was.object), aboutName(r.target, r.object));
    add('kind', kindName(was.kind), kindName(r.kind));
    add('keep', was.keep ? 'yes' : 'no', r.keep ? 'yes' : 'no');
    if (r.kind === 'placement' && r.asset !== undefined) { add('item', was.asset || 'none', r.asset || 'none'); add('where', was.relation || 'none', r.relation || 'none'); }
    if (plain(was.text) !== plain(r.text)) add('words', was.text, r.text);
    return out.join(' ') || 'nothing changed';
  }
  function wordsHtml(p) {
    const words = (Array.isArray(p.words) ? p.words : []).filter((w) => typeof w?.w === 'string' && typeof w.t === 'number');   // one that cannot be read is left out
    if (!words.length || words.map((w) => w.w).join(' ').trim() !== p.text.trim()) return esc(p.text);
    return words.map((w, i) => `<span class="w" data-t="${Number(w.t)}" data-t1="${Number(w.t1 ?? words[i + 1]?.t ?? p.t1)}">${esc(w.w)}</span>`).join(' ');
  }
  /** The form of a card. The form of a blind remark is empty and has no ranked choices; the fields that show the proposal are left out. */
  function editHtml(p) {
    const blind = isBlind(p), v = blind ? {} : proposed(p), group = `edit-${esc(p.id)}`;
    const choice = (name, list, now) => list.map(([k, label]) => `<label><input type="radio" name="${group}-${name}" data-field="${name}" value="${k}" ${k === now ? 'checked' : ''} /> ${label}</label>`).join('');
    const keeps = blind ? choice('keep', [['yes', 'keep this remark'], ['no', 'do not keep it']]) : `<label><input type="checkbox" class="keep" ${v.keep ? 'checked' : ''} /> keep this remark</label>`;
    return `<form class="edit">
      <div class="row"><span>about</span>${choice('target', TARGETS, v.target)}</div>
      <div class="row objectRow" ${v.target === 'object' ? '' : 'hidden'}><span>object</span>${(blind ? [] : p.proposal.ranked || []).map((o) => `<button type="button" class="pick" data-act="pick" data-object="${esc(o)}">${esc(o)}</button>`).join('')}
        <input type="text" class="objectName" list="objects-${files.findIndex((f) => f.session === p.session)}" value="${esc(v.object || '')}" placeholder="object name" autocomplete="off" /><span class="unknown" role="status"></span></div>
      <div class="row"><span>kind</span>${choice('kind', KINDS, v.kind)}</div>
      <div class="row placeRow" ${v.kind === 'placement' ? '' : 'hidden'}><label>item <input type="text" class="asset" autocomplete="off" /></label><label>where <input type="text" class="relation" autocomplete="off" /></label></div>
      <div class="row"><span>keep</span>${keeps}</div>
      ${blind ? '' : `<textarea class="words" rows="3" aria-label="the words">${esc(v.text)}</textarea>`}
      <div class="row"><button class="save">save</button>${blind && !p.gone ? '<button type="button" data-act="reject" class="danger" title="delete it">delete</button>' : '<button type="button" data-act="cancel">cancel</button>'}</div>
    </form>`;
  }
  function cardHtml(p) {
    const v = proposed(p), hidden = isHidden(p);
    const head = `<div class="head"><span class="time" title="time in the session">${clock(p.t0)}</span>${files.length > 1 ? `<span class="session">session ${esc(p.session)}</span>` : ''}${hidden ? '' : `<span class="kind">${esc(kindName(v.kind))}</span><span class="object">${esc(aboutName(v.target, v.object))}</span>`}
      ${!hidden && typeof p.proposal.confidence === 'number' ? `<span class="confidence" title="the pipeline's confidence">${Math.round(p.proposal.confidence * 100)}%</span>` : ''}
      ${p.clip ? '<span class="right"><button class="play" data-act="play" title="play this remark (Space)"></button></span>' : ''}</div>`;
    const { asset, relation } = p.proposal, placing = !hidden && v.kind === 'placement' ? [['item', asset], ['where', relation]].filter(([, t]) => t).map(([n, t]) => `${n}: <b>${esc(t)}</b>`).join(' · ') : '';
    const about = `${head}${placing ? `<div class="placing">${placing}</div>` : ''}${phase ? beforeHtml(p) : ''}`, notice = '<p class="notice" role="status"></p>';   // its text is set by drawNotices, so it can change over an open form
    if (editing?.id === p.id) return `${about}${editHtml(p)}${notice}`;
    if (isBlind(p) && asking?.id !== p.id) return `${about}<div class="text">${wordsHtml(p)}</div>${editHtml(p)}${notice}`;
    const answer = phase && p.blindReview;
    const acts = phase && !isBlind(p)
      ? answer ? `<span class="state">${answer.text === undefined ? 'deleted' : 'answered'}</span><span class="changes">${answer.text === undefined ? reasonHtml(answer) : answerHtml(answer)}</span>` : '<span class="state">to be reviewed after the blind remarks</span>'
      : asking?.id === p.id
      ? `<span class="state">${asking.blind ? 'delete because' : 'deleted'}</span>${REASONS.map((r, i) => `<button data-act="reason" data-i="${i}" title="key ${i + 1}">${i + 1} ${r.label}</button>`).join('')}<button data-act="skip" title="give no reason (key S)">S ${asking.blind ? 'delete without a reason' : 'skip'}</button>${asking.blind ? '<button data-act="back" title="do not delete it (Esc)">back</button><p class="hint">To say what a real remark was, answer the form and choose “do not keep it”, in place of a delete.</p>' : ''}${asking.filled ? '<p class="hint dropped">The answers in the form are not stored with a delete.</p>' : ''}`
      : isOpen(p)
        ? '<button data-act="accept" title="accept as proposed (A)">accept</button><button data-act="edit" title="correct it (E)">edit</button><button data-act="reject" class="danger" title="delete it; it can be reopened (D)">delete</button>' + (p.blindReview ? `<span class="changes">${keptHtml(p)}</span>` : '')
        : `<span class="state">${p.state === 'rejected' ? 'deleted' : esc(p.state)}</span><span class="changes">${changesHtml(p)}</span><button data-act="reopen" title="put it back to review">reopen</button>`;
    return `${about}<div class="text">${wordsHtml(p)}</div>${p.inFile === false ? '<p class="stray">The proposals file no longer holds this remark.</p>' : ''}<div class="acts">${acts}</div>${notice}`;
  }
  /** Whether anything was chosen or typed in the blind form of a card. */
  const answered = (c) => Object.values(formValues(c.el.querySelector('form'))).some(Boolean);
  /** The counter of the record a person sees: a blind form may still stand on an older one than the page has. */
  const shownRev = (id) => (isBlind(items.get(id)) ? cards.get(id).rev : items.get(id).rev);
  /** Draws a list of cards into a container. A card is touched only when its content changed, so an update to one never disturbs what is typed in another. */
  function draw(container, list) {
    const place = (c, p, i) => { c.el.className = `proposal ${phase && !isOpen(p) ? 'answered' : p.state}${p.id === selectedId ? ' sel' : ''}`; if (container.children[i] !== c.el) container.insertBefore(c.el, container.children[i] || null); };
    list.forEach((p, i) => {
      let c = cards.get(p.id);
      if (!c) { c = { el: document.createElement('div'), html: '' }; c.el.dataset.id = p.id; cards.set(p.id, c); }
      if (c.blind && isBlind(p) && asking?.id !== p.id && c.rev !== p.rev && answered(c)) { place(c, p, i); return; }   // answers were given to the remark as it was; it stays until a save is refused
      c.rev = p.rev;
      const html = cardHtml(p);
      if (html !== c.html && !(editing?.id === p.id && c.el.querySelector('form'))) {   // an open form keeps what is typed in it
        const form = c.blind && c.el.querySelector('form'), answers = form ? formValues(form) : c.answers;
        c.el.innerHTML = html; c.html = html; c.blind = isBlind(p) && asking?.id !== p.id;
        if (answers && !isBlind(p) && !pending.has(p.id) && settled.get(p.id) !== p.rev && Object.values(answers).some(Boolean)) notices.set(p.id, 'This proposal was reviewed elsewhere, so the answers given here were not saved.');
        if (answers && c.blind) putValues(c.el.querySelector('form'), answers);            // drawn again, for other words or after a delete that was not stored
        c.answers = !c.blind && isBlind(p) ? answers : null;
      }
      place(c, p, i);
    });
    while (container.children.length > list.length) container.lastChild.remove();
  }
  function render() {
    const was = phase;
    phase = inPhase();
    if (phase && !was) onPlay();                                       // a note that plays stops; its player is not shown
    els.page.classList.toggle('blindFirst', phase || !known);
    if (asking && asking.id !== selectedId) asking = null;             // another card was selected: the reason is skipped
    if (selectedId && !inOrder().some((p) => p.id === selectedId && passes(p))) selectedId = asking = null;   // the keys act only on a card that can be seen
    const all = [...items.values()].filter((p) => !p.gone), open = all.filter(isOpen), foldedOpen = open.filter(isFolded).length;
    els.bar.hidden = els.section.hidden = !items.size;                 // a removed remark with an open form counts here, and in no number
    els.main.classList.toggle('withProposals', items.size > 0);
    els.main.classList.toggle('notesFolded', items.size > 0 && notesFolded);
    notesFold.textContent = notesFolded ? 'show the notes' : 'hide the notes';
    count.textContent = `${open.length} of ${all.length} proposals still to review${foldedOpen && !phase ? ` (${foldedOpen} folded)` : ''}`;
    for (const b of els.bar.querySelectorAll('[data-filter]')) b.classList.toggle('on', b.dataset.filter === filter);
    const gaps = files.flatMap((f) => f.leftOut.map((g) => `${files.length > 1 ? `session ${f.session}, ` : ''}${clock(g.from)} to ${typeof g.to === 'number' ? clock(g.to) : 'the end'}${g.reason ? ` (${g.reason})` : ''}`));
    leftOut.textContent = gaps.length ? `Not transcribed: ${gaps.join('; ')}` : '';
    const waiting = open.filter(isBlind).length, others = all.filter((p) => p.blind !== true).length;
    phaseLine.textContent = phase ? `${waiting} blind remark${waiting === 1 ? '' : 's'} left to judge, each before its proposal is shown.${others ? ` The other ${others === 1 ? 'remark follows' : `${others} remarks follow`} when they are done.` : ''}` : '';
    const seen = (phase ? inOrder() : [...items.values()]).filter(passes), folded = phase ? [] : seen.filter(isFolded);
    foldLine.textContent = `${folded.length} proposal${folded.length === 1 ? '' : 's'} the pipeline would not keep`;
    fold.hidden = !folded.length;
    const lists = files.map((f, i) => `<datalist id="objects-${i}">${f.objects.map((o) => `<option value="${esc(o.id)}"></option>`).join('')}</datalist>`).join('');
    if (lists !== objectLists.html) objectLists.el.innerHTML = objectLists.html = lists;   // for every card of a session alike, so a card does not hold its own
    draw(mainList, seen.filter((p) => !folded.includes(p))); draw(foldList, folded);
    drawPlay(); drawNotices();
  }
  function drawNotices() { for (const [id, c] of cards) { const n = c.el.querySelector('.notice'), t = notices.get(id) || ''; if (n && n.textContent !== t) n.textContent = t; } }
  function drawPlay() {
    for (const [id, c] of cards) { const b = c.el.querySelector('.play'), t = id === playing?.id && !audio.paused ? '■ stop' : '▶ play'; if (b && b.textContent !== t) b.textContent = t; }
  }

  // ---- selection and time ---------------------------------------------------------
  const cardOf = (id) => cards.get(id)?.el;
  /** Makes a card the selected one. Its clock starts now, unless its form is open or `resume` says it is coming back to a card whose action was not stored. */
  function select(id, scroll, resume) {
    if (!items.has(id)) id = null;                                     // removed by a load since it was chosen
    if (id !== selectedId) {
      if (selectedId !== editing?.id) notices.delete(selectedId);        // read, and done with
      if (id && !resume && id !== editing?.id) opened.delete(id);
    }
    selectedId = id;
    if (id) touch(id);
    render(); if (selectedId && scroll) cardOf(selectedId).scrollIntoView({ block: 'nearest' });
  }
  /** Selects the next card still to review after `id`, from the top again past the last one; none when all are done. */
  function selectNext(id) {
    const list = inOrder(), i = list.findIndex((p) => p.id === id);
    const next = [...list.slice(i + 1), ...list.slice(0, Math.max(0, i))].find((p) => isOpen(p) && !p.gone && !pending.has(p.id));
    select(next?.id ?? null, true);
  }
  /** Starts the clock of a card still to review, when it is not running. */
  function touch(id) { if (items.has(id) && isOpen(items.get(id)) && !opened.has(id)) opened.set(id, { at: new Date().toISOString(), from: performance.now() }); }

  // ---- actions ----------------------------------------------------------------------
  /** Takes a record from the server, unless the page already has a newer one. The player lets go of a card whose clip changed. */
  const clipKey = (p) => (p?.clip ? JSON.stringify([p.clip.url, p.clip.t0, p.t0, p.t1, p.audio]) : null);
  function take(p) {
    if (p.rev >= (items.get(p.id)?.rev ?? 0)) items.set(p.id, p);
    checkPlayer();
  }
  function checkPlayer() {
    if (!playing || clipKey(items.get(playing.id)) === playing.key) return;
    playing = null; audio.pause(); audio.removeAttribute('src'); audio.load();
  }
  /** Sends one action, with the counter `rev` of the record it was decided on. Resolves with the stored record, or null when it was not stored. */
  function review(id, body, { time = opened.get(id), rev = shownRev(id), blind = isBlind(items.get(id)) } = {}) {
    if (pending.has(id)) return pending.get(id);
    const project = projectId;
    if (id === playing?.id) audio.pause();
    notices.delete(id);
    const sent = (async () => {
      try {
        const p = await api.review(project, id, { ...body, rev, ...(blind ? { shown_first: 'blind', order: 'blind-first' } : {}), ...(body.action !== 'reopen' && name.value.trim() ? { by: name.value.trim() } : {}), ...(time ? { opened_at: time.at, seconds: Math.round(performance.now() - time.from) / 1000 } : {}) });
        if (project !== projectId) return null;
        settled.set(id, p.rev); take(p); opened.delete(id);
        return p;
      } catch (e) {
        if (project !== projectId) return null;
        const now = e.status === 409 && e.body.current;
        if (now) {
          take(now);
          if (cards.has(id)) cards.get(id).rev = now.rev;              // a blind form is drawn again from the present record, with its answers
          notices.set(id, `Not saved: this proposal ${isOpen(now) ? 'changed' : `was reviewed elsewhere${blind ? '' : ` (${now.state === 'rejected' ? 'deleted' : now.state})`}`}.${body.action !== 'edit' || !isOpen(now) && blind ? '' : blind ? ' Save again to store your answers.' : ' Save again to store your edit, or cancel.'}`);
        } else toast('not saved: ' + e.message);
        return null;
      } finally { if (project === projectId) pending.delete(id); }
    })();
    pending.set(id, sent);
    return sent;
  }
  async function accept(id) {
    const project = projectId, stored = review(id, { action: 'accept' });
    selectNext(id);                                                    // at once, so the next key goes to the next card
    const ok = await stored;
    if (project !== projectId) return;
    if (ok) render(); else select(id, true, true);                     // back to the card that was not stored
  }
  // A delete is stored at once, and the card then offers the reasons. A reason sends the action again with the kind and
  // the target; the clock still runs from when the card was selected.
  // On a blind card nothing is sent until a reason or the skip: the first answer is the blind one, and it is whole.
  async function reject(id) {
    if (items.get(id).gone) { notices.set(id, GONE); render(); return; }
    if (isBlind(items.get(id))) { asking = { id, time: opened.get(id), rev: shownRev(id), blind: true, filled: answered(cards.get(id)) }; selectedId = id; render(); return; }
    const project = projectId, time = opened.get(id), stored = review(id, { action: 'reject' });
    selectedId = id; asking = { id, time, blind: false };
    render();
    const p = await stored;
    if (project !== projectId) return;
    if (asking?.id === id) { if (p) asking.rev = p.rev; else asking = null; }
    if (p) render(); else select(id, true, true);
  }
  async function rejectBlind(id, body) {
    const project = projectId, { time, rev } = asking;
    const ok = await review(id, { action: 'reject', ...body }, { time, rev });
    if (project !== projectId) return;
    if (asking?.id === id) asking = null;
    if (ok && selectedId === id) selectNext(id); else render();
  }
  async function reason(id, i) {
    if (asking.blind) { rejectBlind(id, { kind: REASONS[i].kind, target: REASONS[i].target }); return; }
    const project = projectId, { time, rev } = asking, p = items.get(id);
    const { kind, target } = { kind: p.proposal.kind, target: proposed(p).target, ...REASONS[i] };
    asking = null; selectNext(id);
    const deleted = await (pending.get(id) ?? { rev });                  // the delete itself may still be on its way
    if (project !== projectId || !deleted) return;                     // reject() has said that it was not stored
    const ok = await review(id, { action: 'reject', kind, target }, { time, rev: deleted.rev });
    if (project !== projectId) return;
    if (ok) render(); else select(id, true, true);
  }
  function skip(id) { if (asking.blind) { rejectBlind(id, {}); return; } asking = null; selectNext(id); }
  function back() { asking = null; render(); }
  async function reopen(id) {
    const project = projectId;
    await review(id, { action: 'reopen' }, { time: null });
    if (project !== projectId) return;
    if (selectedId === id) touch(id);                                  // to be reviewed again, from now
    render();
  }
  /** What the open form holds. */
  function formValues(form) {
    const value = (field) => form.querySelector(`[data-field="${field}"]:checked`)?.value ?? null, target = value('target');   // null: a blind form begins with nothing chosen
    if (!form.querySelector('.words')) return { target, object: form.querySelector('.objectName').value.trim() || null, kind: value('kind'), keep: value('keep'), asset: form.querySelector('.asset').value.trim() || null, relation: form.querySelector('.relation').value.trim() || null };
    return { target, object: target === 'object' ? form.querySelector('.objectName').value.trim() : null, kind: value('kind'), keep: form.querySelector('.keep').checked, text: plain(form.querySelector('.words').value), asset: plain(form.querySelector('.asset').value) || null, relation: plain(form.querySelector('.relation').value) || null };
  }
  /** Puts values into a form and shows the fields that go with them. */
  function putValues(form, v) {
    for (const field of ['target', 'kind', 'keep']) { const b = form.querySelector(`[data-field=${field}][value="${v[field]}"]`); if (b) b.checked = true; }
    form.querySelector('.objectRow').hidden = v.target !== 'object';
    form.querySelector('.objectName').value = v.object || '';
    drawUnknown(form);
    form.querySelector('.placeRow').hidden = v.kind !== 'placement';
    form.querySelector('.asset').value = v.asset || ''; form.querySelector('.relation').value = v.relation || '';
  }
  /** The values in the open form that the person changed. */
  function typed() {
    const form = editing && cardOf(editing.id)?.querySelector('form');
    return form ? Object.fromEntries(Object.entries(formValues(form)).filter(([k, v]) => v !== editing.was[k])) : {};
  }
  /** Fills the form of the edited card from its present record, then puts back `changes`, what the person had changed. */
  function fillForm(changes = {}) {
    const p = items.get(editing.id), card = cards.get(p.id);
    const base = proposed(p);
    if (p.state === 'edited') for (const k of Object.keys(base)) if (p.review[k] !== undefined && (p.review.kind === 'placement' || !['asset', 'relation'].includes(k))) base[k] = p.review[k];   // over somebody's edit, the values of that edit
    editing.rev = p.rev; editing.was = { ...base, text: plain(base.text), asset: plain(base.asset || '') || null, relation: plain(base.relation || '') || null };
    card.el.innerHTML = card.html = cardHtml(p);
    const form = card.el.querySelector('form'), v = { ...editing.was, ...(changes.object ? { target: 'object' } : {}), ...changes };
    putValues(form, v);
    form.querySelector('.keep').checked = v.keep;
    form.querySelector('.words').value = v.text;
    drawPicks(form); drawPlay(); drawNotices();
  }
  function edit(id) {
    if (isBlind(items.get(id))) { select(id, true); cardOf(id).querySelector('form input').focus(); return; }   // its form is open already
    if (editing && editing.id !== id && Object.keys(typed()).length) {   // one form at a time, and typed words are never thrown away
      notices.set(editing.id, 'Save or cancel this edit first.');
      select(editing.id, true);
      return;
    }
    if (editing && editing.id !== id) notices.delete(editing.id);
    editing = { id, rev: 0, was: {} };
    select(id); fillForm();
    cardOf(id).scrollIntoView({ block: 'nearest' });
    const form = cardOf(id).querySelector('form'), object = form.querySelector('.objectName');
    if (form.querySelector('.objectRow').hidden) form.querySelector('input:checked').focus(); else { object.focus(); object.select(); }
  }
  function cancel(id) {
    if (items.get(id)?.gone) items.delete(id);
    notices.delete(id); if (editing?.id === id) editing = null;
    render();
  }
  function drawPicks(form) { const now = form.querySelector('.objectName').value.trim(); for (const b of form.querySelectorAll('.pick')) b.classList.toggle('on', b.dataset.object === now); }
  /** Says under the object field when the typed name is none of the objects of the remark's file. It is stored as typed all the same. A file without objects gives nothing to compare with. */
  function drawUnknown(form) {
    const p = items.get(form.closest('[data-id]').dataset.id), objects = files.find((f) => f.session === p.session)?.objects || [], typed = form.querySelector('.objectName').value.trim();
    const known = !typed || !objects.length || objects.some((o) => o.id.trim().toLowerCase() === typed.toLowerCase());
    form.querySelector('.unknown').textContent = known ? '' : `“${typed}” is none of this session's objects. It will be stored as typed.`;
  }
  async function save(id, form) {
    if (items.get(id).gone) { notices.set(id, GONE); render(); return; }
    const project = projectId, { text, asset, relation, ...values } = formValues(form);
    if (values.target === 'object' && !values.object) { toast('choose an object, or say that it is about something else'); form.querySelector('.objectName').focus(); return; }
    const ok = await review(id, { action: 'edit', ...values, ...(text === editing.was.text ? {} : { text }), ...(values.kind === 'placement' ? { asset, relation } : {}) }, { rev: editing.rev });   // words nobody changed are not sent
    if (project !== projectId) return;
    if (!ok) {                                                         // the form stays open with what was typed, over the record as it is now
      if (editing?.id === id && isBlind(items.get(id))) nowBlind();
      else if (editing?.id === id && items.get(id).rev !== editing.rev) fillForm(typed());
      render();
      return;
    }
    if (editing?.id === id) editing = null;
    if (selectedId === id) selectNext(id); else render();
  }
  /** Closes the form of a remark that a load has since marked blind: it was filled from a proposal that is no longer to be shown. */
  function nowBlind() { notices.set(editing.id, 'Not saved: this remark is now to be judged before its proposal is shown.'); editing = null; }
  /** Stores the answer on a blind remark. The server compares it with the proposal, and the card then shows both. */
  async function saveBlind(id, form) {
    if (items.get(id).gone) { notices.set(id, GONE); render(); return; }
    const { object, asset, relation, ...v } = formValues(form), project = projectId;
    const missing = !v.target ? 'what it is about' : v.target === 'object' && !object ? 'an object' : !v.kind ? 'a kind' : !v.keep ? 'whether to keep it' : null;
    if (missing) { notices.set(id, `Choose ${missing} first.`); render(); return; }
    const ok = await review(id, { action: 'edit', target: v.target, object: v.target === 'object' ? object : null, kind: v.kind, keep: v.keep === 'yes', ...(v.kind === 'placement' ? { asset, relation } : {}) });
    if (project !== projectId) return;
    if (ok && selectedId === id) selectNext(id); else render();
  }
  function play(id) {
    const p = items.get(id);
    if (!p?.clip) return;
    if (id === playing?.id && !audio.paused) { audio.pause(); return; }
    onPlay();
    const key = clipKey(p);
    if (id !== playing?.id || audio.error) { audio.src = `${p.clip.url}?v=${encodeURIComponent(p.loadedAt)}`; playing = { id, key }; }   // ?v: a remark that was loaded again is not played from the browser's cache
    audio.play().catch((e) => { if (e.name !== 'AbortError') toast('could not play: ' + e.message); });   // AbortError: stopped before it began
  }
  const act = { play, edit, cancel, accept, reject, skip, back, reopen, reason: (id, b) => reason(id, Number(b.dataset.i)) };

  // ---- events -------------------------------------------------------------------------
  els.section.addEventListener('click', (e) => {
    const card = e.target.closest('.proposal');
    if (!card) return;
    const id = card.dataset.id, b = e.target.closest('[data-act]');
    if (selectedId !== id) select(id); else touch(id);
    if (e.detail && e.target.matches('input[type=radio]')) { e.target.blur(); chosen = e.target.form; }   // after a mouse click the arrow keys do not change the choice; a click on the label's words comes here too, as a second click on its input
    if (e.detail && e.target.matches('[data-field=target][value=object]')) { const form = e.target.form; form.querySelector('.objectRow').hidden = false; form.querySelector('.objectName').focus(); form.querySelector('.objectName').select(); }   // what is typed next is the name, in place of an old one
    if (!b) return;
    if (e.detail) b.blur();                                            // after a mouse click the Space key plays, and does not press the button again
    if (b.dataset.act === 'pick') { const form = b.closest('form'); form.querySelector('.objectName').value = b.dataset.object; drawPicks(form); drawUnknown(form); }
    else act[b.dataset.act](id, b);
  });
  document.addEventListener('pointerdown', () => { chosen = null; });      // a click anywhere else, and Enter saves nothing
  els.section.addEventListener('submit', (e) => { e.preventDefault(); const id = e.target.closest('.proposal').dataset.id; (isBlind(items.get(id)) ? saveBlind : save)(id, e.target); });
  els.section.addEventListener('input', (e) => {
    const form = e.target.closest('form');
    if (e.target.dataset.field === 'target') form.querySelector('.objectRow').hidden = e.target.value !== 'object';
    if (e.target.dataset.field === 'kind') form.querySelector('.placeRow').hidden = e.target.value !== 'placement';
    if (e.target.matches('.objectName')) { drawPicks(form); drawUnknown(form); }
  });
  fold.addEventListener('toggle', render);
  els.bar.addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; if (b === notesFold) notesFolded = !notesFolded; else filter = b.dataset.filter; if (e.detail) b.blur(); render(); });
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
    if (step && phase && !e.target.closest?.('input, textarea, select, audio')) {     // in a form the arrows belong to its choices
      const list = inOrder().filter(passes), i = list.findIndex((p) => p.id === selectedId);
      e.preventDefault(); chosen = null;
      if (i < 0 || list[i + step]) select((list[i + step] || list[0]).id, true);
      return;
    }
    if (!selectedId) return;
    const id = selectedId, key = e.key.toLowerCase(), inForm = editing?.id === id;
    if (key === 'enter' && !e.repeat && e.target === document.body && chosen?.isConnected && !asking && chosen.closest('.proposal').dataset.id === selectedId) { chosen.requestSubmit(); return; }
    if (key === 'escape' && (inForm || items.get(id).gone)) { cancel(id); return; }
    if (e.target.closest?.('input:not([type=radio], [type=checkbox]), textarea, select, audio, [contenteditable]')) return;       // typing, or the note player's own keys
    if (key === ' ') { if (e.target.closest?.('button, summary, a, input')) return; e.preventDefault(); if (!e.repeat) play(id); return; }
    if (inForm || e.repeat) return;                                    // a held key acts once, not on every card in turn
    if (asking) {
      const i = ['1', '2', '3', '4'].indexOf(key);
      if (i >= 0) reason(id, i); else if (key === 'escape' && asking.blind) back(); else if (key === 's' || key === 'escape') skip(id); else if ('aed'.includes(key)) toast(asking.blind ? 'give a reason (1 to 4), delete without a reason (S), or go back (Esc)' : 'deleted; give a reason (1 to 4) or skip (S)');
      return;
    }
    const name = { a: 'accept', e: 'edit', d: 'reject' }[key];
    if (!name) return;
    if (phase) return;                                                 // a first answer is kept for good, so no letter typed beside a field may give one
    e.preventDefault();                                                // the E is not typed into the form it opens
    if (isOpen(items.get(id))) act[name](id); else toast('already reviewed; reopen it first');
  });
  for (const ev of ['play', 'pause', 'ended']) audio.addEventListener(ev, drawPlay);
  audio.addEventListener('timeupdate', () => {                         // the word under the playhead lights, as in the notes
    const p = items.get(playing?.id);
    if (!p?.clip) return;
    const t = p.clip.t0 + audio.currentTime * 1000;
    for (const w of cardOf(p.id)?.querySelectorAll('.w') || []) w.classList.toggle('now', !audio.ended && t >= Number(w.dataset.t) && t < Number(w.dataset.t1));
  });

  // ---- data ---------------------------------------------------------------------------
  async function refresh() {
    const project = projectId, n = ++fetches;
    try {
      const [list, about] = await Promise.all([api.list(project), api.files(project)]);
      if (project !== projectId || n !== fetches) return;
      known = true;
      // a review stored while the list was on its way is newer than the list
      const edited = editing && items.get(editing.id), changes = typed(), filled = [...items.values()].filter((p) => isBlind(p) && cards.get(p.id)?.blind && answered(cards.get(p.id)));
      items = new Map(list.map((p) => { const have = items.get(p.id); return [p.id, have?.rev > p.rev ? have : p]; })); files = about;
      if (edited && !items.has(edited.id)) {                           // a load removed the remark under the open form
        if (Object.keys(changes).length) { items.set(edited.id, { ...edited, gone: true }); notices.set(edited.id, GONE); } else editing = null;
      }
      for (const p of filled) if (!items.has(p.id)) { items.set(p.id, { ...p, gone: true }); notices.set(p.id, GONE); }   // and under a blind form with answers
      if (editing && isBlind(items.get(editing.id))) nowBlind();
      checkPlayer(); render();
    } catch (e) { if (project === projectId && n === fetches) { known = true; render(); toast('proposals not loaded: ' + e.message); } }
  }
  return {
    audio, stop: () => audio.pause(), refresh,
    get selectedId() { return selectedId; },
    open(id) {
      projectId = id; known = false; items = new Map(); files = []; filter = 'all'; selectedId = editing = playing = asking = null;
      opened.clear(); notices.clear(); pending.clear(); settled.clear(); cards.clear(); mainList.textContent = foldList.textContent = ''; fold.open = false;
      audio.pause(); audio.removeAttribute('src');
      render();
      return refresh();
    },
    /** A reviewed record from the live channel. An open form stays as it is; saving it then finds that its counter is old. */
    updated(p) {
      if (p.project !== projectId) return;
      if (!items.has(p.id)) { refresh(); return; }
      take(p);
      if (asking?.id === p.id && asking.rev && p.rev > asking.rev) asking = null;    // reviewed again elsewhere, so the reasons no longer apply
      render();
    },
  };
}
