import { monitoredFetch } from '../../services/providers/http.js';

const WEATHER_CODES = new Map([
  [0, 'Cerah'], [1, 'Cerah berawan'], [2, 'Berawan sebagian'], [3, 'Mendung'],
  [45, 'Berkabut'], [48, 'Kabut tebal'],
  [51, 'Gerimis ringan'], [53, 'Gerimis sedang'], [55, 'Gerimis lebat'],
  [56, 'Gerimis beku ringan'], [57, 'Gerimis beku lebat'],
  [61, 'Hujan ringan'], [63, 'Hujan sedang'], [65, 'Hujan lebat'],
  [66, 'Hujan beku ringan'], [67, 'Hujan beku lebat'],
  [71, 'Salju ringan'], [73, 'Salju sedang'], [75, 'Salju lebat'], [77, 'Butiran salju'],
  [80, 'Hujan lokal ringan'], [81, 'Hujan lokal sedang'], [82, 'Hujan lokal lebat'],
  [85, 'Hujan salju lokal ringan'], [86, 'Hujan salju lokal lebat'],
  [95, 'Badai petir'], [96, 'Badai petir dengan hujan es ringan'], [99, 'Badai petir dengan hujan es lebat'],
]);

async function getJson(url, label) {
  const hostname = new URL(url).hostname;
  const response = await monitoredFetch('open-meteo:' + hostname, fetch, url, {
    headers: { accept: 'application/json', 'user-agent': 'SkyVerse/1.0' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`${label} gagal (HTTP ${response.status}). Coba beberapa saat lagi.`);
  return response.json();
}

export function formatWeatherNumber(value, digits = 0) {
  if (value === null || value === undefined || value === '') return '-';
  const number = Number(value);
  return Number.isFinite(number) ? number.toFixed(digits) : '-';
}

export const command = {
  name: 'weather',
  description: 'Menampilkan cuaca terkini dan prakiraan singkat berdasarkan kota.',
  category: 'tools',
  aliases: ['cuaca'],
  usage: 'cuaca <nama kota>',
  examples: ['cuaca Jakarta', 'weather Bandung'],
  permission: 'user',
  minArgs: 1,
  maxArgs: null,
  cooldown: 5000,
  async execute(ctx) {
    const city = ctx.parsed.args.join(' ').trim();
    if (city.length < 2 || city.length > 100) throw new Error('Nama kota harus 2–100 karakter.');

    const search = new URL('https://geocoding-api.open-meteo.com/v1/search');
    search.search = new URLSearchParams({ name: city, count: '1', language: 'id', format: 'json' }).toString();
    const geo = await getJson(search, 'Pencarian kota');
    const place = geo?.results?.[0];
    if (!place || !Number.isFinite(place.latitude) || !Number.isFinite(place.longitude)) {
      throw new Error(`Kota "${city}" tidak ditemukan. Coba nama kota yang lebih spesifik.`);
    }

    const forecast = new URL('https://api.open-meteo.com/v1/forecast');
    forecast.search = new URLSearchParams({
      latitude: String(place.latitude),
      longitude: String(place.longitude),
      current: 'temperature_2m,relative_humidity_2m,apparent_temperature,is_day,precipitation,weather_code,wind_speed_10m',
      daily: 'temperature_2m_max,temperature_2m_min,precipitation_probability_max',
      forecast_days: '1',
      timezone: 'auto',
    }).toString();
    const data = await getJson(forecast, 'Layanan cuaca');
    const current = data?.current;
    if (!current || !Number.isFinite(Number(current.temperature_2m))) {
      throw new Error('Data cuaca belum tersedia untuk lokasi tersebut.');
    }

    const location = [place.name, place.admin1, place.country].filter(Boolean).join(', ');
    const description = WEATHER_CODES.get(Number(current.weather_code)) ?? 'Kondisi tidak diketahui';
    const daily = data.daily ?? {};
    const lines = [
      '*Cuaca Sekarang*',
      `Lokasi: ${location}`,
      `Kondisi: ${description}`,
      `Suhu: ${formatWeatherNumber(current.temperature_2m, 1)}°C (terasa ${formatWeatherNumber(current.apparent_temperature, 1)}°C)`,
      `Kelembapan: ${formatWeatherNumber(current.relative_humidity_2m)}%`,
      `Angin: ${formatWeatherNumber(current.wind_speed_10m, 1)} km/jam`,
      `Curah hujan saat ini: ${formatWeatherNumber(current.precipitation, 1)} mm`,
      '',
      '*Prakiraan Hari Ini*',
      `Suhu: ${formatWeatherNumber(daily.temperature_2m_min?.[0], 1)}–${formatWeatherNumber(daily.temperature_2m_max?.[0], 1)}°C`,
      `Peluang hujan maksimum: ${formatWeatherNumber(daily.precipitation_probability_max?.[0])}%`,
      '',
      `Waktu data: ${current.time ?? '-'} (${data.timezone ?? 'waktu lokal'})`,
      'Sumber: Open-Meteo',
    ];
    await ctx.reply(lines.join('\n'));
  },
};
