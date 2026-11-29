export const command = {
  name: 'setchannel',
  description: 'Memvalidasi dan menyimpan WhatsApp Channel tujuan sound sticker.',
  category: 'system',
  aliases: ['setch'],
  usage: 'setchannel <link/JID>',
  permission: 'user',
  minArgs: 1,
  maxArgs: 1,
  cooldown: 3000,
  async execute(ctx) {
    const metadata = await ctx.newsletter.resolve(ctx, ctx.parsed.args[0]);
    await ctx.newsletter.assertCanPost(ctx, metadata);
    await ctx.newsletter.setSaved(ctx, metadata);
    await ctx.reply([
      '*Channel berhasil disimpan.*',
      `Name: ${metadata.name}`,
      `JID: ${metadata.id}`,
      `Role: ${metadata.role ?? 'UNKNOWN'}`,
      '',
      `Sekarang ${ctx.config.prefix}upch dapat digunakan untuk upload media, dan ${ctx.config.prefix}sch / ${ctx.config.prefix}schannel untuk mengirim sound sticker dari video bersuara melalui PM. Kompresinya mengikuti engine ${ctx.config.prefix}sticker terbaru.`,
    ].join('\n'));
  },
};
