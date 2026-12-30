import {
  downloadContentFromMessage,
  normalizeMessageContent,
} from '@whiskeysockets/baileys';
import { access, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  runProcess,
  MAX_SOUND_STICKER_AUDIO_SECONDS,
  SOUND_STICKER_AUDIO_TARGET_SECONDS,
} from '../../services/media/ffmpeg.js';
import { readStickerMetadata, rewriteStickerExif } from '../../services/media/sticker-metadata.js';
import { DEFAULT_STICKER_PACK_AUTHOR } from '../../services/media/sticker-exif.js';
import { streamToBuffer } from '../../utils/stream-buffer.js';
import { preserveMultilineText } from '../../utils/text.js';

const MAX_SOUND_STICKER_BYTES = 500 * 1024;
const MAX_AUDIO_BYTES = 1_000_000;
const MAX_AUDIO_INPUT_BYTES = 8 * 1024 * 1024;
const MAX_STICKER_DOWNLOAD_BYTES = 2 * 1024 * 1024;
const QUOTED_WRAPPERS = [
  'ephemeralMessage',
  'viewOnceMessage',
  'viewOnceMessageV2',
  'viewOnceMessageV2Extension',
  'documentWithCaptionMessage',
];

function unwrapQuotedMessage(message) {
  let current = message;
  const seen = new Set();
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    let next = null;
    for (const key of QUOTED_WRAPPERS) {
      if (current[key]?.message) {
        next = current[key].message;
        break;
      }
    }
    if (!next) break;
    current = next;
  }
  return current;
}

function findQuotedContext(message) {
  const root = normalizeMessageContent(message?.message ?? message) ?? message?.message ?? message;
  const queue = [root];
  const seen = new Set();
  const contextKeys = [
    'conversation', 'extendedTextMessage', 'imageMessage', 'videoMessage',
    'ptvMessage', 'audioMessage', 'stickerMessage', 'audioStickerMessage',
    'documentMessage', 'documentWithCaptionMessage',
  ];
  while (queue.length) {
    const current = queue.shift();
    if (!current || typeof current !== 'object' || seen.has(current)) continue;
    seen.add(current);
    if (current.contextInfo?.quotedMessage) return current.contextInfo;
    for (const key of contextKeys) {
      const contextInfo = current[key]?.contextInfo;
      if (contextInfo?.quotedMessage) return contextInfo;
    }
    for (const key of QUOTED_WRAPPERS) {
      if (current[key]?.message) queue.push(current[key].message);
    }
    if (current.audioStickerMessage?.message) queue.push(current.audioStickerMessage.message);
    if (current.message && typeof current.message === 'object') queue.push(current.message);
  }
  return null;
}

export function inspectQuotedSticker(message) {
  const contextInfo = findQuotedContext(message);
  const rawQuoted = contextInfo?.quotedMessage;
  if (!rawQuoted) return { detectedSoundSticker: false, parts: null, sourceShape: 'none', quotedKeys: [] };

  const unwrapped = unwrapQuotedMessage(rawQuoted);
  const quotedKeys = Object.keys(unwrapped ?? {});
  const normalized = normalizeMessageContent(unwrapped) ?? unwrapped;
  const audioStickerWrapper = unwrapped?.audioStickerMessage ?? null;
  const wrapperContent = audioStickerWrapper?.message ?? audioStickerWrapper;
  const stickerMessage = wrapperContent?.stickerMessage
    ?? unwrapped?.stickerMessage
    ?? normalized?.stickerMessage
    ?? null;
  const audioMessage = wrapperContent?.audioMessage
    ?? stickerMessage?.audioMessage
    ?? unwrapped?.stickerMessage?.audioMessage
    ?? normalized?.stickerMessage?.audioMessage
    ?? null;

  const detectedSoundSticker = Boolean(
    audioStickerWrapper
    || unwrapped?.stickerMessage?.audioMessage
    || normalized?.stickerMessage?.audioMessage
    || (stickerMessage && audioMessage),
  );
  const sourceShape = audioStickerWrapper
    ? (audioStickerWrapper.message ? 'audioStickerMessage.message' : 'audioStickerMessage')
    : (unwrapped?.stickerMessage?.audioMessage || normalized?.stickerMessage?.audioMessage
      ? 'stickerMessage.audioMessage'
      : 'regular-sticker');

  if (!detectedSoundSticker) {
    return {
      detectedSoundSticker: false,
      parts: null,
      sourceShape,
      quotedKeys,
    };
  }

  return {
    detectedSoundSticker: true,
    sourceShape,
    quotedKeys,
    parts: stickerMessage && audioMessage
      ? {
        stickerMessage,
        audioMessage,
        contextInfo,
        quoted: normalized,
        wrapperType: audioStickerWrapper ? 'audioStickerMessage' : 'stickerMessage',
      }
      : { stickerMessage, audioMessage: null, contextInfo, quoted: normalized, wrapperType: null },
  };
}

