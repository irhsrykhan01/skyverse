import { downloadMediaMessage, normalizeMessageContent } from '@whiskeysockets/baileys';
import { addExif } from '../../services/media/sticker-metadata.js';

function getQuotedMessageContext(message) {
  const content = normalizeMessageContent(message?.message ?? message) ?? message?.message ?? message;
  return content?.extendedTextMessage?.contextInfo
    ?? content?.imageMessage?.contextInfo
    ?? content?.videoMessage?.contextInfo
    ?? content?.conversation?.contextInfo
    ?? null;
}

export function getAudioStickerParts(message) {
  const contextInfo = getQuotedMessageContext(message);
  const quotedRaw = contextInfo?.quotedMessage;
  if (!quotedRaw) return null;

  const quoted = normalizeMessageContent(quotedRaw) ?? quotedRaw;
  const wrapper = quoted?.audioStickerMessage?.message
    ?? quoted?.audioStickerMessage?.message?.message
    ?? null;
  const stickerMessage = wrapper?.stickerMessage
    ?? quoted?.stickerMessage
    ?? null;
  const audioMessage = stickerMessage?.audioMessage
    ?? wrapper?.audioMessage
    ?? quoted?.audioMessage
    ?? null;

  if (!stickerMessage || !audioMessage) return null;
  return { contextInfo, stickerMessage, audioMessage };
}

async function downloadAudioStickerAudio(ctx, parts) {
  const key = {
    remoteJid: ctx.chatId,
    id: parts.contextInfo.stanzaId,
    participant: parts.contextInfo.participant,
    fromMe: false,
  };
  const audio = await downloadMediaMessage(
    { key, message: { audioMessage: parts.audioMessage } },
    'buffer',
    {},
    { logger: console },
  );
  if (!Buffer.isBuffer(audio) || audio.length < 100
    || audio.subarray(0, 4).toString('ascii') !== 'OggS') {
    throw new Error('Audio pada sound sticker tidak valid atau gagal diunduh.');
  }
  return audio;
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
    let media;
    if (audioSticker) {
      // The visible WebP and its Opus track are separate media payloads.
      // Keep both so a sound sticker never degrades into a regular sticker.
      media = await ctx.media.download();
      if (media.type !== 'sticker') throw new Error('Reply sound sticker yang ingin diubah metadata-nya.');
    } else {
      media = await ctx.media.download();
      if (media.type !== 'sticker') throw new Error('Reply sticker yang ingin diubah metadata-nya.');
    }

    await ctx.react('⏳');
    try {
      const output = await addExif(media.buffer, {
        packname: pack.slice(0, 100),
        author: (author || 'SkyVerse').slice(0, 100),
      });

      if (audioSticker) {
        const audio = await downloadAudioStickerAudio(ctx, audioSticker);
        await ctx.media.sendSoundSticker(output, audio, {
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
