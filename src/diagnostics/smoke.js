import nodeAssert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { createCommandRegistry } from '../commands/registry.js';
import { getDirectMediaContent } from '../commands/sticker-media/saudio.js';
import { getAudioStickerParts, getQuotedMessageKey, isValidOpusStickerAudio, sendWatermarkedSoundSticker } from '../commands/sticker/stickerwatermark.js';
import { formatSafeAuthPath, resolveSafeAuthPath } from '../platform/whatsapp/auth.js';
import { isLikelyProviderMediaBuffer, downloadMediaSource, replyWithProviderMedia } from '../services/providers/media-response.js';
import { extractInviteCode } from '../services/newsletter.js';
import { findGroupParticipant, participantMatchesAny, getGroupTarget } from '../services/group-target.js';
import { resolveGroupTargetJids } from '../services/group.js';
import { classifyDownloaderMedia, fetchPublicMedia, isPrivateAddress, createPinnedLookup, uniqueDownloaderMediaItems } from '../services/providers/downloader-response.js';
import { getIncomingChatKind, isSupportedIncomingChat, shouldQueueIncomingMessage, isMessageQueueAtCapacity } from '../message/engine.js';
import { createMessageContext, resolveSenderJid, resolveSenderPhoneJid, isGroupAdminParticipant, canSendSoundStickerToChat } from '../message/context.js';
import { loadConfig } from '../config/env.js';
import { createProviderManager } from '../services/providers/manager.js';
import { createCapabilityEngine } from '../services/capabilities.js';
import { createMakerProvider } from '../services/providers/makers.js';
import { normalizeYouTubeUrl, normalizeDouyinResponse } from '../services/providers/public-downloader.js';
import { getMenuCategoryLabel, resolveMenuCategory } from '../core/menu-categories.js';
import * as media from '../services/media/index.js';
import { soundStickerProfiles, soundStickerAudioSettings, encodeSoundStickerWebp, MAX_SOUND_STICKER_AUDIO_BYTES } from '../services/media/ffmpeg.js';
import { injectStickerExif, DEFAULT_STICKER_PACK_NAME, DEFAULT_STICKER_PACK_AUTHOR } from '../services/media/sticker-exif.js';
import { downloadResolvedMedia, resolveMediaTarget } from '../services/media/resolver.js';
import { startBombGame, getBombGame, guessBomb, stopBombGame, getBombSessionStats } from '../games/bomb.js';
import { startMathQuiz, getMathQuiz, answerMathQuiz, stopMathQuiz, formatMathQuestion, updateMathQuizMessage, isMathQuizReply, getMathQuizSessionStats } from '../games/mathquiz.js';
import {
  startTicTacToe, getTicTacToe, playTicTacToe, surrenderTicTacToe, renderBoard,
  createTicTacToeChallenge, setTicTacToeInviteMessage, respondTicTacToeChallenge,
  expireTicTacToeChallenge, expireTicTacToe, getTicTacToeSessionStats, TICTACTOE_CHALLENGE_TIMEOUT_MS,
  TICTACTOE_TURN_TIMEOUT_MS,
} from '../games/tictactoe.js';
import { renderTicTacToe } from '../platform/whatsapp/tictactoe-canvas.js';
import { getAttpRenderStats, renderAttpFrames } from '../platform/whatsapp/attp-canvas.js';
import { economyDefaults, EconomyManager } from '../economy/manager.js';
import { getEconomyDay } from '../economy/config.js';
import { normalizePhoneNumber, createIdentity } from '../security/identity.js';
import { createRichMessage, htmlToText, sendRichMessage, encodeRichResponseMessage } from '../platform/whatsapp/rich.js';
import { normalizeMessageContent, proto } from '@whiskeysockets/baileys';
import { setBoundedCacheEntry } from '../utils/bounded-cache.js';
import { suggestNameMatches } from '../utils/similarity.js';
import { createDatabase } from '../database/database.js';
import { createRepositories } from '../database/repositories.js';
import { createAfkService } from '../services/afk.js';
import { createGroupWarningService } from '../services/group-warnings.js';
import { readBoundedResponseBody } from '../games/providers.js';
import { migrateEconomySchema } from '../economy/schema.js';
import { migrateGameSchema } from '../games/schema.js';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { getReconnectDelay } from '../platform/whatsapp/retry.js';
import { createProviderHttpClient } from '../services/providers/http.js';
import { isPairingCodeEnabled, isPairingModeRequested, normalizePairingNumber } from '../platform/whatsapp/connection.js';
import { resolveTimeZone, formatZonedTime } from '../commands/tools/time.js';
import { parseReminderDelay } from '../commands/tools/remind.js';
import { convertUnit } from '../commands/tools/konversi.js';
import { encodeBase64, decodeBase64 } from '../commands/tools/base64.js';
import { validateQrImage } from '../commands/tools/readqr.js';
import { validatePublicUrl } from '../commands/tools/shortlink.js';
import { validateTranslationText } from '../commands/tools/translate.js';
import { formatWeatherNumber } from '../commands/tools/weather.js';
import { migrateReminderSchema, createReminderService, getReminderDeliveryTarget } from '../services/reminders.js';
import { createGroupModerationService } from '../services/group-moderation.js';
import { markBotInitiatedDelete, clearBotInitiatedDelete, isBotInitiatedDelete } from '../utils/bot-delete-tracker.js';

for (let index = 0; index < 5_100; index += 1) {
  markBotInitiatedDelete('120363000000000000@g.us', 'bounded-delete-' + index);
}
assert(!isBotInitiatedDelete('120363000000000000@g.us', 'bounded-delete-0'), 'Bot-delete suppression must evict the oldest entry at capacity.');
assert(isBotInitiatedDelete('120363000000000000@g.us', 'bounded-delete-5099'), 'Bot-delete suppression must retain the newest entry.');
clearBotInitiatedDelete('120363000000000000@g.us', 'bounded-delete-5099');
assert(!isBotInitiatedDelete('120363000000000000@g.us', 'bounded-delete-5099'), 'Bot-delete suppression must support explicit cleanup.');

const bombStatsBefore = getBombSessionStats().activeSessions;
assert(startBombGame('resource-bomb-old', { now: 100 }), 'Bomb game should accept a session below capacity.');
assert(getBombSessionStats().activeSessions === bombStatsBefore + 1, 'Bomb session should be tracked.');
assert(startBombGame('resource-bomb-new', { now: 100 + 15 * 60 * 1000 + 1 }), 'Bomb game should accept a new session after pruning expired sessions.');
assert(getBombSessionStats().activeSessions === bombStatsBefore + 1, 'Expired Bomb sessions must be pruned before a new session is stored.');
stopBombGame('resource-bomb-old');
stopBombGame('resource-bomb-new');

const mathStatsBefore = getMathQuizSessionStats().activeSessions;
assert(startMathQuiz('resource-math-old', { now: 100 }), 'Math Quiz should accept a session below capacity.');
assert(startMathQuiz('resource-math-new', { now: 100 + 5 * 60 * 1000 + 1 }), 'Math Quiz should accept a new session after pruning expired sessions.');
assert(getMathQuizSessionStats().activeSessions === mathStatsBefore + 1, 'Expired Math Quiz sessions must be pruned before a new session is stored.');
stopMathQuiz('resource-math-old');
stopMathQuiz('resource-math-new');

const tttStatsBefore = getTicTacToeSessionStats().activeChallenges;
assert(createTicTacToeChallenge('resource-ttt-old@g.us', { player1: 'resource-p1@s.whatsapp.net', player2: 'resource-p2@s.whatsapp.net', now: 100 }), 'Tic-Tac-Toe should accept a challenge below capacity.');
assert(createTicTacToeChallenge('resource-ttt-new@g.us', { player1: 'resource-p3@s.whatsapp.net', player2: 'resource-p4@s.whatsapp.net', now: 100 + TICTACTOE_CHALLENGE_TIMEOUT_MS + 1 }), 'Tic-Tac-Toe should accept a new challenge after pruning expired challenges.');
assert(getTicTacToeSessionStats().activeChallenges === tttStatsBefore + 1, 'Expired Tic-Tac-Toe challenges must be pruned on new activity.');
expireTicTacToeChallenge('resource-ttt-new@g.us', undefined, Number.MAX_SAFE_INTEGER);

const saturatedReminderDb = {
  transaction: (callback) => callback(),
  get: (sql) => sql.includes('user_jid') ? { total: 0 } : { total: 5_000 },
  exec: () => {},
};
const saturatedReminderService = createReminderService(saturatedReminderDb);
let reminderCapacityRejected = false;
try {
  saturatedReminderService.create({
    userJid: '628123456789@s.whatsapp.net',
    chatId: '628123456789@s.whatsapp.net',
    message: 'resource guard',
    dueAt: Date.now() + 60_000,
  });
} catch (error) {
  reminderCapacityRejected = /kapasitas pengingat global/i.test(error.message);
}
assert(reminderCapacityRejected, 'Reminder service must reject new reminders after reaching its global pending-session limit.');

const typoSuggestions = suggestNameMatches('calculatr', ['calculator', 'calculation', 'menu', 'ping'], 3);
assert(typoSuggestions[0]?.name === 'calculator' && typoSuggestions[0]?.score > 80, 'Typo helper must rank the closest command and expose a high similarity percentage.');
assert(typoSuggestions.every((item) => Number.isInteger(item.score) && item.score >= 45 && item.score <= 100), 'Typo helper similarity scores must be bounded percentages.');
assert(suggestNameMatches('zzzzzz', ['menu', 'ping']).length === 0, 'Typo helper must not suggest unrelated commands.');

const captionVideoMessage = { message: { videoMessage: { caption: '.saudio', mimetype: 'video/mp4' } } };
assert(getDirectMediaContent(captionVideoMessage)?.videoMessage?.caption === '.saudio', 'SAudio must recognize video media carrying the command in its caption.');
assert(getDirectMediaContent({ message: { imageMessage: { caption: '.saudio' } } })?.imageMessage, 'SAudio must recognize image media carrying the command in its caption.');
assert(getDirectMediaContent({ message: { conversation: '.saudio' } }) === null, 'Plain-text SAudio commands must continue resolving quoted media.');
const audioStickerFixture = {
  key: { remoteJid: '120363000000000000@g.us', id: 'command-message' },
  message: {
    extendedTextMessage: {
      text: '.stickerwatermark SkyVerse',
      contextInfo: {
        stanzaId: 'quoted-sound-sticker',
        participant: '628123456789@s.whatsapp.net',
        quotedMessage: {
          audioStickerMessage: {
            message: {
              stickerMessage: {
                url: 'https://example.invalid/sticker.webp',
                mimetype: 'image/webp',
                stickerEmoji: '🎶',
                width: 512,
                height: 512,
                isAnimated: true,
                audioMessage: {
                  url: 'https://example.invalid/audio.ogg',
                  mimetype: 'audio/ogg; codecs=opus',
                  seconds: 7,
                  ptt: false,
                  waveform: Buffer.from([1, 2, 3]),
                },
              },
            },
          },
        },
      },
    },
  },
};
const opusFixture = Buffer.alloc(160);
opusFixture.write('OggS', 0, 'ascii');
opusFixture.write('OpusHead', 24, 'ascii');
assert(isValidOpusStickerAudio(opusFixture), 'Sound sticker audio must accept valid OGG/Opus headers.');
assert(!isValidOpusStickerAudio(Buffer.from('OggS-but-not-opus'.padEnd(120, '.'))), 'Sound sticker audio must reject Ogg containers without an OpusHead.');
assert(!isValidOpusStickerAudio(Buffer.from('not-an-audio-file')), 'Sound sticker audio must reject invalid containers.');
const audioStickerParts = getAudioStickerParts(audioStickerFixture);
assert(isDeepStrictEqual(getQuotedMessageKey(audioStickerFixture), { remoteJid: '120363000000000000@g.us', id: 'quoted-sound-sticker' }), 'Sticker watermark must resolve the original quoted message key for cache recovery.');
const strippedSoundStickerQuote = {
  message: { extendedTextMessage: { contextInfo: {
    stanzaId: 'quoted-sound-sticker',
    quotedMessage: { stickerMessage: { url: 'https://example.invalid/sticker.webp', mimetype: 'image/webp' } },
  } } },
};
nodeAssert.equal(getAudioStickerParts(strippedSoundStickerQuote), null, 'A WhatsApp quote without its embedded audio must not be misidentified as a sound sticker.');
const cachedOriginalSoundSticker = {
  stickerMessage: {
    url: 'https://example.invalid/sticker.webp',
    mimetype: 'image/webp',
    audioMessage: { url: 'https://example.invalid/audio.ogg', mimetype: 'audio/ogg; codecs=opus', seconds: 7 },
  },
};
const recoveredSoundSticker = getAudioStickerParts({
  message: { extendedTextMessage: { contextInfo: { quotedMessage: cachedOriginalSoundSticker } } },
});
nodeAssert.equal(recoveredSoundSticker?.audioMessage?.seconds, 7, 'A cached original sound sticker must retain its embedded audio after the quote strips it.');
assert(audioStickerParts?.stickerMessage?.stickerEmoji === '🎶', 'Sticker watermark must detect the visual payload of an audio sticker.');
assert(audioStickerParts?.audioMessage?.seconds === 7, 'Sticker watermark must retain the embedded audio payload and duration.');
const watermarkStickerBytes = Buffer.from('RIFF-watermarked-webp');
const originalSoundBytes = Buffer.alloc(160);
originalSoundBytes.write('OggS', 0, 'ascii');
originalSoundBytes.write('OpusHead', 24, 'ascii');
let watermarkSoundSend = null;
await sendWatermarkedSoundSticker({
  chatId: '120363000000000000@g.us',
  chatType: 'group',
  media: {
    sendSoundSticker: async (...args) => { watermarkSoundSend = args; },
    send: async () => { throw new Error('Sound sticker must not fall back to a regular sticker.'); },
  },
}, audioStickerParts.stickerMessage, watermarkStickerBytes, originalSoundBytes, audioStickerParts.audioMessage, { durationSeconds: 7, mimetype: 'audio/ogg; codecs=opus' });
assert(watermarkSoundSend?.[0] === watermarkStickerBytes, 'Sticker watermark must send the EXIF-updated WebP visual.');
assert(watermarkSoundSend?.[1] === originalSoundBytes, 'Sticker watermark must preserve and forward the original Opus audio bytes unchanged.');
assert(watermarkSoundSend?.[2]?.seconds === 7, 'Sticker watermark must preserve the original sound sticker duration.');
let channelSoundStickerRejected = false;
try {
  await sendWatermarkedSoundSticker({
    chatId: '123456789@newsletter',
    chatType: 'channel',
    media: { sendSoundSticker: async () => { throw new Error('Channel send must not be attempted.'); } },
  }, audioStickerParts.stickerMessage, watermarkStickerBytes, originalSoundBytes);
} catch (error) {
  channelSoundStickerRejected = /sound sticker tidak didukung untuk WhatsApp Channel atau Status/i.test(error?.message ?? '');
}
assert(channelSoundStickerRejected, 'Sound sticker watermark must reject unsupported WhatsApp Channel destinations.');
let statusSoundStickerRejected = false;
try {
  await sendWatermarkedSoundSticker({
    chatId: 'status@broadcast',
    chatType: 'broadcast',
    media: { sendSoundSticker: async () => { throw new Error('Status send must not be attempted.'); } },
  }, audioStickerParts.stickerMessage, watermarkStickerBytes, originalSoundBytes);
} catch (error) {
  statusSoundStickerRejected = /sound sticker tidak didukung untuk WhatsApp Channel atau Status/i.test(error?.message ?? '');
}
assert(statusSoundStickerRejected, 'Sound sticker watermark must reject unsupported WhatsApp Status destinations.');
const wrappedAudioStickerCommand = {
  message: {
    ephemeralMessage: {
      message: {
        extendedTextMessage: {
          text: '.stickerwatermark SkyVerse',
          contextInfo: audioStickerFixture.message.extendedTextMessage.contextInfo,
        },
      },
    },
  },
};
assert(getAudioStickerParts(wrappedAudioStickerCommand)?.audioMessage?.seconds === 7, 'Sticker watermark must detect sound stickers quoted by commands inside ephemeral wrappers.');
const viewOnceAudioStickerCommand = {
  message: {
    viewOnceMessageV2: {
      message: {
        extendedTextMessage: {
          text: '.stickerwatermark SkyVerse',
          contextInfo: audioStickerFixture.message.extendedTextMessage.contextInfo,
        },
      },
    },
  },
};
assert(getAudioStickerParts(viewOnceAudioStickerCommand)?.audioMessage?.seconds === 7, 'Sticker watermark must detect sound stickers quoted by commands inside view-once wrappers.');
const rawQuotedSoundSticker = audioStickerFixture.message.extendedTextMessage.contextInfo.quotedMessage;
const ephemeralQuotedSoundSticker = { ephemeralMessage: { message: rawQuotedSoundSticker } };
const viewOnceQuotedSoundSticker = { viewOnceMessageV2: { message: rawQuotedSoundSticker } };
assert(getAudioStickerParts({ message: { extendedTextMessage: { contextInfo: { quotedMessage: ephemeralQuotedSoundSticker } } } })?.audioMessage?.seconds === 7, 'Sticker watermark must unwrap an ephemeral quoted sound sticker.');
assert(getAudioStickerParts({ message: { extendedTextMessage: { contextInfo: { quotedMessage: viewOnceQuotedSoundSticker } } } })?.audioMessage?.seconds === 7, 'Sticker watermark must unwrap a view-once quoted sound sticker.');
assert(getAudioStickerParts({ message: { extendedTextMessage: { contextInfo: { quotedMessage: { stickerMessage: {} } } } } }) === null, 'Regular stickers must not be misclassified as audio stickers.');

