import changelog from '../../data/changelog.json' with { type: 'json' };

export function formatChangelog(entries) {
  return entries.map((entry) => '*'+entry.version+' — '+entry.title+'*\n'+entry.changes.map((item)=>'• '+item).join('\n')).join('\n\n');
}

export const command = {
  name: 'changelog',
  description: 'Menampilkan riwayat perubahan SkyVerse.',
  category: 'general',
  permission: 'user',
  usage: 'changelog [nomor]',
  minArgs: 0,
  maxArgs: 1,
  async execute(ctx) {
    const requested = ctx.parsed.args[0];
    const selected = requested
      ? changelog.find((entry) => entry.version.toLowerCase() === requested.toLowerCase()
        || entry.version.toLowerCase().endsWith(requested.toLowerCase()))
      : null;
    if (requested && !selected) return ctx.reply('Versi changelog tidak ditemukan.');
    await ctx.reply(formatChangelog(selected ? [selected] : changelog.slice(0,3)));
  },
};
