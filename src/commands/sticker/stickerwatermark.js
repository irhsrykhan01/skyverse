import { downloadContentFromMessage, normalizeMessageContent } from '@whiskeysockets/baileys';
import { addExif } from '../../services/media/sticker-metadata.js';

function getQuotedMessageContext(message) {
  const root = normalizeMessageContent(message?.message ?? message) ?? message?.message ?? message;
  const queue = [root];
  const visited = new Set();
  const contextKeys = [
    'extendedTextMessage', 'imageMessage', 'videoMessage', 'ptvMessage',
    'audioMessage', 'stickerMessage', 'documentMessage',
  ];
  const wrapperKeys = [
    'ephemeralMessage', 'viewOnceMessage', 'viewOnceMessageV2',
    'viewOnceMessageV2Extension', 'documentWithCaptionMessage',
    'editedMessage', 'protocolMessage',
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
      if (nested && typeof nested === 'object') queue.push(nested);
    }
    if (current.message && typeof current.message === 'object') queue.push(current.message);
  }
  return null;
}

export function getAudioStickerParts(message) {
  const contextInfo = getQuotedMessageContext(message);
  const quotedRaw = contextInfo?.quotedMessage;
  if (!quotedRaw) return null;

  const quoted = normalizeMessageContent(quotedRaw) ?? quotedRaw;
  const stickerMessage = quoted?.audioStickerMessage?.message?.stickerMessage
    ?? quoted?.stickerMessage
    ?? null;
  const audioMessage = stickerMessage?.audioMessage ?? null;

  if (!stickerMessage || !audioMessage) return null;
  return { contextInfo, stickerMessage, audioMessage };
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

async function downloadAudioStickerParts(parts) {
  const [stickerStream, audioStream] = await Promise.all([
    downloadContentFromMessage(parts.stickerMessage, 'sticker'),
    downloadContentFromMessage(parts.audioMessage, 'audio'),
  ]);
  const [sticker, audio] = await Promise.all([
    streamToBuffer(stickerStream, 1024 * 1024, 'Visual sound sticker'),
    streamToBuffer(audioStream, 2 * 1024 * 1024, 'Audio sound sticker'),
  ]);
  if (sticker.length < 16) throw new Error('Visual sound sticker kosong atau tidak valid.');
  if (audio.length < 100 || audio.subarray(0, 4).toString('ascii') !== 'OggS') {
    throw new Error('Audio pada sound sticker tidak valid atau gagal diunduh.');
  }
  return { sticker, audio };
}

export const command = {
  name: 'stickerwatermark',
  description: 'Mengubah nama pack dan author sticker tanpa mengubah gambar maupun audio sticker.',
  category: 'sticker',
  aliases: ['swm'],
  usage: 'stickerwatermark <pack> | <author> (reply sticker)',
  examples: ['stickerwatermark SkyVerse | rashii', 'stickerwatermark SkyVerse'],
  permission: 'user',
  minArgs: 1,
  maxArgs: null,
  cooldown: 3000,
  async execute(ctx) {
    const raw = ctx.parsed.args.join(' ').trim();
    if (!raw) throw new Error('Masukkan nama pack. Contoh: stickerwatermark SkyVerse | rashii');
    const [pack = '', author = 'SkyVerse'] = raw.split('|', 2).map((value) => value.trim());
    if (!pack) throw new Error('Nama pack tidak boleh kosong.');

    const audioSticker = getAudioStickerParts(ctx.message);
    await ctx.react('⏳');
    try {
      let stickerBuffer;
      let audioBuffer = null;

      if (audioSticker) {
        // Download both payloads directly: a sound sticker is a WebP visual
        // plus a separate Opus track inside its audioStickerMessage envelope.
        const parts = await downloadAudioStickerParts(audioSticker);
        stickerBuffer = parts.sticker;
        audioBuffer = parts.audio;
      } else {
        const media = await ctx.media.download();
        if (media.type !== 'sticker') throw new Error('Reply sticker yang ingin diubah metadata-nya.');
        stickerBuffer = media.buffer;
      }

      const output = await addExif(stickerBuffer, {
        packname: pack.slice(0, 100),
        author: (author || 'SkyVerse').slice(0, 100),
      });

      if (audioSticker) {
        await ctx.media.sendSoundSticker(output, audioBuffer, {
          seconds: audioSticker.audioMessage.seconds,
          emoji: audioSticker.stickerMessage.stickerEmoji ?? '🎵',
        });
      } else {
        await ctx.media.send(output, 'sticker');
      }
      await ctx.react('☑️');
    } catch (error) {
      await ctx.react('❌');
      throw error;
    }
  },
};
