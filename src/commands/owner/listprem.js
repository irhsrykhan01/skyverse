import { maskPhone } from '../../services/premium/index.js';

export const command = {
  name: 'listprem',
  description: 'Melihat seluruh data membership Premium.',
  category: 'owner',
  access: 'owner',
  permission: 'owner',
  usage: 'listprem',
  async execute(ctx) {
    const members = ctx.premium.list({ limit: 200 });
    if (!members.length) {
      await ctx.reply('Database Premium masih kosong.');
      return;
    }
    const lines = ['╭─〔 *PREMIUM DATABASE* 〕', '│'];
    for (const [index, member] of members.entries()) {
      const user = ctx.repositories.users.get(member.jid);
      const name = user?.push_name || 'Member';
      const expiry = member.expires_at == null ? 'Lifetime' : new Date(Number(member.expires_at)).toLocaleDateString('id-ID', { timeZone: 'Asia/Jakarta' });
      lines.push('│ ' + (index + 1) + '. ' + name + ' | ' + maskPhone(member.number));
      lines.push('│    ' + member.status + ' • ' + expiry);
    }
    lines.push('│', '╰────────────────────', 'Total tercatat: ' + members.length);
    await ctx.reply(lines.join('\n'));
  },
};
