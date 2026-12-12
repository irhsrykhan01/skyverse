export function createMessageDeduplicator({ ttlMs = 60_000, maxEntries = 20_000, now = Date.now } = {}) {
  const entries = new Map();
  const ttl = Math.max(1, Number(ttlMs) || 60_000);
  const limit = Math.max(1, Number(maxEntries) || 20_000);

  function prune(timestamp = now()) {
    for (const [key, expiresAt] of entries) {
      if (expiresAt > timestamp) continue;
      entries.delete(key);
    }
    while (entries.size > limit) entries.delete(entries.keys().next().value);
  }

  function claim(key) {
    if (key === null || key === undefined || key === '') return false;
    const timestamp = now();
    const normalized = String(key);
    const expiresAt = entries.get(normalized);
    if (expiresAt && expiresAt > timestamp) return false;
    if (expiresAt) entries.delete(normalized);
    entries.set(normalized, timestamp + ttl);
    prune(timestamp);
    return true;
  }

  return Object.freeze({ claim, prune, get size() { return entries.size; } });
}
