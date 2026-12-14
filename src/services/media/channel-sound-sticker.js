import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { runProcess, encodeSoundStickerWebp } from './ffmpeg.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { injectStickerExif } from './sticker-exif.js';

const MAX_STICKER_BYTES = 500 * 1024;
const MAX_AUDIO_BYTES = 950 * 1024;

async function run(command, args) {
  return (await runProcess(command, args)).stdout;
}

async function validateOpusAudio(path, expectedDuration) {
  const output = await run('ffprobe', [
    '-v', 'error',
    '-show_entries', 'format=format_name,duration:stream=codec_type,codec_name,sample_rate,channels',
    '-of', 'json',
    path,
  ]);
  let metadata;
  try { metadata = JSON.parse(output); }
  catch { throw new Error('Metadata audio hasil konversi tidak valid.'); }
  const stream = metadata.streams?.find((item) => item.codec_type === 'audio');
  const duration = Number(metadata.format?.duration);
  const formats = String(metadata.format?.format_name ?? '').split(',');
  if (!stream || stream.codec_name !== 'opus' || Number(stream.sample_rate) !== 48000 || Number(stream.channels) !== 1
    || !formats.includes('ogg') || !Number.isFinite(duration) || duration <= 0
    || duration > expectedDuration + 0.5) {
    throw new Error('Audio hasil konversi tidak memenuhi profil OGG Opus WhatsApp (48 kHz, mono) atau durasinya tidak valid.');
  }
  return duration;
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

    const rawSeconds = Math.min(sourceDuration, 30);
    const seconds = Math.max(1, Math.round(rawSeconds));

    const audioArgs = [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
      '-i', inputPath,
      '-map', '0:a:0',
      '-vn',
      '-t', String(rawSeconds),
      '-af', 'aresample=48000:async=1,asetpts=PTS-STARTPTS',
      '-avoid_negative_ts', 'make_zero',
      '-map_metadata', '-1',
      '-map_chapters', '-1',
      '-c:a', 'libopus',
      '-b:a', '32k',
      '-ar', '48000',
      '-ac', '1',
      '-application', 'voip',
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
        const audioDuration = await validateOpusAudio(audioPath, rawSeconds);
        if (audioDuration < 0.05) throw new Error('Audio hasil konversi terlalu singkat atau tidak memiliki sampel yang dapat diputar.');
        return { audio };
      })
      .then((result) => ({ result }), (error) => ({ error }));

    const encoded = await encodeSoundStickerWebp(inputPath, stickerPath, rawSeconds, {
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
      trimmed: sourceDuration > rawSeconds + 0.25,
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
