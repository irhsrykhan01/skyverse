export function createLifecycle({ logger, whatsapp, database, jadibotManager, messageEngine, sbe, runtimeMonitor }) {
  let started = false;
  let startPromise = null;
  let stopPromise = null;

  async function start() {
    if (stopPromise) throw new Error('SkyVerse lifecycle is already stopping.');
    if (startPromise) return startPromise;
    if (started) return;

    started = true;
    const pending = (async () => {
      logger.success('SkyVerse foundation ready');
      logger.success('Database ready', { path: database.path });
      runtimeMonitor?.start();
      await sbe?.start?.();
      await whatsapp.start();
    })();

    startPromise = pending;
    try {
      await pending;
    } catch (error) {
      // Keep the partially-started state so stop() can clean up resources
      // that were initialized before startup failed.
      throw error;
    }
  }

  async function stop(signal = 'unknown') {
    if (stopPromise) return stopPromise;

    stopPromise = (async () => {
      // start() may still be initializing resources. Wait for it to settle,
      // but continue cleanup even when startup failed part-way through.
      if (startPromise) {
        try {
          await startPromise;
        } catch {
          // The original startup error is reported by the bootstrap caller.
        }
      }

      runtimeMonitor?.stop();

      try {
        await jadibotManager?.stopAll();
      } finally {
        try {
          await messageEngine?.stop?.();
        } finally {
          try {
            await whatsapp.stop();
          } finally {
            try {
              await sbe?.stop?.();
            } finally {
              try {
                await database?.close?.();
              } finally {
                logger.info(`SkyVerse shutting down (${signal})`);
              }
            }
          }
        }
      }
    })();

    return stopPromise;
  }

  return Object.freeze({ start, stop });
}
