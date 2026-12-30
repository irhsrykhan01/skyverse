import assert from 'node:assert/strict';
import { getAudioStickerParts } from '../commands/sticker/stickerwatermark.js';
import { createRecentMessageCache, unwrapWhatsAppMessage, isViewOnceWhatsAppMessage } from '../platform/whatsapp/message-cache.js';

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

const boundedCache = createRecentMessageCache({ maxEntries: 4, maxBytes: 256, maxEntryBytes: 64, ttlMs: 5 });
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
await new Promise((resolve) => setTimeout(resolve, 10));
assert.equal(boundedCache.get(expiringMessage.key), undefined, 'Entries must expire after their configured TTL.');

console.log('Sticker watermark smoke tests passed: sound payload detection, outbound message caching, bounded cache, TTL, and View Once unwrap.');
