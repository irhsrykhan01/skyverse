import assert from 'node:assert/strict';
import { createFairMessageQueue } from '../utils/message-queue.js';
import { createMessageDeduplicator } from '../utils/idempotency.js';
import { createIngressDeduplicationKey } from '../message/ingress.js';
import { withTimeout } from '../utils/with-timeout.js';
import { resolveSenderJid } from '../message/context.js';

assert.equal(resolveSenderJid({
  key: { remoteJid: '120363000000000000@g.us', id: 'missing-participant' },
}, { user: { id: '6280000000000@s.whatsapp.net' } }), null,
'Group messages without participant or participantAlt must not be assigned the group JID as a sender.');
assert.equal(resolveSenderJid({
  key: { remoteJid: '120363000000000000@g.us', participantAlt: '6281111111111@s.whatsapp.net' },
}, {}), '6281111111111@s.whatsapp.net');
assert.equal(resolveSenderJid({
  key: { remoteJid: '6282222222222@s.whatsapp.net' },
}, {}), '6282222222222@s.whatsapp.net');
assert.equal(resolveSenderJid({
  key: { remoteJid: '6282222222222@s.whatsapp.net', fromMe: true },
}, { user: { id: '6283333333333@s.whatsapp.net' } }), '6283333333333@s.whatsapp.net');

// A metadata request that never settles must not hold a message worker forever.
assert.equal(await withTimeout(Promise.resolve('metadata'), 100), 'metadata');
await assert.rejects(
  withTimeout(new Promise(() => {}), 10, {
    message: 'metadata lookup timeout',
    code: 'GROUP_METADATA_TIMEOUT',
  }),
  (error) => error.code === 'GROUP_METADATA_TIMEOUT' && error.message === 'metadata lookup timeout',
);

let clock = 1_000;
const dedupe = createMessageDeduplicator({ ttlMs: 60_000, maxEntries: 20_000, now: () => clock });
const duplicateClaims = await Promise.all(Array.from({ length: 1_000 }, () => dedupe.claim('group@g.us:one-message-id')));
assert.equal(duplicateClaims.filter(Boolean).length, 1, 'Concurrent duplicate deliveries must produce exactly one successful claim.');
assert.equal(dedupe.size, 1);
assert.equal(dedupe.claim('group@g.us:one-message-id'), false);
assert.equal(dedupe.claim('another-group@g.us:one-message-id'), true, 'The same message ID in a different chat must remain independent.');
clock += 60_001;
assert.equal(dedupe.claim('group@g.us:one-message-id'), true, 'Expired idempotency keys must become reusable.');

// All runtimes may share one bounded coordinator, but message identity must be
// scoped to the WhatsApp account that received it. A message ID seen by the
// primary account must not suppress the same ID delivered to a JadiBot account.
let ingressClock = 10_000;
const sharedIngress = createMessageDeduplicator({ ttlMs: 120_000, maxEntries: 20_000, now: () => ingressClock });
const primaryKey = createIngressDeduplicationKey({
  primaryRuntime: true,
  chatId: '120363000000000000@g.us',
  messageId: 'same-message-id',
});
const childOneKey = createIngressDeduplicationKey({
  primaryRuntime: false,
  instanceNumber: '6281111111111',
  chatId: '120363000000000000@g.us',
  messageId: 'same-message-id',
});
const childTwoKey = createIngressDeduplicationKey({
  primaryRuntime: false,
  instanceNumber: '6282222222222',
  chatId: '120363000000000000@g.us',
  messageId: 'same-message-id',
});
assert.notEqual(primaryKey, childOneKey, 'Primary and JadiBot ingress keys must be isolated.');
assert.notEqual(childOneKey, childTwoKey, 'Different JadiBot accounts must have independent ingress keys.');
const reusedIdAtFirstTimestamp = createIngressDeduplicationKey({
  primaryRuntime: true,
  chatId: '120363000000000000@g.us',
  messageId: 'reused-message-id',
  participantId: '6281111111111@s.whatsapp.net',
  messageTimestamp: 1_800_000_000,
});
const reusedIdAtSecondTimestamp = createIngressDeduplicationKey({
  primaryRuntime: true,
  chatId: '120363000000000000@g.us',
  messageId: 'reused-message-id',
  participantId: '6281111111111@s.whatsapp.net',
  messageTimestamp: 1_800_000_001,
});
assert.notEqual(reusedIdAtFirstTimestamp, reusedIdAtSecondTimestamp,
  'A reused message ID at a different WhatsApp timestamp must not suppress a new message.');
