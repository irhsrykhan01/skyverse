export const command = {
  name: 'welcome',
  description: 'Mengaktifkan atau menonaktifkan sambutan anggota baru.',
  category: 'admin',
  access: 'admin',
  aliases: [],
  usage: 'welcome on|off',
  permission: 'admin',
  minArgs: 1,
  maxArgs: 1,
  cooldown: 1500,
  async execute(ctx) {
    if (!ctx.isGroup) throw new Error('Command ini hanya bisa dipakai di group.');
    const action = String(ctx.parsed.args[0]).toLowerCase();
    if (!['on', 'off'].includes(action)) throw new Error(`Gunakan ${ctx.config.prefix}welcome on|off. Teks diatur melalui .setwelcome.`);
    const current = ctx.repositories.settings.get('group', ctx.chatId, 'group.welcome', null);
    let settings = {}; try { settings = current ? JSON.parse(current) : {}; } catch {}
    settings.enabled = action === 'on';
    settings.text ||= 'Selamat datang di *{group}*, @tag!';
    ctx.repositories.settings.set('group', ctx.chatId, 'group.welcome', JSON.stringify(settings));
    await ctx.reply(`✅ Welcome ${settings.enabled ? 'diaktifkan' : 'dinonaktifkan'}.`);
  },
};
