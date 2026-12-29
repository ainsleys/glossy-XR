// Speech-to-text for annotation clips.
//
// Default backend is local Whisper through transformers.js (ONNX runtime on
// CPU, no Python): clips are decoded to 16 kHz mono PCM with ffmpeg, run
// through the model one at a time, and come back as text plus word
// timestamps. First use downloads the model into GLOSSY_MODEL_CACHE
// (~/.cache/glossy-xr/models). An OpenAI Whisper backend is available for
// machines without the CPU budget. Nothing here is specific to a project.
//
// Language: a job may pass `language` (ISO code) from the annotation or its
// project; otherwise GLOSSY_LANGUAGE; otherwise the local backend detects it
// with one decoder step over the language tokens (about 200 ms) before
// transcribing. The library itself would silently default to English. When a
// language is forced the same step still runs and its answer is returned as
// `heard`, so clients can flag a clip spoken in some other language.
//
// Cloud fallback: with GLOSSY_TRANSCRIBE_FALLBACK set, a second backend is
// kept for clips whose primary result came back clean but was rejected by the
// transcript guard (silence or repetition). It runs only when the job's
// `allowCloud` agrees at that moment: the server passes a function that
// re-reads the project's setting and the clip's consent, and a check that
// throws counts as a refusal. A primary error or a language fallback never
// reaches it. Only `openai` is accepted.
//
// Names as a prompt: a job may pass `names`, the names of the objects that came
// near the head ray while the note was spoken. They are given to Whisper as the
// text that came before the clip, so it prefers those spellings ("lyre" rather
// than "liar"). The prompt guides the decoder only and is not part of the text
// that comes back.
//
//   GLOSSY_TRANSCRIBE      local (default) | openai | none
//   GLOSSY_TRANSCRIBE_FALLBACK  unset (default) | openai: the secondary backend; any other value is ignored
//   GLOSSY_WHISPER_MODEL   HF id, default onnx-community/whisper-base_timestamped
//                          (whisper-small_timestamped, whisper-large-v3-turbo_timestamped for better accuracy)
//   GLOSSY_WHISPER_DTYPE   q8 (default) | fp32 | fp16 | q4
//   GLOSSY_LANGUAGE        ISO code to force for every clip, e.g. en, tr; unset = per project, else detect
//   GLOSSY_MODEL_CACHE     where models are stored
//   FFMPEG                 path to ffmpeg if not on PATH
//   OPENAI_API_KEY         for the openai backend
//   OPENAI_BASE_URL        default https://api.openai.com/v1

