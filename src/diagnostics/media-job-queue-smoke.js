import assert from 'node:assert/strict';
import { enqueueMediaJob, getMediaJobQueueStats, stopMediaJobQueue } from '../utils/media-job-queue.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const before = getMediaJobQueueStats();
let active = 0;
let peak = 0;
let completed = 0;
const reactions = [];
const replies = [];

function context(index) {
  return {
    chatId: 'media-load-' + index + '@g.us',
    command: { name: 'media-load-test' },
    message: { key: { id: 'media-' + index } },
    react: async (emoji) => { reactions.push({ index, emoji }); },
    reply: async (message) => { replies.push({ index, message }); },
  };
}

for (let index = 0; index < 8; index += 1) {
  const accepted = enqueueMediaJob(context(index), async () => {
    active += 1;
    peak = Math.max(peak, active);
    await sleep(60);
    active -= 1;
    completed += 1;
  });
  assert.equal(accepted, true, 'Jobs below the global queue limit must be accepted immediately.');
}

for (let attempt = 0; attempt < 2_000; attempt += 1) {
  const stats = getMediaJobQueueStats();
  if (stats.activeWorkers === 0 && stats.pendingMessages === 0) break;
  await sleep(2);
}

const after = getMediaJobQueueStats();
assert.equal(completed, 8, 'Every accepted media job must complete.');
assert.equal(peak, 2, 'Media jobs must run concurrently but never exceed the two-worker limit.');
assert.equal(after.activeWorkers, 0, 'Media queue workers must drain.');
assert.equal(after.pendingMessages, 0, 'Media queue must drain after load subsides.');
assert.equal(after.processedMessages - before.processedMessages, 8);
assert.ok(reactions.filter((item) => item.emoji === '⏳').length >= 8, 'Every accepted job must be acknowledged immediately.');
assert.ok(reactions.filter((item) => item.emoji === '✅').length >= 8, 'Every completed job must receive a completion reaction.');

const runtimeEvents = [];
const failedContext = {
  ...context(99),
  apiWatchdog: {
    async recordRuntimeError(event) { runtimeEvents.push({ type: 'failure', ...event }); },
    async resolveRuntimeErrors(event) { runtimeEvents.push({ type: 'recovery', ...event }); },
  },
};
assert.equal(enqueueMediaJob(failedContext, async () => { throw new Error('synthetic media failure'); }), true);
for (let attempt = 0; attempt < 2_000 && !replies.some((item) => item.index === 99); attempt += 1) await sleep(2);
assert.ok(replies.some((item) => item.index === 99 && /synthetic media failure/.test(item.message)),
  'Failed background media jobs must send a deterministic error reply.');
assert.ok(reactions.some((item) => item.index === 99 && item.emoji === '❌'),
  'Failed background media jobs must receive a failure reaction.');
assert.equal(runtimeEvents.filter((event) => event.type === 'failure').length, 1,
  'Unexpected media job failures must be reported to the runtime error center.');
assert.equal(runtimeEvents[0].command, 'media-load-test');


const successEvents = [];
const successContext = {
  ...context(98),
  command: { name: 'saudio' },
  apiWatchdog: {
    async recordRuntimeError(event) { successEvents.push({ type: 'failure', ...event }); },
    async resolveRuntimeErrors(event) { successEvents.push({ type: 'recovery', ...event }); },
  },
};
assert.equal(enqueueMediaJob(successContext, async () => {}), true);
for (let attempt = 0; attempt < 2_000; attempt += 1) {
  const stats = getMediaJobQueueStats();
  if (stats.activeWorkers === 0 && stats.pendingMessages === 0) break;
  await sleep(2);
}
assert.deepEqual(successEvents, [{ type: 'recovery', command: 'saudio' }],
  'A successful media command must resolve its active errors automatically.');

const expectedInputEvents = [];
const expectedInputContext = {
  ...context(97),
  apiWatchdog: {
    async recordRuntimeError(event) { expectedInputEvents.push(event); },
    async resolveRuntimeErrors() {},
  },
};
const expectedInputError = new Error('USER_INPUT: unsupported media');
expectedInputError.code = 'USER_INPUT';
assert.equal(enqueueMediaJob(expectedInputContext, async () => { throw expectedInputError; }), true);
for (let attempt = 0; attempt < 2_000; attempt += 1) {
  const stats = getMediaJobQueueStats();
  if (stats.activeWorkers === 0 && stats.pendingMessages === 0) break;
  await sleep(2);
}
assert.deepEqual(expectedInputEvents, [],
  'Expected user input errors must not create owner error alerts.');

const presenceEvents = [];
const slowContext = {
  ...context(100),
  sendPresence: async (type) => { presenceEvents.push(type); },
};
assert.equal(enqueueMediaJob(slowContext, async () => { await sleep(520); }), true);
for (let attempt = 0; attempt < 2_000; attempt += 1) {
  const stats = getMediaJobQueueStats();
  if (stats.activeWorkers === 0 && stats.pendingMessages === 0) break;
  await sleep(2);
}
await sleep(10);
assert.ok(presenceEvents.includes('composing'), 'Slow media jobs must show composing presence.');
assert.equal(presenceEvents.at(-1), 'paused', 'Composing presence must stop after the media job completes.');

const fastPresenceEvents = [];
const fastContext = {
  ...context(101),
  sendPresence: async (type) => { fastPresenceEvents.push(type); },
};
assert.equal(enqueueMediaJob(fastContext, async () => { await sleep(40); }), true);
for (let attempt = 0; attempt < 2_000; attempt += 1) {
  const stats = getMediaJobQueueStats();
  if (stats.activeWorkers === 0 && stats.pendingMessages === 0) break;
  await sleep(2);
}
assert.deepEqual(fastPresenceEvents, [], 'Fast media jobs must not show a typing indicator.');

let releaseFinalJob;
const finalJobGate = new Promise((resolve) => { releaseFinalJob = resolve; });
let finalJobStarted = false;
assert.equal(enqueueMediaJob(context(102), async () => {
  finalJobStarted = true;
  await finalJobGate;
}), true);
for (let attempt = 0; attempt < 1_000 && !finalJobStarted; attempt += 1) await sleep(2);
assert.equal(finalJobStarted, true, 'Final drain fixture must start before stop is requested.');
const mediaDrain = stopMediaJobQueue();
assert.equal(getMediaJobQueueStats().accepting, false, 'Media shutdown must close admission before draining.');
releaseFinalJob();
await mediaDrain;
assert.equal(getMediaJobQueueStats().activeWorkers, 0, 'Media queue stop must wait for active jobs.');
assert.equal(getMediaJobQueueStats().pendingMessages, 0, 'Media queue stop must drain accepted pending jobs.');
const postStopReplies = [];
assert.equal(enqueueMediaJob({ ...context(103), reply: async (message) => postStopReplies.push(message) }, async () => {}),
  false, 'Media queue must reject work submitted after shutdown begins.');
assert.deepEqual(postStopReplies, [], 'Shutdown rejection must not attempt a user-facing queue-full message.');

console.log(JSON.stringify({
  jobs: completed,
  concurrencyLimit: after.maxActiveWorkers,
  peakConcurrency: peak,
  pendingAfterDrain: after.pendingMessages,
  failedJobs: after.failedMessages - before.failedMessages,
}, null, 2));
