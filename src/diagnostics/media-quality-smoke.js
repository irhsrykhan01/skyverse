import assert from 'node:assert/strict';
import { createCommandRegistry } from '../commands/registry.js';
import { buildMediaPayload } from '../message/context.js';
import { renderAttpFrames, ATTP_MAX_TEXT_LENGTH, ATTP_FRAME_COUNT } from '../platform/whatsapp/attp-canvas.js';
import {
  animatedStickerProfiles,
  frameRateForStickerDuration,
  soundStickerProfiles,
  selectSoundStickerProfileIndex,
  soundStickerAudioSettings,
  MAX_ANIMATED_STICKER_SECONDS,
  MAX_SOUND_STICKER_AUDIO_SECONDS,
  SOUND_STICKER_AUDIO_TARGET_SECONDS,
  trimVideoFileForSticker,
  MEDIA_OPERATION_TIMEOUTS,
  bratVidFrameRate,
  staticStickerQualityProfiles,
  staticStickerResolutionProfiles,
  gifSettings,
  compressionSettings,
  compressionProfiles,
  getMediaProcessStats,
  toGif,
  toGifPlayback,
  toCompress,
  runProcess,
} from '../services/media/ffmpeg.js';

assert.deepEqual(staticStickerQualityProfiles(), [90, 85, 80, 75, 70, 65, 60, 55]);
assert.deepEqual(staticStickerResolutionProfiles(), [512, 384, 320, 256]);
const animatedProfiles = animatedStickerProfiles(10);
const thirtySecondAnimatedProfiles = animatedStickerProfiles(30);
assert.equal(thirtySecondAnimatedProfiles[0].fps, 6, 'A 30-second sticker must fit the 180-frame budget.');
assert.equal(thirtySecondAnimatedProfiles[0].size, 384, 'Long animated stickers must start with the bounded 384px profile.');
assert.equal(animatedProfiles[0].fps, 18, 'A 10-second sticker must fit the 180-frame budget.');
assert.equal(animatedProfiles[0].quality, 90, 'Animated sticker must try highest quality first.');
assert.ok(animatedProfiles.slice(0, 15).every((profile) => profile.fps === 18), 'Quality must be reduced before FPS.');
assert.deepEqual(animatedProfiles.slice(0, 15).map((profile) => profile.size), Array(15).fill(512));
assert.deepEqual(animatedProfiles.slice(15, 18).map((profile) => profile.fps), [16, 14, 12]);
assert.equal(frameRateForStickerDuration(6, 30), 30);
assert.equal(frameRateForStickerDuration(6, 15), 15, 'Source FPS must not be upsampled.');
assert.equal(frameRateForStickerDuration(10, 60), 18);
assert.equal(animatedStickerProfiles(6, { sourceFps: 30 })[0].fps, 30);
const fastSoundProfiles = soundStickerProfiles(6, { sourceFps: 24 });
assert.equal(fastSoundProfiles.length, 8, 'Sound Sticker must have a bounded eight-step recovery ladder.');
assert.equal(fastSoundProfiles[0].fps, 12);
assert.equal(fastSoundProfiles[0].size, 320);
assert.equal(fastSoundProfiles[0].compressionLevel, 0);
assert.ok(fastSoundProfiles[1].fps < fastSoundProfiles[0].fps
  && fastSoundProfiles[1].size < fastSoundProfiles[0].size);
assert.deepEqual(fastSoundProfiles.map((profile) => profile.mode),
  ['fast', 'fallback', 'emergency', 'detail', 'efficient', 'compact', 'tiny', 'minimum']);
assert.ok(fastSoundProfiles.every((profile, index) => index === 0
  || profile.size <= fastSoundProfiles[index - 1].size
  && profile.fps <= fastSoundProfiles[index - 1].fps
  && profile.quality <= fastSoundProfiles[index - 1].quality),
  'Each Sound Sticker recovery profile must be no more expensive than the previous profile.');
assert.equal(selectSoundStickerProfileIndex({ sampleBytes: null, estimatedBytes: null, maxBytes: 500 * 1024 }), 1,
  'Failed samples must not bypass the normal quality fallback.');
