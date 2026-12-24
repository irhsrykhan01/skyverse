const DEFAULT_MAX_ENTRIES = 500;

const CONTENT_WRAPPERS = Object.freeze([
  'ephemeralMessage',
  'viewOnceMessage',
  'viewOnceMessageV2',
  'viewOnceMessageV2Extension',
  'documentWithCaptionMessage',
  'audioStickerMessage',
]);

const CACHEABLE_MESSAGE_TYPES = Object.freeze([
  'pollCreationMessage',
  'pollCreationMessageV2',
  'pollCreationMessageV3',
  'stickerMessage',
  'audioStickerMessage',
]);

function getCacheKey(key) {
  const remoteJid = String(key?.remoteJid ?? '').trim();
  const id = String(key?.id ?? '').trim();
  return remoteJid && id ? remoteJid + ':' + id : null;
}

function containsCacheableContent(content) {
  const pending = [content];
  const visited = new Set();

  while (pending.length) {
    const current = pending.shift();
    if (!current || typeof current !== 'object' || visited.has(current)) continue;
    visited.add(current);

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
  while (map.size > maxEntries) {
    map.delete(map.keys().next().value);
  }
}

export function createRecentMessageCache({ maxEntries = DEFAULT_MAX_ENTRIES } = {}) {
  const limit = Number.isInteger(maxEntries) && maxEntries > 0
    ? maxEntries
    : DEFAULT_MAX_ENTRIES;
  const messages = new Map();
  const soundStickerKeys = new Map();

  function remember(message, { soundSticker = false } = {}) {
    const key = getCacheKey(message?.key);
    if (!key) return false;

    if (soundSticker) {
      soundStickerKeys.delete(key);
      soundStickerKeys.set(key, true);
      trimOldest(soundStickerKeys, limit);
    }

    const content = message?.message;
    if (!content || (!soundSticker && !containsCacheableContent(content))) return false;

    messages.delete(key);
    messages.set(key, content);
    trimOldest(messages, limit);
    return true;
  }

  function get(key) {
    const cacheKey = getCacheKey(key);
    if (!cacheKey || !messages.has(cacheKey)) return undefined;

    const content = messages.get(cacheKey);
    messages.delete(cacheKey);
    messages.set(cacheKey, content);
    return content;
  }

  function isSoundSticker(key) {
    const cacheKey = getCacheKey(key);
    return Boolean(cacheKey && soundStickerKeys.has(cacheKey));
  }

  return Object.freeze({
    remember,
    get,
    isSoundSticker,
    get size() { return messages.size; },
    get soundStickerCount() { return soundStickerKeys.size; },
  });
}
