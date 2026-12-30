export const command = {
  name: 'dailyclaim',
  description: 'Mengambil reward harian dan streak.',
  category: 'economy',
  access: 'npc',
  aliases: [],
  usage: 'dailyclaim',
  permission: 'user',
  minArgs: 0,
  maxArgs: 0,
  cooldown: 0,
  cost: 0,
  async execute(ctx) {
    const result = ctx.economy.claimDaily(ctx.senderJid, Date.now(), {
      pushName: ctx.message?.pushName ?? null,
    });
    if (!result.ok) {
      await ctx.reply(result.reason === 'balance_limit'
        ? 'Saldo Coin kamu sudah mencapai batas aman. Daily reward belum diklaim.'
        : 'Kamu sudah mengambil daily reward hari ini. Besok balik lagi ya!');
      return;
    }
    await ctx.reply(
      '🌞 *DAILY REWARD*\n+' + result.amount.toLocaleString('id-ID') + ' 🪙'
      + '\n🔥 Streak: ' + result.streak + '/7 hari'
      + '\n💰 Saldo: ' + ctx.economy.formatCoinBalance(ctx.senderJid, result.balance) + ' 🪙',
    );
    await ctx.economy.persist();
  },
};
