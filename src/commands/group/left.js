export const command = {
  name: 'goodbye',
  description: 'Mengaktifkan atau menonaktifkan pesan anggota keluar.',
  category: 'admin',
  access: 'admin',
  aliases: [],
  usage: 'goodbye on|off',
  permission: 'admin',
  minArgs: 1,
  maxArgs: 1,
  cooldown: 1500,
  async execute(ctx) {
    if (!ctx.isGroup) throw new Error('Command ini hanya bisa dipakai di group.');
    const action = String(ctx.parsed.args[0]).toLowerCase();
    if (!['on', 'off'].includes(action)) throw new Error(`Gunakan ${ctx.config.prefix}goodbye on|off. Teks diatur melalui .setgoodbye.`);
    const current = ctx.repositories.settings.get('group', ctx.chatId, 'group.left', null);
    let settings = {}; try { settings = current ? JSON.parse(current) : {}; } catch {}
    settings.enabled = action === 'on';
    settings.text ||= 'Sampai jumpa dari *{group}*, @tag!';
    ctx.repositories.settings.set('group', ctx.chatId, 'group.left', JSON.stringify(settings));
    await ctx.reply(`✅ Goodbye ${settings.enabled ? 'diaktifkan' : 'dinonaktifkan'}.`);
  },
};
