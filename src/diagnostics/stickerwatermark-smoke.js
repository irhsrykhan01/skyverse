import assert from 'node:assert/strict';
import { getAudioStickerParts } from '../commands/sticker/stickerwatermark.js';
import { createRecentMessageCache, unwrapWhatsAppMessage, isViewOnceWhatsAppMessage } from '../platform/whatsapp/message-cache.js';
import { resendCachedWhatsAppMessage } from '../message/antidelete-resend.js';

const visual = {
  mediaKey: Buffer.from('visual-media-key'),
  mimetype: 'image/webp',
  isAnimated: true,
};
const audio = {
  mediaKey: Buffer.from('audio-media-key'),
  mimetype: 'audio/ogg; codecs=opus',
  seconds: 3,
};
function commandMessage(quotedMessage) {
  return {
    message: {
      extendedTextMessage: {
        text: '.stickerwatermark SkyVerse',
        contextInfo: { quotedMessage },
      },
    },
  };
}

const cases = [
  {
    name: 'legacy stickerMessage.audioMessage field',
    quoted: { stickerMessage: { ...visual, audioMessage: audio } },
    expectedSticker: (quoted) => quoted.stickerMessage,
    expectedAudio: (quoted) => quoted.stickerMessage.audioMessage,
    wrapper: 'stickerMessage',
  },
  {
    name: 'audioStickerMessage.message with sibling sticker and audio fields',
    quoted: { audioStickerMessage: { message: { stickerMessage: visual, audioMessage: audio } } },
    expectedSticker: (quoted) => quoted.audioStickerMessage.message.stickerMessage,
    expectedAudio: (quoted) => quoted.audioStickerMessage.message.audioMessage,
    wrapper: 'audioStickerMessage',
  },
  {
    name: 'direct audioStickerMessage with sibling sticker and audio fields',
    quoted: { audioStickerMessage: { stickerMessage: visual, audioMessage: audio } },
    expectedSticker: (quoted) => quoted.audioStickerMessage.stickerMessage,
    expectedAudio: (quoted) => quoted.audioStickerMessage.audioMessage,
    wrapper: 'audioStickerMessage',
  },
  {
    name: 'audioStickerMessage.message with audio nested in stickerMessage',
    quoted: { audioStickerMessage: { message: { stickerMessage: { ...visual, audioMessage: audio } } } },
    expectedSticker: (quoted) => quoted.audioStickerMessage.message.stickerMessage,
    expectedAudio: (quoted) => quoted.audioStickerMessage.message.stickerMessage.audioMessage,
    wrapper: 'audioStickerMessage',
  },
];

for (const item of cases) {
  const result = getAudioStickerParts(commandMessage(item.quoted));
  assert.ok(result, item.name + ': sound sticker must be detected');
  assert.equal(result.stickerMessage, item.expectedSticker(item.quoted), item.name + ': visual payload must be preserved');
  assert.equal(result.audioMessage, item.expectedAudio(item.quoted), item.name + ': audio payload must be preserved');
  assert.equal(result.wrapperType, item.wrapper, item.name + ': wrapper type must be identified');
}

assert.equal(
  getAudioStickerParts(commandMessage({ stickerMessage: visual })),
  null,
  'A regular silent sticker must continue through the existing regular-sticker path.',
);

const cache = createRecentMessageCache({ maxEntries: 2 });
const outgoingSoundSticker = {
  key: { remoteJid: '120363000000000000@g.us', id: 'OUTGOING-SOUND-1', fromMe: true },
  message: {
    audioStickerMessage: {
      message: {
        stickerMessage: visual,
        audioMessage: audio,
      },
    },
  },
};
assert.equal(
  cache.remember(outgoingSoundSticker, { soundSticker: true }),
  true,
  'A successfully sent sound sticker must be saved in the retry/quote cache.',
);
assert.deepEqual(
  cache.get(outgoingSoundSticker.key),
  outgoingSoundSticker.message,
  'The cache must preserve the complete sent message content, including both media payloads.',
);
assert.equal(
  cache.isSoundSticker(outgoingSoundSticker.key),
  true,
  'The cache must retain a sound-sticker marker for fail-closed watermark handling.',
);
assert.ok(
  getAudioStickerParts(commandMessage(cache.get(outgoingSoundSticker.key))),
  'A sound sticker recovered from the outgoing cache must retain its audio payload.',
);

