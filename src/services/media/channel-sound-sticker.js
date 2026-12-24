import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import {
  runProcess,
  encodeSoundStickerWebp,
  toAnimatedSticker,
  trimVideoFileForSticker,
  MAX_ANIMATED_STICKER_SECONDS,
  MAX_SOUND_STICKER_AUDIO_BYTES,
  soundStickerAudioSettings,
} from './ffmpeg.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { injectStickerExif } from './sticker-exif.js';

const MAX_STICKER_BYTES = 500 * 1024;
const MAX_AUDIO_BYTES = MAX_SOUND_STICKER_AUDIO_BYTES;

async function run(command, args, options = {}) {
  return (await runProcess(command, args, {
    timeoutMs: 15_000,
    queueWaitTimeoutMs: 10_000,
    ...options,
  })).stdout;
}

async function probeMedia(path, label) {
  const output = await run('ffprobe', [
    '-v', 'error',
    '-show_entries', 'format=duration,format_name:stream=codec_type,codec_name,duration,width,height,avg_frame_rate,r_frame_rate',
    '-of', 'json',
    path,
  ]);
  let metadata;
  try { metadata = JSON.parse(output); }
  catch { throw new Error(`Metadata ${label} tidak valid.`); }
  if (!Array.isArray(metadata.streams)) throw new Error(`Stream ${label} tidak ditemukan.`);
  return metadata;
}

function getStreamFrameRate(stream) {
  const value = stream?.avg_frame_rate && stream.avg_frame_rate !== '0/0'
    ? stream.avg_frame_rate : stream?.r_frame_rate;
  const [numerator, denominator] = String(value ?? '30/1').split('/').map(Number);
  return Number.isFinite(numerator) && Number.isFinite(denominator) && denominator > 0
    ? numerator / denominator : 30;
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
    throw new Error('Audio hasil konversi tidak memenuhi profil OGG Opus 48 kHz mono atau durasinya tidak valid.');
  }
  return duration;
}

async function renderOpusAudio(inputPath, outputPath, policy) {
  const args = [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
    '-i', inputPath,
    '-map', '0:a:0', '-vn',
    '-t', String(policy.duration),
    '-af', 'aresample=48000:async=1:first_pts=0,asetpts=PTS-STARTPTS',
    '-avoid_negative_ts', 'make_zero',
    '-map_metadata', '-1', '-map_chapters', '-1', '-sn', '-dn',
    '-c:a', 'libopus', '-b:a', policy.bitrate, '-vbr', 'on',
    '-application', 'voip', '-frame_duration', '20',
    '-ar', '48000', '-ac', '1', '-f', 'ogg',
    '-fs', String(Math.min(MAX_AUDIO_BYTES, policy.maxBytes) + 1),
    outputPath,
  ];
  await run('ffmpeg', args, { timeoutMs: 30_000, queueWaitTimeoutMs: 15_000 });
  const size = (await stat(outputPath)).size;
  if (!size || size > Math.min(MAX_AUDIO_BYTES, policy.maxBytes)) {
    throw new Error('Audio Sound Sticker melewati batas 256 KB.');
  }
  const audio = await readFile(outputPath);
  if (audio.length < 100 || audio.subarray(0, 4).toString('ascii') !== 'OggS') {
    throw new Error('Audio Opus hasil konversi tidak valid.');
  }
  const duration = await validateOpusAudio(outputPath, policy.duration);
  if (duration < 0.05) throw new Error('Audio hasil konversi terlalu singkat atau tidak memiliki sampel yang dapat diputar.');
  return { audio, duration };
}

