function parseNumber(value) {
  const normalized = String(value).replace(/,/g, '.');
  if (!/^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(normalized)) return null;
  const number = Number(normalized);
  return Number.isFinite(number) ? number : null;
}

export const command = {
  name: 'persen',
  description: 'Menghitung persentase dari suatu nilai atau rasio dua nilai.',
  category: 'tools',
  aliases: ['percentage'],
  usage: 'persen <persentase> dari <nilai> | persen <bagian> dari <total>',
  examples: ['persen 20 dari 150', 'persen 30 dari 200'],
  permission: 'user',
  minArgs: 3,
  maxArgs: 3,
  cooldown: 1000,
  async execute(ctx) {
    const [rawPercent, connector, rawValue] = ctx.parsed.args;
    if (!['dari', 'of'].includes(connector.toLowerCase())) {
      throw new Error('Format: persen <angka> dari <nilai>. Contoh: persen 20 dari 150');
    }
    const percent = parseNumber(rawPercent.replace(/%$/, ''));
    const value = parseNumber(rawValue);
    if (percent === null || value === null) throw new Error('Masukkan angka persentase dan nilai yang valid.');
    if (Math.abs(percent) > 1_000_000 || Math.abs(value) > Number.MAX_SAFE_INTEGER) throw new Error('Angka terlalu besar.');
    const result = (percent / 100) * value;
    if (!Number.isFinite(result)) throw new Error('Hasil perhitungan di luar batas angka yang didukung.');
    await ctx.reply(`*Kalkulator Persentase*\n${percent}% dari ${value} = *${Number(result.toPrecision(12))}*`);
  },
};
