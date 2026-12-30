import { exploreProviders, friendlyExploreError, trimWhatsApp } from '../../services/explore-providers.js';

const CACHE_TTL = 6 * 60 * 60 * 1000;
const MAX_EXCERPT_WORDS = 10;

function cleanLyrics(value) {
  return String(value ?? '').replace(/\[\d{1,2}:\d{2}(?:[.:]\d{1,3})?\]/g, ' ')
    .replace(/\r\n?/g, '\n').replace(/\s+/g, ' ').trim();
}

export function getLyricsExcerpt(record) {
  const source = String(record?.plainLyrics ?? '').trim()
    || cleanLyrics(record?.syncedLyrics ?? '');
  if (!source) return '';
  return source.split(/\s+/).filter(Boolean).slice(0, MAX_EXCERPT_WORDS).join(' ');
}

export function parseLyricsQuery(rawArgs) {
  const query = String(rawArgs ?? '').trim().replace(/\s+/g, ' ');
  if (query.length < 2 || query.length > 120) throw new Error('Masukkan judul lagu atau artis - judul. Contoh: .lirik Coldplay - Yellow');
  const split = query.match(/^(.{2,70}?)\s+-\s+(.{2,70})$/);
  return { query, artist: split?.[1] ?? '', title: split?.[2] ?? '' };
}

async function loadLrclib(query) {
  const url = new URL('https://lrclib.net/api/search');
  url.search = new URLSearchParams({ q: query }).toString();
  const rows = await exploreProviders.requestJson('lrclib-search', url);
  if (!Array.isArray(rows) || !rows.length) throw new Error('Lagu tidak ditemukan di LRCLIB.');
  const record = rows.find((item) => item?.plainLyrics || item?.syncedLyrics) ?? rows[0];
  return {
    title: String(record?.trackName ?? query),
    artist: String(record?.artistName ?? 'Artis tidak diketahui'),
    album: String(record?.albumName ?? '-'),
    duration: Number.isFinite(Number(record?.duration)) ? Math.round(Number(record.duration)) + ' detik' : '-',
    excerpt: getLyricsExcerpt(record),
    source: 'LRCLIB',
  };
}

async function loadLyricsOvh(artist, title) {
  if (!artist || !title) throw new Error('Fallback Lyrics.ovh membutuhkan format artis - judul.');
  const url = 'https://api.lyrics.ovh/v1/' + encodeURIComponent(artist) + '/' + encodeURIComponent(title);
  const data = await exploreProviders.requestJson('lyrics-ovh', url);
  const excerpt = getLyricsExcerpt({ plainLyrics: data?.lyrics });
  if (!excerpt) throw new Error('Lirik tidak tersedia.');
  return { title, artist, album: '-', duration: '-', excerpt, source: 'Lyrics.ovh' };
}

export function formatLyricsResult(record, stale = false) {
  return trimWhatsApp([
    '*SkyVerse — Pencarian Lagu*',
    'Judul: *' + record.title + '*',
    'Artis: ' + record.artist,
    'Album: ' + record.album,
    'Durasi: ' + record.duration,
    '',
    record.excerpt ? 'Cuplikan singkat: ' + record.excerpt : 'Cuplikan lirik tidak tersedia.',
    '',
    '_Sumber: ' + record.source + '. Cuplikan dibatasi maksimal 10 kata._' + (stale ? ' · cache terakhir' : ''),
  ].join('\n'), 1000);
}

export const command = {
  name: 'lirik',
  description: 'Mencari metadata lagu dan cuplikan lirik singkat.',
  category: 'explore',
  usage: 'lirik <judul lagu / artis - judul>',
  examples: ['lirik Yellow', 'lirik Coldplay - Yellow'],
  permission: 'user',
  minArgs: 1,
  maxArgs: null,
  cooldown: 7000,
  async execute(ctx) {
    const parsed = parseLyricsQuery(ctx.parsed.rawArgs);
    let result;
    try {
      result = await exploreProviders.cached('lyrics:' + parsed.query.toLowerCase(), CACHE_TTL, async () => {
        try { return await loadLrclib(parsed.query); }
        catch { return await loadLyricsOvh(parsed.artist, parsed.title); }
      });
    } catch (error) {
      throw new Error(friendlyExploreError(error));
    }
    await ctx.reply(formatLyricsResult(result.value, result.stale));
  },
};
