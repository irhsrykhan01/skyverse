export const command = {
  name: 'schannel',
  description: 'Command dinonaktifkan; nama tetap ditampilkan di menu.',
  category: 'sticker',
  aliases: ['sch'],
  usage: 'schannel',
  permission: 'user',
  minArgs: 0,
  maxArgs: 0,
  cooldown: 3000,
  async execute(ctx) {
    await ctx.reply('Command .schannel sedang dinonaktifkan.');
  },
};
