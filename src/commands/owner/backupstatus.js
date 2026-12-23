function formatDate(value) {
  if (!value) return 'Belum ada';
  return new Date(value).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' }) + ' WIB';
}

export const command = {
  name: 'backupstatus',
  description: 'Melihat status backup cloud SkyVerse.',
  category: 'owner',
  access: 'owner',
  permission: 'owner',
  usage: 'backupstatus',
  async execute(ctx) {
    const status = ctx.sbe?.getStatus?.();
    if (!status) { await ctx.reply('SBE belum tersedia pada runtime ini.'); return; }
    await ctx.reply([
      '☁️ *SKYVERSE BACKUP STATUS*',
      'Status: ' + (status.enabled ? 'Aktif' : 'Nonaktif'),
      'Provider: ' + status.provider,
      'Proses: ' + (status.inProgress ? 'Sedang berjalan' : 'Idle'),
      'Backup terakhir: ' + formatDate(status.lastBackupAt),
      'Interval: ' + Math.round(status.intervalMs / 3600000) + ' jam',
      'Error terakhir: ' + (status.lastError || 'Tidak ada'),
    ].join('\n'));
  },
};