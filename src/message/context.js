import { normalizePhoneNumber } from '../security/identity.js';
import { getPermissionLevel } from '../security/permissions.js';
import { createGroupService, createCapabilityEngine, calculate, createNewsletterService } from '../services/index.js';
import { toMp3, toImage, toVideo, toGifPlayback, toCompress, toSticker, toAnimatedSticker, toAnimatedStickerFromFrames, toSoundSticker, toChannelSoundSticker, toChannelSoundStickerFromBuffers, toVoiceNote, toHd, toStickerWatermark, getMediaProcessStats } from '../services/media/index.js';
import { downloadResolvedMedia } from '../services/media/resolver.js';
import { withTimeout } from '../utils/with-timeout.js';
import { enqueueMediaJob } from '../utils/media-job-queue.js';

export function resolveSenderJid(message, socket) {
  const key = message?.key ?? {};
  // Group messages must carry a participant identity. Falling back to the
  // group JID would create a fake "user" account and weaken moderation context.
  if (key.participant || key.participantAlt) return key.participant || key.participantAlt;
  if (key.fromMe) return socket?.user?.id ?? socket?.user?.pn ?? null;
  if (key.remoteJid?.endsWith('@g.us') || key.remoteJidAlt?.endsWith('@g.us')) return null;
  return key.remoteJid || key.remoteJidAlt || null;
}

export function resolveSenderPhoneJid(message, senderJid, resolveLidPhoneJid) {
  const key = message?.key ?? {};
  const isPhoneJid = (value) => typeof value === 'string' && value.endsWith('@s.whatsapp.net');
  const directPhoneJid = [key.senderPn, key.participantAlt, key.remoteJidAlt, senderJid].find(isPhoneJid);
  if (directPhoneJid) return directPhoneJid;

  const mappedPhoneJid = resolveLidPhoneJid?.(senderJid);
  return isPhoneJid(mappedPhoneJid) ? mappedPhoneJid : null;
}

function getChatType(jid) {
  if (typeof jid !== 'string') return 'unknown';
  if (jid.endsWith('@g.us')) return 'group';
  if (jid === 'status@broadcast') return 'status';
  if (jid.endsWith('@newsletter')) return 'channel';
  if (jid.endsWith('@broadcast')) return 'broadcast';
  return 'private';
}

function isGroupJid(jid) { return getChatType(jid) === 'group'; }
export function canSendSoundStickerToChat(chatId) {
  const jid = String(chatId ?? '').trim().toLowerCase();
  return Boolean(jid)
    && !jid.endsWith('@newsletter')
    && jid !== 'status@broadcast'
    && !jid.endsWith('@bot')
    && !jid.endsWith('@meta.ai');
}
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

export function buildMediaPayload(buffer, type, options = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16) {
    throw new Error('Media hasil proses kosong atau tidak valid.');
  }
  if (type === 'gif') {
    return {
      video: buffer,
      mimetype: 'video/mp4',
      gifPlayback: true,
      ...(options.caption ? { caption: options.caption } : {}),
    };
  }
  if (type === 'sticker') return { sticker: buffer };
  if (type === 'image') return { image: buffer, mimetype: options.mimetype ?? 'image/jpeg', caption: options.caption };
  if (type === 'video') return { video: buffer, mimetype: options.mimetype ?? 'video/mp4', caption: options.caption, ptv: Boolean(options.ptv) };
  if (type === 'audio') return { audio: buffer, mimetype: options.mimetype ?? 'audio/mpeg', ptt: Boolean(options.ptt) };
  return { document: buffer, mimetype: options.mimetype ?? 'application/octet-stream', fileName: options.fileName ?? 'SkyVerse.bin' };
}

