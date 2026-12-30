import { createMessageContext, resolveSenderJid, resolveSenderPhoneJid, isGroupAdminParticipant } from './context.js';
import { parseIncomingMessage } from './parser.js';
import { setBoundedCacheEntry } from '../utils/bounded-cache.js';
import { createAfkService, deliverAfkForward } from '../services/afk.js';
import { createAntideleteService } from '../services/antidelete.js';
import { getMessageText, getQuotedMessageText } from './parser.js';
import { proto, decryptPollVote, getAggregateVotesInPollMessage } from '@whiskeysockets/baileys';
import { createHash } from 'node:crypto';
import { renderGroupGreetingCard } from '../platform/whatsapp/group-greeting-canvas.js';
import { isBombReply, guessBomb, updateBombMessage } from '../games/bomb.js';
import {
  isTicTacToeReply, isTicTacToeInviteReply, playTicTacToe, playTicTacToeAI,
  updateTicTacToeMessage, renderBoard, respondTicTacToeChallenge, expireTicTacToe,
  getTicTacToe,
} from '../games/tictactoe.js';
import { isMathQuizReply, answerMathQuiz } from '../games/mathquiz.js';
import { handleStage2Message } from '../games/stage2.js';
import { formatCommandError } from '../utils/errors.js';
import { reportError } from '../utils/error-handler.js';
import { createMessageDeduplicator } from '../utils/idempotency.js';
import { createIngressDeduplicationKey } from './ingress.js';
import { createFairMessageQueue } from '../utils/message-queue.js';
import { isGameSessionReply, handleGameSessionReply } from '../games/manager.js';
import { createGroupModerationService, isGroupModerationEnabled, shouldBlockGroupMessage } from '../services/group-moderation.js';
import { createGroupWarningService, kickAfterWarningLimit, GROUP_WARNING_LIMIT } from '../services/group-warnings.js';
import { findGroupParticipant } from '../services/group-target.js';
import { getReminderDeliveryTarget } from '../services/reminders.js';
import { markBotInitiatedDelete, clearBotInitiatedDelete, isBotInitiatedDelete } from '../utils/bot-delete-tracker.js';
import { createSkyVerseAssistant } from '../assistant/index.js';
import { getMediaProcessStats } from '../services/media/ffmpeg.js';
import { getMediaJobQueueStats, stopMediaJobQueue } from '../utils/media-job-queue.js';
import { getBombSessionStats } from '../games/bomb.js';
import { getMathQuizSessionStats } from '../games/mathquiz.js';
import { getTicTacToeSessionStats } from '../games/tictactoe.js';
import { withTimeout } from '../utils/with-timeout.js';
import { resolveUserDisplay, formatWhatsAppMention } from '../security/user-display.js';
import { resendCachedWhatsAppMessage } from './antidelete-resend.js';
import { startTyping, withTyping, resetTyping } from '../utils/typing-presence.js';
import { shouldBlockBannedSender } from '../security/bans.js';
import { shouldBlockMutedSender } from '../security/mutes.js';

const STATUS_JIDS = new Set(['status@broadcast']);
const PERMISSION_ORDER = Object.freeze({ user: 0, admin: 1, owner: 2 });
const NEWSLETTER_META_TTL = 6 * 60 * 60 * 1000;
const GROUP_MESSAGE_TTL = 30 * 60 * 1000;
const MAX_GROUP_CACHED_MESSAGES = 250;
const MAX_SEEN_MESSAGES = 20_000;
const MAX_COOLDOWNS = 10_000;
const MAX_NEWSLETTER_MESSAGES = 2_000;
const MAX_CACHED_GROUPS = 200;
const MAX_GROUP_MESSAGE_BYTES = 512 * 1024;
const MAX_GROUP_CACHE_BYTES = 32 * 1024 * 1024;
const MAX_LID_MAPPINGS = 10_000;
const MAX_MODERATION_NOTICES = 2_000;
const MAX_AFK_FORWARD_PER_SESSION = 12;
const AFK_PM_COOLDOWN_MS = 45_000;
const AFK_GROUP_NOTICE_COOLDOWN_MS = 20_000;
const CACHE_PRUNE_INTERVAL = 15_000;
const afkPmAt = new Map();
const afkNoticeAt = new Map();
const USER_INPUT_PREFIXES = ['USER_INPUT:', 'USER_INPUT_MEDIA:'];

export function getIncomingChatKind(chatId) {
  if (typeof chatId !== 'string') return 'unsupported';
  if (chatId.endsWith('@g.us')) return 'group';
  if (chatId.endsWith('@newsletter')) return 'channel';
  if (/@(s\.whatsapp\.net|lid|hosted\.lid)$/.test(chatId)) return 'private';
  return 'unsupported';
}

export function isSupportedIncomingChat(chatId) {
  return getIncomingChatKind(chatId) !== 'unsupported';
}

export function shouldQueueIncomingMessage(message) {
  return isSupportedIncomingChat(message?.key?.remoteJid);
}

export function isMessageQueueAtCapacity(pendingMessages, chatPendingMessages, {
  maxPending = 250,
  maxPerChat = 50,
} = {}) {
  return pendingMessages >= maxPending || chatPendingMessages >= maxPerChat;
}

function displaySender(jid, phoneJid, chatId) {
  if (chatId?.endsWith('@newsletter')) return 'Channel';
  if (chatId?.endsWith('@broadcast')) return 'Broadcast';
  const rawPhone = String(phoneJid || '').split('@')[0].replace(/^\+/, '').replace(/\D/g, '');
  if (rawPhone) return `+${rawPhone}`;
  if (!jid) return 'unknown';
  const rawJid = String(jid);
  if (rawJid.endsWith('@lid') || rawJid.endsWith('@hosted.lid')) return '[LID]';
  return `+${rawJid.replace(/@(s\.whatsapp\.net|g\.us|newsletter|broadcast)$/i, '').replace(/^\+/, '')}`;
}
function errorCode(error) { return error?.output?.statusCode ?? error?.statusCode ?? error?.status ?? error?.code ?? null; }
function resolveDisplayLabel(repositories, jid, { pushName = null, participant = null } = {}) {
  const user = repositories?.users?.get?.(jid) ?? null;
  const mapping = repositories?.users?.getIdentityMapping?.(jid) ?? null;
  return resolveUserDisplay({ jid, user, pushName, participant, phoneJid: mapping?.pn_jid ?? null, lidMapping: mapping }).label;
}
export function getContextInfos(message) {
  const content = unwrapMessageContent(message);
  const infos = [];
  if (content?.contextInfo && typeof content.contextInfo === 'object') infos.push(content.contextInfo);
  for (const value of Object.values(content ?? {})) {
    if (value && typeof value === 'object' && value.contextInfo && typeof value.contextInfo === 'object') infos.push(value.contextInfo);
  }
  if (content?.messageContextInfo && typeof content.messageContextInfo === 'object') infos.push(content.messageContextInfo);
  return [...new Set(infos)];
}
function getContextInfo(message) {
  return getContextInfos(message)[0] ?? null;
}
export function getMentionedJids(message) {
  return [...new Set(getContextInfos(message).flatMap((info) =>
    Array.isArray(info?.mentionedJid) ? info.mentionedJid.filter(Boolean).map(String) : [],
  ))];
}
function getPushName(message, jid, repositories = null) {
  const mapping = repositories?.users?.getIdentityMapping?.(jid) ?? null;
  return resolveUserDisplay({ jid, pushName: message?.pushName ?? null, lidMapping: mapping }).label;
}
function userInputMessage(error) {
  const message = String(error?.message ?? '');
  const prefix = USER_INPUT_PREFIXES.find((item) => message.startsWith(item));
  return prefix ? message.slice(prefix.length).trim() : null;
}

function unwrapMessageContent(value) {
  let content = value?.message ?? value ?? {};
  const wrappers = ['ephemeralMessage', 'viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension', 'documentWithCaptionMessage', 'editedMessage', 'associatedChildMessage'];
  const visited = new Set();
  for (let depth = 0; depth < 8; depth += 1) {
    if (!content || typeof content !== 'object' || visited.has(content)) break;
    visited.add(content);
    const wrapper = wrappers.find((name) => content?.[name]?.message && typeof content[name].message === 'object');
    if (!wrapper) break;
    content = content[wrapper].message;
  }
  return content;
}

export function isViewOnceMessage(value) {
  let content = value?.message ?? value ?? {};
  const visited = new Set();
  for (let depth = 0; depth < 8; depth += 1) {
    if (!content || typeof content !== 'object' || visited.has(content)) break;
    visited.add(content);
    if (content.isViewOnce === true || content.viewOnceMessage || content.viewOnceMessageV2 || content.viewOnceMessageV2Extension) return true;
    const wrapper = ['ephemeralMessage', 'documentWithCaptionMessage', 'editedMessage'].find((name) => content?.[name]?.message);
    if (wrapper) { content = content[wrapper].message; continue; }
    break;
  }
  return Boolean(content?.imageMessage?.viewOnce || content?.imageMessage?.isViewOnce || content?.videoMessage?.viewOnce || content?.videoMessage?.isViewOnce || content?.ptvMessage?.viewOnce || content?.ptvMessage?.isViewOnce || content?.audioMessage?.viewOnce || content?.audioMessage?.isViewOnce);
}

function normalizeIdentityJid(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const at = raw.indexOf('@');
  return at < 0 ? raw.split(':')[0] : raw.slice(0, at).split(':')[0] + '@' + raw.slice(at + 1).toLowerCase();
}

function estimateCacheBytes(value) {
  const pending = [value];
  const visited = new Set();
  let bytes = 0;
  let nodes = 0;
  while (pending.length && nodes < 2_000 && bytes < 1_048_576) {
    const current = pending.pop();
    if (current == null) continue;
    if (typeof current === 'string') { bytes += Math.min(Buffer.byteLength(current), 1_048_576 - bytes); continue; }
    if (typeof current !== 'object' || visited.has(current)) continue;
    visited.add(current);
    nodes += 1;
    if (Buffer.isBuffer(current) || current instanceof Uint8Array) { bytes += Math.min(current.byteLength, 1_048_576 - bytes); continue; }
    const entries = Array.isArray(current) ? current.map((item) => ['', item]) : Object.entries(current);
    for (const [key, child] of entries) {
      bytes += Math.min(Buffer.byteLength(key) + 8, 1_048_576 - bytes);
      if (pending.length < 2_000) pending.push(child);
    }
  }
  return Math.min(1_048_576, bytes + nodes * 32);
}

function detectMessageMediaType(value) {
  const content = unwrapMessageContent(value);
  if (content.imageMessage) return 'image';
  if (content.videoMessage || content.ptvMessage) return 'video';
  if (content.stickerMessage) return 'sticker';
  if (content.audioMessage) return 'audio';
  if (content.documentMessage) return 'document';
  if (content.conversation || content.extendedTextMessage) return 'text';
  return 'unknown';
}

