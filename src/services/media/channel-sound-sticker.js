import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { runProcess, encodeSoundStickerWebp, toAnimatedSticker, trimVideoFileForSticker, MAX_ANIMATED_STICKER_SECONDS } from './ffmpeg.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { injectStickerExif } from './sticker-exif.js';

const MAX_STICKER_BYTES = 500 * 1024;
const MAX_AUDIO_BYTES = 950 * 1024;

async function run(command, args, options = {}) {
  return (await runProcess(command, args, {
    timeoutMs: 15_000,
    queueWaitTimeoutMs: 10_000,
    ...options,
  })).stdout;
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
    if (!hasVideo && !hasAudio) throw new Error('Media tidak memiliki video atau audio.');
    if (!hasAudio) {
      if (!hasVideo) throw new Error('Media tidak memiliki video untuk dijadikan stiker.');
      const stickerSeconds = Math.min(sourceDuration, MAX_ANIMATED_STICKER_SECONDS);
      const sticker = await toAnimatedSticker(buffer, { maxDuration: stickerSeconds });
      return {
        sticker,
        audio: null,
        seconds: stickerSeconds,
        trimmed: sourceDuration > stickerSeconds + 0.25,
        stickerTrimmed: sourceDuration > stickerSeconds + 0.25,
        audioTrimmed: false,
        audioSeconds: 0,
        fps: 15,
        resolution: 512,
        stickerBytes: sticker.length,
      };
    }

    // The animated WebP visual is capped at WhatsApp's 10-second limit.
    // The optional sound track is independent and may continue up to 40 seconds.
    const rawSeconds = Math.min(sourceDuration, MAX_ANIMATED_STICKER_SECONDS);
    const audioSeconds = Math.min(sourceDuration, 40);
    const seconds = rawSeconds;
    const stickerInputPath = join(dir, 'sticker-source.mkv');
    await trimVideoFileForSticker(inputPath, stickerInputPath, rawSeconds);

    const audioArgs = [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
      '-i', inputPath,
      '-map', '0:a:0',
      '-vn',
      '-t', String(audioSeconds),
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
    const audioResultPromise = hasAudio ? run('ffmpeg', audioArgs, {
      timeoutMs: 30_000,
      queueWaitTimeoutMs: 15_000,
    }).then(async () => {
        if ((await stat(audioPath)).size > MAX_AUDIO_BYTES) throw new Error('Audio hasil kompresi melewati batas 950 KB.');
        const audio = await readFile(audioPath);
        if (audio.length < 100 || audio.subarray(0, 4).toString('ascii') !== 'OggS') {
          throw new Error('Audio Opus hasil konversi tidak valid.');
        }
        const audioDuration = await validateOpusAudio(audioPath, audioSeconds);
        if (audioDuration < 0.05) throw new Error('Audio hasil konversi terlalu singkat atau tidak memiliki sampel yang dapat diputar.');
        return { audio };
      })
      .then((result) => ({ result }), (error) => ({ error })) : null;

    const encoded = await encodeSoundStickerWebp(stickerInputPath, stickerPath, rawSeconds, {
      maxBytes: MAX_STICKER_BYTES,
      buildInputArgs: (profile) => hasVideo
        ? ['-i', inputPath]
        : ['-f', 'lavfi', '-i', `color=c=#121212:s=${profile.size}x${profile.size}:r=${profile.fps}`, '-i', inputPath],
    });
    const sticker = await injectStickerExif(encoded.sticker);
    if (sticker.length > MAX_STICKER_BYTES) {
      throw new Error('Sound sticker melewati batas 500 KB setelah metadata EXIF ditambahkan.');
    }
    const audioResult = audioResultPromise ? await audioResultPromise : null;
    if (audioResult?.error) throw audioResult.error;
    const audio = audioResult?.result?.audio ?? null;

    return {
      sticker,
      audio,
      seconds,
      trimmed: sourceDuration > audioSeconds + 0.25,
      stickerTrimmed: sourceDuration > rawSeconds + 0.25,
      audioTrimmed: sourceDuration > audioSeconds + 0.25,
      audioSeconds: Math.max(1, Math.round(audioSeconds)),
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


export async function toChannelSoundStickerFromBuffers(visualBuffer, audioBuffer) {
  if (!Buffer.isBuffer(visualBuffer) || visualBuffer.length < 16
    || !Buffer.isBuffer(audioBuffer) || audioBuffer.length < 100) {
    throw new Error('Media visual dan audio untuk sound sticker tidak valid.');
  }

  const dir = await mkdtemp(join(tmpdir(), 'skyverse-sound-sticker-mix-'));
  const visualPath = join(dir, 'visual.bin');
  const audioSourcePath = join(dir, 'source-audio.bin');
  const mergedPath = join(dir, 'combined.mp4');

  try {
    await Promise.all([
      writeFile(visualPath, visualBuffer),
      writeFile(audioSourcePath, audioBuffer),
    ]);
    const [visualProbeText, audioProbeText] = await Promise.all([
      run('ffprobe', [
        '-v', 'error',
        '-show_entries', 'format=duration:stream=codec_type',
        '-of', 'json',
        visualPath,
      ]),
      run('ffprobe', [
        '-v', 'error',
        '-show_entries', 'format=duration:stream=codec_type',
        '-of', 'json',
        audioSourcePath,
      ]),
    ]);
    const visualProbe = JSON.parse(visualProbeText);
    const audioProbe = JSON.parse(audioProbeText);
    const audioDuration = Number(audioProbe.format?.duration);
    const hasVisualStream = visualProbe.streams?.some((stream) => stream.codec_type === 'video');
    const visualDuration = Number(visualProbe.format?.duration);
    if (!Number.isFinite(audioDuration) || audioDuration <= 0
      || !audioProbe.streams?.some((stream) => stream.codec_type === 'audio')) {
      throw new Error('Audio tambahan tidak memiliki stream audio atau durasinya tidak dapat dibaca.');
    }
    if (!hasVisualStream) throw new Error('Media visual harus berupa gambar, video, atau sticker WebP.');
    const signature = visualBuffer.subarray(0, 12);
    const isVideoContainer = signature.subarray(4, 8).toString('ascii') === 'ftyp'
      || signature.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))
      || (signature.subarray(0, 4).toString('ascii') === 'RIFF' && signature.subarray(8, 12).toString('ascii') !== 'WEBP')
      || signature.subarray(0, 4).toString('ascii') === 'GIF8';
    const visualIsTimed = isVideoContainer || (Number.isFinite(visualDuration) && visualDuration > 0.5);
    const visualSeconds = Math.min(30, visualIsTimed ? visualDuration : 30);
    const audioSeconds = Math.min(40, audioDuration);
    const outputDuration = Math.max(visualSeconds, audioSeconds);
    const inputArgs = visualIsTimed
      ? ['-i', visualPath, '-i', audioSourcePath]
      : ['-loop', '1', '-i', visualPath, '-i', audioSourcePath];
    await run('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
      ...inputArgs,
      '-map', '0:v:0',
      '-map', '1:a:0',
      '-t', String(outputDuration),
      '-vf', 'scale=512:512:force_original_aspect_ratio=increase:flags=fast_bilinear,crop=512:512,setsar=1',
      '-r', '15',
      '-c:v', 'libx264',
      '-preset', 'ultrafast',
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      '-b:a', '64k',
      '-ar', '48000',
      '-ac', '1',
      '-movflags', '+faststart',
      '-f', 'mp4',
      mergedPath,
    ]);
    const combined = await readFile(mergedPath);
    if (combined.length < 128 || combined.subarray(4, 8).toString('ascii') !== 'ftyp') {
      throw new Error('Gagal menggabungkan media visual dan audio.');
    }
    return await toChannelSoundSticker(combined);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
