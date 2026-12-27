import { ECONOMY_CONFIG, UNLIMITED_SYMBOL } from '../../economy/config.js';

export const command = {
  name: 'balance',
  description: 'Melihat saldo Coin, Limit, dan batas pendapatan.',
  category: 'economy',
  access: 'npc',
  aliases: ['coin', 'coins'],
  usage: 'balance',
  permission: 'user',
  minArgs: 0,
  maxArgs: 0,
  cooldown: 0,
  cost: 0,
  async execute(ctx) {
    const wallet = ctx.economy.getWallet(ctx.senderJid, {
      pushName: ctx.message?.pushName ?? null,
    });
    const symbol = ECONOMY_CONFIG.currency.symbol;
    const format = (value) => Number(value).toLocaleString('id-ID');
    const feePercent = (wallet.transferFeeRate * 100).toLocaleString('id-ID', {
      maximumFractionDigits: 2,
    });
    await ctx.reply([
      '💰 *WALLET SKYVERSE*',
      '',
      symbol + ' Coin: ' + (wallet.coinUnlimited ? UNLIMITED_SYMBOL : format(wallet.coins)),
      '⚡ Limit: ' + (wallet.limitUnlimited ? UNLIMITED_SYMBOL : format(wallet.limit)
        + ' (' + format(wallet.dailyLimit) + ' harian + ' + format(wallet.bonusLimit) + ' bonus)'),
      '🔥 Daily streak: ' + format(wallet.streak) + ' hari',
      '',
      '📈 *PENDAPATAN HARIAN*',
      format(wallet.incomeToday) + '/' + format(wallet.incomeCap) + ' ' + symbol,
      'Sisa kuota: ' + format(wallet.incomeRemaining) + ' ' + symbol,
      '',
      '🔁 *TRANSFER*',
      'Fee: ' + feePercent + '% (dibulatkan ke atas)',
      'Nominal: ' + format(wallet.transferMinAmount) + '–' + format(wallet.transferMaxAmount) + ' ' + symbol,
      '',
      'Zona waktu ekonomi: ' + ECONOMY_CONFIG.timezone,
    ].join('\n'));
  },
};
