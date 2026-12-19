export function createMessageDeduplicator({ ttlMs = 60_000, maxEntries = 20_000, now = Date.now, pruneIntervalMs = 1_000 } = {}) {
  const entries = new Map();
  const ttl = Math.max(1, Number(ttlMs) || 60_000);
  const limit = Math.max(1, Number(maxEntries) || 20_000);
  const pruneInterval = Math.max(100, Number(pruneIntervalMs) || 1_000);
  let lastPruneAt = 0;

  function prune(timestamp = now(), force = true) {
    if (!force && timestamp - lastPruneAt < pruneInterval && entries.size <= limit) return;
    lastPruneAt = timestamp;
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
    if (expiresAt !== undefined && expiresAt > timestamp) return false;
    if (expiresAt !== undefined) entries.delete(normalized);
    entries.set(normalized, timestamp + ttl);
    prune(timestamp, false);
    return true;
  }

  return Object.freeze({ claim, prune: (timestamp = now()) => prune(timestamp, true), get size() { return entries.size; } });
}
