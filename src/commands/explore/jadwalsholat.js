import { exploreProviders, friendlyExploreError, getWibDate, trimWhatsApp } from '../../services/explore-providers.js';

const CITY_TTL = 24 * 60 * 60 * 1000;
const SCHEDULE_TTL = 8 * 60 * 60 * 1000;

function normalizeCity(value) {
  const city = String(value ?? '').trim().replace(/\s+/g, ' ');
  if (city.length < 2 || city.length > 80) throw new Error('Masukkan nama kota. Contoh: .jadwalsholat Jakarta');
  return city;
}

function findCity(data, query) {
  const rows = Array.isArray(data?.data) ? data.data : Array.isArray(data?.kota) ? data.kota : [];
  const wanted = query.toLocaleLowerCase('id-ID');
  return rows.find((row) => String(row?.lokasi ?? row?.nama ?? row?.kota ?? '').toLocaleLowerCase('id-ID') === wanted)
    ?? rows.find((row) => String(row?.lokasi ?? row?.nama ?? row?.kota ?? '').toLocaleLowerCase('id-ID').includes(wanted))
    ?? null;
}

export function normalizeSchedule(data) {
  const root = data?.data ?? data;
  const jadwal = root?.jadwal;
  const firstJadwalValue = jadwal && typeof jadwal === 'object' ? Object.values(jadwal)[0] : null;
  const day = jadwal && typeof jadwal === 'object'
    ? (firstJadwalValue && typeof firstJadwalValue === 'object' ? firstJadwalValue : jadwal)
    : root?.timings ?? root;
  const pick = (...values) => values.map((v) => String(v ?? '').trim()).find(Boolean) || '-';
  const schedule = {
    imsak: pick(day?.imsak, day?.Imsak),
    subuh: pick(day?.subuh, day?.Subuh, day?.fajr, day?.Fajr),
    terbit: pick(day?.terbit, day?.Terbit, day?.sunrise, day?.Sunrise),
    dhuha: pick(day?.dhuha, day?.Dhuha),
    dzuhur: pick(day?.dzuhur, day?.Dzuhur, day?.dhuhr, day?.Dhuhr),
    ashar: pick(day?.ashar, day?.Ashar, day?.asr, day?.Asr),
    maghrib: pick(day?.maghrib, day?.Maghrib),
    isya: pick(day?.isya, day?.Isya, day?.isha, day?.Isha),
  };
  if (schedule.subuh === '-' || schedule.maghrib === '-') throw new Error('Format jadwal sholat dari provider tidak valid.');
  return schedule;
}

export function formatPrayerSchedule(city, date, schedule, stale = false) {
  const labels = [['Imsak','imsak'],['Subuh','subuh'],['Terbit','terbit'],['Dhuha','dhuha'],['Dzuhur','dzuhur'],['Ashar','ashar'],['Maghrib','maghrib'],['Isya','isya']];
  return trimWhatsApp([
    '*Jadwal Sholat — ' + city + '*', 'Tanggal: ' + date + ' (WIB)', '',
    ...labels.map(([label,key]) => label.padEnd(8, ' ') + ': ' + (schedule[key] || '-')),
    '', '_Sumber: MyQuran / Aladhan_' + (stale ? ' · cache terakhir' : ''),
  ].join('\n'), 1400);
}

async function loadMyQuranCity(city) {
  const url = new URL('https://api.myquran.com/v2/sholat/kota/cari/' + encodeURIComponent(city));
  const data = await exploreProviders.requestJson('myquran-city', url);
  const match = findCity(data, city);
  if (!match) throw new Error('Kota tidak ditemukan.');
  const id = String(match.id ?? match.ID ?? match.kode ?? '').trim();
  if (!id) throw new Error('ID kota MyQuran tidak tersedia.');
  return { id, name: String(match.lokasi ?? match.nama ?? city) };
}

async function loadMyQuranSchedule(id, date) {
  const data = await exploreProviders.requestJson('myquran-prayer',
    'https://api.myquran.com/v2/sholat/jadwal/' + encodeURIComponent(id) + '/' + date,
    { validate: (value) => value?.status === true && Boolean(value?.data) });
  return normalizeSchedule(data);
}

async function loadAladhan(city, date) {
  const [year, month, day] = date.split('-');
  const url = new URL('https://api.aladhan.com/v1/timingsByCity/' + day + '-' + month + '-' + year);
  url.search = new URLSearchParams({ city, country: 'Indonesia', method: '20', timezonestring: 'Asia/Jakarta' }).toString();
  const data = await exploreProviders.requestJson('aladhan-prayer', url);
  if (Number(data?.code) !== 200 || !data?.data?.timings) throw new Error('Aladhan tidak memiliki jadwal untuk kota ini.');
  return normalizeSchedule(data.data.timings);
}

export const command = {
  name: 'jadwalsholat',
  description: 'Melihat jadwal sholat harian berdasarkan kota di Indonesia.',
  category: 'explore',
  usage: 'jadwalsholat <kota>',
  examples: ['jadwalsholat Jakarta', 'jadwalsholat Kota Bandung'],
  permission: 'user',
  minArgs: 1,
  maxArgs: null,
  cooldown: 5000,
  async execute(ctx) {
    const city = normalizeCity(ctx.parsed.rawArgs);
    const date = getWibDate();
    let cityInfo = { id: null, name: city };
    try {
      const cityResult = await exploreProviders.cached('myquran-city:' + city.toLowerCase(), CITY_TTL, () => loadMyQuranCity(city));
      cityInfo = cityResult.value;
    } catch {}
    let scheduleResult;
    if (cityInfo.id) {
      try {
        scheduleResult = await exploreProviders.cached('myquran-schedule:' + cityInfo.id + ':' + date, SCHEDULE_TTL, () => loadMyQuranSchedule(cityInfo.id, date));
      } catch {}
    }
    if (!scheduleResult) {
      try {
        scheduleResult = await exploreProviders.cached('aladhan-schedule:' + city.toLowerCase() + ':' + date, SCHEDULE_TTL, () => loadAladhan(city, date));
      } catch (error) {
        if (!cityInfo.id) throw new Error('Kota "' + city + '" tidak ditemukan pada MyQuran maupun Aladhan. Periksa ejaan nama kota.');
        throw new Error(friendlyExploreError(error));
      }
    }
    await ctx.reply(formatPrayerSchedule(cityInfo.name, date, scheduleResult.value, scheduleResult.stale));
  },
};
