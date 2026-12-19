import { maskPhone } from '../../services/premium/index.js';

export const command = {
  name: 'preminfo',
  description: 'Melihat detail membership dan riwayat Premium nomor tertentu.',
  category: 'owner',
  access: 'owner',
  permission: 'owner',
  usage: 'preminfo <nomor>',
  minArgs: 1,
  maxArgs: 1,
  async execute(ctx) {
    const membership = ctx.premium.getByNumber(ctx.parsed.args[0]);
    if (!membership) {
      await ctx.reply('Nomor tersebut belum memiliki riwayat Premium.');
      return;
    }
    const user = ctx.repositories.users.get(membership.jid);
    const history = ctx.premium.history(membership.number, 5);
    const expiry = membership.expires_at == null ? 'Lifetime' : new Date(Number(membership.expires_at)).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' }) + ' WIB';
    const lines = [
      '╭─〔 *PREMIUM INFO* 〕',
      '│ Nama   : ' + (user?.push_name || 'Member'),
      '│ Nomor  : ' + maskPhone(membership.number),
      '│ Status : ' + membership.status,
      '│ Mulai  : ' + new Date(Number(membership.started_at)).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' }) + ' WIB',
      '│ Berakhir: ' + expiry,
      '│',
      '│ *Riwayat terbaru*',
      ...history.map((item) => '│ • ' + item.action + ' — ' + new Date(Number(item.created_at)).toLocaleDateString('id-ID')),
      '╰────────────────────',
    ];
    await ctx.reply(lines.join('\n'));
  },
};
