export function setBoundedCacheEntry(cache, key, value, maxEntries) {
  if (!(cache instanceof Map)) throw new TypeError('cache must be a Map.');

  const limit = Math.floor(Number(maxEntries));
  if (!Number.isFinite(limit) || limit < 1) {
    throw new RangeError('maxEntries must be a positive integer.');
  }

  if (cache.has(key)) cache.delete(key);
  cache.set(key, value);

  while (cache.size > limit) {
    cache.delete(cache.keys().next().value);
  }

  return cache;
}