async function encodeSoundStickerFromFiles({
  visualBuildInputArgs,
  stickerPath,
  audioInputPath,
  audioPath,
  visualDuration,
  sourceVisualDuration,
  sourceAudioDuration,
  sourceFps,
  chatType,
  separateAudio,
}) {
  const stickerSeconds = Math.max(0.1, Math.min(MAX_ANIMATED_STICKER_SECONDS, Number(visualDuration) || 6));
  const audioPolicy = soundStickerAudioSettings({
    sourceDuration: sourceAudioDuration,
    chatType,
    mode: separateAudio ? 'separate' : 'inline',
  });
  if (!(audioPolicy.duration > 0)) throw new Error('Audio sumber tidak memiliki durasi yang valid.');

  const audioResultPromise = renderOpusAudio(audioInputPath, audioPath, audioPolicy)
    .then((result) => ({ result }), (error) => ({ error }));
  let encoded = null;
  let encodeError = null;
  try {
    encoded = await encodeSoundStickerWebp(audioInputPath, stickerPath, stickerSeconds, {
      maxBytes: MAX_STICKER_BYTES - 2048,
      audioDuration: audioPolicy.duration,
      sourceFps,
      buildInputArgs: visualBuildInputArgs,
    });
  } catch (error) {
    encodeError = error;
  }

  const audioResult = await audioResultPromise;
  if (encodeError) throw encodeError;
  if (audioResult.error) throw audioResult.error;

  const sticker = await injectStickerExif(encoded.sticker, undefined, undefined, { soundSticker: true });
  if (sticker.length > MAX_STICKER_BYTES) {
    throw new Error('Sound sticker melewati batas 500 KB setelah metadata EXIF ditambahkan.');
  }
  const audio = audioResult.result.audio;
  return {
    sticker,
    audio,
    seconds: audioResult.result.duration,
    stickerSeconds,
    audioSeconds: audioResult.result.duration,
    audioLimitSeconds: audioPolicy.maxDuration,
    audioBitrate: audioPolicy.bitrate,
    trimmed: sourceAudioDuration > audioResult.result.duration + 0.25,
    stickerTrimmed: sourceVisualDuration > stickerSeconds + 0.25,
    audioTrimmed: sourceAudioDuration > audioResult.result.duration + 0.25,
    fps: encoded.profile.fps,
    quality: encoded.profile.quality,
    resolution: encoded.profile.size,
    stickerBytes: sticker.length,
    audioBytes: audio.length,
    probeBytes: encoded.probeBytes,
    estimatedStickerBytes: encoded.estimatedBytes,
    fullRenderAttempts: encoded.attempts,
  };
}