assert(isSupportedIncomingChat('120363000000000000@g.us'), 'Group message routing must be enabled.');
assert(isSupportedIncomingChat('628123456789@s.whatsapp.net'), 'Private message routing must be enabled.');
assert(isSupportedIncomingChat('123456789@lid'), 'LID private message routing must be enabled.');
assert(isSupportedIncomingChat('123456789@hosted.lid'), 'Hosted LID private message routing must be enabled.');
assert(isSupportedIncomingChat('123456789@newsletter'), 'WhatsApp Channel message routing must be enabled.');
assert(!isSupportedIncomingChat('status@broadcast'), 'Status/broadcast messages must remain excluded.');
assert(!isSupportedIncomingChat('123456789@broadcast'), 'Broadcast messages must remain excluded.');
assert(shouldQueueIncomingMessage({ key: { remoteJid: '120363000000000000@g.us' } }), 'Group messages must enter the queue.');
assert(shouldQueueIncomingMessage({ key: { remoteJid: '628123456789@s.whatsapp.net' } }), 'Private messages must enter the queue.');
assert(shouldQueueIncomingMessage({ key: { remoteJid: '123456789@lid' } }), 'LID private messages must enter the queue.');
assert(shouldQueueIncomingMessage({ key: { remoteJid: '123456789@hosted.lid' } }), 'Hosted LID private messages must enter the queue.');
assert(shouldQueueIncomingMessage({ key: { remoteJid: '123456789@newsletter' } }), 'Channel messages must enter the queue.');
assert(!shouldQueueIncomingMessage({ key: { remoteJid: 'status@broadcast' } }), 'Status messages must not enter the queue.');
assert(!shouldQueueIncomingMessage(null), 'Malformed messages must not enter the queue.');
assert(!isMessageQueueAtCapacity(249, 49), 'Message queue must accept work below global and per-chat limits.');
assert(isMessageQueueAtCapacity(250, 0), 'Message queue must enforce the global pending limit.');
assert(isMessageQueueAtCapacity(0, 50), 'Message queue must enforce per-chat backpressure so one busy chat cannot monopolize pending slots.');
const safeAuth = resolveSafeAuthPath('./sessions/whatsapp', process.cwd());
assert(safeAuth === resolve(process.cwd(), './sessions/whatsapp'), 'Safe auth path resolver changed a valid session directory.');
assert(formatSafeAuthPath('./sessions/whatsapp', process.cwd()) === './sessions/whatsapp', 'Safe auth path formatter exposed or changed the relative session location.');
assert(formatSafeAuthPath('./sessions/secondary', process.cwd()) === './sessions/secondary', 'Safe auth path formatter failed for a secondary session directory.');
const pairingEnvConfig = loadConfig({ USE_PAIRING_CODE: 'true', PAIRING_NUMBER: '628123456789' });
assert(pairingEnvConfig.usePairingCode === true, 'Pairing Code environment flag was not parsed as true.');
assert(pairingEnvConfig.pairingNumber === '628123456789', 'Pairing number environment value was not loaded.');
assert(normalizePairingNumber('+62 812-3456-789') === '628123456789', 'Pairing number normalization failed.');
assert(normalizePairingNumber('0812-3456-789') === '628123456789', 'Local Indonesian pairing number must be normalized to country code 62.');
assert(normalizePairingNumber('1234567890123456') === null, 'Pairing number longer than the E.164 maximum must be rejected.');
assert(isPairingModeRequested(pairingEnvConfig, { registered: false }), 'Pairing mode must be requested for an unregistered session.');
assert(isPairingCodeEnabled(pairingEnvConfig, { registered: false }), 'Pairing Code must remain active after an invalid session is cleared.');
assert(!isPairingModeRequested(pairingEnvConfig, { registered: true }), 'Pairing mode must not be requested for a registered session.');
assert(!isPairingCodeEnabled(pairingEnvConfig, { registered: true }), 'Pairing Code must not be requested for a registered session.');
assert(isPairingModeRequested({ ...pairingEnvConfig, pairingNumber: null }, { registered: false }), 'Pairing mode must remain selected when the phone number is invalid.');
assert(!isPairingCodeEnabled({ ...pairingEnvConfig, pairingNumber: null }, { registered: false }), 'Pairing Code must reject a missing phone number without enabling QR fallback.');
assert(resolveSafeAuthPath('./sessions/secondary', process.cwd()) === resolve(process.cwd(), './sessions/secondary'), 'A separate session directory under ./sessions should be accepted.');
for (const unsafePath of ['.', '..', '../outside', './sessions', './data', './src', resolve(process.cwd(), '..', 'outside')]) {
  let rejected = false;
  try { resolveSafeAuthPath(unsafePath, process.cwd()); } catch { rejected = true; }
  assert(rejected, `Unsafe AUTH_PATH was accepted: ${unsafePath}`);
}

const authPathTestRoot = await mkdtemp(join(tmpdir(), 'skyverse-auth-path-'));
try {
  await mkdir(join(authPathTestRoot, 'sessions'), { recursive: true });
  await mkdir(join(authPathTestRoot, 'outside'), { recursive: true });
  await symlink(join(authPathTestRoot, 'outside'), join(authPathTestRoot, 'sessions', 'escape'), 'dir');
  let symlinkRejected = false;
  try {
    resolveSafeAuthPath('./sessions/escape/whatsapp', authPathTestRoot, 'session deletion');
  } catch (error) {
    symlinkRejected = /symbolic link/i.test(error?.message ?? '');
  }
  assert(symlinkRejected, 'AUTH_PATH must reject symlink traversal outside ./sessions.');
} finally {
  await rm(authPathTestRoot, { recursive: true, force: true });
}
let privateMediaRejected = false;
try { await fetchPublicMedia('http://127.0.0.1/'); }
catch (error) { privateMediaRejected = /privat|publik|lokal/i.test(error?.message ?? ''); }
assert(privateMediaRejected, 'Provider media fetch accepted a loopback URL.');
for (const address of [
  '0.0.0.0', '10.0.0.1', '100.64.0.1', '127.0.0.1', '169.254.1.1',
  '172.16.0.1', '192.0.2.1', '192.88.99.1', '192.168.1.1', '198.18.0.1',
  '198.51.100.1', '203.0.113.1', '224.0.0.1', '240.0.0.1',
  '::1', 'fc00::1', 'fe80::1', '::ffff:127.0.0.1', '64:ff9b::7f00:1',
  '2001:db8::1', '2001::1', '2001:20::1', '2001:0::1', '2002:0808:0808::1', '3fff::1',
]) assert(isPrivateAddress(address), 'A non-public network address was not blocked: ' + address);
assert(!isPrivateAddress('8.8.8.8'), 'A public IPv4 resolver was incorrectly blocked.');
assert(!isPrivateAddress('2001:4860:4860::8888'), 'A public IPv6 resolver was incorrectly blocked.');
const deleteTrackerChat = '120363000000000000@g.us';
markBotInitiatedDelete(deleteTrackerChat, 'BOT-DELETE-SMOKE');
assert(isBotInitiatedDelete(deleteTrackerChat, 'BOT-DELETE-SMOKE'), 'Bot-initiated deletes must be suppressed from Anti-Delete.');
clearBotInitiatedDelete(deleteTrackerChat, 'BOT-DELETE-SMOKE');
assert(!isBotInitiatedDelete(deleteTrackerChat, 'BOT-DELETE-SMOKE'), 'Cleared bot-delete suppression must no longer match.');
const moderationSettings = new Map();
const moderationRepo = { settings: {
  get: (_scope, jid, key, fallback) => moderationSettings.get(jid + ':' + key) ?? fallback,
  set: (_scope, jid, key, value) => moderationSettings.set(jid + ':' + key, value),
} };
const moderation = createGroupModerationService(moderationRepo);
const moderationGroup = '120363000000000000@g.us';
moderation.setFeature(moderationGroup, 'antibadword', true);
assert(moderation.checkMessage(moderationGroup, '628123456789@s.whatsapp.net', 'anjing')?.reason === 'badword', 'Enabled AntiBadword must detect the built-in word anjing.');
assert(moderation.checkMessage(moderationGroup, '628123456789@s.whatsapp.net', 'ANJING!!!')?.reason === 'badword', 'AntiBadword must detect case and punctuation variations.');
assert(moderation.checkMessage(moderationGroup, '628123456789@s.whatsapp.net', 'anjingnya') === null, 'AntiBadword must not match a blocked word embedded inside a different word.');
assert(moderation.checkBadword(moderationGroup, 'anjing')?.reason === 'badword', 'Privileged senders must still be checked by the dedicated badword filter.');
assert(isGroupAdminParticipant(
  [{ id: '100000@lid', pn: '628123456789@s.whatsapp.net', admin: 'admin' }],
  '999999@lid', '628999999999@s.whatsapp.net', '100000@lid',
), 'Group admin detection must check every supplied socket identity alias, including LID.');
assert(isGroupAdminParticipant(
  [{ id: '628123456789:4@s.whatsapp.net', admin: 'superadmin' }],
  '628123456789@s.whatsapp.net',
), 'Group admin detection must normalize device-qualified PN JIDs.');
assert(!isGroupAdminParticipant(
  [{ id: '100000@lid', pn: '628123456789@s.whatsapp.net', admin: 'admin' }],
  '628000000000@s.whatsapp.net',
), 'Group admin detection must not match an unrelated account.');
let capabilityMetadataLookups = 0;
const capabilitySocket = {
  user: { id: '628123456789@s.whatsapp.net' },
  groupMetadata: async () => { throw new Error('Capability checks must use the injected metadata resolver.'); },
};
const capabilityEngine = createCapabilityEngine(capabilitySocket, async (jid) => {
  capabilityMetadataLookups += 1;
  nodeAssert.equal(jid, '120363000000000000@g.us');
  return {
    subject: 'SkyVerse smoke group',
    participants: [{ id: '628123456789@s.whatsapp.net', admin: 'admin' }],
  };
});
const capabilityResult = await capabilityEngine.group('120363000000000000@g.us');
nodeAssert.equal(capabilityResult.isAdmin, true);
nodeAssert.equal(capabilityResult.metadata.subject, 'SkyVerse smoke group');
nodeAssert.equal(capabilityMetadataLookups, 1, 'Capability checks must use the shared group metadata resolver exactly once.');


const pinnedLookup = createPinnedLookup('cdn.example', [{ address: '93.184.216.34', family: 4 }]);
let pinnedSingle = null;
pinnedLookup('cdn.example', { family: 4 }, (error, address, family) => {
  assert(!error, 'Pinned DNS lookup unexpectedly failed.');
  pinnedSingle = { address, family };
});
assert(pinnedSingle?.address === '93.184.216.34' && pinnedSingle.family === 4, 'Pinned DNS lookup did not return the validated address.');
let pinnedAll = null;
pinnedLookup('cdn.example', { all: true }, (error, addresses) => {
  assert(!error, 'Pinned all-address DNS lookup unexpectedly failed.');
  pinnedAll = addresses;
});
assert(pinnedAll?.length === 1 && pinnedAll[0].address === '93.184.216.34', 'Pinned all-address lookup changed the validated addresses.');
let hostnameMismatchRejected = false;
pinnedLookup('metadata.google.internal', { family: 4 }, (error) => { hostnameMismatchRejected = Boolean(error); });
assert(hostnameMismatchRejected, 'Pinned DNS lookup accepted a different hostname.');
assert(classifyDownloaderMedia({}, 'https://cdn.example/photo.jpg?x=1') === 'image', 'Downloader image extension detection failed.');
assert(classifyDownloaderMedia({}, 'https://cdn.example/audio.mp3?token=1') === 'audio', 'Downloader audio extension detection failed.');
assert(classifyDownloaderMedia({ mimeType: 'audio/ogg' }, 'https://cdn.example/media') === 'audio', 'Downloader audio MIME classification failed.');
assert(classifyDownloaderMedia({}, 'https://cdn.example/video.mp4') === 'video', 'Downloader video extension classification failed.');
const repeatedVideoUrl = 'https://cdn.example/tiktok-video.mp4';
const uniqueDownloaderItems = uniqueDownloaderMediaItems([
  { type: 'video', url: repeatedVideoUrl },
  { type: 'video', url: repeatedVideoUrl },
  { type: 'video', url: 'https://cdn.example/tiktok-photo-video.mp4' },
]);
assert(uniqueDownloaderItems.length === 2, 'Downloader must deduplicate repeated media URLs but preserve distinct carousel items.');
const douyinVideoFixture = normalizeDouyinResponse({
  status: true,
  data: { title: 'Video', thumbnail: 'https://cdn.example/thumb.jpg', links: [{ quality: '720p', url: 'https://cdn.example/video' }] },
}, 'https://www.douyin.com/video/123');
assert(douyinVideoFixture.result.medias.length === 1 && douyinVideoFixture.result.medias[0].type === 'video', 'Douyin video links were not normalized as one video.');
const douyinPhotoFixture = normalizeDouyinResponse({
  status: true,
  data: { title: 'Photo', images: ['https://cdn.example/photo-one', { url: 'https://cdn.example/photo-two' }] },
}, 'https://www.douyin.com/note/123');
assert(douyinPhotoFixture.result.medias.length === 2 && douyinPhotoFixture.result.medias.every((item) => item.type === 'image'), 'Douyin photo gallery was not normalized as images.');
let douyinPhotoWithoutImagesRejected = false;
try {
  normalizeDouyinResponse({
    status: true,
    data: { title: 'Photo', thumbnail: 'https://cdn.example/thumb.jpg', links: [{ quality: '720p', url: 'https://cdn.example/wrong-video.mp4' }] },
  }, 'https://www.douyin.com/note/123');
} catch (error) {
  douyinPhotoWithoutImagesRejected = /URL gambar|foto/i.test(error?.message ?? '');
}
assert(douyinPhotoWithoutImagesRejected, 'Douyin photo post without image URLs must fail safely instead of sending a video.');
const oggFixture = Buffer.alloc(32); oggFixture.write('OggS');
const mp3Fixture = Buffer.alloc(32); mp3Fixture.write('ID3');
const invalidAudioFixture = Buffer.alloc(32); invalidAudioFixture.write('HTML');
assert(isLikelyProviderMediaBuffer(oggFixture, 'audio'), 'Ogg media signature was rejected.');
assert(isLikelyProviderMediaBuffer(mp3Fixture, 'audio'), 'MP3 media signature was rejected.');
assert(!isLikelyProviderMediaBuffer(invalidAudioFixture, 'audio'), 'Invalid audio payload was accepted.');
const bufferAudio = await downloadMediaSource({ kind: 'buffer', value: oggFixture }, { expectedType: 'audio' });
assert(bufferAudio.equals(oggFixture), 'Provider Buffer media path failed to validate and return audio.');
let providerAudioPayload = null;
await replyWithProviderMedia({
  chatId: 'smoke@s.whatsapp.net',
  message: { key: { id: 'PROVIDER-AUDIO-SMOKE' } },
  socket: { sendMessage: async (_jid, payload) => { providerAudioPayload = payload; } },
}, { result: oggFixture }, 'audio', null, { mimetype: 'audio/ogg' });
assert(providerAudioPayload?.audio?.equals(oggFixture) && providerAudioPayload?.mimetype === 'audio/ogg', 'Provider audio media was not sent as an audio payload.');

