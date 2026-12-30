import { exploreProviders, friendlyExploreError, trimWhatsApp } from '../../services/explore-providers.js';

const CACHE_TTL = 3 * 60 * 60 * 1000;

export function parseCurrencyArgs(rawArgs) {
  const parts = String(rawArgs ?? '').trim().toUpperCase().split(/\s+/).filter(Boolean);
  let amount = 1;
  let from;
  let to;
  if (parts.length === 2) [from, to] = parts;
  else if (parts.length === 3) {
    amount = Number(parts[0]);
    [, from, to] = parts;
  } else throw new Error('Contoh: .kurs USD IDR atau .kurs 100 USD IDR');
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('Jumlah harus berupa angka positif yang valid.');
  if (!/^[A-Z]{3}$/.test(from ?? '') || !/^[A-Z]{3}$/.test(to ?? '')) {
    throw new Error('Kode mata uang harus 3 huruf, misalnya USD IDR.');
  }
  return { amount, from, to };
}

export function formatCurrencyConversion({ amount, from, to, rate, date }) {
  const formatter = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 6 });
  const money = (value) => formatter.format(value) + ' ' + to;
  return trimWhatsApp([
    '*SkyVerse — Kurs Mata Uang*',
    formatter.format(amount) + ' ' + from + ' = *' + money(amount * rate) + '*',
    'Nilai tukar: 1 ' + from + ' = ' + money(rate),
    'Tanggal data: ' + date,
    '',
    '_Sumber: Frankfurter API · kurs hari kerja terakhir_',
  ].join('\n'), 1000);
}

export const command = {
  name: 'kurs',
  description: 'Mengonversi mata uang menggunakan nilai tukar terbaru.',
  category: 'explore',
  usage: 'kurs [jumlah] <DARI> <KE>',
  examples: ['kurs USD IDR', 'kurs 100 USD IDR'],
  permission: 'user',
  minArgs: 2,
  maxArgs: 3,
  cooldown: 5000,
  async execute(ctx) {
    const { amount, from, to } = parseCurrencyArgs(ctx.parsed.rawArgs);
    if (from === to) {
      await ctx.reply(formatCurrencyConversion({ amount, from, to, rate: 1, date: 'identik' }));
      return;
    }
    const key = 'fx:' + from + ':' + to;
    let result;
    try {
      result = await exploreProviders.cached(key, CACHE_TTL, async () => {
        const url = new URL('https://api.frankfurter.dev/v1/latest');
        url.search = new URLSearchParams({ base: from, symbols: to }).toString();
        const data = await exploreProviders.requestJson('frankfurter-fx', url);
        const rate = Number(data?.rates?.[to]);
        if (!Number.isFinite(rate) || rate <= 0 || !data?.date) throw new Error('Rate tidak valid.');
        return { rate, date: String(data.date) };
      });
    } catch (error) {
      throw new Error(friendlyExploreError(error));
    }
    await ctx.reply(formatCurrencyConversion({ amount, from, to, ...result.value })
      + (result.stale ? '\n\n_Catatan: menggunakan cache terakhir karena provider sedang terganggu._' : ''));
  },
};
