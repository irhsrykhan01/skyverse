import { exploreProviders, trimWhatsApp } from '../../services/explore-providers.js';

const SURAH_TTL = 24 * 60 * 60 * 1000;
const SURAH_LIST_TTL = 24 * 60 * 60 * 1000;
const MAX_VERSES = 5;
const normalizeName = (value) => String(value ?? '').toLocaleLowerCase('id-ID').replace(/[-_]/g, ' ').replace(/\s+/g, ' ').trim();

function normalizeSurahList(payload) {
  const rows = Array.isArray(payload?.data) ? payload.data : Array.isArray(payload) ? payload : [];
  return rows.map((row) => ({
    number: Number(row?.nomor ?? row?.number ?? row?.numberOfSurah),
    name: String(row?.namaLatin ?? row?.nama_latin ?? row?.englishName ?? row?.name ?? ''),
    verses: Number(row?.jumlahAyat ?? row?.jumlah_ayat ?? row?.numberOfAyahs ?? 0),
  })).filter((row) => Number.isInteger(row.number) && row.number >= 1 && row.number <= 114 && row.name);
}

function normalizeEquranSurah(payload) {
  const row = payload?.data ?? payload;
  const verses = Array.isArray(row?.ayat) ? row.ayat.map((verse) => ({
    number: Number(verse?.nomorAyat ?? verse?.nomor ?? verse?.numberInSurah),
    arabic: String(verse?.teksArab ?? verse?.ar ?? verse?.text ?? ''),
    latin: String(verse?.teksLatin ?? verse?.tr ?? verse?.transliteration ?? ''),
    translation: String(verse?.teksIndonesia ?? verse?.idn ?? verse?.translation ?? ''),
  })) : [];
  return {
    number: Number(row?.nomor ?? row?.number),
    name: String(row?.namaLatin ?? row?.nama_latin ?? row?.englishName ?? row?.name ?? 'Surah'),
    total: Number(row?.jumlahAyat ?? row?.jumlah_ayat ?? row?.numberOfAyahs ?? verses.length),
    verses,
  };
}

function normalizeCloudSurah(payload) {
  const rows = Array.isArray(payload?.data) ? payload.data : [];
  const info = rows.find((item) => item?.number) ?? {};
  const arabic = rows.find((item) => item?.edition?.identifier === 'quran-uthmani')?.ayahs ?? [];
  const translation = rows.find((item) => item?.edition?.identifier === 'id.indonesian')?.ayahs ?? [];
  const latin = rows.find((item) => String(item?.edition?.identifier ?? '').includes('transliteration'))?.ayahs ?? [];
  const verses = arabic.map((verse, index) => ({
    number: Number(verse?.numberInSurah), arabic: String(verse?.text ?? ''),
    latin: String(latin[index]?.text ?? ''), translation: String(translation[index]?.text ?? ''),
  }));
  return { number: Number(info.number), name: String(info.englishName ?? info.name ?? 'Surah'), total: Number(info.numberOfAyahs ?? verses.length), verses };
}

async function loadSurahList() {
  try {
    const data = await exploreProviders.requestJson('equran-list', 'https://equran.id/api/v2/surat');
    const list = normalizeSurahList(data);
    if (list.length >= 114) return list;
    throw new Error('Daftar surah EQuran tidak lengkap.');
  } catch {
    const data = await exploreProviders.requestJson('alquran-cloud-list', 'https://api.alquran.cloud/v1/surah');
    const list = normalizeSurahList(data);
    if (!list.length) throw new Error('Daftar surah tidak tersedia.');
    return list;
  }
}

async function loadSurah(number) {
  try {
    const data = await exploreProviders.requestJson('equran-surah', 'https://equran.id/api/v2/surat/' + number, {
      validate: (value) => Boolean(value?.data?.ayat || value?.ayat),
    });
    const surah = normalizeEquranSurah(data);
    if (!surah.verses.length) throw new Error('Surah EQuran kosong.');
    return surah;
  } catch {
    const data = await exploreProviders.requestJson('alquran-cloud-surah',
      'https://api.alquran.cloud/v1/surah/' + number + '/editions/quran-uthmani,id.indonesian,en.transliteration');
    const surah = normalizeCloudSurah(data);
    if (!surah.verses.length) throw new Error('Surah fallback kosong.');
    return surah;
  }
}

