import { assertBotAdminForModeration } from './_moderation-admin.js';
import { createGroupModerationService } from '../../services/group-moderation.js';

export const command = {
  name: 'antibadword',
  description: 'Mengaktifkan atau menonaktifkan filter kata terlarang.',
  category: 'admin',
  access: 'admin',
  permission: 'admin',
  usage: 'antibadword on|off',
  minArgs: 1,
  maxArgs: 1,
  cooldown: 1500,
  async execute(ctx) {
    if (!ctx.isGroup) throw new Error('Command ini hanya bisa dipakai di group.');
    const action = String(ctx.parsed.args[0]).toLowerCase();
    if (!['on', 'off'].includes(action)) throw new Error('Gunakan .antibadword on|off.');
    if (action === 'on') await assertBotAdminForModeration(ctx);
    const service = createGroupModerationService(ctx.repositories);
    const settings = service.setFeature(ctx.chatId, 'antibadword', action === 'on');
    await ctx.reply('Filter kata terlarang ' + (settings.antibadword ? 'diaktifkan' : 'dinonaktifkan') + '. ' + settings.defaultBadwordCount + ' kata bawaan langsung aktif; kata tambahan bisa dimasukkan lewat .badword add <kata>.');
  },
};
