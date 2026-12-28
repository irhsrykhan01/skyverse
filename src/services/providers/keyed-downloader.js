import { createProviderHttpClient, reportProviderFailure } from './http.js';

const FASTSAVER_BASE_URL = 'https://api.fastsaver.io/v1';
const BOXLAND_BASE_URL = 'https://boxland.app/api/v1';

function isHttpUrl(value) {
  return typeof value === 'string' && /^https?:\/\/\S+$/i.test(value);
}

function media(url, type, label, explicitMime = null) {
  if (!isHttpUrl(url)) return null;
  const normalizedType = ['image', 'audio', 'video'].includes(type) ? type : 'video';
  const pathname = (() => { try { return new URL(url).pathname.toLowerCase(); } catch { return ''; } })();
  const extension = pathname.match(/\.([a-z0-9]{2,5})$/)?.[1] ?? '';
  const mimeByExtension = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
    mp3: 'audio/mpeg', m4a: 'audio/mp4', mp4a: 'audio/mp4', aac: 'audio/aac',
    ogg: 'audio/ogg', opus: 'audio/ogg; codecs=opus', wav: 'audio/wav', flac: 'audio/flac',
    mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
  };
  const fallbackMime = normalizedType === 'image' ? 'image/jpeg' : normalizedType === 'audio' ? 'audio/mpeg' : 'video/mp4';
  const declaredMime = String(explicitMime ?? '').trim().toLowerCase();
  const resolvedMime = declaredMime.includes('/')
    ? declaredMime
    : mimeByExtension[declaredMime.replace(/^\./, '')] ?? mimeByExtension[extension] ?? fallbackMime;
  return {
    label: label ?? (normalizedType === 'image' ? 'Image' : normalizedType === 'audio' ? 'Audio' : 'Video'),
    type: normalizedType,
    mimeType: resolvedMime,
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

function collectFastSaverRows(data) {
  const candidates = [
    data?.items, data?.medias, data?.media, data?.result?.items, data?.result?.medias,
    data?.result?.images, data?.result?.photos, data?.data?.items, data?.data?.medias,
    data?.data?.images, data?.data?.photos, data?.images, data?.photos,
  ];
  return candidates.find((value) => Array.isArray(value) && value.length > 0)
    ?? candidates.find(Array.isArray)
    ?? [];
}

function normalizeFastSaver(data, platform) {
  if (!data || data.ok === false || data.success === false) {
    throw new Error(String(data?.detail ?? data?.message ?? 'FastSaver menolak permintaan.'));
  }
  const rows = collectFastSaverRows(data);
  const medias = [];
  for (const [index, row] of rows.entries()) {
    const url = typeof row === 'string' ? row : row?.download_url ?? row?.url ?? row?.media_url ?? row?.src;
    const type = String(row?.type ?? row?.kind ?? row?.media_type ?? '').toLowerCase();
    const ext = String(row?.ext ?? row?.format ?? row?.mime_type ?? url ?? '').toLowerCase();
    const mediaType = type.includes('image') || type.includes('photo') || /image\//.test(ext)
      || /\.(?:jpe?g|png|webp|gif)(?:[?#]|$)/.test(ext)
      ? 'image'
      : type.includes('audio') || /audio\//.test(ext)
        || /\.(?:mp3|m4a|aac|ogg|opus|wav|flac)(?:[?#]|$)/.test(ext)
        ? 'audio'
        : 'video';
    medias.push(media(url, mediaType, row?.label ?? row?.title ?? `Media ${index + 1}`, row?.mime_type ?? row?.mimeType ?? row?.ext ?? row?.format));
  }

  const directUrl = data.download_url ?? data.url ?? data.media_url
    ?? data.result?.download_url ?? data.data?.download_url;
  if (!rows.length && directUrl) {
    const type = String(data.type ?? data.media_type ?? '').toLowerCase();
    const mediaType = type.includes('image') ? 'image' : type.includes('audio') ? 'audio' : 'video';
    medias.push(media(directUrl, mediaType, null, data.mime_type ?? data.mimeType));
  }

  const musicUrl = data.music_url ?? data.music ?? data.audio_url ?? data.result?.music_url;
  if (platform === 'tiktok' && musicUrl) medias.push(media(musicUrl, 'audio', 'TikTok Audio'));

  const declaredKind = String(data.type ?? data.kind ?? data.media_type ?? '').toLowerCase();
  const slideshow = platform === 'tiktok'
    && (/(slide|photo|album|carousel)/.test(declaredKind)
      || Array.isArray(data.images) || Array.isArray(data.photos)
      || rows.some((row) => /image|photo/.test(String(row?.type ?? row?.kind ?? ''))));
  const unique = [];
  const seen = new Set();
  for (const item of medias.filter(Boolean)) {
    if (seen.has(item.url)) continue;
    seen.add(item.url);
    unique.push(item);
  }
  const images = unique.filter((item) => item.type === 'image');
  const videos = unique.filter((item) => item.type === 'video');
  if (platform === 'tiktok' && slideshow && images.length === 0) {
    throw new Error('UNSUPPORTED_MEDIA: FastSaver tidak mengembalikan foto slideshow TikTok yang valid.');
  }
  if (platform === 'tiktok' && !slideshow && videos.length === 0) {
    throw new Error('UNSUPPORTED_MEDIA: FastSaver tidak mengembalikan video TikTok yang valid.');
  }
  if (platform === 'instagram' && /album|carousel/.test(declaredKind) && unique.length < 2) {
    throw new Error('INCOMPLETE_MEDIA: FastSaver tidak mengembalikan seluruh item album Instagram.');
  }
  if (platform === 'pinterest' && !unique.some((item) => ['video', 'image'].includes(item.type))) {
    throw new Error('EMPTY_MEDIA: FastSaver tidak mengembalikan media Pinterest yang valid.');
  }

  return buildResult({
    title: data.caption ?? data.title ?? data.result?.title ?? (platform === 'youtube' ? 'YouTube' : platform),
    author: data.author?.nickname ?? data.author?.name ?? data.author ?? data.creator ?? null,
    medias: unique,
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
    medias.push(media(
      format?.download_url ?? format?.url,
      type,
      format?.label ?? format?.id ?? null,
      format?.mime_type ?? format?.mimeType ?? format?.ext,
    ));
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
    try {
      return normalizeFastSaver(data, platform);
    } catch (error) {
      reportProviderFailure('fastsaver:' + platform, { code: 'INVALID_RESPONSE' });
      throw error;
    }
  }

  async function boxlandFetch(sourceUrl, platform) {
    if (!boxKey) throw new Error('BOXLAND_API_KEY belum dikonfigurasi.');
    const endpoint = new URL(BOXLAND_BASE_URL + '/video/info');
    endpoint.searchParams.set('url', sourceUrl);
    const data = await requestJson('boxland:' + platform, endpoint, {
      timeoutMs: 45_000,
      headers: { accept: 'application/json', 'X-API-Key': boxKey, 'user-agent': 'SkyVerseDownloader/2.0' },
    });
    try {
      return normalizeBoxland(data, platform);
    } catch (error) {
      reportProviderFailure('boxland:' + platform, { code: 'INVALID_RESPONSE' });
      throw error;
    }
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

  async function youtube(sourceUrl, format = '720p') {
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
      reportProviderFailure('fastsaver:youtube', { code: 'INVALID_RESPONSE' });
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
    instagramStory: async (url) => {
      if (!fastKey) throw new Error('FASTSAVER_API_KEY belum dikonfigurasi untuk Instagram Story.');
      return fastSaverFetch(url, 'instagram');
    },
    tiktok: (url) => social(url, 'tiktok'),
    facebook: (url) => social(url, 'facebook'),
    pinterest: (url) => social(url, 'pinterest'),
    twitter: (url) => social(url, 'twitter'),
    dailymotion: async (url) => {
      if (!boxKey) throw new Error('BOXLAND_API_KEY belum dikonfigurasi untuk Dailymotion.');
      return boxlandFetch(url, 'dailymotion');
    },
    likee: async (url) => {
      if (!fastKey) throw new Error('FASTSAVER_API_KEY belum dikonfigurasi untuk Likee.');
      return fastSaverFetch(url, 'likee');
    },
    youtube: (url, format = '720p') => youtube(url, format),
    youtubeMp3: (url) => youtube(url, 'audio'),
    balance,
    getStatus: client.getStatus,
  });
}