const audioMissingAfterSend = {
  key: { remoteJid: '120363000000000000@g.us', id: 'OUTGOING-SOUND-2', fromMe: true },
  message: { stickerMessage: visual },
};
cache.remember(audioMissingAfterSend, { soundSticker: true });
assert.equal(
  getAudioStickerParts(commandMessage(cache.get(audioMissingAfterSend.key))),
  null,
  'A cached message with missing audio must not be misidentified as a complete sound sticker.',
);
assert.equal(
  cache.isSoundSticker(audioMissingAfterSend.key),
  true,
  'The sound marker must survive an incomplete content payload so .swm can refuse a silent downgrade.',
);

const wrappedViewOnce = {
  message: {
    ephemeralMessage: {
      message: {
        viewOnceMessageV2Extension: {
          message: { imageMessage: { viewOnce: true, caption: 'secret caption' } },
        },
      },
    },
  },
};
assert.deepEqual(
  unwrapWhatsAppMessage(wrappedViewOnce),
  { imageMessage: { viewOnce: true, caption: 'secret caption' } },
  'The shared unwrap helper must unwrap nested ephemeral and View Once Extension containers.',
);
assert.equal(isViewOnceWhatsAppMessage(wrappedViewOnce), true, 'View Once wrapper metadata must be preserved.');
assert.equal(
  isViewOnceWhatsAppMessage({ message: { audioMessage: { viewOnce: true, ptt: true } } }),
  true,
  'Audio voice notes with the viewOnce property must be detected.',
);

const boundedCache = createRecentMessageCache({ maxEntries: 4, maxBytes: 1_024, maxEntryBytes: 256, ttlMs: 100 });
assert.equal(
  boundedCache.remember({
    key: { remoteJid: '120363000000000000@g.us', id: 'TOO-LARGE' },
    message: { audioStickerMessage: { media: Buffer.alloc(512) } },
  }),
  false,
  'Oversized entries must be rejected before they consume the bounded cache.',
);
assert.equal(boundedCache.bytes, 0, 'Rejected oversized entries must not increase cache byte accounting.');
const expiringMessage = {
  key: { remoteJid: '120363000000000000@g.us', id: 'EXPIRES' },
  message: { audioStickerMessage: { audioMessage: { mimetype: 'audio/ogg' } } },
};
assert.equal(boundedCache.remember(expiringMessage), true, 'Small cacheable entries must be accepted.');
await new Promise((resolve) => setTimeout(resolve, 120));
assert.equal(boundedCache.get(expiringMessage.key), undefined, 'Entries must expire after their configured TTL.');


function makeResendSocket() {
  return {
    sent: [],
    relayed: [],
    async sendMessage(jid, payload) { this.sent.push({ jid, payload }); return { key: { id: 'sent' } }; },
    async relayMessage(jid, message, options) { this.relayed.push({ jid, message, options }); return { key: { id: 'relayed' } }; },
  };
}
const downloadBuffer = async () => Buffer.from('media-buffer');
const destination = '120363000000000000@g.us';

const multilineSocket = makeResendSocket();
const multilineText = 'baris pertama\nbaris kedua\n\nbaris keempat';
const multilineResult = await resendCachedWhatsAppMessage({
  socket: multilineSocket,
  destination,
  cached: { message: { key: { id: 'TEXT' }, message: { conversation: multilineText } } },
});
assert.equal(multilineResult.sent, true, 'Text messages must be resent.');
assert.equal(multilineSocket.sent[0].payload.text, multilineText, 'Text resend must preserve exact newlines.');

