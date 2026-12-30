import assert from 'node:assert/strict';
import { resendCachedWhatsAppMessage } from '../message/antidelete-resend.js';
import { isGroupAdminParticipant } from '../message/context.js';
import { resolveUserDisplay } from '../security/user-display.js';
import { markBotInitiatedDelete, isBotInitiatedDelete, clearBotInitiatedDelete } from '../utils/bot-delete-tracker.js';

const destination = '120363000000000000@g.us';
const mediaBuffer = Buffer.from('mock-media-payload');
const logger = { warn() {}, error() {} };

function createSocket() {
  return {
    sent: [],
    relayed: [],
    async sendMessage(jid, payload) {
      this.sent.push({ jid, payload });
      return { key: { remoteJid: jid, id: 'MOCK-SENT' } };
    },
    async relayMessage(jid, message, options) {
      this.relayed.push({ jid, message, options });
      return { key: { remoteJid: jid, id: 'MOCK-RELAY' } };
    },
  };
}

async function resend(payload, options = {}) {
  const socket = createSocket();
  const result = await resendCachedWhatsAppMessage({
    socket,
    destination,
    cached: {
      message: { key: { remoteJid: destination, id: 'ORIGINAL', participant: '628123456789@s.whatsapp.net' }, message: payload },
      isViewOnce: options.isViewOnce ?? false,
    },
    logger,
    downloadMedia: options.downloadMedia ?? (async () => mediaBuffer),
  });
  return { socket, result };
}

const multiline = 'Baris pertama\nBaris kedua\n\nBaris keempat';
const text = await resend({ conversation: multiline });
assert.equal(text.result.sent, true);
assert.equal(text.socket.sent[0].payload.text, multiline, 'Multiline text must preserve every original newline.');
assert.equal(text.socket.sent[0].payload.text.includes('\\n'), false, 'Text must not contain literal backslash-n sequences.');

const extended = await resend({ extendedTextMessage: { text: multiline } });
assert.equal(extended.socket.sent[0].payload.text, multiline, 'Extended text must preserve multiline content.');

for (const [label, payload] of [
  ['view-once image', { imageMessage: { mimetype: 'image/jpeg', caption: 'private image' } }],
  ['view-once video', { videoMessage: { mimetype: 'video/mp4', caption: 'private video' } }],
  ['view-once voice note', { audioMessage: { mimetype: 'audio/ogg; codecs=opus', ptt: true, seconds: 5, waveform: Buffer.from([1, 2, 3]) } }],
]) {
  const { socket, result } = await resend(payload, { isViewOnce: true });
  assert.equal(result.sent, true, label + ' must be resent when safe media recovery succeeds.');
  assert.equal(socket.sent[0].payload.viewOnce, true, label + ' must retain viewOnce=true.');
  assert.ok(!('forward' in socket.sent[0].payload), label + ' must not become a permanent forwarded media.');
  if (payload.audioMessage) {
    assert.equal(socket.sent[0].payload.ptt, true, 'Voice note PTT flag must survive View Once resend.');
    assert.equal(socket.sent[0].payload.seconds, 5);
    assert.deepEqual(socket.sent[0].payload.waveform, Buffer.from([1, 2, 3]));
  }
}

const ordinaryImage = await resend({ imageMessage: { mimetype: 'image/png', caption: 'image caption' } });
assert.equal(ordinaryImage.socket.sent[0].payload.mimetype, 'image/png');
assert.equal(ordinaryImage.socket.sent[0].payload.caption, 'image caption');

const ordinaryVideo = await resend({ videoMessage: { mimetype: 'video/mp4', caption: 'video caption' } });
assert.equal(ordinaryVideo.socket.sent[0].payload.caption, 'video caption');

const gif = await resend({ videoMessage: { mimetype: 'video/mp4', gifPlayback: true } });
assert.equal(gif.socket.sent[0].payload.gifPlayback, true);

const ptv = await resend({ ptvMessage: { mimetype: 'video/mp4' } });
assert.equal(ptv.socket.sent[0].payload.ptv, true);

const audio = await resend({ audioMessage: { mimetype: 'audio/mpeg', ptt: false, seconds: 8 } });
assert.equal(audio.socket.sent[0].payload.ptt, false);
assert.equal(audio.socket.sent[0].payload.seconds, 8);