export function getQuotedMessageKey(message) {
  const contextInfo = findQuotedContext(message);
  const stanzaId = contextInfo?.stanzaId;
  const remoteJid = message?.key?.remoteJid;
  return stanzaId && remoteJid ? { remoteJid, id: stanzaId } : null;
}

export function getAudioStickerParts(message) {
  return inspectQuotedSticker(message).parts;
}

export function isValidOpusStickerAudio(buffer) {
  return Buffer.isBuffer(buffer)
    && buffer.length >= 100
    && buffer.subarray(0, 4).toString('ascii') === 'OggS'
    && buffer.subarray(0, 512).includes(Buffer.from('OpusHead', 'ascii'));
}

async function probeAudioFile(filePath) {
  const { stdout } = await runProcess('ffprobe', [
    '-v', 'error',
    '-show_entries', 'format=format_name,duration:stream=codec_type,codec_name,sample_rate,channels',
    '-of', 'json',
    filePath,
  ], { timeoutMs: 15_000, queueWaitTimeoutMs: 10_000 });
  let metadata;
  try { metadata = JSON.parse(stdout); }
  catch { throw new Error('ffprobe mengembalikan metadata audio yang tidak valid.'); }
  const stream = metadata.streams?.find((item) => item.codec_type === 'audio');
  const duration = Number(metadata.format?.duration);
  return {
    stream,
    duration,
    formats: String(metadata.format?.format_name ?? '').split(','),
  };
}

export async function ensureStickerOpusAudio(sourceBuffer) {
  if (!Buffer.isBuffer(sourceBuffer) || sourceBuffer.length === 0) {
    throw new Error('Audio sound sticker kosong setelah diunduh.');
  }
  if (sourceBuffer.length > MAX_AUDIO_INPUT_BYTES) {
    throw new Error('Audio sumber terlalu besar untuk diproses dengan aman.');
  }

  const directory = await mkdtemp(join(tmpdir(), 'skyverse-stickerwatermark-'));
  const inputPath = join(directory, 'source-audio.bin');
  const outputPath = join(directory, 'sound.ogg');
  try {
    await writeFile(inputPath, sourceBuffer);
    let probe = await probeAudioFile(inputPath);
    const isOggOpus = sourceBuffer.subarray(0, 4).toString('ascii') === 'OggS'
      && sourceBuffer.subarray(0, 512).includes(Buffer.from('OpusHead', 'ascii'))
      && probe.formats.includes('ogg')
      && probe.stream?.codec_name === 'opus';

    let audioBuffer = sourceBuffer;
    if (!isOggOpus || sourceBuffer.length > MAX_AUDIO_BYTES
      || !Number.isFinite(probe.duration) || probe.duration > SOUND_STICKER_AUDIO_TARGET_SECONDS) {
      const bitrates = isOggOpus ? ['48k', '40k', '32k', '24k', '16k'] : ['36k'];
      let lastEncodeError = null;
      let normalized = false;
      for (const bitrate of bitrates) {
        await rm(outputPath, { force: true }).catch(() => {});
        try {
          await runProcess('ffmpeg', [
            '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
            '-i', inputPath,
            '-map', '0:a:0',
            '-vn',
            '-t', String(SOUND_STICKER_AUDIO_TARGET_SECONDS),
            '-af', 'aresample=48000:async=1,asetpts=PTS-STARTPTS',
            '-avoid_negative_ts', 'make_zero',
            '-map_metadata', '-1',
            '-map_chapters', '-1',
            '-c:a', 'libopus',
            '-b:a', bitrate,
            '-vbr', 'on',
            '-ar', '48000',
            '-ac', '1',
            '-application', 'voip',
            '-frame_duration', '20',
            '-f', 'ogg',
            outputPath,
          ], { timeoutMs: 30_000, queueWaitTimeoutMs: 15_000 });
          const candidate = await readFile(outputPath);
          const candidateProbe = await probeAudioFile(outputPath);
          if (candidate.length >= 100
            && candidate.length <= MAX_AUDIO_BYTES
            && candidate.subarray(0, 4).toString('ascii') === 'OggS'
            && candidate.subarray(0, 512).includes(Buffer.from('OpusHead', 'ascii'))
            && candidateProbe.formats.includes('ogg')
            && candidateProbe.stream?.codec_name === 'opus'
            && Number(candidateProbe.stream?.sample_rate) === 48000
            && Number(candidateProbe.stream?.channels) === 1
            && Number.isFinite(candidateProbe.duration)
            && candidateProbe.duration > 0
            && candidateProbe.duration <= SOUND_STICKER_AUDIO_TARGET_SECONDS + 0.1) {
            audioBuffer = candidate;
            probe = candidateProbe;
            normalized = true;
            break;
          }
          lastEncodeError = new Error('Profil audio ' + bitrate + ' belum memenuhi format atau batas ukuran WhatsApp.');
        } catch (error) {
          lastEncodeError = error;
        }
      }
      if (!normalized) {
        throw new Error('Audio sound sticker tetap melebihi batas 1 MB atau gagal dinormalisasi ke OGG Opus. ' + (lastEncodeError?.message ?? ''));
      }
    }

    if (!Number.isFinite(probe.duration) || probe.duration <= 0 || probe.duration > MAX_SOUND_STICKER_AUDIO_SECONDS) {
      throw new Error('Durasi audio sound sticker tidak valid atau melebihi batas Baileys 30 detik.');
    }
    if (audioBuffer.length > MAX_AUDIO_BYTES) {
      throw new Error('Audio OGG Opus melebihi batas WhatsApp 1 MB.');
    }
    return {
      audioBuffer,
      audioReencoded: audioBuffer !== sourceBuffer,
      durationSeconds: Math.max(1, Math.ceil(probe.duration)),
      exactDurationSeconds: Number(probe.duration.toFixed(3)),
      mimetype: 'audio/ogg; codecs=opus',
    };
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => {});
  }
}

