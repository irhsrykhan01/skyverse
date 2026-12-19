import { createProviderHttpClient } from './http.js';

const FASTSAVER_BASE_URL = 'https://api.fastsaver.io/v1';
const BOXLAND_BASE_URL = 'https://boxland.app/api/v1';

function isHttpUrl(value) {
  return typeof value === 'string' && /^https?:\/\/\S+$/i.test(value);
}

function media(url, type, label) {
  if (!isHttpUrl(url)) return null;
  const normalizedType = ['image', 'audio', 'video'].includes(type) ? type : 'video';
  return {
    label: label ?? (normalizedType === 'image' ? 'Image' : normalizedType === 'audio' ? 'Audio' : 'Video'),
    type: normalizedType,
    mimeType: normalizedType === 'image' ? 'image/jpeg' : normalizedType === 'audio' ? 'audio/mpeg' : 'video/mp4',
    url,
  };
}

function buildResult({ title = null, author = null, medias = [], extra = {} } = {}) {
  const valid = medias.filter(Boolean);
  if (!valid.length) throw new Error('Provider API Key tidak mengembalikan URL media yang valid.');
  const result = { title, author, ...extra, medias: valid };
  for (const item of valid) {
    if (item.type === 'video' && !result.video) result.video = item.url;
    if (item.type === 'audio' && !result.audio) result.audio = item.url;
    if (item.type === 'image' && !Array.isArray(result.images)) result.images = [];
    if (item.type === 'image') result.images.push(item.url);
  }
  return { result };
}