assert.equal(createIngressDeduplicationKey({
  primaryRuntime: true,
  chatId: '120363000000000000@g.us',
  messageId: 'reused-message-id',
  participantId: '6281111111111@s.whatsapp.net',
  messageTimestamp: 1_800_000_000,
}), reusedIdAtFirstTimestamp, 'Redelivery of the same message must keep a stable idempotency key.');
assert.equal(sharedIngress.claim(reusedIdAtFirstTimestamp), true,
  'The first Sound Sticker request must be accepted.');
assert.equal(sharedIngress.claim(reusedIdAtSecondTimestamp), true,
  'A second new Sound Sticker request must not be mistaken for the first request.');
assert.equal(sharedIngress.claim(reusedIdAtSecondTimestamp), false,
  'Redelivery of the second request must still be deduplicated.');
assert.equal(sharedIngress.claim(primaryKey), true, 'Primary must accept its first delivery.');
assert.equal(sharedIngress.claim(primaryKey), false, 'Primary duplicate delivery must be suppressed.');
assert.equal(sharedIngress.claim(childOneKey), true, 'JadiBot one must accept the same message ID independently.');
assert.equal(sharedIngress.claim(childOneKey), false, 'JadiBot one duplicate delivery must be suppressed.');
assert.equal(sharedIngress.claim(childTwoKey), true, 'JadiBot two must accept the same message ID independently.');
assert.equal(sharedIngress.claim(primaryKey), false, 'A child delivery must not clear primary deduplication state.');
// Verify the command-boundary guard independently of ingress delivery handling.
let executionClock = 20_000;
const sharedCommandExecution = createMessageDeduplicator({
  ttlMs: 5 * 60_000,
  maxEntries: 20_000,
  now: () => executionClock,
});
const primaryCommandKey = JSON.stringify([primaryKey, 'saudio']);
const childCommandKey = JSON.stringify([childOneKey, 'saudio']);
const executionClaims = await Promise.all(
  Array.from({ length: 1_000 }, () => sharedCommandExecution.claim(primaryCommandKey)),
);
assert.equal(executionClaims.filter(Boolean).length, 1,
  'A single WhatsApp command message must execute once across concurrent engine paths.');
assert.equal(sharedCommandExecution.claim(primaryCommandKey), false,
  'A repeated command delivery must be blocked at the command boundary.');
assert.equal(sharedCommandExecution.claim(childCommandKey), true,
  'Different WhatsApp runtimes must keep independent command execution claims.');
executionClock += 5 * 60_000 + 1;
assert.equal(sharedCommandExecution.claim(primaryCommandKey), true,
  'Command execution claims must expire after the configured TTL.');

ingressClock += 120_001;
assert.equal(sharedIngress.claim(primaryKey), true, 'Scoped ingress keys must expire normally.');
assert.equal(sharedIngress.claim(childOneKey), true, 'Scoped child keys must expire normally.');

let active = 0;
let maxActive = 0;
const activeByChat = new Map();
const observedByChat = new Map();
const queue = createFairMessageQueue({
  concurrency: 4,
  maxPending: 250,
  maxPendingPerChat: 50,
  run: async (task, chatId) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    const currentChat = (activeByChat.get(chatId) ?? 0) + 1;
    activeByChat.set(chatId, currentChat);
    assert.equal(currentChat, 1, 'Messages from one chat must never execute concurrently.');
    const seen = observedByChat.get(chatId) ?? [];
    seen.push(task.sequence);
    observedByChat.set(chatId, seen);
    await new Promise((resolve) => setTimeout(resolve, 1));
    activeByChat.set(chatId, activeByChat.get(chatId) - 1);
    active -= 1;
  },
  onError: (error) => { throw error; },
});

let accepted = 0;
let rejected = 0;
for (let sequence = 0; sequence < 2_000; sequence += 1) {
  const chatId = 'stress-' + (sequence % 20) + '@g.us';
  const result = queue.enqueue(chatId, { sequence });
  if (result.accepted) accepted += 1;
  else rejected += 1;
}
const peak = queue.getStats();
assert.ok(peak.activeWorkers <= 4, 'Queue exceeded its worker concurrency limit.');
assert.ok(peak.pendingMessages <= 250, 'Queue exceeded its global pending limit.');
assert.ok(peak.queuedChats <= 20, 'Queue retained unexpected chat states.');
assert.ok(rejected > 0, 'Stress test did not exercise overload rejection.');
assert.equal(accepted + rejected, 2_000);

