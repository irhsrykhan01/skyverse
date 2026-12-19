export const command = {
  name: 'delprem',
  description: 'Mencabut membership Premium dari nomor WhatsApp.',
  category: 'owner',
  access: 'owner',
  permission: 'owner',
  usage: 'delprem <nomor>',
  minArgs: 1,
  maxArgs: 1,
  async execute(ctx) {
    const result = ctx.premium.revoke(ctx.parsed.args[0], ctx.senderJid);
    if (!result.ok) {
      await ctx.reply('Nomor tersebut tidak memiliki membership Premium aktif.');
      return;
    }
    await ctx.premium.persist();
    await ctx.reply('✅ Premium berhasil dicabut dari +' + result.membership.number + '.');
  },
};
