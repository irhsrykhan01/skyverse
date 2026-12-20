import {
  downloadContentFromMessage,
  normalizeMessageContent,
} from '@whiskeysockets/baileys';
import { addExif } from '../../services/media/sticker-metadata.js';
import { DEFAULT_STICKER_PACK_AUTHOR } from '../../services/media/sticker-exif.js';

const MAX_SOUND_STICKER_BYTES = 500 * 1024;
const MAX_STICKER_DOWNLOAD_BYTES = 1024 * 1024;
const MAX_AUDIO_DOWNLOAD_BYTES = 1_000_000;

function getQuotedMessageContext(message) {
  const root = normalizeMessageContent(message?.message ?? message) ?? message?.message ?? message;
  const queue = [root];
  const visited = new Set();
  const contextKeys = [
    'extendedTextMessage', 'imageMessage', 'videoMessage', 'ptvMessage',
    'audioMessage', 'stickerMessage', 'audioStickerMessage', 'documentMessage',
  ];
  const wrapperKeys = [
    'ephemeralMessage', 'viewOnceMessage', 'viewOnceMessageV2',
    'viewOnceMessageV2Extension', 'documentWithCaptionMessage',
    'editedMessage', 'protocolMessage', 'audioStickerMessage',
  ];

  while (queue.length) {
    const current = queue.shift();
    if (!current || typeof current !== 'object' || visited.has(current)) continue;
    visited.add(current);

    for (const key of contextKeys) {
      const contextInfo = current[key]?.contextInfo;
      if (contextInfo?.quotedMessage) return contextInfo;
    }
    if (current.contextInfo?.quotedMessage) return current.contextInfo;

    for (const key of wrapperKeys) {
      const nested = current[key]?.message ?? current[key];
      if (nested && typeof nested === 'object' && nested !== current[key]) queue.push(nested);
    }
    if (current.message && typeof current.message === 'object') queue.push(current.message);
  }
  return null;
}

/**
 * Resolve both sound-sticker encodings seen in WhatsApp/WAProto:
 * - stickerMessage.audioMessage (field 26 on stickerMessage)
 * - audioStickerMessage containing stickerMessage + audioMessage, either
 *   directly or under its message envelope (field 134 wrapper).
 *
 * Keep the original protobuf objects intact; only their media bytes are
 * downloaded and the visual WebP is modified by the watermark command.
 */
export function getAudioStickerParts(message) {
  const contextInfo = getQuotedMessageContext(message);
  const quotedRaw = contextInfo?.quotedMessage;
  if (!quotedRaw) return null;

  const quoted = normalizeMessageContent(quotedRaw) ?? quotedRaw;
  const audioStickerWrapper = quoted?.audioStickerMessage ?? null;
  const audioStickerContent = audioStickerWrapper?.message ?? audioStickerWrapper;

  const stickerData = audioStickerContent?.stickerMessage
    ?? audioStickerWrapper?.stickerMessage
    ?? quoted?.stickerMessage
    ?? null;
  const audioData = audioStickerContent?.audioMessage
    ?? audioStickerWrapper?.audioMessage
    ?? stickerData?.audioMessage
    ?? null;

  if (!stickerData || !audioData) return null;

  return {
    contextInfo,
    quoted,
    stickerMessage: stickerData,
    audioMessage: audioData,
    wrapperType: audioStickerWrapper ? 'audioStickerMessage' : 'stickerMessage',
  };
}

