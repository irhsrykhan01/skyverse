import assert from 'node:assert/strict';
import { constants } from 'node:perf_hooks';
import { createEventLoopMonitor } from './event-loop-monitor.js';

const calls = [];
let intervalCallback = null;
let clearedTimer = null;
let enabled = false;
let disabled = false;
let resetCount = 0;
let observerCallback = null;
let observerDisconnected = false;
let observedEntryTypes = null;

const histogram = {
  percentile: (percentile) => ({ 50: 10e6, 95: 80e6, 99: 750e6 })[percentile],
  max: 1_200e6,
  mean: 30e6,
  enable() { enabled = true; },
  disable() { disabled = true; },
  reset() { resetCount += 1; },
};

const monitor = createEventLoopMonitor({
  logger: {
    info: (message, meta) => calls.push({ level: 'info', message, meta }),
    warn: (message, meta) => calls.push({ level: 'warn', message, meta }),
  },
  getContext: () => ({ whatsappSocket: 'present' }),
  intervalMs: 100,
  resolutionMs: 10,
  createHistogram: (options) => {
    assert.deepEqual(options, { resolution: 10 });
    return histogram;
  },
  createPerformanceObserver: (callback) => {
    observerCallback = callback;
    return {
      observe(options) { observedEntryTypes = options.entryTypes; },
      disconnect() { observerDisconnected = true; },
    };
  },
  getEventLoopUtilization: (current, previous) => previous
    ? { idle: 30, active: 10, utilization: 0.25 }
    : { idle: 0, active: 0, utilization: 0 },
  getMemoryUsage: () => ({ rss: 1000, heapUsed: 500, external: 300, arrayBuffers: 200 }),
  getUptime: () => 42,
  setIntervalFn: (callback, delay) => {
    assert.equal(delay, 100);
    intervalCallback = callback;
    return { unref() {} };
  },
  clearIntervalFn: (timer) => { clearedTimer = timer; },
});

assert.equal(monitor.running, false);
assert.equal(monitor.start(), true);
assert.equal(monitor.start(), false, 'Starting twice must not create duplicate monitors.');
assert.equal(enabled, true);
assert.equal(monitor.running, true);
assert.deepEqual(observedEntryTypes, ['gc']);

observerCallback({
  getEntries: () => [
    { duration: 12.5, kind: constants.NODE_PERFORMANCE_GC_MAJOR },
    { duration: 3.5, kind: constants.NODE_PERFORMANCE_GC_MINOR },
  ],
});

intervalCallback();
const report = calls.at(-1);
assert.equal(report.level, 'warn', 'A high p99/max delay must produce a warning.');
assert.equal(report.meta.p99Ms, 750);
assert.equal(report.meta.maxMs, 1200);
assert.equal(report.meta.whatsappSocket, 'present');
assert.equal(report.meta.uptimeSeconds, 42);
assert.equal(report.meta.eventLoopUtilizationPct, 25);
assert.equal(report.meta.eventLoopActiveMs, 10);
assert.equal(report.meta.eventLoopIdleMs, 30);
assert.equal(report.meta.gcEvents, 2);
assert.equal(report.meta.gcMajorEvents, 1);
assert.equal(report.meta.gcDurationMs, 16);
assert.equal(report.meta.externalBytes, 300);
assert.equal(report.meta.arrayBuffersBytes, 200);
assert.equal(resetCount, 1);

monitor.stop();
assert.equal(monitor.running, false);
assert.ok(clearedTimer);
assert.equal(disabled, true);
assert.equal(observerDisconnected, true);
monitor.stop();

console.log('Event loop monitor smoke tests passed: lifecycle, utilization, GC, memory, delay warning, and cleanup.');
