import { preserveMultilineText } from '../../utils/text.js';

export const command = {
  name: 'setgoodbye',
  description: 'Mengatur template teks anggota keluar.',
  category: 'admin',
  access: 'admin',
  aliases: ['setbye'],
  usage: 'setgoodbye <teks> (gunakan @tag untuk mention asli)',
  permission: 'admin',
  minArgs: 1,
  maxArgs: null,
  cooldown: 1500,
  async execute(ctx) {
    if (!ctx.isGroup) throw new Error('Command ini hanya bisa dipakai di group.');
    const text = preserveMultilineText(ctx.parsed.rawArgs ?? '').trim();
    if (!text) throw new Error(`Contoh: ${ctx.config.prefix}setgoodbye Sampai jumpa @tag! Terima kasih di {group}.`);
    const current = ctx.repositories.settings.get('group', ctx.chatId, 'group.left', null);
    let settings = {};
    try {
      settings = current ? JSON.parse(current) : {};
    } catch {
      settings = {};
    }
    settings.text = text;
    ctx.repositories.settings.set('group', ctx.chatId, 'group.left', JSON.stringify(settings));
    await ctx.reply(`✅ Template goodbye disimpan. Preview:\n\n${text}`);
  },
};