assert(extractInviteCode('https://www.whatsapp.com/channel/AbCdEf123') === 'AbCdEf123', 'WhatsApp Channel www invite URL parsing failed.');
const lidParticipant = { id: '12345@lid', pn: '628123456789@s.whatsapp.net' };
assert(findGroupParticipant([lidParticipant], '628123456789@s.whatsapp.net') === lidParticipant, 'Group participant alias lookup failed.');
assert(participantMatchesAny(lidParticipant, ['628123456789:4@s.whatsapp.net']), 'Group participant device-suffixed identity matching failed.');
assert(getGroupTarget({ message: { extendedTextMessage: { contextInfo: {} } } }, ['12345@lid']) === '12345@lid', 'A manual LID target was incorrectly converted into a phone JID.');
const aliasGroup = [{ id: '100000@lid', pn: '628123456789@s.whatsapp.net' }];
assert(resolveGroupTargetJids(aliasGroup, ['628123456789'])[0] === '100000@lid', 'A phone alias did not resolve to its matching LID participant.');
const collisionGroup = [{ id: '628123456789@lid', pn: '628987654321@s.whatsapp.net' }];
assert(resolveGroupTargetJids(collisionGroup, ['628123456789'])[0] === '628123456789@s.whatsapp.net', 'A numeric collision incorrectly resolved to a different LID participant.');
assert(resolveGroupTargetJids(collisionGroup, ['628123456789@lid'])[0] === '628123456789@lid', 'An exact LID target did not resolve to the intended participant.');
assert(!participantMatchesAny(lidParticipant, ['628987654321@s.whatsapp.net']), 'Unrelated group participant identity matched.');
assert(isGroupAdminParticipant([{ id: '100000@lid', pn: '628123456789@s.whatsapp.net', admin: 'admin' }], '999999@lid', null, '100000@lid'), 'Bot admin detection must match the socket LID alias.');
assert(getIncomingChatKind('120363000000000000@g.us') === 'group', 'Group chat classification failed.');
assert(getIncomingChatKind('628123456789@s.whatsapp.net') === 'private', 'Private chat classification failed.');
assert(getIncomingChatKind('628123456789@lid') === 'private', 'LID chat classification failed.');
assert(getIncomingChatKind('123456789@newsletter') === 'channel', 'Channel handler routing classification failed.');
assert(getIncomingChatKind('123456789@broadcast') === 'unsupported', 'Broadcast handler routing must remain disabled.');
const mappedPhone = resolveSenderPhoneJid({ key: { participant: '12345@lid' } }, '12345@lid', (jid) => jid === '12345@lid' ? '628123456789@s.whatsapp.net' : null);
assert(mappedPhone === '628123456789@s.whatsapp.net', 'LID-to-phone mapping was not applied in message context.');
const privatePrimaryLid = { key: { remoteJid: '12345@lid', remoteJidAlt: '628123456789@s.whatsapp.net', fromMe: false } };
const groupPrimaryLid = { key: { remoteJid: '120363000000000@g.us', participant: '12345@lid', participantAlt: '628123456789@s.whatsapp.net', fromMe: false } };
assert(resolveSenderJid(privatePrimaryLid, {}) === '12345@lid', 'Private context must keep the primary LID as account identity.');
assert(resolveSenderJid(groupPrimaryLid, {}) === '12345@lid', 'Group context must keep the primary LID as account identity.');
assert(resolveSenderPhoneJid(groupPrimaryLid, '12345@lid') === '628123456789@s.whatsapp.net', 'Group alternate PN must remain available as phone metadata.');
assert(resolveSenderPhoneJid({ key: { participant: '12345@lid', participantAlt: '67890@lid' } }, '12345@lid') === null, 'A LID must never be treated as a phone JID.');
assert(resolveSenderPhoneJid({ key: { participant: '628123456789@s.whatsapp.net', participantAlt: '12345@lid' } }, '628123456789@s.whatsapp.net') === '628123456789@s.whatsapp.net', 'Primary PN must be preserved when the alternate address is a LID.');
const ownerIdentity = createIdentity({ config: { ownerNumber: '628123456789' } });
assert(ownerIdentity.isOwner('628123456789@s.whatsapp.net'), 'Configured owner phone JID was not recognized.');
assert(ownerIdentity.isOwner('628123456789:4@s.whatsapp.net'), 'Configured owner device-suffixed phone JID was not recognized.');
assert(ownerIdentity.isOwner('+628123456789'), 'Configured owner plain phone number was not recognized.');
assert(!ownerIdentity.isOwner('628123456789@lid'), 'A numeric LID must not impersonate the configured owner.');
assert(!ownerIdentity.isOwner('628123456789@g.us'), 'A group JID must not impersonate the configured owner.');
assert(!ownerIdentity.isOwner('628123456788@s.whatsapp.net'), 'An unrelated phone JID was incorrectly recognized as owner.');
const adminByLid = [{ id: '12345@lid', pn: '628123456789@s.whatsapp.net', admin: 'admin' }];
assert(isGroupAdminParticipant(adminByLid, '12345@lid'), 'A matching LID admin participant was not recognized.');
assert(isGroupAdminParticipant(adminByLid, '628123456789@s.whatsapp.net'), 'A matching PN alias admin participant was not recognized.');
assert(isGroupAdminParticipant([{ id: '628123456789:4@s.whatsapp.net', admin: 'admin' }], '628123456789@s.whatsapp.net'), 'A device-suffixed PN admin participant was not recognized.');
assert(!isGroupAdminParticipant([{ id: '628123456789@lid', admin: 'admin' }], '628123456789@s.whatsapp.net'), 'A LID/PN numeric collision incorrectly granted group admin.');

assertReconnectPolicy();
assertBoundedCachePolicy();
await assertProviderHttpClient();
await assertDatabaseSnapshotFlush();

