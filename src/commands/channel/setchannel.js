export const command = {
  name: 'setchannel',
  description: 'Menyimpan WhatsApp Channel tujuan pribadi pengguna.',
  category: 'system',
  aliases: ['setch'],
  usage: 'setchannel <link/JID>',
  permission: 'user',
  minArgs: 1,
  maxArgs: 1,
  cooldown: 3000,
  async execute(ctx) {
    if (!ctx.isPrivate) {
      throw new Error('Gunakan .setchannel melalui PM bot agar Channel tersimpan di akun kamu sendiri.');
    }

    const metadata = await ctx.newsletter.resolve(ctx, ctx.parsed.args[0]);
    await ctx.newsletter.setSaved(ctx, metadata);
    await ctx.reply([
      '*Channel tujuan berhasil disimpan.*',
      `Name: ${metadata.name}`,
      `JID: ${metadata.id}`,
      `Role: ${metadata.role ?? 'UNKNOWN'}`,
      '',
      `Sekarang gunakan ${ctx.config.prefix}sendstc melalui PM untuk mengirim sound sticker ke Channel ini.`,
    ].join('\n'));
  },
};
