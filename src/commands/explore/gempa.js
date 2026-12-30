import { exploreProviders, friendlyExploreError, sendExploreImage, trimWhatsApp } from '../../services/explore-providers.js';

const BMKG_URL = 'https://data.bmkg.go.id/DataMKG/TEWS/autogempa.json';
const CACHE_TTL = 3 * 60 * 1000;

export function parseBmkgEarthquake(payload) {
  const gempa = payload?.Infogempa?.gempa ?? payload?.Infogempa?.Gempa
    ?? payload?.infogempa?.gempa ?? payload?.gempa ?? payload?.Gempa ?? {};
  const pick = (...values) => values.map((value) => String(value ?? '').trim()).find(Boolean) || '-';
  return {
    date: pick(gempa.Tanggal, gempa.tanggal),
    time: pick(gempa.Jam, gempa.jam),
    magnitude: pick(gempa.Magnitude, gempa.Magnitudo, gempa.magnitude),
    depth: pick(gempa.Kedalaman, gempa.kedalaman),
    coordinates: pick(gempa.Coordinates, gempa.coordinates, gempa.point?.coordinates),
    latitude: pick(gempa.Lintang, gempa.lintang),
    longitude: pick(gempa.Bujur, gempa.bujur),
    region: pick(gempa.Wilayah, gempa.wilayah),
    tsunami: pick(gempa.Potensi, gempa.potensi),
    felt: pick(gempa.Dirasakan, gempa.dirasakan),
    shakemap: pick(gempa.Shakemap, gempa.shakemap),
  };
}

export function formatEarthquake(data, stale = false) {
  return trimWhatsApp([
    '*SkyVerse — Gempa Terkini BMKG*',
    'Waktu: ' + data.date + ' ' + data.time,
    'Magnitudo: ' + data.magnitude,
    'Kedalaman: ' + data.depth,
    'Koordinat: ' + (data.coordinates !== '-' ? data.coordinates : data.latitude + ', ' + data.longitude),
    'Wilayah: ' + data.region,
    'Potensi tsunami: ' + data.tsunami,
    'Dirasakan: ' + data.felt,
    '',
    '_Sumber: BMKG_' + (stale ? ' · cache terakhir (data mungkin tidak terbaru)' : ''),
  ].join('\n'), 1800);
}

export const command = {
  name: 'gempa',
  description: 'Melihat informasi gempa bumi terbaru dari BMKG.',
  category: 'explore',
  usage: 'gempa',
  examples: ['gempa'],
  permission: 'user',
  minArgs: 0,
  maxArgs: 0,
  cooldown: 10000,
  async execute(ctx) {
    if (String(ctx.parsed.rawArgs ?? '').trim()) throw new Error('Contoh penggunaan: ' + ctx.config.prefix + 'gempa');
    let result;
    try {
      result = await exploreProviders.cached('bmkg:autogempa', CACHE_TTL, () =>
        exploreProviders.requestJson('bmkg-earthquake', BMKG_URL, {
          headers: { accept: 'application/json' },
          redirect: 'follow',
          validate: (value) => Boolean(value?.Infogempa?.gempa || value?.Infogempa?.Gempa || value?.infogempa?.gempa || value?.gempa || value?.Gempa),
        }),
      );
    } catch (error) {
      throw new Error(friendlyExploreError(error));
    }
    const data = parseBmkgEarthquake(result.value);
    const caption = formatEarthquake(data, result.stale);
    if (data.shakemap !== '-') {
      const candidates = [];
      for (const base of ['https://cdn.bmkg.go.id/', 'https://data.bmkg.go.id/DataMKG/TEWS/']) {
        try { candidates.push(new URL(data.shakemap, base)); } catch {}
      }
      for (const imageUrl of candidates) {
        try {
          const allowed = imageUrl.origin === 'https://cdn.bmkg.go.id' || imageUrl.origin === 'https://data.bmkg.go.id';
          if (!allowed || !/\.(?:jpe?g|png|webp)$/i.test(imageUrl.pathname)) continue;
          const image = await exploreProviders.requestBuffer('bmkg-shakemap', imageUrl, {
            expectedContentType: 'image/', maxBytes: 2 * 1024 * 1024,
          });
          if (await sendExploreImage(ctx, image.data, image.contentType, caption)) return;
        } catch {}
      }
    }
    await ctx.reply(caption);
  },
};
