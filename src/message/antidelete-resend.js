import { downloadMediaMessage } from '@whiskeysockets/baileys';

const MAX_RESEND_MEDIA_BYTES = 16 * 1024 * 1024;
const WRAPPERS = Object.freeze([
  'ephemeralMessage',
  'viewOnceMessage',
  'viewOnceMessageV2',
  'viewOnceMessageV2Extension',
  'documentWithCaptionMessage',
  'editedMessage',
  'groupMentionedMessage',
  'associatedChildMessage',
  'botInvokeMessage',
]);

function unwrapContent(value) {
  let content = value?.message ?? value ?? {};
  const visited = new Set();
  for (let depth = 0; depth < 12; depth += 1) {
    if (!content || typeof content !== 'object' || visited.has(content)) break;
    visited.add(content);
    const wrapper = WRAPPERS.find((name) => content?.[name]?.message && typeof content[name].message === 'object');
    if (!wrapper) break;
    content = content[wrapper].message;
  }
  return content;
}

function hasViewOnceWrapper(value) {
  let content = value?.message ?? value ?? {};
  const visited = new Set();
  for (let depth = 0; depth < 12; depth += 1) {
    if (!content || typeof content !== 'object' || visited.has(content)) break;
    visited.add(content);
    if (content.viewOnceMessage || content.viewOnceMessageV2 || content.viewOnceMessageV2Extension) return true;
    const wrapper = WRAPPERS.find((name) => content?.[name]?.message && typeof content[name].message === 'object');
    if (!wrapper) break;
    content = content[wrapper].message;
  }
  return false;
}

function hasViewOnce(value, cachedFlag = false) {
  if (cachedFlag) return true;
  let content = value?.message ?? value ?? {};
  const visited = new Set();
  for (let depth = 0; depth < 12; depth += 1) {
    if (!content || typeof content !== 'object' || visited.has(content)) break;
    visited.add(content);
    if (content.viewOnceMessage || content.viewOnceMessageV2 || content.viewOnceMessageV2Extension) return true;
    const wrapper = WRAPPERS.find((name) => content?.[name]?.message && typeof content[name].message === 'object');
    if (!wrapper) break;
    content = content[wrapper].message;
  }
  return Boolean(
    content?.imageMessage?.viewOnce
    || content?.videoMessage?.viewOnce
    || content?.ptvMessage?.viewOnce
    || content?.audioMessage?.viewOnce,
  );
}

function firstMessageType(content) {
  return Object.keys(content ?? {}).find((key) => !WRAPPERS.includes(key)) ?? 'unknown';
}

function textFromContent(content) {
  if (typeof content?.conversation === 'string') return content.conversation;
  if (typeof content?.extendedTextMessage?.text === 'string') return content.extendedTextMessage.text;
  return '';
}

function mediaCaption(message) {
  return message?.caption ?? '';
}

async function collectBoundedMedia(message, socket, logger, downloadMedia = downloadMediaMessage) {
  const stream = await downloadMedia(
    message,
    'stream',
    {},
    { logger, reuploadRequest: socket.updateMediaMessage?.bind(socket) },
  );
  if (Buffer.isBuffer(stream) || stream instanceof Uint8Array) {
    const buffer = Buffer.from(stream);
    if (buffer.length > MAX_RESEND_MEDIA_BYTES) throw Object.assign(new Error('Media exceeds anti-delete resend limit.'), { code: 'ANTIDELETE_MEDIA_TOO_LARGE' });
    return buffer;
  }
  if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') {
    throw Object.assign(new Error('Baileys did not return a readable media stream.'), { code: 'ANTIDELETE_MEDIA_UNAVAILABLE' });
  }
  const chunks = [];
  let totalBytes = 0;
  try {
    for await (const chunk of stream) {
      const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += part.length;
      if (totalBytes > MAX_RESEND_MEDIA_BYTES) {
        stream.destroy?.();
        throw Object.assign(new Error('Media exceeds anti-delete resend limit.'), { code: 'ANTIDELETE_MEDIA_TOO_LARGE' });
      }
      chunks.push(part);
    }
  } finally {
    if (totalBytes > MAX_RESEND_MEDIA_BYTES) stream.destroy?.();
  }
  if (!totalBytes) throw Object.assign(new Error('Media stream is empty.'), { code: 'ANTIDELETE_MEDIA_UNAVAILABLE' });
  return Buffer.concat(chunks, totalBytes);
}

function makeMediaPayload(type, media, content, { viewOnce = false } = {}) {
  if (type === 'imageMessage') {
    return { image: media, mimetype: content.imageMessage.mimetype, caption: mediaCaption(content.imageMessage), ...(viewOnce ? { viewOnce: true } : {}) };
  }
  if (type === 'videoMessage' || type === 'ptvMessage') {
    const video = content[type];
    return {
      video: media,
      mimetype: video.mimetype,
      caption: mediaCaption(video),
      ...(video.gifPlayback ? { gifPlayback: true } : {}),
      ...(type === 'ptvMessage' || video.ptv ? { ptv: true } : {}),
      ...(viewOnce ? { viewOnce: true } : {}),
    };
  }
  if (type === 'audioMessage') {
    const audio = content.audioMessage;
    return {
      audio: media,
      mimetype: audio.mimetype,
      ptt: Boolean(audio.ptt),
      ...(audio.seconds != null ? { seconds: audio.seconds } : {}),
      ...(audio.waveform != null ? { waveform: audio.waveform } : {}),
      ...(viewOnce ? { viewOnce: true } : {}),
    };
  }
  if (type === 'documentMessage') {
    const document = content.documentMessage;
    return {
      document: media,
      mimetype: document.mimetype,
      fileName: document.fileName,
      caption: mediaCaption(document),
    };
  }
  return null;
}

