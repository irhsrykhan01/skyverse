function formatDate(value) {
  if (!value) return 'Belum ada';
  return new Date(value).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' }) + ' WIB';
}

export const command = {
  name: 'backup',
  description: 'Membuat backup database SkyVerse ke Backblaze B2.',
  category: 'owner',
  access: 'owner',
  permission: 'owner',
  usage: 'backup',
  async execute(ctx) {
    if (!ctx.sbe) { await ctx.reply('SBE belum tersedia pada runtime ini.'); return; }
    await ctx.reply('☁️ Backup database sedang diproses. Mohon tunggu...');
    const result = await ctx.sbe.backupNow();
    await ctx.reply([
      '✅ *SKYVERSE CLOUD BACKUP BERHASIL*',
      'File: ' + result.fileName,
      'Ukuran: ' + (result.size / 1024 / 1024).toFixed(2) + ' MB',
      'Waktu: ' + formatDate(result.createdAt),
      'SHA-256: ' + result.sha256,
    ].join('\n'));
  },
};