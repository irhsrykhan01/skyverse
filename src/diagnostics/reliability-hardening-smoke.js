import assert from 'node:assert/strict';
import { redactErrorText, reportError } from '../utils/error-handler.js';
import { createMessageDeduplicator } from '../utils/idempotency.js';
import { createProviderHttpClient } from '../services/providers/http.js';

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
console.log('Reliability hardening tests passed: redaction, central error reporting, deduplication, and safe retry policy.');
