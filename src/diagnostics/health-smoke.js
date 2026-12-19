import assert from 'node:assert/strict';
import { createCommandRegistry } from '../commands/registry.js';
import { formatHealthReport } from '../commands/general/health.js';
import { formatHelpSuggestions } from '../commands/general/help.js';
import { formatPingResponse } from '../commands/general/ping.js';

const registry = await createCommandRegistry();
const health = registry.resolve('health');
assert.ok(health, 'The runtime health command must be registered.');
assert.equal(registry.resolve('statusbot')?.name, 'health', 'The health alias must resolve to the same command.');

assert.equal(formatHelpSuggestions('.', [{ name: 'calculator', score: 91 }]), '.calculator (91%)', 'Help suggestions must render command names rather than object values.');
assert.equal(formatPingResponse(12), 'Kecepatan Latensi Bot: 12 ms\nStatus: aktif', 'Ping response must display the measured WhatsApp latency.');

const report = formatHealthReport({
  connected: true,
  uptime: 65,
  nodeVersion: 'v22.0.0',
  memory: { rss: 1024 * 1024 * 64, heapUsed: 1024 * 1024 * 20, heapTotal: 1024 * 1024 * 32, external: 1024 * 1024 * 4 },
  stats: {
    activeWorkers: 2,
    maxActiveWorkers: 4,
    pendingMessages: 7,
    maxPendingMessages: 250,
    queuedChats: 3,
    processedMessages: 100,
    droppedMessages: 1,
    staleSocketMessages: 2,
    cacheEntries: { deduplication: 3, commandCooldowns: 4, newsletterMessages: 5, groupMessages: 6, cachedGroups: 2, groupMetadata: 7, lidMappings: 8, moderationNotices: 1, assistant: { cacheEntries: 9, cooldownEntries: 10 } },
    timers: { attendance: 1, reminders: 2, ticTacToe: 3 },
    games: { bomb: { activeSessions: 4, maxActiveSessions: 5000 }, mathQuiz: { activeSessions: 5, maxActiveSessions: 5000 }, ticTacToe: { activeGames: 6, activeChallenges: 7 } },
  },
  mediaProcessStats: { active: 1, maxActive: 2, waiting: 3, maxWaiting: 16 },
  databaseStats: { dirty: true, flushInProgress: true, backupInProgress: false, backupAgeMs: 120000 },
  providerStatuses: [
    { provider: 'downloader:tiktok', state: 'open', retryInMs: 1500 },
    { provider: 'makers:brat', state: 'closed', retryInMs: 0 },
  ],
});

assert.match(report, /identitas socket tersedia/);
assert.match(report, /Worker aktif: 2\/4/);
assert.match(report, /Antrean: 7\/250 pesan/);
assert.match(report, /Pesan ditolak saat antrean penuh: 1/);
assert.match(report, /Cache aktif: 36 entry/);
assert.match(report, /Timer aktif: 6/);
assert.match(report, /Cache grup: 2 grup \/ 6 pesan/);
assert.match(report, /Cache Assistant: 9 jawaban \/ 10 cooldown/);
assert.match(report, /Bomb: 4\/5000/);
assert.match(report, /Math Quiz: 5\/5000/);
assert.match(report, /Tic-Tac-Toe: 6 game \/ 7 undangan/);
assert.match(report, /downloader:tiktok: open/);
assert.match(report, /makers:brat: closed/);
assert.match(report, /64\.0 MB/);
assert.match(report, /Proses aktif: 1\/2/);
assert.match(report, /Antrean media: 3\/16/);
assert.match(report, /Snapshot: menunggu disimpan/);
assert.match(report, /Flush: berjalan/);
assert.match(report, /Backup: 2 mnt lalu/);
assert.match(report, /Backup task: idle/);
assert.doesNotMatch(report, /api[_-]?key|https?:\/\//i, 'Health output must not expose credentials or provider URLs.');

console.log('Health smoke tests passed: registry, queue, memory, and provider circuit diagnostics.');
