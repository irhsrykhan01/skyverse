export function createFairMessageQueue({
  concurrency = 4,
  maxPending = 250,
  maxPendingPerChat = 50,
  run,
  onError = () => {},
  onTaskStart = () => {},
  onTaskComplete = () => {},
  onReject = () => {},
} = {}) {
  if (typeof run !== 'function') throw new TypeError('Message queue requires a run(task, chatId) function.');
  const workerLimit = Math.max(1, Math.floor(Number(concurrency) || 1));
  const globalLimit = Math.max(1, Math.floor(Number(maxPending) || 1));
  const chatLimit = Math.max(1, Math.floor(Number(maxPendingPerChat) || 1));
  const chats = new Map();
  const readyChats = [];
  let activeWorkers = 0;
  let pending = 0;
  let enqueued = 0;
  let completed = 0;
  let failed = 0;
  let rejected = 0;
  let totalQueueWaitMs = 0;
  let maxQueueWaitMs = 0;
  let totalExecutionMs = 0;
  let maxExecutionMs = 0;
  let lastQueueWaitMs = 0;
  let lastExecutionMs = 0;
  let accepting = true;
  let stopPromise = null;
  const idleWaiters = new Set();

  function notifyIdle() {
    if (activeWorkers !== 0 || pending !== 0) return;
    for (const resolve of idleWaiters) resolve();
    idleWaiters.clear();
  }

  function waitForIdle() {
    if (activeWorkers === 0 && pending === 0) return Promise.resolve();
    return new Promise((resolve) => idleWaiters.add(resolve));
  }

  function safelyCall(callback, ...args) {
    try { callback(...args); } catch {}
  }

  function pump() {
    while (activeWorkers < workerLimit && readyChats.length) {
      const chatId = readyChats.shift();
      const state = chats.get(chatId);
      if (!state || state.running || state.tasks.length === 0) continue;
      state.scheduled = false;
      state.running = true;
      activeWorkers += 1;
      const entry = state.tasks.shift();
      pending -= 1;
      const startedAt = Date.now();
      const queueWaitMs = Math.max(0, startedAt - entry.enqueuedAt);
      totalQueueWaitMs += queueWaitMs;
      maxQueueWaitMs = Math.max(maxQueueWaitMs, queueWaitMs);
      lastQueueWaitMs = queueWaitMs;
      safelyCall(onTaskStart, entry.task, chatId, Object.freeze({ queueWaitMs, activeWorkers, pendingMessages: pending }));

      void (async () => {
        let taskError = null;
        let result;
        try {
          result = await run(entry.task, chatId);
          if (result !== false) completed += 1;
        } catch (error) {
          failed += 1;
          taskError = error;
          safelyCall(onError, error, chatId, entry.task);
        } finally {
          const executionMs = Math.max(0, Date.now() - startedAt);
          totalExecutionMs += executionMs;
          maxExecutionMs = Math.max(maxExecutionMs, executionMs);
          lastExecutionMs = executionMs;
          safelyCall(onTaskComplete, entry.task, chatId, Object.freeze({
            queueWaitMs,
            executionMs,
            ok: !taskError && result !== false,
            failed: Boolean(taskError),
            activeWorkers,
            pendingMessages: pending,
          }));
          state.running = false;
          activeWorkers -= 1;
          if (state.tasks.length) {
            if (!state.scheduled) {
              state.scheduled = true;
              readyChats.push(chatId);
            }
          } else {
            chats.delete(chatId);
          }
          pump();
          notifyIdle();
        }
      })();
    }
  }

  function enqueue(chatId, task) {
    if (typeof chatId !== 'string' || !chatId || task === undefined) return { accepted: false, reason: 'invalid' };
    if (!accepting) {
      rejected += 1;
      safelyCall(onReject, task, chatId, Object.freeze({
        reason: 'queue_stopped',
        pendingMessages: pending,
        chatPendingMessages: chats.get(chatId)?.tasks.length ?? 0,
      }));
      return { accepted: false, reason: 'queue_stopped' };
    }
    const state = chats.get(chatId);
    const chatPending = state?.tasks.length ?? 0;
    if (pending >= globalLimit || chatPending >= chatLimit) {
      rejected += 1;
      const reason = pending >= globalLimit ? 'global_capacity' : 'chat_capacity';
      safelyCall(onReject, task, chatId, Object.freeze({ reason, pendingMessages: pending, chatPendingMessages: chatPending }));
      return { accepted: false, reason };
    }
    let target = state;
    if (!target) {
      target = { tasks: [], running: false, scheduled: false };
      chats.set(chatId, target);
    }
    target.tasks.push({ task, enqueuedAt: Date.now() });
    pending += 1;
    enqueued += 1;
    if (!target.running && !target.scheduled) {
      target.scheduled = true;
      readyChats.push(chatId);
    }
    pump();
    return { accepted: true };
  }

  function stop() {
    if (stopPromise) return stopPromise;
    accepting = false;
    stopPromise = waitForIdle();
    return stopPromise;
  }

  function getStats() {
    return Object.freeze({
      accepting,
      activeWorkers,
      maxActiveWorkers: workerLimit,
      pendingMessages: pending,
      maxPendingMessages: globalLimit,
      queuedChats: chats.size,
      enqueuedMessages: enqueued,
      processedMessages: completed,
      failedMessages: failed,
      rejectedMessages: rejected,
      droppedMessages: rejected,
      totalQueueWaitMs,
      averageQueueWaitMs: enqueued ? Math.round(totalQueueWaitMs / enqueued) : 0,
      maxQueueWaitMs,
      lastQueueWaitMs,
      totalExecutionMs,
      averageExecutionMs: completed + failed ? Math.round(totalExecutionMs / (completed + failed)) : 0,
      maxExecutionMs,
      lastExecutionMs,
    });
  }

  return Object.freeze({ enqueue, stop, getStats });
}
