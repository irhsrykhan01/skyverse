import assert from 'node:assert/strict';
import { getAudioStickerParts } from '../commands/sticker/stickerwatermark.js';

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

console.log('Sticker watermark smoke tests passed: legacy field 26 and audioStickerMessage field 134 layouts.');