const imageSocket = makeResendSocket();
const imageResult = await resendCachedWhatsAppMessage({
  socket: imageSocket,
  destination,
  cached: { message: { key: { id: 'IMAGE' }, message: { imageMessage: { mimetype: 'image/jpeg', caption: 'caption image' } } } },
  downloadMedia: downloadBuffer,
});
assert.equal(imageResult.sent, true, 'Image messages must be resent.');
assert.equal(imageSocket.sent[0].payload.mimetype, 'image/jpeg', 'Image MIME type must be preserved.');
assert.equal(imageSocket.sent[0].payload.caption, 'caption image', 'Image caption must be preserved.');

const gifSocket = makeResendSocket();
await resendCachedWhatsAppMessage({
  socket: gifSocket,
  destination,
  cached: { message: { key: { id: 'GIF' }, message: { videoMessage: { mimetype: 'video/mp4', caption: 'animated', gifPlayback: true } } } },
  downloadMedia: downloadBuffer,
});
assert.equal(gifSocket.sent[0].payload.gifPlayback, true, 'GIF playback metadata must be preserved.');

const ptvSocket = makeResendSocket();
await resendCachedWhatsAppMessage({
  socket: ptvSocket,
  destination,
  cached: { message: { key: { id: 'PTV' }, message: { ptvMessage: { mimetype: 'video/mp4' } } } },
  downloadMedia: downloadBuffer,
});
assert.equal(ptvSocket.sent[0].payload.ptv, true, 'Video note messages must retain PTV mode.');

const voiceSocket = makeResendSocket();
const voiceResult = await resendCachedWhatsAppMessage({
  socket: voiceSocket,
  destination,
  cached: {
    isViewOnce: true,
    message: { key: { id: 'VOICE-ONCE' }, message: { viewOnceMessageV2: { message: { audioMessage: {
      mimetype: 'audio/ogg; codecs=opus', ptt: true, seconds: 4, waveform: Buffer.from([1, 2, 3]),
    } } } } },
  },
  downloadMedia: downloadBuffer,
});
assert.equal(voiceResult.sent, true, 'View Once voice notes must be resent when a safe View Once payload can be built.');
assert.equal(voiceSocket.sent[0].payload.viewOnce, true, 'View Once audio must never be resent as permanent media.');
assert.equal(voiceSocket.sent[0].payload.ptt, true, 'Voice note PTT flag must be preserved.');
assert.equal(voiceSocket.sent[0].payload.seconds, 4, 'Voice note duration must be preserved.');
assert.deepEqual(voiceSocket.sent[0].payload.waveform, Buffer.from([1, 2, 3]), 'Voice note waveform must be preserved.');

const viewOnceImageSocket = makeResendSocket();
const viewOnceImageResult = await resendCachedWhatsAppMessage({
  socket: viewOnceImageSocket,
  destination,
  cached: {
    message: { key: { id: 'IMAGE-ONCE' }, message: { viewOnceMessage: { message: { imageMessage: { mimetype: 'image/png', caption: 'private image' } } } } },
  },
  downloadMedia: downloadBuffer,
});
assert.equal(viewOnceImageResult.sent, true, 'View Once images must be resent when media recovery succeeds.');
assert.equal(viewOnceImageSocket.sent[0].payload.viewOnce, true, 'View Once images must retain one-time viewing.');

const viewOnceVideoSocket = makeResendSocket();
const viewOnceVideoResult = await resendCachedWhatsAppMessage({
  socket: viewOnceVideoSocket,
  destination,
  cached: {
    message: { key: { id: 'VIDEO-ONCE' }, message: { videoMessage: { viewOnce: true, mimetype: 'video/mp4', gifPlayback: true } } },
  },
  downloadMedia: downloadBuffer,
});
assert.equal(viewOnceVideoResult.sent, true, 'View Once videos must be resent when media recovery succeeds.');
assert.equal(viewOnceVideoSocket.sent[0].payload.viewOnce, true, 'View Once videos must retain one-time viewing.');
assert.equal(viewOnceVideoSocket.sent[0].payload.gifPlayback, true, 'View Once GIF video metadata must be preserved.');