function createTrackedSocket(socket, onMessageSent) {
  return new Proxy(socket, {
    get(target, property) {
      const value = Reflect.get(target, property, target);
      if (property === 'sendMessage' && typeof value === 'function') {
        return async (...args) => {
          const response = await value.apply(target, args);
          const outgoing = args[1];
          // Reactions and message deletions are not user-facing command replies.
          if (outgoing && typeof outgoing === 'object' && !outgoing.react && !outgoing.delete) {
            onMessageSent?.();
          }
          return response;
        };
      }
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

export function createMessageEngine({ config, logger, identity, registry, repositories, economy, premium, providers, apiWatchdog = null, database, sbe, attendance, reminders, jadibotManager, primaryRuntime = true, instanceNumber = null, ingressCoordinator = null, commandExecutionCoordinator = null }) {
  const assistant = createSkyVerseAssistant({ config, logger, registry });
  const seen = createMessageDeduplicator({ ttlMs: 60_000, maxEntries: MAX_SEEN_MESSAGES });
  // Ingress idempotency prevents duplicate upsert deliveries from triggering
  // poll side effects or entering the command queue more than once.
  const ingressSeen = ingressCoordinator ?? createMessageDeduplicator({ ttlMs: 120_000, maxEntries: MAX_SEEN_MESSAGES });
  // Defense-in-depth guard at the command boundary, shared by all engine instances.
  const commandExecutionSeen = commandExecutionCoordinator ?? createMessageDeduplicator({ ttlMs: 5 * 60_000, maxEntries: MAX_SEEN_MESSAGES });
  const cooldowns = new Map();
  const newsletterMessages = new Map();
  const groupMessages = new Map();
  const rememberedGroupMessages = new WeakSet();
  let groupMessageCacheBytes = 0;
  const handledDeletes = new Map();
  const lidToPn = new Map();
  const seenTtl = 60_000;
  let lastCachePruneAt = 0;
  let activeSocket = null;
  let premiumTimer = null;
  let engineStopped = false;
  let stopPromise = null;
  const backgroundTasks = new Set();
  const attachedSockets = new WeakSet();
  const slowCommandDelay = 900;
  const afk = createAfkService(repositories);
  const antidelete = createAntideleteService(repositories);
  const groupModeration = createGroupModerationService(repositories);
  const groupWarnings = createGroupWarningService(repositories);
  const moderationNoticeAt = new Map();
  const queueOverloadNoticeAt = new Map();
  const messageProcessingNoticeAt = new Map();
  // Short-lived metadata cache avoids a WhatsApp network lookup on every group message.
  const GROUP_METADATA_TTL = 15_000;
  const GROUP_METADATA_LOOKUP_TIMEOUT_MS = 8_000;
  const GROUP_METADATA_FAILURE_TTL_MS = 15_000;
  const MODERATION_OUTAGE_NOTICE_TIMEOUT_MS = 3_000;
  const MAX_GROUP_METADATA_CACHE = 500;
  const groupMetadataCache = new Map();

  async function getCachedGroupMetadata(socket, groupJid) {
    const now = Date.now();
    const cached = groupMetadataCache.get(groupJid);
    if (cached && cached.expiresAt > now && cached.socket === socket) {
      groupMetadataCache.delete(groupJid);
      groupMetadataCache.set(groupJid, cached);
      return cached.promise;
    }
    const entry = { socket, expiresAt: now + GROUP_METADATA_TTL, promise: null };
    const lookupStartedAt = Date.now();
    const metadataLookup = Promise.resolve().then(() => socket.groupMetadata(groupJid));
    entry.promise = withTimeout(metadataLookup, GROUP_METADATA_LOOKUP_TIMEOUT_MS, {
      message: `Group metadata lookup timed out after ${GROUP_METADATA_LOOKUP_TIMEOUT_MS}ms.`,
      code: 'GROUP_METADATA_TIMEOUT',
    })
      .then((metadata) => {
        for (const participant of Array.isArray(metadata?.participants) ? metadata.participants : []) {
          const participantLid = [participant?.lid, participant?.id]
            .find((value) => typeof value === 'string' && value.endsWith('@lid'));
          const participantPn = [participant?.pn, participant?.phoneNumber, participant?.id]
            .find((value) => typeof value === 'string' && value.endsWith('@s.whatsapp.net'));
          if (participantLid && participantPn) {
            repositories.users.upsertIdentityMapping?.({ lid: participantLid, pnJid: participantPn });
            const knownUser = repositories.users.get(participantLid);
            if (knownUser) repositories.users.upsert({ jid: participantLid, phoneJid: participantPn, pushName: participant?.name ?? participant?.notify ?? knownUser.push_name, isBot: Boolean(knownUser.is_bot) });
          }
        }
        const durationMs = Date.now() - lookupStartedAt;
        if (durationMs >= 1_000) {
          logger.warn('Group metadata lookup was slow.', { chatId: groupJid, durationMs });
        }
        return metadata;
      })
      .catch((error) => {
        const durationMs = Date.now() - lookupStartedAt;
        if (groupMetadataCache.get(groupJid) === entry) {
          // Briefly cache failures to avoid starting a new stuck request for
          // every incoming message while WhatsApp metadata is unavailable.
          entry.expiresAt = Date.now() + GROUP_METADATA_FAILURE_TTL_MS;
        }
        logger.warn('Group metadata lookup failed.', {
          chatId: groupJid, durationMs, code: error?.code ?? null,
          error: error?.message ?? String(error),
        });
        throw error;
      });
    groupMetadataCache.delete(groupJid);
    groupMetadataCache.set(groupJid, entry);
    while (groupMetadataCache.size > MAX_GROUP_METADATA_CACHE) groupMetadataCache.delete(groupMetadataCache.keys().next().value);
    return entry.promise;
  }

  function invalidateGroupMetadata(groupJid) {
    if (groupJid) groupMetadataCache.delete(groupJid);
  }
  const attendanceTimers = new Map();
  const reminderTimers = new Map();
  const ticTacToeTimers = new Map();

  function trackBackgroundTask(task, context) {
    const pending = Promise.resolve().then(task);
    backgroundTasks.add(pending);
    pending.catch((error) => reportError(logger, error, { context }))
      .finally(() => backgroundTasks.delete(pending));
    return pending;
  }

  async function drainBackgroundTasks() {
    while (backgroundTasks.size) {
      await Promise.allSettled([...backgroundTasks]);
    }
  }

  // Bounded fair scheduling: one worker per chat, with cross-chat concurrency.
  let staleSocketMessages = 0;
  const messageQueue = createFairMessageQueue({
    concurrency: 4,
    maxPending: 250,
    maxPendingPerChat: 50,
    run: async (task) => {
      if (task.socket === activeSocket) {
        await handleMessage(task.socket, task.message);
        return true;
      }
      staleSocketMessages += 1;
      return false;
    },
    onError: (error, chatId, task) => {
      const parsedErrorCommand = parseIncomingMessage(task?.message, config.prefix)?.name ?? 'unknown';
      void apiWatchdog?.recordRuntimeError?.({
        source: 'message-processing',
        command: parsedErrorCommand,
        code: error?.code ?? error?.name ?? 'MESSAGE_PROCESSING_ERROR',
        summary: error?.message ?? String(error),
      });
      reportError(logger, error, {
        context: 'message-processing',
        details: { chatId, messageId: task?.message?.key?.id },
      });
      // Unexpected failures outside command.execute() must not leave group
      // commands silently ignored. Keep the notice bounded per chat.
      if (!chatId?.endsWith('@g.us') || task?.socket !== activeSocket) return;
      const parsed = parseIncomingMessage(task?.message, config.prefix);
      if (!parsed) return;
      const now = Date.now();
      if ((messageProcessingNoticeAt.get(chatId) ?? 0) > now) return;
      setBoundedCacheEntry(messageProcessingNoticeAt, chatId, now + 10_000, 2_000);
      void Promise.resolve()
        .then(() => task.socket.sendMessage(chatId, {
          text: '⚠️ SkyVerse mengalami error saat memproses command ini. Hasilnya belum dapat dikonfirmasi; jangan spam command yang sama. Coba lagi setelah beberapa saat.',
        }))
        .catch((noticeError) => {
          logger.warn('Message processing error notice could not be delivered.', {
            chatId, error: noticeError?.message ?? String(noticeError),
          });
        });
    },
    onTaskStart: (task, chatId, metrics) => {
      if (metrics.queueWaitMs >= 3_000) {
        logger.warn('Incoming message waited unusually long in the execution queue.', {
          chatId, messageId: task?.message?.key?.id, queueWaitMs: metrics.queueWaitMs,
          activeWorkers: metrics.activeWorkers, pendingMessages: metrics.pendingMessages,
        });
      }
    },
    onTaskComplete: (task, chatId, metrics) => {
      if (metrics.executionMs >= 5_000) {
        logger.warn('Incoming message processing took unusually long.', {
          chatId, messageId: task?.message?.key?.id, executionMs: metrics.executionMs,
          queueWaitMs: metrics.queueWaitMs, ok: metrics.ok, failed: metrics.failed,
        });
      }
    },
    onReject: (task, chatId, metrics) => {
      logger.warn('Incoming message rejected by execution queue; it will not be retried automatically.', {
        chatId, messageId: task?.message?.key?.id, reason: metrics.reason,
        globalPending: metrics.pendingMessages, chatPending: metrics.chatPendingMessages,
        globalLimit: 250, chatLimit: 50,
      });
      const now = Date.now();
      if ((queueOverloadNoticeAt.get(chatId) ?? 0) > now || task?.socket !== activeSocket) return;
      setBoundedCacheEntry(queueOverloadNoticeAt, chatId, now + 10_000, 2_000);
      void task.socket.sendMessage(chatId, {
        text: '⚠️ SkyVerse sedang menangani terlalu banyak pesan. Command ini belum diproses; tunggu sebentar lalu kirim ulang.',
      }).catch((error) => {
        logger.warn('Queue overload notice could not be delivered.', {
          chatId, error: error?.message ?? String(error),
        });
      });
    },
  });

  function enqueueMessage(socket, message) {
    if (engineStopped || socket !== activeSocket || !shouldQueueIncomingMessage(message)) return;
    const result = messageQueue.enqueue(message.key.remoteJid, { socket, message });

  }

  function prune(force = false) {
    const now = Date.now();
    if (!force && now - lastCachePruneAt < CACHE_PRUNE_INTERVAL) return;
    lastCachePruneAt = now;

    seen.prune(now);
    for (const [key, until] of cooldowns) if (until <= now) cooldowns.delete(key);
    for (const [key, value] of newsletterMessages) if (value.expiresAt <= now) newsletterMessages.delete(key);
    for (const [key, expiresAt] of handledDeletes) if (expiresAt <= now) handledDeletes.delete(key);
    for (const [groupJid, messages] of groupMessages) {
      for (const [id, value] of messages) {
        if (value.expiresAt <= now) {
          messages.delete(id);
          groupMessageCacheBytes = Math.max(0, groupMessageCacheBytes - (value.bytes ?? 0));
        }
      }
      while (messages.size > MAX_GROUP_CACHED_MESSAGES) {
        const oldestId = messages.keys().next().value;
        const oldest = messages.get(oldestId);
        messages.delete(oldestId);
        groupMessageCacheBytes = Math.max(0, groupMessageCacheBytes - (oldest?.bytes ?? 0));
      }
      if (!messages.size) groupMessages.delete(groupJid);
    }
  }
  function rememberNewsletterMessage(message) {
    const chatId = message.key?.remoteJid;
    const messageId = message.key?.id;
    if (!chatId?.endsWith('@newsletter') || !messageId) return;
    const serverId = message.key?.server_id;
    if (!serverId) return;
    setBoundedCacheEntry(newsletterMessages, `${chatId}:${messageId}`, { serverId: String(serverId), participant: message.key?.participant ?? null, fromMe: Boolean(message.key?.fromMe), messageId, expiresAt: Date.now() + NEWSLETTER_META_TTL }, MAX_NEWSLETTER_MESSAGES);
  }
  function resolveNewsletterMessage(remoteJid, messageId) {
    if (!remoteJid?.endsWith('@newsletter') || !messageId) return null;
    const key = `${remoteJid}:${messageId}`;
    const value = newsletterMessages.get(key);
    if (!value) return null;
    if (value.expiresAt <= Date.now()) {
      newsletterMessages.delete(key);
      return null;
    }
    return value;
  }
  function rememberGroupMessage(message) {
    if (!message || typeof message !== 'object' || rememberedGroupMessages.has(message)) return;
    const chatId = message.key?.remoteJid;
    const messageId = message.key?.id;
    const senderJid = message.key?.participant ?? message.key?.participantAlt ?? null;
    if (!chatId?.endsWith('@g.us') || !messageId || !senderJid || message.key?.fromMe || !message.message) return;
    rememberedGroupMessages.add(message);
    const settings = antidelete.get(chatId);
    if (!settings.enabled) return;
    let cache = groupMessages.get(chatId);
    if (!cache) {
      cache = new Map();
      while (groupMessages.size >= MAX_CACHED_GROUPS) {
        const oldestGroupId = groupMessages.keys().next().value;
        const oldestGroup = groupMessages.get(oldestGroupId);
        for (const entry of oldestGroup?.values?.() ?? []) {
          groupMessageCacheBytes = Math.max(0, groupMessageCacheBytes - (entry?.bytes ?? 0));
        }
        groupMessages.delete(oldestGroupId);
      }
      groupMessages.set(chatId, cache);
    } else {
      groupMessages.delete(chatId);
      groupMessages.set(chatId, cache);
    }
    const estimatedBytes = estimateCacheBytes(message);
    const mediaOmitted = estimatedBytes > MAX_GROUP_MESSAGE_BYTES;
    let cachedMessage = message;
    if (mediaOmitted) {
      const content = unwrapMessageContent(message);
      const text = getMessageText(message) || content?.imageMessage?.caption || content?.videoMessage?.caption || content?.documentMessage?.caption || '';
      cachedMessage = { key: message.key, pushName: message.pushName ?? null, message: text ? { conversation: String(text).slice(0, 8_000) } : {} };
    }
    const previous = cache.get(messageId);
    if (previous) groupMessageCacheBytes = Math.max(0, groupMessageCacheBytes - (previous.bytes ?? 0));
    const bytes = Math.min(estimatedBytes, MAX_GROUP_MESSAGE_BYTES);
    cache.set(messageId, {
      message: cachedMessage, senderJid, pushName: getPushName(message, senderJid, repositories),
      isViewOnce: isViewOnceMessage(message), mediaOmitted, createdAt: Date.now(),
      expiresAt: Date.now() + settings.ttl, bytes,
    });
    groupMessageCacheBytes += bytes;
    while (cache.size > MAX_GROUP_CACHED_MESSAGES) {
      const oldestId = cache.keys().next().value;
      const oldest = cache.get(oldestId);
      cache.delete(oldestId);
      groupMessageCacheBytes = Math.max(0, groupMessageCacheBytes - (oldest?.bytes ?? 0));
    }
    while (groupMessageCacheBytes > MAX_GROUP_CACHE_BYTES && groupMessages.size) {
      const oldestGroupId = groupMessages.keys().next().value;
      const oldestGroup = groupMessages.get(oldestGroupId);
      const oldestId = oldestGroup?.keys().next().value;
      if (!oldestGroup || oldestId === undefined) { groupMessages.delete(oldestGroupId); continue; }
      const oldest = oldestGroup.get(oldestId);
      oldestGroup.delete(oldestId);
      groupMessageCacheBytes = Math.max(0, groupMessageCacheBytes - (oldest?.bytes ?? 0));
      if (!oldestGroup.size) groupMessages.delete(oldestGroupId);
    }
  }
  function resolveGroupMessage(key) {
    const jid = key?.remoteJid;
    const id = key?.id;
    if (!jid?.endsWith('@g.us') || !id) return null;
    const messages = groupMessages.get(jid);
    const cached = messages?.get(id);
    if (!cached) return null;
    if (cached.expiresAt <= Date.now()) {
      messages.delete(id);
      groupMessageCacheBytes = Math.max(0, groupMessageCacheBytes - (cached.bytes ?? 0));
      if (!messages.size) groupMessages.delete(jid);
      return null;
    }
    groupMessages.delete(jid);
    groupMessages.set(jid, messages);
    return cached;
  }
  function removeCachedGroupMessage(chatId, messageId) {
    const cache = groupMessages.get(chatId);
    const entry = cache?.get(messageId);
    if (!entry) return false;
    cache.delete(messageId);
    groupMessageCacheBytes = Math.max(0, groupMessageCacheBytes - (entry.bytes ?? 0));
    if (!cache.size) groupMessages.delete(chatId);
    return true;
  }

  async function safeReact(context, emoji) { try { await context.react(emoji); } catch (error) { logger.debug('Progress reaction failed', { emoji, error: error?.message ?? String(error) }); } }
  async function handleAfkState(socket, message, chatId, senderJid, senderPhoneJid = null) {
    if (!senderJid || !chatId?.endsWith('@g.us') || message?.key?.fromMe) return;
    const content = unwrapMessageContent(message);
    if (content?.protocolMessage || content?.reactionMessage || message?.messageStubType != null) return;

    const ownContext = { senderJid, senderPhoneJid };
    const ownAfk = afk.get(ownContext);
    const parsedCommand = parseIncomingMessage(message, config.prefix);
    const isAfkCommand = parsedCommand?.name === 'afk';

    if (ownAfk && !isAfkCommand) {
      afk.clear(ownContext, ownAfk);
      const elapsedMs = Math.max(0, Date.now() - Number(ownAfk.startedAt || Date.now()));
      const elapsedMinutes = Math.floor(elapsedMs / 60000);
      const duration = elapsedMinutes >= 60
        ? String(Math.floor(elapsedMinutes / 60)) + ' jam ' + String(elapsedMinutes % 60) + ' menit'
        : elapsedMinutes > 0 ? String(elapsedMinutes) + ' menit' : String(Math.max(1, Math.floor(elapsedMs / 1000))) + ' detik';
      const missed = afk.getMissed(ownAfk, 50);
      const lines = missed.slice(0, 5).map((entry) => {
        const snippet = String(entry.summary ?? '[Pesan tidak tersedia]').replace(/\s+/g, ' ').trim().slice(0, 100);
        return '• Dari ' + entry.sender_name + ' (Grup ' + entry.group_name + '): "' + snippet + '"';
      });
      const extra = Math.max(0, missed.length - lines.length);
      const recap = lines.length
        ? '\n\n📬 *Rekap pesan saat AFK*\n' + lines.join('\n') + (extra ? '\n• Dan ' + extra + ' pesan lainnya.' : '')
        : '';
      const reason = ownAfk.reason ? '\nAlasan sebelumnya: ' + ownAfk.reason : '';
      try {
        await withTyping(socket, chatId, () => socket.sendMessage(chatId, {
          text: '👋 Selamat datang kembali! AFK selama ' + duration + '.' + reason + recap,
        }), { heartbeatMs: 4000, maxDurationMs: 8000 });
        afk.clearMissed(ownAfk);
      } catch (error) {
        logger.debug('AFK return notice failed safely.', { error: error?.message ?? String(error) });
      }
    }

    const contextInfos = getContextInfos(message);
    const targets = new Set();
    for (const info of contextInfos) {
      for (const jid of Array.isArray(info?.mentionedJid) ? info.mentionedJid : []) {
        if (typeof jid === 'string' && jid.includes('@')) targets.add(jid);
      }
      if (typeof info?.participant === 'string' && info.participant.includes('@')) targets.add(info.participant);
      if (typeof info?.participantAlt === 'string' && info.participantAlt.includes('@')) targets.add(info.participantAlt);
      const quotedParticipant = info?.quotedMessage?.key?.participant ?? info?.quotedMessage?.key?.participantAlt;
      if (typeof quotedParticipant === 'string' && quotedParticipant.includes('@')) targets.add(quotedParticipant);
    }
    if (!targets.size) return;

    let metadata = null;
    try { metadata = await getCachedGroupMetadata(socket, chatId); } catch {}
    const participants = Array.isArray(metadata?.participants) ? metadata.participants : [];
    const groupName = String(metadata?.subject ?? repositories.groups?.get?.(chatId)?.subject ?? 'Grup').slice(0, 100);
    const senderParticipant = participants.find((item) =>
      [item?.id, item?.pn, item?.lid].some((value) => value && identitiesMatch(value, senderJid)),
    ) ?? null;
    const senderLabel = resolveDisplayLabel(repositories, senderJid, {
      pushName: message?.pushName ?? null,
      participant: senderParticipant,
    });
    const botJids = [socket?.user?.id, socket?.user?.pn, socket?.user?.lid].filter(Boolean);
    const messageText = getMessageText(message);
    const viewOnce = isViewOnceMessage(message);
    const messageContent = unwrapMessageContent(message);
    const mediaTypes = [
      ['imageMessage', 'Gambar'],
      ['videoMessage', 'Video'],
      ['ptvMessage', 'Video'],
      ['audioMessage', messageContent?.audioMessage?.ptt ? 'Voice Note' : 'Audio'],
      ['stickerMessage', 'Stiker'],
      ['documentMessage', 'Dokumen' + (messageContent?.documentMessage?.fileName ? ': ' + messageContent.documentMessage.fileName : '')],
    ];
    const mediaEntry = mediaTypes.find(([key]) => messageContent?.[key]);
    const mediaPayload = mediaEntry ? messageContent?.[mediaEntry[0]] : null;
    const mediaLength = Number(mediaPayload?.fileLength);
    const shouldForwardMedia = Boolean(mediaEntry)
      && Number.isFinite(mediaLength)
      && mediaLength > 0
      && mediaLength <= 2 * 1024 * 1024;
    let summary = messageText || '';
    if (mediaEntry) {
      const key = mediaEntry[0];
      const caption = String(messageContent?.[key]?.caption ?? '').trim();
      summary = '[' + mediaEntry[1] + ']' + (caption ? ' ' + caption : '');
    } else if (messageContent?.contactMessage) {
      summary = '[Kontak] ' + (messageContent.contactMessage.displayName ?? 'Kontak')
        + (messageContent.contactMessage.vcard ? ' — ' + String(messageContent.contactMessage.vcard).slice(0, 300) : '');
    } else if (messageContent?.locationMessage || messageContent?.liveLocationMessage) {
      const location = messageContent.locationMessage ?? messageContent.liveLocationMessage;
      summary = '[Lokasi] ' + (location.name ?? location.address ?? '') + ' (' +
        (location.degreesLatitude ?? '?') + ', ' + (location.degreesLongitude ?? '?') + ')';
    } else if (messageContent?.pollCreationMessage || messageContent?.pollCreationMessageV2 || messageContent?.pollCreationMessageV3) {
      const poll = messageContent.pollCreationMessage ?? messageContent.pollCreationMessageV2 ?? messageContent.pollCreationMessageV3;
      summary = '[Polling] ' + (poll.name ?? poll.question ?? 'Pertanyaan polling');
    }
    summary = String(summary || '[Jenis pesan tidak didukung]');

    const now = Date.now();
    const timestamp = Number(message.messageTimestamp);
    const eventTime = new Intl.DateTimeFormat('id-ID', {
      timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short',
    }).format(new Date(Number.isFinite(timestamp) && timestamp > 0 ? timestamp * 1000 : now)) + ' WIB';

    const processedTargets = new Set();
    for (const targetJid of targets) {
      const targetAliases = identityAliases(targetJid);
      const targetKey = [...targetAliases].sort()[0] ?? targetJid;
      if (processedTargets.has(targetKey)) continue;
      processedTargets.add(targetKey);
      if (identitiesMatch(targetJid, senderJid) || botJids.some((jid) => identitiesMatch(targetJid, jid))) continue;

      const preliminaryState = afk.get({ senderJid: targetJid, senderPhoneJid: null });
      const mapping = repositories.users.getIdentityMapping?.(targetJid) ?? null;
      const participant = participants.find((item) =>
        [item?.id, item?.lid, item?.pn, item?.phoneNumber].filter(Boolean).some((value) => identitiesMatch(value, targetJid)),
      ) ?? null;
      const phoneCandidates = [
        targetJid.endsWith('@s.whatsapp.net') ? targetJid : null,
        preliminaryState?.pn_jid,
        lidToPn.get(targetJid),
        mapping?.pn_jid,
        participant?.pn,
        participant?.phoneNumber,
        typeof participant?.id === 'string' && participant.id.endsWith('@s.whatsapp.net') ? participant.id : null,
        participant?.lid ? repositories.users.getPhoneJidByLid?.(participant.lid) : null,
      ];
      let phoneJid = phoneCandidates.find((value) =>
        typeof value === 'string' && /^[1-9][0-9]{7,14}@s\.whatsapp\.net$/.test(value.replace(/:\d+@/, '@')),
      );
      if (phoneJid) phoneJid = phoneJid.replace(/:\d+@/, '@');
      if (!phoneJid && targetJid.endsWith('@lid')) {
        try {
          const mapped = await socket?.signalRepository?.lidMapping?.getPNForLID?.(targetJid);
          if (typeof mapped === 'string' && /^[1-9][0-9]{7,14}@s\.whatsapp\.net$/.test(mapped.replace(/:\d+@/, '@'))) {
            phoneJid = mapped.replace(/:\d+@/, '@');
          }
        } catch {}
      }

      const afkContext = { senderJid: targetJid, senderPhoneJid: phoneJid };
      const state = preliminaryState ?? afk.get(afkContext);
      if (!state) continue;
      const targetUserId = state.userId ?? targetJid;
      const targetLabel = resolveDisplayLabel(repositories, targetJid, { participant, phoneJid });
      const elapsedMinutes = Math.max(0, Math.floor((now - Number(state.startedAt || now)) / 60000));
      const duration = elapsedMinutes >= 60
        ? String(Math.floor(elapsedMinutes / 60)) + ' jam ' + String(elapsedMinutes % 60) + ' menit'
        : elapsedMinutes > 0 ? String(elapsedMinutes) + ' menit' : 'kurang dari 1 menit';

      let pmSent = false;
      const senderAliases = identityAliases(senderJid);
      const senderKey = [...senderAliases].sort()[0] ?? senderJid;
      const cooldownKey = chatId + ':' + senderKey + ':' + targetUserId;
      const previousPm = afkPmAt.get(cooldownKey) ?? 0;
      const inboxEntry = {
        chatId,
        senderJid,
        senderName: senderLabel,
        groupName,
        summary,
        createdAt: now,
      };
      if (!phoneJid) {
        afk.recordMissed(state, { ...inboxEntry, summary: '[PM tidak tersedia] ' + summary });
      } else if (now - previousPm < AFK_PM_COOLDOWN_MS) {
        afk.recordMissed(state, { ...inboxEntry, summary: '[Tertahan cooldown PM] ' + summary });
      } else if (Number(state.forwardedCount || 0) >= MAX_AFK_FORWARD_PER_SESSION) {
        afk.recordMissed(state, { ...inboxEntry, summary: '[Batas forward sesi AFK tercapai] ' + summary });
      } else if (!afk.reserveForward(afkContext, state, MAX_AFK_FORWARD_PER_SESSION)) {
        afk.recordMissed(state, { ...inboxEntry, summary: '[Batas forward sesi AFK tercapai] ' + summary });
      } else {
        afkPmAt.set(cooldownKey, now);
        while (afkPmAt.size > 10000) afkPmAt.delete(afkPmAt.keys().next().value);
        const header = [
          '📩 *PESAN SAAT KAMU AFK*',
          'Dari: ' + senderLabel,
          'Grup: ' + groupName,
          'Waktu: ' + eventTime,
          'Alasan AFK: ' + String(state.reason ?? 'AFK').slice(0, 180),
        ].join('\n');
        try {
          pmSent = await deliverAfkForward({
            socket,
            phoneJid,
            header,
            summary,
            viewOnce,
            mediaEntry,
            shouldForwardMedia,
            message,
          });
        } catch {
          // PM failures are private delivery failures, not runtime/API errors.
          afk.recordMissed(state, { ...inboxEntry, summary: '[Gagal dikirim ke PM] ' + summary });
        }
      }

      const noticeKey = chatId + ':' + targetUserId;
      const lastNotice = afkNoticeAt.get(noticeKey) ?? 0;
      if (now - lastNotice < AFK_GROUP_NOTICE_COOLDOWN_MS) continue;
      afkNoticeAt.set(noticeKey, now);
      while (afkNoticeAt.size > 10000) afkNoticeAt.delete(afkNoticeAt.keys().next().value);
      const pmNote = pmSent ? ' (pesan telah diteruskan ke PM)' : '';
      const notice = targetLabel + ' sedang AFK — ' + (state.reason || 'AFK') + ' (' + duration + ')' + pmNote;
      try {
        await withTyping(socket, chatId, () => socket.sendMessage(chatId, { text: notice }, { quoted: message }), {
          heartbeatMs: 4000,
          maxDurationMs: 8000,
        });
      } catch (error) {
        logger.debug('AFK group notice failed safely.', { error: error?.message ?? String(error) });
      }
    }
  }

  async function enforceGroupModeration(socket, message, chatId, senderJid, senderPhoneJid, text) {
    const settings = groupModeration.get(chatId);
    if (!isGroupModerationEnabled(settings)) return false;

    let metadata;
    try {
      metadata = await getCachedGroupMetadata(socket, chatId);
    } catch (error) {
      const now = Date.now();
      if ((moderationNoticeAt.get(chatId) ?? 0) <= now) {
        setBoundedCacheEntry(moderationNoticeAt, chatId, now + 60_000, MAX_MODERATION_NOTICES);
        logger.warn('Group moderation fail-closed: metadata unavailable; message processing is blocked.', {
          chatId, error: error?.message ?? String(error),
        });
        // A failed metadata lookup must fail closed, but a disconnected or
        // stalled socket must never hold the per-chat message worker hostage.
        // Deliver the outage notice in the background with a strict wait bound.
        void withTimeout(
          Promise.resolve().then(() => socket.sendMessage(chatId, {
            text: '⚠️ *SKYVERSE GROUP SECURITY*\nModerasi sementara tidak dapat memverifikasi metadata grup. Pemrosesan pesan bot dihentikan sementara demi keamanan. Coba lagi sebentar.',
          })),
          MODERATION_OUTAGE_NOTICE_TIMEOUT_MS,
          {
            message: 'Group moderation outage notice timed out.',
            code: 'MODERATION_NOTICE_TIMEOUT',
          },
        ).catch((noticeError) => {
          logger.warn('Group moderation outage notice failed.', {
            chatId,
            code: noticeError?.code ?? null,
            error: noticeError?.message ?? String(noticeError),
          });
        });
      }
      return shouldBlockGroupMessage(settings, { metadataAvailable: false, botIsAdmin: false });
    }

    const participants = metadata?.participants ?? [];
    const isPrivilegedSender = identity.isOwner(senderPhoneJid || senderJid)
      || isGroupAdminParticipant(participants, senderJid, senderPhoneJid);

    const botIsAdmin = isGroupAdminParticipant(participants, socket.user?.id, socket.user?.pn, socket.user?.lid);
    if (!botIsAdmin) {
      const now = Date.now();
      if ((moderationNoticeAt.get(chatId) ?? 0) <= now) {
        setBoundedCacheEntry(moderationNoticeAt, chatId, now + 10 * 60 * 1000, MAX_MODERATION_NOTICES);
        logger.warn('Group moderation is enabled but SkyVerse is not a group admin; message processing is blocked.', { chatId });
        try {
          await socket.sendMessage(chatId, {
            text: '⚠️ *SKYVERSE GROUP SECURITY*\nBot perlu menjadi admin grup agar moderasi aktif dapat bekerja. Pemrosesan pesan bot dihentikan sementara sampai izin admin dipulihkan.',
          });
        } catch (noticeError) {
          logger.warn('Missing-admin moderation notice failed.', { chatId, error: noticeError?.message ?? String(noticeError) });
        }
      }
      // Do not execute bot commands while enabled moderation cannot verify admin state.
      return shouldBlockGroupMessage(settings, { metadataAvailable: true, botIsAdmin: false });
    }

    const moderationContext = { mentions: getMentionedJids(message) };
    const violation = isPrivilegedSender
      ? groupModeration.checkBadword(chatId, text)
      : groupModeration.checkMessage(chatId, senderJid, text, moderationContext);
    if (!violation) return false;

    let deleted = true;
    const offendingMessageId = message.key?.id;
    markBotInitiatedDelete(chatId, offendingMessageId);
    try {
      await socket.sendMessage(chatId, { delete: message.key });
    } catch (error) {
      clearBotInitiatedDelete(chatId, offendingMessageId);
      deleted = false;
      logger.warn('Group moderation could not delete a violating message.', {
        chatId, reason: violation.reason, error: error?.message ?? String(error),
      });
    }

    const warningCount = isPrivilegedSender ? null : groupWarnings.add(chatId, [senderJid, senderPhoneJid].filter(Boolean));
    const targetParticipant = isPrivilegedSender ? null : (findGroupParticipant(participants, senderJid)
      ?? findGroupParticipant(participants, senderPhoneJid));
    let escalation = null;
    if (!isPrivilegedSender && warningCount > GROUP_WARNING_LIMIT) {
      try {
        escalation = await kickAfterWarningLimit({ socket, groupJid: chatId, participant: targetParticipant, warningCount });
      } catch (error) {
        logger.warn('Automatic warning-limit kick failed.', { chatId, warningCount, error: error?.message ?? String(error) });
        escalation = { kicked: false, reason: 'kick_failed' };
      }
    }
    const reason = violation.reason === 'link' ? 'tautan tidak diizinkan'
      : violation.reason === 'badword' ? 'kata terlarang'
        : violation.reason === 'mention_spam' ? 'terlalu banyak mention'
          : violation.reason === 'caps' ? 'pesan huruf kapital berlebihan'
            : violation.reason === 'duplicate' ? 'pesan berulang'
              : 'spam pesan beruntun';
    const mention = senderJid ? resolveDisplayLabel(repositories, senderJid, { pushName: message?.pushName ?? null, participant: targetParticipant }) : 'anggota';
    const actionText = isPrivilegedSender
      ? '\nℹ️ Filter kata berlaku untuk admin/owner, tetapi warning dan auto-kick tidak diterapkan.'
      : escalation?.kicked
        ? '\n🚫 Warning melewati batas 5. Anggota otomatis dikeluarkan dari grup.'
        : escalation?.reason === 'kick_failed'
        ? '\n⚠️ Batas warning terlampaui, tetapi bot gagal mengeluarkan anggota. Pastikan bot masih admin.'
        : escalation?.reason === 'admin_exempt'
          ? '\nℹ️ Target admin grup tidak dikenai auto-kick.'
          : '';
    try {
      await socket.sendMessage(chatId, {
        text: '🛡️ *SKYVERSE GROUP SECURITY*\nPesan ' + reason + (deleted ? ' dihapus.' : ' terdeteksi, tetapi gagal dihapus.') + '\nAnggota: ' + mention + (isPrivilegedSender ? '' : '\nWarning: ' + warningCount + '/' + GROUP_WARNING_LIMIT) + actionText,
        mentions: senderJid ? [senderJid] : [],
      });
    } catch (error) {
      logger.warn('Group moderation notice failed.', { chatId, error: error?.message ?? String(error) });
    }
    return true;
  }

  const attendanceReward = Object.freeze({ Hadir: 20, Izin: 8, Sakit: 8, Alpha: 0 });

  function formatAttendanceReport(session, members, closed = false, interrupted = false) {
    const statuses = ['Hadir', 'Izin', 'Sakit', 'Alpha'];
    const lines = [
      closed ? '📋 *REKAP ABSENSI SKYVERSE — DITUTUP*' : '📋 *REKAP ABSENSI SKYVERSE*',
      `Grup: ${session.subject || 'Grup WhatsApp'}`,
      interrupted ? 'Catatan: bot dimulai ulang, absensi ditutup lebih awal.' : '',
      '',
    ];
    const mentions = [];
    for (const status of statuses) {
      const people = members.filter((member) => member.status === status);
      lines.push(`*${status} (${people.length})*`);
      if (!people.length) { lines.push('  -'); continue; }
      for (const member of people.slice(0, 40)) {
        const jid = member.user_jid;
        const user = repositories.users.get(jid);
        const name = resolveDisplayLabel(repositories, jid, { pushName: user?.push_name ?? null });
        lines.push('• ' + name);
        if (mentions.length < 160) mentions.push(jid);
      }
      if (people.length > 40) lines.push(`• dan ${people.length - 40} anggota lainnya`);
    }
    if (closed) {
      const rewards = members.reduce((total, member) => total + (attendanceReward[member.status] || 0), 0);
      lines.push('', `Total reward dibagikan: *${rewards} Coin*.`);
      lines.push('Hadir: 20 Coin • Izin: 8 Coin • Sakit: 8 Coin • Alpha: 0 Coin');
    } else {
      lines.push('', `Berakhir: ${new Date(session.ends_at).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' })} WIB`);
    }
    return { text: lines.filter(Boolean).join('\n'), mentions: [...new Set(mentions)] };
  }

  async function refreshAttendanceReport(socket, session, closed = false, interrupted = false) {
    const report = formatAttendanceReport(session, attendance.getMembers(session.id), closed, interrupted);
    if (session.report_message_id) {
      await socket.sendMessage(session.chat_id, {
        text: report.text,
        mentions: report.mentions,
        edit: { remoteJid: session.chat_id, id: session.report_message_id, fromMe: true },
      });
    } else if (closed) {
      await socket.sendMessage(session.chat_id, { text: report.text, mentions: report.mentions });
    }
  }

  async function closeAttendance(sessionId, interrupted = false) {
    const timer = attendanceTimers.get(sessionId);
    if (timer) clearTimeout(timer);
    attendanceTimers.delete(sessionId);
    const session = attendance.getSession(sessionId);
    if (!session || session.status === 'closed' || session.status === 'aborted') return;
    const result = attendance.finalize(sessionId, interrupted ? 'restart' : 'timeout');
    if (!result) return;
    await economy.persist();
    const socket = activeSocket;
    if (socket) {
      try { await refreshAttendanceReport(socket, result.session, true, interrupted); }
      catch (error) { logger.warn('Attendance final report could not be updated.', { sessionId, error: error?.message ?? String(error) }); }
    }
    logger.info('Attendance session closed.', { sessionId, chatId: result.session.chat_id, interrupted });
  }

  function scheduleAttendance(sessionId) {
    const session = attendance.getSession(sessionId);
    if (!session || session.status !== 'active') return;
    const existing = attendanceTimers.get(sessionId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      trackBackgroundTask(() => closeAttendance(sessionId), 'attendance-close');
    }, Math.max(0, session.ends_at - Date.now()));
    timer.unref?.();
    attendanceTimers.set(sessionId, timer);
  }

  async function deliverReminder(reminderId) {
    const reminder = databaseReminder(reminderId);
    if (!reminder) {
      cancelScheduledReminder(reminderId);
      return;
    }
    const socket = activeSocket;
    if (!socket) { scheduleReminder(reminderId, 30_000); return; }
    try {
      const targetJid = getReminderDeliveryTarget(reminder);
      await socket.sendMessage(targetJid, {
        text: `⏰ *PENGINGAT SKYVERSE*\n${resolveDisplayLabel(repositories, reminder.user_jid)}\n\n${reminder.message}`,
        mentions: [reminder.user_jid],
      });
      reminders.markDelivered(reminderId);
      cancelScheduledReminder(reminderId);
    } catch (error) {
      logger.warn('Reminder delivery failed; retrying shortly.', { reminderId, error: error?.message ?? String(error) });
      scheduleReminder(reminderId, 30_000);
    }
  }

  function databaseReminder(reminderId) {
    return reminders.getPendingById(reminderId);
  }

  function cancelScheduledReminder(reminderId) {
    const timer = reminderTimers.get(reminderId);
    if (timer) clearTimeout(timer);
    reminderTimers.delete(reminderId);
  }

  function scheduleReminder(reminderId, overrideDelay = null) {
    const reminder = databaseReminder(reminderId);
    if (!reminder) {
      cancelScheduledReminder(reminderId);
      return;
    }
    cancelScheduledReminder(reminderId);
    const delay = overrideDelay ?? Math.max(0, reminder.due_at - Date.now());
    const timer = setTimeout(() => {
      if (reminderTimers.get(reminderId) !== timer) return;
      reminderTimers.delete(reminderId);
      if (reminder.due_at > Date.now()) scheduleReminder(reminderId);
      else trackBackgroundTask(() => deliverReminder(reminderId), 'reminder-delivery');
    }, Math.min(delay, 2_147_000_000));
    timer.unref?.();
    reminderTimers.set(reminderId, timer);
  }

  function normalizePollJid(value) {
    if (typeof value !== 'string' || !value.includes('@')) return null;
    const [user, server] = value.split('@');
    return user && server ? `${user.split(':')[0]}@${server}` : null;
  }

  async function handleAttendancePollUpdate(socket, message) {
    const chatId = message?.key?.remoteJid;
    const pollUpdate = message?.message?.pollUpdateMessage;
    const pollKey = pollUpdate?.pollCreationMessageKey;
    if (!chatId?.endsWith('@g.us') || !pollKey?.id || !pollUpdate?.vote) return;
    const session = attendance.getByPollMessage(chatId, pollKey.id);
    if (!session || session.status !== 'active' || session.ends_at <= Date.now()) return;

    const pollMessage = await socket.skyverseGetMessage?.(pollKey);
    const secret = pollMessage?.messageContextInfo?.messageSecret;
    if (!pollMessage || !secret) {
      logger.warn('Attendance poll secret is unavailable; vote cannot be decrypted.', { sessionId: session.id });
      return;
    }

    const creatorCandidates = pollKey.fromMe
      ? [socket.user?.lid, socket.user?.id]
      : [pollKey.participantAlt, pollKey.participant, pollKey.remoteJidAlt, pollKey.remoteJid];
    const voterCandidates = [
      message.key?.participantAlt, message.key?.participant,
      message.key?.remoteJidAlt, message.key?.remoteJid,
    ].filter((jid) => typeof jid === 'string' && !jid.endsWith('@g.us') && !jid.endsWith('@broadcast'));
    const creators = [...new Set(creatorCandidates.map(normalizePollJid).filter(Boolean))];
    const voters = [...new Set(voterCandidates.map(normalizePollJid).filter(Boolean))];
    let decrypted = null;
    let voterJid = null;
    for (const pollCreatorJid of creators) {
      for (const candidate of voters) {
        try {
          decrypted = decryptPollVote(pollUpdate.vote, {
            pollEncKey: secret,
            pollCreatorJid,
            pollMsgId: pollKey.id,
            voterJid: candidate,
          });
          if (decrypted) { voterJid = candidate; break; }
        } catch {}
      }
      if (decrypted) break;
    }
    if (!decrypted) {
      logger.warn('Attendance poll vote could not be decrypted with available LID/PN identities.', { sessionId: session.id });
      return;
    }

    const options = pollMessage.pollCreationMessage?.options
      || pollMessage.pollCreationMessageV2?.options
      || pollMessage.pollCreationMessageV3?.options
      || [];
    const selected = decrypted.selectedOptions?.[0];
    let status = 'Alpha';
    if (selected) {
      const selectedHash = Buffer.from(selected).toString('hex');
      const match = options.find((option) =>
        createHash('sha256').update(String(option.optionName || '')).digest('hex') === selectedHash);
      if (match && ['Hadir', 'Izin', 'Sakit', 'Alpha'].includes(match.optionName)) status = match.optionName;
    }
    if (!voterJid) return;
    attendance.updateVote(session.id, voterJid, status);
    try { await refreshAttendanceReport(socket, attendance.getSession(session.id)); }
    catch (error) { logger.warn('Attendance live report could not be edited.', { sessionId: session.id, error: error?.message ?? String(error) }); }
  }

  function scheduleTicTacToeTimeout(chatId, expectedLastActionAt) {
    const previous = ticTacToeTimers.get(chatId);
    if (previous) clearTimeout(previous);
    const timer = setTimeout(() => {
      ticTacToeTimers.delete(chatId);
      trackBackgroundTask(async () => {
        const expired = expireTicTacToe(chatId, expectedLastActionAt);
        if (!expired) return;
        try {
          await activeSocket?.sendMessage(chatId, {
            text: '⏰ *SESI TIC-TAC-TOE DIHENTIKAN*\nTidak ada langkah selama 5 menit. Game berakhir otomatis karena tidak ada aktivitas.',
          });
        } catch (error) {
          logger.warn('Tic-Tac-Toe timeout notice failed.', { chatId, error: error?.message ?? String(error) });
        }
      }, 'tictactoe-timeout');
    }, 5 * 60 * 1000);
    timer.unref?.();
    ticTacToeTimers.set(chatId, timer);
  }

  function getRuntimeStats() {
    return Object.freeze({
      ...messageQueue.getStats(),
      staleSocketMessages,
      groupMetadataCacheEntries: groupMetadataCache.size,
      cacheEntries: Object.freeze({
        deduplication: seen.size,
        ingressDeduplication: ingressSeen.size,
        commandCooldowns: cooldowns.size,
        newsletterMessages: newsletterMessages.size,
        groupMessages: [...groupMessages.values()].reduce((total, messages) => total + messages.size, 0),
        cachedGroups: groupMessages.size,
        groupMetadata: groupMetadataCache.size,
        lidMappings: lidToPn.size,
        moderationNotices: moderationNoticeAt.size,
        queueOverloadNotices: queueOverloadNoticeAt.size,
        messageProcessingNotices: messageProcessingNoticeAt.size,
        assistant: assistant.getStats?.() ?? {},
      }),
      timers: Object.freeze({ attendance: attendanceTimers.size, reminders: reminderTimers.size, ticTacToe: ticTacToeTimers.size }),
      media: getMediaProcessStats(),
      mediaJobs: getMediaJobQueueStats(),
      games: Object.freeze({ bomb: getBombSessionStats(), mathQuiz: getMathQuizSessionStats(), ticTacToe: getTicTacToeSessionStats() }),
      memory: process.memoryUsage(),
    });
  }

  async function handleMessage(socket, message) {
    if (!message?.message) return;
    const chatId = message.key?.remoteJid;
    const chatKind = getIncomingChatKind(chatId);
    const isGroupChat = chatKind === 'group';
    const isPrivateChat = chatKind === 'private';
    const isChannelChat = chatKind === 'channel';
    if (chatKind === 'unsupported') return;
    prune();
    if (isChannelChat) rememberNewsletterMessage(message);
    if (isGroupChat) rememberGroupMessage(message);
    const messageId = message.key?.id;
    const senderJid = resolveSenderJid(message, socket);
    if (!chatId || !messageId || STATUS_JIDS.has(chatId) || (message.key?.fromMe && !isChannelChat)) return;
    if (isGroupChat && !senderJid) {
      logger.warn('Group message ignored because Baileys did not provide a participant identity.', {
        chatId, messageId,
      });
      return;
    }
    const dedupKey = createIngressDeduplicationKey({
      primaryRuntime,
      instanceNumber,
      chatId,
      messageId,
      participantId: message.key?.participant ?? message.key?.participantAlt ?? null,
      messageTimestamp: message.messageTimestamp ?? null,
    });
    if (!seen.claim(dedupKey)) return;

    const senderPhoneJid = resolveSenderPhoneJid(message, senderJid, (jid) => lidToPn.get(jid) ?? null);
    if (shouldBlockBannedSender({ database, senderJid, senderPhoneJid, repositories, identity })) return;
    if (isGroupChat) {
      let muteMetadata = null;
      try { muteMetadata = await getCachedGroupMetadata(socket,chatId); } catch {}
      if (shouldBlockMutedSender({ database, chatId, senderJid, senderPhoneJid, repositories, identity, metadata: muteMetadata, socket, message })) return;
    }
    if (isPrivateChat) {
      const handledStage2Private = await handleStage2Message({
        socket, message, chatId, senderJid, senderPhoneJid,
        text: getMessageText(message), isGroup: false, repositories,
        database: economy?.database,
      });
      if (handledStage2Private) return;
    }
    if (isPrivateChat) {
      const storedNumber = repositories.users.get(senderJid)?.number ?? null;
      const senderNumber = senderPhoneJid?.endsWith('@s.whatsapp.net')
        ? senderPhoneJid.split('@')[0].replace(/\D/g, '')
        : String(storedNumber ?? '').replace(/\D/g, '') || null;
      const isOwner = identity.isOwner(senderPhoneJid || senderJid);
      const isAdmin = config.adminNumbers?.some((number) => number === senderNumber) ?? false;
      const isPremium = Boolean(isOwner || premium?.isActive?.(senderJid)
        || (senderNumber && premium?.getByNumber?.(senderNumber)?.active));
      if (!isOwner && !isAdmin && !isPremium) {
        await socket.sendMessage(chatId, {
          text: '⛔ *SKYVERSE — AKSES PM DIBATASI*\n\nSkyVerse hanya dapat digunakan melalui grup WhatsApp.\n\nUntuk menggunakan bot, silakan tambahkan SkyVerse ke grup atau gunakan command di grup tempat SkyVerse tersedia.',
        });
        return;
      }
    }
    repositories.users.upsert({ jid: senderJid, phoneJid: senderPhoneJid, pushName: message.pushName ?? null, isBot: false });
    if (chatId.endsWith('@g.us')) { repositories.groups.upsert({ jid: chatId }); economy.touchGroupMember(chatId, senderJid); }
    if (isGroupChat) {
      try { await handleAfkState(socket, message, chatId, senderJid, senderPhoneJid); } catch (error) { logger.debug('AFK handler failed', { error: error?.message ?? String(error) }); }
    }
    if (config.autoRead) {
      // Read receipts are non-critical; don't wait for their network round-trip.
      void socket.readMessages([message.key]).catch((error) => logger.debug('Read receipt failed', { error: error?.message ?? String(error) }));
    }

    const plainText = getMessageText(message);
    if (isGroupChat && await enforceGroupModeration(socket, message, chatId, senderJid, senderPhoneJid, plainText)) return;
    if (isGroupChat && plainText) {
      let stage2Admin = false;
      if (plainText.trim().toLowerCase() === '.nyerah') {
        try {
          const metadata = await getCachedGroupMetadata(socket, chatId);
          stage2Admin = isGroupAdminParticipant(metadata?.participants, senderJid, senderPhoneJid);
        } catch {}
      }
      const handledStage2Group = await handleStage2Message({
        socket, message, chatId, senderJid, senderPhoneJid,
        text: plainText, isGroup: true, isAdmin: stage2Admin,
        repositories, database: economy?.database,
      });
      if (handledStage2Group) return;
    }
    const quotedContext = getContextInfo(message);

    const quotedMessage = quotedContext?.quotedMessage ?? null;
    const currentMediaType = detectMessageMediaType(message);
    const quotedMediaType = quotedMessage ? detectMessageMediaType(quotedMessage) : null;
    async function runCommand(parsed, { assistantDispatch = false, onMessageSent = null } = {}) {
      const assistantResult = {
        executed: false,
        status: 'denied',
        command: parsed?.name ?? null,
        summary: parsed?.name ? 'Command .' + parsed.name + ' tidak dijalankan karena validasi dispatcher menolak permintaan.' : 'Command tidak valid.',
        error: null,
      };
      const commandSocket = assistantDispatch ? createTrackedSocket(socket, onMessageSent) : socket;
      await (async () => {
    logger.info(`${instanceNumber ? '[JadiBot +' + instanceNumber + ']' : '[SkyVerse Utama]'} Dari ${displaySender(senderJid, senderPhoneJid, chatId)} = ${parsed.raw}`, { pid: process.pid, chatId, messageId, instance: instanceNumber ? 'jadibot' : 'primary', instanceNumber });
    const command = registry.resolve(parsed.name);
    if (!command) {
      assistantResult.status = 'not_found';
      assistantResult.summary = 'Command tidak ditemukan pada registry aktif.';
      const suggestions = registry.suggest(parsed.name);
      await commandSocket.sendMessage(chatId, {
        text: suggestions.length
          ? [
            'Command tidak ditemukan.',
            '╭───〔 *Mungkin maksud kamu:* 〕───',
            ...suggestions.map(({ name, score }) => `│ ${config.prefix}${name} (${score}%)`),
            '╰────────────────────',
            `Ketik ${config.prefix}menu untuk melihat command yang tersedia.`,
          ].join('\n')
          : `Command tidak ditemukan. Ketik ${config.prefix}menu untuk melihat daftar command.`,
      }, { ...(isGroupChat ? { quoted: message } : {}) });
      return;
    }
    const executionKey = JSON.stringify([
      createIngressDeduplicationKey({
        primaryRuntime,
        instanceNumber,
        chatId,
        messageId,
        participantId: message.key?.participant ?? message.key?.participantAlt ?? null,
        messageTimestamp: message.messageTimestamp ?? null,
      }),
      command.name,
    ]);
    if (!commandExecutionSeen.claim(executionKey)) {
      assistantResult.status = 'blocked';
      assistantResult.summary = 'Eksekusi duplikat diblokir oleh execution guard SkyVerse.';
      logger.warn('Duplicate command execution blocked by engine guard.', {
        pid: process.pid, chatId, messageId, command: command.name,
        participantId: message.key?.participant ?? message.key?.participantAlt ?? null,
        messageTimestamp: message.messageTimestamp?.toString?.() ?? message.messageTimestamp ?? null,
        runtime: primaryRuntime ? 'primary' : 'jadibot',
        instanceNumber,
      });
      return;
    }
    if (isPrivateChat && command.category === 'group') {
      await commandSocket.sendMessage(chatId, { text: 'Command ini hanya dapat digunakan di dalam grup WhatsApp.' });
      return;
    }
    if (isChannelChat && command.name !== 'delete') {
      await commandSocket.sendMessage(chatId, { text: 'Di WhatsApp Channel, command yang didukung saat ini hanya .delete.' });
      return;
    }

    let limitReceipt = null;
    let limitReceiptDelegated = false;
    const context = createMessageContext({ socket: commandSocket, message, command, registry, identity, config, parsed, providers, apiWatchdog, repositories, economy, premium, groupModeration, jadibotManager, resolveGroupMetadata: () => getCachedGroupMetadata(socket, chatId), getRuntimeStats, getDatabaseStats: () => database?.getStatus?.() ?? null, sbe, reminders, scheduleReminder: (reminderId) => scheduleReminder(reminderId), cancelScheduledReminder: (reminderId) => cancelScheduledReminder(reminderId), attendance: Object.freeze({ getActive: attendance.getActive, create: attendance.create, setPollMessageId: attendance.setPollMessageId, setReportMessageId: attendance.setReportMessageId, abort: attendance.abort }), scheduleAttendance: (sessionId) => scheduleAttendance(sessionId), resolveNewsletterMessage, resolveGroupMessage, resolveLidPhoneJid: (jid) => lidToPn.get(jid) ?? repositories.users.getPhoneJidByLid?.(jid) ?? null, getLimitReceipt: () => limitReceipt, onLimitEnqueue: () => { limitReceiptDelegated = true; }, isSocketActive: (candidate) => candidate === commandSocket && socket === activeSocket });
    let permission;
    try {
      permission = await context.permissionLevel(command.permission);
    } catch (error) {
      logger.warn('Command permission could not be verified.', {
        chatId, messageId, command: command.name,
        code: error?.code ?? null, error: error?.message ?? String(error),
      });
      try {
        await context.reply('⚠️ SkyVerse tidak dapat memverifikasi status admin grup saat ini. Command tidak dijalankan; coba lagi sebentar.');
      } catch (replyError) {
        logger.warn('Permission verification notice could not be delivered.', {
          chatId, messageId, command: command.name,
          error: replyError?.message ?? String(replyError),
        });
      }
      return;
    }
    if ((PERMISSION_ORDER[permission] ?? 0) < (PERMISSION_ORDER[command.permission] ?? 0)) { await context.reply('Kamu tidak memiliki izin untuk menggunakan command ini.'); return; }
    if (command.access === 'premium' && !context.isOwner && !context.isPremium) {
      await context.reply('🔒 *Command Premium*\nCommand ini hanya tersedia untuk member Premium. Ketik .premium untuk informasi pembelian.');
      return;
    }
    if (command.cost > 0 && !context.isOwner) {
      const wallet = economy.getWallet(senderJid);
      if (wallet.coins < command.cost) { await context.reply(`Coin tidak cukup. Butuh ${command.cost} 🪙, saldo kamu ${wallet.coins} 🪙.`); return; }
    }
    if (parsed.args.length < command.minArgs || (command.maxArgs !== null && parsed.args.length > command.maxArgs)) {
      const usage = command.usage ? `${config.prefix}${command.usage}` : `${config.prefix}${command.name}`;
      await context.reply(`Format penggunaan tidak sesuai.\n\nUsage: ${usage}`); return;
    }
    let cooldownKey = null;
    if (command.cooldown > 0 && !context.isOwner) {
      cooldownKey = `${command.name}:${senderJid ?? chatId}`;
      const until = cooldowns.get(cooldownKey) ?? 0;
      if (until > Date.now()) { await context.reply(`Tunggu ${Math.ceil((until - Date.now()) / 1000)} detik sebelum memakai command ini lagi.`); return; }
      setBoundedCacheEntry(cooldowns, cooldownKey, Date.now() + command.cooldown, MAX_COOLDOWNS);
    }

    let slowReactionTimer = null;
    let slowReactionShown = false;
    let stopCommandTyping = null;
    let payment = null;
    let commandStartedAt = null;
    try {
      const isStickerFollowUp = command.name === 'sticker'
        && ['confirm', 'cancel'].includes(String(parsed.args[0] ?? '').trim().toLowerCase());
      if (command.limitCost > 0 && !isStickerFollowUp) {
        limitReceipt = economy.consumeLimit(senderJid, { pushName: message?.pushName ?? null });
        if (!limitReceipt.ok) {
          if (cooldownKey) cooldowns.delete(cooldownKey);
          await context.reply('⛔ Limit harian kamu sudah habis. Tunggu reset pukul 00.00 WIB atau beli tambahan Limit melalui .shop.');
          return;
        }
        // Persist the pending reservation before expensive work starts. If the
        // process is killed mid-job, startup recovery can now refund it.
        await economy.persist();
      }
      if (command.cost > 0 && !context.isOwner) {
        payment = economy.spendCoins(senderJid, command.cost, `command:${command.name}`);
        if (!payment.ok) {
          if (limitReceipt?.ok && economy.refundLimit(senderJid, limitReceipt)) await economy.persist();
          if (cooldownKey) cooldowns.delete(cooldownKey);
          await context.reply(`Coin tidak cukup. Butuh ${payment.required} 🪙, saldo kamu ${payment.balance} 🪙.`);
          return;
        }
      }
      repositories.commands.increment(command.name, senderJid);
      slowReactionTimer = setTimeout(async () => { slowReactionShown = true; await safeReact(context, '⏳'); }, slowCommandDelay);
      commandStartedAt = Date.now();
      logger.debug('Command execution started.', { pid: process.pid, chatId, messageId, command: command.name });
      stopCommandTyping = startTyping(commandSocket, chatId, { isSocketActive: () => socket === activeSocket });
      await command.execute(context);
      if (limitReceipt?.ok && !limitReceiptDelegated) {
        if (!economy.commitLimit(senderJid, limitReceipt)) throw new Error('Limit reservation could not be committed after command execution.');
        await economy.persist();
      }
      if (!context.hasEnqueuedMedia?.()) {
        await apiWatchdog?.resolveRuntimeErrors?.({ command: command.name });
      }
      const commandDurationMs = Date.now() - commandStartedAt;
      logger.success(`Bot = ${command.name} selesai`, { pid: process.pid, chatId, messageId, durationMs: commandDurationMs });
      if (command.name === 'tictactoe') {
        const game = getTicTacToe(chatId);
        if (game) scheduleTicTacToeTimeout(chatId, game.lastActionAt);
      }
      if (slowReactionShown) void safeReact(context, '✅');
      assistantResult.executed = true;
      assistantResult.status = 'ok';
      assistantResult.summary = 'Command .' + command.name + ' berhasil dijalankan melalui dispatcher asli SkyVerse.';

    } catch (error) {
      const code = errorCode(error);
      const friendly = userInputMessage(error);
      if (commandStartedAt !== null) {
        logger.error('Command execution failed.', {
          pid: process.pid, chatId, messageId, command: command.name,
          durationMs: Date.now() - commandStartedAt, code,
        });
      }
      if (payment?.ok) {
        try { economy.addCoins(senderJid, payment.spent, `refund:command:${command.name}`); } catch (refundError) { logger.error(`Error refund = ${refundError?.message ?? String(refundError)}`); }
      }
      if (limitReceipt?.ok && !limitReceiptDelegated) {
        try {
          if (economy.refundLimit(senderJid, limitReceipt)) await economy.persist();
        } catch (refundError) {
          logger.error(`Limit refund failed for ${command.name}: ${refundError?.message ?? String(refundError)}`);
        }
      }
      if (cooldownKey) cooldowns.delete(cooldownKey);
      if (!friendly && error?.code !== 'USER_INPUT') {
        await apiWatchdog?.recordRuntimeError?.({
          source: 'command-execution',
          command: command.name,
          code: error?.code ?? error?.name ?? code ?? 'COMMAND_EXECUTION_ERROR',
          summary: error?.message ?? String(error),
        });
      }
      reportError(logger, error, { context: 'command-execution', details: { command: command.name, code } });
      if (slowReactionShown) void safeReact(context, '❌');
      const safeError = friendly || formatCommandError(error);
      assistantResult.status = 'error';
      assistantResult.summary = safeError;
      // Deliver a deterministic fallback immediately. Gemini is supplemental and
      // must never hold a message worker or become a prerequisite for user feedback.
      try { await context.reply(safeError); }
      catch (replyError) {
        logger.error('Command fallback error reply failed.', {
          command: command.name, chatId, messageId,
          error: replyError?.message ?? String(replyError),
        });
      }
      if (!assistantDispatch) {
      void assistant.explainCommandError({
        commandName: command.name, safeMessage: safeError, chatId, senderJid,
        send: (text) => context.reply('🧠 *Penjelasan tambahan*\n' + text),
      }).catch((assistantError) => {
        logger.warn('Assistant error explanation failed.', { error: assistantError?.message ?? String(assistantError) });
      });
      }
    } finally {
      if (slowReactionTimer) clearTimeout(slowReactionTimer);
      stopCommandTyping?.();
    }
      })();
      return assistantResult;
    }
    const botIds = [socket.user?.id, socket.user?.lid, socket.user?.pn].filter(Boolean).map((jid) => String(jid).split(':')[0]);
    const quotedParticipant = String(quotedContext?.participant ?? '').split(':')[0];
    const mentionedBot = getMentionedJids(message).some((jid) => botIds.includes(String(jid).split(':')[0]));
    const replyToBot = Boolean(quotedContext?.stanzaId && botIds.includes(quotedParticipant));
    if (plainText && !plainText.startsWith(config.prefix)) {
      // Assistant calls are deliberately detached from the per-chat message queue.
      // A slow Gemini response must not block commands or later messages in this chat.
      const originalContext = {
        registry,
        message,
        socket,
        sock: socket,
        isSocketActive: () => socket === activeSocket,
        chatId,
        senderJid,
        senderPhoneJid,
        isGroup: isGroupChat,
        isOwner: identity.isOwner(senderPhoneJid || senderJid),
        prefix: config.prefix,
        messageType: currentMediaType,
        quoted: quotedMessage ? {
          type: quotedMediaType,
          text: getQuotedMessageText(message).slice(0, 350),
        } : null,
        getIsAdmin: async () => {
          if (!isGroupChat || !senderJid) return false;
          try {
            const metadata = await getCachedGroupMetadata(socket, chatId);
            return isGroupAdminParticipant(metadata?.participants, senderJid, senderPhoneJid);
          } catch {
            return false;
          }
        },
        dispatchCommand: async ({ command, rawArgs, flags, onMessageSent }) => {
          if (!flags?.isAssistantDispatch || flags?.aiDepth !== 1 || !command?.name) {
            return {
              executed: false,
              status: 'blocked',
              summary: 'Assistant dispatch tidak memiliki flag eksekusi yang valid.',
            };
          }
          const preservedRawArgs = String(rawArgs ?? '').replace(/\r\n?/g, '\n');
          const rawCommand = config.prefix + command.name + (preservedRawArgs ? ' ' + preservedRawArgs : '');
          const assistantParsed = Object.freeze({
            raw: rawCommand,
            rawText: rawCommand,
            rawArgs: preservedRawArgs,
            name: command.name,
            args: preservedRawArgs.trim() ? preservedRawArgs.trim().split(/\s+/) : [],
            argumentText: preservedRawArgs,
            quotedText: getQuotedMessageText(message),
          });
          return runCommand(assistantParsed, { assistantDispatch: true, onMessageSent });
        },
      };
      void assistant.handleIncoming({
        text: plainText, chatId, senderJid, mentionedBot, replyToBot, originalContext,
        send: (text) => socket.sendMessage(chatId, { text }, { quoted: message }),
      }).catch((error) => {
        logger.warn('SkyVerse Assistant handler failed.', { error: error?.message ?? String(error) });
      });
    }
    const quotedStanzaId = quotedContext?.stanzaId ?? null;
    const inviteReply = quotedStanzaId && isGroupChat
      && isTicTacToeInviteReply(chatId, senderJid, quotedStanzaId);
    if (inviteReply) return withTyping(socket, chatId, async () => {
      const response = plainText.trim().toUpperCase();
      if (!['TERIMA', 'ACCEPT', 'YA', 'TOLAK', 'REJECT', 'TIDAK'].includes(response)) {
        await socket.sendMessage(chatId, { text: 'Balas undangan dengan TERIMA atau TOLAK.' }, { quoted: message });
        return;
      }
      const result = respondTicTacToeChallenge(chatId, senderJid, quotedStanzaId, ['TERIMA', 'ACCEPT', 'YA'].includes(response));
      if (!result.ok) {
        await socket.sendMessage(chatId, { text: 'Undangan Tic-Tac-Toe sudah kedaluwarsa atau tidak aktif.' }, { quoted: message });
        return;
      }
      if (!result.accepted) {
        await socket.sendMessage(chatId, {
          text: '❎ ' + resolveDisplayLabel(repositories, result.challenge.player2) + ' menolak undangan Tic-Tac-Toe. Game dibatalkan.',
          mentions: [result.challenge.player1, result.challenge.player2],
        }, { quoted: message });
        return;
      }
      const game = result.game;
      const sent = await socket.sendMessage(chatId, {
        text: [
          '🎮 *TIC-TAC-TOE DIMULAI!*',
          `❌ ${resolveDisplayLabel(repositories, game.player1)}`,
          `⭕ ${resolveDisplayLabel(repositories, game.player2)}`,
          '',
          renderBoard(game.board),
          '',
          `Giliran: ${resolveDisplayLabel(repositories, game.player1)}`,
          'Pilih kotak dengan membalas pesan ini memakai angka 1–9.',
          '⏳ Jika tidak ada langkah selama 5 menit, sesi otomatis dihentikan.',
        ].join('\n'),
        mentions: [game.player1, game.player2],
      }, { quoted: message });
      if (!sent?.key?.id) {
        const { stopTicTacToe } = await import('../games/tictactoe.js');
        stopTicTacToe(chatId);
        await socket.sendMessage(chatId, { text: 'Game gagal dimulai karena pesan papan tidak mendapatkan ID.' });
        return;
      }
      updateTicTacToeMessage(chatId, sent.key.id);
      scheduleTicTacToeTimeout(chatId, game.lastActionAt);
      return;
    });
    const gameSessionReply = quotedStanzaId && plainText.trim() && !plainText.startsWith(config.prefix)
      ? isGameSessionReply(repositories, chatId, quotedStanzaId)
      : false;
    if (gameSessionReply) {
      await withTyping(socket, chatId, () => handleGameSessionReply({ repositories, economy, socket, chatId, message, senderJid, stanzaId: quotedStanzaId, answer: plainText }));
      return;
    }
    const mathQuizReply = isGroupChat && quotedStanzaId
      ? isMathQuizReply(senderJid, { chatId, stanzaId: quotedStanzaId })
      : false;
    if (mathQuizReply && /^-?\d+$/.test(plainText)) return withTyping(socket, chatId, async () => {
      const result = answerMathQuiz(senderJid, plainText, { chatId });
      if (result.ok && result.result === 'win') {
        const reward = economy.gameReward();
        const credit = economy.addCoinsOnce(senderJid, reward, 'game:mathquiz:win', 'game:mathquiz:' + chatId + ':' + quotedStanzaId + ':' + messageId, { pushName: message?.pushName ?? null });
        if (credit.ok) await economy.persist();
        await socket.sendMessage(chatId, { text: credit.ok
          ? `✅ Jawaban benar! +${reward} 🪙 Coin`
          : '✅ Jawaban benar! Saldo Coin sudah mencapai batas aman, reward tidak ditambahkan.' }, { quoted: message });
      } else if (result.ok) {
        await socket.sendMessage(chatId, { text: `Belum tepat. Jawaban yang benar: ${result.answer}. Coba lagi nanti!` }, { quoted: message });
      } else {
        await socket.sendMessage(chatId, { text: 'Sesi Math Quiz sudah berakhir. Mulai lagi dengan .mathquiz.' }, { quoted: message });
      }
      return;
    });
    const activeGame = quotedStanzaId ? isBombReply(senderJid, { chatId, stanzaId: quotedStanzaId }) : false;
    const tttReply = isGroupChat && quotedStanzaId
      ? isTicTacToeReply(senderJid, { chatId, stanzaId: quotedStanzaId })
      : false;
    if (tttReply && /^\d+$/.test(plainText)) return withTyping(socket, chatId, async () => {
      const result = playTicTacToe(chatId, senderJid, plainText);
      if (!result.ok) {
        const text = result.reason === 'occupied'
          ? 'Kotak itu sudah terisi. Pilih kotak lain.'
          : result.reason === 'not_your_turn'
            ? 'Belum giliran kamu. Tunggu pemain berikutnya.'
            : result.reason === 'invalid'
              ? 'Pilih kotak 1 sampai 9.'
              : 'Game Tic-Tac-Toe sudah tidak aktif.';
        await socket.sendMessage(chatId, { text }, { quoted: message });
        return;
      }
      let finalResult = result;
      let aiMove = null;
      if (!result.result && result.game.player2Bot && result.game.turn === result.game.player2) {
        const aiResult = playTicTacToeAI(chatId);
        if (aiResult.ok) {
          finalResult = aiResult;
          aiMove = aiResult.aiMove;
        }
      }
      const board = renderBoard(finalResult.board);
      const winnerJid = finalResult.result === 'X' ? finalResult.game.player1 : finalResult.result === 'O' ? finalResult.game.player2 : null;
      const status = finalResult.result === 'draw'
        ? '🤝 Permainan seri!'
        : winnerJid
          ? (winnerJid === finalResult.game.player2 && finalResult.game.player2Bot
            ? '🤖 SkyVerse AI memenangkan permainan!'
            : `🏆 Pemenang: ${resolveDisplayLabel(repositories, winnerJid)}`)
          : finalResult.game.turn === finalResult.game.player2 && finalResult.game.player2Bot
            ? 'Giliran SkyVerse AI'
            : `Giliran: ${resolveDisplayLabel(repositories, finalResult.game.turn)}`;
      const humanWinner = winnerJid && !(finalResult.game.player2Bot && winnerJid === finalResult.game.player2);
      let coinReward = 0;
      let coinCredit = null;
      if (humanWinner) {
        coinReward = economy.gameReward();
        coinCredit = economy.addCoinsOnce(winnerJid, coinReward, 'game:tictactoe:win', 'game:tictactoe:' + chatId + ':' + finalResult.game.startedAt + ':' + winnerJid);
        if (coinCredit.ok) await economy.persist();
      }
      const text = [
        '🎮 *TIC-TAC-TOE*',
        finalResult.game.player2Bot ? '🤖 Mode: Lawan Bot (Normal–Hard)' : '',
        '',
        board,
        aiMove ? `🤖 SkyVerse memilih kotak ${aiMove}.` : '',
        '',
        status,
        humanWinner ? (coinCredit?.ok ? `🏆 Reward pemenang: +${coinReward} 🪙 Coin` : 'Reward Coin tidak dapat ditambahkan karena saldo mencapai batas aman.') : '',
        ...(finalResult.result ? [] : ['', 'Pilih kotak: reply pesan ini dengan angka 1–9.']),
      ].filter(Boolean).join('\n');
      if (!finalResult.result) scheduleTicTacToeTimeout(chatId, finalResult.game.lastActionAt);
      else {
        const timer = ticTacToeTimers.get(chatId);
        if (timer) clearTimeout(timer);
        ticTacToeTimers.delete(chatId);
      }
      const sent = await socket.sendMessage(chatId, {
        text,
        mentions: [winnerJid, finalResult.game.turn]
          .filter((jid) => jid && !(finalResult.game.player2Bot && jid === finalResult.game.player2)),
      }, { quoted: message });
      if (!finalResult.result) updateTicTacToeMessage(chatId, sent?.key?.id ?? null);
      return;
    });

    if (!plainText.startsWith(config.prefix) && quotedStanzaId && /^\d+$/.test(plainText) && activeGame) return withTyping(socket, chatId, async () => {
      const result = guessBomb(senderJid, plainText);
      if (!result.ok) {
        const text = result.reason === 'already_opened' ? 'Angka itu sudah dibuka! Pilih angka lain.' : 'Pilih angka 1 sampai 9.';
        await socket.sendMessage(chatId, { text }, { quoted: message });
        return;
      }
      if (result.result === 'safe') {
        const sent = await socket.sendMessage(chatId, { text: [String(result.selected) + '\uFE0F → ✅', '', 'Pilih angka berikutnya!', '', result.board, '', 'Ketikkan angka dan Reply pesan ini.'].join('\n') }, { quoted: message });
        updateBombMessage(senderJid, sent?.key?.id ?? null);
      } else if (result.result === 'win') {
        const reward = economy.gameReward();
        const credit = economy.addCoinsOnce(senderJid, reward, 'game:bomb:win', 'game:bomb:' + chatId + ':' + quotedStanzaId + ':' + messageId, { pushName: message?.pushName ?? null });
        if (credit.ok) await economy.persist();
        await socket.sendMessage(chatId, { text: [String(result.selected) + '\uFE0F → ✅', '🏆 *BOMB GAME MENANG!*', credit.ok ? '+' + reward + ' 🪙 Coin' : 'Saldo Coin mencapai batas aman; reward tidak ditambahkan.'].join('\n') }, { quoted: message });
      } else {
        await socket.sendMessage(chatId, { text: [String(result.selected) + '\uFE0F → 💣', '', 'BOOM!! 💥💥', 'Game selesai!', 'Kali ini belum beruntung. Tidak ada Coin yang diberikan.'].join('\n') }, { quoted: message });
      }
      return;
    });

    const parsed = parseIncomingMessage(message, config.prefix);
    if (!parsed) return;
    await runCommand(parsed);
  }

  function identityAliases(jid) {
    const aliases = new Set();
    const pending = [jid];
    while (pending.length && aliases.size < 12) {
      const raw = pending.pop();
      const normalized = normalizeIdentityJid(raw);
      if (!normalized || aliases.has(normalized)) continue;
      aliases.add(normalized);
      const mapping = repositories.users.getIdentityMapping?.(normalized);
      const mapped = lidToPn.get(normalized) ?? mapping?.pn_jid ?? mapping?.lid ?? null;
      if (mapped) pending.push(mapped);
      if (normalized.endsWith('@s.whatsapp.net')) {
        const number = normalized.split('@')[0];
        const account = repositories.users.findByNumber?.(number);
        const mappedLid = repositories.users.getLidByPhoneJid?.(normalized);
        if (account?.jid && !aliases.has(account.jid)) pending.push(account.jid);
        if (mappedLid && !aliases.has(mappedLid)) pending.push(mappedLid);
      }
    }
    return aliases;
  }

  function identitiesMatch(left, right) {
    const a = identityAliases(left);
    const b = identityAliases(right);
    return [...a].some((alias) => b.has(alias));
  }

  async function handleDeletedMessages(socket, events) {
    for (const event of events ?? []) {
      const key = event?.key ?? event;
      const revokerKey = event?.revokerKey ?? null;
      const jid = key?.remoteJid;
      const id = key?.id;
      if (!jid?.endsWith('@g.us') || !id) continue;
      const dedupKey = `${jid}:${id}`;
      if (handledDeletes.has(dedupKey)) continue;
      if (isBotInitiatedDelete(jid, id)) {
        handledDeletes.set(dedupKey, Date.now() + 120_000);
        removeCachedGroupMessage(jid, id);
        continue;
      }
      const settings = antidelete.get(jid);
      if (!settings.enabled) continue;
      const cached = resolveGroupMessage(key);
      if (!cached) continue;
      if (!revokerKey) continue;
      const revoker = revokerKey.participant ?? revokerKey.participantAlt
        ?? (revokerKey.fromMe ? socket.user?.id ?? socket.user?.pn ?? null : null);
      if (!revoker) continue;
      const botAliases = new Set([
        ...identityAliases(socket.user?.id), ...identityAliases(socket.user?.pn), ...identityAliases(socket.user?.lid),
      ]);
      const revokerAliases = identityAliases(revoker);
      if (revokerKey.fromMe || [...revokerAliases].some((alias) => botAliases.has(alias))) {
        handledDeletes.set(dedupKey, Date.now() + 120_000);
        removeCachedGroupMessage(jid, id);
        continue;
      }
      let metadata;
      try { metadata = await getCachedGroupMetadata(socket, jid); }
      catch (error) {
        logger.warn('Anti-delete skipped because revoker permissions could not be verified.', { chatId: jid, messageId: id, error: error?.message ?? String(error) });
        continue;
      }
      if (isGroupAdminParticipant(metadata?.participants, ...revokerAliases)) {
        handledDeletes.set(dedupKey, Date.now() + 120_000);
        removeCachedGroupMessage(jid, id);
        continue;
      }
      const originalSender = cached.senderJid ?? cached.message?.key?.participant ?? null;
      if (!originalSender || !identitiesMatch(revoker, originalSender)) {
        handledDeletes.set(dedupKey, Date.now() + 120_000);
        removeCachedGroupMessage(jid, id);
        continue;
      }
      handledDeletes.set(dedupKey, Date.now() + 120_000);
      const destination = settings.destination || jid;
      const sender = cached.senderJid ?? originalSender;
      const senderTag = sender && sender.includes('@') ? resolveDisplayLabel(repositories, sender) : 'anggota grup';
      const eventTime = new Intl.DateTimeFormat('id-ID', {
        timeZone: 'Asia/Jakarta',
        dateStyle: 'medium',
        timeStyle: 'short',
      }).format(new Date(cached.createdAt ?? Date.now())) + ' WIB';
      const info = [
        '🛡️ *SKYVERSE ANTI-DELETE*',
        `Pesan dari ${senderTag} telah dihapus untuk semua orang.`,
        cached.mediaOmitted
          ? 'Salinan media tidak disimpan karena melewati batas ukuran cache. Informasi teks/caption yang tersedia mungkin masih dapat ditampilkan.'
          : cached.isViewOnce
            ? 'Pesan sekali lihat terdeteksi. SkyVerse hanya akan mencoba memulihkannya dalam format sekali lihat.'
            : 'SkyVerse mencoba memulihkan pesan dengan mempertahankan jenis dan format aslinya.',
        `Waktu pesan: ${eventTime}`,
      ].join('\n');
      try {
        await socket.sendMessage(destination, { text: info });
        if (cached.mediaOmitted) {
          const fallbackText = getMessageText(cached.message)
            || unwrapMessageContent(cached.message)?.imageMessage?.caption
            || unwrapMessageContent(cached.message)?.videoMessage?.caption
            || unwrapMessageContent(cached.message)?.documentMessage?.caption
            || '';
          if (fallbackText) await socket.sendMessage(destination, { text: String(fallbackText) });
        } else {
          const resendResult = await resendCachedWhatsAppMessage({
            socket,
            destination,
            cached,
            logger,
          });
          if (!resendResult.sent && resendResult.reason) {
            await socket.sendMessage(destination, { text: `⚠️ ${resendResult.reason}` });
          } else if (resendResult.summary && resendResult.reason) {
            await socket.sendMessage(destination, { text: `ℹ️ ${resendResult.reason}` });
          }
        }
      } catch (error) {
        logger.error(`Error anti-delete = ${error?.message ?? String(error)}`);
        try {
          await socket.sendMessage(destination, {
            text: cached.isViewOnce
              ? '⚠️ Pesan sekali lihat gagal dipulihkan dalam format sekali lihat. Media tidak dikirim ulang sebagai file permanen.'
              : '⚠️ Pesan terhapus terdeteksi, tetapi salinannya gagal dipulihkan. Media mungkin sudah tidak tersedia atau melewati batas ukuran.',
          });
        } catch {}
      }
      removeCachedGroupMessage(jid, id);
    }
  }

  async function handleParticipantsUpdate(socket, event) {
    if (!event?.id?.endsWith('@g.us') || !Array.isArray(event.participants) || !event.participants.length) return;
    // Invalidate for every participant change, including admin promotion/demotion,
    // even when welcome/goodbye messages are disabled.
    invalidateGroupMetadata(event.id);
    const action = event.action;
    if (action !== 'add' && action !== 'remove') return;
    const isWelcome = action === 'add';
    const settingKey = isWelcome ? 'group.welcome' : 'group.left';
    const raw = repositories.settings.get('group', event.id, settingKey, null);
    let settings = null; try { settings = raw ? JSON.parse(raw) : null; } catch {}
    if (!settings?.enabled) return;
    const metadata = await getCachedGroupMetadata(socket, event.id).catch(() => null);
    const subject = metadata?.subject ?? 'Group';
    const memberCount = metadata?.participants?.length ?? 0;
    for (const participant of event.participants) {
      const jid = participant?.id ?? participant;
      if (!jid) continue;
      const user = repositories.users.get(jid);
      const displayName = resolveDisplayLabel(repositories, jid, { pushName: user?.push_name ?? null, participant });
      const phoneJid = participant?.pn ?? repositories.users.getIdentityMapping?.(jid)?.pn_jid ?? null;
      const mention = formatWhatsAppMention(phoneJid) ?? displayName;
      const template = settings.text || (isWelcome ? 'Selamat datang di *{group}*, @tag!' : 'Sampai jumpa dari *{group}*, @tag!');
      const text = template
        .replaceAll('{group}', subject)
        .replaceAll('{member_count}', String(memberCount))
        .replaceAll('{username}', displayName)
        .replaceAll('{user}', mention)
        .replaceAll('@tag', mention);
      try {
        let image;
        try {
          const avatarUrl = await socket.profilePictureUrl(jid, 'image').catch(() => null);
          image = await renderGroupGreetingCard({
            kind: isWelcome ? 'welcome' : 'goodbye',
            groupName: subject,
            memberName: displayName,
            memberCount,
            avatarUrl,
          });
        } catch (error) {
          logger.warn(`Greeting card render failed = ${error?.message ?? String(error)}`);
        }
        const payload = image
          ? { image, mimetype: 'image/png', caption: text, mentions: [jid] }
          : { text, mentions: [jid] };
        await socket.sendMessage(event.id, payload);
      } catch (error) {
        logger.error(`Error ${isWelcome ? 'welcome' : 'goodbye'} = ${error?.message ?? String(error)}`);
      }
    }
  }

  function attach(socket) {
    if (engineStopped) {
      logger.warn('WhatsApp socket listener attachment skipped: message engine is stopping.');
      return;
    }
    if (!socket || attachedSockets.has(socket)) {
      if (socket) logger.warn('WhatsApp socket listener attachment skipped: socket already attached.');
      return;
    }
    attachedSockets.add(socket);
    if (activeSocket && activeSocket !== socket) resetTyping(activeSocket);
    activeSocket = socket;
    if (premiumTimer) clearInterval(premiumTimer);
    if (primaryRuntime && premium?.processNotifications) {
      trackBackgroundTask(() => premium.processNotifications(socket), 'premium-expiry-monitor');
      premiumTimer = setInterval(() => {
        if (socket !== activeSocket || engineStopped) return;
        trackBackgroundTask(() => premium.processNotifications(socket), 'premium-expiry-monitor');
      }, 60_000);
      premiumTimer.unref?.();
    }
    if (primaryRuntime) {
      for (const reminder of reminders.getPending()) scheduleReminder(reminder.id);
      for (const pending of attendance.getPendingSessions()) {
        trackBackgroundTask(() => closeAttendance(pending.id, true), 'attendance-recovery');
      }
    }

    socket.ev.on('lid-mapping.update', (mapping) => {
      if (socket !== activeSocket) return;
      try {
        const lid = mapping?.lid;
        const pn = mapping?.pn;
        if (!lid || !pn || !String(lid).endsWith('@lid') || !String(pn).endsWith('@s.whatsapp.net')) return;
        setBoundedCacheEntry(lidToPn, lid, pn, MAX_LID_MAPPINGS);
        repositories.users.upsertIdentityMapping?.({ lid, pnJid: pn });
        const existing = repositories.users.get(lid);
        if (existing) repositories.users.upsert({ jid: lid, phoneJid: pn, pushName: existing.push_name, isBot: Boolean(existing.is_bot) });
      } catch (error) {
        logger.error('LID mapping update failed = ' + (error?.message ?? String(error)));
      }
    });

    socket.ev.on('messages.upsert', ({ messages, type } = {}) => {
      if (socket !== activeSocket || (type && type !== 'notify')) return;
      for (const message of messages ?? []) {
        const incomingChatId = message?.key?.remoteJid;
        const incomingMessageId = message?.key?.id;
        if (incomingChatId && incomingMessageId && !ingressSeen.claim(createIngressDeduplicationKey({
          primaryRuntime,
          instanceNumber,
          chatId: incomingChatId,
          messageId: incomingMessageId,
          participantId: message.key?.participant ?? message.key?.participantAlt ?? null,
          messageTimestamp: message.messageTimestamp ?? null,
        }))) {
          logger.debug('Duplicate WhatsApp message delivery ignored at ingress.', {
            chatId: incomingChatId,
            messageId: incomingMessageId,
            participantId: message.key?.participant ?? message.key?.participantAlt ?? null,
            messageTimestamp: message.messageTimestamp?.toString?.() ?? message.messageTimestamp ?? null,
            pid: process.pid,
          });
          continue;
        }
        if (message?.message?.pollUpdateMessage) {
          trackBackgroundTask(() => handleAttendancePollUpdate(socket, message), 'attendance-vote');
        }
        socket.skyverseCacheMessage?.(message);
        // Cache group messages synchronously on receipt, before command queue work.
        // This closes the race where a fast revoke arrives before handleMessage runs.
        if (message?.key?.remoteJid?.endsWith('@g.us')) rememberGroupMessage(message);
        enqueueMessage(socket, message);
      }
    });

    socket.ev.on('messages.delete', (event) => {
      if (socket !== activeSocket) return;
      trackBackgroundTask(async () => {
        try { await handleDeletedMessages(socket, Array.isArray(event?.keys) ? event.keys : []); }
        catch (error) { logger.error('Error anti-delete = ' + (error?.message ?? String(error))); }
      }, 'anti-delete');
    });

    socket.ev.on('group-participants.update', (event) => {
      if (socket !== activeSocket) return;
      trackBackgroundTask(async () => {
        try { await handleParticipantsUpdate(socket, event); }
        catch (error) { logger.error('Error group participants = ' + (error?.message ?? String(error))); }
      }, 'group-participants-update');
    });

    socket.ev.on('messages.update', (updates = []) => {
      if (socket !== activeSocket) return;
      trackBackgroundTask(async () => {
      try {
        const keys = [];
        for (const item of updates) {
          const update = item?.update ?? {};
          const isRevoke = update.messageStubType === proto.WebMessageInfo.StubType.REVOKE || update.messageStubType === 'REVOKE';
          const protocol = update.message?.protocolMessage;
          const isProtocolRevoke = protocol?.key
            && (protocol.type === proto.Message.ProtocolMessage.Type.REVOKE || protocol.type === 0 || protocol.type === 'REVOKE');
          if (isRevoke && item?.key?.id) keys.push({ key: protocol?.key ?? item.key, revokerKey: item.key });
          else if (isProtocolRevoke) keys.push({ key: protocol.key, revokerKey: item.key });
          const edited = protocol?.editedMessage?.message ?? update?.message?.editedMessage?.message ?? update?.editedMessage?.message;
          if (edited && protocol?.key?.remoteJid?.endsWith('@g.us') && protocol?.key?.id) {
            const cache = groupMessages.get(protocol.key.remoteJid);
            const existing = cache?.get(protocol.key.id);
            if (existing) {
              const updated = { ...existing.message, message: edited };
              cache.delete(protocol.key.id);
              groupMessageCacheBytes = Math.max(0, groupMessageCacheBytes - (existing.bytes ?? 0));
              rememberedGroupMessages.delete(updated);
              rememberGroupMessage(updated);
              socket.skyverseCacheMessage?.({ key: protocol.key, message: edited });
            }
          }

          if (Array.isArray(update.pollUpdates) && item?.key?.remoteJid?.endsWith('@g.us') && item?.key?.id) {
            const session = attendance.getByPollMessage(item.key.remoteJid, item.key.id);
            if (!session || session.status !== 'active' || session.ends_at <= Date.now()) continue;
            const pollMessage = await socket.skyverseGetMessage?.(item.key);
            if (!pollMessage) {
              logger.warn('Attendance poll message unavailable for vote aggregation.', { sessionId: session.id });
              continue;
            }
            const aggregate = getAggregateVotesInPollMessage({ message: pollMessage, pollUpdates: update.pollUpdates }, socket.user?.id);
            const votes = [];
            for (const option of aggregate) {
              if (!['Hadir', 'Izin', 'Sakit', 'Alpha'].includes(option.name.trim())) continue;
              for (const voter of option.voters ?? []) votes.push({ userJid: voter, status: option.name.trim() });
            }
            attendance.updateVotes(session.id, votes);
            await refreshAttendanceReport(socket, attendance.getSession(session.id)).catch((error) => {
              logger.warn('Attendance live report could not be edited.', { sessionId: session.id, error: error?.message ?? String(error) });
            });
          }
        }
        if (keys.length) await handleDeletedMessages(socket, keys);
      } catch (error) { logger.error('Error processing message updates = ' + (error?.message ?? String(error))); }
      }, 'message-updates');
    });
    socket.ev.on('messages.reaction', () => {});
    socket.ev.on('message-receipt.update', () => {});
    socket.ev.on('presence.update', () => {});
    socket.ev.on('groups.upsert', () => {});
    socket.ev.on('groups.update', (updates = []) => {
      if (socket !== activeSocket) return;
      for (const update of updates) invalidateGroupMetadata(update?.id);
    });

    socket.ev.on('connection.update', async ({ connection } = {}) => {
      if (socket !== activeSocket) return;
      if (connection === 'close') {
        activeSocket = null;
        if (premiumTimer) clearInterval(premiumTimer);
        premiumTimer = null;
        return;
      }
      if (connection === 'open' && config.autoOnline) {
        try { await socket.sendPresenceUpdate('available'); }
        catch (error) { logger.debug('Presence update failed', { error: error?.message ?? String(error) }); }
      }
    });
  }

  function stop({ drainMedia = primaryRuntime } = {}) {
    if (stopPromise) return stopPromise;
    engineStopped = true;
    resetTyping(activeSocket);
    activeSocket = null;
    if (premiumTimer) clearInterval(premiumTimer);
    premiumTimer = null;
    for (const timer of attendanceTimers.values()) clearTimeout(timer);
    for (const timer of reminderTimers.values()) clearTimeout(timer);
    for (const timer of ticTacToeTimers.values()) clearTimeout(timer);
    attendanceTimers.clear();
    reminderTimers.clear();
    ticTacToeTimers.clear();

    stopPromise = (async () => {
      // No new socket events can enter after activeSocket is cleared. Finish
      // accepted message work and tracked DB-backed event/timer callbacks first.
      await messageQueue.stop();
      await drainBackgroundTasks();
      // The global media queue is shared by the primary and JadiBot engines.
      // Only the primary engine drains/closes it, after child engines have stopped.
      if (drainMedia) await stopMediaJobQueue();
    })();
    return stopPromise;
  }

  return Object.freeze({ attach, stop, handleMessage, getRuntimeStats });
}