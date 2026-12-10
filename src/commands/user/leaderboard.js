export const command = {
  name: 'leaderboard',
  description: 'Menampilkan peringkat Coin anggota grup ini.',
  category: 'economy',
  aliases: ['lb'],
  usage: 'leaderboard',
  permission: 'user',
  minArgs: 0,
  maxArgs: 0,
  cooldown: 5000,
  cost: 0,
  async execute(ctx) {
    const rows = ctx.economy.leaderboard(ctx.chatId, 10);
    if (!rows.length) { await ctx.reply('Belum ada data leaderboard Coin di grup ini.'); return; }
    const lines = ['🏆 *SKYVERSE COIN LEADERBOARD*'];
    rows.forEach((row, index) => lines.push((index + 1) + '. @' + String(row.jid).split('@')[0] + ' — ' + Number(row.coins || 0) + ' 🪙'));
    await ctx.reply(lines.join('\n'), { sendOptions: { mentions: rows.map((row) => row.jid) } });
  },
};