function inspectWebpAnimation(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 20
    || buffer.subarray(0, 4).toString('ascii') !== 'RIFF'
    || buffer.subarray(8, 12).toString('ascii') !== 'WEBP'
    || buffer.readUInt32LE(4) + 8 !== buffer.length) {
    throw new Error('WebP sound sticker tidak valid sebelum kompresi.');
  }
  let offset = 12;
  let frames = 0;
  while (offset + 8 <= buffer.length) {
    const type = buffer.subarray(offset, offset + 4).toString('ascii');
    const size = buffer.readUInt32LE(offset + 4);
    const end = offset + 8 + size;
    if (end > buffer.length) throw new Error('Struktur chunk WebP sound sticker rusak.');
    if (type === 'ANMF') frames += 1;
    offset = end + (size & 1);
  }
  return { animated: frames > 0, frames };
}

async function probeWebp(filePath) {
  const { stdout } = await runProcess('ffprobe', [
    '-v', 'error',
    '-count_frames',
    '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height,nb_read_frames,avg_frame_rate,duration:format=duration',
    '-of', 'json',
    filePath,
  ], { timeoutMs: 15_000, queueWaitTimeoutMs: 10_000 });
  let metadata;
  try { metadata = JSON.parse(stdout); }
  catch { throw new Error('ffprobe mengembalikan metadata WebP yang tidak valid.'); }
  const stream = metadata.streams?.[0];
  const frames = Number(stream?.nb_read_frames);
  const duration = Number(stream?.duration ?? metadata.format?.duration);
  if (!stream || !Number.isFinite(Number(stream.width)) || !Number.isFinite(Number(stream.height))) {
    throw new Error('Dimensi WebP tidak dapat dibaca.');
  }
  return {
    width: Number(stream.width),
    height: Number(stream.height),
    frames: Number.isInteger(frames) && frames > 0 ? frames : null,
    duration: Number.isFinite(duration) && duration > 0 ? duration : null,
  };
}

function readUInt24LE(buffer, offset) {
  return buffer[offset] | (buffer[offset + 1] << 8) | (buffer[offset + 2] << 16);
}

function inspectAnimatedWebpContainer(buffer) {
  const animation = inspectWebpAnimation(buffer);
  if (!animation.animated) throw new Error('WebP tidak berisi frame animasi.');

  let canvasWidth = null;
  let canvasHeight = null;
  let loopCount = null;
  let backgroundColor = null;
  const durations = [];
  let offset = 12;

  while (offset + 8 <= buffer.length) {
    const type = buffer.subarray(offset, offset + 4).toString('ascii');
    const size = buffer.readUInt32LE(offset + 4);
    const payloadOffset = offset + 8;
    const end = payloadOffset + size;
    if (end > buffer.length) throw new Error('Struktur chunk animasi WebP rusak.');

    if (type === 'VP8X') {
      if (size < 10) throw new Error('Header VP8X tidak lengkap.');
      canvasWidth = readUInt24LE(buffer, payloadOffset + 4) + 1;
      canvasHeight = readUInt24LE(buffer, payloadOffset + 7) + 1;
    } else if (type === 'ANIM') {
      if (size < 6) throw new Error('Header ANIM tidak lengkap.');
      const blue = buffer[payloadOffset];
      const green = buffer[payloadOffset + 1];
      const red = buffer[payloadOffset + 2];
      const alpha = buffer[payloadOffset + 3];
      backgroundColor = [alpha, red, green, blue].join(',');
      loopCount = buffer.readUInt16LE(payloadOffset + 4);
    } else if (type === 'ANMF') {
      if (size < 16) throw new Error('Header ANMF tidak lengkap.');
      durations.push(readUInt24LE(buffer, payloadOffset + 12));
    }

    offset = end + (size & 1);
  }

  if (!Number.isInteger(canvasWidth) || canvasWidth < 1
    || !Number.isInteger(canvasHeight) || canvasHeight < 1
    || !Number.isInteger(loopCount)
    || !backgroundColor
    || durations.length !== animation.frames) {
    throw new Error('Metadata canvas, loop, atau durasi animasi WebP tidak lengkap.');
  }

  return {
    width: canvasWidth,
    height: canvasHeight,
    frameCount: durations.length,
    durations,
    loopCount,
    backgroundColor,
  };
}

