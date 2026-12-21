/**
 * Build an ingress idempotency key scoped to one WhatsApp account runtime.
 *
 * Baileys message IDs are not a global identity across independent WhatsApp
 * accounts. The primary session and each JadiBot session must therefore keep
 * separate claims even when chat JID and message ID happen to match.
 */
export function createIngressDeduplicationKey({
  primaryRuntime = true,
  instanceNumber = null,
  chatId,
  messageId,
} = {}) {
  if (typeof chatId !== 'string' || !chatId || typeof messageId !== 'string' || !messageId) {
    throw new TypeError('Ingress deduplication requires a chat ID and message ID.');
  }

  const runtimeScope = primaryRuntime
    ? 'primary'
    : 'jadibot:' + (String(instanceNumber ?? '').trim() || 'unassigned');

  return JSON.stringify([runtimeScope, chatId, messageId]);
}
