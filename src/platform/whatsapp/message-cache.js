const DEFAULT_MAX_ENTRIES = 500;
const DEFAULT_TTL_MS = 30 * 60 * 1000;
const DEFAULT_MAX_BYTES = 16 * 1024 * 1024;
const DEFAULT_MAX_ENTRY_BYTES = 512 * 1024;
const MAX_SCAN_NODES = 10_000;

const CONTENT_WRAPPERS = Object.freeze([
  'ephemeralMessage', 'viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension',
  'documentWithCaptionMessage', 'editedMessage', 'audioStickerMessage',
]);
const CACHEABLE_MESSAGE_TYPES = Object.freeze([
  'pollCreationMessage', 'pollCreationMessageV2', 'pollCreationMessageV3', 'stickerMessage', 'audioStickerMessage',
]);

export function unwrapWhatsAppMessage(value, maxDepth = 8) {
  let content = value?.message ?? value ?? {};
  const visited = new Set();
  for (let depth = 0; depth < Math.min(16, Math.max(1, Number(maxDepth) || 8)); depth += 1) {
    if (!content || typeof content !== 'object' || visited.has(content)) break;
    visited.add(content);
    const wrapper = CONTENT_WRAPPERS.find((name) => content?.[name]?.message && typeof content[name].message === 'object');
    if (!wrapper) break;
    content = content[wrapper].message;
  }
  return content;
}

export function isViewOnceWhatsAppMessage(value) {
  let content = value?.message ?? value ?? {};
  const visited = new Set();
  for (let depth = 0; depth < 8; depth += 1) {
    if (!content || typeof content !== 'object' || visited.has(content)) break;
    visited.add(content);
    if (content.viewOnceMessage || content.viewOnceMessageV2 || content.viewOnceMessageV2Extension) return true;
    const wrapper = CONTENT_WRAPPERS.find((name) => !name.startsWith('viewOnce') && content?.[name]?.message);
    if (!wrapper) break;
    content = content[wrapper].message;
  }
  return Boolean(content?.imageMessage?.viewOnce || content?.videoMessage?.viewOnce || content?.audioMessage?.viewOnce);
}

function getCacheKey(key) {
  const remoteJid = String(key?.remoteJid ?? '').trim();
  const id = String(key?.id ?? '').trim();
  return remoteJid && id ? remoteJid + ':' + id : null;
}

function estimateSize(value, maxBytes) {
  const pending = [value];
  const visited = new Set();
  let bytes = 0;
  let nodes = 0;
  while (pending.length && nodes < MAX_SCAN_NODES && bytes < maxBytes) {
    const current = pending.pop();
    if (current == null) continue;
    if (typeof current === 'string') { bytes += Math.min(Buffer.byteLength(current), maxBytes - bytes); continue; }
    if (typeof current !== 'object' || visited.has(current)) continue;
    visited.add(current);
    nodes += 1;
    if (Buffer.isBuffer(current) || current instanceof Uint8Array) { bytes += Math.min(current.byteLength, maxBytes - bytes); continue; }
    const entries = Array.isArray(current) ? current.map((item) => ['', item]) : Object.entries(current);
    for (const [key, child] of entries) {
      bytes += Math.min(Buffer.byteLength(key) + 8, maxBytes - bytes);
      if (pending.length < MAX_SCAN_NODES) pending.push(child);
    }
  }
  return Math.min(maxBytes + 1, bytes + nodes * 32);
}

function containsCacheableContent(content) {
  const pending = [content];
  const visited = new Set();
  let nodes = 0;
  while (pending.length && nodes < MAX_SCAN_NODES) {
    const current = pending.pop();
    if (!current || typeof current !== 'object' || visited.has(current)) continue;
    visited.add(current);
    nodes += 1;
    if (CACHEABLE_MESSAGE_TYPES.some((type) => current[type])) return true;
    for (const wrapper of CONTENT_WRAPPERS) {
      const nested = current[wrapper]?.message;
      if (nested && typeof nested === 'object') pending.push(nested);
    }
    if (current.message && typeof current.message === 'object') pending.push(current.message);
  }
  return false;
}

function trimOldest(map, maxEntries) {
  while (map.size > maxEntries) map.delete(map.keys().next().value);
}

export function createRecentMessageCache({
  maxEntries = DEFAULT_MAX_ENTRIES, ttlMs = DEFAULT_TTL_MS,
  maxBytes = DEFAULT_MAX_BYTES, maxEntryBytes = DEFAULT_MAX_ENTRY_BYTES,
} = {}) {
  const limit = Number.isInteger(maxEntries) && maxEntries > 0 ? maxEntries : DEFAULT_MAX_ENTRIES;
  const ttl = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : DEFAULT_TTL_MS;
  const byteLimit = Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : DEFAULT_MAX_BYTES;
  const entryLimit = Number.isFinite(maxEntryBytes) && maxEntryBytes > 0 ? Math.min(maxEntryBytes, byteLimit) : DEFAULT_MAX_ENTRY_BYTES;
  const messages = new Map();
  const soundStickerKeys = new Map();
  let totalBytes = 0;

  function prune(now = Date.now()) {
    for (const [key, entry] of messages) {
      if (entry.expiresAt <= now) {
        messages.delete(key);
        totalBytes = Math.max(0, totalBytes - entry.bytes);
      }
    }
    for (const [key, expiresAt] of soundStickerKeys) if (expiresAt <= now) soundStickerKeys.delete(key);
  }

  function trim() {
    while (messages.size > limit || totalBytes > byteLimit) {
      const oldestKey = messages.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = messages.get(oldestKey);
      messages.delete(oldestKey);
      totalBytes = Math.max(0, totalBytes - oldest.bytes);
    }
    trimOldest(soundStickerKeys, limit);
  }

  function remember(message, { soundSticker = false } = {}) {
    const key = getCacheKey(message?.key);
    if (!key) return false;
    const now = Date.now();
    prune(now);
    if (soundSticker) {
      soundStickerKeys.delete(key);
      soundStickerKeys.set(key, now + ttl);
    }
    const content = message?.message;
    if (!content || (!soundSticker && !containsCacheableContent(content))) { trim(); return false; }
    const bytes = estimateSize(content, entryLimit);
    if (bytes > entryLimit) return false;
    const previous = messages.get(key);
    if (previous) totalBytes = Math.max(0, totalBytes - previous.bytes);
    messages.delete(key);
    messages.set(key, { content, bytes, expiresAt: now + ttl });
    totalBytes += bytes;
    trim();
    return messages.has(key);
  }

  function get(key) {
    const cacheKey = getCacheKey(key);
    if (!cacheKey) return undefined;
    prune();
    const entry = messages.get(cacheKey);
    if (!entry) return undefined;
    messages.delete(cacheKey);
    messages.set(cacheKey, entry);
    return entry.content;
  }

  function isSoundSticker(key) {
    const cacheKey = getCacheKey(key);
    if (!cacheKey) return false;
    prune();
    return soundStickerKeys.has(cacheKey);
  }

  return Object.freeze({
    remember, get, isSoundSticker, prune,
    get size() { prune(); return messages.size; },
    get bytes() { prune(); return totalBytes; },
    get soundStickerCount() { prune(); return soundStickerKeys.size; },
  });
}