assert.equal(MAX_SOUND_STICKER_AUDIO_SECONDS, 30, 'Baileys native sound sticker hard limit must remain 30 seconds.');
assert.equal(SOUND_STICKER_AUDIO_TARGET_SECONDS, 29.5, 'Sound Sticker encoder must keep 0.5 seconds of validation headroom.');
assert.equal(soundStickerAudioSettings({ sourceDuration: 35, chatType: 'group' }).duration, SOUND_STICKER_AUDIO_TARGET_SECONDS);
assert.equal(soundStickerAudioSettings({ sourceDuration: 45, chatType: 'group', mode: 'separate' }).duration, SOUND_STICKER_AUDIO_TARGET_SECONDS);
assert.equal(soundStickerAudioSettings({ sourceDuration: 45, chatType: 'channel', mode: 'separate' }).duration, 10);
assert.equal(MAX_ANIMATED_STICKER_SECONDS, 30, 'Animated sticker output must follow the 30-second Baileys-compatible policy.');
assert.equal(typeof trimVideoFileForSticker, 'function', 'Raw-video pre-trim helper must be available.');
assert.deepEqual(animatedProfiles.slice(-3).map((profile) => profile.size), [384, 320, 256]);
assert.equal(MEDIA_OPERATION_TIMEOUTS.staticStickerMs, 45_000, 'Static sticker adaptive encoding must have a bounded total runtime.');
assert.equal(MEDIA_OPERATION_TIMEOUTS.animatedStickerMs, 90_000, 'Animated sticker encoding must have a bounded 90-second runtime.');
assert.equal(MEDIA_OPERATION_TIMEOUTS.soundStickerMs, 90_000, 'Sound sticker adaptive encoding must have a bounded 90-second runtime.');
assert.equal(MEDIA_OPERATION_TIMEOUTS.mediaDownloadMs, 45_000, 'WhatsApp media download must not hang indefinitely.');
assert.equal(MEDIA_OPERATION_TIMEOUTS.mediaQueueWaitMs, 15_000, 'Media jobs must have a bounded queue wait.');
assert.equal(bratVidFrameRate(2), 12);
assert.equal(bratVidFrameRate(120), 12);
assert.equal(bratVidFrameRate(180), 18);
assert.ok(180 / bratVidFrameRate(180) <= 10, 'BratVid must stay within WhatsApp 10-second animation duration.');
assert.throws(() => bratVidFrameRate(181), /antara 2 dan 180/);
assert.deepEqual(gifSettings(), { fps: 12, width: 480, maxDuration: 10 });
assert.deepEqual(gifSettings({ fps: 99, width: 9999, maxDuration: 60 }), { fps: 15, width: 640, maxDuration: 10 });
assert.deepEqual(compressionSettings(), { maxDuration: 90, maxWidth: 1280, crf: 30 });
assert.deepEqual(compressionSettings({ maxWidth: 100, crf: 50 }), { maxDuration: 90, maxWidth: 320, crf: 36 });
const adaptiveProfiles = compressionProfiles({ maxWidth: 1280, crf: 30 });
assert.deepEqual(adaptiveProfiles.slice(0, 3), [
  { maxWidth: 1280, crf: 30 },
  { maxWidth: 1280, crf: 33 },
  { maxWidth: 1280, crf: 36 },
], 'Compression must increase bitrate reduction before downscaling resolution.');
assert.deepEqual(adaptiveProfiles.slice(3).map((profile) => profile.maxWidth), [960, 720, 480]);



const processStats = getMediaProcessStats();
assert.equal(typeof processStats.active, 'number');
assert.equal(typeof processStats.waiting, 'number');
assert.ok(processStats.active >= 0 && processStats.active <= processStats.maxActive, 'FFmpeg active process count exceeded its configured bound.');
assert.ok(processStats.waiting >= 0 && processStats.waiting <= processStats.maxWaiting, 'FFmpeg waiting queue exceeded its configured bound.');
assert.equal(typeof toGif, 'function');
assert.equal(typeof toGifPlayback, 'function');
assert.equal(typeof toCompress, 'function');
const gifVideoBuffer = Buffer.from('0123456789abcdef');
const gifPayload = buildMediaPayload(gifVideoBuffer, 'gif');
assert.equal(gifPayload.video, gifVideoBuffer, 'GIF playback must be sent as an MP4 video payload.');
assert.equal(gifPayload.mimetype, 'video/mp4');
assert.equal(gifPayload.gifPlayback, true, 'WhatsApp must receive the gifPlayback flag.');
assert.equal(Object.hasOwn(gifPayload, 'document'), false, 'GIF playback must not be sent as a document.');
assert.throws(() => buildMediaPayload(Buffer.from('tiny'), 'gif'), /kosong atau tidak valid/);

// The FFmpeg worker must enforce its active-process limit and expire queued jobs.
const workerJobs = [
  runProcess(process.execPath, ['-e', 'setTimeout(() => process.exit(0), 120)']),
  runProcess(process.execPath, ['-e', 'setTimeout(() => process.exit(0), 120)']),
];
let queueTimeoutRejected = false;
try {
  await runProcess(process.execPath, ['-e', 'process.exit(0)'], {
    timeoutMs: 1000,
    queueWaitTimeoutMs: 10,
  });
} catch (error) {
  queueTimeoutRejected = /antrean pemrosesan media terlalu lama/i.test(error?.message ?? '');
}
assert.equal(queueTimeoutRejected, true, 'A media job waiting beyond its queue deadline must be rejected.');
await Promise.all(workerJobs);
let processTimeoutRejected = false;
try {
  await runProcess(process.execPath, ['-e', 'setTimeout(() => process.exit(0), 200)'], {
    timeoutMs: 10,
    queueWaitTimeoutMs: 1000,
  });
} catch (error) {
  processTimeoutRejected = /melewati batas waktu 1 detik/i.test(error?.message ?? '');
}
assert.equal(processTimeoutRejected, true, 'A child process exceeding its runtime deadline must be terminated.');
const drainedWorkerStats = getMediaProcessStats();
assert.equal(drainedWorkerStats.active, 0, 'FFmpeg worker slots must be released after child processes exit or time out.');
assert.equal(drainedWorkerStats.waiting, 0, 'Expired FFmpeg jobs must be removed from the queue.');

const registry = await createCommandRegistry();
for (const name of ['attp', 'togif', 'compress']) {
  assert.ok(registry.resolve(name), `New media command .${name} must be registered.`);
}
assert.equal(ATTP_FRAME_COUNT, 12);
assert.equal(renderAttpFrames('SkyVerse').length, ATTP_FRAME_COUNT);
assert.throws(() => renderAttpFrames(' '), /teks/i);
assert.throws(() => renderAttpFrames('x'.repeat(ATTP_MAX_TEXT_LENGTH + 1)), /maksimal/i);

console.log('Media quality smoke tests passed: WhatsApp GIF playback payload, speed-first Sound Sticker profiles, bounded fast fallbacks, and animation duration.');
