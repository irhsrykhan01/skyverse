export const command = {
  name: 'backuplist',
  description: 'Melihat daftar backup database di Backblaze B2.',
  category: 'owner',
  access: 'owner',
  permission: 'owner',
  usage: 'backuplist',
  async execute(ctx) {
    if (!ctx.sbe) { await ctx.reply('SBE belum tersedia pada runtime ini.'); return; }
    const backups = await ctx.sbe.listBackups();
    if (!backups.length) { await ctx.reply('Belum ada backup cloud SkyVerse.'); return; }
    const lines = backups.map((item, index) => {
      const date = item.createdAt
        ? new Date(item.createdAt).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' }) + ' WIB'
        : 'Waktu tidak diketahui';
      return (index + 1) + '. ' + item.fileName.split('/').at(-1) + '\n   '
        + (item.size / 1024 / 1024).toFixed(2) + ' MB · ' + date;
    });
    await ctx.reply(['☁️ *SKYVERSE CLOUD BACKUPS*', ...lines].join('\n'));
  },
};