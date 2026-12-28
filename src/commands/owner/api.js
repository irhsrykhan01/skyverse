function safeProviderName(value) {
  return String(value ?? 'unknown').replace(/[^a-zA-Z0-9:_-]/g, '').slice(0, 64) || 'unknown';
}

function formatTimestamp(value) {
  const timestamp = Number(value);
  if (!Number.isFinite(timestamp) || timestamp <= 0) return 'waktu tidak tersedia';
  return new Date(timestamp).toLocaleString('id-ID', {
    timeZone: 'Asia/Jakarta',
    dateStyle: 'short',
    timeStyle: 'medium',
  }) + ' WIB';
}

function getProviderStatuses(providers, snapshot) {
  if (typeof providers?.getStatus === 'function') {
    const rows = providers.getStatus();
    return Array.isArray(rows) ? rows : [];
  }
  const rows = Object.entries(providers ?? {}).flatMap(([category, provider]) => {
    const providerRows = typeof provider?.getStatus === 'function' ? provider.getStatus() : [];
    return providerRows.map((row) => ({ ...row, provider: category + ':' + row.provider }));
  });
  const known = new Set(rows.map((row) => safeProviderName(row.provider)));
  for (const failure of snapshot?.activeFailures ?? []) {
    const provider = safeProviderName(failure.provider);
    if (!known.has(provider)) {
      rows.push({
        provider,
        state: 'failed',
        failures: Number(failure.count) || 1,
        retryInMs: 0,
      });
      known.add(provider);
    }
  }
  return rows;
}

export function formatApiWatchdogStatus(snapshot, providerStatuses = []) {
  const active = Array.isArray(snapshot?.activeFailures) ? snapshot.activeFailures : [];
  const rows = Array.isArray(providerStatuses) ? providerStatuses : [];
  const open = rows.filter((row) => row.state === 'open');
  const lines = [
    '*SKYVERSE API WATCHDOG*',
    '',
    'Provider terpantau: ' + rows.length,
    'Provider dengan kegagalan aktif: ' + active.length,
    'Circuit breaker terbuka: ' + open.length,
    'Riwayat error tersimpan: ' + (snapshot?.history?.filter((entry) => entry.type === 'failure').length ?? 0),
    '',
    '*Status provider*',
  ];
  if (!rows.length) {
    lines.push('Belum ada request API yang tercatat pada sesi ini.');
  } else {
    for (const row of rows.slice(0, 12)) {
      const name = safeProviderName(row.provider);
      const state = ['open', 'half-open', 'closed', 'failed'].includes(row.state) ? row.state : 'unknown';
      const retry = state === 'open' && Number(row.retryInMs) > 0
        ? ' — coba lagi ' + Math.ceil(Number(row.retryInMs) / 1000) + ' dtk'
        : '';
      lines.push('• ' + name + ': ' + state + retry);
    }
    if (rows.length > 12) lines.push('• +' + (rows.length - 12) + ' provider lainnya');
  }
  if (active.length) {
    lines.push('', '*Kegagalan aktif*');
    for (const entry of active.slice(0, 8)) {
      lines.push('• ' + safeProviderName(entry.provider) + ' — ' + entry.code
        + (entry.status ? ' / HTTP ' + entry.status : ''));
    }
  }
  lines.push('', 'Gunakan .api errors untuk riwayat atau .api notifications untuk status PM owner.');
  return lines.join('\n');
}

export function formatApiErrors(entries) {
  const rows = Array.isArray(entries) ? entries : [];
  if (!rows.length) return '*SKYVERSE API ERRORS*\n\nTidak ada kegagalan API pada rentang waktu tersebut.';
  const lines = ['*SKYVERSE API ERRORS*', ''];
  for (const entry of rows) {
    lines.push(
      '• ' + safeProviderName(entry.provider)
      + ' — ' + String(entry.code ?? 'PROVIDER_ERROR')
      + (entry.status ? ' / HTTP ' + entry.status : '')
      + ' — ' + formatTimestamp(entry.at)
      + (entry.count > 1 ? ' — ' + entry.count + ' kejadian' : ''),
    );
  }
  return lines.join('\n');
}

function formatNotifications(snapshot) {
  const state = snapshot?.notifications ?? {};
  const statusLabels = {
    not_configured: 'OWNER_NUMBER belum dikonfigurasi',
    waiting_for_connection: 'menunggu koneksi WhatsApp utama',
    sent: 'notifikasi terakhir terkirim',
    failed: 'pengiriman notifikasi terakhir gagal',
  };
  return [
    '*SKYVERSE API NOTIFICATIONS*',
    '',
    'Nomor owner tersedia: ' + (state.configured ? 'ya' : 'tidak'),
    'Socket WhatsApp utama: ' + (state.socketConnected ? 'terhubung' : 'belum terhubung'),
    'Status: ' + (statusLabels[state.status] ?? 'belum diketahui'),
    'Percobaan terakhir: ' + formatTimestamp(state.lastAttemptAt),
    'Berhasil terkirim: ' + formatTimestamp(state.lastSentAt),
    'Kode kegagalan pengiriman: ' + (state.lastErrorCode ?? 'tidak ada'),
    '',
    'Notifikasi hanya dikirim melalui chat pribadi owner. Nomor tujuan dan kredensial tidak ditampilkan.',
  ].join('\n');
}

