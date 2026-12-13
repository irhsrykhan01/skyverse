const COMMON_ZONES = Object.freeze({
  wib: 'Asia/Jakarta',
  wita: 'Asia/Makassar',
  wit: 'Asia/Jayapura',
  jakarta: 'Asia/Jakarta',
  singapore: 'Asia/Singapore',
  tokyo: 'Asia/Tokyo',
  london: 'Europe/London',
  'new-york': 'America/New_York',
  'los-angeles': 'America/Los_Angeles',
  dubai: 'Asia/Dubai',
  sydney: 'Australia/Sydney',
});

export function resolveTimeZone(input = 'WIB') {
  const key = String(input).trim().toLowerCase();
  const zone = COMMON_ZONES[key] ?? String(input).trim();
  try {
    new Intl.DateTimeFormat('id-ID', { timeZone: zone }).format(new Date());
    return zone;
  } catch {
    throw new Error('Zona waktu tidak valid. Gunakan WIB, WITA, WIT, atau zona IANA seperti Asia/Tokyo.');
  }
}

export function formatZonedTime(date, timeZone) {
  const formatter = new Intl.DateTimeFormat('id-ID', {
    timeZone,
    weekday: 'long',
    day: '2-digit',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    timeZoneName: 'short',
  });
  return formatter.format(date);
}

export const command = {
  name: 'time',
  description: 'Menampilkan tanggal dan waktu pada zona waktu pilihan.',
  category: 'tools',
  aliases: ['waktu', 'jam'],
  usage: 'waktu [WIB|WITA|WIT|Area/City]',
  examples: ['waktu', 'waktu WITA', 'waktu Asia/Tokyo'],
  permission: 'user',
  minArgs: 0,
  maxArgs: 1,
  cooldown: 1000,
  async execute(ctx) {
    const zone = resolveTimeZone(ctx.parsed.args[0] ?? 'WIB');
    const now = new Date();
    await ctx.reply([
      '*Waktu Dunia*',
      `Zona: ${zone}`,
      `Tanggal & waktu: ${formatZonedTime(now, zone)}`,
      `ISO: ${now.toISOString()}`,
    ].join('\n'));
  },
};
