import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

const MAX_HISTORY = 200;
const VALID_NOTIFICATION_STATES = new Set([
  'not_configured', 'waiting_for_connection', 'sent', 'failed',
]);

function normalizeOwnerNumber(value) {
  const digits = String(value ?? '').split('@')[0].split(':')[0].replace(/\D/g, '');
  return digits.length >= 8 && digits.length <= 15 ? digits : null;
}

function safeProvider(value) {
  const normalized = String(value ?? 'unknown').trim().toLowerCase()
    .replace(/[^a-z0-9:_-]/g, '').slice(0, 64);
  return normalized || 'unknown';
}

function safeCode(value) {
  const normalized = String(value ?? 'PROVIDER_ERROR').trim().toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '').slice(0, 40);
  return normalized || 'PROVIDER_ERROR';
}

function safeStatus(value) {
  const status = Number(value);
  return Number.isInteger(status) && status >= 100 && status <= 599 ? status : null;
}

function safeTimestamp(value, fallback) {
  const timestamp = Number(value);
  return Number.isFinite(timestamp) && timestamp > 0 ? Math.floor(timestamp) : fallback;
}

function safeHistoryEntry(entry, now) {
  if (!entry || !['failure', 'recovery'].includes(entry.type)) return null;
  return {
    type: entry.type,
    provider: safeProvider(entry.provider),
    code: entry.type === 'recovery' ? 'RECOVERED' : safeCode(entry.code),
    status: entry.type === 'recovery' ? null : safeStatus(entry.status),
    retryable: entry.type === 'failure' && entry.retryable === true,
    at: safeTimestamp(entry.at, now),
    lastAt: safeTimestamp(entry.lastAt, safeTimestamp(entry.at, now)),
    count: Math.max(1, Math.min(1_000_000, Math.floor(Number(entry.count) || 1))),
  };
}

function safeRuntimeText(value) {
  return String(value ?? 'Unknown error')
    .replace(/https?:\/\/[^\s"'\x60<>]+/gi, '[URL disembunyikan]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/\b(api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|password|secret)\b\s*[:=]\s*["']?[^,\s"'&}]+/gi, '[credential disembunyikan]')
    .replace(/\b[A-Za-z0-9_-]{36,}\b/g, '[data disembunyikan]')
    .replace(/(?:[A-Za-z]:\\|\/)(?:[\w.-]+[\\/]){2,}[\w.-]*/g, '[path disembunyikan]')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, 220) || 'Error tidak memiliki detail aman.';
}

function safeRuntimeCommand(value) {
  const command = String(value ?? 'unknown').trim().toLowerCase()
    .replace(/[^a-z0-9_-]/g, '').slice(0, 40);
  return command || 'unknown';
}

function safeRuntimeSource(value) {
  const source = String(value ?? 'runtime').trim().toLowerCase()
    .replace(/[^a-z0-9_-]/g, '').slice(0, 40);
  return source || 'runtime';
}

function safeRuntimeEntry(entry, now) {
  if (!entry || typeof entry !== 'object') return null;
  const command = safeRuntimeCommand(entry.command);
  const source = safeRuntimeSource(entry.source);
  const code = safeCode(entry.code);
  const summary = safeRuntimeText(entry.summary);
  const id = createHash('sha256').update([source, command, code, summary].join('|')).digest('hex').slice(0, 24);
  return {
    id,
    source,
    command,
    code,
    summary,
    at: safeTimestamp(entry.at, now),
    lastAt: safeTimestamp(entry.lastAt, safeTimestamp(entry.at, now)),
    count: Math.max(1, Math.min(1_000_000, Math.floor(Number(entry.count) || 1))),
    notifiedAt: safeTimestamp(entry.notifiedAt, null),
  };
}

function jakartaStartOfDay(timestamp) {
  const date = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(timestamp);
  return Date.parse(date + 'T00:00:00+07:00');
}

function formatTime(timestamp) {
  return new Date(timestamp).toLocaleString('id-ID', {
    timeZone: 'Asia/Jakarta',
    dateStyle: 'short',
    timeStyle: 'medium',
  }) + ' WIB';
}