async function assertProviderHttpClient() {
  let calls = 0;
  let redirectMode = null;
  const retryClient = createProviderHttpClient({
    fetchImpl: async (_url, options = {}) => {
      calls += 1;
      redirectMode = options.redirect;
      if (calls === 1) return new Response('temporary failure', { status: 503 });
      return new Response(JSON.stringify({ success: true, value: 7 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
    sleep: async () => {},
    random: () => 0,
  });
  const retried = await retryClient.requestJson('retry-test', 'https://example.invalid/test', {
    validate: (value) => value?.success === true,
  });
  assert(calls === 2 && retried.value === 7, 'Provider client did not retry a transient HTTP failure.');
  assert(redirectMode === 'error', 'Provider HTTP client must reject untrusted external redirects by default.');

  let circuitNow = 1_000;
  let circuitHealthy = false;
  const circuitClient = createProviderHttpClient({
    fetchImpl: async () => circuitHealthy
      ? new Response(JSON.stringify({ recovered: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
      : new Response('upstream unavailable', { status: 503 }),
    retries: 0,
    failureThreshold: 1,
    cooldownMs: 2_000,
    now: () => circuitNow,
    sleep: async () => {},
  });
  let upstreamFailed = false;
  try { await circuitClient.requestJson('circuit-test', 'https://example.invalid/test'); }
  catch (error) { upstreamFailed = error?.status === 503; }
  assert(upstreamFailed, 'Provider client did not surface the upstream HTTP failure.');
  let circuitOpened = false;
  try { await circuitClient.requestJson('circuit-test', 'https://example.invalid/test'); }
  catch (error) { circuitOpened = error?.code === 'CIRCUIT_OPEN'; }
  assert(circuitOpened, 'Provider circuit breaker did not open after repeated failures.');
  circuitNow += 2_001;
  circuitHealthy = true;
  const recovered = await circuitClient.requestJson('circuit-test', 'https://example.invalid/test');
  assert(recovered.recovered === true, 'Provider client recovery probe failed.');

  const oversizedClient = createProviderHttpClient({
    fetchImpl: async () => new Response('x'.repeat(2_048), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
    retries: 0,
  });
  let oversizedRejected = false;
  try {
    await oversizedClient.requestJson('size-test', 'https://example.invalid/test', { maxBytes: 1_024 });
  } catch (error) {
    oversizedRejected = error?.code === 'RESPONSE_TOO_LARGE';
  }
  assert(oversizedRejected, 'Provider client accepted a response above its configured size limit.');

  const { createQrProvider } = await import('../services/providers/qrkit.js');
  const qrProvider = createQrProvider({
    baseUrl: 'https://qr.example/api',
    fetchImpl: async () => new Response(Buffer.from([0x89, 0x50, 0x4e, 0x47]), {
      status: 200,
      headers: { 'content-type': 'image/png' },
    }),
  });
  const qrImage = await qrProvider.generate('https://example.com');
  assert(Buffer.isBuffer(qrImage) && qrImage.length === 4, 'QR provider did not return bounded image bytes.');

  let oversizedQrCalls = 0;
  const oversizedQrProvider = createQrProvider({
    baseUrl: 'https://qr.example/api',
    fetchImpl: async () => {
      oversizedQrCalls += 1;
      return new Response('x', {
        status: 200,
        headers: { 'content-type': 'image/png', 'content-length': String(3 * 1024 * 1024 + 1) },
      });
    },
  });
  let oversizedQrRejected = false;
  try { await oversizedQrProvider.generate('too large'); }
  catch (error) { oversizedQrRejected = error?.code === 'RESPONSE_TOO_LARGE'; }
  assert(oversizedQrRejected && oversizedQrCalls === 1, 'QR provider accepted an oversized response or retried a non-retryable size error.');

  const invalidQrProvider = createQrProvider({
    baseUrl: 'https://qr.example/api',
    fetchImpl: async () => new Response('not image', {
      status: 200,
      headers: { 'content-type': 'text/plain' },
    }),
  });
  let invalidQrRejected = false;
  try { await invalidQrProvider.generate('invalid type'); }
  catch (error) { invalidQrRejected = error?.code === 'INVALID_CONTENT_TYPE'; }
  assert(invalidQrRejected, 'QR provider accepted a non-image response content type.');

  const { createPublicDownloaderProvider } = await import('../services/providers/public-downloader.js');
  const jsonResponse = (data) => new Response(JSON.stringify(data), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
  const downloader = createPublicDownloaderProvider({
    baseUrl: 'https://social.example',
    tikwmUrl: 'https://tikwm.example/api/',
    fetchImpl: async (input) => {
      const target = String(input);
      if (target.startsWith('https://social.example/api/downloader/igdl?')) {
        return jsonResponse([{ status: true, creator: 'fixture', url: 'https://cdn.example/ig.mp4' }]);
      }
      if (target.startsWith('https://social.example/api/downloader/youtube?')) {
        return jsonResponse({ status: true, title: 'YT fixture', mp4: 'https://cdn.example/yt.mp4', mp3: 'https://cdn.example/yt.mp3' });
      }
      if (target.startsWith('https://social.example/api/downloader/pinterest?')) {
        return jsonResponse({ success: true, result: { title: 'Pin fixture', images: { orig: { url: 'https://cdn.example/pin.jpg' } } } });
      }
      if (target.startsWith('https://social.example/api/downloader/twitter?')) {
        return jsonResponse({ status: true, title: 'X fixture', url: [{ HD: 'https://cdn.example/x.mp4' }] });
      }
      if (target.startsWith('https://social.example/api/downloader/fbdown?')) {
        return jsonResponse({ status: true, video: 'https://cdn.example/fb.mp4' });
      }
      if (target.startsWith('https://social.example/api/downloader/threads?')) {
        return jsonResponse({ status: true, video: 'https://cdn.example/threads.mp4' });
      }
      if (target.startsWith('https://social.example/api/downloader/snackvideo?')) {
        return jsonResponse({ status: true, video: 'https://cdn.example/snack.mp4' });
      }
      if (target.startsWith('https://social.example/api/downloader/douyin?')) {
        return jsonResponse({ status: true, video: 'https://cdn.example/douyin.mp4' });
      }
      if (target.startsWith('https://social.example/api/downloader/kuaishou?')) {
        return jsonResponse({ success: true, videoUrl: 'https://cdn.example/kuaishou.mp4' });
      }
      if (target.startsWith('https://social.example/api/downloader/rednote?')) {
        return jsonResponse({ status: true, video: 'https://cdn.example/rednote.mp4' });
      }
      if (target.startsWith('https://social.example/api/downloader/capcut?')) {
        return jsonResponse({ status: true, title: 'CapCut fixture', originalVideoUrl: 'https://cdn.example/capcut.mp4' });
      }
      if (target.startsWith('https://social.example/api/downloader/ttdl?')) {
        return jsonResponse({
          status: true,
          title: 'TikTok fixture',
          video: ['https://cdn.example/tt.mp4'],
          audio: ['https://cdn.example/tt.m4a'],
          creator: 'fixture',
        });
      }
      throw new Error('Unexpected provider URL in smoke test: ' + target);
    },
    httpOptions: { sleep: async () => {}, random: () => 0 },
  });

  const ig = await downloader.instagram('https://www.instagram.com/reel/Fixture123/');
  assert(ig.result.medias[0]?.url === 'https://cdn.example/ig.mp4', 'Instagram response adapter regression.');
  const yt = await downloader.youtube('https://www.youtube.com/watch?v=Fixture123');
  assert(yt.result.video === 'https://cdn.example/yt.mp4', 'YouTube response adapter regression.');
  const ytAudio = await downloader.youtubeMp3('https://youtu.be/Fixture123');
  assert(ytAudio.result.audio === 'https://cdn.example/yt.mp3', 'YouTube MP3 response adapter regression.');
  const youtubeFallbackCalls = [];
  const youtubeFallbackProvider = createPublicDownloaderProvider({
    baseUrl: 'https://yt-primary.example',
    fallbackBaseUrl: 'https://yt-secondary.example',
    thirdBaseUrl: 'https://yt-tertiary.example',
    fetchImpl: async (input) => {
      const target = String(input);
      youtubeFallbackCalls.push(target);
      if (target.startsWith('https://yt-tertiary.example/api/downloader/youtube?')) {
        return jsonResponse({ status: true, title: 'YT fallback fixture', mp4: 'https://cdn.example/yt-fallback.mp4' });
      }
      return jsonResponse({ status: false, message: 'Fixture provider unavailable' });
    },
    httpOptions: { sleep: async () => {}, random: () => 0 },
  });
  const ytFallback = await youtubeFallbackProvider.youtube('https://youtu.be/Fallback123');
  assert(ytFallback.result.video === 'https://cdn.example/yt-fallback.mp4', 'YouTube must fall back to the third documented API server.');
  assert(youtubeFallbackCalls.length === 3 && youtubeFallbackCalls[2].startsWith('https://yt-tertiary.example/'), 'YouTube fallback must try all configured API servers in order.');
  const pin = await downloader.pinterest('https://www.pinterest.com/pin/123456/');
  assert(pin.result.medias[0]?.url === 'https://cdn.example/pin.jpg', 'Pinterest response adapter regression.');
  const twitter = await downloader.twitter('https://x.com/example/status/123456789');
  assert(twitter.result.medias[0]?.url === 'https://cdn.example/x.mp4', 'Twitter response adapter regression.');
  const fb = await downloader.facebook('https://www.facebook.com/watch/?v=123456789');
  assert(fb.result.medias[0]?.url === 'https://cdn.example/fb.mp4', 'Facebook response adapter regression.');
  const threads = await downloader.threads('https://www.threads.net/@fixture/post/123456789');
  assert(threads.result.medias[0]?.url === 'https://cdn.example/threads.mp4', 'Threads response adapter regression.');
  const snack = await downloader.snackvideo('https://www.snackvideo.com/@fixture/video/123456789');
  assert(snack.result.medias[0]?.url === 'https://cdn.example/snack.mp4', 'SnackVideo response adapter regression.');
  const douyin = await downloader.douyin('https://www.douyin.com/video/123456789');
  assert(douyin.result.medias[0]?.url === 'https://cdn.example/douyin.mp4', 'Douyin response adapter regression.');
  const kuaishou = await downloader.kuaishou('https://www.kuaishou.com/short-video/123456789');
  assert(kuaishou.result.medias[0]?.url === 'https://cdn.example/kuaishou.mp4', 'Kuaishou response adapter regression.');
  const rednote = await downloader.rednote('https://www.xiaohongshu.com/explore/123456789');
  assert(rednote.result.medias[0]?.url === 'https://cdn.example/rednote.mp4', 'RedNote response adapter regression.');
  const capcut = await downloader.capcut('https://www.capcut.com/template-detail/123456789');
  assert(capcut.result.medias[0]?.url === 'https://cdn.example/capcut.mp4', 'CapCut response adapter regression.');
  const tt = await downloader.tiktok('https://www.tiktok.com/@fixture/video/123456789');
  assert(tt.result.video === 'https://cdn.example/tt.mp4', 'TikTok provider regression.');
}
function assertReconnectPolicy() {
  assert(getReconnectDelay(1, () => 0) === 1600, 'Reconnect delay minimum jitter regression.');
  assert(getReconnectDelay(1, () => 1) === 2000, 'Reconnect delay maximum jitter regression.');
  assert(getReconnectDelay(5, () => 0) === 24000, 'Reconnect delay capped backoff regression.');
  assert(getReconnectDelay(5, () => 1) === 30000, 'Reconnect delay maximum cap regression.');
  assert(getReconnectDelay(100, () => 1) === 30000, 'Reconnect delay must remain capped for long outages.');
}

function assertBoundedCachePolicy() {
  const cache = new Map([['oldest', 1], ['recent', 2]]);
  setBoundedCacheEntry(cache, 'newest', 3, 2);
  assert(cache.size === 2 && !cache.has('oldest'), 'Bounded cache did not evict the oldest entry.');
  assert(cache.get('recent') === 2 && cache.get('newest') === 3, 'Bounded cache lost retained entries.');
  setBoundedCacheEntry(cache, 'recent', 4, 2);
  assert([...cache.keys()].join(',') === 'newest,recent', 'Bounded cache update did not refresh insertion order.');
  let rejected = false;
  try { setBoundedCacheEntry(cache, 'invalid', 5, 0); } catch { rejected = true; }
  assert(rejected, 'Bounded cache accepted an invalid capacity.');
}

async function assertDatabaseSnapshotFlush() {
  const directory = await mkdtemp(join(tmpdir(), 'skyverse-p2-db-'));
  const databasePath = join(directory, 'skyverse.sqlite');
  const silentLogger = Object.freeze({ debug() {}, info() {}, warn() {}, error() {} });

  try {
    const database = await createDatabase(databasePath, silentLogger);
    database.exec('CREATE TABLE p2_snapshot_test (id INTEGER PRIMARY KEY, value INTEGER NOT NULL)');
    database.exec('INSERT INTO p2_snapshot_test (id, value) VALUES (1, 1)');

    // Mutate after the first snapshot was captured, while its filesystem write is pending.
    const firstFlush = database.persist();
    database.exec('UPDATE p2_snapshot_test SET value = 2 WHERE id = 1');
    await Promise.all([firstFlush, database.persist()]);
    await database.close();

    const reopened = await createDatabase(databasePath, silentLogger);
    try {
      const row = reopened.get('SELECT value FROM p2_snapshot_test WHERE id = 1');
      assert(row?.value === 2, 'Latest database mutation was not persisted across an overlapping flush.');
    } finally {
      await reopened.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}


const config = loadConfig({});
nodeAssert.equal(config.whatsappLogLevel, 'warn', 'Baileys warning diagnostics must be enabled by default.');
nodeAssert.equal(loadConfig({ WHATSAPP_LOG_LEVEL: 'silent' }).whatsappLogLevel, 'silent', 'Explicit Baileys log-level overrides must remain supported.');
const registry = await createCommandRegistry();
const providers = createProviderManager(config);
const visibleCommands = registry.all({ includeHidden: false });
assert(registry.resolve('delete')?.permission === 'admin', 'Delete command must require admin permission.');
assert(registry.resolve('saudio')?.name === 'saudio', 'Dedicated .saudio command must be registered.');
assert(['ss', 'stikeraudio', 'stikersuara', 'ssuara'].every((alias) => registry.resolve(alias)?.name === 'saudio'), 'Sound sticker aliases must resolve to .saudio.');
assert(registry.resolve('s')?.name === 'sticker', 'The .s alias must remain assigned to the ordinary sticker command.');
assert(registry.resolve('kick')?.permission === 'admin', 'Kick command must require admin permission.');
assert(registry.resolve('reseteco')?.permission === 'owner', 'Economy reset command must require owner permission.');
assert(registry.resolve('createcode')?.permission === 'owner', 'Redeem code creation must require owner permission.');
assert(resolveMenuCategory('explore') === 'explore', 'Explore category must resolve from the A2UI category selector.');
assert(getMenuCategoryLabel('explore') === 'Explore', 'Explore category must have a visible menu label.');
const visibleNames = new Set(visibleCommands.map((command) => command.name));
assert(['dailymotion', 'likee', 'igstory'].every((name) => visibleNames.has(name)), 'One or more supported downloader commands are missing from the command registry.');
assert(!visibleNames.has('vimeo') && !visibleNames.has('reddit'), 'Removed Vimeo and Reddit commands must not reappear in the registry.');
assert(['dailymotion', 'likee', 'instagramStory'].every((name) => typeof providers.downloader[name] === 'function'), 'One or more supported downloader provider methods are not registered.');
assert(!('vimeo' in providers.downloader) && !('reddit' in providers.downloader), 'Removed Vimeo and Reddit provider methods must not be exposed.');
assert(['persen', 'konversi', 'readqr', 'base64', 'remind', 'shortlink'].every((name) => visibleNames.has(name)), 'One or more requested utility commands are missing.');
assert(registry.resolve('b64')?.name === 'base64', 'Base64 alias must resolve.');
assert(registry.resolve('qrread')?.name === 'readqr', 'QR reader alias must resolve.');
assert(convertUnit(10, 'km', 'm').value === 10000, 'Length conversion failed.');
assert(convertUnit(0, 'C', 'F') === 32, 'Temperature conversion failed.');
let belowAbsoluteZeroRejected = false;
try { convertUnit(-274, 'C', 'K'); } catch { belowAbsoluteZeroRejected = true; }
assert(belowAbsoluteZeroRejected, 'Temperature conversion accepted a value below absolute zero.');
assert(decodeBase64(encodeBase64('SkyVerse ✓')) === 'SkyVerse ✓', 'Base64 UTF-8 roundtrip failed.');
assert(decodeBase64(encodeBase64('Teks dengan karakter pengganti �')) === 'Teks dengan karakter pengganti �', 'Valid UTF-8 replacement character must be preserved by Base64 decode.');
const qrJpeg = Buffer.alloc(24); qrJpeg.set([0xff, 0xd8, 0xff]);
assert(validateQrImage(qrJpeg) === 'image/jpeg', 'QR reader did not recognize JPEG image data.');
const qrPng = Buffer.alloc(24); qrPng.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
assert(validateQrImage(qrPng) === 'image/png', 'QR reader did not recognize PNG image data.');
let oversizedQrRejected = false;
try { const oversized = Buffer.alloc(1024 * 1024); oversized.set([0xff, 0xd8, 0xff]); validateQrImage(oversized); } catch { oversizedQrRejected = true; }
assert(oversizedQrRejected, 'QR reader accepted an upload at the API size limit.');
let webpQrRejected = false;
try { const webp = Buffer.alloc(24); webp.write('RIFF', 0); webp.write('WEBP', 8); validateQrImage(webp); } catch { webpQrRejected = true; }
assert(webpQrRejected, 'QR reader accepted an unsupported WebP upload.');
assert(validateTranslationText('a'.repeat(500)).length === 500, 'MyMemory input validator rejected 500 ASCII bytes.');
for (const text of ['a'.repeat(501), 'é'.repeat(251)]) {
  let oversizedTranslationRejected = false;
  try { validateTranslationText(text); } catch { oversizedTranslationRejected = true; }
  assert(oversizedTranslationRejected, 'MyMemory input validator did not enforce its UTF-8 byte limit.');
}
assert(validatePublicUrl('https://example.com/path').hostname === 'example.com', 'Public URL validation rejected a normal HTTPS URL.');
for (const url of ['http://127.0.0.1', 'http://10.0.0.1', 'http://172.16.0.1', 'http://192.168.1.1', 'http://[::1]', 'http://[::ffff:127.0.0.1]', 'http://2130706433', 'http://service.internal', 'https://user:pass@example.com', 'ftp://example.com']) {
  let privateUrlRejected = false;
  try { validatePublicUrl(url); } catch { privateUrlRejected = true; }
  assert(privateUrlRejected, 'Shortlink URL validation accepted an unsafe URL: ' + url);
}
assert(formatWeatherNumber(null) === '-' && formatWeatherNumber(undefined) === '-', 'Weather formatter converted missing values to zero.');
assert(formatWeatherNumber(0, 1) === '0.0', 'Weather formatter lost a legitimate zero value.');
assert(getReminderDeliveryTarget({ user_jid: '628123456789@s.whatsapp.net', chat_id: '120363000000000000@g.us' }) === '628123456789@s.whatsapp.net', 'Legacy group reminders must be delivered privately to their owner.');
assert(getReminderDeliveryTarget({ user_jid: '12345@lid', chat_id: '120363000000000000@g.us' }) === '12345@lid', 'LID reminder owners must remain valid private delivery targets.');
let invalidReminderTargetRejected = false;
try { getReminderDeliveryTarget({ user_jid: '120363000000000000@g.us' }); } catch { invalidReminderTargetRejected = true; }
assert(invalidReminderTargetRejected, 'Reminder delivery accepted a group JID as the private owner target.');
let groupReminderBlocked = false;
try { await registry.resolve('remind').execute({ senderJid: 'smoke@s.whatsapp.net', isPrivate: false }); }
catch (error) { groupReminderBlocked = /chat pribadi/i.test(error?.message ?? ''); }
assert(groupReminderBlocked, 'Personal reminders must be restricted to private chats.');
const reminderTestNow = 1_800_000_000_000;
assert(parseReminderDelay('10m', reminderTestNow) === reminderTestNow + 600_000, 'Reminder duration parsing failed.');
let invalidReminderRejected = false;
try { parseReminderDelay('10s', reminderTestNow); } catch { invalidReminderRejected = true; }
assert(invalidReminderRejected, 'Unsupported reminder duration must be rejected.');
assert(registry.resolve('cuaca')?.name === 'weather', 'Weather command alias must resolve.');
assert(registry.resolve('waktu')?.name === 'time', 'Time command alias must resolve.');
assert(registry.resolve('tr')?.name === 'translate', 'Translate command alias must resolve.');
assert(['weather', 'time', 'translate'].every((name) => visibleNames.has(name)), 'Daily tools must be visible in the command registry.');
assert(resolveTimeZone('WIB') === 'Asia/Jakarta', 'WIB timezone alias resolution failed.');
assert(resolveTimeZone('WITA') === 'Asia/Makassar', 'WITA timezone alias resolution failed.');
assert(resolveTimeZone('Asia/Tokyo') === 'Asia/Tokyo', 'IANA timezone validation failed.');
assert(formatZonedTime(new Date('2026-01-01T00:00:00.000Z'), 'Asia/Jakarta').includes('2026'), 'Timezone formatter did not include the expected year.');
let invalidTimeZoneRejected = false;
try { resolveTimeZone('Not/A_Real_Zone'); } catch { invalidTimeZoneRejected = true; }
assert(invalidTimeZoneRejected, 'Invalid timezone must be rejected.');
const privateCommands = registry.availableForChat('private');
const groupCommands = registry.availableForChat('group', 'admin');
const channelCommands = registry.availableForChat('channel', 'admin');
assert(privateCommands.some((command) => command.name === 'menu'), 'Private menu must be available.');
assert(privateCommands.some((command) => command.name === 'allmenu'), 'Private allmenu must be available.');
assert(privateCommands.every((command) => command.category !== 'group'), 'Private menu must not advertise group-only commands.');
assert(groupCommands.some((command) => command.name === 'absen' && command.category === 'admin'), 'Admin menu must include the attendance command.');
assert(channelCommands.length === 1 && channelCommands[0].name === 'delete', 'Channel menu must only advertise the supported delete command.');
assert(registry.resolve('h')?.name === 'help', 'Command aliases must resolve to their canonical command.');

for (const required of ['menu', 'help', 'ping', 'info', 'owner', 'balance', 'claim', 'sticker', 'brat', 'bratvid', 'iqc', 'smeme', 'stickerwatermark', 'tomp3', 'tomp4', 'toimg', 'tovideo', 'tovn', 'texttoqr', 'hd', 'removebg', 'warn', 'unwarn', 'delete', 'instagram', 'youtube', 'ytmp3', 'pinterest', 'capcut', 'twitter', 'tictactoe', 'mathquiz']) assert(visibleNames.has(required), `Missing visible command: ${required}`);
for (const removed of ['a2uitest', 'warnings', 'ytmp4', 'mediafire']) {
  assert(!visibleNames.has(removed), `Removed command is still visible: ${removed}`);
  assert(registry.resolve(removed) === undefined, `Removed command is still resolvable: ${removed}`);
}
assert(visibleNames.has('add') && registry.resolve('add')?.category === 'admin', 'Stage 4 group add command must be visible in the admin category.');
for (const command of visibleCommands) {
  assert(typeof command.execute === 'function', `Command ${command.name} has no execute().`);
  assert(['owner', 'admin', 'premium', 'npc'].includes(command.access), `Invalid access group: ${command.name}`);
  assert(Number.isInteger(command.cost) && command.cost >= 0, `Invalid coin cost: ${command.name}`);
  assert(Number.isInteger(command.limitCost) && command.limitCost >= 0, `Invalid daily limit cost: ${command.name}`);
}
for (const name of ['tiktok', 'youtube', 'instagram', 'facebook', 'pinterest', 'sticker', 'saudio', 'togif', 'toimg', 'tomp3', 'tomp4', 'tonote', 'tovideo', 'tovn', 'compress', 'attp', 'brat', 'bratvid', 'smeme', 'stickerwatermark', 'hd', 'removebg', 'iqc']) {
  assert(registry.resolve(name)?.limitCost === 1, `Heavy command ${name} must consume one daily limit.`);
}
assert(registry.resolve('bomb')?.limitCost === 0, 'Bomb must keep its existing in-command limit consumption without double charging.');
assert(registry.resolve('qc')?.name === 'qc', 'QC sticker command must be enabled and resolvable.');
assert(registry.resolve('bratvid')?.name === 'bratvid', 'Rebuilt bratvid command is not enabled.');
const mediaMenuCommands = registry.byCategory().get('sticker-media') ?? [];
assert(['toimg', 'tomp3', 'tomp4', 'tonote', 'tovideo', 'tovn'].every((name) => mediaMenuCommands.some((item) => item.name === name)), 'Media conversion commands must appear under the Media Tools menu.');
const mediaContext = createMessageContext({
  socket: { user: { id: 'bot@s.whatsapp.net' } },
  message: { key: { remoteJid: '628123456789@s.whatsapp.net', id: 'MEDIA-CONTEXT-SMOKE' } },
  command: {}, registry, identity: { isOwner: () => false }, config, parsed: {}, providers,
  repositories: { users: { get: () => null } },
});
assert(typeof mediaContext.media.toHd === 'function', 'Message context is missing the toHd media helper.');
assert(typeof mediaContext.media.toAnimatedStickerFromFrames === 'function', 'Message context is missing the animated sticker frame helper.');
assert(canSendSoundStickerToChat('120363000000000000@g.us'), 'Native sound stickers must be allowed in groups.');
assert(canSendSoundStickerToChat('628123456789@s.whatsapp.net'), 'Native sound stickers must be allowed in private chats.');
assert(!canSendSoundStickerToChat('123456789@newsletter'), 'Native sound stickers must be rejected for WhatsApp Channels.');
assert(!canSendSoundStickerToChat('status@broadcast'), 'Native sound stickers must be rejected for WhatsApp Status.');
assert(!canSendSoundStickerToChat('123456789@bot'), 'Native sound stickers must be rejected for bot chats.');
assert(!canSendSoundStickerToChat('123456789@meta.ai'), 'Native sound stickers must be rejected for Meta AI chats.');
const nativeStickerBuffer = Buffer.alloc(32, 1);
const nativeSoundBuffer = Buffer.alloc(160);
nativeSoundBuffer.write('OggS', 0, 'ascii');
nativeSoundBuffer.write('OpusHead', 24, 'ascii');
const nativeSoundCalls = [];
const nativeSoundContext = createMessageContext({
  socket: {
    user: { id: 'bot@s.whatsapp.net' },
    sendMessage: async (...args) => { nativeSoundCalls.push(args); return { key: { id: 'native-sound-smoke' } }; },
  },
  message: { key: { remoteJid: '120363000000000000@g.us', id: 'NATIVE-SOUND-CONTEXT-SMOKE' } },
  command: {}, registry, identity: { isOwner: () => false }, config, parsed: {}, providers,
  repositories: { users: { get: () => null } },
});
await nativeSoundContext.media.sendSoundSticker(nativeStickerBuffer, nativeSoundBuffer);
assert(nativeSoundCalls.length === 1, 'Native sound sticker helper must send exactly one WhatsApp message.');
assert(nativeSoundCalls[0][0] === '120363000000000000@g.us', 'Native sound sticker helper used the wrong chat.');
assert(nativeSoundCalls[0][1]?.sticker === nativeStickerBuffer, 'Native sound sticker helper omitted the WebP visual.');
assert(nativeSoundCalls[0][1]?.sound === nativeSoundBuffer, 'Native sound sticker helper omitted the original Opus audio.');
assert(nativeSoundCalls[0].length === 2, 'Native sound sticker helper must not attach a quoted-message context.');
let unsupportedNativeSoundSendAttempted = false;
const unsupportedNativeSoundContext = createMessageContext({
  socket: {
    user: { id: 'bot@s.whatsapp.net' },
    sendMessage: async () => { unsupportedNativeSoundSendAttempted = true; },
  },
  message: { key: { remoteJid: '123456789@newsletter', id: 'UNSUPPORTED-NATIVE-SOUND-SMOKE' } },
  command: {}, registry, identity: { isOwner: () => false }, config, parsed: {}, providers,
  repositories: { users: { get: () => null } },
});
await nodeAssert.rejects(
  unsupportedNativeSoundContext.media.sendSoundSticker(nativeStickerBuffer, nativeSoundBuffer),
  /tidak mendukung Sound Sticker di Channel, Status, atau chat bot/i,
);
nodeAssert.equal(unsupportedNativeSoundSendAttempted, false, 'Unsupported destinations must be rejected before calling Baileys.');
const statusContext = createMessageContext({
  socket: { user: { id: 'bot@s.whatsapp.net' } },
  message: { key: { remoteJid: 'status@broadcast', id: 'STATUS-CHAT-TYPE-SMOKE' } },
  command: {}, registry, identity: { isOwner: () => false }, config, parsed: {}, providers,
  repositories: { users: { get: () => null } },
});
nodeAssert.equal(statusContext.chatType, 'status', 'Status JID must be classified before the generic broadcast suffix.');
assert(registry.resolve('tt')?.name === 'tiktok', 'TikTok command alias regression.');
assert(registry.resolve('tiktok')?.name === 'tiktok', 'TikTok command name regression.');
assert(registry.resolve('ig')?.name === 'instagram', 'Instagram command alias regression.');
assert(registry.resolve('instagram')?.name === 'instagram', 'Instagram command name regression.');
assert(registry.resolve('yt')?.name === 'youtube', 'YouTube command alias regression.');
assert(registry.resolve('youtube')?.name === 'youtube', 'YouTube command name regression.');
assert(normalizeYouTubeUrl('https://www.youtube.com/shorts/ShortID123?feature=share') === 'https://www.youtube.com/watch?v=ShortID123', 'YouTube Shorts URL normalization regression.');
assert(normalizeYouTubeUrl('https://youtu.be/VideoID123') === 'https://www.youtube.com/watch?v=VideoID123', 'Short YouTube URL normalization regression.');
assert(registry.resolve('pin')?.name === 'pinterest', 'Pinterest command alias regression.');
assert(registry.resolve('fb')?.name === 'facebook', 'Facebook command alias regression.');
assert(registry.resolve('snack')?.name === 'snackvideo', 'SnackVideo command alias regression.');
assert(registry.resolve('xhs')?.name === 'rednote', 'RedNote command alias regression.');
assert(registry.resolve('dy')?.name === 'douyin', 'Douyin command alias regression.');
assert(registry.resolve('ks')?.name === 'kuaishou', 'Kuaishou command alias regression.');
assert(registry.resolve('x')?.name === 'twitter', 'Twitter/X command alias regression.');
assert(registry.resolve('mf') === undefined, 'Removed MediaFire alias is still resolvable.');
assert(typeof providers.makers?.brat === 'function', 'Maker provider is missing brat().');
assert(typeof providers.makers?.bratFrames === 'function', 'Maker provider is missing bratFrames().');
const bratRequests = [];
const bratFixture = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0]);
const bratFixtureProvider = createMakerProvider({
  bratBaseUrl: 'https://brat-fixture.invalid',
  fetchImpl: async (url) => {
    bratRequests.push(new URL(url).searchParams.get('text'));
    return new Response(bratFixture, { status: 200, headers: { 'content-type': 'image/png' } });
  },
});
const bratFixtureFrames = await bratFixtureProvider.bratFrames('halo kalian semua apa kabar?');
assert(
  bratRequests.join('|') === 'halo|halo kalian|halo kalian semua|halo kalian semua apa|halo kalian semua apa kabar?',
  'BratVid must request one cumulative phrase per word.'
);
assert(
  bratFixtureFrames.length === 5 && bratFixtureFrames.every((frame) => Buffer.isBuffer(frame)),
  'BratVid must return one image frame buffer per cumulative phrase.'
);
assert(typeof providers.makers?.iqc === 'function', 'Maker provider is missing iqc().');
const iqcFixtureRequests = [];
const iqcFixtureProvider = createMakerProvider({
  fetchImpl: async (url) => {
    iqcFixtureRequests.push(new URL(url));
    return new Response(bratFixture, { status: 200, headers: { 'content-type': 'image/png' } });
  },
});
const iqcFixture = await iqcFixtureProvider.iqc('pesan uji & cek');
assert(iqcFixture.media.equals(bratFixture), 'Prexzy IQC provider did not return the image buffer.');
assert(
  iqcFixtureRequests[0]?.origin === 'https://prexzyapis.com'
    && iqcFixtureRequests[0]?.pathname === '/imagecreator/iphone-message'
    && iqcFixtureRequests[0]?.searchParams.get('text') === 'pesan uji & cek',
  'IQC must call the Prexzy iPhone Message endpoint with URL-encoded text.'
);
assert(config.bratBaseUrl === 'https://aqul-brat.hf.space', 'Default Brat provider URL regression.');
assert(config.downloaderBaseUrl === 'https://backend1.tioo.eu.org', 'Default downloader provider URL regression.');
assert(loadConfig({ DOWNLOADER_API_BASE_URL: 'https://btch-downloader-api-green.vercel.app' }).downloaderBaseUrl === 'https://backend1.tioo.eu.org', 'Legacy BTCH endpoint environment value was not safely replaced.');
assert(config.tikwmApiUrl === 'https://www.tikwm.com/api/', 'Default TikWM fallback URL regression.');
assert(typeof providers.downloader?.tiktok === 'function', 'TikWM provider is missing.');
assert(typeof providers.downloader?.youtube === 'function', 'btch-downloader YouTube MP4 provider is missing.');
assert(typeof providers.downloader?.youtubeMp3 === 'function', 'btch-downloader YouTube MP3 provider is missing.');
assert(typeof providers.downloader?.getStatus === 'function', 'Downloader circuit diagnostics are missing.');
assert(typeof providers.makers?.getStatus === 'function', 'Maker circuit diagnostics are missing.');
assert(typeof providers.removebg?.getStatus === 'function', 'RemoveBG circuit diagnostics are missing.');
assert(typeof providers.downloader?.instagram === 'function', 'Instagram downloader provider is missing.');
assert(typeof providers.downloader?.pinterest === 'function', 'Pinterest downloader provider is missing.');
assert(typeof providers.downloader?.capcut === 'function', 'CapCut downloader provider is missing.');
assert(typeof providers.downloader?.twitter === 'function', 'Twitter/X downloader provider is missing.');
assert(typeof providers.downloader?.facebook === 'function', 'Facebook downloader provider is missing.');
assert(typeof providers.downloader?.threads === 'function', 'Threads downloader provider is missing.');
assert(['dailymotion', 'likee', 'instagramStory'].every((name) => typeof providers.downloader?.[name] === 'function'), 'A supported downloader provider is missing.');
assert(!Object.hasOwn(providers.downloader, 'vimeo') && !Object.hasOwn(providers.downloader, 'reddit'), 'Removed Vimeo and Reddit providers must not be registered.');
assert(typeof providers.downloader?.snackvideo === 'function', 'SnackVideo downloader provider is missing.');
assert(typeof providers.downloader?.rednote === 'function', 'RedNote downloader provider is missing.');
assert(!Object.hasOwn(providers.downloader, 'mediafire'), 'Removed MediaFire provider is still registered.');
assert(Object.keys(providers.downloader).sort().join(',') === ['capcut', 'dailymotion', 'douyin', 'facebook', 'getStatus', 'instagram', 'instagramStory', 'kuaishou', 'likee', 'pinterest', 'rednote', 'snackvideo', 'threads', 'tiktok', 'twitter', 'youtube', 'youtubeMp3'].sort().join(','), 'Downloader provider set contains an unapproved API.');
assert(typeof media.toMp3 === 'function', 'Media toMp3 export is missing.');
assert(typeof media.toMp4 === 'function', 'Media toMp4 export is missing.');
assert(normalizePhoneNumber('628123456789:7@s.whatsapp.net') === '628123456789', 'Phone normalization did not remove the WhatsApp device suffix.');
assert(typeof media.toVideo === 'function', 'Media toVideo export is missing.');
assert(typeof media.toVoiceNote === 'function', 'Media toVoiceNote export is missing.');
assert(typeof media.toHd === 'function', 'Media toHd export is missing.');
assert(typeof media.toSmeme === 'function', 'Media toSmeme export is missing.');
assert(typeof media.toStickerWatermark === 'function', 'Media toStickerWatermark export is missing.');
assert(typeof media.toAnimatedStickerFromFrames === 'function', 'Media frame animation export is missing.');
assert(typeof media.toSoundSticker === 'function', 'Media sound sticker export is missing.');
assert(typeof encodeSoundStickerWebp === 'function', 'Probe-encode WebP helper is missing.');
assert(typeof injectStickerExif === 'function', 'In-memory sticker EXIF helper is missing.');
assert(DEFAULT_STICKER_PACK_NAME === 'SkyVerse', 'Generated sticker pack name must be SkyVerse.');
assert(DEFAULT_STICKER_PACK_AUTHOR === 'SkyVerse Bot\nhttps://whatsapp.com/channel/0029VbDvKHfKGGGO3vvGMg0w', 'Generated sticker author must include the SkyVerse WhatsApp Channel URL on a new line.');
const shortSoundProfiles = soundStickerProfiles(6, { sourceFps: 30 });
assert(shortSoundProfiles.length === 8, 'Sound Sticker should use a bounded adaptive profile ladder.');
assert(shortSoundProfiles[0].fps === 12, 'A six-second visual should start at the speed-first 12 FPS profile.');
assert(shortSoundProfiles[0].size === 320, 'Sound Sticker should start at 320px rather than 512px.');
assert(shortSoundProfiles[0].compressionLevel === 0, 'The default WebP profile should use the fastest compression effort.');
assert(shortSoundProfiles[1].size === 256 && shortSoundProfiles[1].fps <= 9,
  'The first fallback must lower both resolution and FPS.');
assert(shortSoundProfiles[2].size === 224 && shortSoundProfiles[2].fps <= 7,
  'The emergency fallback must lower resolution and FPS again.');
assert(shortSoundProfiles[3].size === 224 && shortSoundProfiles[3].fps <= 5,
  'The detail-preserving fallback must reduce FPS before reducing resolution again.');
assert(shortSoundProfiles.at(-1).mode === 'minimum'
  && shortSoundProfiles.at(-1).fps <= 2
  && shortSoundProfiles.at(-1).size <= 128,
  'The final fallback must be bounded to a very small 128px/2fps WebP.');
const tenSecondSoundProfiles = soundStickerProfiles(10, { sourceFps: 30 });
assert(tenSecondSoundProfiles[0].fps === 12 && tenSecondSoundProfiles[0].size === 320,
  'A ten-second visual must begin with the fast 320px/12 FPS profile.');
const groupAudioPolicy = soundStickerAudioSettings({ sourceDuration: 50, chatType: 'group' });
assert(groupAudioPolicy.maxDuration === 29.5 && groupAudioPolicy.duration === 29.5,
  'Inline group Sound Sticker audio must stay below Baileys 30-second hard limit.');
assert(groupAudioPolicy.bitrate === '32k', '16–30 second audio must use 32 kbps.');
const privateAudioPolicy = soundStickerAudioSettings({ sourceDuration: 50, chatType: 'private' });
assert(privateAudioPolicy.maxDuration === 29.5, 'Inline private Sound Sticker audio must keep a 0.5-second safety margin.');
const separateAudioPolicy = soundStickerAudioSettings({ sourceDuration: 50, chatType: 'group', mode: 'separate' });
assert(separateAudioPolicy.maxDuration === 29.5 && separateAudioPolicy.duration === 29.5,
  'Separate visual/audio group mode must stay below Baileys 30-second hard limit.');
assert(separateAudioPolicy.bitrate === '32k', 'Audio capped below 30 seconds must use 32 kbps.');
const channelAudioPolicy = soundStickerAudioSettings({ sourceDuration: 50, chatType: 'channel', mode: 'separate' });
assert(channelAudioPolicy.maxDuration === 10 && channelAudioPolicy.duration === 10,
  'Newsletter Sound Sticker audio must cap at 10 seconds.');
assert(channelAudioPolicy.maxBytes === MAX_SOUND_STICKER_AUDIO_BYTES && channelAudioPolicy.maxBytes === 1_000_000, 'Opus audio output must respect Baileys 1 MB limit.');
const soundStickerFixture = proto.Message.fromObject({
  audioStickerMessage: {
    message: {
      stickerMessage: {
        mimetype: 'image/webp',
        url: 'https://example.invalid/sticker.webp',
        isAnimated: true,
        width: 512,
        height: 512,
        audioMessage: { mimetype: 'audio/ogg; codecs=opus', seconds: 1, ptt: false },
        stickerEmoji: '🎵',
      },
    },
  },
});
const soundStickerWire = proto.Message.encode(soundStickerFixture).finish();
assert(soundStickerWire.includes(Buffer.from([0xb2, 0x08])), 'Sound sticker wire payload is missing top-level protobuf field 134.');
const soundStickerRoundTrip = proto.Message.decode(soundStickerWire);
assert(soundStickerRoundTrip.audioStickerMessage?.message?.stickerMessage?.audioMessage?.mimetype === 'audio/ogg; codecs=opus', 'Sound sticker wrapper/audio protobuf round-trip regression.');
assert(soundStickerRoundTrip.audioStickerMessage?.message?.stickerMessage?.audioMessage?.seconds === 1, 'Native WAProto must preserve the integer AudioMessage duration during round-trip.');
const normalizedSoundSticker = normalizeMessageContent(soundStickerRoundTrip);
assert(normalizedSoundSticker?.stickerMessage?.audioMessage?.mimetype === 'audio/ogg; codecs=opus', 'Baileys must normalize audioStickerMessage to stickerMessage without a SkyVerse protobuf patch.');
assert(typeof downloadResolvedMedia === 'function', 'Central media downloader export is missing.');
assert(typeof resolveMediaTarget === 'function', 'Media target resolver export is missing.');

const economyDirectory = await mkdtemp(join(tmpdir(), 'skyverse-economy-smoke-'));
const economyDatabase = await createDatabase(join(economyDirectory, 'economy.sqlite'), { info() {}, debug() {}, warn() {}, error() {} });
try {
  migrateEconomySchema(economyDatabase);
  migrateGameSchema(economyDatabase);
  migrateReminderSchema(economyDatabase);
  const reminderService = createReminderService(economyDatabase);
  const reminderNow = Date.now();
  const reminder = reminderService.create({
    userJid: 'reminder-smoke@s.whatsapp.net',
    chatId: 'reminder-smoke@s.whatsapp.net',
    message: 'Smoke reminder',
    dueAt: reminderNow + 60_000,
    now: reminderNow,
  });
  assert(reminderService.getPendingById(reminder.id)?.message === 'Smoke reminder', 'Reminder indexed lookup failed.');
  assert(reminderService.list('reminder-smoke@s.whatsapp.net').length === 1, 'Reminder list failed.');
  assert(reminderService.cancel(reminder.id.slice(0, 8), 'reminder-smoke@s.whatsapp.net') === reminder.id, 'Reminder cancellation did not return the exact cancelled ID.');
  assert(reminderService.getPendingById(reminder.id) === null, 'Cancelled reminder remained pending.');
  for (let index = 0; index < 10; index += 1) {
    reminderService.create({
      userJid: 'reminder-cap@s.whatsapp.net',
      chatId: 'reminder-cap@s.whatsapp.net',
      message: 'Reminder ' + index,
      dueAt: reminderNow + 120_000 + index,
      now: reminderNow,
    });
  }
  let reminderCapRejected = false;
  try {
    reminderService.create({
      userJid: 'reminder-cap@s.whatsapp.net',
      chatId: 'reminder-cap@s.whatsapp.net',
      message: 'Too many reminders',
      dueAt: reminderNow + 180_000,
      now: reminderNow,
    });
  } catch (error) { reminderCapRejected = /maksimal 10/i.test(error?.message ?? ''); }
  assert(reminderCapRejected, 'Reminder service did not enforce the per-user active reminder cap.');
  const economyRepositories = createRepositories(economyDatabase);
  let economyEnsureExecCount = 0;
  const trackedEconomyDatabase = {
    exec(...args) {
      economyEnsureExecCount += 1;
      return economyDatabase.exec(...args);
    },
    get(...args) { return economyDatabase.get(...args); },
    all(...args) { return economyDatabase.all(...args); },
    transaction(callback) { return economyDatabase.transaction(callback); },
    persist() { return economyDatabase.persist(); },
  };
  const economy = new EconomyManager({ repositories: economyRepositories, database: trackedEconomyDatabase });
  const afkLid = '12345@lid';
  const afkPhone = '628123456789@s.whatsapp.net';
  economyRepositories.users.upsert({ jid: afkLid, phoneJid: afkPhone, pushName: 'AFK Alias' });
  const afkService = createAfkService(economyRepositories);
  afkService.set({ senderJid: afkLid }, 'sedang belajar');
  assert(afkService.get({ senderJid: afkPhone })?.reason === 'sedang belajar', 'AFK state was not resolved through a verified PN alias.');
  afkService.clear({ senderJid: afkPhone });
  assert(!afkService.get({ senderJid: afkLid }), 'AFK clear through a verified PN alias did not clear the canonical LID record.');
  assert(!afkService.get({ senderJid: '628123456788@s.whatsapp.net' }), 'AFK alias lookup matched a different phone number.');

  const warningService = createGroupWarningService(economyRepositories);
  const warningGroup = 'smoke-warnings@g.us';
  economyRepositories.settings.set('group-user', warningGroup + ':' + afkPhone, 'warnings', '2');
  assert(warningService.get(warningGroup, [afkLid, afkPhone]) === 2, 'Legacy PN warning count was not found through participant aliases.');
  assert(warningService.add(warningGroup, [afkLid, afkPhone]) === 3, 'Warning count did not increment from legacy alias data.');
  assert(warningService.get(warningGroup, afkLid) === 3, 'Warning count was not synchronized to the LID alias.');
  assert(warningService.remove(warningGroup, [afkLid, afkPhone]) === 2, 'Warning count could not be reduced through the participant aliases.');
  assert(warningService.get(warningGroup, afkLid) === 2, 'Warning count was not synchronized after removal.');
  assert(warningService.reset(warningGroup, [afkLid, afkPhone]) === 0, 'Warning reset failed across aliases.');
  assert(warningService.get(warningGroup, afkLid) === 0, 'Warning reset left a stale LID alias count.');

  const p1 = 'smoke1@s.whatsapp.net';
  const p2 = 'smoke2@s.whatsapp.net';
  assert(economy.getWallet(p1).coins === 100, 'Economy default wallet is not 100 coins.');
  assert(economy.getWallet(p1).limit === 10, 'New wallet must start with 10 daily limits.');
  assert(economyEnsureExecCount === 1, 'A new wallet must be initialized with one SQLite write.');
  const walletWritesAfterInitialization = economyEnsureExecCount;
  assert(economy.getWallet(p1).coins === 100, 'Reading an initialized wallet changed the coin balance.');
  assert(economy.getWallet(p1).limit === 10, 'Reading an initialized wallet changed the daily limit.');
  assert(economyEnsureExecCount === walletWritesAfterInitialization, 'Repeated wallet reads must not execute no-op SQLite writes.');
  const exhaustedLimitUser = 'smoke-limit-exhausted@s.whatsapp.net';
  assert(economy.getWallet(exhaustedLimitUser).limit === 10, 'New economy wallet daily allowance is incorrect.');
  for (let index = 0; index < 10; index += 1) {
    assert(economy.consumeLimit(exhaustedLimitUser).ok, `Daily limit charge ${index + 1} failed.`);
  }
  assert(economy.getWallet(exhaustedLimitUser).limit === 0, 'Daily limit did not reach zero after ten heavy commands.');
  assert(!economy.consumeLimit(exhaustedLimitUser).ok, 'Heavy command was allowed after daily and bonus limits were exhausted.');
  assert(economy.addCoins(exhaustedLimitUser, 100, 'smoke:shop-funding').ok, 'Limit shop fixture funding failed.');
  assert(economy.buyLimit(exhaustedLimitUser, 5).ok, 'Bonus limit purchase after daily exhaustion failed.');
  const purchasedLimitReceipt = economy.consumeLimit(exhaustedLimitUser);
  assert(purchasedLimitReceipt.ok && purchasedLimitReceipt.source === 'bonus', 'Purchased bonus limit was not used after daily allowance ran out.');
  assert(economy.refundLimit(exhaustedLimitUser, purchasedLimitReceipt), 'Purchased bonus limit refund failed.');
  const spent = economy.spendCoins(p1, 10, 'smoke');
  assert(spent.ok && spent.balance === 90, 'Economy debit contract failed.');
  const credit = economy.addCoins(p1, 10, 'smoke');
  assert(credit.ok && credit.added === 10 && credit.balance === 100, 'Economy credit contract failed.');
  const sharedCapUser = 'smoke-shared-income-cap@s.whatsapp.net';
  economy.getWallet(sharedCapUser);
  const sharedCapNow = Date.now();
  const sharedHourly = economy.claimHourly(sharedCapUser, sharedCapNow);
  assert(sharedHourly.ok && sharedHourly.amount === 15, 'Hourly income did not enter the shared daily ledger.');
  const sharedDaily = economy.claimDaily(sharedCapUser, sharedCapNow);
  assert(sharedDaily.ok && sharedDaily.amount === 80, 'Daily income did not enter the shared daily ledger.');
  const sharedAttendance = economy.addIncome(sharedCapUser, 12, 'attendance:smoke');
  assert(sharedAttendance.ok && sharedAttendance.added === 12, 'Attendance income did not enter the shared daily ledger.');
  assert(economy.createCode({ code: 'SHAREDCAP', amount: 250, maxUses: 1, createdBy: 'owner' }).ok, 'Shared-cap redeem fixture could not be created.');
  const sharedRedeem = economy.redeem(sharedCapUser, 'SHAREDCAP');
  assert(sharedRedeem.ok && sharedRedeem.amount === 193 && sharedRedeem.capped, 'Redeem did not receive only the remaining shared daily allowance.');
  const sharedGameAfterCap = economy.addCoinsOnce(sharedCapUser, 5, 'game:smoke:win', 'smoke:shared-cap-game');
  assert(!sharedGameAfterCap.ok && sharedGameAfterCap.reason === 'daily_cap', 'Mini-game reward bypassed the shared daily income cap.');
  nodeAssert.equal(economyDatabase.get('SELECT amount FROM economy_daily_income WHERE user_jid=? AND income_day=?', [sharedCapUser, getEconomyDay(sharedCapNow)]).amount, 300,
    'Shared daily income ledger did not stop exactly at the configured cap.');
  const gameRewardKey = 'smoke:game-reward:once';
  const gameRewardBefore = economy.getWallet(p1).coins;
  const gameRewardFirst = economy.addCoinsOnce(p1, 7, 'game:smoke:win', gameRewardKey);
  const gameRewardDuplicate = economy.addCoinsOnce(p1, 7, 'game:smoke:win', gameRewardKey);
  assert(gameRewardFirst.ok && gameRewardFirst.added === 7, 'First idempotent game reward credit failed.');
  assert(!gameRewardDuplicate.ok && gameRewardDuplicate.duplicate, 'Duplicate game reward claim was not rejected.');
  nodeAssert.equal(economy.getWallet(p1).coins, gameRewardBefore + 7, 'Duplicate game reward claim credited Coin more than once.');
  nodeAssert.equal(economyDatabase.get('SELECT COUNT(*) AS count FROM economy_transactions WHERE idempotency_key=?', [gameRewardKey]).count, 1, 'Idempotent game reward ledger contains more than one claim.');

  const rollbackGameRewardKey = 'smoke:game-reward:rollback';
  const rollbackGameRewardBefore = economy.getWallet(p1).coins;
  economyDatabase.exec("CREATE TRIGGER smoke_abort_game_reward BEFORE INSERT ON economy_transactions WHEN NEW.idempotency_key='smoke:game-reward:rollback' BEGIN SELECT RAISE(ABORT, 'forced game reward ledger failure'); END");
  let gameRewardRollbackObserved = false;
  try { economy.addCoinsOnce(p1, 11, 'game:smoke:win', rollbackGameRewardKey); }
  catch (error) { gameRewardRollbackObserved = /forced game reward ledger failure/i.test(error?.message ?? ''); }
  economyDatabase.exec('DROP TRIGGER smoke_abort_game_reward');
  assert(gameRewardRollbackObserved, 'Game reward ledger failure was not surfaced.');
  nodeAssert.equal(economy.getWallet(p1).coins, rollbackGameRewardBefore, 'Failed game reward credit did not roll back the Coin balance.');
  nodeAssert.equal(economy.addCoinsOnce(p1, 11, 'game:smoke:win', rollbackGameRewardKey).ok, true, 'Game reward could not be retried after transaction rollback.');
  nodeAssert.equal(economy.getWallet(p1).coins, rollbackGameRewardBefore + 11, 'Retried game reward did not credit exactly once.');

  const hourly = economy.claimHourly(p1, Date.now());
  assert(hourly.ok && hourly.amount === 15, 'Hourly claim contract failed.');
  const daily = economy.claimDaily(p1, Date.now());
  assert(daily.ok && daily.streak === 1 && daily.amount === 80, 'Daily claim/streak contract failed.');
  const limitReceipt = economy.consumeLimit(p1);
  assert(limitReceipt.ok, 'Daily limit consumption failed.');
  assert(economy.refundLimit(p1, limitReceipt), 'A valid limit receipt was not refunded.');
  assert(!economy.refundLimit(p1, limitReceipt), 'A limit receipt was refunded more than once.');
  assert(!economy.refundLimit(p1, { ok: true, source: 'bonus' }), 'A forged limit receipt was accepted.');
  const staleDailyReceipt = economy.consumeLimit(p1);
  assert(staleDailyReceipt.ok && staleDailyReceipt.source === 'daily', 'Daily allowance receipt was not created.');
  economyDatabase.exec("UPDATE economy_wallets SET last_daily_reset='2000-01-01' WHERE user_jid=?", [p1]);
  assert(economy.refundLimit(p1, staleDailyReceipt), 'A stale daily reservation was not closed after reset.');
  assert(economyDatabase.get('SELECT daily_limit FROM economy_wallets WHERE user_jid=?', [p1]).daily_limit === 9, 'A stale daily limit refund increased the new allowance.');
  assert(economy.buyLimit(p1, 5).ok, 'Limit shop purchase failed.');
  assert(economy.addCoins(p1, 100, 'smoke:transfer-funding').ok, 'Transfer fixture funding failed.');
  const feeTransfer = economy.transfer(p1, p2, 100);
  assert(feeTransfer.ok && feeTransfer.fee === 5 && feeTransfer.totalDebit === 105,
    'Transfer must charge a 5% fee in addition to the recipient amount.');
  nodeAssert.equal(economy.getWallet(p1).coins, feeTransfer.balance, 'Transfer sender balance must include the fee deduction.');
  nodeAssert.equal(economy.getWallet(p2).coins, 200, 'Recipient must receive the requested amount without the fee.');
  for (const invalidAmount of [100.5, -100, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '100.5', '-100', 'NaN']) {
    assert(!economy.transfer(p1, p2, invalidAmount).ok, 'Transfer accepted an invalid amount: ' + String(invalidAmount));
  }
  assert(economy.transfer(p1, p1, 100).reason === 'self', 'Transfer to the same account must be rejected.');
  const botAccount = 'skyverse-bot@s.whatsapp.net';
  economyRepositories.users.upsert({ jid: botAccount, isBot: true });
  assert(economy.transfer(p1, botAccount, 100).reason === 'bot', 'Transfer to a stored bot account must be rejected.');
  assert(economy.transfer(p1, 'not-a-jid', 100).reason === 'recipient', 'Transfer to an invalid recipient JID must be rejected.');
  assert(!economy.addCoins(p1, 12.5, 'smoke:invalid-decimal').ok, 'Economy manager must reject decimal credit amounts.');
  assert(!economy.addCoins(p1, -12, 'smoke:invalid-negative').ok, 'Economy manager must reject negative credit amounts.');
  assert(!economy.addCoins(p1, Number.MAX_SAFE_INTEGER + 1, 'smoke:invalid-overflow').ok, 'Economy manager must reject overflow credit amounts.');
  assert(!economyRepositories.economy.credit({ userJid: p1, amount: 1.5 }).ok, 'Repository credit must reject decimal amounts.');
  assert(!economyRepositories.economy.credit({ userJid: p1, amount: -1 }).ok, 'Repository credit must reject negative amounts.');
  assert(!economyRepositories.economy.credit({ userJid: p1, amount: NaN }).ok, 'Repository credit must reject NaN amounts.');
  assert(!economyRepositories.economy.credit({ userJid: p1, amount: Number.MAX_SAFE_INTEGER + 1 }).ok,
    'Repository credit must reject overflow amounts.');
  nodeAssert.throws(() => economyRepositories.economy.creditOnce({
    userJid: p1, amount: 1.25, reason: 'smoke:invalid-once', idempotencyKey: 'smoke-invalid-once',
  }), /invalid/i, 'Repository idempotent credit must reject decimal amounts.');
  assert(!economyRepositories.economy.debit({ userJid: p1, amount: -1 }).ok,
    'Repository debit must reject negative amounts.');
  assert(!economyRepositories.economy.debit({ userJid: p1, amount: NaN }).ok,
    'Repository debit must reject NaN amounts.');
  nodeAssert.throws(() => economyRepositories.users.updateWallet(p1, { coins: 1.5 }),
    /safe integer/i, 'Wallet repository must reject decimal balances.');
  nodeAssert.throws(() => economyRepositories.economy.transfer({
    userJid: p1, type: 'test', amount: 1.5, balanceAfter: 1,
  }), /safe integer/i, 'Repository transaction writer must reject decimal amounts.');

  const raceSender = 'smoke-transfer-race@s.whatsapp.net';
  const raceReceiver = 'smoke-transfer-target@s.whatsapp.net';
  economy.getWallet(raceSender);
  economy.getWallet(raceReceiver);
  economyDatabase.exec('UPDATE users SET coins=0 WHERE jid=?', [raceSender]);
  assert(economy.addCoins(raceSender, 1000, 'smoke:transfer-race').ok, 'Transfer race sender funding failed.');
  const raceTransfers = Array.from({ length: 25 }, () => economy.transfer(raceSender, raceReceiver, 100));
  nodeAssert.equal(raceTransfers.filter((entry) => entry.ok).length, 9, 'Concurrent-style transfers overspent the sender wallet after applying fees.');
  nodeAssert.equal(economy.getWallet(raceSender).coins, 55, 'Transfer race sender balance is inconsistent after fees.');
  nodeAssert.equal(economy.getWallet(raceReceiver).coins, 1000, 'Transfer race recipient balance is inconsistent after fees.');
  nodeAssert.equal(
    economyDatabase.get("SELECT COUNT(*) AS count FROM economy_transactions WHERE user_jid=? AND type='transfer_out'", [raceSender]).count,
    9,
    'Transfer race ledger entries do not match successful transfers.',
  );

  const rollbackSender = 'smoke-transfer-rollback@s.whatsapp.net';
  const rollbackReceiver = 'smoke-transfer-rollback-target@s.whatsapp.net';
  economy.getWallet(rollbackSender);
  economy.getWallet(rollbackReceiver);
  economyDatabase.exec('UPDATE users SET coins=0 WHERE jid=?', [rollbackSender]);
  assert(economy.addCoins(rollbackSender, 500, 'smoke:transfer-rollback').ok, 'Transfer rollback fixture funding failed.');
  economyDatabase.exec("CREATE TRIGGER smoke_abort_transfer_in BEFORE INSERT ON economy_transactions WHEN NEW.type='transfer_in' BEGIN SELECT RAISE(ABORT, 'forced transfer ledger failure'); END");
  let transferRollbackObserved = false;
  try { economy.transfer(rollbackSender, rollbackReceiver, 100); }
  catch (error) { transferRollbackObserved = /forced transfer ledger failure/i.test(error?.message ?? ''); }
  economyDatabase.exec('DROP TRIGGER smoke_abort_transfer_in');
  assert(transferRollbackObserved, 'Transfer ledger failure was not surfaced.');
  nodeAssert.equal(economy.getWallet(rollbackSender).coins, 500, 'Failed transfer did not roll back sender debit.');
  nodeAssert.equal(economy.getWallet(rollbackReceiver).coins, 100, 'Failed transfer did not roll back recipient credit.');
  nodeAssert.equal(economyDatabase.get("SELECT COUNT(*) AS count FROM economy_transactions WHERE user_jid=? AND type='transfer_out'", [rollbackSender]).count, 0, 'Failed transfer left a partial ledger entry.');

  const shopRollbackUser = 'smoke-shop-rollback@s.whatsapp.net';
  economy.getWallet(shopRollbackUser);
  assert(economy.addCoins(shopRollbackUser, 500, 'smoke:shop-rollback').ok, 'Shop rollback fixture funding failed.');
  const shopRollbackBefore = economy.getWallet(shopRollbackUser);
  economyDatabase.exec("CREATE TRIGGER smoke_abort_shop_ledger BEFORE INSERT ON economy_transactions WHEN NEW.reason='shop:limit' BEGIN SELECT RAISE(ABORT, 'forced shop ledger failure'); END");
  let shopRollbackObserved = false;
  try { economy.buyLimit(shopRollbackUser, 5); }
  catch (error) { shopRollbackObserved = /forced shop ledger failure/i.test(error?.message ?? ''); }
  economyDatabase.exec('DROP TRIGGER smoke_abort_shop_ledger');
  const shopRollbackAfter = economy.getWallet(shopRollbackUser);
  assert(shopRollbackObserved, 'Shop ledger failure was not surfaced.');
  nodeAssert.equal(shopRollbackAfter.coins, shopRollbackBefore.coins, 'Failed shop purchase did not roll back Coin debit.');
  nodeAssert.equal(shopRollbackAfter.bonusLimit, shopRollbackBefore.bonusLimit, 'Failed shop purchase did not roll back bonus Limit credit.');

  const redeemRaceCode = 'SMOKERACE';
  const redeemRaceUsers = ['smoke-redeem-race-a@s.whatsapp.net', 'smoke-redeem-race-b@s.whatsapp.net'];
  assert(economy.createCode({ code: redeemRaceCode, amount: 75, maxUses: 1, createdBy: 'owner' }).ok, 'Redeem race fixture could not be created.');
  const redeemRaceResults = redeemRaceUsers.map((userId) => economy.redeem(userId, redeemRaceCode));
  nodeAssert.equal(redeemRaceResults.filter((entry) => entry.ok).length, 1, 'A single-use redeem code was redeemed more than once.');
  nodeAssert.equal(economyDatabase.get('SELECT uses FROM economy_redeem_codes WHERE code=?', [redeemRaceCode]).uses, 1, 'Redeem code usage count diverged from successful claims.');
  nodeAssert.equal(economyDatabase.get('SELECT COUNT(*) AS count FROM economy_redeem_uses WHERE code=?', [redeemRaceCode]).count, 1, 'Redeem usage ledger contains duplicate claims.');

  const redeemRollbackCode = 'SMOKEROLLBACK';
  const redeemRollbackUser = 'smoke-redeem-rollback@s.whatsapp.net';
  economy.getWallet(redeemRollbackUser);
  assert(economy.createCode({ code: redeemRollbackCode, amount: 90, maxUses: 1, createdBy: 'owner' }).ok, 'Redeem rollback fixture could not be created.');
  const redeemRollbackBefore = economy.getWallet(redeemRollbackUser).coins;
  economyDatabase.exec("CREATE TRIGGER smoke_abort_redeem_ledger BEFORE INSERT ON economy_transactions WHEN NEW.reason='redeem:SMOKEROLLBACK' BEGIN SELECT RAISE(ABORT, 'forced redeem ledger failure'); END");
  let redeemRollbackObserved = false;
  try { economy.redeem(redeemRollbackUser, redeemRollbackCode); }
  catch (error) { redeemRollbackObserved = /forced redeem ledger failure/i.test(error?.message ?? ''); }
  economyDatabase.exec('DROP TRIGGER smoke_abort_redeem_ledger');
  assert(redeemRollbackObserved, 'Redeem ledger failure was not surfaced.');
  nodeAssert.equal(economy.getWallet(redeemRollbackUser).coins, redeemRollbackBefore, 'Failed redeem did not roll back the Coin credit.');
  nodeAssert.equal(economyDatabase.get('SELECT uses FROM economy_redeem_codes WHERE code=?', [redeemRollbackCode]).uses, 0, 'Failed redeem consumed a code use.');
  nodeAssert.equal(economyDatabase.get('SELECT COUNT(*) AS count FROM economy_redeem_uses WHERE code=?', [redeemRollbackCode]).count, 0, 'Failed redeem left a usage ledger entry.');
  const cappedUser = 'smoke-cap@s.whatsapp.net';
  economy.getWallet(cappedUser);
  economyDatabase.exec('UPDATE users SET coins=? WHERE jid=?', [Number.MAX_SAFE_INTEGER - 5, cappedUser]);
  const cappedCredit = economy.addCoins(cappedUser, 10, 'smoke:cap');
  assert(!cappedCredit.ok && cappedCredit.reason === 'balance_limit', 'Coin credit beyond MAX_SAFE_INTEGER was not rejected.');
  assert(economy.getWallet(cappedUser).coins === Number.MAX_SAFE_INTEGER - 5, 'Rejected coin credit changed the account balance.');
  economyDatabase.exec('UPDATE economy_wallets SET bonus_limit=? WHERE user_jid=?', [Number.MAX_SAFE_INTEGER, cappedUser]);
  const cappedLimitAdd = economy.addLimit(cappedUser, 1);
  assert(!cappedLimitAdd.ok && cappedLimitAdd.reason === 'balance_limit', 'Bonus limit addition beyond the safe total was not rejected.');
  const cappedLimitPurchase = economy.buyLimit(cappedUser, 5);
  assert(!cappedLimitPurchase.ok && cappedLimitPurchase.reason === 'balance_limit', 'Limit shop purchase beyond the safe total was not rejected.');
  assert(economy.getWallet(cappedUser).coins === Number.MAX_SAFE_INTEGER - 5, 'Rejected limit purchase debited Coin.');
  economyDatabase.exec('UPDATE economy_wallets SET bonus_limit=0 WHERE user_jid=?', [cappedUser]);
  economyDatabase.exec('UPDATE users SET coins=? WHERE jid=?', [Number.MAX_SAFE_INTEGER + 1, cappedUser]);
  const unsafeDebit = economy.spendCoins(cappedUser, 10, 'smoke:unsafe-debit');
  assert(!unsafeDebit.ok, 'Coin debit accepted a legacy balance above MAX_SAFE_INTEGER.');
  assert(economy.getWallet(cappedUser).coins === Number.MAX_SAFE_INTEGER + 1, 'Rejected unsafe debit changed the balance.');
  economyDatabase.exec('UPDATE users SET coins=? WHERE jid=?', [Number.MAX_SAFE_INTEGER - 5, cappedUser]);
  const cappedHourly = economy.claimHourly(cappedUser, Date.now());
  assert(!cappedHourly.ok && cappedHourly.reason === 'balance_limit', 'Hourly reward beyond MAX_SAFE_INTEGER was not rejected.');
  const cappedDaily = economy.claimDaily(cappedUser, Date.now());
  assert(!cappedDaily.ok && cappedDaily.reason === 'balance_limit', 'Daily reward beyond MAX_SAFE_INTEGER was not rejected.');
  const transferSender = 'smoke-transfer@s.whatsapp.net';
  economy.getWallet(transferSender);
  assert(economy.addCoins(transferSender, 1000, 'smoke:transfer').ok, 'Transfer sender fixture could not be funded.');
  const senderBeforeRejectedTransfer = economy.getWallet(transferSender).coins;
  const rejectedTransfer = economy.transfer(transferSender, cappedUser, 100);
  assert(!rejectedTransfer.ok && rejectedTransfer.reason === 'recipient_balance_limit', 'Transfer beyond recipient MAX_SAFE_INTEGER was not rejected.');
  assert(economy.getWallet(transferSender).coins === senderBeforeRejectedTransfer, 'Rejected transfer debited the sender.');
  assert(economy.createCode({ code: 'CAPREDEEM', amount: 50, maxUses: 1, createdBy: 'owner' }).ok, 'Capped redeem fixture could not be created.');
  const cappedRedeem = economy.redeem(cappedUser, 'CAPREDEEM');
  assert(!cappedRedeem.ok && cappedRedeem.reason === 'balance_limit', 'Redeem beyond MAX_SAFE_INTEGER was not rejected.');
  assert(economyDatabase.get('SELECT uses FROM economy_redeem_codes WHERE code=?', ['CAPREDEEM']).uses === 0, 'Rejected redeem consumed a code use.');
  assert(economy.createCode({ code: 'SMOKETEST', amount: 50, maxUses: 2, createdBy: 'owner' }).ok, 'Redeem code creation failed.');
  assert(!economy.createCode({ code: 'OVERSIZE', amount: Number.MAX_SAFE_INTEGER, maxUses: 1, createdBy: p1 }).ok, 'Redeem code reward limit was not enforced.');
  assert(economy.redeem(p2, 'SMOKETEST').ok, 'Redeem code claim failed.');
  economy.touchGroupMember('smoke-group@g.us', p1);
  economy.touchGroupMember('smoke-group@g.us', p2);
  assert(economy.leaderboard('smoke-group@g.us').length === 2, 'Group leaderboard membership failed.');
  const atomicGameUser = 'smoke-atomic-game@s.whatsapp.net';
  economy.getWallet(atomicGameUser);
  const atomicGameNow = Date.now();
  assert(economyRepositories.games.startSession({
    chatId: 'smoke-atomic-game@g.us',
    game: 'quiz',
    starterJid: atomicGameUser,
    answer: 'atomic',
    payload: { prompt: 'Atomicity test' },
    expiresAt: atomicGameNow + 60_000,
    now: atomicGameNow,
  }).ok, 'Atomic game fixture session could not be created.');
  assert(economyRepositories.games.setSessionMessageId('smoke-atomic-game@g.us', 'ATOMIC-GAME-MSG'), 'Atomic game fixture message ID could not be stored.');
  const atomicGameBefore = economy.getWallet(atomicGameUser).coins;
  const atomicWin = economyRepositories.games.completeWin({
    chatId: 'smoke-atomic-game@g.us',
    messageId: 'ATOMIC-GAME-MSG',
    userJid: atomicGameUser,
    points: 10,
    reward: 17,
    now: atomicGameNow + 1,
  });
  assert(atomicWin.ok && atomicWin.credit.ok, 'Atomic game win did not complete with a Coin reward.');
  nodeAssert.equal(atomicWin.score.points, 10, 'Atomic game score was not committed.');
  nodeAssert.equal(economy.getWallet(atomicGameUser).coins, atomicGameBefore + 17, 'Atomic game Coin reward was not committed.');
  nodeAssert.equal(economyRepositories.games.getSession('smoke-atomic-game@g.us', { includeExpired: true }), null, 'Atomic game session was not consumed.');
  const duplicateAtomicWin = economyRepositories.games.completeWin({
    chatId: 'smoke-atomic-game@g.us',
    messageId: 'ATOMIC-GAME-MSG',
    userJid: atomicGameUser,
    points: 10,
    reward: 17,
    now: atomicGameNow + 2,
  });
  assert(!duplicateAtomicWin.ok, 'A completed game session awarded a duplicate reward.');
  nodeAssert.equal(economy.getWallet(atomicGameUser).coins, atomicGameBefore + 17, 'Duplicate game completion changed the Coin balance.');
  nodeAssert.equal(economyDatabase.get("SELECT wins FROM game_scores WHERE user_jid=? AND game='quiz'", [atomicGameUser]).wins, 1, 'Duplicate game completion incremented the score twice.');

  const rollbackGameUser = 'smoke-atomic-game-rollback@s.whatsapp.net';
  economy.getWallet(rollbackGameUser);
  const rollbackGameNow = Date.now();
  assert(economyRepositories.games.startSession({
    chatId: 'smoke-atomic-game-rollback@g.us',
    game: 'quiz',
    starterJid: rollbackGameUser,
    answer: 'rollback',
    payload: { prompt: 'Atomic rollback test' },
    expiresAt: rollbackGameNow + 60_000,
    now: rollbackGameNow,
  }).ok, 'Atomic game rollback fixture session could not be created.');
  assert(economyRepositories.games.setSessionMessageId('smoke-atomic-game-rollback@g.us', 'ATOMIC-GAME-ROLLBACK-MSG'), 'Atomic game rollback fixture message ID could not be stored.');
  const rollbackGameBalance = economy.getWallet(rollbackGameUser).coins;
  economyDatabase.exec("CREATE TRIGGER smoke_abort_game_reward BEFORE INSERT ON economy_transactions WHEN NEW.reason='game:quiz:win' BEGIN SELECT RAISE(ABORT, 'forced game reward ledger failure'); END");
  let atomicGameRewardRollbackObserved = false;
  try {
    economyRepositories.games.completeWin({
      chatId: 'smoke-atomic-game-rollback@g.us',
      messageId: 'ATOMIC-GAME-ROLLBACK-MSG',
      userJid: rollbackGameUser,
      points: 10,
      reward: 17,
      now: rollbackGameNow + 1,
    });
  } catch (error) {
    atomicGameRewardRollbackObserved = /forced game reward ledger failure/i.test(error?.message ?? '');
  }
  economyDatabase.exec('DROP TRIGGER smoke_abort_game_reward');
  assert(atomicGameRewardRollbackObserved, 'Game reward ledger failure was not surfaced.');
  assert(economyRepositories.games.getSession('smoke-atomic-game-rollback@g.us', { includeExpired: true }), 'Failed game reward transaction deleted the active session.');
  nodeAssert.equal(economy.getWallet(rollbackGameUser).coins, rollbackGameBalance, 'Failed game reward transaction changed the Coin balance.');
  nodeAssert.equal(economyDatabase.get("SELECT COUNT(*) AS count FROM game_scores WHERE user_jid=? AND game='quiz'", [rollbackGameUser]).count, 0, 'Failed game reward transaction partially committed the score.');
  const retriedAtomicWin = economyRepositories.games.completeWin({
    chatId: 'smoke-atomic-game-rollback@g.us',
    messageId: 'ATOMIC-GAME-ROLLBACK-MSG',
    userJid: rollbackGameUser,
    points: 10,
    reward: 17,
    now: rollbackGameNow + 2,
  });
  assert(retriedAtomicWin.ok && retriedAtomicWin.credit.ok, 'Game win could not be retried after an atomic rollback.');
  nodeAssert.equal(economy.getWallet(rollbackGameUser).coins, rollbackGameBalance + 17, 'Retried game reward did not credit exactly once.');

  await economy.persist();
} finally {
  await economyDatabase.close();
  await rm(economyDirectory, { recursive: true, force: true });
}
const bombSession = startBombGame('smoke');
const visibleBomb = getBombGame('smoke');
assert(visibleBomb?.userId === 'smoke', 'Bomb game session contract failed.');
assert(visibleBomb?.gameMessageId === null, 'Bomb game message-id contract failed.');
assert(visibleBomb?.bomb === undefined, 'Bomb location leaked from public session contract.');
assert(visibleBomb?.opened instanceof Set, 'Bomb game opened-state contract failed.');
assert(bombSession?.bomb === undefined, 'Bomb location must remain hidden from the public session.');
assert(guessBomb('smoke', 0).reason === 'invalid', 'Bomb game invalid-input contract failed.');
const bombGuess = guessBomb('smoke', 1);
assert(bombGuess.ok && ['safe', 'lose'].includes(bombGuess.result), 'Bomb game valid-guess contract failed.');
stopBombGame('smoke');

const mathSession = startMathQuiz('smoke', { chatId: 'smoke-group@g.us' });
assert(getMathQuiz('smoke')?.answer === mathSession.answer, 'Math quiz session contract failed.');
assert(formatMathQuestion(mathSession).includes('='), 'Math quiz formatter contract failed.');
updateMathQuizMessage('smoke', 'MATH-MSG');
assert(isMathQuizReply('smoke', { chatId: 'smoke-group@g.us', stanzaId: 'MATH-MSG' }), 'Math quiz reply routing failed.');
assert(answerMathQuiz('smoke', mathSession.answer, { chatId: 'smoke-group@g.us' }).result === 'win', 'Math quiz answer contract failed.');
stopMathQuiz('smoke');

const p1 = '111111111111111@s.whatsapp.net';
const p2 = '222222222222222@s.whatsapp.net';
const testNow = Date.now();
assert(TICTACTOE_CHALLENGE_TIMEOUT_MS === 60_000 && TICTACTOE_TURN_TIMEOUT_MS === 5 * 60_000, 'Tic-Tac-Toe timeout policy regression.');
const challenge = createTicTacToeChallenge('smoke-ttt-invite', { player1: p1, player2: p2, now: testNow });
assert(challenge?.expiresAt === testNow + 60_000, 'Tic-Tac-Toe challenge expiry was not created.');
assert(getTicTacToe('smoke-ttt-invite') === null, 'Tic-Tac-Toe must not start before opponent acceptance.');
assert(startTicTacToe('smoke-ttt-other-chat', { player1: p1, player2: p2, player2Bot: true, now: testNow }) === null, 'Players reserved by a pending challenge must not start another game.');
setTicTacToeInviteMessage('smoke-ttt-invite', 'INVITE-MSG');
assert(respondTicTacToeChallenge('smoke-ttt-invite', p1, 'INVITE-MSG', true, testNow).reason === 'not_target', 'Only the invited opponent may accept a challenge.');
const accepted = respondTicTacToeChallenge('smoke-ttt-invite', p2, 'INVITE-MSG', true, testNow);
assert(accepted.ok && accepted.accepted && accepted.game?.turn === p1, 'Tic-Tac-Toe challenge acceptance did not start the game.');
assert(renderBoard(accepted.game.board).includes('4️⃣') && renderBoard(accepted.game.board).includes('7️⃣'), 'Tic-Tac-Toe board rendering contract failed.');
const firstMove = playTicTacToe('smoke-ttt-invite', p1, 1);
assert(firstMove.ok && firstMove.game.lastActionAt >= testNow, 'Tic-Tac-Toe first move contract failed.');
assert(playTicTacToe('smoke-ttt-invite', p1, 2).reason === 'not_your_turn', 'Tic-Tac-Toe turn contract failed.');
assert(playTicTacToe('smoke-ttt-invite', p2, 5).ok, 'Tic-Tac-Toe second move contract failed.');
const attpRenderCountBefore = getAttpRenderStats().renderCount;
const attpFrames = renderAttpFrames('SkyVerse performance test');
nodeAssert.equal(attpFrames.length, 12, 'ATTP must continue rendering all animation frames.');
nodeAssert.ok(attpFrames.every((frame) => Buffer.isBuffer(frame) && frame.length > 0),
  'ATTP frames must remain valid non-empty PNG buffers.');
const attpRenderStats = getAttpRenderStats();
nodeAssert.equal(attpRenderStats.renderCount, attpRenderCountBefore + 1);
nodeAssert.equal(attpRenderStats.frameCount, 12);
nodeAssert.ok(Number.isFinite(attpRenderStats.durationMs) && attpRenderStats.durationMs >= 0);
nodeAssert.equal(attpRenderStats.outputBytes, attpFrames.reduce((total, frame) => total + frame.length, 0));

assert(renderTicTacToe(['X', null, null, null, 'O', null, null, null, null]).length > 100, 'Tic-Tac-Toe Canvas render contract failed.');
assert(surrenderTicTacToe('smoke-ttt-invite', p1).result === 'surrender', 'Tic-Tac-Toe surrender contract failed.');
assert(getTicTacToe('smoke-ttt-invite') === null, 'Tic-Tac-Toe cleanup contract failed.');
const rejectedChallenge = createTicTacToeChallenge('smoke-ttt-reject', { player1: p1, player2: p2, now: testNow + 10 });
setTicTacToeInviteMessage('smoke-ttt-reject', 'REJECT-MSG');
assert(respondTicTacToeChallenge('smoke-ttt-reject', p2, 'REJECT-MSG', false, testNow + 20).accepted === false, 'Tic-Tac-Toe rejection did not cancel the challenge.');
assert(getTicTacToe('smoke-ttt-reject') === null, 'Rejected challenge incorrectly started a game.');
const expiredChallenge = createTicTacToeChallenge('smoke-ttt-expire', { player1: p1, player2: p2, now: testNow + 30 });
assert(expireTicTacToeChallenge('smoke-ttt-expire', expiredChallenge.createdAt, expiredChallenge.expiresAt)?.chatId === 'smoke-ttt-expire', 'Unanswered challenge did not expire.');
const timeoutGame = startTicTacToe('smoke-ttt-timeout', { player1: p1, player2: p2, now: testNow });
assert(expireTicTacToe('smoke-ttt-timeout', timeoutGame.lastActionAt, testNow + TICTACTOE_TURN_TIMEOUT_MS)?.chatId === 'smoke-ttt-timeout', 'Inactive game did not expire.');
assert(getTicTacToe('smoke-ttt-timeout') === null, 'Timed-out game was not cleaned up.');

const rich = createRichMessage({ htmlPayload: '<h1>SkyVerse</h1><p>Hello <b>World</b></p>', actions: [{ text: 'Play', id: 'rich:play' }], trustedSources: ['https://github.com/irhsrykhan01/skyverse'] });
assert(rich.htmlPayload.includes('<h1>SkyVerse</h1>'), 'Rich htmlPayload contract failed.');
assert(rich.text.includes('SkyVerse') && rich.text.includes('Hello World'), 'Rich HTML-to-text contract failed.');
assert(rich.actions[0]?.id === 'rich:play', 'Rich action contract failed.');
assert(htmlToText('<p>A</p><p>B</p>') === 'A\nB', 'Rich HTML formatter regression failed.');

const richGameHtml = '<!DOCTYPE html><html><head><meta http-equiv="Content-Security-Policy" content="default-src ' + "'none'" + '; style-src ' + "'unsafe-inline'" + '; script-src ' + "'unsafe-inline'" + '; connect-src ' + "'none'" + '"></head><body><h1>TIC TAC TOE</h1></body></html>';
const richGameMessage = createRichMessage({ htmlPayload: richGameHtml, text: 'TIC TAC TOE · VS AI' });
const richRelayCalls = [];
const richTestSocket = {
  user: { id: '100000000000000@s.whatsapp.net' },
  relayMessage: async (jid, message, options) => { richRelayCalls.push({ jid, message, options }); },
};
await sendRichMessage(richTestSocket, '120363000000000000@g.us', richGameMessage, { title: 'TIC TAC TOE · VS AI' });
await sendRichMessage(richTestSocket, '628123456789@s.whatsapp.net', richGameMessage, { title: 'TIC TAC TOE · VS AI' });
assert(richRelayCalls.length === 2, 'Rich Response must relay to both group and private chats.');
for (const relay of richRelayCalls) {
  const richWire = encodeRichResponseMessage(relay.message, { htmlPayload: richGameHtml, title: 'TIC TAC TOE · VS AI' });
  assert(richWire.length > 0, 'Rich Response relay payload must have non-empty protobuf bytes.');
  const richDecoded = proto.Message.decode(richWire);
  const richDecodedMessage = richDecoded.botForwardedMessage?.message?.richResponseMessage;
  assert(richDecodedMessage?.messageType === 1, 'Rich Response protobuf messageType was lost.');
  assert(richDecodedMessage?.submessages?.some((item) => item.messageType === 2 && item.messageText === 'TIC TAC TOE · VS AI'), 'Rich Response title submessage was lost.');
  assert(richDecodedMessage?.contextInfo?.isForwarded === true && richDecodedMessage?.contextInfo?.forwardingScore === 1, 'Rich Response forwarding context was lost.');
}

const syntheticPtv = { key: { remoteJid: '120000000000000@g.us', id: 'PTV-SMOKE', fromMe: false }, message: { extendedTextMessage: { contextInfo: { stanzaId: 'PTV-QUOTED', participant: '116000000000000@lid', quotedMessage: { ptvMessage: { url: 'https://example.invalid/ptv.mp4', mimetype: 'video/mp4', fileLength: 12345 } } } } } };
const ptvDescriptor = resolveMediaTarget(syntheticPtv);
assert(ptvDescriptor?.type === 'video', 'PTV regression: ptvMessage was not classified as video.');
assert(ptvDescriptor?.isPTV === true, 'PTV regression: isPTV flag was not preserved.');
assert(ptvDescriptor?.message?.message?.videoMessage, 'PTV regression: ptvMessage was not normalized for downloadMediaMessage.');

const boundedGameBody = await readBoundedResponseBody(new Response(
  new ReadableStream({
    start(controller) { controller.enqueue(Buffer.from('game-image')); controller.close(); },
  }),
), 32);
assert(boundedGameBody.toString() === 'game-image', 'Bounded game response reader must preserve valid small payloads.');

let oversizedGameBodyCancelled = false;
const oversizedGameResponse = new Response(new ReadableStream({
  pull(controller) { controller.enqueue(new Uint8Array(16)); },
  cancel() { oversizedGameBodyCancelled = true; },
}));
let oversizedGameBodyRejected = false;
try { await readBoundedResponseBody(oversizedGameResponse, 8); }
catch (error) { oversizedGameBodyRejected = /melewati batas ukuran/i.test(error?.message ?? ''); }
assert(oversizedGameBodyRejected, 'Oversized game API stream must be rejected.');
assert(oversizedGameBodyCancelled, 'Oversized game API stream must be cancelled before buffering the complete payload.');

console.log(`SkyVerse smoke test passed: ${visibleCommands.length} visible commands + maker providers + multi-provider social downloaders (including Douyin and Kuaishou) + economy + games + Canvas Rich + PTV resolver tests.`);
