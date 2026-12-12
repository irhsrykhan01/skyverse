export const command = {
  name: 'sendstc',
  description: 'Command dinonaktifkan; nama tetap ditampilkan di menu.',
  category: 'sticker',
  usage: 'sendstc',
  permission: 'user',
  minArgs: 0,
  maxArgs: 0,
  cooldown: 3000,
  async execute(ctx) {
    await ctx.reply('Command .sendstc sedang dinonaktifkan.');
  },
};
