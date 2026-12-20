import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runProcess } from '../services/media/ffmpeg.js';
import { ensureStickerOpusAudio } from '../commands/sticker/stickerwatermark.js';

const directory = await mkdtemp(join(tmpdir(), 'skyverse-stickerwatermark-media-test-'));
const opusPath = join(directory, 'source.ogg');
const m4aPath = join(directory, 'source.m4a');

try {
  await runProcess('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
    '-f', 'lavfi', '-i', 'sine=frequency=880:duration=1.25',
    '-c:a', 'libopus', '-b:a', '48k', '-ar', '48000', '-ac', '1',
    '-f', 'ogg', opusPath,
  ], { timeoutMs: 20_000, queueWaitTimeoutMs: 10_000 });

  const originalOgg = await readFile(opusPath);
  const preserved = await ensureStickerOpusAudio(originalOgg);
  assert.equal(preserved.audioBuffer, originalOgg, 'Valid OGG Opus must pass through without re-encoding.');
  assert.equal(preserved.mimetype, 'audio/ogg; codecs=opus');
  assert.ok(Number.isInteger(preserved.durationSeconds) && preserved.durationSeconds >= 1);

  await runProcess('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.4',
    '-c:a', 'aac', '-b:a', '64k', '-ar', '44100', '-ac', '2',
    '-f', 'ipod', m4aPath,
  ], { timeoutMs: 20_000, queueWaitTimeoutMs: 10_000 });

  const sourceM4a = await readFile(m4aPath);
  const converted = await ensureStickerOpusAudio(sourceM4a);
  assert.notEqual(converted.audioBuffer, sourceM4a, 'M4A source must be converted before sending as sound sticker.');
  assert.equal(converted.audioBuffer.subarray(0, 4).toString('ascii'), 'OggS');
  assert.ok(converted.audioBuffer.subarray(0, 512).includes(Buffer.from('OpusHead')));
  assert.equal(converted.mimetype, 'audio/ogg; codecs=opus');
  assert.ok(Number.isInteger(converted.durationSeconds) && converted.durationSeconds >= 1);
  assert.ok(converted.audioBuffer.length <= 1_000_000);

  console.log('Sticker watermark media integration passed: real OGG Opus passthrough and M4A → OGG Opus conversion.');
} finally {
  await rm(directory, { recursive: true, force: true }).catch(() => {});
}
