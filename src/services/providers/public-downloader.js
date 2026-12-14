import { createProviderHttpClient } from './http.js';

const USER_AGENT = 'SkyVerseDownloader/1.0 (+WhatsApp bot)';
const DEFAULT_SOCIAL_API_BASE = 'https://backend1.tioo.eu.org';
const DEFAULT_SOCIAL_API_FALLBACK_BASE = 'https://backend4.tioo.eu.org';
const DEFAULT_SOCIAL_API_THIRD_BASE = 'https://backend3.tioo.eu.org';
const DEFAULT_TIKWM_API = 'https://www.tikwm.com/api/';
const DEFAULT_TIKTOK_WORKER_API = 'https://tdownv4.sl-bjs.workers.dev/';

export function normalizeYouTubeUrl(value) {
  let parsed;
  try { parsed = new URL(String(value)); }
  catch { throw new Error('Masukkan URL YouTube yang valid.'); }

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
  if (!['http:', 'https:'].includes(parsed.protocol) || !allowed) throw new Error(message);
  return parsed.toString();
}

function normalizeInstagramUrl(value) {
  const url = normalizeAllowedUrl(value, ['instagram.com'], 'Masukkan URL postingan atau Reel Instagram yang valid.');
  if (!/^\/(?:p|reel|reels|tv)\/[A-Za-z0-9_-]+\/?/i.test(new URL(url).pathname)) {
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

function hasMediaUrl(value, seen = new Set()) {
  if (isMediaUrl(value)) return true;
  if (!value || typeof value !== 'object' || seen.has(value)) return false;
  seen.add(value);
  return Object.values(value).some((child) => hasMediaUrl(child, seen));
}

function collectDownloadCandidates(value, path = [], output = [], seen = new Set()) {
  if (isMediaUrl(value)) {
    const keyPath = path.join('.').toLowerCase();
    if (!/(?:avatar|thumbnail|cover|profile|icon|share.?url|webpage)/i.test(keyPath)) {
      output.push({ url: value, path: keyPath });
    }
    return output;
  }
  if (!value || typeof value !== 'object' || seen.has(value)) return output;
  seen.add(value);
  for (const [key, child] of Object.entries(value)) {
    collectDownloadCandidates(child, [...path, key], output, seen);
  }
  return output;
}

function normalizeGenericSocial(data, label) {
  const rows = collectDownloadCandidates(data).slice(0, 10);
  const medias = rows.map(({ url, path }) => {
    const image = /image|photo|picture|images/.test(path)
      || /\.(?:jpe?g|png|webp|gif)(?:[?#]|$)/i.test(url);
    const audio = /audio|music|mp3|m4a/.test(path)
      || /\.(?:mp3|m4a|aac|ogg|opus)(?:[?#]|$)/i.test(url);
    return mediaItem(url, image ? 'image' : audio ? 'audio' : 'video');
  });
  return buildResponse({ title: data?.title ?? label, author: data?.author ?? data?.creator ?? null, medias });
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

function collectDouyinImageUrls(value, output = [], seen = new Set(), inImageCollection = false) {
  if (typeof value === 'string') {
    if (inImageCollection && isMediaUrl(value)) output.push(value);
    return output;
  }
  if (!value || typeof value !== 'object' || seen.has(value)) return output;
  seen.add(value);

  if (Array.isArray(value)) {
    for (const item of value) collectDouyinImageUrls(item, output, seen, inImageCollection);
    return output;
  }

  for (const [key, child] of Object.entries(value)) {
    const normalizedKey = key.toLowerCase();
    if (/^(images?|image_list|image_urls|photos?|photo_list|photo_urls)$/.test(normalizedKey)) {
      collectDouyinImageUrls(child, output, seen, true);
    } else if (inImageCollection && /^(url|src|origin|download_url|image_url|imageurl)$/.test(normalizedKey)) {
      collectDouyinImageUrls(child, output, seen, true);
    } else if (!inImageCollection && child && typeof child === 'object') {
      collectDouyinImageUrls(child, output, seen, false);
    }
  }
  return output;
}

export function normalizeDouyinResponse(response, sourceUrl) {
  const data = response?.data ?? response?.result ?? response;
  const isPhotoPost = new URL(sourceUrl).pathname.split('/').includes('note');
  const title = data?.title ?? response?.title ?? 'Douyin';
  const author = data?.author?.nickname ?? data?.author?.name ?? data?.author ?? null;
  const imageUrls = [...new Set(collectDouyinImageUrls(data))];

  if (isPhotoPost) {
    if (!imageUrls.length) {
      throw new Error('Postingan Douyin ini terdeteksi sebagai foto, tetapi provider tidak menyediakan URL gambar. Media tidak dikirim agar tidak menjadi file video rusak.');
    }
    return buildResponse({ title, author, medias: imageUrls.map((url) => mediaItem(url, 'image')) });
  }

  const links = Array.isArray(data?.links) ? data.links : [];
  const videoUrl = links.find((item) => isMediaUrl(item?.url))?.url
    ?? [data?.video_url, data?.videoUrl, data?.video, data?.download_url].find(isMediaUrl);
  if (!videoUrl) {
    if (imageUrls.length) {
      return buildResponse({ title, author, medias: imageUrls.map((url) => mediaItem(url, 'image')) });
    }
    throw new Error('Provider Douyin tidak mengembalikan tautan video yang valid.');
  }
  return buildResponse({ title, author, medias: [mediaItem(videoUrl, 'video')] });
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
  fallbackBaseUrl = DEFAULT_SOCIAL_API_FALLBACK_BASE,
  thirdBaseUrl = DEFAULT_SOCIAL_API_THIRD_BASE,
  tikwmUrl = DEFAULT_TIKWM_API,
  tiktokWorkerUrl = DEFAULT_TIKTOK_WORKER_API,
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
  const apiBases = [...new Set([baseUrl, fallbackBaseUrl, thirdBaseUrl]
    .map((value) => String(value ?? '').replace(/\/+$/, ''))
    .filter(Boolean))];

  async function socialDownload(provider, endpoint, sourceUrl, {
    timeoutMs = 45_000,
    retries = 2,
    serverIndexes = null,
  } = {}) {
    const failures = [];
    const selectedBases = Array.isArray(serverIndexes)
      ? serverIndexes.map((index) => apiBases[index]).filter(Boolean)
      : apiBases;
    for (const [index, apiBase] of selectedBases.entries()) {
      try {
        const url = withUrl(apiBase + '/api/downloader/' + endpoint, sourceUrl);
        const data = await requestJson(client, 'social-api:' + provider + ':' + index, url, {
          timeoutMs,
          retries,
          validate: (value) => Boolean(value && typeof value === 'object'),
        });
        apiError(data, provider);
        return data;
      } catch (error) {
        failures.push(error);
      }
    }
    throw new Error(provider + ': semua server API gratis gagal (' + failures.map((error) => String(error?.message ?? error).slice(0, 120)).join(' | ') + ').');
  }

  const TIKTOK_PROVIDER_TIMEOUT_MS = 15_000;

  async function tikwm(url) {
    const endpoint = withUrl(tikwmUrl, url);
    endpoint.searchParams.set('hd', '1');
    return normalizeTikwm(await requestJson(client, 'tikwm', endpoint, {
      timeoutMs: TIKTOK_PROVIDER_TIMEOUT_MS,
      retries: 0,
    }));
  }

  async function tiktokWorker(sourceUrl) {
    const endpoint = new URL(tiktokWorkerUrl);
    endpoint.searchParams.set('down', sourceUrl);
    const data = await requestJson(client, 'tiktok-worker', endpoint, {
      timeoutMs: TIKTOK_PROVIDER_TIMEOUT_MS,
      retries: 0,
    });
    apiError(data, 'TikTok Worker');
    const item = data?.data ?? data?.result ?? data;
    const video = item?.download_url ?? item?.video_url ?? item?.video ?? item?.play ?? item?.hdplay;
    const audio = item?.audio_url ?? item?.music_url ?? item?.music;
    const images = Array.isArray(item?.images) ? item.images : [];
    return buildResponse({
      title: item?.title ?? 'TikTok',
      author: item?.author?.nickname ?? item?.author?.username ?? item?.author ?? null,
      medias: [
        mediaItem(video, 'video'),
        mediaItem(audio, 'audio'),
        ...images.map((image) => mediaItem(typeof image === 'string' ? image : image?.url, 'image')),
      ],
    });
  }

  async function tiktok(url) {
    const sourceUrl = normalizeAllowedUrl(url, ['tiktok.com'], 'Masukkan URL video TikTok publik yang valid.');
    const providers = [
      ['tikwm', () => tikwm(sourceUrl)],
      ['sl-bjs-worker', () => tiktokWorker(sourceUrl)],
      ['btch-primary', () => socialDownload('tiktok', 'tiktok', sourceUrl, {
        timeoutMs: TIKTOK_PROVIDER_TIMEOUT_MS,
        retries: 0,
        serverIndexes: [0],
      }).then((data) => normalizeGenericSocial(data, 'TikTok'))],
      ['btch-fallback', () => socialDownload('tiktok-fallback', 'ttdl', sourceUrl, {
        timeoutMs: TIKTOK_PROVIDER_TIMEOUT_MS,
        retries: 0,
        serverIndexes: [Math.min(1, apiBases.length - 1)],
      }).then((data) => normalizeGenericSocial(data, 'TikTok'))],
    ];
    const failures = [];
    for (const [name, run] of providers) {
      try {
        return await run();
      } catch (error) {
        failures.push(name + ': ' + String(error?.message ?? error).slice(0, 140));
      }
    }
    throw new Error('TikTok: semua provider gratis gagal. ' + failures.join(' | '));
  }

  async function instagram(url) {
    const data = await socialDownload('instagram', 'igdl', normalizeInstagramUrl(url));
    const rows = Array.isArray(data) ? data : Array.isArray(data?.result) ? data.result : Array.isArray(data?.data) ? data.data : [data];
    const medias = rows.flatMap((row) => {
      const candidate = row?.url ?? row?.download_url ?? row?.video;
      const type = row?.type === 'image' || /\.(jpe?g|png|webp)(?:[?#]|$)/i.test(String(candidate)) ? 'image' : 'video';
      return [mediaItem(candidate, type, 'Instagram media')];
    });
    return buildResponse({
      title: rows[0]?.title ?? null,
      author: rows[0]?.creator ?? rows[0]?.author ?? null,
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
    const variants = Array.isArray(data?.url) ? data.url : Array.isArray(data?.result?.url) ? data.result.url : [];
    const medias = variants.flatMap((entry) => {
      if (typeof entry === 'string') return [mediaItem(entry, 'video')];
      if (!entry || typeof entry !== 'object') return [];
      return Object.entries(entry)
        .filter(([, value]) => isMediaUrl(value))
        .map(([quality, value]) => mediaItem(value, 'video', quality.toUpperCase()));
    });
    return buildResponse({ title: data?.title ?? null, author: data?.creator ?? null, medias });
  }

  async function facebook(url) {
    const sourceUrl = normalizeAllowedUrl(url, ['facebook.com', 'fb.watch'], 'Masukkan URL video Facebook publik yang valid.');
    const data = await socialDownload('facebook', 'fbdown', sourceUrl);
    return normalizeGenericSocial(data, 'Facebook');
  }

  async function threads(url) {
    const sourceUrl = normalizeAllowedUrl(url, ['threads.net'], 'Masukkan URL postingan Threads publik yang valid.');
    const data = await socialDownload('threads', 'threads', sourceUrl);
    return normalizeGenericSocial(data, 'Threads');
  }

  async function snackvideo(url) {
    const sourceUrl = normalizeAllowedUrl(url, ['snackvideo.com', 'sck.io'], 'Masukkan URL SnackVideo publik yang valid.');
    const data = await socialDownload('snackvideo', 'snackvideo', sourceUrl);
    return normalizeGenericSocial(data, 'SnackVideo');
  }

  async function rednote(url) {
    const sourceUrl = normalizeAllowedUrl(url, ['xiaohongshu.com', 'xhslink.com'], 'Masukkan URL RedNote publik yang valid.');
    const data = await socialDownload('rednote', 'rednote', sourceUrl);
    return normalizeGenericSocial(data, 'RedNote');
  }

  async function douyin(url) {
    const sourceUrl = normalizeAllowedUrl(url, ['douyin.com', 'iesdouyin.com'], 'Masukkan URL video atau foto Douyin publik yang valid.');
    const data = await socialDownload('douyin', 'douyin', sourceUrl);
    return normalizeDouyinResponse(data, sourceUrl);
  }

  async function kuaishou(url) {
    const sourceUrl = normalizeAllowedUrl(url, ['kuaishou.com'], 'Masukkan URL video Kuaishou publik yang valid.');
    const data = await socialDownload('kuaishou', 'kuaishou', sourceUrl);
    return normalizeGenericSocial(data, 'Kuaishou');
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

  return Object.freeze({ tiktok, youtube, youtubeMp3, instagram, pinterest, capcut, twitter, facebook, threads, snackvideo, rednote, douyin, kuaishou, getStatus: client.getStatus });
}
