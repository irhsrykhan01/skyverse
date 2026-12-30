import { UNLIMITED_SYMBOL } from '../../economy/config.js';

export const command = {
  name: 'buy',
  description: 'Membeli Limit dengan Coin.',
  category: 'economy',
  access: 'npc',
  aliases: [],
  usage: 'buy (5|10|25|50)',
  permission: 'user',
  minArgs: 1,
  maxArgs: 1,
  cooldown: 0,
  cost: 0,
  async execute(ctx) {
    const result = ctx.economy.buyLimit(ctx.senderJid, Number(ctx.parsed.args[0]), {
      pushName: ctx.message?.pushName ?? null,
    });
    if (!result.ok) {
      if (result.reason === 'limit_unlimited') {
        await ctx.reply('Limit kamu sudah Unlimited (' + UNLIMITED_SYMBOL + '). Kamu tidak perlu membeli Limit tambahan.');
        return;
      }
      if (result.reason === 'funds') {
        await ctx.reply(
          'Coin tidak cukup. Harga: ' + Number(result.price).toLocaleString('id-ID')
          + ' Coin. Saldo: ' + ctx.economy.formatCoinBalance(ctx.senderJid, result.balance),
        );
        return;
      }
      if (result.reason === 'balance_limit') {
        await ctx.reply('Saldo atau jumlah Limit sudah mencapai batas aman. Pembelian dibatalkan.');
        return;
      }
      await ctx.reply('Pilihan Limit tidak tersedia. Gunakan .shop');
      return;
    }
    const balanceDisplay = result.balanceDisplay
      ?? ctx.economy.formatCoinBalance(ctx.senderJid, result.balance);
    await ctx.reply(
      '✅ Berhasil membeli ' + result.amount.toLocaleString('id-ID')
      + ' Limit seharga ' + result.price.toLocaleString('id-ID') + ' Coin.'
      + '\nSaldo Coin: ' + balanceDisplay,
    );
    await ctx.economy.persist();
  },
};
