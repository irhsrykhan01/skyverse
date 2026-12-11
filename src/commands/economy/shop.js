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
    await ctx.reply([
      '🛒 *LIMIT SHOP*',
      '5 Limit — 100 Coin',
      '10 Limit — 180 Coin',
      '25 Limit — 400 Coin',
      '50 Limit — 750 Coin',
      '',
      `Beli: ${ctx.config.prefix}buy <jumlah limit>`,
    ].join('\n'));
  },
};