export async function toChannelSoundSticker(buffer, {
  chatType = 'private',
  separateAudio = false,
} = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 32) throw new Error('Media kosong atau tidak valid.');
  const dir = await mkdtemp(join(tmpdir(), 'skyverse-sendstc-'));
  const inputPath = join(dir, 'input.bin');
  const stickerInputPath = join(dir, 'sticker-source.mkv');
  const stickerPath = join(dir, 'sticker.webp');
  const audioPath = join(dir, 'audio.ogg');

  try {
    await writeFile(inputPath, buffer);
    const metadata = await probeMedia(inputPath, 'sumber Sound Sticker');
    const sourceDuration = Number(metadata.format?.duration);
    if (!Number.isFinite(sourceDuration) || sourceDuration <= 0) throw new Error('Durasi media tidak dapat dibaca.');

    const videoStream = metadata.streams.find((stream) => stream.codec_type === 'video');
    const audioStream = metadata.streams.find((stream) => stream.codec_type === 'audio');
    if (!videoStream) throw new Error('Media tidak memiliki video.');
    const sourceVisualDuration = Number(videoStream.duration) || sourceDuration;
    const sourceAudioDuration = audioStream ? (Number(audioStream.duration) || sourceDuration) : 0;

    if (!audioStream) {
      const stickerSeconds = Math.min(sourceVisualDuration, MAX_ANIMATED_STICKER_SECONDS);
      const sticker = await toAnimatedSticker(buffer, { maxDuration: stickerSeconds });
      return {
        sticker,
        audio: null,
        seconds: stickerSeconds,
        stickerSeconds,
        audioSeconds: 0,
        audioLimitSeconds: 0,
        trimmed: sourceVisualDuration > stickerSeconds + 0.25,
        stickerTrimmed: sourceVisualDuration > stickerSeconds + 0.25,
        audioTrimmed: false,
        fps: Math.floor(180 / stickerSeconds),
        resolution: 512,
        stickerBytes: sticker.length,
      };
    }

    const stickerSeconds = Math.min(sourceVisualDuration, MAX_ANIMATED_STICKER_SECONDS);
    await trimVideoFileForSticker(inputPath, stickerInputPath, stickerSeconds);
    return await encodeSoundStickerFromFiles({
      visualBuildInputArgs: () => ['-i', stickerInputPath],
      stickerPath,
      audioInputPath: inputPath,
      audioPath,
      visualDuration: stickerSeconds,
      sourceVisualDuration,
      sourceAudioDuration,
      sourceFps: getStreamFrameRate(videoStream),
      chatType,
      separateAudio,
    });
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function toChannelSoundStickerFromBuffers(visualBuffer, audioBuffer, { chatType = 'private' } = {}) {
  if (!Buffer.isBuffer(visualBuffer) || visualBuffer.length < 16
    || !Buffer.isBuffer(audioBuffer) || audioBuffer.length < 100) {
    throw new Error('Media visual dan audio untuk Sound Sticker tidak valid.');
  }
  const dir = await mkdtemp(join(tmpdir(), 'skyverse-sound-sticker-mix-'));
  const visualPath = join(dir, 'visual.bin');
  const stickerInputPath = join(dir, 'visual-trimmed.mkv');
  const audioSourcePath = join(dir, 'source-audio.bin');
  const stickerPath = join(dir, 'sticker.webp');
  const audioPath = join(dir, 'audio.ogg');

  try {
    await Promise.all([writeFile(visualPath, visualBuffer), writeFile(audioSourcePath, audioBuffer)]);
    const [visualMetadata, audioMetadata] = await Promise.all([
      probeMedia(visualPath, 'visual Sound Sticker'),
      probeMedia(audioSourcePath, 'audio Sound Sticker'),
    ]);
    const audioStream = audioMetadata.streams.find((stream) => stream.codec_type === 'audio');
    if (!audioStream) throw new Error('Media audio tidak memiliki stream audio yang valid.');
    const sourceAudioDuration = Number(audioStream.duration) || Number(audioMetadata.format?.duration);
    if (!Number.isFinite(sourceAudioDuration) || sourceAudioDuration <= 0) throw new Error('Durasi audio tidak dapat dibaca.');

    const visualStream = visualMetadata.streams.find((stream) => stream.codec_type === 'video');
    if (!visualStream) throw new Error('Media visual harus berupa gambar, video, atau sticker WebP.');
    const visualDuration = Number(visualStream.duration) || Number(visualMetadata.format?.duration);
    const signature = visualBuffer.subarray(0, 12);
    const isMp4 = signature.subarray(4, 8).toString('ascii') === 'ftyp';
    const isMatroska = signature.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
    const isAvi = signature.subarray(0, 4).toString('ascii') === 'RIFF'
      && signature.subarray(8, 12).toString('ascii') !== 'WEBP';
    const isGif = signature.subarray(0, 4).toString('ascii') === 'GIF8';
    const isTimed = isMp4 || isMatroska || isAvi || isGif
      || (Number.isFinite(visualDuration) && visualDuration > 0.5);
    const stickerSeconds = isTimed
      ? Math.min(visualDuration || MAX_ANIMATED_STICKER_SECONDS, MAX_ANIMATED_STICKER_SECONDS)
      : 6;

    let visualBuildInputArgs;
    let sourceFps = isTimed ? getStreamFrameRate(visualStream) : 30;
    if (isMp4 || isMatroska || isAvi) {
      await trimVideoFileForSticker(visualPath, stickerInputPath, stickerSeconds);
      visualBuildInputArgs = () => ['-i', stickerInputPath];
    } else if (isTimed) {
      // Animated GIF/WebP is decoded directly and cut by the encoder's -t.
      visualBuildInputArgs = () => ['-i', visualPath];
    } else {
      // A still image becomes a six-second animation; audio remains separate.
      visualBuildInputArgs = () => ['-loop', '1', '-i', visualPath];
    }

    return await encodeSoundStickerFromFiles({
      visualBuildInputArgs,
      stickerPath,
      audioInputPath: audioSourcePath,
      audioPath,
      visualDuration: stickerSeconds,
      sourceVisualDuration: isTimed ? visualDuration : stickerSeconds,
      sourceAudioDuration,
      sourceFps,
      chatType,
      separateAudio: true,
    });
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
