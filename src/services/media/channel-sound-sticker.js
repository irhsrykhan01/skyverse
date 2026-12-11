import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { runProcess, soundStickerProfiles } from './ffmpeg.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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

    async function encodeSticker(fps, quality) {
      await rm(stickerPath, { force: true }).catch(() => {});
      const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y'];
      if (hasVideo) {
        args.push('-i', inputPath);
      } else {
        args.push(
          '-f', 'lavfi',
          '-i', `color=c=#121212:s=512x512:r=${fps}`,
          '-i', inputPath,
        );
      }
      args.push(
        '-t', String(seconds),
        '-map', hasVideo ? '0:v:0' : '0:v:0',
        '-vf', `scale=512:512:force_original_aspect_ratio=increase:flags=bicubic,crop=512:512,fps=${fps},setsar=1,format=yuva420p`,
        '-c:v', 'libwebp',
        '-lossless', '0',
        '-compression_level', '3',
        '-q:v', String(quality),
        '-loop', '0',
        '-preset', 'default',
        '-an',
        '-vsync', '0',
        '-f', 'webp',
        '-fs', String(MAX_STICKER_BYTES + 1),
        stickerPath,
      );
      await run('ffmpeg', args);
      if ((await stat(stickerPath)).size > MAX_STICKER_BYTES) return null;
      const output = await readFile(stickerPath);
      if (!isAnimatedWebp(output)) throw new Error('FFmpeg tidak menghasilkan animasi WebP yang valid.');
      return output;
    }

    const audioArgs = [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
      '-i', inputPath,
      '-map', '0:a:0',
      '-vn',
      '-t', String(seconds),
      '-map_metadata', '-1',
      '-map_chapters', '-1',
      '-c:a', 'libopus',
      '-b:a', '64k',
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

    let sticker = null;
    let selected = null;
    let stickerError = null;
    for (const profile of profiles) {
      try {
        const candidate = await encodeSticker(profile.fps, profile.quality);
        if (candidate && candidate.length <= MAX_STICKER_BYTES) {
          sticker = candidate;
          selected = profile;
          break;
        }
      } catch (error) {
        const oversizedOutput = await stat(stickerPath)
          .then((metadata) => metadata.size > MAX_STICKER_BYTES)
          .catch(() => false);
        if (oversizedOutput) continue;
        stickerError = error;
        break;
      }
    }

    const audioResult = await audioResultPromise;
    if (stickerError) throw stickerError;
    if (!sticker) {
      throw new Error('Video terlalu kompleks untuk batas sticker 500 KB pada 512px dan minimal 10 FPS setelah dua percobaan kompresi. Coba video lebih singkat atau gerakannya lebih sederhana.');
    }
    if (audioResult.error) throw audioResult.error;
    const audio = audioResult.result.audio;

    return {
      sticker,
      audio,
      seconds,
      trimmed: sourceDuration > seconds + 0.25,
      fps: selected.fps,
      quality: selected.quality,
      resolution: selected.size,
      stickerBytes: sticker.length,
    };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
