import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { streamToBuffer } from '../utils/stream-buffer.js';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runProcess, MAX_SOUND_STICKER_AUDIO_SECONDS, SOUND_STICKER_AUDIO_TARGET_SECONDS } from '../services/media/ffmpeg.js';
import { ensureStickerOpusAudio, ensureStickerWebpSize, sendWatermarkedSoundSticker } from '../commands/sticker/stickerwatermark.js';
import { addExif, parseStickerExif, readStickerMetadata, rewriteStickerExif } from '../services/media/sticker-metadata.js';
import { injectStickerExif } from '../services/media/sticker-exif.js';

const directory = await mkdtemp(join(tmpdir(), 'skyverse-stickerwatermark-media-test-'));
const opusPath = join(directory, 'source.ogg');
const m4aPath = join(directory, 'source.m4a');
const oversizedOpusPath = join(directory, 'oversized.ogg');
const animatedWebpPath = join(directory, 'animated.webp');
const frameDirectory = join(directory, 'frames');
const smallAnimatedWebpPath = join(directory, 'small-animated.webp');

function parseAnimatedWebpInfo(output) {
  const canvasMatch = output.match(/Canvas size:\s*(\d+)\s*x\s*(\d+)/i);
  const frameCountMatch = output.match(/Number of frames:\s*(\d+)/i);
  assert.ok(canvasMatch, 'Animated WebP container must expose its canvas dimensions.');
  assert.ok(frameCountMatch, 'Animated WebP container must expose its frame count.');
  return {
    width: Number(canvasMatch[1]),
    height: Number(canvasMatch[2]),
    frameCount: Number(frameCountMatch[1]),
  };
}

function readUInt24LE(buffer, offset) {
  return buffer[offset] | (buffer[offset + 1] << 8) | (buffer[offset + 2] << 16);
}

function parseAnimatedWebpBuffer(buffer) {
  let width = null;
  let height = null;
  let frames = 0;
  let offset = 12;

  while (offset + 8 <= buffer.length) {
    const type = buffer.subarray(offset, offset + 4).toString('ascii');
    const size = buffer.readUInt32LE(offset + 4);
    const payloadOffset = offset + 8;
    const end = payloadOffset + size;
    assert.ok(end <= buffer.length, 'WebP chunk must remain inside the RIFF container.');

    if (type === 'VP8X') {
      assert.ok(size >= 10, 'VP8X header must include canvas dimensions.');
      width = readUInt24LE(buffer, payloadOffset + 4) + 1;
      height = readUInt24LE(buffer, payloadOffset + 7) + 1;
    } else if (type === 'ANMF') {
      frames += 1;
    }
    offset = end + (size & 1);
  }

  assert.ok(Number.isInteger(width) && Number.isInteger(height), 'Animated WebP must expose its canvas dimensions.');
  return { width, height, frameCount: frames };
}

function getChunkPayloads(buffer, wantedType) {
  const payloads = [];
  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const type = buffer.subarray(offset, offset + 4).toString('ascii');
    const size = buffer.readUInt32LE(offset + 4);
    const end = offset + 8 + size;
    assert.ok(end <= buffer.length, 'WebP chunk must remain inside the RIFF container.');
    if (type === wantedType) payloads.push(Buffer.from(buffer.subarray(offset + 8, end)));
    offset = end + (size & 1);
  }
  return payloads;
}

function countAnimationFrames(buffer) {
  let offset = 12;
  let frames = 0;
  while (offset + 8 <= buffer.length) {
    const type = buffer.subarray(offset, offset + 4).toString('ascii');
    const size = buffer.readUInt32LE(offset + 4);
    const end = offset + 8 + size;
    assert.ok(end <= buffer.length, 'WebP chunk must remain inside the RIFF container.');
    if (type === 'ANMF') frames += 1;
    offset = end + (size & 1);
  }
  return frames;
}

async function decodeAnimatedWebpFrames(filePath, outputDirectory, prefix) {
  await mkdir(outputDirectory, { recursive: true });
  await runProcess('anim_dump', [
    '-folder', outputDirectory,
    '-prefix', prefix,
    filePath,
  ], { timeoutMs: 30_000, queueWaitTimeoutMs: 10_000 });
  return (await readdir(outputDirectory))
    .filter((name) => name.startsWith(prefix) && name.endsWith('.png'))
    .length;
}