export function parseQuranQuery(rawArgs, random = Math.random) {
  const query = String(rawArgs ?? '').trim();
  if (!query) throw new Error('Contoh: .quran 1:1, .quran 112, .quran al-ikhlas, atau .quran acak');
  if (/^acak$/i.test(query)) return { type: 'random', number: 1 + Math.floor(random() * 114) };
  const match = query.match(/^(\d{1,3})(?::(\d{1,3}))?$/);
  if (match) {
    const number = Number(match[1]);
    const verse = match[2] ? Number(match[2]) : null;
    if (number < 1 || number > 114) throw new Error('Nomor surah harus berada pada rentang 1–114.');
    if (verse !== null && verse < 1) throw new Error('Nomor ayat minimal 1.');
    return { type: verse ? 'verse' : 'surah', number, verse };
  }
  return { type: 'name', name: normalizeName(query) };
}

export function formatQuranSurah(surah, requestedVerse = null, stale = false) {
  if (requestedVerse !== null && requestedVerse > surah.total) throw new Error('Ayat ' + requestedVerse + ' tidak tersedia. Surah ini memiliki ' + surah.total + ' ayat.');
  const verses = requestedVerse === null ? surah.verses.slice(0, MAX_VERSES) : surah.verses.filter((verse) => verse.number === requestedVerse);
  if (!verses.length) throw new Error('Ayat yang diminta tidak ditemukan.');
  const lines = ['*QS. ' + surah.name + ' (' + surah.number + ')*', ''];
  for (const verse of verses) {
    lines.push('*Ayat ' + verse.number + '*');
    lines.push(verse.arabic || '-');
    if (verse.latin) lines.push('_' + verse.latin + '_');
    if (verse.translation) lines.push(verse.translation);
    lines.push('');
  }
  if (requestedVerse === null && surah.total > MAX_VERSES) lines.push('_Ditampilkan ' + MAX_VERSES + ' dari ' + surah.total + ' ayat. Gunakan .quran ' + surah.number + ':ayat untuk ayat tertentu._');
  if (stale) lines.push('_Menggunakan cache terakhir karena provider sedang terganggu._');
  return trimWhatsApp(lines.join('\n'), 3000);
}

export const command = {
  name: 'quran',
  description: 'Membaca ayat atau surah Al-Quran beserta terjemahan Indonesia.',
  category: 'explore',
  usage: 'quran <surah:ayat | nomor surah | nama surah | acak>',
  examples: ['quran 1:1', 'quran 112', 'quran al-ikhlas', 'quran acak'],
  permission: 'user',
  minArgs: 1,
  maxArgs: null,
  cooldown: 5000,
  async execute(ctx) {
    const query = parseQuranQuery(ctx.parsed.rawArgs);
    let number = query.number;
    if (query.type === 'name') {
      const listResult = await exploreProviders.cached('equran:surah-list', SURAH_LIST_TTL, loadSurahList);
      const found = listResult.value.find((row) => normalizeName(row.name) === query.name)
        ?? listResult.value.find((row) => normalizeName(row.name).includes(query.name));
      if (!found) throw new Error('Nama surah tidak ditemukan. Coba nomor surah, misalnya .quran 112.');
      number = found.number;
    }
    const cached = await exploreProviders.cached('quran:surah:' + number, SURAH_TTL, () => loadSurah(number));
    let verse = query.verse ?? null;
    if (query.type === 'random') {
      const total = cached.value.total || cached.value.verses.length;
      if (!total) throw new Error('Data surah belum memiliki daftar ayat.');
      verse = 1 + Math.floor(Math.random() * total);
    }
    if (verse !== null && verse > cached.value.total) throw new Error('Ayat ' + verse + ' tidak tersedia. Surah ini memiliki ' + cached.value.total + ' ayat.');
    await ctx.reply(formatQuranSurah(cached.value, verse, cached.stale));
  },
};
