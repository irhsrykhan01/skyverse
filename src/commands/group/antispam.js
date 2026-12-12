import { assertBotAdminForModeration } from './_moderation-admin.js';
import { createGroupModerationService } from '../../services/group-moderation.js';

export const command = {
  name: 'antispam',
  description: 'Mendeteksi pesan beruntun dari anggota group.',
  category: 'admin',
  access: 'admin',
  permission: 'admin',
  usage: 'antispam on|off',
  minArgs: 1,
  maxArgs: 1,
  cooldown: 1500,
  async execute(ctx) {
    if (!ctx.isGroup) throw new Error('Command ini hanya bisa dipakai di group.');
    const action = String(ctx.parsed.args[0]).toLowerCase();
    if (!['on', 'off'].includes(action)) throw new Error('Gunakan .antispam on|off.');
    if (action === 'on') await assertBotAdminForModeration(ctx);
    const service = createGroupModerationService(ctx.repositories);
    const settings = service.setFeature(ctx.chatId, 'antispam', action === 'on');
    await ctx.reply('Anti-spam ' + (settings.antispam ? 'diaktifkan' : 'dinonaktifkan') + '. Batas deteksi: 5 pesan dalam 8 detik.');
  },
};
