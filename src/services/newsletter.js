import { normalizeMessageContent, prepareWAMessageMedia, downloadContentFromMessage } from '@whiskeysockets/baileys';
import { relayChannelSoundSticker } from '../platform/whatsapp/channel-sound-sticker.js';
import { extractMotionPhoto } from './media/motion-photo.js';
import { downloadResolvedMedia, resolveMediaTarget } from './media/resolver.js';

const CHANNEL_SCOPE = 'user';
const CHANNEL_KEY = 'newsletter.channel';

function isNewsletterJid(value) {
  return typeof value === 'string' && value.endsWith('@newsletter');
}

export function extractInviteCode(value) {
  if (!value) return null;
  const text = String(value).trim();
  const match = text.match(/https?:\/\/(?:www\.)?whatsapp\.com\/channel\/([^/?#]+)/i);
  return match?.[1] ?? null;
}

function cleanJid(value) {
  if (!value) return null;
  const text = String(value).trim();
  return isNewsletterJid(text) ? text : null;
}

function normalizeMetadata(metadata) {
  if (!metadata?.id || !isNewsletterJid(metadata.id)) {
    throw new Error('Channel tidak valid atau JID newsletter tidak ditemukan.');
  }
  const thread = metadata.thread_metadata ?? {};
  return {
    id: metadata.id,
    name: metadata.name ?? thread.name?.text ?? 'Unknown Channel',
    description: metadata.description ?? thread.description?.text ?? '',
    invite: metadata.invite ?? thread.invite ?? '',
    subscribers: Number(metadata.subscribers ?? thread.subscribers_count ?? 0) || 0,
    verification: metadata.verification ?? thread.verification ?? 'UNVERIFIED',
    role: metadata.viewer_metadata?.role ?? null,
    updatedAt: Date.now(),
  };
}

async function requireNewsletterApi(socket) {
  if (typeof socket.newsletterMetadata !== 'function') {
    throw new Error('Versi Baileys saat ini tidak menyediakan newsletterMetadata.');
  }
}

async function resolveReference(socket, reference) {
  await requireNewsletterApi(socket);
  const value = String(reference ?? '').trim();
  if (!value) return null;
  const jid = cleanJid(value);
  if (jid) return normalizeMetadata(await socket.newsletterMetadata('jid', jid));
  const invite = extractInviteCode(value) ?? value;
  if (/^[A-Za-z0-9_-]{5,}$/.test(invite) && !invite.includes('@')) {
    return normalizeMetadata(await socket.newsletterMetadata('invite', invite));
  }
  throw new Error('Masukkan JID channel (@newsletter) atau link https://whatsapp.com/channel/.');
}

function getContextInfo(message) {
  const normalized = normalizeMessageContent(message?.message ?? message);
  return normalized?.extendedTextMessage?.contextInfo ??
    normalized?.imageMessage?.contextInfo ??
    normalized?.videoMessage?.contextInfo ??
    normalized?.ptvMessage?.contextInfo ??
    normalized?.audioMessage?.contextInfo ??
    normalized?.stickerMessage?.contextInfo ??
    normalized?.documentMessage?.contextInfo ??
    normalized?.viewOnceMessage?.message?.videoMessage?.contextInfo ??
    normalized?.viewOnceMessageV2?.message?.videoMessage?.contextInfo ??
    normalized?.ephemeralMessage?.message?.extendedTextMessage?.contextInfo ?? null;
}

function getQuotedMessage(message) {
  return getContextInfo(message)?.quotedMessage ?? null;
}

function getSoundStickerData(message) {
  const quoted = normalizeMessageContent(getQuotedMessage(message));
  return quoted?.audioStickerMessage?.message?.stickerMessage
    ?? quoted?.stickerMessage
    ?? null;
}

async function streamToBuffer(stream, maxBytes) {
  const chunks = [];
  let total = 0;
  for await (const chunk of stream) {
    total += chunk.length;
    if (total > maxBytes) throw new Error('Media sound sticker terlalu besar untuk diproses.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}

async function uploadQuotedSoundSticker(context, channelJid, stickerData) {
  if (!stickerData?.audioMessage) return false;
  const [stickerStream, audioStream] = await Promise.all([
    downloadContentFromMessage(stickerData, 'sticker'),
    downloadContentFromMessage(stickerData.audioMessage, 'audio'),
  ]);
  const [stickerBuffer, audioBuffer] = await Promise.all([
    streamToBuffer(stickerStream, 1024 * 1024),
    streamToBuffer(audioStream, 10 * 1024 * 1024),
  ]);
  if (stickerBuffer.length < 16 || audioBuffer.length < 100) {
    throw new Error('Data sound sticker dari pesan asal tidak lengkap.');
  }
  if (audioBuffer.subarray(0, 4).toString('ascii') !== 'OggS') {
    throw new Error('Audio sound sticker Channel bukan stream OGG yang valid; pengiriman dibatalkan agar tidak terkirim bisu.');
  }
  const audioSeconds = Math.max(1, Math.min(30, Math.round(Number(stickerData.audioMessage.seconds) || 1)));

  const upload = context.socket.waUploadToServer;
  if (typeof upload !== 'function') throw new Error('Baileys media uploader tidak tersedia.');
  const [stickerMedia, audioMedia] = await Promise.all([
    prepareWAMessageMedia(
      { sticker: stickerBuffer, mimetype: 'image/webp' },
      { upload, jid: channelJid },
    ),
    prepareWAMessageMedia(
      { audio: audioBuffer, mimetype: 'audio/ogg; codecs=opus', ptt: false },
      { upload, jid: channelJid },
    ),
  ]);
  if (!stickerMedia?.stickerMessage || !audioMedia?.audioMessage) {
    throw new Error('Gagal menyiapkan media sound sticker untuk Channel.');
  }

  const stickerMessage = {
    ...stickerMedia.stickerMessage,
    mimetype: 'image/webp',
    width: Number(stickerData.width) || 512,
    height: Number(stickerData.height) || 512,
    isAnimated: stickerData.isAnimated !== false,
    stickerSentTs: Date.now(),
    audioMessage: {
      ...audioMedia.audioMessage,
      mimetype: 'audio/ogg; codecs=opus',
      seconds: audioSeconds,
      ptt: false,
    },
  };
  if (stickerData.stickerEmoji) stickerMessage.stickerEmoji = stickerData.stickerEmoji;

  await relayChannelSoundSticker(context.socket, channelJid, stickerMessage);
  return true;
}

function getQuotedText(message) {
  const quoted = normalizeMessageContent(getQuotedMessage(message));
  return quoted?.conversation ?? quoted?.extendedTextMessage?.text ?? quoted?.imageMessage?.caption ?? quoted?.videoMessage?.caption ?? quoted?.ptvMessage?.caption ?? quoted?.documentMessage?.caption ?? '';
}

async function buildQuotedContent(context) {
  const descriptor = resolveMediaTarget(context.message);
  if (descriptor) {
    const downloaded = await downloadResolvedMedia({ socket: context.socket, message: context.message, retries: 2, logger: console });

    if (downloaded.type === 'video') {
      return {
        video: downloaded.buffer,
        ptv: Boolean(downloaded.isPTV),
        caption: downloaded.node?.caption ?? '',
      };
    }
    if (downloaded.type === 'image') {
      const motion = extractMotionPhoto(downloaded.buffer);
      if (motion) return { motionPhoto: true, image: motion.image, video: motion.video, caption: downloaded.node?.caption ?? '' };
      return { image: downloaded.buffer, caption: downloaded.node?.caption ?? '' };
    }
    if (downloaded.type === 'audio') return { audio: downloaded.buffer, mimetype: downloaded.mimetype, ptt: Boolean(downloaded.node?.ptt) };
    if (downloaded.type === 'document') return { document: downloaded.buffer, mimetype: downloaded.mimetype, fileName: downloaded.node?.fileName ?? 'file', caption: downloaded.node?.caption ?? '' };
    if (downloaded.type === 'sticker') return { sticker: downloaded.buffer };
  }

  const quoted = normalizeMessageContent(getQuotedMessage(context.message));
  if (quoted?.conversation || quoted?.extendedTextMessage?.text) return { text: getQuotedText(context.message) };
  return null;
}

function makeNewsletterMessageId(socket) {
  return typeof socket.generateMessageTag === 'function'
    ? socket.generateMessageTag()
    : `skyverse-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function flattenNewsletterMessages(result) {
  const candidates = [
    result,
    result?.messages,
    result?.result,
    result?.result?.messages,
    result?.data,
    result?.data?.messages,
    result?.items,
  ];
  return candidates.flatMap((item) => Array.isArray(item) ? item : item ? [item] : []);
}

async function resolveServerId(socket, jid, target) {
  if (target?.serverId !== undefined && target?.serverId !== null && String(target.serverId).trim() !== '') {
    return String(target.serverId);
  }
  if (!target?.messageId || typeof socket.newsletterFetchMessages !== 'function') return null;

  let result;
  try {
    result = await socket.newsletterFetchMessages('jid', jid, 50, 0, 0);
  } catch {
    try {
      result = await socket.newsletterFetchMessages(jid, 50, 0, 0);
    } catch {
      return null;
    }
  }

  const messages = flattenNewsletterMessages(result);
  const wanted = String(target.messageId);
  const match = messages.find((item) => {
    const id = item?.message_id ?? item?.messageId ?? item?.id ?? item?.key?.id;
    return id !== undefined && String(id) === wanted;
  });
  return match?.server_id ?? match?.serverId ?? null;
}

async function revokeNewsletterMessage(socket, jid, target) {
  if (!isNewsletterJid(jid)) throw new Error('JID bukan Channel/newsletter.');
  const serverId = await resolveServerId(socket, jid, target);
  if (serverId === null || serverId === undefined || String(serverId).trim() === '') {
    throw new Error('server_id pesan Channel tidak ditemukan. Pastikan pesan masih tersedia di Channel lalu coba lagi.');
  }
  if (typeof socket.query !== 'function') {
    throw new Error('Baileys tidak menyediakan low-level query untuk revoke Channel pada versi ini.');
  }

  const messageId = makeNewsletterMessageId(socket);
  const edit = target?.fromMe ? '7' : '8';

  await socket.query({
    tag: 'message',
    attrs: {
      to: jid,
      id: messageId,
      type: 'text',
      server_id: String(serverId),
      edit,
    },
  });

  return { messageId, serverId: String(serverId), edit };
}

export function createNewsletterService() {
  async function getCurrentChannel(context) {
    if (!isNewsletterJid(context.chatId)) throw new Error('Gunakan command ini di dalam Channel atau kirim link/JID channel.');
    return resolveReference(context.socket, context.chatId);
  }
  async function resolve(context, reference) { return resolveReference(context.socket, reference); }
  function getSaved(context) {
    const userKey = context.senderPhoneJid || context.senderJid;
    const raw = context.repositories.settings.get(CHANNEL_SCOPE, userKey, CHANNEL_KEY, null)
      ?? (userKey !== context.senderJid
        ? context.repositories.settings.get(CHANNEL_SCOPE, context.senderJid, CHANNEL_KEY, null)
        : null);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      return parsed?.id && isNewsletterJid(parsed.id) ? parsed : null;
    } catch { return null; }
  }
  async function setSaved(context, metadata) {
    context.repositories.settings.set(CHANNEL_SCOPE, context.senderPhoneJid || context.senderJid, CHANNEL_KEY, JSON.stringify(metadata));
    return metadata;
  }
  async function assertCanPost(context, metadata) {
    const role = String(metadata?.role ?? '').trim().toUpperCase();
    if (!['ADMIN', 'OWNER'].includes(role)) {
      throw new Error(role
        ? `Akun ini bukan admin channel. Role: ${role}`
        : 'Role Channel tidak dapat diverifikasi. Pastikan bot menggunakan akun admin Channel lalu coba lagi.');
    }
  }

  async function upload(context, text = '') {
    const saved = getSaved(context);
    if (!saved) throw new Error(`Channel belum diatur. Gunakan ${context.config.prefix}setchannel <link/JID>.`);
    const latest = await resolveReference(context.socket, saved.id);
    await assertCanPost(context, latest);

    const soundSticker = getSoundStickerData(context.message);
    if (soundSticker?.audioMessage) {
      await uploadQuotedSoundSticker(context, latest.id, soundSticker);
      return;
    }

    const quotedContent = await buildQuotedContent(context);
    const bodyText = String(text).trim();
    const content = quotedContent ?? (bodyText ? { text: bodyText } : null);
    if (!content) throw new Error(`Balas pesan yang ingin di-upload atau tulis teks setelah ${context.config.prefix}upch.`);

    if (content.video && !content.motionPhoto) {
      return context.socket.sendMessage(latest.id, {
        video: content.video,
        ...(content.caption ? { caption: content.caption } : {}),
        mimetype: 'video/mp4',
        ptv: Boolean(content.ptv),
      });
    }

    if (content.motionPhoto) {
      await context.socket.sendMessage(latest.id, {
        image: content.image,
        ...(content.caption ? { caption: content.caption } : {}),
      });
      return context.socket.sendMessage(latest.id, {
        video: content.video,
        caption: 'Motion Photo',
      });
    }

    return context.socket.sendMessage(latest.id, content);
  }

  async function revoke(context, target) {
    if (!context.isChannel) throw new Error('Revoke newsletter hanya bisa digunakan di Channel.');
    const saved = getSaved(context);
    if (!saved) throw new Error(`Channel belum diatur. Gunakan ${context.config.prefix}setchannel <link/JID>.`);
    const latest = await resolveReference(context.socket, saved.id);
    await assertCanPost(context, latest);
    return revokeNewsletterMessage(context.socket, latest.id, target);
  }

  return Object.freeze({ getCurrentChannel, resolve, getSaved, setSaved, assertCanPost, upload, revoke });
}
