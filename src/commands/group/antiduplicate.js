import { assertBotAdminForModeration } from './_moderation-admin.js';

export const command = {
  name: 'antiduplicate',
  description: 'Mendeteksi pesan identik yang dikirim berulang.',
  category: 'admin',
  access: 'admin',
  permission: 'admin',
  usage: 'antiduplicate on|off',
  minArgs: 1,
  maxArgs: 1,
  cooldown: 1500,
  async execute(ctx) {
    if (!ctx.isGroup) throw new Error('Command ini hanya bisa dipakai di group.');
    const action = String(ctx.parsed.args[0]).toLowerCase();
    if (!['on', 'off'].includes(action)) throw new Error('Gunakan .antiduplicate on|off.');
    if (action === 'on') await assertBotAdminForModeration(ctx);
    const settings = ctx.groupModeration.setFeature(ctx.chatId, 'antiduplicate', action === 'on');
    await ctx.reply('Anti-duplicate ' + (settings.antiduplicate ? 'diaktifkan' : 'dinonaktifkan') + '. Pesan sama 3 kali dalam 30 detik akan dimoderasi.');
  },
};
