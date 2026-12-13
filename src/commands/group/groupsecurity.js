import { createGroupModerationService } from '../../services/group-moderation.js';

export const command = {
  name: 'groupsecurity',
  description: 'Melihat konfigurasi keamanan otomatis group.',
  category: 'admin',
  access: 'admin',
  permission: 'admin',
  usage: 'groupsecurity',
  minArgs: 0,
  maxArgs: 0,
  cooldown: 1500,
  async execute(ctx) {
    if (!ctx.isGroup) throw new Error('Command ini hanya bisa dipakai di group.');
    const settings = createGroupModerationService(ctx.repositories).get(ctx.chatId);
    const state = (enabled) => enabled ? 'ON' : 'OFF';
    await ctx.reply([
      '*GROUP SECURITY*',
      'Anti-link: ' + state(settings.antilink),
      'Anti-spam: ' + state(settings.antispam),
      'Anti-badword: ' + state(settings.antibadword),
      'Kata terlarang: ' + settings.badwords.length + ' (bawaan: ' + settings.defaultBadwordCount + ')',
      '',
      'Batas anti-spam: 5 pesan / 8 detik.',
      'Tindakan: hapus pesan + warning; warning ke-6 memicu auto-kick.',
    ].join('\n'));
  },
};
