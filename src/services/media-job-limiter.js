export function createMediaJobLimiter({ maxConcurrent = 2, maxQueue = 4 } = {}) {
  const concurrency = Math.max(1, Math.min(2, Math.floor(Number(maxConcurrent) || 2)));
  const queueLimit = Math.max(0, Math.min(32, Math.floor(Number(maxQueue) || 0)));
  let active = 0;
  const queue = [];

  function acquire() {
    if (active < concurrency) {
      active += 1;
      return Promise.resolve();
    }
    if (queue.length >= queueLimit) {
      const error = new Error('Antrean pemrosesan media sedang penuh. Tunggu sebentar lalu coba lagi.');
      error.code = 'MEDIA_QUEUE_FULL';
      return Promise.reject(error);
    }
    return new Promise((resolve) => queue.push(resolve));
  }

  function release() {
    const next = queue.shift();
    if (next) next();
    else active = Math.max(0, active - 1);
  }

  async function run(task) {
    if (typeof task !== 'function') throw new TypeError('Media job must be a function.');
    await acquire();
    try {
      return await task();
    } finally {
      release();
    }
  }

  function getStats() {
    return Object.freeze({ active, queued: queue.length, maxConcurrent: concurrency, maxQueue: queueLimit });
  }

  return Object.freeze({ run, getStats });
}

export const mediaJobLimiter = createMediaJobLimiter({ maxConcurrent: 2, maxQueue: 4 });
