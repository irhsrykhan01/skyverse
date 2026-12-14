import { randomBytes } from 'node:crypto';

export async function relayChannelSoundSticker(socket, channelJid, stickerMessage) {
  if (typeof channelJid !== 'string' || !channelJid.endsWith('@newsletter')) {
    throw new Error('Tujuan sound sticker harus berupa WhatsApp Channel yang valid.');
  }
  if (!stickerMessage || typeof stickerMessage !== 'object' || !stickerMessage.audioMessage) {
    throw new Error('Payload sound sticker Channel tidak valid.');
  }
  const audio = stickerMessage.audioMessage;
  const seconds = Number(audio.seconds);
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 30) {
    throw new Error('Durasi AudioMessage sound sticker Channel harus berupa bilangan bulat 1–30 detik.');
  }
  if (!/^audio\\/ogg(?:;\\s*codecs=opus)?$/i.test(String(audio.mimetype ?? ''))) {
    throw new Error('Sound sticker Channel wajib menggunakan audio/ogg; codecs=opus.');
  }
  if (typeof socket?.relayMessage !== 'function') {
    throw new Error('Baileys relayMessage tidak tersedia.');
  }

  const timestamp = Date.now();
  const relayPayload = {
    messageContextInfo: {
      messageSecret: randomBytes(32),
      limitSharingV2: {
        sharingLimited: false,
        trigger: 1,
        limitSharingSettingTimestamp: timestamp,
        initiatedByMe: true,
      },
    },
    audioStickerMessage: {
      message: {
        stickerMessage,
      },
    },
  };

  const messageId = typeof socket.generateMessageTag === 'function'
    ? socket.generateMessageTag()
    : `skyverse-${timestamp}-${randomBytes(8).toString('hex')}`;

  await socket.relayMessage(channelJid, relayPayload, { messageId });
  return messageId;
}
