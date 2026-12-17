import { normalizePhoneNumber } from '../security/identity.js';
import { getPermissionLevel } from '../security/permissions.js';
import { createGroupService, createCapabilityEngine, calculate, createNewsletterService } from '../services/index.js';
import { toMp3, toImage, toVideo, toSticker, toAnimatedSticker, toAnimatedStickerFromFrames, toSoundSticker, toChannelSoundSticker, toChannelSoundStickerFromBuffers, toVoiceNote, toHd, toStickerWatermark, getMediaProcessStats } from '../services/media/index.js';
import { prepareWAMessageMedia, generateWAMessageFromContent } from '@whiskeysockets/baileys';
import { downloadResolvedMedia } from '../services/media/resolver.js';

export function resolveSenderJid(message, socket) {
  const key = message?.key ?? {};
  // Keep the primary address as the account key; *_Alt fields are aliases.
  return key.participant || key.participantAlt
    || (key.fromMe ? socket?.user?.id : null)
    || key.remoteJid || key.remoteJidAlt || null;
}

export function resolveSenderPhoneJid(message, senderJid, resolveLidPhoneJid) {
  const key = message?.key ?? {};
  const isPhoneJid = (value) => typeof value === 'string' && value.endsWith('@s.whatsapp.net');
  const directPhoneJid = [key.participantAlt, key.remoteJidAlt, senderJid].find(isPhoneJid);
  if (directPhoneJid) return directPhoneJid;

  const mappedPhoneJid = resolveLidPhoneJid?.(senderJid);
  return isPhoneJid(mappedPhoneJid) ? mappedPhoneJid : null;
}

function getChatType(jid) {
  if (typeof jid !== 'string') return 'unknown';
  if (jid.endsWith('@g.us')) return 'group';
  if (jid.endsWith('@newsletter')) return 'channel';
  if (jid.endsWith('@broadcast')) return 'broadcast';
  if (jid === 'status@broadcast') return 'status';
  return 'private';
}

function isGroupJid(jid) { return getChatType(jid) === 'group'; }
function canQuoteMessage(chatType) { return chatType !== 'channel' && chatType !== 'broadcast'; }

function getQuotedStanzaId(message) {
  const normalized = message?.message ?? message;
  const content = normalized?.extendedTextMessage ?? normalized?.imageMessage ?? normalized?.videoMessage
    ?? normalized?.ptvMessage ?? normalized?.audioMessage ?? normalized?.stickerMessage ?? normalized?.documentMessage;
  return content?.contextInfo?.stanzaId ?? null;
}

function normalizeAccountJid(value) {
  const raw = String(value ?? '').trim();
  const separator = raw.indexOf('@');
  if (separator < 0) return raw.split(':')[0];
  return `${raw.slice(0, separator).split(':')[0]}@${raw.slice(separator + 1).toLowerCase()}`;
}

export function isGroupAdminParticipant(participants, ...senderAliases) {
  // Baileys may expose one account as PN, LID, or a device-qualified JID.
  // Check every supplied alias so socket.user.lid is not silently discarded.
  const senderAccounts = new Set(
    senderAliases.flat(Infinity).filter(Boolean).map(normalizeAccountJid),
  );
  if (!senderAccounts.size) return false;
  const participant = (Array.isArray(participants) ? participants : []).find((item) =>
    [item?.id, item?.pn, item?.lid]
      .filter(Boolean)
      .some((jid) => senderAccounts.has(normalizeAccountJid(jid))),
  );
  return Boolean(participant?.admin);
}