async function isExecutableAvailable(binary) {
  const directories = String(process.env.PATH ?? '').split(process.platform === 'win32' ? ';' : ':').filter(Boolean);
  for (const directory of directories) {
    try {
      await access(join(directory, binary), fsConstants.X_OK);
      return true;
    } catch {}
  }
  return false;
}

async function runOptionalMediaBinary(binary, args, options) {
  if (!await isExecutableAvailable(binary)) {
    throw new Error(`${binary} tidak terpasang; watermark EXIF langsung tetap tersedia, tetapi kompresi animasi oversized memerlukan libwebp.`);
  }
  try {
    return await runProcess(binary, args, options);
  } catch (error) {
    if (error?.code === 'ENOENT' || /spawn .* ENOENT/i.test(String(error?.message ?? error))) {
      throw new Error(`${binary} tidak tersedia saat dibutuhkan; jalur watermark EXIF langsung tidak terpengaruh.`);
    }
    throw error;
  }
}

async function dumpAnimatedWebpFrames(inputPath, outputDirectory, prefix) {
  await mkdir(outputDirectory, { recursive: true });
  await runOptionalMediaBinary('anim_dump', [
    '-folder', outputDirectory,
    '-prefix', prefix,
    inputPath,
  ], { timeoutMs: 60_000, queueWaitTimeoutMs: 15_000 });

  const framePaths = (await readdir(outputDirectory))
    .filter((name) => name.startsWith(prefix) && name.endsWith('.png'))
    .sort()
    .map((name) => join(outputDirectory, name));

  if (framePaths.length === 0) {
    throw new Error('libwebp tidak menghasilkan frame hasil decode animasi.');
  }
  return framePaths;
}

async function ensureAnimatedStickerWebpSize(sourceBuffer, { packname, author }) {
  const sourceInfo = inspectAnimatedWebpContainer(sourceBuffer);
  const sourceMetadata = (await readStickerMetadata(sourceBuffer)) ?? {};
  // Sound stickers are linked to their separately uploaded OGG/Opus attachment.
  // Do not preserve a stale sound hash when changing the visual sticker metadata.
  delete sourceMetadata['sound-sha256'];
  const metadataOptions = { packname, author, metadata: sourceMetadata };

  // Most WhatsApp stickers already fit the 500 KB limit. Watermark them directly
  // and avoid decoding/re-encoding every animation (and requiring anim_dump).
  const originalWatermarked = await rewriteStickerExif(sourceBuffer, metadataOptions);
  if (originalWatermarked.length <= MAX_SOUND_STICKER_BYTES) return originalWatermarked;

  const directory = await mkdtemp(join(tmpdir(), 'skyverse-stickerwatermark-webp-'));
  const inputPath = join(directory, 'source.webp');
  const outputPath = join(directory, 'optimized.webp');

  try {
    await writeFile(inputPath, sourceBuffer);
    const sourceFrames = await dumpAnimatedWebpFrames(
      inputPath,
      join(directory, 'source-frames'),
      'source-',
    );

    if (sourceFrames.length !== sourceInfo.frameCount) {
      throw new Error('Jumlah frame hasil decode libwebp tidak cocok dengan container WebP sumber.');
    }

    const qualities = [90, 85, 80, 75, 70, 65, 60, 55, 50, 45, 40, 35, 30, 25, 20, 15, 10, 5];
    let lastSize = originalWatermarked.length;

    for (const quality of qualities) {
      await rm(outputPath, { force: true }).catch(() => {});

      const args = ['-min_size', '-loop', String(sourceInfo.loopCount)];
      for (let index = 0; index < sourceFrames.length; index += 1) {
        args.push(
          '-lossy',
          '-q', String(quality),
          '-m', '1',
          '-d', String(sourceInfo.durations[index]),
          sourceFrames[index],
        );
      }
      args.push('-o', outputPath);

      await runOptionalMediaBinary('img2webp', args, {
        timeoutMs: 60_000,
        queueWaitTimeoutMs: 15_000,
      });

      // img2webp preserves per-frame timing, loop count, and its default
      // animation background. Read the encoder output directly; webpmux
      // cannot reliably re-mux every valid img2webp animation build.
      const candidate = await readFile(outputPath);
      lastSize = candidate.length;
      if (candidate.length > MAX_SOUND_STICKER_BYTES) continue;

      const candidateInfo = inspectAnimatedWebpContainer(candidate);
      if (candidateInfo.width !== sourceInfo.width
        || candidateInfo.height !== sourceInfo.height
        || candidateInfo.frameCount !== sourceInfo.frameCount
        || candidateInfo.loopCount !== sourceInfo.loopCount
        || candidateInfo.backgroundColor !== sourceInfo.backgroundColor
        || candidateInfo.durations.some((duration, index) => duration !== sourceInfo.durations[index])) {
        throw new Error('Kompresi WebP mengubah resolusi, frame, timing, loop, atau background animasi; hasil ditolak.');
      }

      const decodedCandidateFrames = await dumpAnimatedWebpFrames(
        outputPath,
        join(directory, 'optimized-frames-' + quality),
        'optimized-',
      );
      if (decodedCandidateFrames.length !== sourceInfo.frameCount) {
        throw new Error('Kompresi WebP menghasilkan jumlah frame decode yang berbeda; hasil ditolak.');
      }

      const watermarked = await rewriteStickerExif(candidate, metadataOptions);
      lastSize = watermarked.length;
      if (watermarked.length <= MAX_SOUND_STICKER_BYTES) return watermarked;
    }

    throw new Error('WebP sound sticker masih melebihi batas 500 KB setelah kompresi kualitas adaptif libwebp. Resolusi, jumlah frame, dan timing animasi tidak diturunkan (hasil terakhir ' + Math.ceil(lastSize / 1024) + ' KB).');
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => {});
  }
}