for (let attempt = 0; attempt < 10_000; attempt += 1) {
  const stats = queue.getStats();
  if (stats.activeWorkers === 0 && stats.pendingMessages === 0) break;
  await new Promise((resolve) => setTimeout(resolve, 2));
}
const finalStats = queue.getStats();
assert.equal(finalStats.pendingMessages, 0, 'Queue did not drain after load subsided.');
assert.equal(finalStats.activeWorkers, 0, 'Workers remained active after queue drain.');
assert.equal(finalStats.processedMessages, accepted, 'Accepted messages were lost or executed more than once.');
assert.equal(finalStats.rejectedMessages, rejected, 'Rejected-message accounting is inconsistent.');
assert.ok(maxActive <= 4, 'Observed worker concurrency exceeded the configured limit.');
for (const sequences of observedByChat.values()) {
  for (let index = 1; index < sequences.length; index += 1) {
    assert.ok(sequences[index] > sequences[index - 1], 'Per-chat FIFO ordering was violated.');
  }
}

// Queue telemetry must expose wait and execution durations and retain rejection details.
let releaseFirst;
const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
let starts = 0;
const rejectedEvents = [];
const telemetryQueue = createFairMessageQueue({
  concurrency: 1,
  maxPending: 2,
  maxPendingPerChat: 1,
  run: async (task) => {
    starts += 1;
    if (task.id === 'first') await firstGate;
  },
  onReject: (task, chatId, metrics) => rejectedEvents.push({ task, chatId, ...metrics }),
});
assert.equal(telemetryQueue.enqueue('telemetry@g.us', { id: 'first' }).accepted, true);
assert.equal(telemetryQueue.enqueue('telemetry@g.us', { id: 'second' }).accepted, true);
const rejectedTelemetry = telemetryQueue.enqueue('telemetry@g.us', { id: 'third' });
assert.equal(rejectedTelemetry.accepted, false);
assert.equal(rejectedTelemetry.reason, 'chat_capacity');
assert.equal(rejectedEvents.length, 1);
assert.equal(rejectedEvents[0].task.id, 'third');
assert.equal(rejectedEvents[0].reason, 'chat_capacity');
await new Promise((resolve) => setTimeout(resolve, 10));
releaseFirst();
for (let attempt = 0; attempt < 1_000; attempt += 1) {
  const stats = telemetryQueue.getStats();
  if (stats.activeWorkers === 0 && stats.pendingMessages === 0) break;
  await new Promise((resolve) => setTimeout(resolve, 2));
}
const telemetryStats = telemetryQueue.getStats();
assert.equal(starts, 2, 'Only accepted tasks should execute.');
assert.equal(telemetryStats.enqueuedMessages, 2);
assert.equal(telemetryStats.processedMessages, 2);
assert.equal(telemetryStats.rejectedMessages, 1);
assert.ok(telemetryStats.totalQueueWaitMs >= 0);
assert.ok(telemetryStats.maxQueueWaitMs >= 0);
assert.ok(telemetryStats.totalExecutionMs >= 0);
assert.ok(telemetryStats.averageExecutionMs >= 0);

let releaseDrain;
const drainGate = new Promise((resolve) => { releaseDrain = resolve; });
const drainStarted = [];
const drainQueue = createFairMessageQueue({
  concurrency: 1,
  maxPending: 4,
  maxPendingPerChat: 4,
  run: async (task) => {
    drainStarted.push(task.id);
    if (task.id === 'active') await drainGate;
  },
});
assert.equal(drainQueue.enqueue('drain@g.us', { id: 'active' }).accepted, true);
assert.equal(drainQueue.enqueue('drain@g.us', { id: 'pending' }).accepted, true);
const drainPromise = drainQueue.stop();
assert.equal(drainQueue.getStats().accepting, false, 'Queue stop must close admission before draining.');
assert.deepEqual(drainQueue.enqueue('drain@g.us', { id: 'late' }), { accepted: false, reason: 'queue_stopped' },
  'A stopped queue must reject new work instead of racing database shutdown.');
await new Promise((resolve) => setTimeout(resolve, 5));
assert.deepEqual(drainStarted, ['active'], 'Queued work must wait behind the active worker.');
releaseDrain();
await drainPromise;
assert.deepEqual(drainStarted, ['active', 'pending'], 'Graceful queue stop must drain already accepted work in FIFO order.');
assert.equal(drainQueue.getStats().activeWorkers, 0);
assert.equal(drainQueue.getStats().pendingMessages, 0);

console.log(`Message engine stress tests passed: ${accepted} accepted, ${rejected} rejected at capacity, max concurrency ${maxActive}/4; per-chat FIFO, ingress + command-boundary duplicate guards, queue telemetry and overload reporting verified.`);
