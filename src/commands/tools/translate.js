const MAX_TEXT_LENGTH = 500;

function decodeHtml(value) {
  return String(value)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'");
}

export const command = {
  name: 'translate',
  description: 'Menerjemahkan teks antarbahasa menggunakan layanan terjemahan publik.',
  category: 'tools',
  aliases: ['tr', 'terjemah'],
  usage: 'translate <bahasa_asal> <bahasa_tujuan> <teks>',
  examples: ['tr id en Selamat pagi', 'tr en id Good morning'],
  permission: 'user',
  minArgs: 3,
  maxArgs: null,
  cooldown: 5000,
  async execute(ctx) {
    const [source, target, ...parts] = ctx.parsed.args;
    const text = parts.join(' ').trim();
    if (!/^[a-z]{2,3}$/i.test(source) || !/^[a-z]{2,3}$/i.test(target)) {
      throw new Error('Kode bahasa harus 2–3 huruf, misalnya id, en, ja, atau ko.');
    }
    if (!text) throw new Error('Masukkan teks yang ingin diterjemahkan.');
    if (text.length > MAX_TEXT_LENGTH) throw new Error(`Teks terlalu panjang. Maksimal ${MAX_TEXT_LENGTH} karakter.`);
    if (source.toLowerCase() === target.toLowerCase()) throw new Error('Bahasa asal dan tujuan tidak boleh sama.');

    const url = new URL('https://api.mymemory.translated.net/get');
    url.search = new URLSearchParams({ q: text, langpair: `${source.toLowerCase()}|${target.toLowerCase()}` }).toString();
    const response = await fetch(url, {
      headers: { accept: 'application/json', 'user-agent': 'SkyVerse/1.0' },
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) throw new Error(`Layanan terjemahan gagal (HTTP ${response.status}). Coba lagi nanti.`);
    const data = await response.json();
    if (Number(data?.responseStatus) !== 200 || typeof data?.responseData?.translatedText !== 'string') {
      throw new Error(data?.responseDetails || 'Terjemahan tidak tersedia untuk pasangan bahasa ini.');
    }

    const translated = decodeHtml(data.responseData.translatedText).trim();
    if (!translated) throw new Error('Layanan mengembalikan hasil terjemahan kosong.');
    await ctx.reply([
      '*SkyVerse Translate*',
      `Bahasa: ${source.toLowerCase()} → ${target.toLowerCase()}`,
      '',
      '*Teks asli:*',
      text,
      '',
      '*Terjemahan:*',
      translated,
      '',
      'Sumber: MyMemory (layanan publik; ketersediaan dan kuota dapat berubah).',
    ].join('\n'));
  },
};
