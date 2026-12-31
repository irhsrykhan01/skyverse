import assert from 'node:assert/strict';
import { createCanvas } from 'canvas';

const originalFetch = globalThis.fetch;
const originalGithubToken = process.env.GITHUB_TOKEN;
const originalTmdbKey = process.env.TMDB_API_KEY;
const originalTmdbToken = process.env.TMDB_READ_ACCESS_TOKEN;
const mode = { githubRate: false, tmdbUnauthorized: false, tmdbEmpty: false, tmdbMissingIndonesianSynopsis: false, posterFail: true, emoji404: false };
const requests = [];
const pngFixture = createCanvas(1, 1).toBuffer('image/png');
const json = (value, status = 200) => new Response(JSON.stringify(value), {
  status,
  headers: { 'content-type': 'application/json' },
});
const image = (contentType = 'image/png') => new Response(
  contentType === 'image/png' ? pngFixture : Buffer.from('mock-image-binary'),
  { status: 200, headers: { 'content-type': contentType } },
);
const validWebp = Buffer.alloc(20);
validWebp.write('RIFF', 0, 'ascii');
validWebp.writeUInt32LE(12, 4);
validWebp.write('WEBP', 8, 'ascii');
validWebp.write('VP8 ', 12, 'ascii');
validWebp.writeUInt32LE(0, 16);

globalThis.fetch = async (input, options = {}) => {
  const url = new URL(String(input));
  const headers = options.headers ?? {};
  requests.push({ url: url.toString(), headers, method: options.method ?? 'GET' });

  if (url.hostname === 'api.github.com') {
    if (mode.githubRate) return json({ message: 'API rate limit exceeded' }, 403);
    if (url.pathname.startsWith('/users/')) {
      return json({
        login: 'octocat', name: 'The Octocat', bio: 'Mock GitHub user',
        public_repos: 8, followers: 120, following: 20, location: 'Internet',
        avatar_url: 'https://avatars.githubusercontent.com/u/1?v=4',
      });
    }
    if (url.pathname.startsWith('/repos/')) {
      return json({
        full_name: 'octocat/hello-world', description: 'Mock repository',
        language: 'JavaScript', stargazers_count: 50, forks_count: 5,
        open_issues_count: 2, updated_at: '2026-12-30T00:00:00Z',
        owner: { avatar_url: 'https://avatars.githubusercontent.com/u/1?v=4' },
      });
    }
  }
  if (url.hostname === 'avatars.githubusercontent.com') return image('image/jpeg');
  if (url.hostname === 'api.themoviedb.org') {
    if (mode.tmdbUnauthorized) return json({ status_message: 'Invalid API key' }, 401);
    if (mode.tmdbEmpty) return json({ results: [] });
    const english = url.searchParams.get('language') === 'en-US';
    return json({ results: [{
      id: 9001, title: 'Film Uji', original_title: 'Test Film', release_date: '2024-01-01',
      vote_average: 7.8, vote_count: 1200,
      overview: mode.tmdbMissingIndonesianSynopsis && !english
        ? ''
        : english ? 'English synopsis fallback.' : 'Sinopsis film untuk pengujian.',
      adult: false, poster_path: '/mock-poster.jpg',
    }] });
  }
  if (url.hostname === 'image.tmdb.org') {
    return mode.posterFail ? json({ error: 'poster unavailable' }, 404) : image('image/jpeg');
  }
  if (url.hostname === 'www.gstatic.com') {
    return mode.emoji404 ? json({ error: 'missing' }, 404) : image('image/png');
  }
  return json({ error: 'unexpected mocked URL' }, 500);
};

