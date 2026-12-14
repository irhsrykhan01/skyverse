import { proto } from '@whiskeysockets/baileys';

const MESSAGE_AUDIO_STICKER_FIELD = 134;
const STICKER_AUDIO_FIELD = 26;
const STICKER_EMOJI_FIELD = 25;
const STICKER_FLAGS_FIELD = 24;

function readVarint(buffer, offset) {
  let value = 0;
  let shift = 0;
  let position = offset;
  while (position < buffer.length && shift < 56) {
    const byte = buffer[position++];
    value += (byte & 0x7f) * (2 ** shift);
    if ((byte & 0x80) === 0) return { value, offset: position };
    shift += 7;
  }
  throw new Error('WAProto sound sticker: varint tidak valid.');
}

function writeVarint(value) {
  let number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0) throw new Error('WAProto sound sticker: nilai varint tidak valid.');
  const bytes = [];
  while (number > 127) {
    bytes.push((number & 0x7f) | 0x80);
    number = Math.floor(number / 128);
  }
  bytes.push(number);
  return Buffer.from(bytes);
}

function writeBytesField(fieldNumber, value) {
  const data = Buffer.from(value);
  return Buffer.concat([writeVarint((fieldNumber << 3) | 2), writeVarint(data.length), data]);
}

function findBytesField(buffer, wantedField) {
  let offset = 0;
  while (offset < buffer.length) {
    const tag = readVarint(buffer, offset);
    offset = tag.offset;
    const field = Math.floor(tag.value / 8);
    const wire = tag.value & 7;
    if (wire === 2) {
      const length = readVarint(buffer, offset);
      offset = length.offset;
      const end = offset + length.value;
      if (end > buffer.length) throw new Error('WAProto sound sticker: panjang field terpotong.');
      const value = buffer.subarray(offset, end);
      if (field === wantedField) return value;
      offset = end;
    } else if (wire === 0) {
      offset = readVarint(buffer, offset).offset;
    } else if (wire === 1) offset += 8;
    else if (wire === 5) offset += 4;
    else throw new Error(`WAProto sound sticker: wire type ${wire} tidak didukung.`);
  }
  return null;
}

function readStickerExtras(stickerBytes) {
  const extras = {};
  let offset = 0;
  while (offset < stickerBytes.length) {
    const tag = readVarint(stickerBytes, offset);
    offset = tag.offset;
    const field = Math.floor(tag.value / 8);
    const wire = tag.value & 7;
    if (wire === 0) {
      const value = readVarint(stickerBytes, offset);
      offset = value.offset;
      if (field === STICKER_FLAGS_FIELD) extras.stickerFlags = value.value;
    } else if (wire === 2) {
      const length = readVarint(stickerBytes, offset);
      offset = length.offset;
      const end = offset + length.value;
      if (end > stickerBytes.length) throw new Error('WAProto sound sticker: data sticker terpotong.');
      const value = stickerBytes.subarray(offset, end);
      if (field === STICKER_EMOJI_FIELD) extras.stickerEmoji = value.toString('utf8');
      if (field === STICKER_AUDIO_FIELD) extras.audioBytes = value;
      offset = end;
    } else if (wire === 1) offset += 8;
    else if (wire === 5) offset += 4;
    else throw new Error(`WAProto sound sticker: wire type ${wire} tidak didukung.`);
  }
  return extras;
}

function normalizeAudioSeconds(value) {
  const seconds = Number(value);
  return Math.max(1, Math.min(30, Math.round(Number.isFinite(seconds) && seconds > 0 ? seconds : 1)));
}

function getStickerAndWrapper(value) {
  const wrapper = value?.audioStickerMessage ?? null;
  const nestedMessage = wrapper?.message ?? null;
  return {
    wrapper,
    nestedMessage,
    sticker: nestedMessage?.stickerMessage ?? value?.stickerMessage ?? null,
  };
}

