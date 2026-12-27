import { parsePremiumDuration } from '../../services/premium/index.js';

export const command = {
  name: 'extendprem',
  description: 'Memperpanjang membership Premium aktif.',
  category: 'owner',
  access: 'owner',
  permission: 'owner',
  usage: 'extendprem <nomor> <durasi>',
  minArgs: 2,
  maxArgs: 2,
  async execute(ctx) {
    const [number, duration] = ctx.parsed.args;
    parsePremiumDuration(duration);
    const result = ctx.premium.extend(number, duration, ctx.senderJid);
    if (!result.ok && result.reason === 'not_active') {
      await ctx.reply('Membership Premium target tidak aktif. Gunakan .addprem untuk memberikan Premium baru.');
      return;
    }
    if (!result.ok && result.reason === 'lifetime') {
      await ctx.reply('Membership Lifetime tidak dapat diperpanjang.');
      return;
    }
    await ctx.premium.persist();
    const member = result.membership;
    const bonus = result.coinBonus > 0 ? '\nBonus: +' + result.coinBonus.toLocaleString('id-ID') + ' Coin (permanen)' : '';
    await ctx.reply('✅ Premium berhasil diperpanjang.\nNomor: +' + member.number + '\nTambahan: ' + result.duration.label + bonus + '\nBerakhir: ' + new Date(member.expires_at).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' }) + ' WIB');
  },
};
