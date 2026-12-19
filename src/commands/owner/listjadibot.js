export const command = {
  name: 'listjadibot',
  description: 'Menampilkan seluruh nomor JadiBot yang sudah berhasil ditautkan.',
  category: 'owner',
  access: 'owner',
  permission: 'owner',
  usage: 'listjadibot',
  minArgs: 0,
  maxArgs: 0,
  async execute(ctx) {
    if (!ctx.isPrivate) {
      await ctx.reply('Demi keamanan, jalankan .listjadibot hanya melalui chat pribadi dengan SkyVerse.');
      return;
    }
    if (!ctx.jadibot?.list) {
      await ctx.reply('Layanan pengelolaan JadiBot belum tersedia.');
      return;
    }
    const sessions = await ctx.jadibot.list();
    if (!sessions.length) {
      await ctx.reply('Belum ada nomor JadiBot yang berhasil ditautkan. Nomor yang baru menerima pairing code tetapi belum menyelesaikan penautan tidak akan ditampilkan.');
      return;
    }
    const statusLabel = {
      connected: '🟢 Terhubung',
      connecting: '🟡 Menghubungkan',
      disconnected: '🔴 Tidak aktif',
    };
    const lines = [
      '🤖 *DAFTAR SESSION JADIBOT SKYVERSE*',
      '',
      ...sessions.map((session, index) =>
        (index + 1) + '. +' + session.number + '\\n   Status: ' + (statusLabel[session.status] ?? '⚪ Tidak diketahui')
      ),
      '',
      'Total: ' + sessions.length + ' nomor',
    ];
    await ctx.reply(lines.join('\\n'));
  },
};
