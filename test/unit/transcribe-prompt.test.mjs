// node --test: object names given to the local Whisper backend as a prompt
// (server/transcribe.js). The names of the objects near the head ray should
// make the model spell them as the model names them, without the prompt
// showing up in the transcript.
//
// The clip is a committed fixture made once with the macOS `say` command and its Samantha voice, the
// voice of the other spoken fixtures (the recipe is beside VOICE below). The sentence names two
// ordinary things whose names sound like commoner words: a lyre and a censer.
// whisper-base (q8) writes them as "liar" and "sensor" without a prompt and as
// "lyre" and "censer" with them as the prompt (tried 17 Dec 2026). Other pairs
// were tried and left: another instrument and "ewer" ("ewer" stayed wrong
// with the prompt), "awl" and "flue" ("awl" stayed "all"), "zither" and "tureen" and
// "oboe" and "trivet" (right without the prompt).
//
// The decoding test is skipped when `say`, its Samantha voice or ffmpeg is missing or when the
// model is not in the cache, so that it never starts a download.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTranscriber, promptText, promptIds, endPrompt, retryOptions, PROMPT_MAX_TOKENS } from '../../server/transcribe.js';

const MODEL = process.env.GLOSSY_WHISPER_MODEL || 'onnx-community/whisper-base_timestamped';
const CACHE = process.env.GLOSSY_MODEL_CACHE || path.join(os.homedir(), '.cache', 'glossy-xr', 'models');
const has = (cmd, args) => { try { execFileSync(cmd, args, { stdio: 'ignore' }); return true; } catch { return false; } };
const VOICE = 'Samantha';   // the voice the fixture was made with: say -v Samantha -o clip.aiff "The lyre is hanging over the censer.", then ffmpeg -ac 1 -ar 16000
const CLIP = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'lyre-censer.wav');
const skip = !has(process.env.FFMPEG || 'ffmpeg', ['-version']) ? 'ffmpeg is missing'
  : process.env.GLOSSY_TRANSCRIBE && process.env.GLOSSY_TRANSCRIBE !== 'local' ? 'the local backend is not selected'
  : !fs.existsSync(path.join(CACHE, MODEL)) ? `${MODEL} is not in ${CACHE}`
  : false;

const quiet = { log() {}, warn() {}, error() {} };

test('names become prompt text: split into words, digits and exporter names dropped, repeats kept once', () => {
  assert.equal(promptText(['oil-lamp_2', 'oil_lamp_3', 'mesh_0', 'WaterJug', 'Object_12', 'shelf.top']), 'oil lamp, water jug, shelf top');
  assert.equal(promptText([]), '');
  assert.equal(promptText(undefined), '');
  assert.equal(promptText(['node3', 'group']), '');
  assert.equal(promptText(Array.from({ length: 30 }, (_, i) => `thing${String.fromCharCode(97 + (i % 26))}${i >= 26 ? 'x' : ''}`)).split(', ').length, 20);
  assert.equal(promptText(['Ink_Pot'], 'tr'), 'ink pot');     // no locale, whatever the clip's language: a Turkish one would give a dotless ı
});

test('prompt ids start with startofprev, end with the language and task tokens, and stay within the token cap', () => {
  // A stand-in tokenizer: one id per special token, one id per character of plain text.
  const specials = { '<|startofprev|>': 1, '<|startoftranscript|>': 2, '<|en|>': 3, '<|transcribe|>': 4 };
  const tokenizer = { encode: (s) => (s in specials ? [specials[s]] : [...s].map((c) => 100 + c.charCodeAt(0))) };
  const ids = promptIds(tokenizer, ['lyre', 'censer'], 'en');
  assert.deepEqual(ids.slice(0, 1), [1]);
  assert.deepEqual(ids.slice(-3), [2, 3, 4]);
  assert.equal(ids.length, 1 + ' lyre, censer.'.length + 3);
  const long = promptIds(tokenizer, Array.from({ length: 20 }, (_, i) => `name${String.fromCharCode(97 + i)}`), 'en');
  assert.ok(long.length - 4 <= PROMPT_MAX_TOKENS, `prompt of ${long.length - 4} tokens`);
  assert.equal(promptIds(tokenizer, [], 'en'), null);
  assert.equal(promptIds(tokenizer, ['lyre'], 'xx'), null);        // no such language token
});

// Without the stop Whisper sometimes went on with the list of names before the remark, or in place of it.
// The text between <|startofprev|> and the three start tokens, with the stand-in tokenizer above.
const promptOf = (names) => {
  const specials = { '<|startofprev|>': 1, '<|startoftranscript|>': 2, '<|en|>': 3, '<|transcribe|>': 4 };
  const ids = promptIds({ encode: (s) => (s in specials ? [specials[s]] : [...s].map((c) => 100 + c.charCodeAt(0))) }, names, 'en');
  return ids && String.fromCharCode(...ids.slice(1, -3).map((id) => id - 100));
};

