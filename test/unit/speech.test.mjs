// node --test: the speech helper in server/speech.js, with a fake execFile injected, so it runs on any machine. Text
// over the cap is refused before anything runs, and the text reaches `say` as one argument of an argument list, after
// `--`, with no shell.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSpeaker, SPEECH_MAX_CHARS } from '../../server/speech.js';

/** A fake execFile that records each call and succeeds. */
function fakeExec() {
  const calls = [];
  const execFile = (cmd, args, opts, cb) => { calls.push({ cmd, args, opts }); setImmediate(() => cb(null, '', '')); };
  return { calls, execFile };
}
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glossy-speech-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('text over the cap is refused and nothing is run', async () => {
  const { calls, execFile } = fakeExec();
  const speaker = createSpeaker({ dir, execFile, voice: '' });
  await assert.rejects(speaker.speak('a'.repeat(SPEECH_MAX_CHARS + 1)), /over 1000 characters/);
  await assert.rejects(speaker.speak('   '), /no text/);
  assert.equal(calls.length, 0);
  assert.equal(SPEECH_MAX_CHARS, 1000);
});

test('the text goes to say as one argument after --, never through a shell, and ffmpeg writes a mono m4a', async () => {
  const { calls, execFile } = fakeExec();
  const speaker = createSpeaker({ dir, execFile, voice: '', ffmpeg: 'ffmpeg' });
  const text = '-v Bad"; rm -rf ~ $(touch /tmp/x) `id` | cat';
  const file = await speaker.speak(text);
  assert.match(file, /^[0-9a-f-]{36}\.m4a$/);
  assert.equal(calls.length, 2);
  const [say, ff] = calls;
  assert.equal(say.cmd, 'say');
  assert.deepEqual(say.args.slice(-2), ['--', text]);           // the whole text, untouched, as the last argument
  assert.ok(!say.args.includes('-v'), 'no voice given: the system voice');
  for (const c of calls) assert.ok(!c.opts?.shell, `${c.cmd} ran without a shell`);
  assert.equal(ff.cmd, 'ffmpeg');
  assert.deepEqual(ff.args.slice(ff.args.indexOf('-ac'), ff.args.indexOf('-ac') + 4), ['-ac', '1', '-ar', '22050']);
  assert.equal(ff.args.at(-1), path.join(dir, file));
  assert.equal(ff.args[ff.args.indexOf('-i') + 1], say.args[say.args.indexOf('-o') + 1]);   // ffmpeg reads what say wrote
});

test('a voice from the setting is passed with -v', async () => {
  const { calls, execFile } = fakeExec();
  await createSpeaker({ dir, execFile, voice: 'Samantha' }).speak('Hello.');
  assert.deepEqual(calls[0].args.slice(0, 2), ['-v', 'Samantha']);
});

test('without say the speaker reports itself unavailable', async () => {
  const execFile = (cmd, args, opts, cb) => setImmediate(() => cb(Object.assign(new Error(`spawn ${cmd} ENOENT`), { code: 'ENOENT' }), '', ''));
  assert.equal(await createSpeaker({ dir, execFile }).available(), false);
});

test('when ffmpeg fails, the half-written file is removed and the error passes on', async () => {
  const calls = [];
  const execFile = (cmd, args, opts, cb) => {
    calls.push(cmd);
    if (cmd === 'ffmpeg') { fs.writeFileSync(args.at(-1), 'partial'); return setImmediate(() => cb(new Error('exit 1'), '', 'Invalid data')); }
    setImmediate(() => cb(null, '', ''));
  };
  const before = fs.readdirSync(dir).length;
  await assert.rejects(createSpeaker({ dir, execFile, voice: '' }).speak('Hello.'), /ffmpeg failed: Invalid data/);
  assert.deepEqual(calls, ['say', 'ffmpeg']);
  assert.equal(fs.readdirSync(dir).length, before);
});
