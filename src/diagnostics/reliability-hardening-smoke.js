import assert from 'node:assert/strict';
import { redactErrorText, reportError } from '../utils/error-handler.js';
import { createMessageDeduplicator } from '../utils/idempotency.js';
import { createProviderHttpClient } from '../services/providers/http.js';
import { EconomyManager } from '../economy/manager.js';

const redacted = redactErrorText('Request https://api.example.test/path?token=abc123 failed Authorization: Bearer supersecret');
assert(!redacted.includes('abc123') && !redacted.includes('supersecret'), 'Error redaction leaked URL query or bearer credentials.');
const logged = [];
reportError({ error: (message, details) => logged.push({ message, details }) }, new Error('failed https://host.test/?api_key=secret'), {
  context: 'test', details: { chatId: 'group@g.us' },
});
assert.equal(logged.length, 1);
assert(!JSON.stringify(logged).includes('secret'), 'Central error reporter leaked a secret.');

let clock = 1_000;
const dedupe = createMessageDeduplicator({ ttlMs: 100, maxEntries: 2, now: () => clock });
assert.equal(dedupe.claim('chat:message-1'), true);
assert.equal(dedupe.claim('chat:message-1'), false, 'Duplicate message was accepted.');
assert.equal(dedupe.claim('chat:message-2'), true);
assert.equal(dedupe.claim('chat:message-3'), true);
assert.equal(dedupe.size, 2, 'Deduplicator exceeded its memory bound.');
clock += 101;
assert.equal(dedupe.claim('chat:message-1'), true, 'Expired message key was not reusable.');

let postCalls = 0;
const postClient = createProviderHttpClient({
  fetchImpl: async () => { postCalls += 1; return new Response('temporary failure', { status: 503 }); },
  retries: 2,
  sleep: async () => {},
});
try {
  await postClient.requestJson('post-no-retry', 'https://example.invalid/write', { method: 'POST', body: 'payload' });
  assert.fail('POST request unexpectedly succeeded.');
} catch (error) {
  assert.equal(error.status, 503);
}
assert.equal(postCalls, 1, 'Non-idempotent POST was retried without explicit opt-in.');

let getCalls = 0;
const getClient = createProviderHttpClient({
  fetchImpl: async () => {
    getCalls += 1;
    return getCalls === 1
      ? new Response('temporary failure', { status: 503 })
      : new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  },
  retries: 1,
  sleep: async () => {},
});
assert.deepEqual(await getClient.requestJson('get-retry', 'https://example.invalid/read'), { ok: true });
assert.equal(getCalls, 2, 'Idempotent GET did not retry a transient failure.');

const timeoutClient = createProviderHttpClient({
  fetchImpl: async (_url, { signal }) => new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }),
  timeoutMs: 1_000,
  retries: 0,
});
await assert.rejects(
  timeoutClient.requestJson('caller-signal-timeout', 'https://example.invalid/hang', {
    signal: new AbortController().signal,
  }),
  (error) => error.code === 'TIMEOUT',
  'A caller-provided AbortSignal must not disable the provider request timeout.',
);
let circuitClock = 1_000;
let circuitFails = true;
const circuitClient = createProviderHttpClient({
  fetchImpl: async () => circuitFails
    ? new Response('temporary failure', { status: 503 })
    : new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } }),
  retries: 0,
  failureThreshold: 1,
  cooldownMs: 5_000,
  now: () => circuitClock,
});
assert.equal(circuitClient.getStatus().length, 0, 'Unused provider circuits should not appear in diagnostics.');
await assert.rejects(circuitClient.requestJson('health-provider', 'https://example.invalid/status'));
assert.deepEqual(circuitClient.getStatus()[0], {
  provider: 'health-provider',
  state: 'open',
  failures: 1,
  retryInMs: 5_000,
  probeInFlight: false,
}, 'Circuit diagnostics must expose an open provider and its bounded retry delay.');
circuitClock += 5_001;
assert.equal(circuitClient.getStatus()[0]?.state, 'half-open', 'Expired provider circuit must be reported as half-open.');
circuitFails = false;
assert.deepEqual(await circuitClient.requestJson('health-provider', 'https://example.invalid/status'), { ok: true });
assert.equal(circuitClient.getStatus()[0]?.state, 'closed', 'Successful half-open probe must close the provider circuit.');
assert.equal(circuitClient.getStatus()[0]?.failures, 0, 'Successful half-open probe must clear provider failures.');

const touchWrites = [];
const touchEconomy = new EconomyManager({
  repositories: { users: {}, economy: {} },
  database: { exec: (...args) => touchWrites.push(args) },
});
const touchGroup = '120363000000000000@g.us';
const touchUser = '628123456789@s.whatsapp.net';
assert.equal(touchEconomy.touchGroupMember(touchGroup, touchUser), true, 'First group activity must be persisted.');
assert.equal(touchEconomy.touchGroupMember(touchGroup, touchUser), false, 'Repeated activity inside the throttle window must be skipped.');
assert.equal(touchWrites.length, 1, 'Group activity throttle must eliminate repeated writes.');
assert.equal(touchEconomy.touchGroupMember('120363000000000001@g.us', touchUser), true, 'The same member must be tracked independently in another group.');
assert.equal(touchWrites.length, 2, 'Different group memberships must each be persisted.');

console.log('Reliability hardening tests passed: redaction, central error reporting, deduplication, and safe retry policy.');
