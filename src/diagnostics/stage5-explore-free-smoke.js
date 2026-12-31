import assert from 'node:assert/strict';

const originalFetch = globalThis.fetch;
const mode = { shakeFail: false, prayerFallback: false, cityMissing: false, aladhanFail: false, equranFail: false, lyricsFallback: false, animeFallback: false, posterFail: false };
const requests = [];
const ok = (data, contentType = 'application/json') => new Response(
  contentType.startsWith('application/json') ? JSON.stringify(data) : data,
  { status: 200, headers: { 'content-type': contentType } },
);
const fail = (status = 404) => new Response(JSON.stringify({ error: 'mock failure' }), { status, headers: { 'content-type': 'application/json' } });
const timings = { Imsak: '04:21', Fajr: '04:31', Sunrise: '05:48', Dhuha: '06:20', Dhuhr: '11:47', Asr: '15:12', Maghrib: '17:52', Isha: '19:02' };
const verses = [
  { nomorAyat: 1, teksArab: 'بِسْمِ اللَّهِ', teksLatin: 'Bismillah', teksIndonesia: 'Dengan nama Allah.' },
  { nomorAyat: 2, teksArab: 'الْحَمْدُ لِلَّهِ', teksLatin: 'Alhamdulillah', teksIndonesia: 'Segala puji bagi Allah.' },
  { nomorAyat: 3, teksArab: 'الرَّحْمَٰنِ الرَّحِيمِ', teksLatin: 'Arrahmanirrahim', teksIndonesia: 'Yang Maha Pengasih.' },
  { nomorAyat: 4, teksArab: 'مَالِكِ يَوْمِ الدِّينِ', teksLatin: 'Maliki yaumiddin', teksIndonesia: 'Pemilik hari pembalasan.' },
];
const surahs = Array.from({ length: 114 }, (_, index) => ({
  nomor: index + 1, namaLatin: index === 111 ? 'Al-Ikhlas' : 'Surah ' + (index + 1), jumlahAyat: 4,
}));
globalThis.fetch = async (input, options = {}) => {
  const url = new URL(String(input));
  requests.push({ url: url.toString(), method: options.method ?? 'GET' });
  if (url.hostname === 'data.bmkg.go.id' && url.pathname.endsWith('autogempa.json')) {
    return ok({ Infogempa: { Gempa: { Tanggal: '30 Desember 2026', Jam: '22:00 WIB', Magnitude: '5.2', Kedalaman: '10 km', Coordinates: '-7.1, 110.2', Wilayah: 'Jawa Tengah', Potensi: 'Tidak berpotensi tsunami', Dirasakan: 'II MMI', Shakemap: 'mock.jpg' } } });
  }
  if ((url.hostname === 'cdn.bmkg.go.id' || url.hostname === 'data.bmkg.go.id') && url.pathname.endsWith('mock.jpg')) return mode.shakeFail ? fail() : ok(Buffer.from('image'), 'image/jpeg');
  if (url.hostname === 'api.myquran.com' && url.pathname.includes('/sholat/kota/cari/')) return mode.cityMissing ? ok({ status: true, data: [] }) : ok({ status: true, data: [{ id: '1301', lokasi: 'KOTA JAKARTA' }] });
  if (url.hostname === 'api.myquran.com' && url.pathname.includes('/sholat/jadwal/')) return mode.prayerFallback ? fail() : ok({ status: true, data: { jadwal: { '2026-12-30': { imsak: '04:21', subuh: '04:31', terbit: '05:48', dhuha: '06:20', dzuhur: '11:47', ashar: '15:12', maghrib: '17:52', isya: '19:02' } } } });
  if (url.hostname === 'api.aladhan.com') return mode.aladhanFail ? fail() : ok({ code: 200, data: { timings } });
  if (url.hostname === 'equran.id' && url.pathname === '/api/v2/surat') return ok({ code: 200, data: surahs });
  if (url.hostname === 'equran.id' && url.pathname.startsWith('/api/v2/surat/')) {
    if (mode.equranFail) return fail();
    const number = Number(url.pathname.split('/').pop());
    return ok({ code: 200, data: { nomor: number, namaLatin: number === 112 ? 'Al-Ikhlas' : 'Al-Fatihah', jumlahAyat: 4, ayat: verses } });
  }
  if (url.hostname === 'api.alquran.cloud') {
    const number = Number(url.pathname.split('/')[3]);
    return ok({ code: 200, data: [
      { number, englishName: 'Al-Fatihah', numberOfAyahs: 1, edition: { identifier: 'quran-uthmani' }, ayahs: [{ numberInSurah: 1, text: 'بِسْمِ اللَّهِ' }] },
      { number, englishName: 'Al-Fatihah', numberOfAyahs: 1, edition: { identifier: 'id.indonesian' }, ayahs: [{ numberInSurah: 1, text: 'Dengan nama Allah.' }] },
      { number, englishName: 'Al-Fatihah', numberOfAyahs: 1, edition: { identifier: 'en.transliteration' }, ayahs: [{ numberInSurah: 1, text: 'Bismillah' }] },
    ] });
  }
  if (url.hostname === 'lrclib.net') return mode.lyricsFallback ? fail() : ok([{
    trackName: 'Yellow', artistName: 'Coldplay', albumName: 'Parachutes', duration: 266,
    plainLyrics: 'Look at the stars look how they shine for you tonight.',
    syncedLyrics: '[00:01.00]timestamp cleaned [00:02.00]second line',
  }]);
  if (url.hostname === 'api.lyrics.ovh') return ok({ lyrics: 'This is a fallback lyric with several words for a short excerpt.' });
  if (url.hostname === 'api.frankfurter.dev') return ok({ base: 'USD', date: '2026-12-29', rates: { IDR: 16000 } });
  if (url.hostname === 'api.jikan.moe') {
    if (mode.animeFallback) return fail();
    return ok({ data: [{ title: 'Mock Anime', title_english: 'Mock Anime English', type: 'TV', episodes: 12, status: 'Finished Airing', score: 8.5, genres: [{ name: 'Drama' }], synopsis: 'A short mock synopsis.', images: { webp: { large_image_url: 'https://images.example/poster.jpg' } } }] });
  }
  if (url.hostname === 'graphql.anilist.co') return ok({ data: { Page: { media: [{
    title: { romaji: 'Fallback Anime', english: 'Fallback Anime English' }, format: 'TV', episodes: 24, status: 'FINISHED', averageScore: 84,
    genres: ['Action'], description: '<b>HTML</b> synopsis &amp; clean.', coverImage: { large: 'https://images.example/poster.jpg' },
  }] } } });
  if (url.hostname === 'images.example') return mode.posterFail ? fail() : ok(Buffer.from('poster'), 'image/jpeg');
  if (url.hostname === 'generativelanguage.googleapis.com') return ok({ candidates: [{ content: { parts: [{ text: 'Makna AI: definisi ringkas untuk kata yang diminta.' }] } }] });
  return fail();
};

