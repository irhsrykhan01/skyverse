import { normalizeMessageContent } from '@whiskeysockets/baileys';

const pendingVisuals = new Map();
const PENDING_TTL = 10 * 60 * 1000;
const MAX_PENDING = 20;

export function getDirectMediaContent(message) {
  const content = normalizeMessageContent(message?.message ?? message);
  if (!content) return null;
  return content.videoMessage || content.ptvMessage || content.imageMessage
    || content.stickerMessage || content.audioMessage || content.documentMessage
    || content.documentWithCaptionMessage?.message?.documentMessage
    ? content : null;
}

function getQuotedMessage(message) {
  const content = normalizeMessageContent(message?.message ?? message);
  const context = content?.extendedTextMessage?.contextInfo
    ?? content?.imageMessage?.contextInfo
    ?? content?.videoMessage?.contextInfo
    ?? content?.audioMessage?.contextInfo
    ?? content?.stickerMessage?.contextInfo
    ?? content?.documentMessage?.contextInfo;
  if (!context?.quotedMessage || !context?.stanzaId) return null;
  return {
    key: {
      remoteJid: message.key?.remoteJid,
      id: context.stanzaId,
      participant: context.participant,
      fromMe: false,
    },
    message: normalizeMessageContent(context.quotedMessage) ?? context.quotedMessage,
  };
}

function getNestedVisual(audioMessage) {
  const content = audioMessage?.message;
  const audio = content?.audioMessage ?? content?.documentMessage;
  const context = audio?.contextInfo;
  if (!context?.quotedMessage || !context?.stanzaId) return null;
  return {
    key: {
      remoteJid: audioMessage.key?.remoteJid,
      id: context.stanzaId,
      participant: context.participant,
      fromMe: false,
    },
    message: normalizeMessageContent(context.quotedMessage) ?? context.quotedMessage,
  };
}

function prunePending() {
  const now = Date.now();
  for (const [key, item] of pendingVisuals) {
    if (item.expiresAt <= now) pendingVisuals.delete(key);
  }
  while (pendingVisuals.size > MAX_PENDING) pendingVisuals.delete(pendingVisuals.keys().next().value);
}

function pendingKey(ctx) {
  return ctx.chatId + ':' + ctx.senderJid;
}

function userInputError(message) {
  const error = new Error(message);
  error.code = 'USER_INPUT';
  return error;
}

async function measureStage(stages, name, task) {
  const startedAt = Date.now();
  try {
    return await task();
  } finally {
    stages[name] = Math.max(0, Date.now() - startedAt);
  }
}

async function askForAudio(ctx, visualMessage) {
  prunePending();
  pendingVisuals.set(pendingKey(ctx), {
    visualMessage,
    expiresAt: Date.now() + PENDING_TTL,
  });
  await ctx.reply(
    'Media visual sudah diterima. Sekarang kirim audio atau Voice Note sebagai balasan ke media tersebut, lalu jalankan .saudio dengan membalas pesan audio itu.\n\nAudio akan digabungkan ke gambar/stiker/video yang tadi kamu pilih.',
  );
}