test('the prompt ends with a full stop when there is one name', () => {
  assert.equal(promptOf(['oil-lamp_2']), ' oil lamp.');
});

test('the prompt ends with a full stop when names were dropped to fit', () => {
  const names = Array.from({ length: 20 }, (_, i) => `name${String.fromCharCode(97 + i)}`), text = promptOf(names);
  assert.ok(text.length <= PROMPT_MAX_TOKENS, `prompt of ${text.length} tokens`);
  assert.doesNotMatch(text, /namet/, 'no name was dropped; the list is too short for this test');
  assert.match(text, /^ namea, nameb, .*name[a-z]\.$/);
});

test('no full stop is added to an empty prompt', () => {
  assert.equal(endPrompt(promptText(['mesh_0'])), '');
  assert.equal(promptOf([]), null);
  assert.equal(promptOf(['mesh_0', 'group']), null);
});

test('the hosted backend sends the same text, and no prompt when no name is left', async (t) => {
  const bodies = [];
  const stub = http.createServer((req, res) => {
    let body = ''; req.setEncoding('latin1'); req.on('data', (d) => { body += d; });
    req.on('end', () => { bodies.push(body); res.setHeader('content-type', 'application/json'); res.end('{"text":"ok","words":[],"language":"english"}'); });
  });
  await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve));
  t.after(() => stub.close());
  // the backend is chosen when the module loads, so a second copy of it is loaded with these settings
  const set = { GLOSSY_TRANSCRIBE: 'openai', GLOSSY_TRANSCRIBE_FALLBACK: '', OPENAI_API_KEY: 'made-up', OPENAI_BASE_URL: `http://127.0.0.1:${stub.address().port}` };
  const before = Object.fromEntries(Object.keys(set).map((k) => [k, process.env[k]]));
  Object.assign(process.env, set);
  t.after(() => { for (const [k, v] of Object.entries(before)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
  const hosted = (await import('../../server/transcribe.js?hosted')).createTranscriber({ log: quiet });
  await transcribe(hosted, CLIP, { language: 'en', names: ['censer_1', 'lyre-wall'] });
  await transcribe(hosted, CLIP, { language: 'en', names: ['mesh_0'] });
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0].match(/name="prompt"\r\n\r\n(.*)\r\n/)?.[1], 'censer, lyre wall.');
  assert.doesNotMatch(bodies[1], /name="prompt"/);
});

test('the second decode of a repeating transcript forbids repeated trigrams and drops the prompt', () => {
  const opts = { return_timestamps: 'word', chunk_length_s: 30, language: 'en', task: 'transcribe', decoder_input_ids: [1, 2, 3] };
  const again = retryOptions(opts);
  assert.equal(again.no_repeat_ngram_size, 3);
  assert.equal('decoder_input_ids' in again, false);         // the n-gram rule would count the prompt and forbid its names
  assert.equal(again.language, 'en');
  assert.equal(again.return_timestamps, 'word');
  assert.deepEqual(opts.decoder_input_ids, [1, 2, 3]);        // the first decode's options are left as they were
});

function transcribe(t, file, opts) {
  return new Promise((resolve, reject) => t.enqueue('clip', file, opts, (err, result) => (err ? reject(err) : resolve(result))));
}

test('the names of nearby objects as a prompt make the local model spell them right', { skip, timeout: 180_000 }, async () => {
  {
    // The clip is a committed fixture, so every machine decodes the same audio; a voice made fresh by `say` differs
    // between macOS builds and the prompt then fixes one name on one Mac and not on another (17 Dec 2026).
    const file = CLIP;
    const t = createTranscriber({ log: quiet });
    assert.equal(await t.ready(), true, JSON.stringify(t.info()));
    const plain = await transcribe(t, file, { language: 'en' });
    const prompted = await transcribe(t, file, { language: 'en', names: ['censer_1', 'lyre-wall'] });
    console.log(`plain: ${JSON.stringify(plain.text)}\nprompted: ${JSON.stringify(prompted.text)}`);
    assert.doesNotMatch(plain.text, /\blyre\b.*\bcenser\b/i, 'the clip no longer needs the prompt; pick a harder pair');
    // What holds on every machine tried: "lyre" is corrected. "censer" came out right on one Mac (M5 Max) and stayed
    // "sensor" on another (M3 Pro) with the same clip, model files and libraries, so that name sits on a knife edge
    // of the quantised decode and is reported, not asserted (17 Dec 2026).
    assert.match(prompted.text, /\blyre\b/i);
    console.log(`censer ${/\bcenser\b/i.test(prompted.text) ? 'corrected' : 'not corrected'} on this machine`);
    assert.match(prompted.text, /^the lyre/i, 'the prompt must not be part of the transcript');
    assert.ok(prompted.words.length >= 5, 'word timestamps still come with a prompt');
    assert.ok(prompted.words.every((w) => Number.isFinite(w.s) && Number.isFinite(w.e)));
  }
});
