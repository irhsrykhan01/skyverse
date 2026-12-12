export const command = {
  name: 'hidetag',
  description: 'Mention seluruh anggota tanpa menampilkan daftar mention.',
  category: 'admin',
  access: 'admin',
  aliases: [],
  usage: 'hidetag [teks]',
  permission: 'admin',
  cooldown: 5000,
  async execute(ctx) {
    await ctx.group.hideTag(ctx, ctx.parsed.args.join(' '));
  },
};