export const command = {
  name: 'api',
  description: 'Dashboard API Watchdog, riwayat kegagalan, diagnostik, reset circuit breaker, dan notifikasi owner.',
  category: 'owner',
  aliases: ['apiwatchdog'],
  permission: 'owner',
  usage: 'api [status|errors [today]|test [provider]|reset <provider|all>|notifications]',
  examples: [
    'api',
    'api errors today',
    'api test',
    'api test downloader:social-api:tiktok:0',
    'api reset all',
    'api notifications',
  ],
  async execute(ctx) {
    const args = Array.isArray(ctx.parsed?.args) ? ctx.parsed.args : [];
    const action = String(args[0] ?? 'status').toLowerCase();
    const watchdog = ctx.apiWatchdog;
    const snapshot = watchdog?.getSnapshot?.() ?? { history: [], activeFailures: [], notifications: {} };
    const statuses = getProviderStatuses(ctx.providers, snapshot);

    if (action === 'status' || action === 'dashboard') {
      await ctx.reply(formatApiWatchdogStatus(snapshot, statuses));
      return;
    }

    if (action === 'errors') {
      const today = String(args[1] ?? '').toLowerCase() === 'today';
      const errors = watchdog?.getErrors?.({ today, limit: 20 }) ?? [];
      await ctx.reply(formatApiErrors(errors));
      return;
    }

    if (action === 'notifications' || action === 'notify') {
      await ctx.reply(formatNotifications(snapshot));
      return;
    }

    if (action === 'test') {
      const requested = args.slice(1).join(':').toLowerCase();
      const matches = requested
        ? statuses.filter((row) => safeProviderName(row.provider).toLowerCase().includes(requested))
        : statuses;
      const lines = [
        '*SKYVERSE API DIAGNOSTIC*',
        '',
        'Mode: passive (tanpa request eksternal)',
        'Pemeriksaan ini membaca telemetry dan circuit breaker yang sudah tercatat.',
        'Tidak ada API key yang digunakan ulang dan tidak ada kuota provider yang dikonsumsi.',
        '',
      ];
      if (!matches.length) {
        lines.push(requested
          ? 'Provider tidak ditemukan atau belum pernah tercatat: ' + safeProviderName(requested)
          : 'Belum ada provider yang memiliki telemetry.');
      } else {
        for (const row of matches.slice(0, 20)) {
          lines.push('• ' + safeProviderName(row.provider) + ': '
            + (['open', 'half-open', 'closed'].includes(row.state) ? row.state : 'unknown')
            + ' — failure count ' + (Number(row.failures) || 0));
        }
      }
      await ctx.reply(lines.join('\n'));
      return;
    }

    if (action === 'reset') {
      const target = String(args[1] ?? '').trim();
      if (!target) {
        await ctx.reply('Format: ' + ctx.config.prefix + 'api reset <provider|all>');
        return;
      }
      if (target.toLowerCase() === 'all') {
        const resetCount = Number(ctx.providers?.resetAll?.()) || 0;
        await ctx.reply('Circuit breaker di-reset: ' + resetCount + ' state.');
        return;
      }
      const canonical = safeProviderName(target);
      const reset = Boolean(ctx.providers?.resetProvider?.(canonical));
      await ctx.reply(reset
        ? 'Circuit breaker ' + canonical + ' berhasil di-reset.'
        : 'State circuit breaker tidak ditemukan untuk provider ' + canonical + '.');
      return;
    }

    await ctx.reply([
      '*SKYVERSE API WATCHDOG — BANTUAN*',
      '',
      ctx.config.prefix + 'api — dashboard',
      ctx.config.prefix + 'api status — status provider dan circuit breaker',
      ctx.config.prefix + 'api errors — riwayat kegagalan',
      ctx.config.prefix + 'api errors today — kegagalan hari ini (WIB)',
      ctx.config.prefix + 'api test [provider] — diagnostik pasif',
      ctx.config.prefix + 'api reset <provider|all> — reset circuit breaker',
      ctx.config.prefix + 'api notifications — status notifikasi PM owner',
      '',
      'Semua subcommand hanya dapat digunakan owner.',
    ].join('\n'));
  },
};
