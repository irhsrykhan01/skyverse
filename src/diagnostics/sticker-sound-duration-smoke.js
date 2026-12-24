import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { toChannelSoundStickerFromBuffers } from '../services/media/channel-sound-sticker.js';
import { runProcess, soundStickerProfiles } from '../services/media/ffmpeg.js';

const directory = await mkdtemp(join(tmpdir(), 'skyverse-sound-duration-'));
const imagePath = join(directory, 'visual.png');
const audioPath = join(directory, 'source-audio.ogg');

try {
  const fastProfiles = soundStickerProfiles(10, { sourceFps: 30 });
  assert.equal(fastProfiles.length, 3, 'Sound Sticker must use a short bounded fast-profile list.');
  assert.deepEqual(
    fastProfiles[0],
    { size: 320, fps: 12, quality: 40, compressionLevel: 0, mode: 'fast' },
    'Default Sound Sticker encoding must start at a lightweight 320px/12fps profile.',
  );
  assert.ok(fastProfiles[1].size < fastProfiles[0].size && fastProfiles[1].fps < fastProfiles[0].fps,
    'Fallback must lower resolution and FPS before a full retry.');

  let processMetric = null;
  await runProcess('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
    '-f', 'lavfi', '-i', 'color=c=black:s=16x16:d=0.1',
    '-frames:v', '1', join(directory, 'metrics-test.png'),
  ], {
    timeoutMs: 15_000,
    metricLabel: 'sound-sticker-metrics-smoke',
    onMetrics: (metrics) => { processMetric = metrics; },
  });
  assert.equal(processMetric?.label, 'sound-sticker-metrics-smoke');
  assert.equal(processMetric?.status, 'success');
  assert.ok(Number.isFinite(processMetric?.queueWaitMs) && processMetric.queueWaitMs >= 0);
  assert.ok(Number.isFinite(processMetric?.executionMs) && processMetric.executionMs >= 0);

  await runProcess('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
    '-f', 'lavfi', '-i', 'color=c=blue:s=256x256:r=1',
    '-frames:v', '1', imagePath,
  ], { timeoutMs: 15_000 });

  await runProcess('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
    '-t', '50',
    '-af', 'aresample=48000:async=1:first_pts=0',
    '-c:a', 'libopus', '-b:a', '24k', '-ar', '48000', '-ac', '1',
    '-f', 'ogg', audioPath,
  ], { timeoutMs: 20_000 });

  const image = await readFile(imagePath);
  const audio = await readFile(audioPath);
  const groupOutput = await toChannelSoundStickerFromBuffers(image, audio, { chatType: 'group' });
  assert.ok(groupOutput.sticker.length > 16 && groupOutput.sticker.length <= 500 * 1024);
  assert.ok(groupOutput.audio.length > 100 && groupOutput.audio.length <= 256 * 1024);
  assert.ok(groupOutput.audioSeconds > 44 && groupOutput.audioSeconds <= 45.5);
  assert.ok(groupOutput.stickerSeconds > 5 && groupOutput.stickerSeconds <= 6.2);
  assert.equal(groupOutput.audioLimitSeconds, 45);
  assert.ok(groupOutput.fullRenderAttempts >= 1 && groupOutput.fullRenderAttempts <= 2,
    'Fast Sound Sticker encoding must perform no more than two full renders.');
  assert.ok(groupOutput.resolution <= 320 && groupOutput.fps <= 12,
    'Fast Sound Sticker output must use the reduced-resolution/reduced-FPS preset.');
  assert.ok(groupOutput.performance?.processes?.some((item) => item.label === 'sound-sticker-audio-encode'),
    'Timing diagnostics must include the Opus encode stage.');
  assert.ok(groupOutput.performance?.processes?.some((item) => item.label === 'sound-sticker-visual-sample'),
    'Timing diagnostics must include the visual sample stage.');
  const audioEncodeIndex = groupOutput.performance.processes.findIndex((item) => item.label === 'sound-sticker-audio-encode');
  const visualSampleIndex = groupOutput.performance.processes.findIndex((item) => item.label === 'sound-sticker-visual-sample');
  assert.ok(audioEncodeIndex >= 0 && visualSampleIndex > audioEncodeIndex,
    'Audio encoding must finish before visual encoding starts to avoid CPU contention.');

  const channelOutput = await toChannelSoundStickerFromBuffers(image, audio, { chatType: 'channel' });
  assert.ok(channelOutput.sticker.length > 16 && channelOutput.sticker.length <= 500 * 1024);
  assert.ok(channelOutput.audio.length > 100 && channelOutput.audio.length <= 256 * 1024);
  assert.ok(channelOutput.audioSeconds > 9 && channelOutput.audioSeconds <= 10.5);
  assert.ok(channelOutput.stickerSeconds > 5 && channelOutput.stickerSeconds <= 6.2);
  assert.equal(channelOutput.audioLimitSeconds, 10);

  console.log('Sound Sticker duration smoke passed: separate audio retains up to 45s in groups and is capped at 10s in newsletters; visual remains six seconds.');
} finally {
  await rm(directory, { recursive: true, force: true }).catch(() => {});
}
