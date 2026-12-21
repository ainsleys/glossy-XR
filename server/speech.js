// Spoken replies: an operator's chat message made into sound on the serving machine, so the page in the headset can
// play it through the headset's own earphones (talk mode). The macOS `say` command writes an AIFF file, and ffmpeg
// turns it into a small file in the audio folder: AAC in an .m4a container, 22,050 Hz, one channel, 48 kbit/s.
//
// Both programs are run with execFile and an argument list, never through a shell, so nothing in the text can run as
// a command. The text goes after `--`, so a message that begins with a dash is spoken and not read as an option.
//
// Environment:
//   GLOSSY_TTS_VOICE   the `say` voice (`say -v ?` lists them); unset uses the system voice
//   FFMPEG             path to ffmpeg if not on PATH

import { execFile as nodeExecFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/** The longest text made into speech. The chat itself takes 2,000 characters; the route cuts longer text to this. */
export const SPEECH_MAX_CHARS = 1000;

/**
 * A speaker for one audio folder. `speak(text)` resolves with the new file's name (not its path), or rejects.
 * `available()` says once whether `say` and ffmpeg can run here; on a machine without them (Linux, CI) it is false.
 * `execFile` is a seam for the unit test; it is called as child_process.execFile is, with a callback.
 */
export function createSpeaker({ dir, voice = process.env.GLOSSY_TTS_VOICE || '', ffmpeg = process.env.FFMPEG || 'ffmpeg', execFile = nodeExecFile, tmpDir = os.tmpdir() } = {}) {
  const run = (cmd, args) => new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 60_000 }, (err, _stdout, stderr) => (err ? reject(new Error(`${cmd} failed: ${String(stderr || '').trim() || err.message}`)) : resolve()));
  });
  let checked = null;
  const available = () => (checked ||= (async () => {
    try { await run('say', ['-v', '?']); await run(ffmpeg, ['-version']); return true; } catch { return false; }
  })());
  async function speak(text) {
    text = String(text ?? '').trim();
    if (!text) throw new Error('no text to speak');
    if (text.length > SPEECH_MAX_CHARS) throw new Error(`text is over ${SPEECH_MAX_CHARS} characters`);
    const id = randomUUID(), aiff = path.join(tmpDir, `glossy-say-${id}.aiff`), file = `${id}.m4a`;
    try {
      await run('say', [...(voice ? ['-v', voice] : []), '-o', aiff, '--', text]);
      try { await run(ffmpeg, ['-v', 'error', '-y', '-i', aiff, '-ac', '1', '-ar', '22050', '-c:a', 'aac', '-b:a', '48k', path.join(dir, file)]); }
      catch (e) { await fsp.unlink(path.join(dir, file)).catch(() => {}); throw e; }   // no half-written file left in the audio folder
      return file;
    } finally { await fsp.unlink(aiff).catch(() => {}); }
  }
  return { speak, available };
}