export const command = {
  name: 'saudio',
  description: 'Membuat Sound Sticker dari video bersuara atau menggabungkan gambar/stiker/video dengan audio terpisah.',
  category: 'sticker',
  aliases: ['ss', 'stikeraudio', 'stikersuara', 'ssuara', 'soundsticker', 'stikersound'],
  usage: 'saudio (reply video, atau audio yang membalas gambar/stiker/video)',
  permission: 'user',
  minArgs: 0,
  maxArgs: 0,
  cooldown: 3000,
  async execute(ctx) {
    const destination = String(ctx.chatId ?? '').toLowerCase();
    if (ctx.isChannel || ctx.chatType === 'status'
      || destination.endsWith('@bot') || destination.endsWith('@meta.ai')) {
      throw userInputError('Sound Sticker tidak didukung di WhatsApp Channel, Status, atau chat bot. Gunakan grup atau chat pribadi.');
    }
    ctx.media.enqueue(async () => {
      const startedAt = Date.now();
      const stages = {};
      let status = 'success';
      let sourceBytes = 0;
      let outputBytes = 0;
      let outputInfo = null;
      try {
        prunePending();
        const quotedMessage = getQuotedMessage(ctx.message);
        const directMedia = getDirectMediaContent(ctx.message);
        if (!directMedia && !quotedMessage) {
          throw userInputError('Kirim .saudio sebagai caption video/gambar/stiker/audio, atau reply media tersebut dengan .saudio. Untuk audio terpisah, kirim audio sebagai balasan ke media visual lalu reply audio itu dengan .saudio.');
        }

        const media = await measureStage(
          stages,
          'downloadSource',
          () => ctx.media.download(ctx.message, { preferMessage: Boolean(directMedia) }),
        );
        sourceBytes += media.buffer?.length ?? 0;
        const isVideoSource = media.type === 'video' || (media.type === 'document' && /^video\//i.test(media.mimetype ?? ''));
        const isVisualSource = media.type === 'image' || media.type === 'sticker'
          || (media.type === 'document' && /^image\//i.test(media.mimetype ?? ''));
        const isAudioSource = media.type === 'audio' || (media.type === 'document' && /^audio\//i.test(media.mimetype ?? ''));

        if (isVideoSource) {
          const output = await measureStage(
            stages,
            'encodeAudioAndVisual',
            () => ctx.media.toChannelSoundSticker(media.buffer, { chatType: ctx.chatType, separateAudio: true }),
          );
          outputInfo = {
            stickerBytes: output.sticker?.length ?? 0,
            audioBytes: output.audio?.length ?? 0,
            stickerSeconds: output.stickerSeconds ?? null,
            audioSeconds: output.audioSeconds ?? output.seconds ?? null,
            audioLimitSeconds: output.audioLimitSeconds ?? null,
            fps: output.fps ?? null,
            resolution: output.resolution ?? null,
          };
          if (!output.audio) {
            await askForAudio(ctx, media.message);
            return;
          }
          outputBytes = (output.sticker?.length ?? 0) + (output.audio?.length ?? 0);
          await measureStage(
            stages,
            'sendSoundSticker',
            () => ctx.media.sendSoundSticker(output.sticker, output.audio, {
              seconds: output.audioSeconds ?? output.seconds,
              emoji: '🎵',
            }),
          );
          if (output.stickerTrimmed) await ctx.reply('Visual Sound Sticker otomatis dipotong hingga maksimal 30 detik.');
          if (output.audioTrimmed) await ctx.reply(`Audio Sound Sticker dipotong hingga maksimal ${output.audioLimitSeconds ?? 30} detik.`);
          return;
        }

        if (isVisualSource) {
          await askForAudio(ctx, media.message);
          return;
        }

        if (!isAudioSource) {
          throw userInputError('Format belum didukung. Gunakan video, gambar, stiker, audio, atau Voice Note.');
        }

        const visualMessage = getNestedVisual(quotedMessage)
          ?? pendingVisuals.get(pendingKey(ctx))?.visualMessage;
        if (!visualMessage) {
          throw userInputError('Audio ditemukan, tetapi tidak ada gambar/stiker/video sumber yang terhubung. Kirim audio sebagai balasan ke media visual, atau mulai dengan .saudio pada media visual terlebih dahulu.');
        }

        const visual = await measureStage(stages, 'downloadVisual', () => ctx.media.download(visualMessage, { preferMessage: true }));
        sourceBytes += visual.buffer?.length ?? 0;
        if (!['image', 'sticker', 'video'].includes(visual.type)
          && !(visual.type === 'document' && /^(image|video)\//i.test(visual.mimetype ?? ''))) {
          throw userInputError('Media yang dibalas oleh audio bukan gambar, stiker, atau video yang didukung.');
        }

        const output = await measureStage(
          stages,
          'encodeAudioAndVisual',
          () => ctx.media.toChannelSoundStickerFromBuffers(visual.buffer, media.buffer, { chatType: ctx.chatType }),
        );
        outputInfo = {
          stickerBytes: output.sticker?.length ?? 0,
          audioBytes: output.audio?.length ?? 0,
          stickerSeconds: output.stickerSeconds ?? null,
          audioSeconds: output.audioSeconds ?? output.seconds ?? null,
          audioLimitSeconds: output.audioLimitSeconds ?? null,
          fps: output.fps ?? null,
          resolution: output.resolution ?? null,
        };
        outputBytes = (output.sticker?.length ?? 0) + (output.audio?.length ?? 0);
        await measureStage(
          stages,
          'sendSoundSticker',
          () => ctx.media.sendSoundSticker(output.sticker, output.audio, {
            seconds: output.audioSeconds ?? output.seconds,
            emoji: '🎵',
          }),
        );
        pendingVisuals.delete(pendingKey(ctx));
        if (output.stickerTrimmed) await ctx.reply('Visual Sound Sticker otomatis dipotong hingga maksimal 30 detik.');
        if (output.audioTrimmed) await ctx.reply(`Audio Sound Sticker dipotong hingga maksimal ${output.audioLimitSeconds ?? 30} detik.`);
      } catch (error) {
        status = 'failed';
        throw error;
      } finally {
        console.info('[SkyVerse media timing]', JSON.stringify({
          event: 'saudio-command',
          status,
          totalMs: Math.max(0, Date.now() - startedAt),
          sourceBytes,
          outputBytes,
          output: outputInfo,
          stages,
        }));
      }
    });
  },
};
