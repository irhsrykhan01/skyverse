export const command = {
  name: 'claim',
  description: 'Mengambil reward setiap 1 jam.',
  category: 'economy',
  access: 'npc',
  aliases: [],
  usage: 'claim',
  permission: 'user',
  minArgs: 0,
  maxArgs: 0,
  cooldown: 0,
  cost: 0,
  async execute(ctx) {
    const result = ctx.economy.claimHourly(ctx.senderJid, Date.now(), {
      pushName: ctx.message?.pushName ?? null,
    });
    if (!result.ok) {
      if (result.reason === 'balance_limit') {
        await ctx.reply('Saldo Coin kamu sudah mencapai batas aman. Reward belum diklaim.');
        return;
      }
      const minutes = Math.ceil(result.remaining / 60000);
      await ctx.reply('⏳ Claim berikutnya dalam ' + Math.floor(minutes / 60) + 'j ' + (minutes % 60) + 'm.');
      return;
    }
    await ctx.reply(
      '🎁 Hourly claim berhasil! +' + result.amount.toLocaleString('id-ID') + ' 🪙'
      + '\nSaldo: ' + ctx.economy.formatCoinBalance(ctx.senderJid, result.balance) + ' 🪙',
    );
    await ctx.economy.persist();
  },
};