for (const [label, payload] of [
  ['sticker', { stickerMessage: { mimetype: 'image/webp', isAnimated: true } }],
  ['sound sticker', { audioStickerMessage: { message: { stickerMessage: { mimetype: 'image/webp' }, audioMessage: { ptt: true } } } }],
  ['contact', { contactMessage: { displayName: 'Smoke User', vcard: 'BEGIN:VCARD\\nEND:VCARD' } }],
  ['contacts array', { contactsArrayMessage: { contacts: [{ displayName: 'Smoke User', vcard: 'BEGIN:VCARD\\nEND:VCARD' }] } }],
  ['location', { locationMessage: { degreesLatitude: -6.2, degreesLongitude: 106.8, name: 'Smoke place', address: 'Central Java' } }],
  ['live location', { liveLocationMessage: { degreesLatitude: -6.2, degreesLongitude: 106.8, caption: 'Live place' } }],
  ['poll v1', { pollCreationMessage: { name: 'Question', options: [{ optionName: 'A' }, { optionName: 'B' }] } }],
  ['poll v2', { pollCreationMessageV2: { name: 'Question', options: [{ optionName: 'A' }] } }],
  ['poll v3', { pollCreationMessageV3: { name: 'Question', options: [{ optionName: 'A' }] } }],
]) {
  const { socket, result } = await resend(payload);
  assert.equal(result.sent, true, label + ' must be resent.');
  assert.equal(socket.relayed.length, 1, label + ' must preserve native payload using relay.');
  assert.deepEqual(socket.relayed[0].message, payload, label + ' payload must remain intact.');
}

const document = await resend({
  documentWithCaptionMessage: {
    message: { documentMessage: { mimetype: 'application/pdf', fileName: 'report.pdf', caption: 'Quarterly report' } },
  },
});
assert.equal(document.socket.sent[0].payload.fileName, 'report.pdf');
assert.equal(document.socket.sent[0].payload.mimetype, 'application/pdf');
assert.equal(document.socket.sent[0].payload.caption, 'Quarterly report');

const failedViewOnceSocket = createSocket();
const failedViewOnce = await resendCachedWhatsAppMessage({
  socket: failedViewOnceSocket,
  destination,
  cached: { isViewOnce: true, message: { key: { id: 'FAILED-VO' }, message: { imageMessage: { viewOnce: true, mimetype: 'image/jpeg' } } } },
  logger,
  downloadMedia: async () => { throw new Error('media expired'); },
});
assert.equal(failedViewOnce.sent, false);
assert.equal(failedViewOnceSocket.sent.length, 0, 'Failed View Once must never be resent as permanent media.');
assert.equal(failedViewOnceSocket.relayed.length, 0, 'Failed View Once must not use unsafe relay fallback.');

const noCacheSocket = createSocket();
const noCache = await resendCachedWhatsAppMessage({ socket: noCacheSocket, destination, cached: null, logger });
assert.equal(noCache.sent, false, 'Missing cache must return a safe result.');
assert.equal(noCacheSocket.sent.length, 0);

const oversizedSocket = createSocket();
const oversized = await resendCachedWhatsAppMessage({
  socket: oversizedSocket,
  destination,
  cached: { message: { key: { id: 'OVERSIZED' }, message: { imageMessage: { mimetype: 'image/jpeg' } } } },
  logger,
  downloadMedia: async () => Buffer.alloc(16 * 1024 * 1024 + 1),
});
assert.equal(oversized.sent, false);
assert.equal(oversizedSocket.sent.length, 0, 'Oversized media must not be sent.');

const lid = '120788002808007@lid';
const pn = '628123456789@s.whatsapp.net';
assert.equal(isGroupAdminParticipant([{ id: pn, admin: 'admin' }], lid, pn), true,
  'Admin lookup must match LID sender against PN-only group metadata when both aliases are supplied.');
assert.equal(isGroupAdminParticipant([{ id: pn, admin: 'admin' }], pn), true);
assert.equal(isGroupAdminParticipant([{ id: pn, admin: null }], lid, pn), false);

const display = resolveUserDisplay({ jid: lid, phoneJid: pn, lidMapping: { pn_jid: pn } });
assert.ok(display.label.includes('+62') || display.label.includes('628'), 'LID display must resolve to a phone identity.');
assert.equal(display.label.includes(lid.split('@')[0]), false, 'Raw LID must not appear in the sender label.');

const moderationChat = '120363000000000000@g.us';
assert.equal(markBotInitiatedDelete(moderationChat, 'MODERATION-DELETE'), true);
assert.equal(isBotInitiatedDelete(moderationChat, 'MODERATION-DELETE'), true,
  'Moderation-initiated deletion must be marked for anti-delete suppression.');
clearBotInitiatedDelete(moderationChat, 'MODERATION-DELETE');
assert.equal(isBotInitiatedDelete(moderationChat, 'MODERATION-DELETE'), false);

const unhandled = [];
const onUnhandled = (reason) => unhandled.push(reason);
process.on('unhandledRejection', onUnhandled);
try {
  const safeSocket = createSocket();
  const missingResult = await resendCachedWhatsAppMessage({ socket: safeSocket, destination, cached: undefined, logger });
  assert.equal(missingResult.sent, false);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(unhandled.length, 0, 'Missing cache must not create unhandled rejections.');
} finally {
  process.off('unhandledRejection', onUnhandled);
}

console.log('Anti-delete smoke passed: text, media, View Once privacy, native relay types, LID/PN admin matching, bot moderation suppression, cache bounds, and safe missing-cache handling.');