export function createMessageContext({ socket, message, command, registry, identity, config, parsed, providers, apiWatchdog = null, repositories, economy, premium, groupModeration, jadibotManager, resolveGroupMetadata, getRuntimeStats, getDatabaseStats, sbe, attendance, reminders, scheduleAttendance, scheduleReminder, cancelScheduledReminder, resolveNewsletterMessage, resolveLidPhoneJid, getLimitReceipt, onLimitEnqueue, isSocketActive }) {
  const chatId = message.key?.remoteJid ?? '';
  let mediaEnqueued = false;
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
  const lidJid = [message?.key?.participant, message?.key?.participantAlt, message?.key?.remoteJid, message?.key?.remoteJidAlt]
    .find((value) => typeof value === 'string' && value.endsWith('@lid')) ?? null;
  if (userRecord && senderJid) {
    repositories.users.upsert({
      jid: senderJid,
      phoneJid: directPhoneJid,
      pushName: message.pushName ?? userRecord.push_name ?? null,
      isBot: Boolean(userRecord.is_bot),
    });
  }
  if (lidJid && (directPhoneJid || message.pushName)) {
    repositories.users.upsertIdentityMapping?.({ lid: lidJid, pnJid: directPhoneJid, displayName: message.pushName ?? null });
  }
  const refreshedUser = repositories.users.get(senderJid) ?? userRecord;
  const directPhoneNumber = directPhoneJid ? normalizePhoneNumber(String(directPhoneJid).split('@')[0]) : null;
  const storedNumber = refreshedUser?.number ? normalizePhoneNumber(refreshedUser.number) : null;
  const userNumber = storedNumber || directPhoneNumber || null;
  const isPremium = Boolean(isOwner || premium?.isActive?.(senderJid)
    || (userNumber && premium?.getByNumber?.(userNumber)?.active));
  let groupMetadataPromise = null;
  const capabilities = createCapabilityEngine(socket, async (groupJid) => {
    if (groupJid === chatId) return getGroupMetadata();
    if (typeof resolveGroupMetadata === 'function') return resolveGroupMetadata(groupJid);
    return withTimeout(
      Promise.resolve().then(() => socket.groupMetadata(groupJid)),
      8_000,
      {
        message: 'Group metadata lookup timed out after 8000ms.',
        code: 'GROUP_METADATA_TIMEOUT',
      },
    );
  });
  const group = createGroupService();
  const newsletter = createNewsletterService();

  async function getGroupMetadata() {
    if (!isGroup) return null;
    groupMetadataPromise ??= typeof resolveGroupMetadata === 'function'
      ? resolveGroupMetadata(chatId)
      : withTimeout(
        Promise.resolve().then(() => socket.groupMetadata(chatId)),
        8_000,
        {
          message: 'Group metadata lookup timed out after 8000ms.',
          code: 'GROUP_METADATA_TIMEOUT',
        },
      );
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
  async function resolveStatusTargetJid() {
    const isPhoneJid = (value) => typeof value === 'string'
      && /^[1-9][0-9]{7,14}@s\.whatsapp\.net$/.test(value)
      && !value.includes(':');
    const directCandidates = [
      message?.key?.senderPn,
      message?.key?.participantAlt,
      message?.key?.remoteJidAlt,
      directPhoneJid,
      refreshedUser?.phone_jid,
      senderPhoneJid,
      storedNumber ? `${storedNumber}@s.whatsapp.net` : null,
    ].map((value) => typeof value === 'string' ? value.replace(/:\d+@/, '@') : value);
    const direct = directCandidates.find(isPhoneJid);
    if (direct) return direct;

    const lidCandidates = [
      senderJid,
      message?.key?.participant,
      message?.key?.remoteJid,
      message?.key?.participantAlt,
      message?.key?.remoteJidAlt,
    ].filter((jid) => typeof jid === 'string' && jid.endsWith('@lid'));

    const storedContactNumbers = new Set();
    const contactCollections = [
      socket?.store?.contacts,
      socket?.contacts,
    ].filter((value) => value && typeof value === 'object');
    for (const lid of lidCandidates) {
      for (const contacts of contactCollections) {
        const contact = contacts[lid]
          ?? Object.values(contacts).find((item) =>
            [item?.id, item?.jid, item?.lid].includes(lid),
          );
        const contactCandidates = [
          contact?.pn,
          contact?.phoneNumber,
          contact?.phone,
          contact?.number,
          contact?.jid,
          contact?.id,
        ];
        const contactPhone = contactCandidates
          .map((value) => typeof value === 'string' ? value.replace(/:\d+@/, '@') : value)
          .find(isPhoneJid);
        if (contactPhone) return contactPhone;
        for (const value of contactCandidates) {
          if (typeof value !== 'string' || value.includes('@')) continue;
          const digits = value.replace(/\D/g, '');
          if (/^[1-9][0-9]{7,14}$/.test(digits)) storedContactNumbers.add(digits);
        }
      }
      try {
        const mapped = await socket?.signalRepository?.lidMapping?.getPNForLID?.(lid);
        if (typeof mapped === 'string' && isPhoneJid(mapped.replace(/:\d+@/, '@'))) {
          return mapped.replace(/:\d+@/, '@');
        }
      } catch {
        // An unavailable or incomplete LID mapping must fail closed.
      }
      const cached = resolveLidPhoneJid?.(lid);
      if (typeof cached === 'string' && isPhoneJid(cached.replace(/:\d+@/, '@'))) {
        return cached.replace(/:\d+@/, '@');
      }
    }

    if (typeof socket?.onWhatsApp === 'function') {
      const phoneCandidates = new Set([
        ...storedContactNumbers,
        ...directCandidates
          .filter((value) => typeof value === 'string' && value.endsWith('@s.whatsapp.net'))
          .map((value) => value.split('@')[0].split(':')[0].replace(/\D/g, ''))
          .filter((value) => /^[1-9][0-9]{7,14}$/.test(value)),
      ]);
      for (const number of phoneCandidates) {
        try {
          const results = await socket.onWhatsApp(number);
          const entries = Array.isArray(results) ? results : results ? [results] : [];
          const verified = entries.find((entry) => entry?.exists && isPhoneJid(entry?.jid));
          if (verified) return verified.jid.replace(/:\d+@/, '@');
        } catch {
          // onWhatsApp is advisory; unresolved identities still fail closed.
        }
      }
    }
    return null;
  }
  async function downloadMedia(targetMessage = message, options = {}) { return downloadResolvedMedia({ socket, message: targetMessage, retries: 2, logger: console, preferMessage: options.preferMessage === true }); }
  async function sendMedia(buffer, type, options = {}) {
    const payload = buildMediaPayload(buffer, type, options);
    const quote = options.quoted === false || !canQuoteMessage(chatType) ? {} : { quoted: message };
    return socket.sendMessage(chatId, payload, quote);
  }
  async function sendSoundSticker(stickerBuffer, audioBuffer, options = {}) {
    if (!Buffer.isBuffer(stickerBuffer) || !Buffer.isBuffer(audioBuffer)) {
      throw new Error('Data sound sticker tidak valid.');
    }
    if (!canSendSoundStickerToChat(chatId)) {
      throw new Error('WhatsApp tidak mendukung Sound Sticker di Channel, Status, atau chat bot.');
    }
    if (audioBuffer.length > 1_000_000) {
      throw new Error('Audio Sound Sticker melewati batas Baileys 1 MB.');
    }
    if (audioBuffer.subarray(0, 4).toString('ascii') !== 'OggS'
      || !audioBuffer.subarray(0, 512).includes(Buffer.from('OpusHead', 'ascii'))) {
      throw new Error('Audio Sound Sticker harus berupa OGG Opus yang valid.');
    }
    if (typeof socket?.sendMessage !== 'function') {
      throw new Error('Baileys sendMessage tidak tersedia untuk mengirim sound sticker.');
    }

    // Baileys 7.2.2 implements the native sticker+sound pipeline, including
    // separate uploads, audio validation, and the audioStickerMessage wrapper.
    // Do not hand-build this protobuf envelope: older Baileys versions silently
    // dropped its field 134 and delivered only the animated WebP.
    const content = {
      sticker: stickerBuffer,
      sound: audioBuffer,
      ...(typeof options.isAnimated === 'boolean' ? { isAnimated: options.isAnimated } : {}),
      ...(Number.isFinite(Number(options.width)) && Number(options.width) > 0
        ? { width: Number(options.width) } : {}),
      ...(Number.isFinite(Number(options.height)) && Number(options.height) > 0
        ? { height: Number(options.height) } : {}),
    };
    // Baileys omits sound when a sound sticker is quoted, so send without quote context.
    // Keep the returned WAMessage locally: WhatsApp quote payloads may contain only
    // the visual sticker, while Baileys' original sent message contains both media keys.
    const sentMessage = await socket.sendMessage(chatId, content);
    if (sentMessage?.key?.remoteJid && sentMessage?.key?.id) {
      socket.skyverseCacheMessage?.(sentMessage, { soundSticker: true });
      if (socket.skyverseIsSoundSticker?.(sentMessage.key) !== true) {
        console.warn('[SkyVerse media diagnostic]', JSON.stringify({
          event: 'sound-sticker-cache-missed',
          chatType,
          hasMessageContent: Boolean(sentMessage.message),
        }));
      }
    } else {
      console.warn('[SkyVerse media diagnostic]', JSON.stringify({
        event: 'sound-sticker-cache-missed',
        chatType,
        hasMessageKey: false,
        hasMessageContent: Boolean(sentMessage?.message),
      }));
    }
    return sentMessage;
  }
  function getNewsletterReplyTarget() {
    if (!isChannel) return null;
    const stanzaId = getQuotedStanzaId(message);
    if (!stanzaId) return null;
    const cached = typeof resolveNewsletterMessage === 'function' ? resolveNewsletterMessage(chatId, stanzaId) : null;
    return cached ?? { messageId: stanzaId, serverId: null, fromMe: false };
  }

  return Object.freeze({
    socket, message, config, registry, command, parsed, providers, apiWatchdog, repositories, economy, premium, groupModeration, jadibot: jadibotManager, reminders, scheduleReminder, cancelScheduledReminder,
    runtime: Object.freeze({ getStats: typeof getRuntimeStats === 'function' ? getRuntimeStats : () => null }),
    database: Object.freeze({ getStats: typeof getDatabaseStats === 'function' ? getDatabaseStats : () => null }),
    sbe,
    chatId, chatType, senderJid, senderPhoneJid, senderNumber: userNumber,
    user: refreshedUser, isGroup, isChannel, isBroadcast, isPrivate, isOwner, isPremium,
    capabilities, getGroupMetadata, isAdmin, permissionLevel, reply, react, read, sendPresence,
    getNewsletterReplyTarget, resolveStatusTargetJid, group, newsletter, calculate,
    attendance, scheduleAttendance, cachePollMessage: (pollMessage) => socket.skyverseCacheMessage?.(pollMessage),
    media: Object.freeze({ toMp3, toImage, toVideo, toGifPlayback, toCompress, toSticker, toAnimatedSticker, toAnimatedStickerFromFrames, toSoundSticker, toChannelSoundSticker, toChannelSoundStickerFromBuffers, toVoiceNote, toHd, toStickerWatermark, getProcessStats: getMediaProcessStats, enqueue: (task) => { mediaEnqueued = true; const accepted = enqueueMediaJob({ socket, chatId, command, message, react, reply, sendPresence, isSocketActive, economy, senderJid, limitReceipt: getLimitReceipt?.() ?? null, apiWatchdog }, task); onLimitEnqueue?.(); return accepted; }, download: downloadMedia, send: sendMedia, sendSoundSticker }),
    hasEnqueuedMedia: () => mediaEnqueued,
  });
}
