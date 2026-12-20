import {
  downloadContentFromMessage,
  normalizeMessageContent,
} from '@whiskeysockets/baileys';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runProcess } from '../../services/media/ffmpeg.js';
import { addExif } from '../../services/media/sticker-metadata.js';
import { DEFAULT_STICKER_PACK_AUTHOR } from '../../services/media/sticker-exif.js';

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
      ? { stickerMessage, audioMessage, contextInfo, quoted: normalized }
      : { stickerMessage, audioMessage: null, contextInfo, quoted: normalized },
  };
}

export function getAudioStickerParts(message) {
  return inspectQuotedSticker(message).parts;
}

async function streamToBuffer(stream, maxBytes, label) {
  const chunks = [];
  let total = 0;
  for await (const chunk of stream) {
    total += chunk.length;
    if (total > maxBytes) throw new Error(label + ' melebihi batas ukuran.');
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks, total);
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
      && probe.stream?.codec_name === 'opus'
      && Number(probe.stream?.sample_rate) === 48000
      && Number(probe.stream?.channels) === 1;

    let audioBuffer = sourceBuffer;
    if (!isOggOpus) {
      await runProcess('ffmpeg', [
        '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
        '-i', inputPath,
        '-map', '0:a:0',
        '-vn',
        '-t', '30',
        '-af', 'aresample=48000:async=1,asetpts=PTS-STARTPTS',
        '-avoid_negative_ts', 'make_zero',
        '-map_metadata', '-1',
        '-map_chapters', '-1',
        '-c:a', 'libopus',
        '-b:a', '36k',
        '-ar', '48000',
        '-ac', '1',
        '-application', 'voip',
        '-frame_duration', '20',
        '-f', 'ogg',
        outputPath,
      ], { timeoutMs: 30_000, queueWaitTimeoutMs: 15_000 });
      audioBuffer = await readFile(outputPath);
      probe = await probeAudioFile(outputPath);
      if (audioBuffer.length < 100
        || audioBuffer.subarray(0, 4).toString('ascii') !== 'OggS'
        || !audioBuffer.subarray(0, 512).includes(Buffer.from('OpusHead', 'ascii'))
        || !probe.formats.includes('ogg')
        || probe.stream?.codec_name !== 'opus'
        || Number(probe.stream?.sample_rate) !== 48000
        || Number(probe.stream?.channels) !== 1) {
        throw new Error('Konversi audio gagal menghasilkan OGG Opus mono 48 kHz yang valid.');
      }
    }

    if (!Number.isFinite(probe.duration) || probe.duration <= 0 || probe.duration > 30) {
      throw new Error('Durasi audio sound sticker tidak valid atau melebihi 30 detik.');
    }
    if (audioBuffer.length > MAX_AUDIO_BYTES) {
      throw new Error('Audio OGG Opus melebihi batas WhatsApp 1 MB.');
    }
    return {
      audioBuffer,
      durationSeconds: Math.max(1, Math.ceil(probe.duration)),
      mimetype: 'audio/ogg; codecs=opus',
    };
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
  const [webpBuffer, downloadedAudio] = await Promise.all([
    streamToBuffer(stickerStream, MAX_STICKER_DOWNLOAD_BYTES, 'WebP sound sticker'),
    streamToBuffer(audioStream, MAX_AUDIO_INPUT_BYTES, 'Audio sound sticker'),
  ]);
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
  if (!Buffer.isBuffer(audioBuffer) || audioBuffer.length === 0) {
    throw new Error('Audio sound sticker kosong; pengiriman dibatalkan agar tidak menjadi stiker bisu.');
  }
  if (!isValidOpusStickerAudio(audioBuffer)) {
    throw new Error('Audio sound sticker bukan OGG Opus valid; pengiriman dibatalkan.');
  }

  const seconds = Number.isFinite(audioInfo.durationSeconds)
    ? Math.max(1, Math.round(audioInfo.durationSeconds))
    : null;
  // Match .saudio exactly: ctx.media.sendSoundSticker(stickerWebp, opusBuffer, { seconds, emoji }).
  // This delegates both fresh E2EE uploads and WAProto field 134/26 wrapping to Baileys 7.2.2.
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
    const raw = ctx.parsed.args.join(' ').trim();
    if (!raw) throw new Error('Masukkan nama pack. Contoh: stickerwatermark SkyVerse | rashii');
    const [pack = '', author = DEFAULT_STICKER_PACK_AUTHOR] = raw.split('|', 2).map((value) => value.trim());
    if (!pack) throw new Error('Nama pack tidak boleh kosong.');

    const inspected = inspectQuotedSticker(ctx.message);
    const sound = inspected.parts;
    logSoundStickerDiagnostic(ctx, {
      quotedKeys: inspected.quotedKeys,
      detectedSoundSticker: inspected.detectedSoundSticker,
      sourceShape: inspected.sourceShape,
      hasStickerMediaKey: Boolean(sound?.stickerMessage?.mediaKey),
      hasAudioMediaKey: Boolean(sound?.audioMessage?.mediaKey),
      sendPath: inspected.detectedSoundSticker ? 'sendAudioSticker' : 'regular-sticker',
    });

    await ctx.react('⏳');
    try {
      if (inspected.detectedSoundSticker) {
        if (!sound?.stickerMessage || !sound?.audioMessage) {
          throw new Error('Sound sticker dikenali, tetapi struktur audio tidak lengkap. Tidak ada fallback ke stiker biasa.');
        }
        const downloaded = await downloadAudioStickerParts(sound.stickerMessage, sound.audioMessage);
        const watermarkedWebp = await addExif(downloaded.webpBuffer, {
          packname: pack.slice(0, 100),
          author: (author || DEFAULT_STICKER_PACK_AUTHOR).slice(0, 100),
        });
        if (watermarkedWebp.length > MAX_SOUND_STICKER_BYTES) {
          throw new Error('WebP setelah EXIF berukuran ' + (watermarkedWebp.length / 1024).toFixed(1) + ' KB; batas sound sticker 500 KB.');
        }

        logSoundStickerDiagnostic(ctx, {
          quotedKeys: inspected.quotedKeys,
          detectedSoundSticker: true,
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
        const output = await addExif(media.buffer, {
          packname: pack.slice(0, 100),
          author: (author || 'SkyVerse').slice(0, 100),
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
      await ctx.react('☑️');
    } catch (error) {
      logSoundStickerDiagnostic(ctx, {
        detectedSoundSticker: inspected.detectedSoundSticker,
        sourceShape: inspected.sourceShape,
        sendPath: inspected.detectedSoundSticker ? 'sendAudioSticker-failed' : 'regular-sticker-failed',
        errorName: error?.name ?? 'Error',
        errorMessage: String(error?.message ?? error).slice(0, 500),
      });
      await ctx.react('❌');
      throw error;
    }
  },
};
