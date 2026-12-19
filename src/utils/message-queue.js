export function createFairMessageQueue({
  concurrency = 4,
  maxPending = 250,
  maxPendingPerChat = 50,
  run,
  onError = () => {},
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
  let rejected = 0;

  function pump() {
    while (activeWorkers < workerLimit && readyChats.length) {
      const chatId = readyChats.shift();
      const state = chats.get(chatId);
      if (!state || state.running || state.tasks.length === 0) continue;
      state.scheduled = false;
      state.running = true;
      activeWorkers += 1;
      const task = state.tasks.shift();
      pending -= 1;

      void (async () => {
        try {
          const result = await run(task, chatId);
          if (result !== false) completed += 1;
        } catch (error) {
          try { onError(error, chatId, task); } catch {}
        } finally {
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
        }
      })();
    }
  }

  function enqueue(chatId, task) {
    if (typeof chatId !== 'string' || !chatId || task === undefined) return { accepted: false, reason: 'invalid' };
    const state = chats.get(chatId);
    const chatPending = state?.tasks.length ?? 0;
    if (pending >= globalLimit || chatPending >= chatLimit) {
      rejected += 1;
      return { accepted: false, reason: pending >= globalLimit ? 'global_capacity' : 'chat_capacity' };
    }
    let target = state;
    if (!target) {
      target = { tasks: [], running: false, scheduled: false };
      chats.set(chatId, target);
    }
    target.tasks.push(task);
    pending += 1;
    enqueued += 1;
    if (!target.running && !target.scheduled) {
      target.scheduled = true;
      readyChats.push(chatId);
    }
    pump();
    return { accepted: true };
  }

  function getStats() {
    return Object.freeze({
      activeWorkers,
      maxActiveWorkers: workerLimit,
      pendingMessages: pending,
      maxPendingMessages: globalLimit,
      queuedChats: chats.size,
      enqueuedMessages: enqueued,
      processedMessages: completed,
      rejectedMessages: rejected,
      droppedMessages: rejected,
    });
  }

  return Object.freeze({ enqueue, getStats });
}
