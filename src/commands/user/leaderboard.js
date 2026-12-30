import { formatCoinDisplay } from '../../economy/config.js';
import { resolveUserDisplay } from '../../security/user-display.js';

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
    rows.forEach((row, index) => {
      const identity = resolveUserDisplay({ jid: row.jid, user: row, pushName: row.push_name ?? null });
      const coins = formatCoinDisplay(row.coins, ctx.economy.isCoinUnlimited?.(row.jid) ?? false);
      lines.push((index + 1) + '. ' + identity.label + ' — ' + coins + ' 🪙');
    });
    await ctx.reply(lines.join('\n'), { sendOptions: { mentions: rows.map((row) => row.jid) } });
  },
};
