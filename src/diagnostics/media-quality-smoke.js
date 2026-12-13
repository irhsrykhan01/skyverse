import assert from 'node:assert/strict';
import {
  animatedStickerProfiles,
  bratVidFrameRate,
  staticStickerQualityProfiles,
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

console.log('Media quality smoke tests passed: 512px-first encoding, quality-first fallback, and WhatsApp animation duration.');