function createAlertText(event) {
  const provider = safeProvider(event.provider);
  if (event.type === 'recovery') {
    return [
      '✅ *SKYVERSE API WATCHDOG*',
      '',
      'Provider kembali merespons normal.',
      'Provider: ' + provider,
      'Status: RECOVERED',
      'Waktu: ' + formatTime(event.at),
    ].join('\n');
  }

  if (event.type === 'runtime_error') {
    return [
      '🚨 *SKYVERSE BOT ERROR*',
      '',
      'Error baru terdeteksi saat bot memproses pekerjaan.',
      'Command: .' + safeRuntimeCommand(event.command),
      'Sumber: ' + safeRuntimeSource(event.source),
      'Kode: ' + safeCode(event.code),
      'Detail: ' + safeRuntimeText(event.summary),
      'Waktu: ' + formatTime(event.at),
      '',
      'Data pesan member, URL, dan kredensial tidak disertakan.',
    ].join('\n');
  }

  const status = safeStatus(event.status);
  return [
    '⚠️ *SKYVERSE API WATCHDOG*',
    '',
    'Kegagalan API terdeteksi.',
    'Provider: ' + provider,
    'Kode: ' + safeCode(event.code),
    'HTTP: ' + (status ?? 'tidak tersedia'),
    'Retryable: ' + (event.retryable ? 'ya' : 'tidak'),
    'Waktu: ' + formatTime(event.at),
    '',
    'Detail request dan kredensial sengaja tidak disertakan.',
  ].join('\n');
}

