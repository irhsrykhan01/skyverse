import { monitorEventLoopDelay } from 'node:perf_hooks';

const DEFAULT_INTERVAL_MS = 30_000;
const DEFAULT_RESOLUTION_MS = 20;
const DEFAULT_WARNING_P99_MS = 500;
const DEFAULT_CRITICAL_MAX_MS = 1_000;

function toMilliseconds(value) {
  return Number.isFinite(value) ? Number((value / 1e6).toFixed(1)) : null;
}

export function createEventLoopMonitor({
  logger,
  getContext = () => ({}),
  intervalMs = DEFAULT_INTERVAL_MS,
  resolutionMs = DEFAULT_RESOLUTION_MS,
  warningP99Ms = DEFAULT_WARNING_P99_MS,
  criticalMaxMs = DEFAULT_CRITICAL_MAX_MS,
  createHistogram = monitorEventLoopDelay,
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

  function report() {
    if (!histogram) return;

    const p50Ms = toMilliseconds(histogram.percentile(50));
    const p95Ms = toMilliseconds(histogram.percentile(95));
    const p99Ms = toMilliseconds(histogram.percentile(99));
    const maxMs = toMilliseconds(histogram.max);
    const meanMs = toMilliseconds(histogram.mean);
    const memory = getMemoryUsage();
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
      uptimeSeconds: Math.floor(getUptime()),
      rssBytes: memory?.rss,
      heapUsedBytes: memory?.heapUsed,
      ...context,
    };

    if ((p99Ms !== null && p99Ms >= warningP99Ms)
      || (maxMs !== null && maxMs >= criticalMaxMs)) {
      logger.warn('Event loop delay terdeteksi.', metrics);
    } else {
      logger.info('Event loop diagnostics.', metrics);
    }

    histogram.reset();
  }

  function start() {
    if (timer) return false;

    histogram = createHistogram({ resolution: resolutionMs });
    histogram.enable();
    timer = setIntervalFn(report, intervalMs);
    timer?.unref?.();
    logger.info('Event loop monitor aktif.', {
      intervalMs,
      resolutionMs,
      warningP99Ms,
      criticalMaxMs,
    });
    return true;
  }

  function stop() {
    if (timer) {
      clearIntervalFn(timer);
      timer = null;
    }
    histogram?.disable();
    histogram = null;
  }

  return Object.freeze({ start, stop, report, get running() { return Boolean(timer); } });
}
