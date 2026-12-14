import { randomBytes } from 'node:crypto';
import { sendA2UISoundStickerChoice } from '../../platform/whatsapp/a2ui.js';

const pendingSoundStickers = new Map();
const PENDING_TTL = 2 * 60 * 1000;
const MAX_PENDING = 20;

function prunePending() {
  const now = Date.now();
  for (const [token, item] of pendingSoundStickers) {
    if (item.expiresAt <= now) pendingSoundStickers.delete(token);
  }
  while (pendingSoundStickers.size > MAX_PENDING) {
    pendingSoundStickers.delete(pendingSoundStickers.keys().next().value);
  }
}

export const command = {
  name: 'sticker',
  description: 'Membuat stiker biasa dari gambar atau video. Video bersuara akan menawarkan pilihan Sound Sticker.',
  category: 'sticker',
  aliases: ['s'],
  usage: 'sticker (reply/kirim gambar atau video)',
  permission: 'user',
  minArgs: 0,
  maxArgs: 2,
  cooldown: 0,
  async execute(ctx) {
    const [action, token] = ctx.parsed?.args ?? [];

    if (action === 'confirm' || action === 'cancel') {
      prunePending();
      const pending = pendingSoundStickers.get(String(token ?? ''));
      if (!pending || pending.chatId !== ctx.chatId || pending.senderJid !== ctx.senderJid) {
        throw new Error('Pilihan Sound Sticker sudah kedaluwarsa atau bukan milik kamu. Jalankan .s lagi.');
      }
      pendingSoundStickers.delete(String(token));
      if (action === 'cancel') {
        await ctx.reply('Oke, stiker biasa tetap digunakan. Tidak ada audio yang ditambahkan.');
        return;
      }
      await ctx.media.sendSoundSticker(pending.output.sticker, pending.output.audio, {
        seconds: pending.output.seconds,
        emoji: '🎵',
      });
      if (pending.output.trimmed) {
        await ctx.reply('Audio sumber melebihi 30 detik. Sound Sticker dibuat dari bagian awal video.');
      }
      return;
    }

    const media = await ctx.media.download();
    if (!['image', 'video'].includes(media.type)) {
      throw new Error('Sticker hanya mendukung gambar atau video. Reply/kirim gambar atau video terlebih dahulu.');
    }

    if (media.type === 'image') {
      const output = await ctx.media.toSticker(media.buffer);
      await ctx.media.send(output, 'sticker');
      return;
    }

    // Generate the ordinary animated sticker first. Keep any extracted audio
    // only temporarily so the user can explicitly opt in through A2UI.
    let output;
    try {
      output = await ctx.media.toChannelSoundSticker(media.buffer);
    } catch (error) {
      const ordinarySticker = await ctx.media.toAnimatedSticker(media.buffer);
      await ctx.media.send(ordinarySticker, 'sticker');
      await ctx.reply('Stiker biasa berhasil dibuat. Audio video tidak dapat diproses menjadi Sound Sticker kali ini.');
      return;
    }
    await ctx.media.send(output.sticker, 'sticker');
    if (!output.audio) return;

    prunePending();
    const choiceToken = randomBytes(12).toString('hex');
    pendingSoundStickers.set(choiceToken, {
      chatId: ctx.chatId,
      senderJid: ctx.senderJid,
      output,
      expiresAt: Date.now() + PENDING_TTL,
    });
    try {
      await sendA2UISoundStickerChoice(ctx.socket, ctx.chatId, {
        prefix: ctx.config.prefix,
        token: choiceToken,
      });
    } catch (error) {
      await ctx.reply('Video ini memiliki audio. Jika ingin Sound Sticker, balas pesan ini dengan ' + ctx.config.prefix + 'sticker confirm ' + choiceToken + '.');
    }
  },
};