export async function ensureStickerWebpSize(sourceBuffer, { packname, author }) {
  const sourceAnimation = inspectWebpAnimation(sourceBuffer);
  if (sourceAnimation.animated) {
    return ensureAnimatedStickerWebpSize(sourceBuffer, { packname, author });
  }
  const directory = await mkdtemp(join(tmpdir(), 'skyverse-stickerwatermark-webp-'));
  const inputPath = join(directory, 'source.webp');
  const outputPath = join(directory, 'optimized.webp');
  try {
    await writeFile(inputPath, sourceBuffer);
    const originalProbe = await probeWebp(inputPath);
    const sourceMetadata = (await readStickerMetadata(sourceBuffer)) ?? {};
    delete sourceMetadata['sound-sha256'];
    const metadataOptions = { packname, author, metadata: sourceMetadata };
    const originalWatermarked = await rewriteStickerExif(sourceBuffer, metadataOptions);
    if (originalWatermarked.length <= MAX_SOUND_STICKER_BYTES) return originalWatermarked;

    // Quality is reduced before resolution or frame rate. Dimensions, frame
    // count, alpha, and animation timestamps are kept as hard invariants.
    const qualities = [90, 85, 80, 75, 70, 65, 60, 55, 50, 45, 40, 35, 30];
    let lastSize = originalWatermarked.length;
    for (const quality of qualities) {
      await rm(outputPath, { force: true }).catch(() => {});
      const args = [
        '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
        '-i', inputPath,
        '-map', '0:v:0',
        '-an',
        ...(sourceAnimation.animated && originalProbe.frames ? ['-frames:v', String(originalProbe.frames)] : ['-frames:v', '1']),
        '-vsync', '0',
        '-c:v', 'libwebp',
        '-lossless', '0',
        '-q:v', String(quality),
        '-compression_level', '1',
        '-preset', 'picture',
        '-pix_fmt', 'yuva420p',
        '-loop', '0',
        '-f', 'webp',
        '-fs', String(MAX_SOUND_STICKER_BYTES + 1),
        outputPath,
      ];
      try {
        await runProcess('ffmpeg', args, { timeoutMs: 25_000, queueWaitTimeoutMs: 15_000 });
      } catch (error) {
        const size = await stat(outputPath).then((item) => item.size).catch(() => 0);
        if (size > MAX_SOUND_STICKER_BYTES) {
          lastSize = size;
          continue;
        }
        throw error;
      }
      const candidateSize = await stat(outputPath).then((item) => item.size).catch(() => 0);
      if (candidateSize > MAX_SOUND_STICKER_BYTES) {
        lastSize = candidateSize;
        continue;
      }
      if (candidateSize < 20) throw new Error('FFmpeg tidak menghasilkan WebP hasil kompresi yang valid.');
      const candidate = await readFile(outputPath);
      lastSize = candidate.length;
      const candidateAnimation = inspectWebpAnimation(candidate);
      if (sourceAnimation.animated && (!candidateAnimation.animated || candidateAnimation.frames !== sourceAnimation.frames)) {
        throw new Error('Kompresi WebP mengubah jumlah frame animasi; hasil ditolak untuk menjaga gerakan sticker.');
      }
      if (!sourceAnimation.animated && candidateAnimation.animated) {
        throw new Error('Kompresi WebP mengubah sticker statis menjadi animasi; hasil ditolak.');
      }
      const candidateProbe = await probeWebp(outputPath);
      if (candidateProbe.width !== originalProbe.width || candidateProbe.height !== originalProbe.height) {
        throw new Error('Kompresi WebP mengubah resolusi asli; hasil ditolak.');
      }
      if (sourceAnimation.animated && originalProbe.frames && candidateProbe.frames !== originalProbe.frames) {
        throw new Error('Kompresi WebP mengubah jumlah frame hasil decode; hasil ditolak.');
      }
      if (sourceAnimation.animated && originalProbe.duration && candidateProbe.duration) {
        const tolerance = Math.max(0.08, originalProbe.duration / Math.max(1, originalProbe.frames ?? sourceAnimation.frames));
        if (Math.abs(candidateProbe.duration - originalProbe.duration) > tolerance) {
          throw new Error('Kompresi WebP mengubah durasi animasi terlalu jauh; hasil ditolak.');
        }
      }
      // FFmpeg drops EXIF while re-encoding. Reapply the original metadata
      // object so sound-sha256 and unrelated WhatsApp fields are not lost.
      const watermarked = await rewriteStickerExif(candidate, metadataOptions);
      if (watermarked.length <= MAX_SOUND_STICKER_BYTES) return watermarked;
      lastSize = watermarked.length;
    }
    throw new Error('WebP sound sticker masih melebihi batas 500 KB setelah kompresi kualitas adaptif. Resolusi dan frame rate tidak diturunkan agar sticker tidak buram atau patah-patah (hasil terakhir ' + Math.ceil(lastSize / 1024) + ' KB).');
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => {});
  }
}

