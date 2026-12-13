const UNITS = Object.freeze({
  length: { m: 1, km: 1000, cm: 0.01, mm: 0.001, mi: 1609.344, yd: 0.9144, ft: 0.3048, in: 0.0254 },
  mass: { kg: 1, g: 0.001, mg: 0.000001, lb: 0.45359237, oz: 0.028349523125, ton: 1000 },
  volume: { l: 1, ml: 0.001, m3: 1000, gal: 3.785411784, cup: 0.2365882365 },
  speed: { 'm/s': 1, 'km/h': 1 / 3.6, mph: 0.44704, knot: 0.514444 },
  data: { b: 1, kb: 1000, mb: 1e6, gb: 1e9, kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3 },
});

function format(value) {
  if (!Number.isFinite(value)) throw new Error('Hasil konversi tidak valid.');
  return Number(value.toPrecision(10)).toLocaleString('id-ID', { maximumFractionDigits: 8 });
}

function convertTemperature(value, from, to) {
  const minimum = from === 'c' ? -273.15 : from === 'f' ? -459.67 : 0;
  if (!Number.isFinite(value) || value < minimum) {
    throw new Error('Suhu tidak boleh lebih rendah dari nol mutlak (-273,15°C / -459,67°F / 0 K).');
  }
  const celsius = from === 'c' ? value : from === 'f' ? (value - 32) * 5 / 9 : value - 273.15;
  const result = to === 'c' ? celsius : to === 'f' ? celsius * 9 / 5 + 32 : celsius + 273.15;
  return result;
}

export function convertUnit(value, from, to) {
  const source = from.toLowerCase(), target = to.toLowerCase();
  if (['c', 'f', 'k'].includes(source) && ['c', 'f', 'k'].includes(target)) return convertTemperature(value, source, target);
  for (const [category, units] of Object.entries(UNITS)) {
    if (Object.hasOwn(units, source) && Object.hasOwn(units, target)) {
      return { value: value * units[source] / units[target], category };
    }
  }
  throw new Error('Satuan tidak cocok atau tidak didukung. Gunakan km, m, cm, kg, g, l, ml, C, F, K, dan lainnya.');
}

export const command = {
  name: 'konversi',
  description: 'Mengonversi satuan panjang, massa, volume, kecepatan, data, dan suhu.',
  category: 'tools',
  aliases: ['convert'],
  usage: 'konversi <angka> <dari> <ke>',
  examples: ['konversi 10 km m', 'konversi 25 C F', 'konversi 2.5 kg g'],
  permission: 'user',
  minArgs: 3,
  maxArgs: 3,
  cooldown: 1000,
  async execute(ctx) {
    const value = Number(ctx.parsed.args[0].replace(/,/g, '.'));
    if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER) throw new Error('Nilai harus berupa angka yang valid.');
    const from = ctx.parsed.args[1], to = ctx.parsed.args[2];
    const result = convertUnit(value, from, to);
    const output = typeof result === 'number' ? result : result.value;
    await ctx.reply(`*Konversi Satuan*\n${value} ${from} = *${format(output)} ${to}*`);
  },
};
