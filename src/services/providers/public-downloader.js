import { createProviderHttpClient } from './http.js';

const USER_AGENT = 'SkyVerseDownloader/1.0 (+WhatsApp bot)';
const DEFAULT_SOCIAL_API_BASE = 'https://backend1.tioo.eu.org';
const DEFAULT_TIKWM_API = 'https://www.tikwm.com/api/';

export function normalizeYouTubeUrl(value) {
  let parsed;
  try { parsed = new URL(String(value)); }
  catch { throw new Error('Masukkan URL YouTube yang valid.'); }

  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error('URL YouTube harus menggunakan HTTP(S) tanpa kredensial.');
  }

  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  if (!['youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be'].includes(host)) {
    throw new Error('URL harus berasal dari YouTube.');
  }

  if (host === 'youtu.be') {
    const id = parsed.pathname.split('/').filter(Boolean)[0];
    if (!id) throw new Error('URL YouTube tidak memiliki ID video.');
    return 'https://www.youtube.com/watch?v=' + encodeURIComponent(id);
  }

  const parts = parsed.pathname.split('/').filter(Boolean);
  if (['shorts', 'live', 'embed', 'v'].includes(parts[0]) && parts[1]) {
    return 'https://www.youtube.com/watch?v=' + encodeURIComponent(parts[1]);
  }
  if (parsed.searchParams.has('v')) {
    return 'https://www.youtube.com/watch?v=' + encodeURIComponent(parsed.searchParams.get('v'));
  }
  throw new Error('URL YouTube tidak memiliki ID video yang valid.');
}

function normalizeAllowedUrl(value, domains, message) {
  let parsed;
  try { parsed = new URL(String(value)); }
  catch { throw new Error(message); }

  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const allowed = domains.some((domain) => host === domain || host.endsWith('.' + domain));
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || !allowed) {
    throw new Error(message);
  }
  return parsed.toString();
}

function normalizeInstagramUrl(value) {
  const url = normalizeAllowedUrl(value, ['instagram.com'], 'Masukkan URL postingan atau Reel Instagram yang valid.');
  if (!/^\/(?:p|reel|reels|tv)\/[A-Za-z0-9_-]+\/?$/i.test(new URL(url).pathname)) {
    throw new Error('Gunakan URL postingan, Reel, atau video Instagram.');
  }
  return url;
}

function normalizePinterestUrl(value) {
  return normalizeAllowedUrl(value, ['pinterest.com', 'pin.it'], 'Masukkan URL Pinterest atau pin.it yang valid.');
}

function normalizeTwitterUrl(value) {
  const url = normalizeAllowedUrl(value, ['x.com', 'twitter.com'], 'Masukkan URL postingan X/Twitter yang valid.');
  if (!/\/status\/\d+/i.test(new URL(url).pathname)) {
    throw new Error('Gunakan URL postingan X/Twitter yang memiliki ID status.');
  }
  return url;
}

function withUrl(endpoint, sourceUrl) {
  const url = new URL(endpoint);
  url.searchParams.set('url', sourceUrl);
  return url;
}

async function requestJson(client, provider, url, options = {}) {
  return client.requestJson(provider, url, {
    timeoutMs: 45_000,
    maxBytes: 4 * 1024 * 1024,
    headers: { accept: 'application/json', 'user-agent': USER_AGENT },
    ...options,
  });
}

function isMediaUrl(value) {
  return typeof value === 'string' && /^https?:\/\/\S+$/i.test(value);
}

