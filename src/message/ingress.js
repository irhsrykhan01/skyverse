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
  participantId = null,
  messageTimestamp = null,
} = {}) {
  if (typeof chatId !== 'string' || !chatId || typeof messageId !== 'string' || !messageId) {
    throw new TypeError('Ingress deduplication requires a chat ID and message ID.');
  }

  const runtimeScope = primaryRuntime
    ? 'primary'
    : 'jadibot:' + (String(instanceNumber ?? '').trim() || 'unassigned');

  // Message IDs are expected to be unique, but include the sender and
  // WhatsApp timestamp as collision guards. A reused ID must not suppress a
  // genuinely new command from the same chat.
  const senderScope = typeof participantId === 'string' && participantId
    ? participantId
    : null;
  const timestampScope = messageTimestamp === null || messageTimestamp === undefined
    ? null
    : String(messageTimestamp?.toString?.() ?? messageTimestamp);

  return JSON.stringify([runtimeScope, chatId, messageId, senderScope, timestampScope]);
}
