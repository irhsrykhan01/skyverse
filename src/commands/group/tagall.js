export const command = {
  name: 'tagall',
  description: 'Mention seluruh anggota group dengan teks.',
  category: 'admin',
  access: 'admin',
  aliases: [],
  usage: 'tagall [teks]',
  permission: 'admin',
  cooldown: 5000,
  async execute(ctx) {
    await ctx.group.tagAll(ctx, ctx.parsed.args.join(' '));
  },
};
