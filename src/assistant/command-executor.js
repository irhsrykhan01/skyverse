import { normalizeAssistantRawArgs, resolveAssistantTool } from './command-tools.js';

const RESULT_STATUSES = new Set(['ok', 'denied', 'blocked', 'needs_confirm', 'not_found', 'error']);

function result({ executed = false, status, command = null, messageCountSent = 0, summary = '', error = null }) {
  return Object.freeze({
    executed: Boolean(executed),
    status,
    command,
    messageCountSent: Math.max(0, Number(messageCountSent) || 0),
    summary: String(summary ?? ''),
    error: error ? String(error) : null,
  });
}

function safeErrorMessage(error) {
  const message = String(error?.message ?? error ?? 'Kesalahan tidak diketahui.')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/(?:api[_-]?key|token|secret|password)\s*[:=]\s*\S+/gi, '[redacted]')
    .slice(0, 300);
  return message || 'Command gagal dijalankan.';
}

/**
 * Execute a proposed command only through the real message dispatcher.
 *
 * originalContext.dispatchCommand must be provided by the dispatcher integration
 * and is responsible for running its existing permission, premium, cooldown,
 * limit, fee, accounting, and command execution pipeline. This bridge never calls
 * command.execute() directly and fails closed when that integration is absent.
 */
function hasValidConfirmation(confirmation, originalContext) {
  if (!confirmation || confirmation.confirmed !== true || !originalContext) return false;
  const senderKey = String(originalContext.senderPhoneJid || originalContext.senderJid || '');
  const createdAt = Number(confirmation.createdAt);
  const now = Date.now();
  return Boolean(
    confirmation.chatId
    && confirmation.chatId === originalContext.chatId
    && confirmation.senderKey
    && confirmation.senderKey === senderKey
    && Number.isFinite(createdAt)
    && createdAt <= now
    && now - createdAt <= 60000
  );
}

export async function executeCommandViaAssistant({ commandName, rawArgs = '', originalContext, confirmation = null } = {}) {
  let messageCountSent = 0;
  const requestedName = String(commandName ?? '').trim().toLowerCase();
  try {
    const registry = originalContext?.registry;
    const resolved = resolveAssistantTool(registry, requestedName);
    if (!resolved) {
      return result({ status: 'not_found', command: requestedName || null, summary: 'Command tidak ditemukan pada registry aktif.' });
    }

    const { command, policy } = resolved;
    if (policy.status === 'blocked') {
      return result({ status: 'blocked', command: command.name, summary: policy.reason });
    }
    if (policy.status === 'denied') {
      return result({ status: 'denied', command: command.name, summary: policy.reason });
    }
    if (policy.status === 'needs_confirm' && !hasValidConfirmation(confirmation, originalContext)) {
      return result({ status: 'needs_confirm', command: command.name, summary: policy.reason });
    }

    if (!originalContext || typeof originalContext.dispatchCommand !== 'function') {
      return result({
        status: 'error',
        command: command.name,
        summary: 'Dispatcher asli belum menyediakan dispatchCommand; eksekusi ditolak agar aturan command tidak terlewati.',
        error: 'ASSISTANT_DISPATCHER_UNAVAILABLE',
      });
    }
    if (!originalContext.message || !originalContext.socket || !originalContext.chatId || !originalContext.senderJid) {
      return result({
        status: 'error', command: command.name,
        summary: 'Context pesan asli tidak lengkap; eksekusi ditolak.',
        error: 'ASSISTANT_ORIGINAL_CONTEXT_INCOMPLETE',
      });
    }
    if (originalContext.isAssistantDispatch === true || Number(originalContext.aiDepth ?? 0) >= 1) {
      return result({ status: 'blocked', command: command.name, summary: 'Nested assistant dispatch ditolak untuk mencegah recursive execution.' });
    }

    const preservedRawArgs = normalizeAssistantRawArgs(rawArgs);
    const dispatchResult = await originalContext.dispatchCommand({
      command,
      commandName: command.name,
      rawArgs: preservedRawArgs,
      originalContext,
      flags: Object.freeze({ isAssistantDispatch: true, aiDepth: 1 }),
      onMessageSent: () => { messageCountSent += 1; },
    });

    const status = RESULT_STATUSES.has(dispatchResult?.status)
      ? dispatchResult.status
      : (dispatchResult?.executed === true ? 'ok' : 'error');
    return result({
      executed: dispatchResult?.executed === true,
      status,
      command: command.name,
      messageCountSent: Math.max(messageCountSent, Math.max(0, Number(dispatchResult?.messageCountSent) || 0)),
      summary: dispatchResult?.summary || (status === 'ok' ? `Command .${command.name} selesai melalui dispatcher SkyVerse.` : `Dispatcher mengembalikan status ${status}.`),
      error: dispatchResult?.error ?? null,
    });
  } catch (error) {
    return result({
      status: 'error',
      command: requestedName || null,
      messageCountSent,
      summary: 'Eksekusi command melalui assistant gagal. Error ditangani oleh bridge.',
      error: safeErrorMessage(error),
    });
  }
}
