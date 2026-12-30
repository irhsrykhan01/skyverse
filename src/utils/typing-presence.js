const DEFAULT_HEARTBEAT_MS = 9_000;
const DEFAULT_MAX_DURATION_MS = 110_000;
const MIN_SEND_INTERVAL_MS = 250;

const activeByChat = new Map();

function sendPresenceSafely(socket, type, chatId, isSocketActive) {
  if (!socket || typeof socket.sendPresenceUpdate !== 'function') return;
  if (typeof isSocketActive === 'function' && !isSocketActive(socket)) return;
  try {
    Promise.resolve(socket.sendPresenceUpdate(type, chatId)).catch(() => {});
  } catch {
    // Presence is advisory and must never affect command execution.
  }
}

function clearEntry(entry) {
  if (entry.heartbeat) clearInterval(entry.heartbeat);
  entry.heartbeat = null;
}

function createEntry(socket, chatId, options) {
  const entry = {
    socket,
    chatId,
    count: 0,
    leases: new Set(),
    heartbeat: null,
    lastSentAt: 0,
    heartbeatMs: Math.max(1_000, Number(options.heartbeatMs) || DEFAULT_HEARTBEAT_MS),
    maxDurationMs: Math.min(120_000, Math.max(1_000, Number(options.maxDurationMs) || DEFAULT_MAX_DURATION_MS)),
    isSocketActive: options.isSocketActive,
  };
  activeByChat.set(chatId, entry);
  return entry;
}

function stopLease(entry, lease) {
  if (lease.stopped) return;
  lease.stopped = true;
  if (lease.capTimer) clearTimeout(lease.capTimer);
  lease.capTimer = null;
  if (!entry.leases.delete(lease)) return;
  entry.count = Math.max(0, entry.count - 1);
  if (entry.count !== 0) return;

  clearEntry(entry);
  if (activeByChat.get(entry.chatId) === entry) activeByChat.delete(entry.chatId);
  sendPresenceSafely(entry.socket, 'paused', entry.chatId, entry.isSocketActive);
}

export function startTyping(socket, chatId, options = {}) {
  if (!socket || typeof socket.sendPresenceUpdate !== 'function' || typeof chatId !== 'string' || !chatId) {
    return () => {};
  }

  let entry = activeByChat.get(chatId);
  if (entry && entry.socket !== socket) {
    for (const lease of [...entry.leases]) stopLease(entry, lease);
    entry = null;
  }
  if (!entry) entry = createEntry(socket, chatId, options);

  const lease = { stopped: false, capTimer: null };
  entry.leases.add(lease);
  entry.count += 1;

  const now = Date.now();
  if (entry.count === 1 || now - entry.lastSentAt >= MIN_SEND_INTERVAL_MS) {
    entry.lastSentAt = now;
    sendPresenceSafely(socket, 'composing', chatId, entry.isSocketActive);
  }

  if (!entry.heartbeat) {
    entry.heartbeat = setInterval(() => {
      if (activeByChat.get(chatId) !== entry || entry.count <= 0) {
        clearEntry(entry);
        return;
      }
      const tick = Date.now();
      if (tick - entry.lastSentAt < MIN_SEND_INTERVAL_MS) return;
      entry.lastSentAt = tick;
      sendPresenceSafely(entry.socket, 'composing', chatId, entry.isSocketActive);
    }, entry.heartbeatMs);
    entry.heartbeat.unref?.();
  }

  lease.capTimer = setTimeout(() => stopLease(entry, lease), entry.maxDurationMs);
  lease.capTimer.unref?.();

  return () => stopLease(entry, lease);
}

export async function withTyping(socket, chatId, task, options = {}) {
  if (typeof task !== 'function') throw new TypeError('withTyping requires a task function.');
  let stop = () => {};
  let delayTimer = null;
  const startDelayMs = Math.max(0, Number(options.startDelayMs) || 0);
  try {
    const pendingTask = Promise.resolve().then(task);
    if (startDelayMs > 0) {
      const delay = new Promise((resolve) => {
        delayTimer = setTimeout(() => {
          stop = startTyping(socket, chatId, options);
          resolve();
        }, startDelayMs);
        delayTimer.unref?.();
      });
      await Promise.race([pendingTask, delay]);
    } else {
      stop = startTyping(socket, chatId, options);
    }
    return await pendingTask;
  } finally {
    if (delayTimer) clearTimeout(delayTimer);
    stop();
  }
}

export function resetTyping(socket = null) {
  for (const entry of [...activeByChat.values()]) {
    if (socket && entry.socket !== socket) continue;
    clearEntry(entry);
    for (const lease of entry.leases) {
      lease.stopped = true;
      if (lease.capTimer) clearTimeout(lease.capTimer);
      lease.capTimer = null;
    }
    entry.leases.clear();
    entry.count = 0;
    if (activeByChat.get(entry.chatId) === entry) activeByChat.delete(entry.chatId);
    sendPresenceSafely(entry.socket, 'paused', entry.chatId, entry.isSocketActive);
  }
}

export function getTypingStats() {
  return Object.freeze({
    activeChats: activeByChat.size,
    activeTasks: [...activeByChat.values()].reduce((total, entry) => total + entry.count, 0),
  });
}
