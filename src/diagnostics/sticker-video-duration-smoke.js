import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runProcess, trimVideoFileForSticker, MAX_ANIMATED_STICKER_SECONDS } from '../services/media/ffmpeg.js';

const directory = await mkdtemp(join(tmpdir(), 'skyverse-sticker-video-duration-'));
const sourcePath = join(directory, 'source.mp4');
const trimmedPath = join(directory, 'trimmed.mkv');

try {
  await runProcess('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
    '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
    '-t', '12',
    '-metadata', 'title=source-metadata-must-be-removed',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-shortest', sourcePath,
  ], { timeoutMs: 30_000 });

  const sourceProbe = await runProcess('ffprobe', [
    '-v', 'error', '-show_entries', 'format=duration:stream=codec_type', '-of', 'json', sourcePath,
  ]);
  const sourceMetadata = JSON.parse(sourceProbe.stdout);
  assert.ok(Number(sourceMetadata.format.duration) > MAX_ANIMATED_STICKER_SECONDS);
  assert.ok(sourceMetadata.streams.some((stream) => stream.codec_type === 'audio'));

  const result = await trimVideoFileForSticker(sourcePath, trimmedPath, 10);
  assert.ok(result.duration > 9.5 && result.duration <= MAX_ANIMATED_STICKER_SECONDS + 0.12,
    'Pre-trimmed source must not exceed the official 10-second animation limit.');

  const trimmedProbe = await runProcess('ffprobe', [
    '-v', 'error',
    '-show_entries', 'format=duration:format_tags=title:stream=codec_type,codec_name,width,height,r_frame_rate',
    '-of', 'json', trimmedPath,
  ]);
  const trimmedMetadata = JSON.parse(trimmedProbe.stdout);
  assert.ok(Number(trimmedMetadata.format.duration) <= MAX_ANIMATED_STICKER_SECONDS + 0.12);
  assert.deepEqual(trimmedMetadata.streams.map((stream) => stream.codec_type), ['video']);
  assert.equal(trimmedMetadata.format.tags?.title, undefined);
  assert.equal(trimmedMetadata.streams[0].codec_name, 'h264');
  console.log('Sticker video duration smoke passed: raw video pre-trim, stream-copy, audio/metadata removal, 10-second cap.');
} finally {
  await rm(directory, { recursive: true, force: true }).catch(() => {});
}