async function downloadAudioStickerParts(stickerMessage, audioMessage) {
  if (!stickerMessage || !audioMessage) {
    throw new Error('Sound sticker terdeteksi, tetapi field stickerMessage atau audioMessage tidak lengkap.');
  }
  if (!stickerMessage.mediaKey || !audioMessage.mediaKey) {
    throw new Error('Sound sticker terdeteksi, tetapi mediaKey visual/audio tidak tersedia untuk download.');
  }
  const [stickerStream, audioStream] = await Promise.all([
    downloadContentFromMessage(stickerMessage, 'sticker'),
    downloadContentFromMessage(audioMessage, 'audio'),
  ]);
  let webpBuffer;
  let downloadedAudio;
  try {
    [webpBuffer, downloadedAudio] = await Promise.all([
      streamToBuffer(stickerStream, MAX_STICKER_DOWNLOAD_BYTES, 'WebP sound sticker'),
      streamToBuffer(audioStream, MAX_AUDIO_INPUT_BYTES, 'Audio sound sticker'),
    ]);
  } catch (error) {
    stickerStream.destroy?.();
    audioStream.destroy?.();
    throw error;
  }
  if (webpBuffer.length < 20
    || webpBuffer.subarray(0, 4).toString('ascii') !== 'RIFF'
    || webpBuffer.subarray(8, 12).toString('ascii') !== 'WEBP') {
    throw new Error('Hasil download visual sound sticker bukan WebP RIFF yang valid.');
  }
  const normalizedAudio = await ensureStickerOpusAudio(downloadedAudio);
  return { webpBuffer, ...normalizedAudio };
}

function logSoundStickerDiagnostic(ctx, details) {
  const log = {
    event: 'stickerwatermark',
    chatType: ctx.chatType ?? 'unknown',
    ...details,
  };
  console.info('[SkyVerse media diagnostic]', JSON.stringify(log));
}

function sendProgressReaction(ctx, emoji) {
  void Promise.resolve()
    .then(() => ctx.react(emoji))
    .catch((error) => {
      console.warn('[SkyVerse media diagnostic]', JSON.stringify({
        event: 'stickerwatermark-reaction-failed',
        emoji,
        error: String(error?.message ?? error).slice(0, 300),
      }));
    });
}

