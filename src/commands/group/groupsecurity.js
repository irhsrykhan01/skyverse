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
    const settings = ctx.groupModeration.get(ctx.chatId);
    const state = (enabled) => enabled ? 'ON' : 'OFF';
    await ctx.reply([
      '*GROUP SECURITY*',
      'Anti-link: ' + state(settings.antilink),
      'Anti-spam: ' + state(settings.antispam),
      'Anti-badword: ' + state(settings.antibadword),
      'Anti-caps: ' + state(settings.anticaps),
      'Anti-mention: ' + state(settings.antimention),
      'Anti-duplicate: ' + state(settings.antiduplicate),
      'Kata terlarang: ' + settings.badwords.length + ' (bawaan: ' + settings.defaultBadwordCount + ')',
      '',
      'Anti-spam: 5 pesan / 8 detik.',
      'Anti-duplicate: 3 pesan identik / 30 detik.',
      'Anti-mention: 5 mention unik atau lebih.',
      'Anti-caps: minimal 15 huruf dengan 80% kapital.',
      'Tindakan pelanggaran: hapus pesan + warning; warning ke-6 memicu auto-kick.',
      '',
      'Aktifkan/nonaktifkan dengan .antilink, .antispam, .antibadword, .anticaps, .antimention, atau .antiduplicate.',
    ].join('\\n'));
  },
};
