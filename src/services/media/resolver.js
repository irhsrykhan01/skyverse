import { downloadMediaMessage, getContentType, normalizeMessageContent } from '@whiskeysockets/baileys';

export const USER_INPUT_MEDIA_ERROR_PREFIX = 'USER_INPUT_MEDIA:';
const MAX_WHATSAPP_MEDIA_BYTES = 50 * 1024 * 1024;
const MEDIA_DOWNLOAD_TIMEOUT_MS = 45_000;

function withTimeout(promise, timeoutMs, label) {
  let timer;
  return Promise.race([
    Promise.resolve(promise),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(label + " melewati batas waktu " + Math.ceil(timeoutMs / 1000) + " detik.")), timeoutMs);
      timer.unref?.();
    }),
  ]).finally(() => clearTimeout(timer));
}

function unwrapContextInfo(content) {
  return content?.extendedTextMessage?.contextInfo ??
    content?.imageMessage?.contextInfo ??
    content?.videoMessage?.contextInfo ??
    content?.ptvMessage?.contextInfo ??
    content?.audioMessage?.contextInfo ??
    content?.stickerMessage?.contextInfo ??
    content?.documentMessage?.contextInfo ?? null;
}

function getQuotedMessage(message) {
  const normalized = normalizeMessageContent(message?.message ?? message);
  const contextInfo = unwrapContextInfo(normalized);
  if (!contextInfo?.quotedMessage || !contextInfo.stanzaId) return null;

  const normalizedQuoted = normalizeMessageContent(contextInfo.quotedMessage) ?? contextInfo.quotedMessage;
  return {
    key: {
      remoteJid: message.key?.remoteJid,
      id: contextInfo.stanzaId,
      participant: contextInfo.participant,
      fromMe: false,
    },
    message: normalizedQuoted,
  };
}

function normalizedMessage(message) {
  const content = normalizeMessageContent(message?.message ?? message);
  if (!content) return null;
  return { ...message, message: content };
}

function normalizePtvMessage(message, node) {
  return { ...message, message: { videoMessage: node } };
}

function describeMedia(message) {
  const normalized = normalizedMessage(message);
  if (!normalized) return null;

  const type = getContentType(normalized.message);
  if (!type) return null;
  const node = normalized.message[type];
  if (!node || typeof node !== 'object') return null;

  if (type === 'ptvMessage') {
    return {
      message: normalizePtvMessage(normalized, node),
      type: 'video',
      node,
      mimetype: node.mimetype ?? 'video/mp4',
      animated: false,
      isPTV: true,
    };
  }

  if (type === 'imageMessage') return { message: normalized, type: 'image', node, mimetype: node.mimetype ?? 'image/jpeg', animated: false, isPTV: false };
  if (type === 'videoMessage') return { message: normalized, type: 'video', node, mimetype: node.mimetype ?? 'video/mp4', animated: false, isPTV: Boolean(normalized.message.ptv) };
  if (type === 'audioMessage') return { message: normalized, type: 'audio', node, mimetype: node.mimetype ?? 'audio/ogg; codecs=opus', animated: false, isPTV: false };
  if (type === 'stickerMessage') return { message: normalized, type: 'sticker', node, mimetype: node.mimetype ?? 'image/webp', animated: Boolean(node.isAnimated), isPTV: false };
  if (type === 'documentMessage') return { message: normalized, type: 'document', node, mimetype: node.mimetype ?? 'application/octet-stream', animated: false, isPTV: false };
  return null;
}

function isValidWebp(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 20) return false;
  if (buffer.subarray(0, 4).toString('ascii') !== 'RIFF') return false;
  if (buffer.subarray(8, 12).toString('ascii') !== 'WEBP') return false;
  const riffSize = buffer.readUInt32LE(4);
  if (riffSize + 8 !== buffer.length) return false;
  const chunkType = buffer.subarray(12, 16).toString('ascii');
  return chunkType === 'VP8 ' || chunkType === 'VP8L' || chunkType === 'VP8X';
}

function isAnimatedWebp(buffer) {
  if (!isValidWebp(buffer)) return false;
  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const type = buffer.subarray(offset, offset + 4).toString('ascii');
    const size = buffer.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + size;
    if (dataEnd > buffer.length) return false;
    if (type === 'ANIM' || type === 'ANMF') return true;
    if (type === 'VP8X' && size >= 1 && (buffer[dataStart] & 0x02)) return true;
    offset = dataEnd + (size & 1);
  }
  return false;
}

