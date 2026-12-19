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
  const failed = data?.status === false || data?.success === false || data?.ok === false
    || String(data?.status ?? '').toLowerCase() === 'error';
  if (failed) {
    const detail = data?.message ?? data?.msg ?? data?.error?.message ?? data?.error;
    throw new Error(provider + ': ' + String(detail ?? 'Provider menolak permintaan.'));
  }
}

function mediaItem(url, type = 'video', label = null) {
  if (!isMediaUrl(url)) return null;
  let extension = '';
  try { extension = new URL(url).pathname.toLowerCase().match(/\.([a-z0-9]{2,5})$/)?.[1] ?? ''; } catch {}
  const mimeByExtension = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
    mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', opus: 'audio/ogg; codecs=opus',
    wav: 'audio/wav', flac: 'audio/flac', mp4: 'video/mp4', m4v: 'video/mp4',
    webm: 'video/webm', mov: 'video/quicktime',
  };
  const fallbackMime = type === 'image' ? 'image/jpeg' : type === 'audio' ? 'audio/mpeg' : 'video/mp4';
  return {
    label: label ?? (type === 'image' ? 'Image' : type === 'audio' ? 'Audio' : 'Video'),
    type,
    mimeType: mimeByExtension[extension] ?? fallbackMime,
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

function unwrapProviderData(response) {
  let value = response;
  for (let depth = 0; depth < 3; depth += 1) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      if (value.result && typeof value.result === 'object') value = value.result;
      else if (value.data && typeof value.data === 'object') value = value.data;
      else break;
    } else break;
  }
  return value;
}