export async function sendWatermarkedSoundSticker(ctx, stickerMessage, stickerBuffer, audioBuffer, audioData, audioInfo = {}) {
  if (String(ctx.chatId).endsWith('@newsletter') || ['channel', 'broadcast', 'status'].includes(ctx.chatType)) {
    throw new Error('Sound sticker tidak didukung untuk WhatsApp Channel atau Status.');
  }
  if (typeof ctx.media?.sendSoundSticker !== 'function') {
    throw new Error('Helper pengiriman sound sticker native SkyVerse tidak tersedia.');
  }
  if (!Buffer.isBuffer(stickerBuffer) || stickerBuffer.length < 20) {
    throw new Error('WebP watermark sound sticker kosong atau tidak valid.');
  }
  // The command validates RIFF/WEBP, EXIF tag 0x5741, and animation
  // immediately before reaching this native send helper. Keep this helper
  // focused on the paired payload contract for existing callers.
  if (!Buffer.isBuffer(audioBuffer) || audioBuffer.length === 0 || audioBuffer.length > MAX_AUDIO_BYTES) {
    throw new Error('Audio sound sticker kosong atau melewati batas 1 MB; pengiriman dibatalkan agar tidak menjadi stiker bisu.');
  }
  if (!isValidOpusStickerAudio(audioBuffer)) {
    throw new Error('Audio sound sticker bukan OGG Opus valid; pengiriman dibatalkan.');
  }

  const exactDurationSeconds = Number.isFinite(audioInfo.exactDurationSeconds)
    ? Number(audioInfo.exactDurationSeconds)
    : Number.isFinite(audioInfo.durationSeconds) ? Number(audioInfo.durationSeconds) : null;
  const seconds = exactDurationSeconds !== null ? Math.max(1, Math.ceil(exactDurationSeconds)) : null;
  if (exactDurationSeconds !== null
    && (exactDurationSeconds <= 0 || exactDurationSeconds > MAX_SOUND_STICKER_AUDIO_SECONDS)) {
    throw new Error('Durasi audio sound sticker harus maksimal 30 detik.');
  }
  // Match .saudio exactly: ctx.media.sendSoundSticker(stickerWebp, opusBuffer, { seconds, emoji }).
  // This delegates fresh E2EE uploads and WAProto field 134/26 wrapping to the installed Baileys 7.2.x.
  return ctx.media.sendSoundSticker(stickerBuffer, audioBuffer, {
    ...(seconds ? { seconds } : {}),
    emoji: stickerMessage?.stickerEmoji ?? '🎵',
    ...(typeof stickerMessage?.isAnimated === 'boolean' ? { isAnimated: stickerMessage.isAnimated } : {}),
    ...(Number.isFinite(Number(stickerMessage?.width)) && Number(stickerMessage.width) > 0
      ? { width: Number(stickerMessage.width) } : {}),
    ...(Number.isFinite(Number(stickerMessage?.height)) && Number(stickerMessage.height) > 0
      ? { height: Number(stickerMessage.height) } : {}),
  });
}

