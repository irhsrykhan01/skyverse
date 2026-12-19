const SUPPRESSION_TTL_MS = 120_000;
const MAX_SUPPRESSED_DELETES = 5_000;
const suppressedDeletes = new Map();

function keyOf(chatId, messageId) {
  return chatId && messageId ? `${chatId}:${messageId}` : null;
}

function prune(now = Date.now()) {
  for (const [key, expiresAt] of suppressedDeletes) {
    if (expiresAt <= now) suppressedDeletes.delete(key);
  }
}

export function markBotInitiatedDelete(chatId, messageId) {
  const key = keyOf(chatId, messageId);
  if (!key) return false;
  const now = Date.now();
  prune(now);
  suppressedDeletes.delete(key);
  suppressedDeletes.set(key, now + SUPPRESSION_TTL_MS);
  while (suppressedDeletes.size > MAX_SUPPRESSED_DELETES) {
    suppressedDeletes.delete(suppressedDeletes.keys().next().value);
  }
  return true;
}

export function clearBotInitiatedDelete(chatId, messageId) {
  const key = keyOf(chatId, messageId);
  if (key) suppressedDeletes.delete(key);
}

export function isBotInitiatedDelete(chatId, messageId) {
  const key = keyOf(chatId, messageId);
  if (!key) return false;
  const expiresAt = suppressedDeletes.get(key);
  if (!expiresAt) return false;
  if (expiresAt <= Date.now()) {
    suppressedDeletes.delete(key);
    return false;
  }
  return true;
}
