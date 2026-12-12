import { assertBotAdminForModeration } from './_moderation-admin.js';
import { createGroupModerationService } from '../../services/group-moderation.js';

export const command = {
  name: 'antilink',
  description: 'Mengaktifkan atau menonaktifkan penghapusan tautan di group.',
  category: 'admin',
  access: 'admin',
  permission: 'admin',
  usage: 'antilink on|off',
  minArgs: 1,
  maxArgs: 1,
  cooldown: 1500,
  async execute(ctx) {
    if (!ctx.isGroup) throw new Error('Command ini hanya bisa dipakai di group.');
    const action = String(ctx.parsed.args[0]).toLowerCase();
    if (!['on', 'off'].includes(action)) throw new Error('Gunakan .antilink on|off.');
    if (action === 'on') await assertBotAdminForModeration(ctx);
    const service = createGroupModerationService(ctx.repositories);
    const settings = service.setFeature(ctx.chatId, 'antilink', action === 'on');
    await ctx.reply('Anti-link ' + (settings.antilink ? 'diaktifkan' : 'dinonaktifkan') + '. Bot harus menjadi admin agar dapat menghapus pesan.');
  },
};
