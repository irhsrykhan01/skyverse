export const command = {
  name: 'premium',
  description: 'Informasi membership Premium berbayar dan cara pembelian.',
  category: 'premium',
  permission: 'user',
  cooldown: 3000,
  async execute(ctx) {
    const owner = ctx.config.ownerNumber ? '+' + String(ctx.config.ownerNumber).replace(/\D/g, '') : 'belum dikonfigurasi';
    await ctx.reply([
      '╭─〔 *SKYVERSE PREMIUM* 〕',
      '│',
      '│ Membership Premium adalah layanan *berbayar*.',
      '│',
      '│ *Cara membeli:*',
      '│ 1. Hubungi Owner melalui .owner.',
      '│ 2. Tanyakan harga dan metode pembayaran.',
      '│ 3. Lakukan pembayaran sesuai instruksi Owner.',
      '│ 4. Setelah pembayaran diverifikasi manual, Owner mengaktifkan Premium kamu.',
      '│',
      '│ *Benefit Premium:*',
      '│ • Akses command Premium eksklusif.',
      '│ • Status membership dan masa aktif tercatat otomatis.',
      '│ • Notifikasi sebelum masa aktif berakhir.',
      '│',
      '│ *Owner:* ' + owner,
      '│',
      '╰────────────────────',
      'Cek status: .premstatus',
    ].join('\n'));
  },
};
