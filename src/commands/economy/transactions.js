export const command = {
  name: 'transactions',
  description: 'Melihat riwayat transaksi Coin.',
  category: 'economy',
  access: 'npc',
  aliases: ['historyeco'],
  usage: 'transactions',
  permission: 'user',
  minArgs: 0,
  maxArgs: 0,
  cooldown: 0,
  cost: 0,
  async execute(ctx) {
    const rows = ctx.economy.history(ctx.senderJid, 10);
    if (!rows.length) {
      await ctx.reply('Belum ada riwayat transaksi.');
      return;
    }
    const lines = rows.map((row) => {
      const date = new Date(row.created_at).toLocaleString('id-ID');
      return `${date} — ${row.type} ${row.amount} Coin (${row.reason || '-'})`;
    });
    await ctx.reply(['📜 *RIWAYAT TRANSAKSI*', ...lines].join('\n'));
  },
};
