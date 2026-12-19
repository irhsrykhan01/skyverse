import { maskPhone } from '../../services/premium/index.js';

export const command = {
  name: 'premlist',
  description: 'Melihat daftar member Premium aktif dengan nomor yang disamarkan.',
  category: 'premium',
  permission: 'user',
  cooldown: 5000,
  async execute(ctx) {
    const members = ctx.premium.list({ activeOnly: true, limit: 100 });
    if (!members.length) {
      await ctx.reply('Belum ada member Premium aktif.');
      return;
    }
    const lines = ['╭─〔 *PREMIUM MEMBERS* 〕', '│'];
    for (const [index, member] of members.entries()) {
      const user = ctx.repositories.users.get(member.jid);
      const name = user?.push_name || 'Member';
      lines.push('│ ' + (index + 1) + '. ' + name + ' — ' + maskPhone(member.number));
    }
    lines.push('│', '╰────────────────────', 'Total aktif: ' + members.length);
    await ctx.reply(lines.join('\n'));
  },
};