function describeUnknownMessage(content) {
  const keys = Object.keys(content ?? {}).filter((key) => !WRAPPERS.includes(key));
  return keys.length
    ? `Jenis pesan (${keys.join(', ')}) tidak dapat diteruskan dalam format aslinya oleh versi koneksi saat ini.`
    : 'Jenis pesan tidak dikenali atau payload aslinya tidak tersedia.';
}

async function relayOriginal(socket, destination, original) {
  if (typeof socket.relayMessage !== 'function' || !original?.message) return false;
  await socket.relayMessage(destination, original.message, {});
  return true;
}

export async function resendCachedWhatsAppMessage({
  socket,
  destination,
  cached,
  logger,
  downloadMedia = downloadMediaMessage,
}) {
  const original = cached?.message;
  if (!original?.message || !destination) {
    return { sent: false, reason: 'Pesan asli tidak tersedia di cache.' };
  }

  const content = unwrapContent(original);
  const type = firstMessageType(content);
  const viewOnce = hasViewOnce(original, cached.isViewOnce);
  const text = textFromContent(content);

  if (type === 'conversation' || type === 'extendedTextMessage') {
    if (!text) return { sent: false, reason: 'Isi teks pesan tidak tersedia.' };
    await socket.sendMessage(destination, { text });
    return { sent: true, type: 'text' };
  }

  if (viewOnce && !['imageMessage', 'videoMessage', 'ptvMessage', 'audioMessage'].includes(type)) {
    if (hasViewOnceWrapper(original)) {
      try {
        if (await relayOriginal(socket, destination, original)) return { sent: true, type, relayed: true, viewOnce: true };
      } catch (error) {
        logger?.warn?.('Anti-delete View Once raw relay failed.', { type, error: error?.message ?? String(error) });
      }
    }
    return {
      sent: false,
      viewOnce: true,
      reason: 'Pesan sekali lihat gagal dipulihkan dalam format sekali lihat. Konten tidak dikirim ulang sebagai pesan permanen.',
    };
  }

  if (['imageMessage', 'videoMessage', 'ptvMessage', 'audioMessage', 'documentMessage'].includes(type)) {
    try {
      const media = await collectBoundedMedia(original, socket, logger, downloadMedia);
      const payload = makeMediaPayload(type, media, content, { viewOnce });
      if (!payload) throw new Error('Unsupported media payload.');
      await socket.sendMessage(destination, payload);
      return { sent: true, type, viewOnce };
    } catch (error) {
      logger?.warn?.('Anti-delete media could not be downloaded or resent.', {
        type,
        viewOnce,
        code: error?.code ?? null,
        error: error?.message ?? String(error),
      });
      if (viewOnce) {
        return {
          sent: false,
          viewOnce: true,
          reason: 'Pesan sekali lihat gagal dipulihkan dalam format sekali lihat. Media tidak dikirim ulang sebagai file permanen.',
        };
      }
      if (error?.code !== 'ANTIDELETE_MEDIA_TOO_LARGE') {
        try {
          await socket.sendMessage(destination, { forward: original, force: true });
          return { sent: true, type, forwarded: true, mediaFallback: true };
        } catch (forwardError) {
          return {
            sent: false,
            reason: 'Media tidak dapat diunduh atau diteruskan. ' + (forwardError?.message ?? String(forwardError)),
          };
        }
      }
      return {
        sent: false,
        reason: 'Media melewati batas ukuran resend anti-delete dan tidak dikirim ulang.',
      };
    }
  }

  // Raw relay preserves native sticker payloads (including sound stickers),
  // contact/location cards, poll creation metadata, albums and rich messages.
  // For View Once content, never fall back to a permanent forward.
  try {
    if (await relayOriginal(socket, destination, original)) return { sent: true, type, relayed: true, viewOnce };
  } catch (error) {
    logger?.warn?.('Anti-delete raw relay failed.', { type, viewOnce, error: error?.message ?? String(error) });
  }

  if (!viewOnce) {
    try {
      await socket.sendMessage(destination, { forward: original, force: true });
      return { sent: true, type, forwarded: true };
    } catch (error) {
      logger?.warn?.('Anti-delete forward fallback failed.', { type, error: error?.message ?? String(error) });
    }
  }

  if (text) {
    await socket.sendMessage(destination, { text });
    return {
      sent: true,
      type,
      summary: true,
      reason: viewOnce ? 'Pesan sekali lihat tidak dapat dipulihkan dalam format aslinya; hanya teks yang tersedia yang dikirim.' : describeUnknownMessage(content),
    };
  }

  return {
    sent: false,
    viewOnce,
    reason: viewOnce
      ? 'Pesan sekali lihat gagal dipulihkan dalam format sekali lihat. Media tidak dikirim ulang sebagai file permanen.'
      : describeUnknownMessage(content),
  };
}
