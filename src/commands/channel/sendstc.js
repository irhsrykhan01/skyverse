import { randomBytes } from 'node:crypto';
import { prepareWAMessageMedia } from '@whiskeysockets/baileys';

export const command = {
  name: 'sendstc',
  description: 'Membuat sound sticker dari video/audio PM lalu mengirimkannya ke Channel owner.',
  category: 'sticker',
  usage: 'sendstc (reply/kirim video atau audio di PM)',
  permission: 'owner',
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

    const stickerPayload = stickerMedia.stickerMessage;
    stickerPayload.isAnimated = true;
    stickerPayload.width = 512;
    stickerPayload.height = 512;
    stickerPayload.stickerSentTs = Date.now();
    stickerPayload.isAvatar = false;
    stickerPayload.isAiSticker = false;
    stickerPayload.isLottie = false;
    stickerPayload.audioMessage = {
      ...audioMedia.audioMessage,
      mimetype: 'audio/ogg; codecs=opus',
      seconds: output.seconds,
    };

    const relayPayload = {
      messageContextInfo: {
        messageSecret: randomBytes(32),
        limitSharingV2: {
          sharingLimited: false,
          trigger: 1,
          limitSharingSettingTimestamp: Date.now(),
          initiatedByMe: true,
        },
      },
      audioStickerMessage: {
        message: {
          stickerMessage: stickerPayload,
        },
      },
    };

    // Jangan sertakan quoted/context dari PM ketika mengirim ke Channel.
    await ctx.socket.relayMessage(channel.id, relayPayload, {});

    const durationNote = output.trimmed
      ? ` Durasi dibatasi menjadi ${output.seconds} detik.`
      : '';
    await ctx.reply(`✅ Sound sticker berhasil dikirim ke Channel *${channel.name}*.${durationNote}\nResolusi: 512×512 | FPS: ${output.fps} | Ukuran WebP: ${Math.ceil(output.stickerBytes / 1024)} KB.`);
  },
};
