import { createProviderHttpClient, ProviderHttpError } from './providers/http.js';

export const EXPLORE_TIMEOUT_MS = 9000;
export const EXPLORE_RETRIES = 1;
export const EXPLORE_MAX_OUTPUT = 3200;

export function trimWhatsApp(value, limit = EXPLORE_MAX_OUTPUT) {
  const text = String(value ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '').trim();
  if (text.length <= limit) return text;
  return text.slice(0, Math.max(0, limit - 3)).trimEnd() + '...';
}

export function friendlyExploreError(error) {
  const status = Number(error?.status);
  if (status === 429) return 'Layanan sedang menerima terlalu banyak permintaan. Coba lagi beberapa saat.';
  if (error?.code === 'TIMEOUT' || error?.name === 'TimeoutError' || error?.name === 'AbortError') {
    return 'Layanan terlalu lama merespons. Coba lagi beberapa saat.';
  }
  if (error?.code === 'CIRCUIT_OPEN') return 'Layanan sedang dipulihkan setelah gangguan. Coba lagi nanti.';
  return 'Data sedang tidak tersedia karena gangguan jaringan atau provider. Coba lagi nanti.';
}

export function createExploreProviders({
  fetchImpl = globalThis.fetch,
  now = Date.now,
  timeoutMs = EXPLORE_TIMEOUT_MS,
  retries = EXPLORE_RETRIES,
  maxEntries = 160,
  client,
} = {}) {
  const http = client ?? createProviderHttpClient({ fetchImpl, timeoutMs, retries });
  const cache = new Map();
  const requestedLimit = Number(maxEntries);
  const limit = Number.isFinite(requestedLimit) && requestedLimit > 0
    ? Math.max(1, Math.min(1000, Math.floor(requestedLimit)))
    : 160;

  function remember(key, value, ttlMs, staleTtlMs) {
    cache.delete(key);
    cache.set(key, {
      value,
      expiresAt: now() + Math.max(1, ttlMs),
      staleUntil: now() + Math.max(1, ttlMs) + Math.max(0, staleTtlMs),
    });
    while (cache.size > limit) cache.delete(cache.keys().next().value);
  }

  async function cached(key, ttlMs, loader, { staleTtlMs = ttlMs * 4 } = {}) {
    const cacheKey = String(key);
    const previous = cache.get(cacheKey);
    const timestamp = now();
    if (previous && previous.expiresAt > timestamp) {
      cache.delete(cacheKey);
      cache.set(cacheKey, previous);
      return { value: previous.value, stale: false, cache: 'hit' };
    }
    try {
      const value = await loader();
      remember(cacheKey, value, ttlMs, staleTtlMs);
      return { value, stale: false, cache: 'miss' };
    } catch (error) {
      if (previous && previous.staleUntil > timestamp) {
        cache.delete(cacheKey);
        cache.set(cacheKey, previous);
        return { value: previous.value, stale: true, cache: 'stale' };
      }
      throw error;
    }
  }

  async function requestJson(provider, url, options = {}) {
    return http.requestJson(provider, url, { ...options, timeoutMs, retries });
  }

  async function requestBuffer(provider, url, options = {}) {
    return http.requestBuffer(provider, url, { ...options, timeoutMs, retries });
  }

  function getStats() {
    return Object.freeze({
      cacheEntries: cache.size,
      maxEntries: limit,
      circuits: http.getStatus(),
    });
  }

  function clearCache() {
    const count = cache.size;
    cache.clear();
    return count;
  }

  return Object.freeze({ cached, requestJson, requestBuffer, getStats, clearCache });
}

export const exploreProviders = createExploreProviders();

export async function sendExploreImage(ctx, buffer, mimetype, caption) {
  if (!Buffer.isBuffer(buffer) || !/^image\/[a-z0-9.+-]+$/i.test(String(mimetype ?? ''))) return false;
  if (typeof ctx?.media?.send !== 'function') return false;
  await ctx.media.send(buffer, 'image', { mimetype, caption: trimWhatsApp(caption) });
  return true;
}

export function getWibDate(now = Date.now()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date(now));
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return values.year + '-' + values.month + '-' + values.day;
}

export function isProviderError(error) {
  return error instanceof ProviderHttpError || Boolean(error?.code || error?.status);
}
