function formatExpiry(value) {
  if (value == null) return 'Lifetime';
  return new Date(Number(value)).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' }) + ' WIB';
}

export const command = {
  name: 'premstatus',
  description: 'Melihat status dan sisa masa aktif Premium.',
  category: 'premium',
  permission: 'user',
  cooldown: 3000,
  async execute(ctx) {
    const membership = ctx.premium.getByJid(ctx.senderJid) ?? (ctx.senderNumber ? ctx.premium.getByNumber(ctx.senderNumber) : null);
    if (!membership?.active) {
      await ctx.reply('Status Premium: *Free*\nKamu belum memiliki membership Premium aktif. Ketik .premium untuk informasi pembelian.');
      return;
    }
    const remaining = membership.expires_at == null
      ? 'Lifetime'
      : Math.max(0, Math.ceil((Number(membership.expires_at) - Date.now()) / 86400000)) + ' hari';
    await ctx.reply([
      '╭─〔 *PREMIUM STATUS* 〕',
      '│ Status : *Aktif*',
      '│ Mulai  : ' + formatExpiry(membership.started_at),
      '│ Berakhir: ' + formatExpiry(membership.expires_at),
      '│ Sisa   : ' + remaining,
      '╰────────────────────',
    ].join('\n'));
  },
};
