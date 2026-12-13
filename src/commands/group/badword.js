import { createGroupModerationService } from '../../services/group-moderation.js';

export const command = {
  name: 'badword',
  description: 'Mengelola daftar kata yang difilter di group.',
  category: 'admin',
  access: 'admin',
  permission: 'admin',
  usage: 'badword add|remove|list <kata>',
  minArgs: 1,
  maxArgs: null,
  cooldown: 1500,
  async execute(ctx) {
    if (!ctx.isGroup) throw new Error('Command ini hanya bisa dipakai di group.');
    const [actionRaw, ...wordParts] = ctx.parsed.args;
    const action = String(actionRaw).toLowerCase();
    const service = createGroupModerationService(ctx.repositories);
    if (action === 'list') {
      const words = service.get(ctx.chatId).badwords;
      await ctx.reply(words.length ? 'Daftar kata terlarang:\n' + words.map((word, index) => (index + 1) + '. ' + word).join('\n') : 'Daftar kata terlarang masih kosong.');
      return;
    }
    const word = wordParts.join(' ').trim();
    if (!word) throw new Error('Gunakan .badword add <kata> atau .badword remove <kata>.');
    if (action === 'add') {
      const result = service.addBadword(ctx.chatId, word);
      await ctx.reply(result.builtIn ? 'Kata tersebut sudah termasuk daftar bawaan SkyVerse.' : result.added ? 'Kata berhasil ditambahkan ke filter.' : 'Kata tersebut sudah ada di daftar.');
      return;
    }
    if (action === 'remove') {
      const result = service.removeBadword(ctx.chatId, word);
      await ctx.reply(result.builtIn ? 'Kata tersebut termasuk daftar bawaan dan tidak bisa dihapus dari konfigurasi grup.' : result.removed ? 'Kata berhasil dihapus dari filter.' : 'Kata tidak ditemukan.');
      return;
    }
    throw new Error('Gunakan .badword add|remove|list <kata>.');
  },
};
