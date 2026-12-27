import { parsePremiumDuration } from '../../services/premium/index.js';

export const command = {
  name: 'addprem',
  description: 'Memberikan membership Premium kepada nomor WhatsApp.',
  category: 'owner',
  access: 'owner',
  permission: 'owner',
  usage: 'addprem <nomor> <durasi>',
  minArgs: 2,
  maxArgs: 2,
  async execute(ctx) {
    const [number, duration] = ctx.parsed.args;
    parsePremiumDuration(duration);
    const result = ctx.premium.grant(number, duration, ctx.senderJid);
    if (!result.ok && result.reason === 'already_active') {
      await ctx.reply('Nomor tersebut masih memiliki Premium aktif. Gunakan .extendprem untuk menambah masa aktif.');
      return;
    }
    await ctx.premium.persist();
    const member = result.membership;
    const bonus = result.coinBonus > 0 ? '\nBonus: +' + result.coinBonus.toLocaleString('id-ID') + ' Coin (permanen)' : result.duration.lifetime ? '\nSaldo Coin: Unlimited (Lifetime)' : '';
    await ctx.reply('✅ Premium berhasil diberikan.\nNomor: +' + member.number + '\nDurasi: ' + result.duration.label + bonus + '\nBerakhir: ' + (member.expires_at == null ? 'Lifetime' : new Date(member.expires_at).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' }) + ' WIB'));
  },
};
