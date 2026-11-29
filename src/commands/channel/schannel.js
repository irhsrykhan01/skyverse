import { prepareWAMessageMedia, generateWAMessageFromContent } from '@whiskeysockets/baileys';

export const command = {
  name: 'schannel',
  description: 'Mengubah video menjadi sound sticker dengan engine .sticker terbaru dan mengirimkannya ke Channel tersimpan.',
  category: 'sticker',
  aliases: ['sch'],
  usage: 'schannel (reply/kirim video di PM)',
  permission: 'user',
  minArgs: 0,
  maxArgs: 0,
  cooldown: 8000,
  async execute(ctx) {
    if (!ctx.isPrivate) {
      throw new Error('Gunakan .sch atau .schannel melalui PM bot. Kirim video ke PM, lalu reply videonya dengan command ini.');
    }

    const saved = ctx.newsletter.getSaved(ctx);
    if (!saved) {
      throw new Error(`Channel tujuan belum diatur. Gunakan ${ctx.config.prefix}setchannel <link/JID> terlebih dahulu.`);
    }

    const media = await ctx.media.download();
    if (media.type !== 'video') {
      throw new Error('Media harus berupa video. Kirim video langsung ke PM bot, lalu reply dengan .sch.');
    }

    const output = await ctx.media.toSoundStickerForStickerCommand(media.buffer);
    if (!output.audio) {
      throw new Error('Video ini tidak memiliki audio. Gunakan video bersuara seperti pada command .sticker.');
    }

    const channel = await ctx.newsletter.resolve(ctx, saved.id);
    await ctx.newsletter.assertCanPost(ctx, channel);

    const upload = ctx.socket.waUploadToServer;
    if (typeof upload !== 'function') {
      throw new Error('Baileys media uploader tidak tersedia.');
    }

    const [stickerContent, audioContent] = await Promise.all([
      prepareWAMessageMedia(
        { sticker: output.sticker, mimetype: 'image/webp' },
        { upload, jid: channel.id },
      ),
      prepareWAMessageMedia(
        { audio: output.audio, mimetype: 'audio/ogg; codecs=opus', ptt: false },
        { upload, jid: channel.id },
      ),
    ]);

    if (!stickerContent?.stickerMessage || !audioContent?.audioMessage) {
      throw new Error('Gagal menyiapkan media sound sticker untuk Channel.');
    }

    const stickerPayload = {
      ...stickerContent.stickerMessage,
      mimetype: 'image/webp',
      width: 512,
      height: 512,
      isAnimated: true,
      isAvatar: false,
      isAiSticker: false,
      isLottie: false,
      stickerSentTs: Date.now(),
      stickerEmoji: '🎵',
      audioMessage: {
        ...audioContent.audioMessage,
        mimetype: 'audio/ogg; codecs=opus',
        seconds: output.seconds,
      },
    };

    // audioStickerMessage is the native envelope; the WAProto adapter below
    // maps it to Baileys' internal stickerMessage shape before field-134 encoding.
    const generated = generateWAMessageFromContent(
      channel.id,
      {
        audioStickerMessage: {
          message: {
            stickerMessage: stickerPayload,
          },
        },
      },
      { userJid: ctx.socket.user?.id },
    );

    await ctx.socket.relayMessage(channel.id, generated.message, {
      messageId: generated.key.id,
    });

    const durationNote = output.trimmed
      ? `\nAudio diambil dari ${output.seconds.toFixed(1)} detik pertama video.`
      : '';

    await ctx.reply(`Sound sticker sudah dikirim ke Channel *${channel.name}*. Cek Channel untuk memastikan hasilnya muncul.${durationNote}`);
  },
};
