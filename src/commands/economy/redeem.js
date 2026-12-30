export const command = {
  name: 'redeem',
  description: 'Menukarkan redeem code.',
  category: 'economy',
  access: 'npc',
  aliases: [],
  usage: 'redeem CODE',
  permission: 'user',
  minArgs: 1,
  maxArgs: 1,
  cooldown: 2000,
  cost: 0,
  async execute(ctx) {
    const result = ctx.economy.redeem(ctx.senderJid, ctx.parsed.args[0], {
      pushName: ctx.message?.pushName ?? null,
    });
    if (!result.ok) {
      await ctx.reply(result.used
        ? 'Kode ini sudah pernah kamu gunakan.'
        : result.reason === 'balance_limit'
          ? 'Saldo Coin kamu sudah mencapai batas aman.'
          : 'Kode tidak valid, kedaluwarsa, atau kuotanya habis.');
      return;
    }
    await ctx.reply(
      '🎉 Redeem berhasil! +' + result.amount.toLocaleString('id-ID') + ' 🪙'
      + '\nSaldo: ' + ctx.economy.formatCoinBalance(ctx.senderJid, result.balance) + ' 🪙',
    );
    await ctx.economy.persist();
  },
};
