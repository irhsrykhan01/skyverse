import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { runProcess, soundStickerProfiles } from './ffmpeg.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeSoundStickerWebp } from './ffmpeg.js';
import { injectStickerExif } from './sticker-exif.js';

const MAX_STICKER_BYTES = 500 * 1024;
const MAX_AUDIO_BYTES = 950 * 1024;

async function run(command, args) {
  return (await runProcess(command, args)).stdout;
}

function isWebp(buffer) {
  return Buffer.isBuffer(buffer)
    && buffer.length >= 20
    && buffer.subarray(0, 4).toString('ascii') === 'RIFF'
    && buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    && buffer.readUInt32LE(4) + 8 === buffer.length;
}

function isAnimatedWebp(buffer) {
  if (!isWebp(buffer)) return false;
  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const type = buffer.subarray(offset, offset + 4).toString('ascii');
    const size = buffer.readUInt32LE(offset + 4);
    const end = offset + 8 + size;
    if (end > buffer.length) return false;
    if (type === 'ANIM' || type === 'ANMF') return true;
    if (type === 'VP8X' && size > 0 && (buffer[offset + 8] & 0x02)) return true;
    offset = end + (size & 1);
  }
  return false;
}

export async function toChannelSoundSticker(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 32) {
    throw new Error('Media kosong atau tidak valid.');
  }

  const dir = await mkdtemp(join(tmpdir(), 'skyverse-sendstc-'));
  const inputPath = join(dir, 'input.bin');
  const stickerPath = join(dir, 'sticker.webp');
  const audioPath = join(dir, 'audio.ogg');

  try {
    await writeFile(inputPath, buffer);
    const probeText = await run('ffprobe', [
      '-v', 'error',
      '-show_entries', 'format=duration:stream=codec_type',
      '-of', 'json',
      inputPath,
    ]);
    const probe = JSON.parse(probeText);
    const sourceDuration = Number(probe.format?.duration);
    if (!Number.isFinite(sourceDuration) || sourceDuration <= 0) {
      throw new Error('Durasi media tidak dapat dibaca.');
    }

    const streams = Array.isArray(probe.streams) ? probe.streams : [];
    const hasVideo = streams.some((stream) => stream.codec_type === 'video');
    const hasAudio = streams.some((stream) => stream.codec_type === 'audio');
    if (!hasAudio) throw new Error('Media tidak memiliki audio.');
    if (!hasVideo && !hasAudio) throw new Error('Media tidak memiliki video atau audio.');

    const seconds = Math.min(sourceDuration, 30);
    const profiles = soundStickerProfiles(seconds);

    const audioArgs = [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
      '-i', inputPath,
      '-map', '0:a:0',
      '-vn',
      '-t', String(seconds),
      '-map_metadata', '-1',
      '-map_chapters', '-1',
      '-c:a', 'libopus',
      '-b:a', '32k',
      '-ar', '48000',
      '-ac', '1',
      '-application', 'audio',
      '-frame_duration', '20',
      '-f', 'ogg',
      '-fs', String(MAX_AUDIO_BYTES + 1),
      audioPath,
    ];

    // Start audio conversion alongside the sticker encode.
    const audioResultPromise = run('ffmpeg', audioArgs)
      .then(async () => {
        if ((await stat(audioPath)).size > MAX_AUDIO_BYTES) throw new Error('Audio hasil kompresi melewati batas 950 KB.');
        const audio = await readFile(audioPath);
        if (audio.length < 100 || audio.subarray(0, 4).toString('ascii') !== 'OggS') {
          throw new Error('Audio Opus hasil konversi tidak valid.');
        }
        return { audio };
      })
      .then((result) => ({ result }), (error) => ({ error }));

    const encoded = await encodeSoundStickerWebp(inputPath, stickerPath, seconds, {
      maxBytes: MAX_STICKER_BYTES,
      buildInputArgs: (profile) => hasVideo
        ? ['-i', inputPath]
        : ['-f', 'lavfi', '-i', `color=c=#121212:s=${profile.size}x${profile.size}:r=${profile.fps}`, '-i', inputPath],
    });
    const sticker = await injectStickerExif(encoded.sticker);
    if (sticker.length > MAX_STICKER_BYTES) {
      throw new Error('Sound sticker melewati batas 500 KB setelah metadata EXIF ditambahkan.');
    }
    const audioResult = await audioResultPromise;
    if (audioResult.error) throw audioResult.error;
    const audio = audioResult.result.audio;

    return {
      sticker,
      audio,
      seconds,
      trimmed: sourceDuration > seconds + 0.25,
      fps: encoded.profile.fps,
      quality: encoded.profile.quality,
      resolution: encoded.profile.size,
      stickerBytes: sticker.length,
      probeBytes: encoded.probeBytes,
      estimatedStickerBytes: encoded.estimatedBytes,
      fullRenderAttempts: encoded.attempts,
    };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
