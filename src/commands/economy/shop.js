import { ECONOMY_CONFIG } from '../../economy/config.js';

export const command = {
  name: 'shop',
  description: 'Melihat toko Limit.',
  category: 'economy',
  access: 'npc',
  aliases: [],
  usage: 'shop',
  permission: 'user',
  minArgs: 0,
  maxArgs: 0,
  cooldown: 0,
  cost: 0,
  async execute(ctx) {
    const items = ECONOMY_CONFIG.spending.shop.limitItems;
    const wallet = ctx.economy.getWallet(ctx.senderJid, {
      pushName: ctx.message?.pushName ?? null,
    });
    await ctx.reply([
      '🛒 *LIMIT SHOP*',
      ...items.map(({ amount, price }) => `${amount} Limit — ${price.toLocaleString('id-ID')} Coin`),
      '',
      wallet.limitUnlimited ? 'Status Limit kamu: Unlimited (∞). Pembelian Limit tidak diperlukan.' : 'Saldo Coin: ' + wallet.coinDisplay,
      '',
      `Beli: ${ctx.config.prefix}buy <jumlah limit>`,
    ].join('\n'));
  },
};
