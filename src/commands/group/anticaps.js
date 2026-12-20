import { assertBotAdminForModeration } from './_moderation-admin.js';

export const command = {
  name: 'anticaps',
  description: 'Mendeteksi pesan dengan huruf kapital berlebihan.',
  category: 'admin',
  access: 'admin',
  permission: 'admin',
  usage: 'anticaps on|off',
  minArgs: 1,
  maxArgs: 1,
  cooldown: 1500,
  async execute(ctx) {
    if (!ctx.isGroup) throw new Error('Command ini hanya bisa dipakai di group.');
    const action = String(ctx.parsed.args[0]).toLowerCase();
    if (!['on', 'off'].includes(action)) throw new Error('Gunakan .anticaps on|off.');
    if (action === 'on') await assertBotAdminForModeration(ctx);
    const settings = ctx.groupModeration.setFeature(ctx.chatId, 'anticaps', action === 'on');
    await ctx.reply('Anti-caps ' + (settings.anticaps ? 'diaktifkan' : 'dinonaktifkan') + '. Deteksi berlaku untuk pesan dengan minimal 15 huruf dan 80% huruf kapital.');
  },
};
