import { exploreProviders, friendlyExploreError, sendExploreImage, trimWhatsApp } from '../../services/explore-providers.js';

const CACHE_TTL = 6 * 60 * 60 * 1000;
const TMDB_API = 'https://api.themoviedb.org/3/search/movie';

export function formatFilm(movie) {
  const year = String(movie.release_date ?? '').slice(0, 4) || '-';
  const synopsis = String(movie.overview ?? '').trim();
  const shortSynopsis = synopsis.length > 550 ? synopsis.slice(0, 547).trimEnd() + '...' : synopsis || '-';
  return trimWhatsApp([
    '*SkyVerse — Film Explorer*',
    'Judul: *' + (movie.title || '-') + '*',
    movie.original_title && movie.original_title !== movie.title ? 'Judul asli: ' + movie.original_title : null,
    'Tahun rilis: ' + year,
    'Rating: ' + (Number.isFinite(Number(movie.vote_average)) ? Number(movie.vote_average).toFixed(1) + '/10' : '-'),
    'Jumlah vote: ' + (movie.vote_count ?? 0),
    'Sinopsis: ' + shortSynopsis,
    '',
    '_Data by TMDB_',
  ].filter(Boolean).join('\n'), 1900);
}

function authOptions() {
  const apiKey = String(process.env.TMDB_API_KEY ?? '').trim();
  const accessToken = String(process.env.TMDB_READ_ACCESS_TOKEN ?? '').trim();
  if (!apiKey && !accessToken) return null;
  const url = new URL(TMDB_API);
  url.search = new URLSearchParams({ language: 'id-ID', include_adult: 'false', ...(apiKey ? { api_key: apiKey } : {}) }).toString();
  return {
    url,
    headers: {
      accept: 'application/json',
      ...(accessToken ? { authorization: 'Bearer ' + accessToken } : {}),
    },
  };
}

export const command = {
  name: 'film',
  description: 'Mencari informasi film dari TMDB.',
  category: 'explore',
  usage: 'film <judul>',
  examples: ['film Interstellar', 'film Laskar Pelangi'],
  permission: 'user',
  minArgs: 1,
  maxArgs: null,
  cooldown: 7000,
  async execute(ctx) {
    const query = String(ctx.parsed.rawArgs ?? '').trim().replace(/\s+/g, ' ');
    if (!query || query.length > 100) throw new Error('Masukkan judul film 1–100 karakter. Contoh: .film Interstellar');
    const auth = authOptions();
    if (!auth) {
      await ctx.reply('Fitur .film menunggu TMDB_API_KEY dikonfigurasi pada environment bot (TMDB_READ_ACCESS_TOKEN juga didukung).');
      return;
    }
    let result;
    try {
      result = await exploreProviders.cached('tmdb:movie:' + query.toLowerCase(), CACHE_TTL, async () => {
        const url = new URL(auth.url);
        url.searchParams.set('query', query);
        const payload = await exploreProviders.requestJson('tmdb-search', url, {
          headers: auth.headers,
          validate: (value) => Array.isArray(value?.results),
        });
        const movie = payload.results.find((item) => item && !item.adult);
        if (!movie) throw new Error('Film tidak ditemukan.');
        if (String(movie.overview ?? '').trim()) return movie;

        const englishUrl = new URL(auth.url);
        englishUrl.searchParams.set('language', 'en-US');
        englishUrl.searchParams.set('query', query);
        try {
          const englishPayload = await exploreProviders.requestJson('tmdb-search-en', englishUrl, {
            headers: auth.headers,
            validate: (value) => Array.isArray(value?.results),
          });
          const englishMovie = englishPayload.results.find((item) =>
            item && !item.adult && (movie.id == null || item.id === movie.id),
          ) ?? englishPayload.results.find((item) => item && !item.adult);
          return { ...movie, overview: String(englishMovie?.overview ?? '').trim() || '-' };
        } catch (error) {
          console.warn('[SkyVerse .film] English synopsis fallback unavailable:', error?.message ?? error);
          return { ...movie, overview: '-' };
        }
      });
    } catch (error) {
      if (Number(error?.status) === 401) throw new Error('TMDB_API_KEY atau TMDB_READ_ACCESS_TOKEN tidak valid. Periksa konfigurasi environment.');
      if (/Film tidak ditemukan/.test(String(error?.message))) throw error;
      throw new Error(friendlyExploreError(error));
    }

    const movie = result.value;
    const caption = formatFilm(movie);
    if (movie.poster_path && /^\/[A-Za-z0-9_./-]+$/.test(movie.poster_path)) {
      try {
        const image = await exploreProviders.requestBuffer('tmdb-poster', 'https://image.tmdb.org/t/p/w500' + movie.poster_path, {
          expectedContentType: 'image/', maxBytes: 2 * 1024 * 1024,
        });
        if (await sendExploreImage(ctx, image.data, image.contentType, caption)) return;
      } catch (error) {
        console.warn('[SkyVerse .film] Poster unavailable; using text response:', error?.message ?? error);
      }
    }
    await ctx.reply(caption);
  },
};