async function streamToBuffer(stream, maxBytes, label) {
  const chunks = [];
  let total = 0;
  for await (const chunk of stream) {
    total += chunk.length;
    if (total > maxBytes) throw new Error(label + ' melebihi batas ukuran.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}

async function downloadAudioStickerParts(stickerData, audioData = stickerData?.audioMessage) {
  if (!stickerData || !audioData) {
    throw new Error('Struktur sound sticker tidak lengkap: media visual atau audio tidak ditemukan.');
  }

  const [stickerStream, audioStream] = await Promise.all([
    downloadContentFromMessage(stickerData, 'sticker'),
    downloadContentFromMessage(audioData, 'audio'),
  ]);
  const [stickerBuffer, audioBuffer] = await Promise.all([
    streamToBuffer(stickerStream, MAX_STICKER_DOWNLOAD_BYTES, 'Visual sound sticker'),
    streamToBuffer(audioStream, MAX_AUDIO_DOWNLOAD_BYTES, 'Audio sound sticker'),
  ]);

  if (stickerBuffer.length < 16) {
    throw new Error('Visual sound sticker kosong atau tidak valid.');
  }
  if (!isValidOpusStickerAudio(audioBuffer)) {
    throw new Error('Audio sound sticker tidak valid: wajib berupa OGG/Opus dengan header OpusHead. Audio asli tidak dikirim agar hasil tidak menjadi stiker bisu.');
  }
  return { stickerBuffer, audioBuffer };
}

export function isValidOpusStickerAudio(buffer) {
  return Buffer.isBuffer(buffer)
    && buffer.length >= 100
    && buffer.subarray(0, 4).toString('ascii') === 'OggS'
    && buffer.subarray(0, 512).includes(Buffer.from('OpusHead', 'ascii'));
}

function normalizeSoundStickerSeconds(value) {
  const seconds = Number(value);
  return Math.max(1, Math.min(30, Math.round(Number.isFinite(seconds) && seconds > 0 ? seconds : 1)));
}

export async function sendWatermarkedSoundSticker(ctx, stickerData, stickerBuffer, audioBuffer, audioData) {
  const seconds = Number(audioData?.seconds);
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 30) {
    throw new Error('Audio sound sticker harus berdurasi 1–30 detik. Audio asli tidak dikirim agar hasil tidak menjadi stiker bisu.');
  }
  if (!isValidOpusStickerAudio(audioBuffer)) {
    throw new Error('Audio sound sticker tidak valid: wajib berupa OGG/Opus dengan header OpusHead.');
  }
  if (audioBuffer.length > MAX_AUDIO_DOWNLOAD_BYTES) {
    throw new Error('Audio sound sticker melebihi batas 1 MB.');
  }
  if (String(ctx.chatId).endsWith('@newsletter') || ['channel', 'broadcast', 'status'].includes(ctx.chatType)) {
    throw new Error('WhatsApp/Baileys tidak mendukung sound sticker untuk Channel atau Status. Kirim ke chat pribadi atau grup.');
  }
  if (typeof ctx.media?.sendSoundSticker !== 'function') {
    throw new Error('Helper pengiriman sound sticker SkyVerse tidak tersedia.');
  }

  // Baileys 7.2.2 owns validation, uploads, and audioStickerMessage encoding.
  // Keep the original Opus bytes intact and let its native sender build the envelope.
  return ctx.media.sendSoundSticker(stickerBuffer, audioBuffer, {
    seconds: normalizeSoundStickerSeconds(seconds),
    emoji: stickerData?.stickerEmoji ?? '🎵',
    width: stickerData?.width,
    height: stickerData?.height,
    isAnimated: typeof stickerData?.isAnimated === 'boolean' ? stickerData.isAnimated : undefined,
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

    const audioSticker = getAudioStickerParts(ctx.message);
    await ctx.react('⏳');
    try {
      if (audioSticker) {
        const parts = await downloadAudioStickerParts(
          audioSticker.stickerMessage,
          audioSticker.audioMessage,
        );
        // EXIF is injected into the WebP visual only. The original Ogg/Opus
        // bytes are passed through unchanged to preserve audio compatibility.
        const watermarkedSticker = await addExif(parts.stickerBuffer, {
          packname: pack.slice(0, 100),
          author: (author || DEFAULT_STICKER_PACK_AUTHOR).slice(0, 100),
        });

        if (watermarkedSticker.length > MAX_SOUND_STICKER_BYTES) {
          const sizeKb = (watermarkedSticker.length / 1024).toFixed(1);
          throw new Error('Hasil sound sticker setelah EXIF berukuran ' + sizeKb + ' KB. Batas maksimal adalah 500 KB; watermark tidak dikirim.');
        }

        await sendWatermarkedSoundSticker(
          ctx,
          audioSticker.stickerMessage,
          watermarkedSticker,
          parts.audioBuffer,
          audioSticker.audioMessage,
        );
      } else {
        // Keep the original regular/animated sticker path unchanged.
        const media = await ctx.media.download();
        if (media.type !== 'sticker') {
          throw new Error('Reply sticker yang ingin diubah metadata-nya.');
        }
        const output = await addExif(media.buffer, {
          packname: pack.slice(0, 100),
          author: (author || 'SkyVerse').slice(0, 100),
        });
        await ctx.media.send(output, 'sticker');
      }

      await ctx.react('☑️');
    } catch (error) {
      await ctx.react('❌');
      throw error;
    }
  },
};