const failedViewOnceSocket = makeResendSocket();
const failedViewOnce = await resendCachedWhatsAppMessage({
  socket: failedViewOnceSocket,
  destination,
  cached: { isViewOnce: true, message: { key: { id: 'VIEW-ONCE-FAIL' }, message: { imageMessage: { viewOnce: true, mimetype: 'image/jpeg' } } } },
  downloadMedia: async () => { throw new Error('media unavailable'); },
});
assert.equal(failedViewOnce.sent, false, 'A failed View Once media recovery must report failure.');
assert.equal(failedViewOnceSocket.sent.length, 0, 'Failed View Once recovery must not send permanent media.');
assert.equal(failedViewOnceSocket.relayed.length, 0, 'Failed View Once media recovery must not relay a permanent fallback.');

const documentSocket = makeResendSocket();
await resendCachedWhatsAppMessage({
  socket: documentSocket,
  destination,
  cached: { message: { key: { id: 'DOCUMENT' }, message: { documentWithCaptionMessage: { message: { documentMessage: {
    mimetype: 'application/pdf', fileName: 'report.pdf', caption: 'document caption',
  } } } } } },
  downloadMedia: downloadBuffer,
});
assert.equal(documentSocket.sent[0].payload.fileName, 'report.pdf', 'Document filename must be preserved.');
assert.equal(documentSocket.sent[0].payload.caption, 'document caption', 'Document caption must be preserved.');

for (const [name, payload] of [
  ['sticker', { stickerMessage: { mimetype: 'image/webp', isAnimated: true } }],
  ['sound sticker', { audioStickerMessage: { message: { stickerMessage: {}, audioMessage: { ptt: true } } } }],
  ['contact', { contactMessage: { displayName: 'Test', vcard: 'BEGIN:VCARD\\nEND:VCARD' } }],
  ['contacts array', { contactsArrayMessage: { contacts: [] } }],
  ['location', { locationMessage: { degreesLatitude: -6, degreesLongitude: 106, name: 'Place' } }],
  ['live location', { liveLocationMessage: { degreesLatitude: -6, degreesLongitude: 106 } }],
  ['poll v1', { pollCreationMessage: { name: 'Question', options: [{ optionName: 'A' }, { optionName: 'B' }] } }],
  ['poll v2', { pollCreationMessageV2: { name: 'Question', options: [] } }],
  ['poll v3', { pollCreationMessageV3: { name: 'Question', options: [] } }],
  ['album', { albumMessage: { items: [] } }],
  ['interactive', { interactiveMessage: { body: { text: 'Interactive' } } }],
]) {
  const relaySocket = makeResendSocket();
  const result = await resendCachedWhatsAppMessage({
    socket: relaySocket,
    destination,
    cached: { message: { key: { id: name }, message: payload } },
  });
  assert.equal(result.sent, true, name + ' must be relayed as its original native payload.');
  assert.equal(relaySocket.relayed.length, 1, name + ' must use raw relay to preserve the original payload.');
}

const viewOnceDocumentSocket = makeResendSocket();
const viewOnceDocument = await resendCachedWhatsAppMessage({
  socket: viewOnceDocumentSocket,
  destination,
  cached: { isViewOnce: true, message: { key: { id: 'VO-DOCUMENT' }, message: { documentMessage: { fileName: 'secret.pdf' } } } },
  downloadMedia: downloadBuffer,
});
assert.equal(viewOnceDocument.sent, false, 'Unsupported View Once document must fail closed.');
assert.equal(viewOnceDocumentSocket.sent.length, 0, 'Unsupported View Once document must not become a permanent file.');

console.log('Anti-delete resend smoke tests passed: multiline text, image/video/audio/document, View Once privacy, stickers, contacts, locations, polls, albums, and interactive fallback.');
