import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { toChannelSoundSticker, toChannelSoundStickerFromBuffers } from '../services/media/channel-sound-sticker.js';
import {
  runProcess,
  encodeSoundStickerWebp,
  soundStickerProfiles,
  selectSoundStickerProfileIndex,
  soundStickerProfileAttemptIndexes,
  MAX_ANIMATED_STICKER_SECONDS,
  MAX_SOUND_STICKER_AUDIO_SECONDS,
  SOUND_STICKER_AUDIO_TARGET_SECONDS,
  MAX_SOUND_STICKER_AUDIO_BYTES,
} from '../services/media/ffmpeg.js';

const directory = await mkdtemp(join(tmpdir(), 'skyverse-sound-duration-'));
const imagePath = join(directory, 'visual.png');
const audioPath = join(directory, 'source-audio.ogg');
const videoPath = join(directory, 'source-video.mp4');
const complexVideoPath = join(directory, 'complex-source-video.mp4');

try {
  const fastProfiles = soundStickerProfiles(10, { sourceFps: 30 });
  const longProfiles = soundStickerProfiles(30, { sourceFps: 30 });
  assert.equal(longProfiles[0].fps, 6, 'A 30-second animated visual must stay within the 180-frame budget.');
  assert.equal(fastProfiles.length, 8, 'Sound Sticker must use a bounded adaptive profile ladder.');
  assert.deepEqual(soundStickerProfileAttemptIndexes(0, fastProfiles.length), [0, 1, 2, 3, 4, 5, 6, 7],
    'A fast selection must still reach fallback and emergency profiles when the full clip exceeds the limit.');
  assert.deepEqual(soundStickerProfileAttemptIndexes(1, fastProfiles.length), [1, 2, 3, 4, 5, 6, 7],
    'A fallback selection must still reach the emergency profile.');
  assert.deepEqual(soundStickerProfileAttemptIndexes(2, fastProfiles.length), [2, 3, 4, 5, 6, 7],
    'An emergency selection must not retry higher-cost profiles.');
  assert.deepEqual(soundStickerProfileAttemptIndexes(7, fastProfiles.length), [7],
    'The minimum profile must be the final bounded fallback.');
  assert.deepEqual(soundStickerProfileAttemptIndexes(0, 0), [],
    'An empty profile list must not schedule render attempts.');
  assert.deepEqual(
    fastProfiles[0],
    { size: 320, fps: 12, quality: 40, compressionLevel: 0, mode: 'fast' },
    'Default Sound Sticker encoding must start at a lightweight 320px/12fps profile.',
  );
  assert.ok(fastProfiles[1].size < fastProfiles[0].size && fastProfiles[1].fps < fastProfiles[0].fps,
    'Fallback must lower resolution and FPS before a full retry.');
  assert.equal(selectSoundStickerProfileIndex({ sampleBytes: null, estimatedBytes: null, maxBytes: 500 * 1024 }), 1,
    'A failed/truncated sample must select normal fallback instead of emergency quality.');
  assert.equal(selectSoundStickerProfileIndex({ sampleBytes: 40 * 1024, estimatedBytes: 200 * 1024, maxBytes: 500 * 1024 }), 0);
  assert.equal(selectSoundStickerProfileIndex({ sampleBytes: 80 * 1024, estimatedBytes: 400 * 1024, maxBytes: 500 * 1024 }), 1);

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

  await runProcess('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
    '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=15:duration=83',
    '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=48000:duration=83',
    '-map', '0:v:0', '-map', '1:a:0',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '30',
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '64k',
    '-shortest', '-movflags', '+faststart',
    videoPath,
  ], { timeoutMs: 30_000, queueWaitTimeoutMs: 15_000 });

  // A deliberately high-detail 15-second source exercises the recovery
  // profiles that older three-step encoding could not reach.
  await runProcess('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
    '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=12:duration=15,noise=alls=55:allf=t+u',
    '-an', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '24',
    '-pix_fmt', 'yuv420p', complexVideoPath,
  ], { timeoutMs: 30_000, queueWaitTimeoutMs: 15_000 });
  const complexOutput = await encodeSoundStickerWebp(
    complexVideoPath,
    join(directory, 'complex-sound-sticker.webp'),
    15,
    { sourceFps: 12, maxBytes: 500 * 1024 - 2048 },
  );
  assert.ok(complexOutput.sticker.length > 16 && complexOutput.sticker.length <= 500 * 1024 - 2048,
    'High-detail Sound Sticker video must reach a WebP profile below the reserved 500 KB limit.');
  assert.ok(complexOutput.attempts >= 1 && complexOutput.attempts <= 8,
    'High-detail Sound Sticker recovery must remain within the eight-profile bound.');
  assert.ok(complexOutput.profile.size <= 320 && complexOutput.profile.fps <= 12,
    'High-detail Sound Sticker must report the actual profile used for its successful render.');

  const video = await readFile(videoPath);
  const videoProbe = await runProcess('ffprobe', [
    '-v', 'error', '-show_entries', 'format=duration', '-of', 'json', videoPath,
  ]);
  const videoDuration = Number(JSON.parse(videoProbe.stdout).format?.duration);
  assert.ok(videoDuration >= 82 && videoDuration <= 84, 'Regression fixture must represent a 1:23 source video.');

  const directVideoOutput = await toChannelSoundSticker(video, {
    chatType: 'group',
    separateAudio: true,
  });
  assert.ok(directVideoOutput.sticker.length > 16 && directVideoOutput.sticker.length <= 500 * 1024,
    'An 83-second source video must produce a WhatsApp-sized animated WebP.');
  assert.ok(directVideoOutput.audio.length > 100 && directVideoOutput.audio.length <= MAX_SOUND_STICKER_AUDIO_BYTES,
    'A long source video must retain its Opus audio.');
  assert.ok(directVideoOutput.stickerSeconds > 29.5 && directVideoOutput.stickerSeconds <= MAX_ANIMATED_STICKER_SECONDS + 0.12,
    'An 83-second source must keep its animated visual within 30 seconds.');
  assert.ok(directVideoOutput.audioSeconds > 29
    && directVideoOutput.audioSeconds <= SOUND_STICKER_AUDIO_TARGET_SECONDS + 0.1,
    'An 83-second source must trim audio below Baileys native 30-second rejection threshold.');
  assert.equal(directVideoOutput.audioLimitSeconds, SOUND_STICKER_AUDIO_TARGET_SECONDS);
  assert.equal(directVideoOutput.stickerTrimmed, true, 'Visual trim must be reported for a long source video.');
  assert.equal(directVideoOutput.audioTrimmed, true, 'Audio trim must be reported for a long source video.');
  assert.ok(directVideoOutput.audioSeconds <= MAX_SOUND_STICKER_AUDIO_SECONDS,
    'Encoded Sound Sticker audio must never exceed Baileys hard limit.');
  assert.ok(directVideoOutput.resolution <= 384 && directVideoOutput.fps <= 6,
    'Direct video input must use the reduced-resolution, reduced-FPS preset.');
  assert.ok(directVideoOutput.fullRenderAttempts >= 1 && directVideoOutput.fullRenderAttempts <= 8,
    'Direct video input must use no more than the eight bounded adaptive visual profiles.');
  const directProcesses = directVideoOutput.performance?.processes ?? [];
  const directAudioIndex = directProcesses.findIndex((item) => item.label === 'sound-sticker-audio-encode');
  const directVisualSampleIndex = directProcesses.findIndex((item) => item.label === 'sound-sticker-visual-sample');
  assert.ok(directAudioIndex >= 0 && directVisualSampleIndex > directAudioIndex,
    'Direct video input must encode audio before visual WebP to avoid CPU contention.');
  assert.ok(Number.isFinite(directVideoOutput.performance?.ffmpegQueueWaitMs),
    'Direct video timing must include FFmpeg process-slot wait time.');

  const groupOutput = await toChannelSoundStickerFromBuffers(image, audio, { chatType: 'group' });
  assert.ok(groupOutput.sticker.length > 16 && groupOutput.sticker.length <= 500 * 1024);
  assert.ok(groupOutput.audio.length > 100 && groupOutput.audio.length <= MAX_SOUND_STICKER_AUDIO_BYTES);
  assert.ok(groupOutput.audioSeconds > 29 && groupOutput.audioSeconds <= SOUND_STICKER_AUDIO_TARGET_SECONDS + 0.1);
  assert.ok(groupOutput.stickerSeconds > 5 && groupOutput.stickerSeconds <= 6.2);
  assert.equal(groupOutput.audioLimitSeconds, SOUND_STICKER_AUDIO_TARGET_SECONDS);
  assert.equal(groupOutput.audioTrimmed, true);
  assert.ok(groupOutput.audioSeconds <= MAX_SOUND_STICKER_AUDIO_SECONDS);
  assert.ok(groupOutput.fullRenderAttempts >= 1 && groupOutput.fullRenderAttempts <= 8,
    'Fast Sound Sticker encoding must stay within the eight-profile adaptive retry ladder.');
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
  assert.ok(channelOutput.audio.length > 100 && channelOutput.audio.length <= MAX_SOUND_STICKER_AUDIO_BYTES);
  assert.ok(channelOutput.audioSeconds > 9 && channelOutput.audioSeconds <= 10.5);
  assert.ok(channelOutput.stickerSeconds > 5 && channelOutput.stickerSeconds <= 6.2);
  assert.equal(channelOutput.audioLimitSeconds, 10);

  console.log('Sound Sticker duration smoke passed: 83-second input visual is capped at 30s and audio stays below Baileys 30s; channel audio policy remains capped.');
} finally {
  await rm(directory, { recursive: true, force: true }).catch(() => {});
}
