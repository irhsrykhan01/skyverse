function formatMegabytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value < 0) return 'n/a';
  return (value / (1024 * 1024)).toFixed(1) + ' MB';
}

function formatAge(milliseconds) {
  const age = Number(milliseconds);
  if (!Number.isFinite(age) || age < 0) return 'belum tersedia';
  if (age < 60_000) return Math.floor(age / 1000) + ' dtk lalu';
  if (age < 3_600_000) return Math.floor(age / 60_000) + ' mnt lalu';
  return Math.floor(age / 3_600_000) + ' jam lalu';
}

function formatUptime(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  const remainder = total % 60;
  return [days ? days + 'd' : null, hours ? hours + 'h' : null, minutes ? minutes + 'm' : null, remainder + 's']
    .filter(Boolean).join(' ');
}

export function formatHealthReport({
  connected = false,
  uptime = process.uptime(),
  nodeVersion = process.versions.node,
  memory = process.memoryUsage(),
  stats = {},
  providerStatuses = [],
  mediaProcessStats = {},
  databaseStats = {},
} = {}) {
  const providers = Array.isArray(providerStatuses) ? providerStatuses : [];
  const lines = [
    '*SKYVERSE RUNTIME HEALTH*',
    '',
    'WhatsApp: ' + (connected ? 'identitas socket tersedia' : 'identitas socket belum tersedia'),
    'Node.js: ' + String(nodeVersion),
    'Uptime: ' + formatUptime(uptime),
    '',
    '*Message Engine*',
    'Worker aktif: ' + (Number(stats.activeWorkers) || 0) + '/' + (Number(stats.maxActiveWorkers) || 0),
    'Antrean: ' + (Number(stats.pendingMessages) || 0) + '/' + (Number(stats.maxPendingMessages) || 0) + ' pesan',
    'Chat antre: ' + (Number(stats.queuedChats) || 0),
    'Pesan diproses: ' + (Number(stats.processedMessages) || 0),
    'Pesan ditolak saat antrean penuh: ' + (Number(stats.droppedMessages) || 0),
    'Pesan socket lama dilewati: ' + (Number(stats.staleSocketMessages) || 0),
    '',
    '*Memory*',
    'RSS: ' + formatMegabytes(memory.rss),
    'Heap: ' + formatMegabytes(memory.heapUsed) + ' / ' + formatMegabytes(memory.heapTotal),
    'External: ' + formatMegabytes(memory.external),
    '',
    '*Media Engine (FFmpeg)*',
    'Proses aktif: ' + (Number(mediaProcessStats.active) || 0) + '/' + (Number(mediaProcessStats.maxActive) || 0),
    'Antrean media: ' + (Number(mediaProcessStats.waiting) || 0) + '/' + (Number(mediaProcessStats.maxWaiting) || 0),
    '',
    '*Database SQLite*',
    'Snapshot: ' + (databaseStats.dirty ? 'menunggu disimpan' : 'bersih'),
    'Flush: ' + (databaseStats.flushInProgress ? 'berjalan' : 'idle'),
    'Backup: ' + formatAge(databaseStats.backupAgeMs),
    'Backup task: ' + (databaseStats.backupInProgress ? 'berjalan' : 'idle'),
    '',
    '*Provider Circuit Breaker*',
  ];

  if (!providers.length) {
    lines.push('Belum ada request provider pada sesi ini.');
  } else {
    for (const item of providers.slice(0, 8)) {
      const name = String(item.provider ?? 'unknown').replace(/[^a-zA-Z0-9:_-]/g, '').slice(0, 48);
      const state = ['open', 'half-open', 'closed'].includes(item.state) ? item.state : 'unknown';
      const suffix = state === 'open' && Number(item.retryInMs) > 0
        ? ' (coba lagi sekitar ' + Math.ceil(Number(item.retryInMs) / 1000) + ' dtk)'
        : '';
      lines.push('• ' + name + ': ' + state + suffix);
    }
    if (providers.length > 8) lines.push('• +' + (providers.length - 8) + ' provider lain');
  }

  lines.push('', 'Catatan: angka pesan dan circuit dihitung sejak proses bot berjalan.');
  return lines.join('\n');
}

export const command = {
  name: 'health',
  description: 'Memeriksa kondisi runtime, antrean pesan, memory, dan circuit breaker provider.',
  category: 'general',
  aliases: ['statusbot', 'runtimehealth'],
  permission: 'user',
  cooldown: 5000,
  async execute(ctx) {
    const providerStatuses = Object.entries(ctx.providers ?? {}).flatMap(([category, provider]) => {
      const rows = typeof provider?.getStatus === 'function' ? provider.getStatus() : [];
      return rows.map((row) => ({ ...row, provider: category + ':' + row.provider }));
    });
    await ctx.reply(formatHealthReport({
      connected: Boolean(ctx.socket?.user?.id),
      stats: ctx.runtime?.getStats?.() ?? {},
      providerStatuses,
      mediaProcessStats: ctx.media?.getProcessStats?.() ?? {},
      databaseStats: ctx.database?.getStats?.() ?? {},
    }));
  },
};
