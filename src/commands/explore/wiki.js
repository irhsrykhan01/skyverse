import { monitoredFetch } from '../../services/providers/http.js';

export const WIKI_MAX_QUERY_LENGTH = 120;

export function normalizeWikiQuery(value) {
  const query = String(value ?? '').trim().replace(/\s+/g, ' ');
  if (query.length < 2 || query.length > WIKI_MAX_QUERY_LENGTH) {
    throw new Error(`Kata kunci Wikipedia harus 2–${WIKI_MAX_QUERY_LENGTH} karakter.`);
  }
  return query;
}

export function formatWikiResult(page) {
  const title = String(page?.title ?? '').trim();
  const extract = String(page?.extract ?? '').trim();
  const url = String(page?.content_urls?.desktop?.page ?? '').trim();
  if (!title || !extract || !/^https:\/\/([a-z0-9-]+\.)?wikipedia\.org\//i.test(url)) {
    throw new Error('Wikipedia tidak memberikan ringkasan yang valid untuk topik ini.');
  }
  const summary = extract.length > 1800 ? extract.slice(0, 1797).trimEnd() + '...' : extract;
  return ['*SkyVerse Wiki*', `* ${title}*`, '', summary, '', url, '', '_Sumber: Wikipedia_'].join('\n');
}

export const command = {
  name: 'wiki',
  description: 'Mencari ringkasan topik dari Wikipedia.',
  category: 'explore',
  aliases: ['wikipedia'],
  usage: 'wiki <topik>',
  examples: ['wiki Indonesia', 'wiki Black hole'],
  permission: 'user',
  minArgs: 1,
  maxArgs: null,
  cooldown: 5000,
  async execute(ctx) {
    const query = normalizeWikiQuery(ctx.parsed.args.join(' '));
    const endpoint = new URL('https://id.wikipedia.org/w/api.php');
    endpoint.search = new URLSearchParams({
      action: 'query', generator: 'search', gsrsearch: query,
      gsrlimit: '1', prop: 'extracts|info', exintro: '1',
      explaintext: '1', exsentences: '5', inprop: 'url',
      format: 'json', formatversion: '2',
    }).toString();

    const response = await monitoredFetch('wikipedia-search', fetch, endpoint, {
      headers: { accept: 'application/json', 'user-agent': 'SkyVerse/1.0 (WhatsApp bot)' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`Wikipedia gagal merespons (HTTP ${response.status}). Coba lagi nanti.`);
    const data = await response.json();
    const page = data?.query?.pages?.[0];
    if (!page) throw new Error(`Topik "${query}" belum ditemukan di Wikipedia bahasa Indonesia.`);
    await ctx.reply(formatWikiResult({
      title: page.title, extract: page.extract,
      content_urls: { desktop: { page: page.fullurl } },
    }));
  },
};
