export const command = {
  name: 'premall',
  description: 'Ringkasan statistik membership Premium.',
  category: 'owner',
  access: 'owner',
  permission: 'owner',
  usage: 'premall',
  async execute(ctx) {
    const stats = ctx.premium.stats();
    await ctx.reply([
      '╭─〔 *PREMIUM STATISTICS* 〕',
      '│ Total tercatat : ' + stats.total,
      '│ Aktif          : ' + stats.active,
      '│ Kedaluwarsa    : ' + stats.expired,
      '│ Dicabut        : ' + stats.revoked,
      '╰────────────────────',
    ].join('\n'));
  },
};