export const command = {
  name: 'stickerwatermark',
  description: 'Mengubah nama pack dan author sticker tanpa mengubah gambar maupun audio sticker.',
  category: 'sticker',
  aliases: ['swm'],
  usage: 'stickerwatermark <pack> | <author> (reply sticker)',
  examples: ['stickerwatermark SkyVerse | rashii', 'stickerwatermark SkyVerse'],
  permission: 'user',
  access: 'premium',
  minArgs: 1,
  maxArgs: null,
  cooldown: 3000,
  async execute(ctx) {
    const raw = preserveMultilineText(ctx.parsed.rawArgs ?? ctx.parsed.argumentText ?? '').trim();
    if (!raw) throw new Error('Masukkan nama pack. Contoh: stickerwatermark SkyVerse | rashii');
    const [pack = '', author = DEFAULT_STICKER_PACK_AUTHOR] = raw.split('|', 2).map((value) => value.trim());
    if (!pack) throw new Error('Nama pack tidak boleh kosong.');

    let inspected = inspectQuotedSticker(ctx.message);
    let recoveredFromCache = false;
    const quotedKey = getQuotedMessageKey(ctx.message);
    if (!inspected.detectedSoundSticker && quotedKey && typeof ctx.socket?.skyverseGetMessage === 'function') {
      const cachedOriginal = await ctx.socket.skyverseGetMessage(quotedKey).catch(() => null);
      if (cachedOriginal) {
        const cachedInspection = inspectQuotedSticker({
          message: { extendedTextMessage: { contextInfo: { quotedMessage: cachedOriginal } } },
        });
        if (cachedInspection.detectedSoundSticker) {
          inspected = { ...cachedInspection, sourceShape: 'cached-original/' + cachedInspection.sourceShape };
          recoveredFromCache = true;
        }
      }
    }

    // The outbound-message cache records this ID as a Sound Sticker even if
    // the quoted context or returned message shape has lost its audio field.
    // Never fall through to the ordinary-sticker path for a known sound sticker.
    const knownSoundSticker = Boolean(
      quotedKey
      && typeof ctx.socket?.skyverseIsSoundSticker === 'function'
      && ctx.socket.skyverseIsSoundSticker(quotedKey),
    );
    if (!inspected.detectedSoundSticker && knownSoundSticker) {
      logSoundStickerDiagnostic(ctx, {
        quotedKeys: inspected.quotedKeys,
        detectedSoundSticker: false,
        recoveredFromCache,
        knownSoundSticker: true,
        sourceShape: inspected.sourceShape,
        sendPath: 'refuse-missing-sound-payload',
      });
      throw new Error(
        'Pesan yang kamu reply tercatat sebagai Sound Sticker buatan SkyVerse, tetapi pasangan audio tidak berhasil dipulihkan dari cache. Watermark dibatalkan agar stiker tidak berubah menjadi bisu. Kirim ulang Sound Sticker melalui SkyVerse, lalu reply hasilnya dengan .swm.',
      );
    }
    const sound = inspected.parts;
    logSoundStickerDiagnostic(ctx, {
      quotedKeys: inspected.quotedKeys,
      detectedSoundSticker: inspected.detectedSoundSticker,
      recoveredFromCache,
      sourceShape: inspected.sourceShape,
      hasStickerMediaKey: Boolean(sound?.stickerMessage?.mediaKey),
      hasAudioMediaKey: Boolean(sound?.audioMessage?.mediaKey),
      sendPath: inspected.detectedSoundSticker ? 'sendAudioSticker' : 'regular-sticker',
    });

    ctx.media.enqueue(async () => {
      try {
        if (inspected.detectedSoundSticker) {
        if (!sound?.stickerMessage || !sound?.audioMessage) {
          throw new Error('Sound sticker dikenali, tetapi struktur audio tidak lengkap. Tidak ada fallback ke stiker biasa.');
        }
        const downloaded = await downloadAudioStickerParts(sound.stickerMessage, sound.audioMessage);
        const sourceMetadata = await readStickerMetadata(downloaded.webpBuffer);
        const watermarkedWebp = await ensureStickerWebpSize(downloaded.webpBuffer, {
          packname: pack.slice(0, 100),
          author: (author || DEFAULT_STICKER_PACK_AUTHOR).slice(0, 100),
        });

        logSoundStickerDiagnostic(ctx, {
          quotedKeys: inspected.quotedKeys,
          detectedSoundSticker: true,
          recoveredFromCache,
          sourceShape: inspected.sourceShape,
          hasStickerMediaKey: Boolean(sound.stickerMessage.mediaKey),
          hasAudioMediaKey: Boolean(sound.audioMessage.mediaKey),
          webpBytes: downloaded.webpBuffer.length,
          audioBytes: downloaded.audioBuffer.length,
          audioMagic: {
            ascii: downloaded.audioBuffer.subarray(0, 4).toString('ascii'),
            hex: downloaded.audioBuffer.subarray(0, 4).toString('hex'),
          },
          seconds: downloaded.durationSeconds,
          mimetype: downloaded.mimetype,
          audioReencoded: downloaded.audioReencoded,
          ptt: typeof sound.audioMessage.ptt === 'boolean' ? sound.audioMessage.ptt : null,
          waveformBytes: Number.isFinite(sound.audioMessage.waveform?.length) ? sound.audioMessage.waveform.length : 0,
          isAnimated: sound.stickerMessage.isAnimated ?? null,
          sendPath: 'sendAudioSticker',
        });

        await sendWatermarkedSoundSticker(
          ctx,
          sound.stickerMessage,
          watermarkedWebp,
          downloaded.audioBuffer,
          sound.audioMessage,
          downloaded,
        );
      } else {
        const media = await ctx.media.download();
        if (media.type !== 'sticker') {
          throw new Error('Reply sticker yang ingin diubah metadata-nya.');
        }
        const sourceMetadata = await readStickerMetadata(media.buffer);
        if (sourceMetadata?.['skyverse-sound-sticker'] === true) {
          throw new Error(
            'Sticker ini ditandai sebagai Sound Sticker buatan SkyVerse, tetapi pasangan audio tidak tersedia. Watermark dibatalkan agar suara tidak hilang. Kirim ulang Sound Sticker melalui SkyVerse lalu reply hasilnya dengan .swm.',
          );
        }
        const output = await rewriteStickerExif(media.buffer, {
          packname: pack.slice(0, 100),
          author: (author || 'SkyVerse').slice(0, 100),
          metadata: sourceMetadata ?? {},
        });
        logSoundStickerDiagnostic(ctx, {
          quotedKeys: inspected.quotedKeys,
          detectedSoundSticker: false,
          sourceShape: inspected.sourceShape,
          webpBytes: media.buffer.length,
          sendPath: 'regular-sticker',
        });
        await ctx.media.send(output, 'sticker');
      }
      } catch (error) {
        logSoundStickerDiagnostic(ctx, {
          detectedSoundSticker: inspected.detectedSoundSticker,
          sourceShape: inspected.sourceShape,
          sendPath: inspected.detectedSoundSticker ? 'sendAudioSticker-failed' : 'regular-sticker-failed',
          errorName: error?.name ?? 'Error',
          errorMessage: String(error?.message ?? error).slice(0, 500),
        });
        throw error;
      }
    });
  },
};
