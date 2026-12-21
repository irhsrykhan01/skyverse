import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { createFairMessageQueue } from '../utils/message-queue.js';
import { getMediaProcessStats, runProcess } from '../services/media/ffmpeg.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Controlled command-load benchmark: eight independent chats compete for four
// message workers. This deliberately models slow asynchronous command handlers.
const commandStarts = [];
let activeCommands = 0;
let peakCommands = 0;
const commandQueue = createFairMessageQueue({
  concurrency: 4,
  maxPending: 250,
  maxPendingPerChat: 50,
  run: async (task) => {
    activeCommands += 1;
    peakCommands = Math.max(peakCommands, activeCommands);
    await sleep(100);
    activeCommands -= 1;
    return task.id;
  },
  onTaskStart: (task, chatId, metrics) => {
    commandStarts.push({ id: task.id, chatId, queueWaitMs: metrics.queueWaitMs });
  },
});
const commandStartedAt = performance.now();
for (let index = 0; index < 8; index += 1) {
  assert.equal(commandQueue.enqueue(`load-chat-${index}@g.us`, { id: index }).accepted, true);
}
for (let attempt = 0; attempt < 2_000; attempt += 1) {
  const stats = commandQueue.getStats();
  if (stats.activeWorkers === 0 && stats.pendingMessages === 0) break;
  await sleep(2);
}
const commandElapsedMs = Math.round(performance.now() - commandStartedAt);
const commandStats = commandQueue.getStats();
assert.equal(commandStats.processedMessages, 8, 'Every accepted simulated command must finish.');
assert.equal(commandStats.pendingMessages, 0, 'Command queue must drain after load subsides.');
assert.equal(commandStats.activeWorkers, 0, 'No command worker may remain occupied after drain.');
assert.equal(peakCommands, 4, 'The load must saturate, but never exceed, the four-worker limit.');
assert.equal(commandStarts.length, 8);
assert.ok(commandStarts.slice(4).some((item) => item.queueWaitMs >= 70),
  'Queued commands should record measurable wait while all four workers are occupied.');
assert.ok(commandElapsedMs >= 170,
  'Eight 100ms commands on four workers should require at least two execution waves.');

// Exercise the actual media child-process semaphore with six concurrent child
// processes. Two slots should run while four jobs wait, then all jobs should drain.
const processJobs = Array.from({ length: 6 }, () => runProcess(
  process.execPath,
  ['-e', 'setTimeout(() => process.exit(0), 120)'],
  { timeoutMs: 2_000, queueWaitTimeoutMs: 2_000 },
));
const mediaPeak = getMediaProcessStats();
assert.equal(mediaPeak.active, mediaPeak.maxActive,
  'Media process load should saturate the configured two-process limit.');
assert.equal(mediaPeak.waiting, 4,
  'Four additional media jobs should wait behind the two active process slots.');
const processStartedAt = performance.now();
await Promise.all(processJobs);
const processElapsedMs = Math.round(performance.now() - processStartedAt);
const mediaFinal = getMediaProcessStats();
assert.equal(mediaFinal.active, 0, 'Media process slots must be released after completion.');
assert.equal(mediaFinal.waiting, 0, 'Media process waiters must drain after completion.');
assert.ok(processElapsedMs >= 250,
  'Six 120ms child processes on two slots should require at least three execution waves.');

console.log(JSON.stringify({
  commandLoad: {
    commands: 8,
    workerLimit: 4,
    peakWorkers: peakCommands,
    elapsedMs: commandElapsedMs,
    maxObservedQueueWaitMs: Math.max(...commandStarts.map((item) => item.queueWaitMs)),
    processed: commandStats.processedMessages,
  },
  mediaProcessLoad: {
    jobs: 6,
    processLimit: mediaPeak.maxActive,
    initialWaiting: mediaPeak.waiting,
    elapsedMs: processElapsedMs,
    finalActive: mediaFinal.active,
    finalWaiting: mediaFinal.waiting,
  },
}, null, 2));