try {
  const { createMediaJobLimiter } = await import('../services/media-job-limiter.js');
  const { splitEmojiPair, resolveEmojiKitchenUrl, isValidEmojiKitchenUrl } = await import('../services/emoji-kitchen.js');
  const { createExploreProviders, exploreProviders } = await import('../services/explore-providers.js');
  const { command: github, parseGitHubTarget, formatGitHubUser, formatGitHubRepo } = await import('../commands/explore/github.js');
  const { command: film, formatFilm } = await import('../commands/explore/film.js');
  const { command: emojimix } = await import('../commands/sticker/emojimix.js');
  const { command: qc, resolveInput, renderQuoteCard, resolveQuoteSenderName } = await import('../commands/sticker/qc.js');
  const { createCommandRegistry } = await import('../commands/registry.js');

  const limiter = createMediaJobLimiter({ maxConcurrent: 1, maxQueue: 1 });
  let releaseFirst;
  const first = limiter.run(() => new Promise((resolve) => { releaseFirst = resolve; }));
  await Promise.resolve();
  const second = limiter.run(async () => 'second');
  await assert.rejects(() => limiter.run(async () => 'third'), /antrean.*penuh/i);
  assert.equal(limiter.getStats().active, 1);
  releaseFirst('first');
  assert.equal(await first, 'first');
  assert.equal(await second, 'second');
  assert.deepEqual(limiter.getStats(), { active: 0, queued: 0, maxConcurrent: 1, maxQueue: 1 });
  await assert.rejects(() => limiter.run(async () => { throw new Error('render failed'); }), /render failed/);
  assert.equal(limiter.getStats().active, 0, 'Limiter must release slots after task errors.');

  assert.deepEqual(parseGitHubTarget('octocat'), { type: 'user', value: 'octocat' });
  assert.deepEqual(parseGitHubTarget('octocat/hello-world'), { type: 'repo', value: 'octocat/hello-world' });
  for (const unsafe of ['', '../etc/passwd', 'owner/repo/extra', 'https://evil.invalid', 'owner?x=1']) {
    assert.throws(() => parseGitHubTarget(unsafe), /valid|tidak valid/i);
  }
  process.env.GITHUB_TOKEN = '';
  const replies = [];
  const sentMedia = [];
  const sentStickers = [];
  const ctx = (rawArgs, extra = {}) => ({
    parsed: { rawArgs, args: String(rawArgs ?? '').trim().split(/\s+/u).filter(Boolean) },
    config: { prefix: '.' },
    chatId: 'stage6-smoke@g.us',
    senderJid: '123456789012345@lid',
    senderPhoneJid: '628123456789@s.whatsapp.net',
    senderNumber: '628123456789',
    user: { push_name: 'Mock Sender' },
    message: { key: { remoteJid: 'stage6-smoke@g.us' }, ...extra.message },
    socket: { profilePictureUrl: async () => { throw new Error('private profile'); } },
    reply: async (value) => { replies.push(String(value)); },
    media: {
      send: async (buffer, type, options) => { sentMedia.push({ buffer, type, options }); },
      toSticker: async (buffer) => {
        if (!Buffer.isBuffer(buffer) || buffer.length < 16) throw new Error('invalid sticker input');
        sentStickers.push(buffer);
        return validWebp;
      },
    },
    ...extra,
  });

  await github.execute(ctx('octocat'));
  assert.match(sentMedia.at(-1)?.options?.caption ?? '', /GitHub User/);
  assert.ok(requests.some((item) => item.url.includes('/users/octocat') && item.headers['user-agent'] === 'SkyVerse-Bot'));
  assert.ok(requests.some((item) => item.url.includes('/users/octocat') && item.headers.accept === 'application/vnd.github+json'));
  assert.ok(requests.some((item) => item.url.includes('/users/octocat') && !item.headers.authorization), 'Public GitHub API must work without a token.');
  assert.ok(sentMedia.some((item) => item.type === 'image'), 'GitHub avatar should be sent when a valid image is returned.');

  process.env.GITHUB_TOKEN = 'mock-token';
  await github.execute(ctx('octocat/hello-world'));
  assert.match(formatGitHubRepo({ full_name:'octocat/hello-world', stargazers_count:3, forks_count:1, open_issues_count:0 }), /Stars: 3/);
  assert.match(formatGitHubUser({ login:'octocat', public_repos:2, followers:3, following:4 }), /Followers: 3/);
  assert.ok(requests.some((item) => item.url.includes('/repos/octocat/hello-world')
    && item.headers.authorization === 'Bearer mock-token'));
  mode.githubRate = true;
  await assert.rejects(() => github.execute(ctx('rate-limit-user')), /rate limit publik/i);
  mode.githubRate = false;
  process.env.GITHUB_TOKEN = '';

  process.env.TMDB_API_KEY = '';
  process.env.TMDB_READ_ACCESS_TOKEN = '';
  await film.execute(ctx('Interstellar'));
  assert.match(replies.at(-1), /menunggu TMDB_API_KEY/i);
  process.env.TMDB_API_KEY = 'mock-tmdb-key';
  exploreProviders.clearCache();
  await film.execute(ctx('Film Uji'));
  assert.match(replies.at(-1), /Data by TMDB/);
  assert.match(replies.at(-1), /Film Uji/);
  assert.match(formatFilm({ title:'A', original_title:'B', vote_average:7, vote_count:1, overview:'x' }), /Judul asli: B/);
  assert.ok(requests.some((item) => new URL(item.url).searchParams.get('api_key') === 'mock-tmdb-key'));
  mode.tmdbUnauthorized = true;
  exploreProviders.clearCache();
  await assert.rejects(() => film.execute(ctx('Key Salah')), /TMDB.*tidak valid/i);
  mode.tmdbUnauthorized = false;
  mode.tmdbEmpty = true;
  exploreProviders.clearCache();
  await assert.rejects(() => film.execute(ctx('Film Tidak Ada')), /Film tidak ditemukan/i);
  mode.tmdbEmpty = false;
  mode.tmdbMissingIndonesianSynopsis = true;
  exploreProviders.clearCache();
  await film.execute(ctx('Film Fallback English'));
  assert.match(replies.at(-1), /English synopsis fallback/);
  assert.ok(requests.some((item) => new URL(item.url).searchParams.get('language') === 'en-US'));
  mode.tmdbMissingIndonesianSynopsis = false;
  process.env.TMDB_API_KEY = '';
  process.env.TMDB_READ_ACCESS_TOKEN = 'mock-read-token';
  exploreProviders.clearCache();
  await film.execute(ctx('Bearer Token Film'));
  assert.ok(requests.some((item) => item.url.includes('/search/movie') && item.headers.authorization === 'Bearer mock-read-token'));
  process.env.TMDB_READ_ACCESS_TOKEN = '';

  assert.deepEqual(splitEmojiPair('🔥+😃'), ['🔥', '😃']);
  assert.deepEqual(splitEmojiPair('👩‍💻 ❤️'), ['👩‍💻', '❤️']);
  assert.throws(() => splitEmojiPair('🔥'), /tepat dua emoji/);
  assert.throws(() => splitEmojiPair('🔥+😃+❤️'), /tepat dua emoji/);
  const emojiUrl = resolveEmojiKitchenUrl('🔥', '😃');
  assert.ok(isValidEmojiKitchenUrl(emojiUrl));
  await emojimix.execute(ctx('🔥+😃'));
  assert.equal(sentStickers.length, 1);
  assert.equal(sentStickers[0].subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  mode.emoji404 = true;
  await assert.rejects(() => emojimix.execute(ctx('🔥+😃')), /Kombinasi emoji belum didukung/i);
  mode.emoji404 = false;

  const quoteMessage = {
    message: {
      extendedTextMessage: {
        text: '.qc gelap',
        contextInfo: {
          quotedMessage: { conversation: 'Teks yang dikutip dari pesan WhatsApp.' },
        },
      },
    },
  };
  assert.deepEqual(resolveInput('gelap', quoteMessage), {
    text: 'Teks yang dikutip dari pesan WhatsApp.', theme: 'dark',
  });
  assert.deepEqual(resolveInput('terang', quoteMessage), {
    text: 'Teks yang dikutip dari pesan WhatsApp.', theme: 'light',
  });
  assert.deepEqual(resolveInput('bukanTema', quoteMessage), {
    text: 'bukanTema', theme: 'dark',
  });
  assert.throws(() => resolveInput('', { message: {} }).text || (() => { throw new Error('missing'); })(), /missing/);
  assert.equal(resolveQuoteSenderName({ user:{ push_name:'Mock Sender' }, senderJid:'123456789012345@lid' }), 'Mock Sender');
  const png = await renderQuoteCard({ text:'Halo SkyVerse', name:'Mock Sender', avatarBuffer:null, theme:'dark' });
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  await assert.rejects(
    () => renderQuoteCard({ text:'W'.repeat(250), name:'Mock Sender', avatarBuffer:null, theme:'dark' }),
    /layout stiker/i,
    'Long unbroken text must be bounded instead of overflowing the quote bubble.',
  );
  await qc.execute(ctx('gelap Halo dari argumen'));
  assert.equal(sentStickers.length, 2);
  assert.equal(sentMedia.at(-1).buffer.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(sentMedia.at(-1).buffer.subarray(8, 12).toString('ascii'), 'WEBP');
  assert.equal(sentStickers.at(-1).subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.ok(sentMedia.length >= 1);
  await qc.execute(ctx('terang', { message: quoteMessage }));
  assert.equal(sentStickers.length, 3);
  await assert.rejects(() => qc.execute(ctx('x'.repeat(251))), /maksimal 250 karakter/i);
  assert.ok(!JSON.stringify(replies).includes('@lid'));

  const registry = await createCommandRegistry();
  const visible = registry.all({ includeHidden:false });
  const explore = visible.filter((item) => item.category === 'explore').map((item) => item.name);
  const sticker = visible.filter((item) => item.category === 'sticker').map((item) => item.name);
  assert.deepEqual(explore, ['anime','film','gempa','github','jadwalsholat','kbbi','kurs','lirik','npm','quran','wiki']);
  assert.ok(sticker.includes('emojimix') && sticker.includes('qc'));
  assert.equal(sticker.length, 10, 'STICKER MAKER must contain 10 commands after Stage 6.');
  assert.equal(visible.length, 162, 'Total Command must be exactly 162 after Stage 6 registration.');
  assert.equal(new Set(visible.map((item) => item.name)).size, 162);
  console.log('Stage 6 Explore/Sticker smoke passed: limiter, GitHub, TMDB, Emoji Kitchen, local QC, and 162-command registry.');
} finally {
  globalThis.fetch = originalFetch;
  if (originalGithubToken === undefined) delete process.env.GITHUB_TOKEN;
  else process.env.GITHUB_TOKEN = originalGithubToken;
  if (originalTmdbKey === undefined) delete process.env.TMDB_API_KEY;
  else process.env.TMDB_API_KEY = originalTmdbKey;
  if (originalTmdbToken === undefined) delete process.env.TMDB_READ_ACCESS_TOKEN;
  else process.env.TMDB_READ_ACCESS_TOKEN = originalTmdbToken;
}