function normalizeFastSaver(data, platform) {
  if (!data || data.ok === false) {
    throw new Error(String(data?.detail ?? data?.message ?? 'FastSaver menolak permintaan.'));
  }
  const rows = Array.isArray(data.items) ? data.items : [];
  const medias = [];
  if (rows.length) {
    for (const [index, row] of rows.entries()) {
      const url = row?.download_url ?? row?.url ?? row?.media_url;
      const type = String(row?.type ?? row?.kind ?? '').toLowerCase();
      const ext = String(row?.ext ?? row?.format ?? url ?? '').toLowerCase();
      const mediaType = type.includes('image') || /\.(?:jpe?g|png|webp|gif)(?:[?#]|$)/.test(ext)
        ? 'image'
        : type.includes('audio') || /\.(?:mp3|m4a|aac|ogg|opus)(?:[?#]|$)/.test(ext)
          ? 'audio'
          : 'video';
      medias.push(media(url, mediaType, row?.label ?? `Media ${index + 1}`));
    }
  } else {
    medias.push(media(data.download_url, data.type === 'image' ? 'image' : data.type === 'audio' ? 'audio' : 'video'));
  }
  if (platform === 'tiktok') {
    medias.push(media(data.music_url ?? data.music, 'audio', 'TikTok Audio'));
  }
  return buildResult({
    title: data.caption ?? data.title ?? (platform === 'youtube' ? 'YouTube' : platform),
    author: data.author?.nickname ?? data.author?.name ?? data.author ?? data.creator ?? null,
    medias,
    extra: {
      thumbnail: data.thumbnail_url ?? data.thumbnail ?? null,
      duration: Number.isFinite(Number(data.duration)) ? Number(data.duration) : null,
      width: Number.isFinite(Number(data.width)) ? Number(data.width) : null,
      height: Number.isFinite(Number(data.height)) ? Number(data.height) : null,
    },
  });
}

function normalizeBoxland(data, platform) {
  if (!data || data.error) {
    throw new Error(String(data?.error?.message ?? 'Boxland menolak permintaan.'));
  }
  const medias = [];
  if (String(data.type ?? '').toLowerCase() === 'photos' || Array.isArray(data.photos)) {
    for (const [index, photo] of (data.photos ?? []).entries()) {
      medias.push(media(typeof photo === 'string' ? photo : photo?.download_url ?? photo?.url, 'image', `Photo ${index + 1}`));
    }
  }
  for (const format of Array.isArray(data.formats) ? data.formats : []) {
    const kind = String(format?.kind ?? format?.type ?? '').toLowerCase();
    const type = kind === 'audio' || /audio|mp3|m4a/i.test(String(format?.label ?? format?.ext ?? format?.id ?? ''))
      ? 'audio'
      : 'video';
    medias.push(media(format?.download_url ?? format?.url, type, format?.label ?? format?.id ?? null));
  }
  return buildResult({
    title: data.title ?? platform,
    author: data.author ?? null,
    medias,
    extra: {
      thumbnail: data.thumbnail ?? null,
      duration: Number.isFinite(Number(data.duration)) ? Number(data.duration) : null,
    },
  });
}

export function createKeyedDownloaderProvider({
  fastSaverApiKey = null,
  boxlandApiKey = null,
  fetchImpl = globalThis.fetch,
  httpOptions = {},
} = {}) {
  const fastKey = String(fastSaverApiKey ?? '').trim();
  const boxKey = String(boxlandApiKey ?? '').trim();
  const fastSaverRequestStarts = [];

  function reserveFastSaverRequest() {
    const now = Date.now();
    while (fastSaverRequestStarts.length && fastSaverRequestStarts[0] <= now - 60_000) {
      fastSaverRequestStarts.shift();
    }
    if (fastSaverRequestStarts.length >= 9) {
      const retryIn = Math.max(1, Math.ceil((fastSaverRequestStarts[0] + 60_000 - now) / 1000));
      throw new Error(`FastSaver safety rate limit reached locally. Try again in ${retryIn}s.`);
    }
    fastSaverRequestStarts.push(now);
  }

  const client = createProviderHttpClient({
    fetchImpl,
    timeoutMs: 35_000,
    maxResponseBytes: 2 * 1024 * 1024,
    retries: 0,
    failureThreshold: 3,
    cooldownMs: 30_000,
    ...httpOptions,
  });

  async function requestJson(provider, url, options = {}) {
    return client.requestJson(provider, url, {
      timeoutMs: 35_000,
      maxBytes: 2 * 1024 * 1024,
      retries: 0,
      headers: { accept: 'application/json', 'user-agent': 'SkyVerseDownloader/2.0' },
      ...options,
      validate: (value) => Boolean(value && typeof value === 'object'),
    });
  }

  async function fastSaverFetch(sourceUrl, platform) {
    if (!fastKey) throw new Error('FASTSAVER_API_KEY belum dikonfigurasi.');
    reserveFastSaverRequest();
    const endpoint = new URL(FASTSAVER_BASE_URL + '/fetch');
    endpoint.searchParams.set('url', sourceUrl);
    const data = await requestJson('fastsaver:' + platform, endpoint, {
      headers: { accept: 'application/json', 'X-Api-Key': fastKey, 'user-agent': 'SkyVerseDownloader/2.0' },
    });
    return normalizeFastSaver(data, platform);
  }

  async function boxlandFetch(sourceUrl, platform) {
    if (!boxKey) throw new Error('BOXLAND_API_KEY belum dikonfigurasi.');
    const endpoint = new URL(BOXLAND_BASE_URL + '/video/info');
    endpoint.searchParams.set('url', sourceUrl);
    const data = await requestJson('boxland:' + platform, endpoint, {
      timeoutMs: 45_000,
      headers: { accept: 'application/json', 'X-API-Key': boxKey, 'user-agent': 'SkyVerseDownloader/2.0' },
    });
    return normalizeBoxland(data, platform);
  }

  async function social(sourceUrl, platform) {
    const failures = [];
    if (fastKey) {
      try {
        return await fastSaverFetch(sourceUrl, platform);
      } catch (error) {
        failures.push('FastSaver: ' + String(error?.message ?? error).slice(0, 180));
      }
    }
    if (boxKey && platform !== 'youtube') {
      try {
        return await boxlandFetch(sourceUrl, platform);
      } catch (error) {
        failures.push('Boxland: ' + String(error?.message ?? error).slice(0, 180));
      }
    }
    throw new Error(failures.join(' | ') || 'Provider API Key belum dikonfigurasi.');
  }

  async function youtube(sourceUrl, format = '1080p') {
    if (!fastKey) throw new Error('FASTSAVER_API_KEY belum dikonfigurasi.');
    reserveFastSaverRequest();
    const data = await requestJson('fastsaver:youtube', FASTSAVER_BASE_URL + '/youtube/download', {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        'X-Api-Key': fastKey,
        'user-agent': 'SkyVerseDownloader/2.0',
      },
      body: JSON.stringify({ url: sourceUrl, format }),
      timeoutMs: 45_000,
    });
    if (!data?.ok || !isHttpUrl(data.download_url)) {
      throw new Error(String(data?.detail ?? data?.message ?? 'FastSaver tidak mengembalikan download_url YouTube.'));
    }
    return buildResult({
      title: data.title ?? data.filename ?? 'YouTube',
      author: data.author ?? null,
      medias: [media(data.download_url, format === 'audio' || format === 'mp3' || format === 'm4a' ? 'audio' : 'video', data.filename ?? null)],
      extra: { filename: data.filename ?? null, duration: data.duration ?? null },
    });
  }

  async function balance() {
    if (!fastKey) throw new Error('FASTSAVER_API_KEY belum dikonfigurasi.');
    return requestJson('fastsaver:balance', FASTSAVER_BASE_URL + '/balance', {
      headers: { accept: 'application/json', 'X-Api-Key': fastKey },
    });
  }

  return Object.freeze({
    isConfigured: () => Boolean(fastKey || boxKey),
    hasFastSaver: () => Boolean(fastKey),
    hasBoxland: () => Boolean(boxKey),
    instagram: (url) => social(url, 'instagram'),
    tiktok: (url) => social(url, 'tiktok'),
    facebook: (url) => social(url, 'facebook'),
    pinterest: (url) => social(url, 'pinterest'),
    twitter: (url) => social(url, 'twitter'),
    youtube: (url, format = '1080p') => youtube(url, format),
    youtubeMp3: (url) => youtube(url, 'audio'),
    balance,
    getStatus: client.getStatus,
  });
}