export function createApiWatchdog({
  config = {},
  logger = null,
  filePath = null,
  now = Date.now,
} = {}) {
  const ownerNumber = normalizeOwnerNumber(config.ownerNumber);
  const ownerJid = ownerNumber ? ownerNumber + '@s.whatsapp.net' : null;
  const storagePath = resolve(filePath ?? config.apiWatchdogPath ?? './data/api-watchdog.json');

  let history = [];
  const activeFailures = new Map();
  const runtimeErrors = new Map();
  let socket = null;
  let persistenceQueue = Promise.resolve();
  let notificationQueue = Promise.resolve();
  let initialized = false;
  const notification = {
    status: ownerJid ? 'waiting_for_connection' : 'not_configured',
    lastAttemptAt: null,
    lastSentAt: null,
    lastErrorCode: null,
  };

  function currentDocument() {
    return {
      version: 2,
      history: history.slice(-MAX_HISTORY),
      activeFailures: [...activeFailures.values()].map((item) => ({ ...item })),
      runtimeErrors: [...runtimeErrors.values()].map((item) => ({ ...item })).slice(-100),
      notification: { ...notification },
    };
  }

  function persist() {
    const document = JSON.stringify(currentDocument(), null, 2) + '\n';
    persistenceQueue = persistenceQueue.then(async () => {
      await mkdir(dirname(storagePath), { recursive: true });
      const temporaryPath = storagePath + '.' + randomUUID() + '.tmp';
      try {
        await writeFile(temporaryPath, document, { encoding: 'utf8', mode: 0o600 });
        await rename(temporaryPath, storagePath);
      } catch (error) {
        try { await import('node:fs/promises').then((fs) => fs.rm(temporaryPath, { force: true })); } catch {}
        try { logger?.warn?.('API Watchdog could not persist its sanitized state.'); } catch {}
      }
    }).catch(() => {
      try { logger?.warn?.('API Watchdog persistence queue failed.'); } catch {}
    });
    return persistenceQueue;
  }

  async function initialize() {
    if (initialized) return getSnapshot();
    initialized = true;
    try {
      const parsed = JSON.parse(await readFile(storagePath, 'utf8'));
      if (parsed?.version === 1 || parsed?.version === 2) {
        history = (Array.isArray(parsed.history) ? parsed.history : [])
          .map((entry) => safeHistoryEntry(entry, now()))
          .filter(Boolean)
          .slice(-MAX_HISTORY);
        for (const entry of Array.isArray(parsed.activeFailures) ? parsed.activeFailures : []) {
          const safe = safeHistoryEntry({ ...entry, type: 'failure' }, now());
          if (!safe) continue;
          activeFailures.set(safe.provider, {
            ...safe,
            notifiedAt: safeTimestamp(entry.notifiedAt, null),
          });
        }
        for (const entry of Array.isArray(parsed.runtimeErrors) ? parsed.runtimeErrors : []) {
          const safe = safeRuntimeEntry(entry, now());
          if (safe) runtimeErrors.set(safe.id, safe);
        }
        const stored = parsed.notification ?? {};
        notification.status = VALID_NOTIFICATION_STATES.has(stored.status)
          ? stored.status
          : (ownerJid ? 'waiting_for_connection' : 'not_configured');
        notification.lastAttemptAt = safeTimestamp(stored.lastAttemptAt, null);
        notification.lastSentAt = safeTimestamp(stored.lastSentAt, null);
        notification.lastErrorCode = stored.lastErrorCode === 'WHATSAPP_SEND_FAILED'
          ? 'WHATSAPP_SEND_FAILED'
          : null;
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        try { logger?.warn?.('API Watchdog state was unreadable; starting with an empty sanitized history.'); } catch {}
      }
    }
    await persist();
    return getSnapshot();
  }

  function enqueueNotification(event) {
    notificationQueue = notificationQueue.then(async () => {
      notification.lastAttemptAt = now();
      if (!ownerJid) {
        notification.status = 'not_configured';
        notification.lastErrorCode = null;
        await persist();
        return;
      }
      if (!socket || typeof socket.sendMessage !== 'function') {
        notification.status = 'waiting_for_connection';
        notification.lastErrorCode = null;
        await persist();
        return;
      }
      try {
        await socket.sendMessage(ownerJid, { text: createAlertText(event) });
        notification.status = 'sent';
        notification.lastSentAt = now();
        notification.lastErrorCode = null;
        if (event.type === 'failure') {
          const active = activeFailures.get(safeProvider(event.provider));
          if (active) active.notifiedAt = notification.lastSentAt;
        } else if (event.type === 'runtime_error') {
          const active = runtimeErrors.get(String(event.id ?? ''));
          if (active) active.notifiedAt = notification.lastSentAt;
        }
      } catch {
        notification.status = 'failed';
        notification.lastErrorCode = 'WHATSAPP_SEND_FAILED';
      }
      await persist();
    }).catch(() => {
      notification.status = 'failed';
      notification.lastErrorCode = 'WHATSAPP_SEND_FAILED';
    });
    return notificationQueue;
  }

  function attachSocket(primarySocket) {
    socket = primarySocket && typeof primarySocket.sendMessage === 'function'
      ? primarySocket
      : null;
    if (socket && ownerJid) {
      for (const active of activeFailures.values()) {
        if (!active.notifiedAt) enqueueNotification({ ...active, type: 'failure' });
      }
      for (const active of runtimeErrors.values()) {
        if (!active.notifiedAt) enqueueNotification({ ...active, type: 'runtime_error' });
      }
    }
    return Boolean(socket);
  }

  async function recordFailure(event = {}) {
    const provider = safeProvider(event.provider);
    const code = safeCode(event.code);
    const at = safeTimestamp(event.at, now());
    const status = safeStatus(event.status);
    const retryable = event.retryable === true;
    const previous = activeFailures.get(provider);
    if (previous && previous.code === code && previous.status === status) {
      previous.count = Math.min(1_000_000, previous.count + 1);
      previous.lastAt = at;
      const latest = [...history].reverse().find((entry) =>
        entry.type === 'failure' && entry.provider === provider && entry.code === code,
      );
      if (latest) {
        latest.count = previous.count;
        latest.lastAt = at;
      }
      await persist();
      return false;
    }

    const failure = {
      type: 'failure',
      provider,
      code,
      status,
      retryable,
      at,
      lastAt: at,
      count: 1,
      notifiedAt: null,
    };
    activeFailures.set(provider, failure);
    history.push({
      type: 'failure',
      provider,
      code,
      status,
      retryable,
      at,
      lastAt: at,
      count: 1,
    });
    history = history.slice(-MAX_HISTORY);
    await persist();
    await enqueueNotification(failure);
    return true;
  }

  async function recordSuccess(event = {}) {
    const provider = safeProvider(event.provider);
    const previous = activeFailures.get(provider);
    if (!previous) return false;
    activeFailures.delete(provider);
    const recovery = {
      type: 'recovery',
      provider,
      code: 'RECOVERED',
      status: null,
      retryable: false,
      at: now(),
      lastAt: now(),
      count: 1,
    };
    history.push(recovery);
    history = history.slice(-MAX_HISTORY);
    await persist();
    await enqueueNotification(recovery);
    return true;
  }

  async function recordRuntimeError(event = {}) {
    const safe = safeRuntimeEntry({
      source: event.source,
      command: event.command,
      code: event.code ?? event.error?.code ?? event.error?.name,
      summary: event.summary ?? event.error?.message ?? event.error,
      at: event.at ?? now(),
      lastAt: event.at ?? now(),
      count: 1,
    }, now());
    const previous = runtimeErrors.get(safe.id);
    if (previous) {
      previous.count = Math.min(1_000_000, previous.count + 1);
      previous.lastAt = safe.lastAt;
      if (!previous.notifiedAt) await enqueueNotification({ ...previous, type: 'runtime_error' });
      await persist();
      return false;
    }
    runtimeErrors.set(safe.id, safe);
    while (runtimeErrors.size > 100) runtimeErrors.delete(runtimeErrors.keys().next().value);
    await persist();
    await enqueueNotification({ ...safe, type: 'runtime_error' });
    return true;
  }

  async function resolveRuntimeErrors({ command } = {}) {
    const target = safeRuntimeCommand(command);
    if (target === 'unknown') return 0;
    let resolved = 0;
    for (const [id, entry] of runtimeErrors) {
      if (entry.command !== target) continue;
      runtimeErrors.delete(id);
      resolved += 1;
    }
    if (resolved) await persist();
    return resolved;
  }

  function getRuntimeErrors({ limit = 15 } = {}) {
    const safeLimit = Math.max(1, Math.min(50, Math.floor(Number(limit) || 15)));
    return [...runtimeErrors.values()]
      .sort((a, b) => b.lastAt - a.lastAt)
      .slice(0, safeLimit)
      .map((entry) => Object.freeze({ ...entry }));
  }

  function getSnapshot() {
    return Object.freeze({
      history: history.map((entry) => Object.freeze({ ...entry })),
      runtimeErrors: getRuntimeErrors({ limit: 100 }),
      activeFailures: [...activeFailures.values()].map((entry) => Object.freeze({
        type: 'failure',
        provider: entry.provider,
        code: entry.code,
        status: entry.status,
        retryable: entry.retryable,
        at: entry.at,
        lastAt: entry.lastAt,
        count: entry.count,
        notifiedAt: entry.notifiedAt,
      })),
      notifications: Object.freeze({
        configured: Boolean(ownerJid),
        socketConnected: Boolean(socket),
        status: notification.status,
        lastAttemptAt: notification.lastAttemptAt,
        lastSentAt: notification.lastSentAt,
        lastErrorCode: notification.lastErrorCode,
      }),
    });
  }

  function getErrors({ today = false, limit = 10 } = {}) {
    const start = today ? jakartaStartOfDay(now()) : 0;
    const safeLimit = Math.max(1, Math.min(50, Math.floor(Number(limit) || 10)));
    return history
      .filter((entry) => entry.type === 'failure' && entry.at >= start)
      .slice(-safeLimit)
      .reverse()
      .map((entry) => Object.freeze({ ...entry }));
  }

  async function flush() {
    await notificationQueue;
    await persistenceQueue;
  }

  return Object.freeze({
    initialize,
    attachSocket,
    recordFailure,
    recordSuccess,
    getSnapshot,
    getErrors,
    recordRuntimeError,
    resolveRuntimeErrors,
    getRuntimeErrors,
    flush,
  });
}