export function installWAPProtoSoundStickerPatch() {
  const Message = proto?.Message;
  if (!Message?.encode || !Message?.decode || !Message?.fromObject || !Message?.toObject
    || !Message?.FutureProofMessage || !Message?.AudioMessage) {
    throw new Error('Baileys WAProto API tidak lengkap; sound sticker patch tidak dapat dipasang.');
  }
  if (Message.__skyverseSoundStickerPatched) return true;

  const originalEncode = Message.encode;
  const originalDecode = Message.decode;
  const originalFromObject = Message.fromObject;
  const originalToObject = Message.toObject;

  Message.fromObject = function fromObjectWithSoundSticker(value) {
    const result = originalFromObject.call(this, value);
    const { wrapper, sticker } = getStickerAndWrapper(value);
    if (wrapper) {
      result.audioStickerMessage = Message.FutureProofMessage.fromObject(wrapper);
    }
    if (sticker?.audioMessage && result.stickerMessage) {
      result.stickerMessage.audioMessage = Message.AudioMessage.fromObject({
        ...sticker.audioMessage,
        seconds: normalizeAudioSeconds(sticker.audioMessage.seconds),
      });
      if (sticker.stickerEmoji) result.stickerMessage.stickerEmoji = String(sticker.stickerEmoji);
    }
    return result;
  };

  Message.toObject = function toObjectWithSoundSticker(value, options) {
    const result = originalToObject.call(this, value, options);
    const { wrapper, sticker } = getStickerAndWrapper(value);
    if (wrapper) {
      result.audioStickerMessage = Message.FutureProofMessage.toObject(wrapper, options);
    }
    if (sticker?.audioMessage && result.stickerMessage) {
      result.stickerMessage.audioMessage = Message.AudioMessage.toObject({
        ...sticker.audioMessage,
        seconds: normalizeAudioSeconds(sticker.audioMessage.seconds),
      }, options);
      if (sticker.stickerEmoji) result.stickerMessage.stickerEmoji = sticker.stickerEmoji;
    }
    return result;
  };

  Message.encode = function encodeWithSoundSticker(value, writer) {
    const { wrapper, nestedMessage, sticker } = getStickerAndWrapper(value);
    const audio = sticker?.audioMessage
      ? { ...sticker.audioMessage, seconds: normalizeAudioSeconds(sticker.audioMessage.seconds) }
      : null;
    if (!sticker || !audio) return originalEncode.call(this, value, writer);

    // The public wire format is Message.audioStickerMessage (field 134), whose
    // FutureProofMessage.message contains a StickerMessage with AudioMessage (field 26).
    // Accept both the canonical wrapper and SkyVerse's former flat convenience shape.
    const { audioMessage, stickerEmoji, ...plainSticker } = sticker;
    const innerSource = nestedMessage ?? {};
    const { stickerMessage: ignoredNestedSticker, ...plainInnerMessage } = innerSource;
    const { stickerMessage: ignoredFlatSticker, audioStickerMessage: ignoredWrapper, ...plainOuterMessage } = value ?? {};

    const outerWriter = originalEncode.call(this, plainOuterMessage, writer);
    const innerWriter = originalEncode.call(this, plainInnerMessage);
    const stickerWriter = originalEncode.call(this, { stickerMessage: plainSticker });
    const baseStickerBytes = findBytesField(stickerWriter.finish(), 26);
    if (!baseStickerBytes) throw new Error('WAProto sound sticker: stickerMessage gagal dienkode.');

    const audioBytes = Message.AudioMessage.encode(audio).finish();
    const extras = [
      writeVarint((STICKER_FLAGS_FIELD << 3) | 0),
      writeVarint(0),
      stickerEmoji ? writeBytesField(STICKER_EMOJI_FIELD, Buffer.from(String(stickerEmoji), 'utf8')) : null,
      writeBytesField(STICKER_AUDIO_FIELD, audioBytes),
    ].filter(Boolean);
    const extendedSticker = Buffer.concat([baseStickerBytes, ...extras]);
    const innerMessageBytes = Buffer.concat([innerWriter.finish(), writeBytesField(26, extendedSticker)]);
    const futureProofWrapper = writeBytesField(1, innerMessageBytes);

    outerWriter.uint32((MESSAGE_AUDIO_STICKER_FIELD << 3) | 2).bytes(futureProofWrapper);
    return outerWriter;
  };

  Message.decode = function decodeWithSoundSticker(reader, length) {
    const isReader = reader && reader.buf instanceof Uint8Array && Number.isInteger(reader.pos);
    const start = isReader ? reader.pos : 0;
    const rawInput = !isReader && reader instanceof Uint8Array ? Buffer.from(reader) : null;
    const decoded = originalDecode.call(this, reader, length);
    const raw = rawInput ?? (isReader ? Buffer.from(reader.buf.subarray(start, reader.pos)) : null);
    if (!raw) return decoded;

    const wrapperBytes = findBytesField(raw, MESSAGE_AUDIO_STICKER_FIELD);
    if (!wrapperBytes) return decoded;
    const innerMessageBytes = findBytesField(wrapperBytes, 1);
    if (!innerMessageBytes) return decoded;
    const stickerBytes = findBytesField(innerMessageBytes, 26);
    if (!stickerBytes) return decoded;

    const extras = readStickerExtras(stickerBytes);
    if (!extras.audioBytes) return decoded;

    const inner = originalDecode.call(this, innerMessageBytes);
    const sticker = inner.stickerMessage;
    if (!sticker) return decoded;
    sticker.audioMessage = Message.AudioMessage.decode(extras.audioBytes);
    if (extras.stickerEmoji) sticker.stickerEmoji = extras.stickerEmoji;

    const wrapper = Message.FutureProofMessage.fromObject({ message: inner });
    decoded.audioStickerMessage = wrapper;
    // Keep the flattened alias so Baileys' existing message normalizers and
    // downstream commands can read stickerMessage.audioMessage as well.
    decoded.stickerMessage = sticker;
    return decoded;
  };

  Object.defineProperty(Message, '__skyverseSoundStickerPatched', { value: true });
  return true;
}