try {
  const { createExploreProviders, exploreProviders, friendlyExploreError, trimWhatsApp } = await import('../services/explore-providers.js');
  const { command: gempa, parseBmkgEarthquake, formatEarthquake } = await import('../commands/explore/gempa.js');
  const { command: prayer, formatPrayerSchedule, normalizeSchedule } = await import('../commands/explore/jadwalsholat.js');
  const { command: quran, parseQuranQuery, formatQuranSurah } = await import('../commands/explore/quran.js');
  const { command: lyrics, getLyricsExcerpt, parseLyricsQuery, formatLyricsResult } = await import('../commands/explore/lirik.js');
  const { command: kurs, parseCurrencyArgs, formatCurrencyConversion } = await import('../commands/explore/kurs.js');
  const { command: anime, normalizeAnimeResult, cleanSynopsis } = await import('../commands/explore/anime.js');
  const { command: kbbi, normalizeKBBIWord, lookupKBBI } = await import('../commands/explore/kbbi.js');
  const { createCommandRegistry } = await import('../commands/registry.js');

  let now = 1000;
  let loads = 0;
  const fakeClient = { requestJson: async () => ({}), requestBuffer: async () => ({ data: Buffer.from('x'), contentType: 'image/jpeg' }), getStatus: () => [] };
  const cache = createExploreProviders({ client: fakeClient, now: () => now, maxEntries: 2 });
  assert.equal((await cache.cached('a', 100, async () => { loads++; return 'A'; })).cache, 'miss');
  assert.equal((await cache.cached('a', 100, async () => { loads++; return 'B'; })).cache, 'hit');
  assert.equal(loads, 1);
  await cache.cached('b', 100, async () => 2);
  await cache.cached('c', 100, async () => 3);
  assert.equal(cache.getStats().cacheEntries, 2, 'maxEntries must evict oldest cache entry.');
  now += 101;
  assert.equal((await cache.cached('c', 100, async () => { throw new Error('offline'); })).stale, true);
  assert.match(friendlyExploreError({ status: 429 }), /terlalu banyak permintaan/);
  assert.match(friendlyExploreError({ name: 'TimeoutError' }), /terlalu lama/);
  assert.match(friendlyExploreError(new Error('offline')), /gangguan jaringan/);
  for (const failure of [Object.assign(new Error('rate limited'), { status: 429 }), Object.assign(new Error('timed out'), { name: 'TimeoutError' }), new Error('offline')]) {
    const failingProvider = createExploreProviders({ client: { requestJson: async () => { throw failure; }, requestBuffer: async () => { throw failure; }, getStatus: () => [] } });
    await assert.rejects(() => failingProvider.cached('failure', 100, () => failingProvider.requestJson('mock', 'https://mock.invalid')), (error) => Boolean(friendlyExploreError(error)));
  }
  assert.equal(trimWhatsApp('x'.repeat(100), 20).length, 20);

  const replies = [];
  const media = [];
  const ctx = (rawArgs, config = {}) => ({
    parsed: { rawArgs, args: String(rawArgs ?? '').trim().split(/\s+/).filter(Boolean) },
    config: { prefix: '.', ...config }, chatId: 'stage5-smoke@g.us',
    message: { key: { remoteJid: 'stage5-smoke@g.us' } },
    reply: async (value) => { replies.push(String(value)); return { key: { id: 'reply' } }; },
    media: { send: async (buffer, type, options) => { media.push({ buffer, type, options }); return { key: { id: 'media' } }; } },
  });

  const quake = parseBmkgEarthquake({ Infogempa: { Gempa: { Magnitude: '5.2', Wilayah: 'Jawa Tengah', Tanggal: '30 Desember', Jam: '22:00', Kedalaman: '10 km', Potensi: 'Aman', Dirasakan: 'II MMI' } } });
  assert.equal(quake.magnitude, '5.2');
  assert.equal(parseBmkgEarthquake({ Infogempa: { gempa: { Magnitude: '4.6', Wilayah: 'Situbondo' } } }).magnitude, '4.6');
  assert.match(formatEarthquake(quake), /Jawa Tengah/);
  await gempa.execute(ctx(''));
  assert.equal(media.length, 1);
  mode.shakeFail = true;
  await gempa.execute(ctx(''));
  assert.match(replies.at(-1), /Gempa Terkini BMKG/);

  assert.match(formatPrayerSchedule('Jakarta', '2026-12-30', { imsak:'04:21', subuh:'04:31', terbit:'05:48', dhuha:'06:20', dzuhur:'11:47', ashar:'15:12', maghrib:'17:52', isya:'19:02' }), /Dhuha/);
  assert.equal(normalizeSchedule({ data: { jadwal: { tanggal: '30 Desember', imsak: '04:21', subuh: '04:31', maghrib: '17:52' } } }).subuh, '04:31');
  await prayer.execute(ctx('Jakarta'));
  assert.match(replies.at(-1), /Jadwal Sholat/);
  mode.prayerFallback = true;
  exploreProviders.clearCache();
  await prayer.execute(ctx('Jakarta'));
  assert.match(replies.at(-1), /Jadwal Sholat/);
  mode.cityMissing = true;
  mode.aladhanFail = true;
  exploreProviders.clearCache();
  await assert.rejects(() => prayer.execute(ctx('Kota Tidak Ada')), /tidak ditemukan|gangguan/);

  assert.deepEqual(parseQuranQuery('1:1'), { type:'verse', number:1, verse:1 });
  assert.equal(parseQuranQuery('112').number, 112);
  assert.equal(parseQuranQuery('acak', () => 0).number, 1);
  assert.throws(() => parseQuranQuery('999'), /1–114/);
  assert.equal(parseQuranQuery('1:999').verse, 999);
  assert.throws(() => formatQuranSurah({ name:'Mock', number:1, total:1, verses }, 999), /tidak tersedia/);
  await quran.execute(ctx('1:1'));
  assert.match(replies.at(-1), /بِسْمِ اللَّهِ/);
  await assert.rejects(() => quran.execute(ctx('1:999')), /tidak tersedia/);
  await quran.execute(ctx('112'));
  assert.match(replies.at(-1), /Al-Ikhlas/);
  await quran.execute(ctx('al-ikhlas'));
  assert.match(replies.at(-1), /Al-Ikhlas/);
  await quran.execute(ctx('acak'));
  assert.match(replies.at(-1), /Ayat/);
  mode.equranFail = true;
  exploreProviders.clearCache();
  await quran.execute(ctx('1:1'));
  assert.match(replies.at(-1), /Dengan nama Allah/);

  assert.equal(getLyricsExcerpt({ plainLyrics:'one two three four five six seven eight nine ten eleven' }), 'one two three four five six seven eight nine ten');
  assert.equal(getLyricsExcerpt({ syncedLyrics:'[00:01.20]hello [01:02.30]world' }), 'hello world');
  assert.match(formatLyricsResult({ title:'Yellow', artist:'Coldplay', album:'-', duration:'-', excerpt:'one two', source:'LRCLIB' }), /Cuplikan singkat/);
  assert.deepEqual(parseLyricsQuery('Coldplay - Yellow').artist, 'Coldplay');
  await lyrics.execute(ctx('Coldplay - Yellow'));
  assert.match(replies.at(-1), /Coldplay/);
  mode.lyricsFallback = true;
  exploreProviders.clearCache();
  await lyrics.execute(ctx('Coldplay - Yellow (Live)'));
  assert.match(replies.at(-1), /Lyrics.ovh/);

  assert.throws(() => parseCurrencyArgs('0 USD IDR'), /positif/);
  assert.throws(() => parseCurrencyArgs('USD! IDR'), /3 huruf/);
  assert.deepEqual(parseCurrencyArgs('USD IDR'), { amount:1, from:'USD', to:'IDR' });
  assert.match(formatCurrencyConversion({ amount:2, from:'USD', to:'IDR', rate:16000, date:'2026-12-29' }), /32.000/);
  await kurs.execute(ctx('2 USD IDR'));
  assert.match(replies.at(-1), /IDR/);

  assert.equal(normalizeAnimeResult({ data:[{ title:'Title', score:8, synopsis:'A story', genres:[{name:'Drama'}] }] }).score, 8);
  assert.equal(cleanSynopsis('<b>Hello</b> &amp; world'), 'Hello & world');
  await anime.execute(ctx('Mock Anime'));
  assert.equal(media.length, 2);
  mode.animeFallback = true;
  mode.posterFail = true;
  await anime.execute(ctx('Fallback Anime'));
  assert.match(replies.at(-1), /Fallback Anime/);
  assert.equal(normalizeAnimeResult({ data:{ Page:{ media:[{ title:{romaji:'Fallback'}, description:'<i>Hi</i>' }] } } }, 'anilist').synopsis, 'Hi');

  assert.throws(() => normalizeKBBIWord(''), /Contoh/);
  assert.equal(normalizeKBBIWord(' AIR '), 'air');
  assert.match((await lookupKBBI('air')).definition, /cairan/);
  assert.match((await lookupKBBI('astronomi', { config:{ geminiApiKey:'mock', geminiModel:'mock-model' } })).source, /Gemini AI/);
  await assert.rejects(() => lookupKBBI('astronomi', { config:{} }), /Gemini tidak dikonfigurasi/);
  await kbbi.execute(ctx('air'));
  assert.match(replies.at(-1), /Kamus ringkas lokal/);
  await kbbi.execute(ctx('astronomi', { geminiApiKey:'mock', geminiModel:'mock-model' }));
  assert.match(replies.at(-1), /Gemini AI/);

  const registry = await createCommandRegistry();
  const explore = registry.all({ includeHidden:false }).filter((item) => item.category === 'explore');
  assert.deepEqual(explore.map((item) => item.name), ['anime','film','gempa','github','jadwalsholat','kbbi','kurs','lirik','npm','quran','wiki']);
  assert.equal(registry.all({ includeHidden:false }).length, 162);
  assert.equal(new Set(registry.all({ includeHidden:false }).map((item) => item.name)).size, 162);
  assert.ok(requests.length > 0);
  console.log('Stage 5 Explore smoke passed: cache hit/miss/eviction/stale, mocked provider errors, 9 Explore commands, and 162-command registry.');
} finally {
  globalThis.fetch = originalFetch;
}
