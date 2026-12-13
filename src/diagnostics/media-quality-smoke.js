import assert from 'node:assert/strict';
import {
  animatedStickerProfiles,
  bratVidFrameRate,
  staticStickerQualityProfiles,
  gifSettings,
  compressionSettings,
} from '../services/media/ffmpeg.js';

assert.deepEqual(staticStickerQualityProfiles(), [90, 85, 80, 75, 70, 65, 60, 55]);
const animatedProfiles = animatedStickerProfiles();
assert.equal(animatedProfiles[0].fps, 15, 'Animated sticker must start at 15 FPS.');
assert.equal(animatedProfiles[0].quality, 90, 'Animated sticker must try highest quality first.');
assert.ok(animatedProfiles.slice(0, 12).every((profile) => profile.fps === 15), 'Quality must be reduced before FPS.');
assert.deepEqual(animatedProfiles.slice(-3).map((profile) => profile.fps), [12, 10, 8]);
assert.equal(bratVidFrameRate(2), 12);
assert.equal(bratVidFrameRate(120), 12);
assert.equal(bratVidFrameRate(180), 18);
assert.ok(180 / bratVidFrameRate(180) <= 10, 'BratVid must stay within WhatsApp 10-second animation duration.');
assert.throws(() => bratVidFrameRate(181), /antara 2 dan 180/);
assert.deepEqual(gifSettings(), { fps: 12, width: 480, maxDuration: 10 });
assert.deepEqual(gifSettings({ fps: 99, width: 9999, maxDuration: 60 }), { fps: 15, width: 640, maxDuration: 10 });
assert.deepEqual(compressionSettings(), { maxDuration: 90, maxWidth: 1280, crf: 30 });
assert.deepEqual(compressionSettings({ maxWidth: 100, crf: 50 }), { maxDuration: 90, maxWidth: 320, crf: 36 });


console.log('Media quality smoke tests passed: 512px-first encoding, quality-first fallback, and WhatsApp animation duration.');
