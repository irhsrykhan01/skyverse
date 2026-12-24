import assert from 'node:assert/strict';
import { createEventLoopMonitor } from './event-loop-monitor.js';

const calls = [];
let intervalCallback = null;
let clearedTimer = null;
let enabled = false;
let disabled = false;
let resetCount = 0;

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
  getMemoryUsage: () => ({ rss: 1000, heapUsed: 500 }),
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

intervalCallback();
assert.equal(calls.at(-1).level, 'warn', 'A high p99/max delay must produce a warning.');
assert.equal(calls.at(-1).meta.p99Ms, 750);
assert.equal(calls.at(-1).meta.maxMs, 1200);
assert.equal(calls.at(-1).meta.whatsappSocket, 'present');
assert.equal(calls.at(-1).meta.uptimeSeconds, 42);
assert.equal(resetCount, 1);

monitor.stop();
assert.equal(monitor.running, false);
assert.ok(clearedTimer);
assert.equal(disabled, true);
monitor.stop();

console.log('Event loop monitor smoke tests passed: lifecycle, duplicate-start guard, delay warning, and cleanup.');