export function createMessageContext({ socket, message, command, registry, identity, config, parsed, providers, repositories, economy, groupModeration, getRuntimeStats, getDatabaseStats, attendance, reminders, scheduleAttendance, scheduleReminder, cancelScheduledReminder, resolveNewsletterMessage, resolveLidPhoneJid }) {
  const chatId = message.key?.remoteJid ?? '';
  const senderJid = resolveSenderJid(message, socket);
  const directPhoneJid = resolveSenderPhoneJid(message, senderJid, resolveLidPhoneJid);
  const chatType = getChatType(chatId);
  const isGroup = isGroupJid(chatId);
  const isChannel = chatType === 'channel';
  const isBroadcast = chatType === 'broadcast';
  const isPrivate = chatType === 'private';
  const existingUser = repositories.users.get(senderJid);
  const senderPhoneJid = directPhoneJid || (existingUser?.number ? `${existingUser.number}@s.whatsapp.net` : null);
  const isOwner = identity.isOwner(senderPhoneJid || senderJid);
  const userRecord = existingUser ?? economy?.ensureUser(senderJid, { pushName: message.pushName ?? null });
  if (userRecord && directPhoneJid) {
    repositories.users.upsert({
      jid: senderJid,
      phoneJid: directPhoneJid,
      pushName: message.pushName ?? userRecord.push_name ?? null,
      isBot: Boolean(userRecord.is_bot),
    });
  }
  const refreshedUser = repositories.users.get(senderJid) ?? userRecord;
  const directPhoneNumber = directPhoneJid ? normalizePhoneNumber(String(directPhoneJid).split('@')[0]) : null;
  const storedNumber = refreshedUser?.number ? normalizePhoneNumber(refreshedUser.number) : null;
  const userNumber = storedNumber || directPhoneNumber || null;
  let groupMetadataPromise = null;
  const capabilities = createCapabilityEngine(socket);
  const group = createGroupService();
  const newsletter = createNewsletterService();

  async function getGroupMetadata() {
    if (!isGroup) return null;
    groupMetadataPromise ??= socket.groupMetadata(chatId);
    return groupMetadataPromise;
  }

  async function isAdmin() {
    if (!isGroup || !senderJid) return false;
    const metadata = await getGroupMetadata();
    return isGroupAdminParticipant(metadata?.participants, senderJid, senderPhoneJid);
  }

  async function permissionLevel(required = 'user') {
    if (isOwner) return getPermissionLevel({ isOwner: true });
    if (required !== 'admin') return getPermissionLevel();
    return getPermissionLevel({ isGroupAdmin: await isAdmin() });
  }

  async function reply(text, options = {}) {
    const sendOptions = options.sendOptions ?? {};
    const quote = options.quoted === false || !canQuoteMessage(chatType) ? {} : { quoted: message };
    return socket.sendMessage(chatId, { text: String(text) }, { ...quote, ...sendOptions });
  }
  async function react(emoji = '👍') { return socket.sendMessage(chatId, { react: { text: emoji, key: message.key } }); }
  async function read() { if (message.key?.id) return socket.readMessages([message.key]); }
  async function sendPresence(type) { return socket.sendPresenceUpdate(type, chatId); }
  async function downloadMedia(targetMessage = message, options = {}) { return downloadResolvedMedia({ socket, message: targetMessage, retries: 2, logger: console, preferMessage: options.preferMessage === true }); }
  async function sendMedia(buffer, type, options = {}) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 16) throw new Error('Media hasil proses kosong atau tidak valid.');
    const payload = type === 'sticker' ? { sticker: buffer }
      : type === 'image' ? { image: buffer, mimetype: options.mimetype ?? 'image/jpeg', caption: options.caption }
      : type === 'video' ? { video: buffer, mimetype: options.mimetype ?? 'video/mp4', caption: options.caption, ptv: Boolean(options.ptv) }
      : type === 'audio' ? { audio: buffer, mimetype: options.mimetype ?? 'audio/mpeg', ptt: Boolean(options.ptt) }
      : { document: buffer, mimetype: options.mimetype ?? 'application/octet-stream', fileName: options.fileName ?? 'SkyVerse.bin' };
    const quote = options.quoted === false || !canQuoteMessage(chatType) ? {} : { quoted: message };
    return socket.sendMessage(chatId, payload, quote);
  }
  async function sendSoundSticker(stickerBuffer, audioBuffer, options = {}) {
    if (!Buffer.isBuffer(stickerBuffer) || !Buffer.isBuffer(audioBuffer)) throw new Error('Data sound sticker tidak valid.');
    const upload = socket.waUploadToServer;
    if (typeof upload !== 'function') throw new Error('Baileys media uploader tidak tersedia.');
    const [stickerContent, audioContent] = await Promise.all([
      prepareWAMessageMedia({ sticker: stickerBuffer, mimetype: 'image/webp' }, { upload, jid: chatId }),
      prepareWAMessageMedia({ audio: audioBuffer, mimetype: 'audio/ogg; codecs=opus', ptt: false }, { upload, jid: chatId }),
    ]);
    if (!stickerContent?.stickerMessage || !audioContent?.audioMessage) throw new Error('Gagal menyiapkan media sound sticker.');
    const seconds = Math.max(1, Math.min(30, Math.round(Number(options.seconds) || 1)));
    const visual = stickerContent.stickerMessage;
    const sourceAudio = options.sourceAudio && typeof options.sourceAudio === 'object' ? options.sourceAudio : {};
    const stickerMessage = {
      ...visual,
      ...(Number.isFinite(Number(options.width)) && Number(options.width) > 0 ? { width: Number(options.width) } : {}),
      ...(Number.isFinite(Number(options.height)) && Number(options.height) > 0 ? { height: Number(options.height) } : {}),
      ...(typeof options.isAnimated === 'boolean' ? { isAnimated: options.isAnimated } : {}),
      ...(Number.isFinite(Number(options.stickerSentTs)) && Number(options.stickerSentTs) > 0
        ? { stickerSentTs: Number(options.stickerSentTs) } : {}),
      stickerEmoji: options.emoji ?? '🎵',
      audioMessage: {
        ...audioContent.audioMessage,
        mimetype: 'audio/ogg; codecs=opus',
        seconds,
        ptt: false,
        ...(sourceAudio.waveform ? { waveform: sourceAudio.waveform } : {}),
      },
    };
    const content = {
      audioStickerMessage: {
        message: { stickerMessage },
      },
    };
    const generated = generateWAMessageFromContent(chatId, content, {
      userJid: socket.user?.id,
      ...(options.quoted !== false && canQuoteMessage(chatType) ? { quoted: message } : {}),
    });
    return socket.relayMessage(chatId, generated.message, { messageId: generated.key.id });
  }
  function getNewsletterReplyTarget() {
    if (!isChannel) return null;
    const stanzaId = getQuotedStanzaId(message);
    if (!stanzaId) return null;
    const cached = typeof resolveNewsletterMessage === 'function' ? resolveNewsletterMessage(chatId, stanzaId) : null;
    return cached ?? { messageId: stanzaId, serverId: null, fromMe: false };
  }

  return Object.freeze({
    socket, message, config, registry, command, parsed, providers, repositories, economy, groupModeration, reminders, scheduleReminder, cancelScheduledReminder,
    runtime: Object.freeze({ getStats: typeof getRuntimeStats === 'function' ? getRuntimeStats : () => null }),
    database: Object.freeze({ getStats: typeof getDatabaseStats === 'function' ? getDatabaseStats : () => null }),
    chatId, chatType, senderJid, senderPhoneJid, senderNumber: userNumber,
    user: refreshedUser, isGroup, isChannel, isBroadcast, isPrivate, isOwner,
    capabilities, getGroupMetadata, isAdmin, permissionLevel, reply, react, read, sendPresence,
    getNewsletterReplyTarget, group, newsletter, calculate,
    attendance, scheduleAttendance, cachePollMessage: (pollMessage) => socket.skyverseCacheMessage?.(pollMessage),
    media: Object.freeze({ toMp3, toImage, toVideo, toSticker, toAnimatedSticker, toAnimatedStickerFromFrames, toSoundSticker, toChannelSoundSticker, toChannelSoundStickerFromBuffers, toVoiceNote, toHd, toStickerWatermark, getProcessStats: getMediaProcessStats, download: downloadMedia, send: sendMedia, sendSoundSticker }),
  });
}
