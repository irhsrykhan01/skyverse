import {
  constants,
  monitorEventLoopDelay,
  performance,
  PerformanceObserver,
} from 'node:perf_hooks';

const DEFAULT_INTERVAL_MS = 30_000;
const DEFAULT_RESOLUTION_MS = 20;
const DEFAULT_WARNING_P99_MS = 500;
const DEFAULT_CRITICAL_MAX_MS = 1_000;

function toMilliseconds(value) {
  return Number.isFinite(value) ? Number(value.toFixed(1)) : null;
}

export function createEventLoopMonitor({
  logger,
  getContext = () => ({}),
  intervalMs = DEFAULT_INTERVAL_MS,
  resolutionMs = DEFAULT_RESOLUTION_MS,
  warningP99Ms = DEFAULT_WARNING_P99_MS,
  criticalMaxMs = DEFAULT_CRITICAL_MAX_MS,
  createHistogram = monitorEventLoopDelay,
  createPerformanceObserver = (callback) => new PerformanceObserver(callback),
  getEventLoopUtilization = (...args) => performance.eventLoopUtilization(...args),
  getMemoryUsage = () => process.memoryUsage(),
  getUptime = () => process.uptime(),
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
} = {}) {
  if (!logger || typeof logger.info !== 'function' || typeof logger.warn !== 'function') {
    throw new TypeError('Event loop monitor requires a logger with info() and warn() methods.');
  }
  if (!Number.isFinite(intervalMs) || intervalMs < 1) {
    throw new RangeError('intervalMs must be a positive number.');
  }
  if (!Number.isFinite(resolutionMs) || resolutionMs < 1) {
    throw new RangeError('resolutionMs must be a positive number.');
  }

  let histogram = null;
  let timer = null;
  let gcObserver = null;
  let previousEventLoopUtilization = null;
  let gcEvents = 0;
  let gcMajorEvents = 0;
  let gcDurationMs = 0;

  function readEventLoopUtilization() {
    let current;
    try {
      current = getEventLoopUtilization();
      if (!previousEventLoopUtilization) {
        previousEventLoopUtilization = current;
        return {
          eventLoopUtilizationPct: null,
          eventLoopActiveMs: null,
          eventLoopIdleMs: null,
        };
      }

      const delta = getEventLoopUtilization(current, previousEventLoopUtilization);
      previousEventLoopUtilization = current;
      return {
        eventLoopUtilizationPct: Number((delta.utilization * 100).toFixed(1)),
        eventLoopActiveMs: toMilliseconds(delta.active),
        eventLoopIdleMs: toMilliseconds(delta.idle),
      };
    } catch {
      previousEventLoopUtilization = null;
      return {
        eventLoopUtilizationPct: null,
        eventLoopActiveMs: null,
        eventLoopIdleMs: null,
      };
    }
  }

  function report() {
    if (!histogram) return;

    const p50Ms = toMilliseconds(histogram.percentile(50) / 1e6);
    const p95Ms = toMilliseconds(histogram.percentile(95) / 1e6);
    const p99Ms = toMilliseconds(histogram.percentile(99) / 1e6);
    const maxMs = toMilliseconds(histogram.max / 1e6);
    const meanMs = toMilliseconds(histogram.mean / 1e6);
    const memory = getMemoryUsage();
    const eventLoop = readEventLoopUtilization();
    const gc = {
      gcEvents,
      gcMajorEvents,
      gcDurationMs: toMilliseconds(gcDurationMs),
    };
    let context = {};

    try {
      context = getContext() ?? {};
    } catch (error) {
      context = { contextError: error?.message ?? String(error) };
    }

    const metrics = {
      p50Ms,
      p95Ms,
      p99Ms,
      maxMs,
      meanMs,
      ...eventLoop,
      ...gc,
      uptimeSeconds: Math.floor(getUptime()),
      rssBytes: memory?.rss,
      heapUsedBytes: memory?.heapUsed,
      externalBytes: memory?.external,
      arrayBuffersBytes: memory?.arrayBuffers,
      ...context,
    };

    if ((p99Ms !== null && p99Ms >= warningP99Ms)
      || (maxMs !== null && maxMs >= criticalMaxMs)) {
      logger.warn('Event loop delay terdeteksi.', metrics);
    } else {
      logger.info('Event loop diagnostics.', metrics);
    }

    histogram.reset();
    gcEvents = 0;
    gcMajorEvents = 0;
    gcDurationMs = 0;
  }

  function start() {
    if (timer) return false;

    histogram = createHistogram({ resolution: resolutionMs });
    histogram.enable();

    try { previousEventLoopUtilization = getEventLoopUtilization(); }
    catch { previousEventLoopUtilization = null; }
    gcEvents = 0;
    gcMajorEvents = 0;
    gcDurationMs = 0;

    try {
      gcObserver = createPerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          gcEvents += 1;
          gcDurationMs += Number.isFinite(entry.duration) ? entry.duration : 0;
          if (entry.kind === constants.NODE_PERFORMANCE_GC_MAJOR) gcMajorEvents += 1;
        }
      });
      gcObserver.observe({ entryTypes: ['gc'] });
    } catch {
      gcObserver?.disconnect?.();
      gcObserver = null;
    }

    timer = setIntervalFn(report, intervalMs);
    timer?.unref?.();
    logger.info('Event loop monitor aktif.', {
      intervalMs,
      resolutionMs,
      warningP99Ms,
      criticalMaxMs,
      gcDiagnostics: Boolean(gcObserver),
      eventLoopUtilizationDiagnostics: true,
    });
    return true;
  }

  function stop() {
    if (timer) {
      clearIntervalFn(timer);
      timer = null;
    }
    gcObserver?.disconnect?.();
    gcObserver = null;
    histogram?.disable();
    histogram = null;
    previousEventLoopUtilization = null;
  }

  return Object.freeze({ start, stop, report, get running() { return Boolean(timer); } });
}