try {
  const validStreamBuffer = await streamToBuffer(
    Readable.from([Buffer.from('SkyVerse stream smoke')]),
    128,
    'Valid stream',
    { timeoutMs: 1_000 },
  );
  assert.equal(validStreamBuffer.toString(), 'SkyVerse stream smoke', 'Stream reader must preserve valid content.');

  const oversizedStream = Readable.from([Buffer.alloc(32)]);
  await assert.rejects(
    streamToBuffer(oversizedStream, 16, 'Oversized stream', { timeoutMs: 1_000 }),
    /melebihi batas ukuran/i,
    'Oversized media streams must be rejected.',
  );
  assert.equal(oversizedStream.destroyed, true, 'Oversized streams must be destroyed immediately.');

  const stalledStream = new Readable({ read() {} });
  await assert.rejects(
    streamToBuffer(stalledStream, 128, 'Stalled stream', { timeoutMs: 30 }),
    /melewati batas waktu/i,
    'A stalled media stream must fail within its configured deadline.',
  );
  assert.equal(stalledStream.destroyed, true, 'Timed-out media streams must be destroyed.');

  const bigEndianMetadata = {
    'sticker-pack-name': 'Big-endian pack',
    'sticker-pack-publisher': 'Big-endian author',
    'sound-sha256': 'big-endian-hash',
  };
  const bigEndianJson = Buffer.from(JSON.stringify(bigEndianMetadata), 'utf8');
  const bigEndianExif = Buffer.alloc(22 + bigEndianJson.length);
  bigEndianExif.write('MM', 0, 'ascii');
  bigEndianExif.writeUInt16BE(42, 2);
  bigEndianExif.writeUInt32BE(8, 4);
  bigEndianExif.writeUInt16BE(1, 8);
  bigEndianExif.writeUInt16BE(0x5741, 10);
  bigEndianExif.writeUInt16BE(7, 12);
  bigEndianExif.writeUInt32BE(bigEndianJson.length, 14);
  bigEndianExif.writeUInt32BE(22, 18);
  bigEndianJson.copy(bigEndianExif, 22);
  assert.deepEqual(parseStickerExif(bigEndianExif), bigEndianMetadata, 'Parser must support big-endian WhatsApp EXIF tag 0x5741.');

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
  assert.equal(preserved.audioReencoded, false, 'Valid in-limit OGG Opus must not be re-encoded.');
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
  assert.equal(converted.audioReencoded, true, 'Non-Opus input must report that it was re-encoded.');
  assert.equal(converted.audioBuffer.subarray(0, 4).toString('ascii'), 'OggS');
  assert.ok(converted.audioBuffer.subarray(0, 512).includes(Buffer.from('OpusHead')));
  assert.equal(converted.mimetype, 'audio/ogg; codecs=opus');
  assert.ok(Number.isInteger(converted.durationSeconds) && converted.durationSeconds >= 1);
  assert.ok(converted.audioBuffer.length <= 1_000_000);

  await runProcess('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
    '-f', 'lavfi', '-i', 'sine=frequency=660:duration=39',
    '-c:a', 'libopus', '-b:a', '384k', '-ar', '48000', '-ac', '2',
    '-f', 'ogg', oversizedOpusPath,
  ], { timeoutMs: 30_000, queueWaitTimeoutMs: 10_000 });
  const oversizedOpus = await readFile(oversizedOpusPath);
  assert.ok(oversizedOpus.length > 1_000_000, 'Oversized Opus fixture must exercise adaptive audio compression.');
  const compressedAudio = await ensureStickerOpusAudio(oversizedOpus);
  assert.ok(compressedAudio.audioBuffer.length <= 1_000_000, 'Oversized Opus must be reduced below the WhatsApp audio limit.');
  assert.equal(compressedAudio.audioBuffer.subarray(0, 4).toString('ascii'), 'OggS');
  assert.ok(compressedAudio.audioBuffer.subarray(0, 512).includes(Buffer.from('OpusHead')));
  assert.ok(compressedAudio.durationSeconds >= 29 && compressedAudio.durationSeconds <= 30,
    'Long original sound sticker audio must be trimmed below Baileys native 30-second limit.');
  assert.ok(compressedAudio.exactDurationSeconds > 29
    && compressedAudio.exactDurationSeconds <= SOUND_STICKER_AUDIO_TARGET_SECONDS + 0.1,
    'Watermark normalization must retain the exact safe Ogg Opus duration.');
  assert.ok(compressedAudio.exactDurationSeconds <= MAX_SOUND_STICKER_AUDIO_SECONDS,
    'Watermark normalization must never pass audio longer than Baileys accepts.');

  // FFmpeg's WebP muxer can emit an invalid animated container on some
  // distro builds. Encode valid still frames, then assemble the animation with
  // Google's WebP muxer so this fixture exercises a standards-compliant ANIM.
  await mkdir(frameDirectory, { recursive: true });
  await runProcess('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
    '-f', 'lavfi', '-i', 'testsrc2=size=512x512:rate=20:duration=5',
    '-an', '-vf', 'fps=20', '-frames:v', '100',
    '-c:v', 'libwebp', '-lossless', '0', '-q:v', '95',
    '-compression_level', '6', join(frameDirectory, 'frame-%03d.webp'),
  ], { timeoutMs: 60_000, queueWaitTimeoutMs: 15_000 });
  const framePaths = (await readdir(frameDirectory))
    .filter((name) => /^frame-\d{3}\.webp$/.test(name))
    .sort()
    .map((name) => join(frameDirectory, name));
  assert.equal(framePaths.length, 100, 'Animated WebP fixture must contain all 100 source frames.');
  const webpmuxArgs = [];
  for (const framePath of framePaths) webpmuxArgs.push('-frame', framePath, '+50');
  webpmuxArgs.push('-loop', '0', '-o', animatedWebpPath);
  await runProcess('webpmux', webpmuxArgs, { timeoutMs: 30_000, queueWaitTimeoutMs: 15_000 });
  // ffprobe reports 0x0 dimensions and incomplete frame counters for some
  // valid animated-WebP streams. Read canvas and frame metadata from libwebp.
  const fixtureInfo = await runProcess('webpmux', ['-info', animatedWebpPath], {
    timeoutMs: 15_000,
    queueWaitTimeoutMs: 10_000,
  });
  const fixtureAnimation = parseAnimatedWebpInfo(fixtureInfo.stdout);
  assert.equal(fixtureAnimation.width, 512, 'Animated WebP canvas width must be 512.');
  assert.equal(fixtureAnimation.height, 512, 'Animated WebP canvas height must be 512.');
  assert.equal(fixtureAnimation.frameCount, 100, 'Animated WebP container must contain 100 frames.');

  // Small animated sound stickers should only need an EXIF rewrite. Hide every
  // system binary during this call so a regression that invokes anim_dump fails.
  const smallWebpmuxArgs = [];
  for (const framePath of framePaths.slice(0, 2)) smallWebpmuxArgs.push('-frame', framePath, '+50');
  smallWebpmuxArgs.push('-loop', '0', '-o', smallAnimatedWebpPath);
  await runProcess('webpmux', smallWebpmuxArgs, { timeoutMs: 20_000, queueWaitTimeoutMs: 10_000 });
  const smallAnimatedGenerated = await injectStickerExif(await readFile(smallAnimatedWebpPath), undefined, undefined, {
    soundSticker: true,
  });
  const generatedSoundMetadata = await readStickerMetadata(smallAnimatedGenerated);
  assert.equal(generatedSoundMetadata['skyverse-sound-sticker'], true,
    'New SkyVerse Sound Stickers must carry a private marker so .swm can fail closed after a restart.');

  const regularAnimatedGenerated = await injectStickerExif(await readFile(smallAnimatedWebpPath));
  const generatedRegularMetadata = await readStickerMetadata(regularAnimatedGenerated);
  assert.equal(Object.hasOwn(generatedRegularMetadata, 'skyverse-sound-sticker'), false,
    'Ordinary stickers must not be marked as Sound Stickers.');

  const smallAnimatedSource = await addExif(await readFile(smallAnimatedWebpPath), {
    packname: 'Original small sound pack',
    author: 'Original small sound author',
    metadata: {
      'sticker-pack-id': 'small-sound-id',
      'sticker-pack-name': 'Original small sound pack',
      'sticker-pack-publisher': 'Original small sound author',
      'sound-sha256': 'stale-small-hash',
      'skyverse-sound-sticker': true,
    },
  });
  const rawStaticUserStickerSource = await readFile(framePaths[0]);
  const staticUserStickerSource = await addExif(rawStaticUserStickerSource, {
    packname: 'User source pack',
    author: 'User source author',
    metadata: { 'sticker-pack-id': 'user-static-id', 'custom-user-field': 'preserve-static' },
  });
  const skyVerseGeneratedSource = regularAnimatedGenerated;
  const userAnimatedSource = await addExif(await readFile(smallAnimatedWebpPath), {
    packname: 'User animated source',
    author: 'User animated author',
    metadata: { 'sticker-pack-id': 'user-animated-id', 'custom-user-field': 'preserve-animation' },
  });
  const originalPath = process.env.PATH;
  let rawStaticUserWatermarked;
  let staticUserWatermarked;
  let userAnimatedWatermarked;
  let skyVerseWatermarked;
  let smallWatermarked;
  try {
    process.env.PATH = directory;
    rawStaticUserWatermarked = await rewriteStickerExif(rawStaticUserStickerSource, {
      packname: 'Raw user static updated',
      author: 'Raw user static author',
    });
    staticUserWatermarked = await rewriteStickerExif(staticUserStickerSource, {
      packname: 'User static updated',
      author: 'User static author',
    });
    userAnimatedWatermarked = await rewriteStickerExif(userAnimatedSource, {
      packname: 'User animated updated',
      author: 'User animated author',
    });
    skyVerseWatermarked = await rewriteStickerExif(skyVerseGeneratedSource, {
      packname: 'SkyVerse generated updated',
      author: 'SkyVerse generated author',
    });
    smallWatermarked = await ensureStickerWebpSize(smallAnimatedSource, {
      packname: 'Updated small sound pack',
      author: 'Updated small sound author',
    });
  } finally {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
  }
  assert.ok(rawStaticUserWatermarked.length > 20, 'User static WebP without EXIF/VP8X must be watermarked with no anim_dump in PATH.');
  assert.equal((await readStickerMetadata(rawStaticUserWatermarked))['sticker-pack-name'], 'Raw user static updated');
  assert.ok(getChunkPayloads(rawStaticUserWatermarked, 'VP8X').length === 1,
    'A static WebP without VP8X must receive one extended header for EXIF metadata.');
  assert.deepEqual(getChunkPayloads(rawStaticUserStickerSource, 'VP8 '), getChunkPayloads(rawStaticUserWatermarked, 'VP8 '),
    'Lossy static image payload must remain byte-identical after EXIF replacement.');
  assert.deepEqual(getChunkPayloads(rawStaticUserStickerSource, 'VP8L'), getChunkPayloads(rawStaticUserWatermarked, 'VP8L'),
    'Lossless static image payload must remain byte-identical after EXIF replacement.');
  assert.ok(staticUserWatermarked.length > 20, 'User-created static WebP must be watermarked with no anim_dump in PATH.');
  assert.equal((await readStickerMetadata(staticUserWatermarked))['sticker-pack-name'], 'User static updated');
  assert.equal((await readStickerMetadata(staticUserWatermarked))['custom-user-field'], 'preserve-static');
  assert.ok(userAnimatedWatermarked.length > 20, 'User animated WebP must be watermarked with no anim_dump in PATH.');
  assert.deepEqual(getChunkPayloads(userAnimatedSource, 'ANMF'), getChunkPayloads(userAnimatedWatermarked, 'ANMF'),
    'User animation frame payloads must remain byte-identical after EXIF replacement.');
  assert.equal((await readStickerMetadata(userAnimatedWatermarked))['sticker-pack-name'], 'User animated updated');
  assert.ok(skyVerseWatermarked.length > 20, 'SkyVerse-generated animated WebP must be watermarked with no anim_dump in PATH.');
  assert.equal(countAnimationFrames(skyVerseWatermarked), 2, 'SkyVerse-generated animation must retain its frame payloads.');
  assert.deepEqual(getChunkPayloads(skyVerseGeneratedSource, 'ANMF'), getChunkPayloads(skyVerseWatermarked, 'ANMF'),
    'SkyVerse-generated animation frame payloads must remain byte-identical after EXIF replacement.');
  assert.equal((await readStickerMetadata(skyVerseWatermarked))['sticker-pack-name'], 'SkyVerse generated updated');
  assert.ok(smallWatermarked.length <= 500 * 1024, 'Small animated sticker must be watermarked without external frame tools.');
  assert.equal(countAnimationFrames(smallWatermarked), 2, 'Small animated sticker must retain both frames.');
  const smallMetadata = await readStickerMetadata(smallWatermarked);
  assert.equal(smallMetadata['sticker-pack-name'], 'Updated small sound pack');
  assert.equal(smallMetadata['skyverse-sound-sticker'], true,
    'Watermarking must preserve the persistent SkyVerse Sound Sticker marker.');
  assert.equal(Object.hasOwn(smallMetadata, 'sound-sha256'), false, 'Small sound sticker must not retain a stale sound hash.');

  // Use libwebp's animation decoder. FFmpeg 8's still-image WebP decoder
  // skips ANIM/ANMF chunks, so FFprobe/FFmpeg frame counters cannot validate
  // animated WebP in this CI environment.
  const fixtureDecodedFrameCount = await decodeAnimatedWebpFrames(
    animatedWebpPath,
    join(directory, 'decoded-source-frames'),
    'source-',
  );
  assert.equal(fixtureDecodedFrameCount, 100, 'Animated WebP fixture must decode all frames.');
  const oversizedWebp = await readFile(animatedWebpPath);

  // Regular sticker: update only pack name and publisher; retain unrelated fields.
  const regularSource = await addExif(oversizedWebp, {
    packname: 'Original regular pack',
    author: 'Original regular author',
    metadata: {
      'sticker-pack-id': 'regular-pack-id',
      'sticker-pack-name': 'Original regular pack',
      'sticker-pack-publisher': 'Original regular author',
      emojis: ['🙂'],
      'custom-preserved-field': 'keep-me',
    },
  });
  const regularWatermarked = await addExif(regularSource, {
    packname: 'Updated regular pack',
    author: 'Updated regular author',
  });
  const regularMetadata = await readStickerMetadata(regularWatermarked);
  assert.equal(regularMetadata['sticker-pack-name'], 'Updated regular pack');
  assert.equal(regularMetadata['sticker-pack-publisher'], 'Updated regular author');
  assert.equal(regularMetadata['sticker-pack-id'], 'regular-pack-id');
  assert.deepEqual(regularMetadata.emojis, ['🙂']);
  assert.equal(regularMetadata['custom-preserved-field'], 'keep-me');
  assert.equal(Object.hasOwn(regularMetadata, 'sound-sha256'), false, 'Regular stickers must not gain a sound hash.');

  // Sound sticker with an old hash: remove it while updating the watermark.
  const soundWithHashSource = await addExif(oversizedWebp, {
    packname: 'Original sound pack',
    author: 'Original sound author',
    metadata: {
      'sticker-pack-id': 'sound-pack-id',
      'sticker-pack-name': 'Original sound pack',
      'sticker-pack-publisher': 'Original sound author',
      emojis: ['🔊'],
      'sound-sha256': 'stale-source-hash',
      'custom-preserved-field': 'keep-sound-field',
    },
  });
  const soundWithHashWatermarked = await addExif(soundWithHashSource, {
    packname: 'Updated sound pack',
    author: 'Updated sound author',
  });
  const soundWithHashMetadata = await readStickerMetadata(soundWithHashWatermarked);
  assert.equal(soundWithHashMetadata['sticker-pack-name'], 'Updated sound pack');
  assert.equal(soundWithHashMetadata['sticker-pack-publisher'], 'Updated sound author');
  assert.equal(soundWithHashMetadata['sticker-pack-id'], 'sound-pack-id');
  assert.equal(Object.hasOwn(soundWithHashMetadata, 'sound-sha256'), false,
    'Watermarking must remove sound-sha256 because it can disable sound playback.');
  assert.equal(soundWithHashMetadata['custom-preserved-field'], 'keep-sound-field');

  // Sound sticker without a hash: watermarking must leave it absent.
  const soundWithoutHashSource = await addExif(oversizedWebp, {
    packname: 'Original no-hash pack',
    author: 'Original no-hash author',
    metadata: {
      'sticker-pack-id': 'sound-no-hash-id',
      'sticker-pack-name': 'Original no-hash pack',
      'sticker-pack-publisher': 'Original no-hash author',
      emojis: ['🔊'],
    },
  });
  const soundWithoutHashWatermarked = await addExif(soundWithoutHashSource, {
    packname: 'Updated no-hash pack',
    author: 'Updated no-hash author',
  });
  const soundWithoutHashMetadata = await readStickerMetadata(soundWithoutHashWatermarked);
  assert.equal(soundWithoutHashMetadata['sticker-pack-name'], 'Updated no-hash pack');
  assert.equal(Object.hasOwn(soundWithoutHashMetadata, 'sound-sha256'), false,
    'Watermarking must not invent sound-sha256.');

  // Ensure the libwebp animation recompression path restores source metadata and the final audio hash.
  const oversizedSoundWebp = await addExif(oversizedWebp, {
    packname: 'Original compressed sound pack',
    author: 'Original compressed sound author',
    metadata: {
      'sticker-pack-id': 'compressed-sound-id',
      'sticker-pack-name': 'Original compressed sound pack',
      'sticker-pack-publisher': 'Original compressed sound author',
      emojis: ['🔊'],
      'sound-sha256': 'old-hash-before-reencode',
      'custom-preserved-field': 'survives-libwebp',
    },
  });
  assert.equal(countAnimationFrames(oversizedSoundWebp), 100, 'Writing WhatsApp EXIF must preserve all animated WebP frames.');
  assert.ok(oversizedWebp.length > 500 * 1024, 'Animated WebP fixture must exercise adaptive sticker compression.');
  const compressedWebp = await ensureStickerWebpSize(oversizedSoundWebp, {
    packname: 'SkyVerse Test',
    author: 'SkyVerse CI',
  });
  assert.ok(compressedWebp.length <= 500 * 1024, 'Animated WebP must fit the sound sticker limit.');
  assert.equal(compressedWebp.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(compressedWebp.subarray(8, 12).toString('ascii'), 'WEBP');
  const compressedMetadata = await readStickerMetadata(compressedWebp);
  assert.equal(compressedMetadata['sticker-pack-id'], 'compressed-sound-id');
  assert.equal(Object.hasOwn(compressedMetadata, 'sound-sha256'), false,
    'Animated WebP recompression must keep sound-sha256 absent.');
  assert.equal(compressedMetadata['custom-preserved-field'], 'survives-libwebp');
  assert.equal(compressedMetadata['sticker-pack-name'], 'SkyVerse Test');
  assert.equal(compressedMetadata['sticker-pack-publisher'], 'SkyVerse CI');

  let capturedSoundSticker = null;
  await sendWatermarkedSoundSticker({
    chatId: '12345@s.whatsapp.net',
    chatType: 'private',
    media: {
      async sendSoundSticker(stickerBuffer, audioBuffer, options) {
        capturedSoundSticker = { stickerBuffer, audioBuffer, options };
        return { key: { id: 'mock-sound-sticker' } };
      },
    },
  }, { isAnimated: true, width: 512, height: 512 }, compressedWebp, originalOgg, {}, preserved);
  assert.equal(capturedSoundSticker.stickerBuffer, compressedWebp, 'Native send path must receive the watermarked WebP.');
  assert.equal(capturedSoundSticker.audioBuffer, originalOgg, 'Native send path must receive the untouched valid audio.');
  assert.equal(capturedSoundSticker.options.isAnimated, true);
  assert.equal(capturedSoundSticker.options.width, 512);
  assert.equal(capturedSoundSticker.options.height, 512);
  const optimizedPath = join(directory, 'optimized.webp');
  await writeFile(optimizedPath, compressedWebp);
  const optimizedAnimation = parseAnimatedWebpBuffer(compressedWebp);
  const originalAnimation = fixtureAnimation;
  const [optimizedDecodedFrameCount, originalDecodedFrameCount] = await Promise.all([
    decodeAnimatedWebpFrames(optimizedPath, join(directory, 'decoded-optimized-frames'), 'optimized-'),
    decodeAnimatedWebpFrames(animatedWebpPath, join(directory, 'decoded-original-frames'), 'original-'),
  ]);
  assert.equal(optimizedAnimation.width, originalAnimation.width, 'WebP canvas width must be preserved.');
  assert.equal(optimizedAnimation.height, originalAnimation.height, 'WebP canvas height must be preserved.');
  assert.equal(optimizedAnimation.frameCount, originalAnimation.frameCount, 'Animation container frame count must be preserved.');
  assert.equal(optimizedDecodedFrameCount, originalDecodedFrameCount, 'Decoded animation frame count must be preserved.');

  console.log('Sticker watermark media integration passed: regular metadata, sound metadata hash removal, metadata preservation through WebP recompression, OGG Opus passthrough, M4A conversion, oversized Opus compression, and native sound-sticker send payload.');

} finally {
  await rm(directory, { recursive: true, force: true }).catch(() => {});
}