function plausibleSignature(buffer, descriptor) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16) return false;
  const mime = String(descriptor.mimetype ?? '').toLowerCase();
  if (descriptor.type === 'sticker' || mime.includes('webp')) return isValidWebp(buffer);
  if (mime.includes('jpeg') || mime.includes('jpg')) return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  if (mime.includes('png')) return buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (mime.includes('ogg')) return buffer.subarray(0, 4).toString('ascii') === 'OggS';
  if (mime.includes('mp3') || mime.includes('mpeg')) return buffer.subarray(0, 3).toString('ascii') === 'ID3' || (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0);
  if (descriptor.type === 'video' || mime.startsWith('video/')) return buffer.subarray(4, 8).toString('ascii') === 'ftyp' || buffer.subarray(0, 4).toString('ascii') === 'RIFF';
  return true;
}

export function resolveMediaTarget(message) {
  const quoted = getQuotedMessage(message);
  return describeMedia(quoted ?? message);
}

export async function downloadResolvedMedia({ socket, message, retries = 2, logger = console, preferMessage = false }) {
  const originalTarget = (preferMessage ? null : getQuotedMessage(message)) ?? normalizedMessage(message);
  if (!originalTarget) throw new Error(`${USER_INPUT_MEDIA_ERROR_PREFIX}Reply/Kirimkan medianya terlebih dahulu!`);

  let target = originalTarget;
  let lastError = null;
  const deadline = Date.now() + MEDIA_DOWNLOAD_TIMEOUT_MS;

  for (let attempt = 1; attempt <= retries + 1; attempt += 1) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) break;
    const descriptor = describeMedia(target);
    if (!descriptor) throw new Error(`${USER_INPUT_MEDIA_ERROR_PREFIX}Reply/Kirimkan gambar, video, audio, sticker, atau dokumen media terlebih dahulu!`);

    try {
      const declaredSize = Number(descriptor.node?.fileLength ?? 0);
      if (Number.isFinite(declaredSize) && declaredSize > MAX_WHATSAPP_MEDIA_BYTES) {
        throw new Error(`Media terlalu besar. Batas unduhan ${Math.round(MAX_WHATSAPP_MEDIA_BYTES / 1024 / 1024)} MB.`);
      }

      const buffer = await withTimeout(downloadMediaMessage(
        descriptor.message,
        'buffer',
        {},
        {
          logger,
          reuploadRequest: async (requestMessage) => withTimeout(
            socket.updateMediaMessage(requestMessage),
            Math.max(1, Math.min(10_000, deadline - Date.now())),
            'Permintaan upload ulang media',
          ),
        },
      ), remainingMs, 'Unduhan media WhatsApp');

      if (!Buffer.isBuffer(buffer) || buffer.length > MAX_WHATSAPP_MEDIA_BYTES) {
        throw new Error(`Media terlalu besar atau hasil unduhan tidak valid. Batas ${Math.round(MAX_WHATSAPP_MEDIA_BYTES / 1024 / 1024)} MB.`);
      }

      if (!plausibleSignature(buffer, descriptor)) {
        throw new Error(`Media ${descriptor.type} hasil download tidak valid atau terpotong (buffer ${buffer?.length ?? 0} byte).`);
      }

      const animated = descriptor.type === 'sticker' ? isAnimatedWebp(buffer) : descriptor.animated;
      return { ...descriptor, animated, buffer };
    } catch (error) {
      lastError = error;
      if (attempt > retries) break;

      const refreshRemainingMs = deadline - Date.now();
      if (refreshRemainingMs <= 0) break;
      try {
        const refreshed = await withTimeout(
          socket.updateMediaMessage(target),
          Math.min(10_000, refreshRemainingMs),
          'Refresh media WhatsApp',
        );
        if (refreshed?.message) target = refreshed;
      } catch (refreshError) {
        logger?.warn?.({ error: refreshError?.message }, 'Media refresh failed; retrying download');
      }
    }
  }

  if (Date.now() >= deadline) {
    throw new Error(`Unduhan media WhatsApp dihentikan setelah batas waktu ${Math.ceil(MEDIA_DOWNLOAD_TIMEOUT_MS / 1000)} detik. Coba kirim ulang medianya.`);
  }
  throw new Error(`Gagal mengunduh media setelah ${retries + 1} percobaan: ${lastError?.message ?? 'unknown error'}`);
}
