import { exploreProviders, friendlyExploreError, sendExploreImage, trimWhatsApp } from '../../services/explore-providers.js';

const CACHE_TTL = 6 * 60 * 60 * 1000;
const ANILIST_QUERY = 'query ($search: String!) { Page(perPage: 1) { media(search: $search, type: ANIME) { title { romaji english } format episodes status averageScore genres description(asHtml: false) coverImage { large } } } }';

export function cleanSynopsis(value, limit = 550) {
  const text = String(value ?? '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&#39;|&apos;/gi, "'").replace(/&quot;/gi, '"')
    .replace(/\s+/g, ' ').trim();
  return text.length > limit ? text.slice(0, limit - 3).trimEnd() + '...' : text || 'Sinopsis tidak tersedia.';
}

export function normalizeAnimeResult(payload, source = 'jikan') {
  const item = source === 'anilist'
    ? payload?.data?.Page?.media?.[0]
    : payload?.data?.[0];
  if (!item) throw new Error('Anime tidak ditemukan.');
  if (source === 'anilist') {
    return {
      title: String(item?.title?.romaji ?? item?.title?.english ?? 'Tanpa judul'),
      english: String(item?.title?.english ?? ''),
      type: String(item?.format ?? '-'),
      episodes: item?.episodes ?? '-',
      status: String(item?.status ?? '-'),
      score: item?.averageScore ? Number(item.averageScore) / 10 : null,
      genres: Array.isArray(item?.genres) ? item.genres : [],
      synopsis: cleanSynopsis(item?.description),
      image: String(item?.coverImage?.large ?? ''),
    };
  }
  return {
    title: String(item?.title ?? item?.title_japanese ?? 'Tanpa judul'),
    english: String(item?.title_english ?? ''),
    type: String(item?.type ?? '-'),
    episodes: item?.episodes ?? '-',
    status: String(item?.status ?? '-'),
    score: Number.isFinite(Number(item?.score)) ? Number(item.score) : null,
    genres: Array.isArray(item?.genres) ? item.genres.map((genre) => genre?.name).filter(Boolean) : [],
    synopsis: cleanSynopsis(item?.synopsis),
    image: String(item?.images?.webp?.large_image_url ?? item?.images?.jpg?.large_image_url ?? ''),
  };
}

async function loadJikan(query) {
  const url = new URL('https://api.jikan.moe/v4/anime');
  url.search = new URLSearchParams({ q: query, limit: '1' }).toString();
  return normalizeAnimeResult(await exploreProviders.requestJson('jikan-anime', url), 'jikan');
}

async function loadAniList(query) {
  const data = await exploreProviders.requestJson('anilist-anime', 'https://graphql.anilist.co', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ query: ANILIST_QUERY, variables: { search: query } }),
    validate: (value) => !value?.errors?.length && Boolean(value?.data?.Page?.media),
  });
  return normalizeAnimeResult(data, 'anilist');
}

export function formatAnime(anime, stale = false) {
  return trimWhatsApp([
    '*SkyVerse Anime Explorer*',
    'Judul: *' + anime.title + '*',
    anime.english && anime.english !== anime.title ? 'English: ' + anime.english : null,
    'Tipe: ' + anime.type,
    'Episode: ' + anime.episodes,
    'Status: ' + anime.status,
    'Skor: ' + (anime.score === null ? '-' : anime.score + '/10'),
    'Genre: ' + (anime.genres.length ? anime.genres.join(', ') : '-'),
    '',
    'Sinopsis: ' + anime.synopsis,
    '',
    '_Sumber: Jikan / AniList_' + (stale ? ' · cache terakhir' : ''),
  ].filter((line) => line !== null).join('\n'), 1800);
}

export const command = {
  name: 'anime',
  description: 'Mencari informasi anime dari database publik.',
  category: 'explore',
  usage: 'anime <judul>',
  examples: ['anime Naruto', 'anime Frieren'],
  permission: 'user',
  minArgs: 1,
  maxArgs: null,
  cooldown: 7000,
  async execute(ctx) {
    const query = String(ctx.parsed.rawArgs ?? '').trim().replace(/\s+/g, ' ');
    if (query.length < 2 || query.length > 100) throw new Error('Masukkan judul anime 2–100 karakter. Contoh: .anime Naruto');
    let result;
    try {
      result = await exploreProviders.cached('anime:' + query.toLowerCase(), CACHE_TTL, async () => {
        try { return await loadJikan(query); }
        catch { return await loadAniList(query); }
      });
    } catch (error) {
      throw new Error(friendlyExploreError(error));
    }
    const caption = formatAnime(result.value, result.stale);
    if (result.value.image) {
      try {
        const image = await exploreProviders.requestBuffer('anime-poster', result.value.image, {
          expectedContentType: 'image/', maxBytes: 2 * 1024 * 1024,
        });
        if (await sendExploreImage(ctx, image.data, image.contentType, caption)) return;
      } catch {}
    }
    await ctx.reply(caption);
  },
};
