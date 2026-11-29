import { generateWAMessageFromContent, prepareWAMessageMedia } from '@whiskeysockets/baileys';

export const command = {
  name: 'sendstc',
  description: 'Membuat sound sticker dari video/audio PM lalu mengirimkannya ke Channel pribadi pengguna.',
  category: 'sticker',
  usage: 'sendstc (reply/kirim video atau audio di PM)',
  permission: 'user',
  minArgs: 0,
  maxArgs: 0,
  cooldown: 8000,
  async execute(ctx) {
    if (!ctx.isPrivate) {
      throw new Error('Gunakan .sendstc melalui PM bot. Kirim video/audio, lalu reply medianya dengan command ini.');
    }

    const saved = ctx.newsletter.getSaved(ctx);
    if (!saved) {
      throw new Error('Channel tujuan belum diatur. Gunakan .setchannel <link saluran> terlebih dahulu.');
    }

    const media = await ctx.media.download();
    if (!['video', 'audio'].includes(media.type)) {
      throw new Error('Media harus berupa video bersuara atau audio. Kirim ke PM, lalu reply dengan .sendstc.');
    }

    const channel = await ctx.newsletter.resolve(ctx, saved.id);
    await ctx.newsletter.assertCanPost(ctx, channel);

    await ctx.reply('⏳ Membuat sound sticker dan mengirimkannya ke Channel...');

    const output = await ctx.media.toChannelSoundSticker(media.buffer);
    const upload = ctx.socket.waUploadToServer;
    if (typeof upload !== 'function') {
      throw new Error('Baileys media uploader tidak tersedia.');
    }

    const [stickerMedia, audioMedia] = await Promise.all([
      prepareWAMessageMedia(
        { sticker: output.sticker, mimetype: 'image/webp' },
        { upload, jid: channel.id },
      ),
      prepareWAMessageMedia(
        { audio: output.audio, mimetype: 'audio/ogg; codecs=opus', ptt: false },
        { upload, jid: channel.id },
      ),
    ]);

    if (!stickerMedia?.stickerMessage || !audioMedia?.audioMessage) {
      throw new Error('Gagal menyiapkan media sound sticker untuk Channel.');
    }

    const generated = generateWAMessageFromContent(
      channel.id,
      {
        stickerMessage: {
          ...stickerMedia.stickerMessage,
          mimetype: 'image/webp',
          isAnimated: true,
          width: 512,
          height: 512,
          stickerSentTs: Date.now(),
          isAvatar: false,
          isAiSticker: false,
          isLottie: false,
          audioMessage: {
            ...audioMedia.audioMessage,
            mimetype: 'audio/ogg; codecs=opus',
            seconds: output.seconds,
          },
          stickerEmoji: '🎵',
        },
      },
      { userJid: ctx.socket.user?.id },
    );

    // Gunakan WAProto patch SkyVerse; jangan bawa quoted/context dari PM.
    await ctx.socket.relayMessage(channel.id, generated.message, {
      messageId: generated.key.id,
    });

    const durationNote = output.trimmed
      ? ` Durasi dibatasi menjadi ${output.seconds} detik.`
      : '';
    await ctx.reply(`✅ Sound sticker berhasil dikirim ke Channel *${channel.name}*.${durationNote}\nResolusi: 512×512 | FPS: ${output.fps} | Ukuran WebP: ${Math.ceil(output.stickerBytes / 1024)} KB.`);
  },
};
