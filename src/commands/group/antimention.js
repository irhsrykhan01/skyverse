import { assertBotAdminForModeration } from './_moderation-admin.js';

export const command = {
  name: 'antimention',
  description: 'Mendeteksi pesan yang melakukan mention massal.',
  category: 'admin',
  access: 'admin',
  permission: 'admin',
  usage: 'antimention on|off',
  minArgs: 1,
  maxArgs: 1,
  cooldown: 1500,
  async execute(ctx) {
    if (!ctx.isGroup) throw new Error('Command ini hanya bisa dipakai di group.');
    const action = String(ctx.parsed.args[0]).toLowerCase();
    if (!['on', 'off'].includes(action)) throw new Error('Gunakan .antimention on|off.');
    if (action === 'on') await assertBotAdminForModeration(ctx);
    const settings = ctx.groupModeration.setFeature(ctx.chatId, 'antimention', action === 'on');
    await ctx.reply('Anti-mention ' + (settings.antimention ? 'diaktifkan' : 'dinonaktifkan') + '. Pesan dengan 5 atau lebih mention unik akan dimoderasi.');
  },
};