export function normalizeTikTokResponse(response, sourceUrl) {
  const data = unwrapProviderData(response);
  const rows = collectDownloadCandidates(data);
  const imageRows = rows.filter(({ path, url }) =>
    /(?:images?|photos?|image_post_info|photo_images|image_list)/i.test(path)
      || /\.(?:jpe?g|png|webp|gif)(?:[?#]|$)/i.test(url));
  const audioRows = rows.filter(({ path, url }) =>
    /(?:audio|music|mp3|m4a)/i.test(path)
      || /\.(?:mp3|m4a|aac|ogg|opus)(?:[?#]|$)/i.test(url));
  const videoRows = rows.filter(({ path, url }) =>
    /(?:video|play|download|hdplay|wmplay)/i.test(path)
      && !/(?:audio|music|thumbnail|cover)/i.test(path)
      || /\.(?:mp4|webm|mov|mkv)(?:[?#]|$)/i.test(url));
  const photoPost = /\/(?:photo|photos)\//i.test(new URL(sourceUrl).pathname)
    || (imageRows.length > 0 && videoRows.length === 0);

  if (photoPost) {
    const images = [...new Set(imageRows.map((row) => row.url))];
    if (!images.length) {
      throw new Error('TikTok slideshow terdeteksi, tetapi provider tidak mengembalikan URL foto yang valid.');
    }
    return buildResponse({
      title: data?.title ?? data?.desc ?? 'TikTok Slideshow',
      author: data?.author?.nickname ?? data?.author?.unique_id ?? data?.creator ?? null,
      medias: images.map((url) => mediaItem(url, 'image')),
    });
  }

  const preferredVideo = [...videoRows].sort((a, b) => {
    const score = (path) => /hdplay|high|original/i.test(path) ? 3 : /play|video/i.test(path) ? 2 : /download/i.test(path) ? 1 : 0;
    return score(b.path) - score(a.path);
  })[0]?.url;
  const preferredAudio = audioRows[0]?.url;
  if (!preferredVideo) {
    throw new Error('Provider TikTok tidak mengembalikan URL video yang valid.');
  }
  const normalized = buildResponse({
    title: data?.title ?? data?.desc ?? 'TikTok',
    author: data?.author?.nickname ?? data?.author?.unique_id ?? data?.creator ?? null,
    medias: [mediaItem(preferredVideo, 'video'), mediaItem(preferredAudio, 'audio')],
  });
  return {
    result: {
      ...normalized.result,
      video: preferredVideo,
      audio: preferredAudio ?? null,
    },
  };
}

export function normalizePinterestResponse(response) {
  const pin = unwrapProviderData(response);
  const rows = collectDownloadCandidates(pin);
  const videoRows = rows.filter(({ path, url }) =>
    /(?:video|videos|download|play|format)/i.test(path)
      && !/(?:thumbnail|cover|avatar)/i.test(path)
      || /\.(?:mp4|webm|mov|mkv)(?:[?#]|$)/i.test(url));
  const preferredVideoKeys = [
    pin?.video_url,
    pin?.videos?.video_list?.V_1080P?.url,
    pin?.videos?.video_list?.V_720P?.url,
    pin?.videos?.video_list?.V_480P?.url,
    pin?.videos?.video_list?.V_360P?.url,
  ];
  const video = preferredVideoKeys.find(isMediaUrl)
    ?? videoRows.sort((a, b) => {
      const score = (path) => /1080|original|hd/i.test(path) ? 4 : /720/i.test(path) ? 3 : /480/i.test(path) ? 2 : 1;
      return score(b.path) - score(a.path);
    })[0]?.url;

  let imageUrls = [];
  if (Array.isArray(pin?.images)) {
    imageUrls = pin.images.map((item) => typeof item === 'string' ? item : item?.url ?? item?.src);
  } else if (pin?.images && typeof pin.images === 'object') {
    const preferredImageKeys = ['orig', 'original', '736x', '564x', '474x', '600x315', '170x'];
    const preferredImage = preferredImageKeys
      .map((key) => pin.images[key]?.url ?? pin.images[key]?.src)
      .find(isMediaUrl);
    if (preferredImage) imageUrls = [preferredImage];
  }
  if (!imageUrls.length) {
    const fallbackImage = pin?.image_url ?? pin?.image;
    if (isMediaUrl(fallbackImage)) imageUrls = [fallbackImage];
  }
  if (!imageUrls.length) {
    imageUrls = rows
      .filter(({ path, url }) => /(?:images?|photos?|image_url)/i.test(path)
        || /\.(?:jpe?g|png|webp|gif)(?:[?#]|$)/i.test(url))
      .map(({ url }) => url);
  }
  imageUrls = [...new Set(imageUrls.filter(isMediaUrl))];

  const isVideo = pin?.is_video === true || Boolean(video);
  const medias = isVideo && video
    ? [mediaItem(video, 'video')]
    : imageUrls.map((url) => mediaItem(url, 'image'));
  return buildResponse({
    title: pin?.title ?? pin?.name ?? 'Pinterest',
    author: pin?.user?.username ?? pin?.author ?? null,
    medias,
  });
}

export function createPublicDownloaderProvider({
  baseUrl = DEFAULT_SOCIAL_API_BASE,
  fallbackBaseUrl = DEFAULT_SOCIAL_API_FALLBACK_BASE,
  thirdBaseUrl = DEFAULT_SOCIAL_API_THIRD_BASE,
  tikwmUrl = DEFAULT_TIKWM_API,
  tiktokWorkerUrl = DEFAULT_TIKTOK_WORKER_API,
  fetchImpl = globalThis.fetch,
  httpOptions = {},
  keyedProvider = null,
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
      ['btch-ttdl-primary', () => socialDownload('tiktok-ttdl', 'ttdl', sourceUrl, {
        timeoutMs: TIKTOK_PROVIDER_TIMEOUT_MS,
        retries: 0,
        serverIndexes: [0],
      }).then((data) => normalizeTikTokResponse(data, sourceUrl))],
      ['btch-ttdl-fallback', () => socialDownload('tiktok-ttdl-fallback', 'ttdl', sourceUrl, {
        timeoutMs: TIKTOK_PROVIDER_TIMEOUT_MS,
        retries: 0,
        serverIndexes: [Math.min(1, apiBases.length - 1)],
      }).then((data) => normalizeTikTokResponse(data, sourceUrl))],
      ['btch-ttdl-third', () => socialDownload('tiktok-ttdl-third', 'ttdl', sourceUrl, {
        timeoutMs: TIKTOK_PROVIDER_TIMEOUT_MS,
        retries: 0,
        serverIndexes: [Math.max(0, apiBases.length - 1)],
      }).then((data) => normalizeTikTokResponse(data, sourceUrl))],
    ];
    const failures = [];
    if (keyedProvider?.isConfigured()) {
      try { return await keyedProvider.tiktok(sourceUrl); }
      catch (error) { failures.push('API Key: ' + String(error?.message ?? error).slice(0, 160)); }
    }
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
    const sourceUrl = normalizeInstagramUrl(url);
    let keyedFailure = null;
    if (keyedProvider?.isConfigured()) {
      try { return await keyedProvider.instagram(sourceUrl); }
      catch (error) { keyedFailure = String(error?.message ?? error).slice(0, 180); }
    }
    try {
      const data = await socialDownload('instagram', 'igdl', sourceUrl);
      const payload = unwrapProviderData(data);
      const rows = Array.isArray(payload)
        ? payload
        : [payload?.medias, payload?.items, payload?.results].find(Array.isArray) ?? [payload];
      const medias = rows.flatMap((row) => {
        if (!row || typeof row !== 'object') return [];
        if (row.status === false || row.success === false) return [];
        const candidates = [
          row.url, row.download_url, row.video, row.video_url, row.image, row.image_url,
          ...(Array.isArray(row.urls) ? row.urls : []),
          ...(Array.isArray(row.images) ? row.images : []),
        ];
        return candidates.map((candidate) => {
          const mediaUrl = typeof candidate === 'string' ? candidate : candidate?.url ?? candidate?.download_url;
          const kind = String(row.type ?? row.kind ?? row.media_type ?? candidate?.type ?? '').toLowerCase();
          const isImage = /image|photo|picture/.test(kind)
            || /\.(?:jpe?g|png|webp|gif)(?:[?#]|$)/i.test(String(mediaUrl));
          return mediaItem(mediaUrl, isImage ? 'image' : 'video', 'Instagram media');
        });
      });
      return buildResponse({
        title: rows[0]?.title ?? payload?.title ?? null,
        author: rows[0]?.creator ?? rows[0]?.author ?? payload?.author ?? null,
        medias,
      });
    } catch (error) {
      if (keyedFailure) throw new Error('Instagram: provider utama gagal (' + keyedFailure + '); provider publik gagal (' + String(error?.message ?? error).slice(0, 220) + ').');
      throw error;
    }
  }


  const NEWISTY_BASE_URL = 'https://newisty.com/api';
  const SAVEDOCK_MCP_URL = 'https://mcp.savedock.pro/mcp';

  async function newistyRequest(path, { method = 'GET', body, timeoutMs = 12_000 } = {}) {
    const url = new URL(NEWISTY_BASE_URL + path);
    const options = {
      method,
      timeoutMs,
      retries: 0,
      headers: method === 'POST'
        ? { 'content-type': 'application/json', accept: 'application/json' }
        : { accept: 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      validate: (value) => Boolean(value && typeof value === 'object'),
    };
    const data = await requestJson(client, 'newisty-youtube', url, options);
    apiError(data, 'Newisty');
    return data;
  }

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  async function newistyYoutube(sourceUrl, format) {
    const info = await newistyRequest('/video-downloader/info', {
      method: 'POST',
      body: { url: sourceUrl },
    });
    const metadata = info?.data ?? info?.result ?? {};
    const started = await newistyRequest('/video-downloader/start', {
      method: 'POST',
      body: { url: sourceUrl, format },
    });
    const job = started?.data ?? started?.result ?? started;
    let downloadUrl = job?.download_url ?? job?.url ?? null;

    if (job?.mode === 'direct' && downloadUrl) {
      downloadUrl = normalizeAllowedUrl(downloadUrl, ['newisty.com'], 'Newisty mengembalikan URL download yang tidak diizinkan.');
    } else {
      const jobId = job?.job_id ?? job?.jobId ?? job?.id;
      if (!jobId || !/^[A-Za-z0-9_-]{8,128}$/.test(String(jobId))) {
        throw new Error('Newisty tidak mengembalikan job ID yang valid.');
      }

      let completed = false;
      let lastState = 'queued';
      // Newisty documents early 404s while the worker is picking up a job.
      const pollDeadline = Date.now() + 25_000;
      for (let attempt = 0; attempt < 16 && Date.now() < pollDeadline; attempt += 1) {
        if (attempt > 0) await sleep(Math.min(2_000, Math.max(0, pollDeadline - Date.now())));
        try {
          const progress = await newistyRequest('/video-downloader/progress/' + encodeURIComponent(jobId), {
            timeoutMs: 5_000,
          });
          const state = progress?.data ?? progress?.result ?? progress;
          lastState = String(state?.status ?? lastState).toLowerCase();
          if (lastState === 'failed') {
            throw new Error(String(state?.message ?? 'Proses download Newisty gagal.'));
          }
          if (lastState === 'done') {
            completed = true;
            break;
          }
        } catch (error) {
          if (error?.status === 404 || /HTTP 404/.test(String(error?.message ?? ''))) continue;
          throw error;
        }
      }
      if (!completed) throw new Error('Newisty timeout saat menunggu hasil download (status terakhir: ' + lastState + ').');
      downloadUrl = NEWISTY_BASE_URL + '/video-downloader/download/' + encodeURIComponent(jobId);
    }

    if (!isMediaUrl(downloadUrl)) throw new Error('Newisty tidak memberikan URL file hasil download.');
    return {
      title: metadata?.title ?? 'YouTube',
      author: metadata?.uploader ?? metadata?.author ?? null,
      url: downloadUrl,
    };
  }

  function parseMcpPayload(responseText, contentType) {
    if (/text\/event-stream/i.test(contentType)) {
      const rows = responseText.split(/\r?\n/).filter((line) => line.startsWith('data:'));
      for (let index = rows.length - 1; index >= 0; index -= 1) {
        const raw = rows[index].slice(5).trim();
        if (!raw || raw === '[DONE]') continue;
        try { return JSON.parse(raw); } catch {}
      }
      throw new Error('SaveDock MCP mengirim event stream tanpa payload JSON.');
    }
    return JSON.parse(responseText);
  }

  async function saveDockMcpRequest(payload, sessionId = null) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('SaveDock MCP timeout.')), 7_000);
    try {
      const headers = {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      };
      if (sessionId) headers['mcp-session-id'] = sessionId;
      const response = await fetchImpl(SAVEDOCK_MCP_URL, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      const text = await response.text();
      if (text.length > 1024 * 1024) throw new Error('SaveDock MCP response melewati batas ukuran.');
      if (!response.ok) throw new Error('SaveDock MCP HTTP ' + response.status + (text ? ': ' + text.slice(0, 180) : '.'));
      if (!text.trim()) return { result: null, sessionId: response.headers.get('mcp-session-id') ?? sessionId };
      return {
        result: parseMcpPayload(text, response.headers.get('content-type') ?? ''),
        sessionId: response.headers.get('mcp-session-id') ?? sessionId,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  function mcpResultObject(result) {
    if (!result) return {};
    if (result.structuredContent && typeof result.structuredContent === 'object') return result.structuredContent;
    const textBlocks = Array.isArray(result.content) ? result.content.filter((item) => item?.type === 'text').map((item) => item.text) : [];
    for (const text of textBlocks) {
      try {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === 'object') return parsed;
      } catch {}
    }
    return result;
  }

  function findNamedUrl(value, preferredKeys = ['download_url', 'downloadUrl', 'video_url', 'videoUrl', 'url']) {
    const preferred = new Set(preferredKeys.map((key) => key.toLowerCase()));
    const seen = new Set();
    function visit(item, key = '') {
      if (typeof item === 'string') {
        if (preferred.has(key.toLowerCase()) && isMediaUrl(item)) return item;
        if (key.toLowerCase() === 'text') return item.match(/https?:\/\/[^\s<>"']+/i)?.[0] ?? null;
        return null;
      }
      if (!item || typeof item !== 'object' || seen.has(item)) return null;
      seen.add(item);
      for (const [childKey, child] of Object.entries(item)) {
        if (preferred.has(childKey.toLowerCase())) {
          const found = visit(child, childKey);
          if (found) return found;
        }
      }
      for (const [childKey, child] of Object.entries(item)) {
        const found = visit(child, childKey);
        if (found) return found;
      }
      return null;
    }
    return visit(value);
  }

  function makeMcpToolArgs(tool, sourceUrl, quality, jobId = null) {
    const schema = tool?.inputSchema ?? {};
    const properties = schema.properties ?? {};
    const required = Array.isArray(schema.required) ? schema.required : [];
    const args = {};
    for (const [name, definition] of Object.entries(properties)) {
      const key = name.toLowerCase();
      if (/(job.?id|download.?id|^id$)/.test(key) && jobId) args[name] = jobId;
      else if (/(url|link|video)/.test(key)) args[name] = sourceUrl;
      else if (/(quality|format|resolution)/.test(key)) {
        const allowed = Array.isArray(definition?.enum) ? definition.enum : [];
        args[name] = allowed.find((value) => String(value).toLowerCase() === quality)
          ?? allowed.find((value) => /best|highest|720|mp4|audio|mp3/i.test(String(value)))
          ?? (quality === 'audio-mp3' ? 'audio' : 'best');
      }
    }
    const missing = required.filter((name) => args[name] === undefined);
    if (missing.length) throw new Error('SaveDock MCP memerlukan parameter yang belum didukung: ' + missing.join(', '));
    return args;
  }

  async function saveDockYoutube(sourceUrl, quality) {
    let sessionId = null;
    let id = 1;
    const initialized = await saveDockMcpRequest({
      jsonrpc: '2.0',
      id: id++,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'SkyVerse', version: '1.0.0' },
      },
    });
    sessionId = initialized.sessionId;
    await saveDockMcpRequest({
      jsonrpc: '2.0',
      method: 'notifications/initialized',
      params: {},
    }, sessionId);
    const listed = await saveDockMcpRequest({
      jsonrpc: '2.0',
      id: id++,
      method: 'tools/list',
      params: {},
    }, sessionId);
    sessionId = listed.sessionId ?? sessionId;
    const tools = listed.result?.result?.tools ?? listed.result?.tools ?? [];
    const downloadTool = tools.find((tool) => tool.name === 'download_video');
    const statusTool = tools.find((tool) => tool.name === 'get_download_status');
    if (!downloadTool) throw new Error('SaveDock MCP tidak menyediakan tool download_video.');

    const callTool = async (tool, args) => {
      const response = await saveDockMcpRequest({
        jsonrpc: '2.0',
        id: id++,
        method: 'tools/call',
        params: { name: tool.name, arguments: args },
      }, sessionId);
      sessionId = response.sessionId ?? sessionId;
      if (response.result?.error) throw new Error(String(response.result.error.message ?? 'SaveDock MCP tool gagal.'));
      return mcpResultObject(response.result?.result ?? response.result);
    };

    let output = await callTool(downloadTool, makeMcpToolArgs(downloadTool, sourceUrl, quality));
    let downloadUrl = findNamedUrl(output);
    const jobId = output?.job_id ?? output?.jobId ?? output?.id;
    if (!downloadUrl && jobId && statusTool) {
      const statusArgs = makeMcpToolArgs(statusTool, sourceUrl, quality, jobId);
      for (const key of Object.keys(statusArgs)) {
        if (/(id|job)/i.test(key)) statusArgs[key] = jobId;
      }
      const statusDeadline = Date.now() + 18_000;
      for (let attempt = 0; attempt < 8 && !downloadUrl && Date.now() < statusDeadline; attempt += 1) {
        await sleep(Math.min(2_000, Math.max(0, statusDeadline - Date.now())));
        output = await callTool(statusTool, statusArgs);
        downloadUrl = findNamedUrl(output);
        const state = String(output?.status ?? '').toLowerCase();
        if (['failed', 'error', 'cancelled'].includes(state)) {
          throw new Error(String(output?.message ?? 'SaveDock download gagal.'));
        }
      }
    }
    if (!downloadUrl) throw new Error('SaveDock MCP tidak mengembalikan tautan download yang valid.');
    return downloadUrl;
  }

  async function youtube(url) {
    const sourceUrl = normalizeYouTubeUrl(url);
    const failures = [];
    if (keyedProvider?.hasFastSaver()) {
      try { return await keyedProvider.youtube(sourceUrl, '720p'); }
      catch (error) { failures.push('FastSaver: ' + String(error?.message ?? error).slice(0, 160)); }
    }
    try {
      const data = await socialDownload('youtube', 'youtube', sourceUrl);
      const video = data?.mp4 ?? data?.video ?? data?.url;
      const response = buildResponse({
        title: data?.title ?? 'YouTube',
        author: data?.author ?? null,
        medias: [mediaItem(video, 'video', 'MP4 Video')],
      });
      return { result: { ...response.result, video } };
    } catch (error) {
      failures.push('provider utama: ' + String(error?.message ?? error).slice(0, 160));
    }
    try {
      const item = await newistyYoutube(sourceUrl, 'best-mp4');
      return { result: { title: item.title, author: item.author, video: item.url, medias: [mediaItem(item.url, 'video', 'MP4 Video')] } };
    } catch (error) {
      failures.push('Newisty: ' + String(error?.message ?? error).slice(0, 160));
    }
    try {
      const video = await saveDockYoutube(sourceUrl, 'best');
      return { result: { title: 'YouTube', video, medias: [mediaItem(video, 'video', 'MP4 Video')] } };
    } catch (error) {
      failures.push('SaveDock: ' + String(error?.message ?? error).slice(0, 160));
    }
    throw new Error('YouTube: semua provider gagal. ' + failures.join(' | '));
  }

  async function youtubeMp3(url) {
    const sourceUrl = normalizeYouTubeUrl(url);
    const failures = [];
    if (keyedProvider?.hasFastSaver()) {
      try { return await keyedProvider.youtubeMp3(sourceUrl); }
      catch (error) { failures.push('FastSaver: ' + String(error?.message ?? error).slice(0, 160)); }
    }
    try {
      const data = await socialDownload('youtube-mp3', 'youtube', sourceUrl);
      const audio = data?.mp3 ?? data?.audio;
      if (!isMediaUrl(audio)) throw new Error('Provider utama tidak mengembalikan tautan audio MP3.');
      return { result: { audio, medias: [mediaItem(audio, 'audio', 'MP3 Audio')] } };
    } catch (error) {
      failures.push('provider utama: ' + String(error?.message ?? error).slice(0, 160));
    }
    try {
      const item = await newistyYoutube(sourceUrl, 'audio-mp3');
      return { result: { audio: item.url, medias: [mediaItem(item.url, 'audio', 'MP3 Audio')] } };
    } catch (error) {
      failures.push('Newisty: ' + String(error?.message ?? error).slice(0, 160));
    }
    try {
      const audio = await saveDockYoutube(sourceUrl, 'audio-mp3');
      return { result: { audio, medias: [mediaItem(audio, 'audio', 'MP3 Audio')] } };
    } catch (error) {
      failures.push('SaveDock: ' + String(error?.message ?? error).slice(0, 160));
    }
    throw new Error('YouTube MP3: semua provider gagal. ' + failures.join(' | '));
  }

  async function pinterest(url) {
    const sourceUrl = normalizePinterestUrl(url);
    let keyedFailure = null;
    if (keyedProvider?.isConfigured()) {
      try { return await keyedProvider.pinterest(sourceUrl); }
      catch (error) { keyedFailure = String(error?.message ?? error).slice(0, 180); }
    }
    try {
      const data = await socialDownload('pinterest', 'pinterest', sourceUrl);
      return normalizePinterestResponse(data);
    } catch (error) {
      if (keyedFailure) throw new Error('Pinterest: provider utama gagal (' + keyedFailure + '); provider publik gagal (' + String(error?.message ?? error).slice(0, 220) + ').');
      throw error;
    }
  }

  async function twitter(url) {
    const sourceUrl = normalizeTwitterUrl(url);
    if (keyedProvider?.isConfigured()) {
      try { return await keyedProvider.twitter(sourceUrl); } catch {}
    }
    const data = await socialDownload('twitter', 'twitter', sourceUrl);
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
    if (keyedProvider?.isConfigured()) {
      try { return await keyedProvider.facebook(sourceUrl); } catch {}
    }
    const data = await socialDownload('facebook', 'fbdown', sourceUrl);
    return normalizeGenericSocial(data, 'Facebook');
  }

  async function threads(url) {
    const sourceUrl = normalizeAllowedUrl(url, ['threads.net'], 'Masukkan URL postingan Threads publik yang valid.');
    const data = await socialDownload('threads', 'threads', sourceUrl);
    return normalizeGenericSocial(data, 'Threads');
  }

  async function dailymotion(url) {
    const sourceUrl = normalizeAllowedUrl(url, ['dailymotion.com', 'dai.ly'], 'Masukkan URL video Dailymotion publik yang valid.');
    if (!keyedProvider?.hasBoxland?.()) throw new Error('Dailymotion membutuhkan BOXLAND_API_KEY.');
    return keyedProvider.dailymotion(sourceUrl);
  }

  async function likee(url) {
    const sourceUrl = normalizeAllowedUrl(url, ['likee.video', 'likee.com'], 'Masukkan URL video Likee publik yang valid.');
    if (!new URL(sourceUrl).pathname.split('/').includes('v')) {
      throw new Error('Gunakan link berbagi Likee dengan format /v/.');
    }
    if (!keyedProvider?.hasFastSaver?.()) throw new Error('Likee membutuhkan FASTSAVER_API_KEY.');
    return keyedProvider.likee(sourceUrl);
  }

  async function instagramStory(url) {
    const sourceUrl = normalizeAllowedUrl(url, ['instagram.com'], 'Masukkan URL Instagram Story publik yang valid.');
    if (!/^\/stories\/[A-Za-z0-9._-]+\/\d+/i.test(new URL(sourceUrl).pathname)) {
      throw new Error('Gunakan URL Instagram Story dengan format /stories/username/id.');
    }
    if (!keyedProvider?.hasFastSaver?.()) throw new Error('Instagram Story membutuhkan FASTSAVER_API_KEY.');
    return keyedProvider.instagramStory(sourceUrl);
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

  return Object.freeze({ tiktok, youtube, youtubeMp3, instagram, instagramStory, pinterest, capcut, twitter, facebook, threads, dailymotion, likee, snackvideo, rednote, douyin, kuaishou, getStatus: () => [...client.getStatus(), ...(keyedProvider?.getStatus?.() ?? [])] });
}