function inferMediaType(url, hint = '') {
  const type = String(hint ?? '').toLowerCase();
  if (type.includes('image') || type === 'photo') return 'image';
  if (type.includes('audio') || type.includes('music')) return 'audio';
  if (/\.(?:jpe?g|png|webp|gif|avif)(?:[?#]|$)/i.test(String(url ?? ''))) return 'image';
  if (/\.(?:mp3|m4a|aac|ogg|opus|wav|flac)(?:[?#]|$)/i.test(String(url ?? ''))) return 'audio';
  return 'video';
}

function apiError(data, provider) {
  if (data?.status === false || data?.success === false) {
    const detail = data?.message ?? data?.msg ?? data?.error?.message ?? data?.error;
    throw new Error(provider + ': ' + String(detail ?? 'Provider menolak permintaan.'));
  }
}

function mediaItem(url, type = 'video', label = null) {
  if (!isMediaUrl(url)) return null;
  return {
    label: label ?? (type === 'image' ? 'Image' : type === 'audio' ? 'Audio' : 'Video'),
    type,
    mimeType: type === 'image' ? 'image/jpeg' : type === 'audio' ? 'audio/mpeg' : 'video/mp4',
    url,
  };
}

function buildResponse({ title = null, author = null, medias = [] } = {}) {
  const valid = medias.filter(Boolean);
  if (!valid.length) throw new Error('Provider tidak mengembalikan tautan media yang bisa diunduh.');
  return { result: { title, author, medias: valid } };
}

function absoluteTikwmUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return value;
  if (/^https?:\/\//i.test(value)) return value;
  return new URL(value, 'https://www.tikwm.com').toString();
}

function normalizeTikwm(data) {
  const item = data?.data;
  if (!item || data?.code !== 0) throw new Error(String(data?.msg ?? 'TikWM tidak menemukan media.'));
  const images = Array.isArray(item.images) ? item.images.map(absoluteTikwmUrl) : [];
  const video = absoluteTikwmUrl(item.hdplay ?? item.play);
  const audio = absoluteTikwmUrl(item.music_info?.play ?? item.music);
  return {
    result: {
      title: item.title ?? 'TikTok Media',
      author: item.author?.nickname ?? item.author?.unique_id ?? null,
      video,
      audio,
      images,
      medias: [
        mediaItem(video, 'video'),
        mediaItem(audio, 'audio'),
        ...images.map((url) => mediaItem(url, 'image')),
      ].filter(Boolean),
    },
  };
}

export function createPublicDownloaderProvider({
  baseUrl = DEFAULT_SOCIAL_API_BASE,
  tikwmUrl = DEFAULT_TIKWM_API,
  fetchImpl = globalThis.fetch,
  httpOptions = {},
} = {}) {
  const client = createProviderHttpClient({
    fetchImpl,
    timeoutMs: 45_000,
    maxResponseBytes: 4 * 1024 * 1024,
    retries: 2,
    failureThreshold: 3,
    cooldownMs: 20_000,
    ...httpOptions,
  });
  const apiBase = String(baseUrl).replace(/\/+$/, '');

  async function socialDownload(provider, endpoint, sourceUrl) {
    const url = withUrl(apiBase + '/api/downloader/' + endpoint, sourceUrl);
    const data = await requestJson(client, 'social-api:' + provider, url, {
      validate: (value) => Boolean(value && typeof value === 'object'),
    });
    apiError(data, provider);
    return data;
  }

  async function tikwm(url) {
    const endpoint = withUrl(tikwmUrl, url);
    endpoint.searchParams.set('hd', '1');
    return normalizeTikwm(await requestJson(client, 'tikwm', endpoint));
  }

  async function tiktok(url) {
    const sourceUrl = normalizeAllowedUrl(url, ['tiktok.com'], 'Masukkan URL video TikTok publik yang valid.');
    return tikwm(sourceUrl);
  }

  async function instagram(url) {
    const data = await socialDownload('instagram', 'igdl', normalizeInstagramUrl(url));
    const payload = data?.result ?? data?.data ?? data;
    const rows = Array.isArray(payload)
      ? payload
      : Array.isArray(payload?.medias)
        ? payload.medias
        : Array.isArray(payload?.items)
          ? payload.items
          : [payload];
    const medias = rows.flatMap((row) => {
      if (typeof row === 'string') {
        return [mediaItem(row, inferMediaType(row), 'Instagram media')];
      }
      const candidate = row?.url
        ?? row?.download_url
        ?? row?.downloadUrl
        ?? row?.video_url
        ?? row?.video
        ?? row?.display_url
        ?? row?.image_url
        ?? row?.image;
      const type = inferMediaType(candidate, row?.type ?? row?.mimeType ?? row?.mimetype);
      return [mediaItem(candidate, type, 'Instagram media')];
    });
    return buildResponse({
      title: payload?.title ?? rows[0]?.title ?? null,
      author: payload?.creator ?? payload?.author ?? rows[0]?.creator ?? rows[0]?.author ?? null,
      medias,
    });
  }

  async function youtube(url) {
    const data = await socialDownload('youtube', 'youtube', normalizeYouTubeUrl(url));
    const video = data?.mp4 ?? data?.video ?? data?.url;
    const response = buildResponse({
      title: data?.title ?? 'YouTube',
      author: data?.author ?? null,
      medias: [mediaItem(video, 'video', 'MP4 Video')],
    });
    return { result: { ...response.result, video } };
  }

  async function youtubeMp3(url) {
    const data = await socialDownload('youtube-mp3', 'youtube', normalizeYouTubeUrl(url));
    const audio = data?.mp3 ?? data?.audio;
    if (!isMediaUrl(audio)) throw new Error('YouTube tidak mengembalikan tautan audio MP3.');
    return { result: { audio } };
  }

  async function pinterest(url) {
    const data = await socialDownload('pinterest', 'pinterest', normalizePinterestUrl(url));
    const pin = data?.result && typeof data.result === 'object' ? data.result : data;
    const images = pin?.images && typeof pin.images === 'object' ? pin.images : {};
    const videoCandidates = [
      pin?.video_url,
      pin?.videos?.video_list?.V_720P?.url,
      pin?.videos?.video_list?.V_480P?.url,
      ...(Array.isArray(pin?.videos) ? pin.videos.map((item) => item?.url) : []),
    ];
    const video = videoCandidates.find(isMediaUrl);
    const image = images.orig?.url ?? images['736x']?.url ?? images['600x315']?.url ?? pin?.image ?? pin?.image_url;
    return buildResponse({
      title: pin?.title ?? null,
      author: pin?.user?.username ?? null,
      medias: [mediaItem(video, 'video'), mediaItem(image, 'image')],
    });
  }

  async function twitter(url) {
    const data = await socialDownload('twitter', 'twitter', normalizeTwitterUrl(url));
    const payload = data?.result && typeof data.result === 'object'
      ? data.result
      : data?.data && typeof data.data === 'object'
        ? data.data
        : data;
    const rawVariants = Array.isArray(payload)
      ? payload
      : payload?.url ?? payload?.urls ?? payload?.medias ?? payload?.media ?? payload?.video;
    const variants = Array.isArray(rawVariants) ? rawVariants : rawVariants ? [rawVariants] : [];
    const medias = variants.flatMap((entry) => {
      if (typeof entry === 'string') {
        return [mediaItem(entry, inferMediaType(entry), 'X/Twitter media')];
      }
      if (!entry || typeof entry !== 'object') return [];

      const hint = entry.type ?? entry.mimeType ?? entry.mimetype;
      const directUrl = entry.url
        ?? entry.download_url
        ?? entry.downloadUrl
        ?? entry.media_url_https
        ?? entry.media_url
        ?? entry.src;
      if (isMediaUrl(directUrl)) {
        return [mediaItem(directUrl, inferMediaType(directUrl, hint), entry.quality ?? entry.label ?? 'X/Twitter media')];
      }

      return Object.entries(entry)
        .filter(([, value]) => isMediaUrl(value))
        .map(([quality, value]) => mediaItem(value, inferMediaType(value, hint), quality.toUpperCase()));
    });
    return buildResponse({
      title: payload?.title ?? data?.title ?? null,
      author: payload?.creator ?? payload?.author ?? data?.creator ?? null,
      medias,
    });
  }

  async function capcut(url) {
    const data = await socialDownload(
      'capcut',
      'capcut',
      normalizeAllowedUrl(url, ['capcut.com'], 'Masukkan URL template atau video CapCut yang valid.'),
    );
    const video = data?.originalVideoUrl ?? data?.videoUrl ?? data?.video;
    return buildResponse({
      title: data?.title ?? null,
      author: data?.authorName ?? null,
      medias: [mediaItem(video, 'video', 'CapCut video')],
    });
  }

  return Object.freeze({ tiktok, youtube, youtubeMp3, instagram, pinterest, capcut, twitter });
}
