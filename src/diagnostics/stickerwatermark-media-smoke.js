import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runProcess } from '../services/media/ffmpeg.js';
import { ensureStickerOpusAudio, ensureStickerWebpSize } from '../commands/sticker/stickerwatermark.js';

const directory = await mkdtemp(join(tmpdir(), 'skyverse-stickerwatermark-media-test-'));
const opusPath = join(directory, 'source.ogg');
const m4aPath = join(directory, 'source.m4a');
const oversizedOpusPath = join(directory, 'oversized.ogg');
const animatedWebpPath = join(directory, 'animated.webp');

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

  await runProcess('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
    '-f', 'lavfi', '-i', 'sine=frequency=660:duration=30',
    '-c:a', 'libopus', '-b:a', '384k', '-ar', '48000', '-ac', '2',
    '-f', 'ogg', oversizedOpusPath,
  ], { timeoutMs: 30_000, queueWaitTimeoutMs: 10_000 });
  const oversizedOpus = await readFile(oversizedOpusPath);
  assert.ok(oversizedOpus.length > 1_000_000, 'Oversized Opus fixture must exercise adaptive audio compression.');
  const compressedAudio = await ensureStickerOpusAudio(oversizedOpus);
  assert.ok(compressedAudio.audioBuffer.length <= 1_000_000, 'Oversized Opus must be reduced below the WhatsApp audio limit.');
  assert.equal(compressedAudio.audioBuffer.subarray(0, 4).toString('ascii'), 'OggS');
  assert.ok(compressedAudio.audioBuffer.subarray(0, 512).includes(Buffer.from('OpusHead')));
  assert.ok(compressedAudio.durationSeconds >= 29 && compressedAudio.durationSeconds <= 30, 'Audio duration must be preserved.');

  await runProcess('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
    '-f', 'lavfi', '-i', 'testsrc2=size=512x512:rate=20:duration=5',
    '-an', '-c:v', 'libwebp', '-lossless', '0', '-q:v', '95',
    '-compression_level', '6', '-loop', '0', '-f', 'webp', animatedWebpPath,
  ], { timeoutMs: 30_000, queueWaitTimeoutMs: 10_000 });
  const oversizedWebp = await readFile(animatedWebpPath);
  assert.ok(oversizedWebp.length > 500 * 1024, 'Animated WebP fixture must exercise adaptive sticker compression.');
  const compressedWebp = await ensureStickerWebpSize(oversizedWebp, {
    packname: 'SkyVerse Test',
    author: 'SkyVerse CI',
  });
  assert.ok(compressedWebp.length <= 500 * 1024, 'Animated WebP must fit the sound sticker limit.');
  assert.equal(compressedWebp.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(compressedWebp.subarray(8, 12).toString('ascii'), 'WEBP');
  const optimizedPath = join(directory, 'optimized.webp');
  const optimizedProbe = join(directory, 'optimized-probe.json');
  const originalProbePath = join(directory, 'original-probe.json');
  await import('node:fs/promises').then(({ writeFile }) => writeFile(optimizedPath, compressedWebp));
  const [optimizedMetadata, originalMetadata] = await Promise.all([
    runProcess('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,nb_read_frames', '-of', 'json', optimizedPath]),
    runProcess('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,nb_read_frames', '-of', 'json', animatedWebpPath]),
  ]);
  const optimizedStream = JSON.parse(optimizedMetadata.stdout).streams[0];
  const originalStream = JSON.parse(originalMetadata.stdout).streams[0];
  assert.equal(optimizedStream.width, originalStream.width, 'WebP width must be preserved.');
  assert.equal(optimizedStream.height, originalStream.height, 'WebP height must be preserved.');
  assert.equal(Number(optimizedStream.nb_read_frames), Number(originalStream.nb_read_frames), 'Animation frame count must be preserved.');

  console.log('Sticker watermark media integration passed: OGG Opus passthrough, M4A conversion, oversized Opus compression, and quality-first animated WebP compression.');

} finally {
  await rm(directory, { recursive: true, force: true }).catch(() => {});
}