import { execFile } from 'node:child_process';
import { looksRepetitive, unclearReason } from '../shared/text.js';
import { GENERIC_NAME } from '../shared/name-words.js';
export { looksRepetitive };
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BACKEND = (process.env.GLOSSY_TRANSCRIBE || 'local').toLowerCase();
const SECONDARY = (process.env.GLOSSY_TRANSCRIBE_FALLBACK || '').toLowerCase();
const MODEL = process.env.GLOSSY_WHISPER_MODEL || 'onnx-community/whisper-base_timestamped';
const DTYPE = process.env.GLOSSY_WHISPER_DTYPE || 'q8';
const LANGUAGE = process.env.GLOSSY_LANGUAGE || null;
const CACHE = process.env.GLOSSY_MODEL_CACHE || path.join(os.homedir(), '.cache', 'glossy-xr', 'models');
const FFMPEG = process.env.FFMPEG || 'ffmpeg';

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { maxBuffer: 1 << 28, encoding: 'buffer', ...opts }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${cmd} failed: ${stderr?.toString().trim() || err.message}`));
      else resolve(stdout);
    });
  });
}

/** Decode any container/codec ffmpeg knows to 16 kHz mono float32 samples. */
export async function decodeToPcm(file) {
  const buf = await run(FFMPEG, ['-v', 'error', '-i', file, '-f', 'f32le', '-ac', '1', '-ar', '16000', '-']);
  return new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4));
}

async function ffmpegAvailable() {
  try { await run(FFMPEG, ['-version']); return true; } catch { return false; }
}

// ---- names as a prompt --------------------------------------------------------

// At most this many names go into a prompt, and at most this many tokens of
// them. Whisper's decoder holds 448 tokens in all, prompt and transcript
// together, so a long prompt would leave too little room for the words.
export const PROMPT_MAX_NAMES = 20;
export const PROMPT_MAX_TOKENS = 60;

/**
 * The prompt text for a list of object names: each name split into words at
 * hyphens, underscores, dots, spaces and lower-to-upper case changes (as
 * shared/name-words.js splits them), digits dropped, lower case, and the names
 * joined with commas. Exporter names such as mesh_0 are left out, and a name
 * that comes twice (lamp_1 and lamp_2) is kept once. Returns '' when no name
 * is left. Spelling and accents are kept, since they are what Whisper should copy;
 * only the case is lowered, since capitals in the prompt came back as capitals
 * in the middle of a sentence.
 */
export function promptText(names) {
  // lower case without a locale: the Turkish one turns the I of a name typed in English into a dotless ı
  const lower = (w) => w.toLowerCase();
  const seen = new Set(), out = [];
  for (const name of Array.isArray(names) ? names : []) {
    if (!name || GENERIC_NAME.test(String(name))) continue;
    const words = String(name)
      .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
      .split(/[^\p{L}\p{N}\p{M}]+/u)
      .map((w) => lower(w.replace(/\p{N}+/gu, '')))
      .filter(Boolean);
    const phrase = words.join(' ');
    if (!phrase || seen.has(phrase)) continue;
    seen.add(phrase);
    out.push(phrase);
    if (out.length >= PROMPT_MAX_NAMES) break;
  }
  return out.join(', ');
}

/**
 * The names as they are sent, ended with a full stop; '' stays ''. Without the stop the list reads as an unfinished
 * sentence, and Whisper sometimes goes on with it: "and wooden table." came before the remark, or in place of it.
 */
export function endPrompt(text) {
  return text ? `${text}.` : '';
}

/**
 * The decoder start for a prompted clip: <|startofprev|>, the tokens of the
 * names and a full stop, then the usual <|startoftranscript|> <|xx|> <|transcribe|>. Names are
 * dropped from the end until their tokens fit in PROMPT_MAX_TOKENS. Returns
 * null when there are no names or the tokenizer lacks one of the special tokens.
 */
export function promptIds(tokenizer, names, language) {
  const encode = (s) => tokenizer.encode(s, { add_special_tokens: false });
  const special = (t) => { const ids = encode(t); return ids.length === 1 ? ids[0] : null; };
  const prev = special('<|startofprev|>'), start = special('<|startoftranscript|>'), lang = special(`<|${language}|>`), task = special('<|transcribe|>');
  if ([prev, start, lang, task].some((id) => id === null || id === undefined)) return null;
  const list = promptText(names).split(', ').filter(Boolean);
  while (list.length) {
    const ids = encode(' ' + endPrompt(list.join(', ')));       // the stop goes on after names are dropped, so it is always the last token
    if (ids.length <= PROMPT_MAX_TOKENS) return [prev, ...ids, start, lang, task];
    list.pop();
  }
  return null;
}

/**
 * The options for the second decode of a transcript that repeats itself: repeated trigrams forbidden, and no prompt.
 * The n-gram rule counts the prompt's tokens too, so with the prompt a name of three tokens or more would be
 * forbidden in the transcript.
 */
export function retryOptions(opts) {
  const { decoder_input_ids, ...rest } = opts;
  return { ...rest, no_repeat_ngram_size: 3 };
}

// ---- backends ---------------------------------------------------------------

function localBackend(log) {
  let pipelinePromise = null;
  let Tensor = null;
  const load = () => {
    if (pipelinePromise) return pipelinePromise;
    pipelinePromise = (async () => {
      const { pipeline, env, Tensor: T } = await import('@huggingface/transformers');
      Tensor = T;
      env.cacheDir = CACHE;
      fs.mkdirSync(CACHE, { recursive: true });
      const t0 = Date.now();
      let announced = false;
      const asr = await pipeline('automatic-speech-recognition', MODEL, {
        dtype: DTYPE,
        progress_callback: (p) => { if (p.status === 'progress' && !announced) { announced = true; log.log(`transcribe: downloading ${MODEL} to ${CACHE}`); } },
      });
      log.log(`transcribe: ${MODEL} (${DTYPE}) ready in ${Date.now() - t0} ms`);
      return asr;
    })();
    pipelinePromise.catch(() => { pipelinePromise = null; });   // allow a retry after a failed download
    return pipelinePromise;
  };
  // One decoder step from <|startoftranscript|>: the highest-scoring language
  // token is the detected language. Returns null for English-only models.
  async function detectLanguage(asr, audio) {
    const gc = asr.model.generation_config;
    if (!gc?.is_multilingual || !gc.lang_to_id) return null;
    const feats = await asr.processor(audio);
    const out = await asr.model({ ...feats, decoder_input_ids: new Tensor('int64', [BigInt(gc.decoder_start_token_id)], [1, 1]) });
    const data = out.logits.data, vocab = out.logits.dims.at(-1);
    const last = data.subarray(data.length - vocab);
    let best = null;
    for (const [tok, id] of Object.entries(gc.lang_to_id)) if (best === null || last[id] > last[best.id]) best = { tok, id };
    return best ? best.tok.slice(2, -2) : null;
  }
  return {
    name: 'local', model: MODEL,
    warm: load,
    async transcribe(file, { language = LANGUAGE, names = [] } = {}) {
      const asr = await load();
      const audio = await decodeToPcm(file);
      const gc = asr.model.generation_config;
      if (audio.length < 1600) return { text: '', words: [], language: language || null, detected: false };
      let detected = false, fallback = false;
      if (!gc?.is_multilingual) {
        // English-only checkpoint (whisper-*.en): the library refuses language/task options, and the answer is always English.
        // Names are not given as a prompt here: the decoder start of these checkpoints has no language or task token,
        // and a prompt for them has not been tried.
        const out = await asr(audio, { return_timestamps: 'word', chunk_length_s: 30 });
        return { text: out.text.trim(), words: wordsOf(out), language: 'en', detected: false, fallback: !!language && language !== 'en' };
      }
      // One detection step runs either way (about 200 ms): with no language it
      // chooses the decoder; with a forced language it is kept as `heard`, so a
      // clip spoken in another language than the project's is flagged rather
      // than silently decoded into noise.
      const heard = await detectLanguage(asr, audio);
      if (!language) {
        language = heard;
        detected = !!language;
        if (!language) { language = 'en'; fallback = true; }       // no language tokens to score against
      }
      // The pipeline does not take prompt_ids, but it passes decoder_input_ids on to generate, and a decoder start that
      // carries the names works the same way. The text that comes back holds only what was decoded after the prompt.
      const prompt = promptIds(asr.tokenizer, names, language);
      const opts = { return_timestamps: 'word', chunk_length_s: 30, language, task: 'transcribe', ...(prompt ? { decoder_input_ids: prompt } : {}) };
      let out = await asr(audio, opts);
      let retried = false;
      if (looksRepetitive(out.text)) {                            // decode once more with repeated trigrams forbidden
        retried = true;
        try { out = await asr(audio, retryOptions(opts)); } catch {}
      }
      return { text: out.text.trim(), words: wordsOf(out), language, detected, heard: detected ? null : heard, fallback, retried, prompted: !!prompt };
    },
  };
}

function openaiBackend() {
  const key = process.env.OPENAI_API_KEY;
  const base = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
  return {
    name: 'openai', model: 'whisper-1',
    warm: async () => { if (!key) throw new Error('OPENAI_API_KEY is not set'); },
    async transcribe(file, { language = LANGUAGE, names = [] } = {}) {
      if (!key) throw new Error('OPENAI_API_KEY is not set');
      const fd = new FormData();
      fd.append('file', new Blob([fs.readFileSync(file)]), path.basename(file));
      fd.append('model', 'whisper-1');
      fd.append('response_format', 'verbose_json');
      fd.append('timestamp_granularities[]', 'word');
      if (language) fd.append('language', language);
      const prompt = endPrompt(promptText(names));
      if (prompt) fd.append('prompt', prompt);                     // the API's own prompt field does what the local decoder start does
      const res = await fetch(`${base}/audio/transcriptions`, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: fd });
      if (!res.ok) throw new Error(`openai ${res.status}: ${(await res.text()).slice(0, 200)}`);
      const j = await res.json();
      return { text: (j.text || '').trim(), words: (j.words || []).map((w) => ({ w: w.word, s: round(w.start), e: round(w.end) })), language: toCode(j.language) || language || null, detected: !language && !!j.language, fallback: false };
    },
  };
}

const round = (n) => (Number.isFinite(n) ? Math.round(n * 100) / 100 : null);
const wordsOf = (out) => (out.chunks || []).map((c) => ({ w: c.text.trim(), s: round(c.timestamp[0]), e: round(c.timestamp[1]) })).filter((c) => c.w);

// The OpenAI backend reports a language name ("turkish"); the local one an ISO code. Store codes.
const LANGUAGE_CODES = { english: 'en', turkish: 'tr', german: 'de', french: 'fr', spanish: 'es', italian: 'it', arabic: 'ar', greek: 'el', polish: 'pl', dutch: 'nl', portuguese: 'pt', russian: 'ru', japanese: 'ja', chinese: 'zh', korean: 'ko', kurdish: 'ku', persian: 'fa', hindi: 'hi', ukrainian: 'uk', romanian: 'ro', bulgarian: 'bg', hungarian: 'hu', czech: 'cs', swedish: 'sv', danish: 'da', norwegian: 'no', finnish: 'fi', hebrew: 'he', armenian: 'hy', georgian: 'ka', azerbaijani: 'az' };
const toCode = (l) => { if (!l) return null; const k = String(l).toLowerCase(); return k.length <= 3 ? k : (LANGUAGE_CODES[k] || k); };

// ---- queue ------------------------------------------------------------------

/**
 * Serial transcription queue. `enqueue(id, file, opts, done)` calls
 * done(err, result) off the request path; results are never written here,
 * the caller decides what to do with them (the record may be gone by then).
 * `opts.allowCloud` (a boolean, or a function asked after the primary result,
 * just before the secondary would run) lets an unclear primary result go to
 * the secondary backend; a function that throws counts as false. The result
 * then carries `cloud: {from, reason}`, plus `raw` (the rejected primary
 * text) when the secondary's text is unclear too.
 * When the secondary call fails the primary result is kept and `cloud` says
 * so with `error`: the audio may have left the server all the same.
 *
 * `backends: {primary, secondary}` is for tests: injected backends skip the
 * ffmpeg check; their warm() runs if they have one.
 */
export function createTranscriber({ log = console, backends } = {}) {
  const backend = backends ? backends.primary || null : BACKEND === 'none' ? null : BACKEND === 'openai' ? openaiBackend() : localBackend(log);
  if (!backends && SECONDARY && SECONDARY !== 'openai') log.warn(`transcribe: GLOSSY_TRANSCRIBE_FALLBACK=${SECONDARY} ignored; only openai is supported`);
  const secondary = backends ? backends.secondary || null : SECONDARY === 'openai' ? openaiBackend() : null;
  const queue = [];
  let busy = false, ready = null, unavailable = null, secondaryUnavailable = null;

  async function check() {
    if (!backend) return false;
    if (!backends && backend.name === 'local' && !(await ffmpegAvailable())) { unavailable = `ffmpeg not found (set FFMPEG or install it); transcription disabled`; log.warn('transcribe: ' + unavailable); return false; }
    try { await backend.warm?.(); return true; } catch (e) { unavailable = e.message; log.warn('transcribe: ' + e.message); return false; }
  }
  // a secondary that cannot start is reported and skipped; the primary is unaffected
  async function checkSecondary() {
    if (!secondary) return false;
    try { await secondary.warm?.(); return true; } catch (e) { secondaryUnavailable = e.message; log.warn(`transcribe: fallback ${secondary.name}: ${e.message}`); return false; }
  }
  ready = backend ? check() : Promise.resolve(false);
  const secondaryReady = checkSecondary();

  // The caller's callback writes the result to the store. If that write throws
  // (a locked database, a closed connection) the failure must stay in the log:
  // a rejection escaping the pump would take the whole server down.
  function finish(job, err, result) {
    try { job.done(err, result); } catch (e) { log.error(`transcribe: ${job.id} result not stored: ${e.message}`); }
  }

  async function pump() {
    if (busy) return;
    busy = true;
    while (queue.length) {
      const job = queue.shift();
      const t0 = Date.now();
      try {
        if (!(await ready)) throw new Error(unavailable || 'transcription disabled');
        const result = await backend.transcribe(job.file, job.opts);
        // only a clean primary result the guard rejects goes to the cloud: never an error, an empty clip or a language fallback
        // permission is asked last, so a setting switched off or consent withdrawn while the clip waited is respected
        const reason = !result.fallback ? unclearReason(result.text) : null;
        // a permission check that throws (a database read that failed) counts as a refusal: the local result is kept
        const allowed = () => {
          const f = job.opts?.allowCloud;
          try { return typeof f === 'function' ? !!f() : !!f; }
          catch (e) { log.warn(`transcribe: ${job.id} permission check failed: ${e.message}; keeping the ${backend.name} result`); return false; }
        };
        let cloud = null;
        if (reason && (await secondaryReady) && allowed()) {
          try {
            const second = await secondary.transcribe(job.file, job.opts);
            log.log(`transcribe: ${job.id} rejected as ${reason} by ${backend.name}, sent to ${secondary.name}`);
            finish(job, null, { ...second, backend: secondary.name, model: secondary.model, ms: Date.now() - t0,
              cloud: { from: backend.name, reason, ...(unclearReason(second.text) ? { raw: result.text } : {}) } });
            continue;
          } catch (e) {
            log.warn(`transcribe: ${job.id} fallback ${secondary.name} failed: ${e.message}; keeping the ${backend.name} result`);
            cloud = { from: backend.name, reason, error: e.message };
          }
        }
        finish(job, null, { ...result, backend: backend.name, model: backend.model, ms: Date.now() - t0, ...(cloud ? { cloud } : {}) });
      } catch (e) {
        log.warn(`transcribe: ${job.id} failed: ${e.message}`);
        finish(job, e, null);
      }
    }
    busy = false;
  }

  return {
    get enabled() { return !!backend; },
    info: () => ({ backend: backend?.name || 'none', model: backend?.model || null, language: LANGUAGE || 'per project, else detected', queued: queue.length + (busy ? 1 : 0), unavailable,
      cloud: secondary ? { backend: secondary.name, model: secondary.model, unavailable: secondaryUnavailable } : null }),
    enqueue(id, file, opts, done) { queue.push({ id, file, opts, done }); pump(); },
    ready: () => ready,
  };
}
