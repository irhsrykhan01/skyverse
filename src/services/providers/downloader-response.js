import { createHash } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';

const MAX_DOWNLOADER_VIDEO_BYTES = 180 * 1024 * 1024;
const COMPRESSED_VIDEO_TARGET_BYTES = 20 * 1024 * 1024;

function isMediaUrl(value) {
  return typeof value === 'string' && /^https?:\/\//i.test(value);
}


export function isPrivateAddress(address) {
  const version = isIP(address);
  if (version === 4) {
    const [a, b, c] = address.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && (b === 0 || b === 168 || (b === 88 && c === 99)))
      || (a === 198 && (b === 18 || b === 19 || b === 51))
      || (a === 203 && b === 0);
  }
  if (version === 6) {
    const value = address.toLowerCase().split('%')[0];
    if (value.startsWith('::ffff:')) {
      const mapped = value.slice(7);
      return isIP(mapped) === 4 ? isPrivateAddress(mapped) : true;
    }
    // Accept only global-unicast 2000::/3 addresses. Block special-purpose
    // ranges, documentation prefixes and IPv4 transition mechanisms.
    if (!/^[23]/.test(value)) return true;
    const [first, second = ''] = value.split(':');
    const secondHextet = second ? Number.parseInt(second, 16) : 0;
    if (first === '2001' && Number.isInteger(secondHextet) && secondHextet <= 0x01ff) return true;
    if (value.startsWith('2001:db8:') || value === '2001:db8'
      || value.startsWith('2002:') || first === '3fff') return true;
    return false;
  }
  return true;
}

export function createPinnedLookup(expectedHostname, addresses) {
  const expected = String(expectedHostname ?? '').toLowerCase().replace(/^\[|\]$/g, '');
  const pinned = (Array.isArray(addresses) ? addresses : []).map((item) => ({
    address: String(item?.address ?? ''),
    family: Number(item?.family) || isIP(String(item?.address ?? '')),
  })).filter((item) => item.address && item.family);

  return (hostname, options, callback) => {
    const requestedHost = String(hostname ?? '').toLowerCase().replace(/^\[|\]$/g, '');
    if (requestedHost !== expected || !pinned.length) {
      callback(Object.assign(new Error('DNS lookup tidak cocok dengan host yang divalidasi.'), { code: 'ENOTFOUND' }));
      return;
    }

    const family = typeof options === 'number' ? options : Number(options?.family) || 0;
    const matches = family ? pinned.filter((item) => item.family === family) : pinned;
    if (!matches.length) {
      callback(Object.assign(new Error('Tidak ada alamat IP tervalidasi untuk family yang diminta.'), { code: 'ENOTFOUND' }));
      return;
    }

    if (options && typeof options === 'object' && options.all) {
      callback(null, matches);
      return;
    }
    callback(null, matches[0].address, matches[0].family);
  };
}

async function validatePublicMediaUrl(value) {
  let parsed;
  try { parsed = new URL(value); } catch {
    throw Object.assign(new Error('URL media dari provider tidak valid.'), { retryable: false });
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw Object.assign(new Error('URL media harus menggunakan HTTP(S) tanpa kredensial.'), { retryable: false });
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname || hostname === 'localhost' || hostname.endsWith('.localhost')
    || hostname.endsWith('.local') || hostname.endsWith('.internal')
    || hostname.endsWith('.test') || hostname.endsWith('.invalid')) {
    throw Object.assign(new Error('Tujuan URL media lokal atau privat ditolak.'), { retryable: false });
  }

  const directIp = isIP(hostname);
  const addresses = directIp
    ? [{ address: hostname, family: directIp }]
    : await lookup(hostname, { all: true, verbatim: true }).catch(() => []);
  if (!addresses.length || addresses.some((item) => isPrivateAddress(item.address))) {
    throw Object.assign(new Error('Tujuan URL media tidak dapat diverifikasi sebagai alamat publik.'), { retryable: false });
  }
  return { parsed, addresses };
}

async function requestPinnedPublicMedia(parsed, addresses) {
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const transport = parsed.protocol === 'https:' ? https : http;
  const requestSignal = AbortSignal.timeout(45_000);

  return new Promise((resolve, reject) => {
    const request = transport.request(parsed, {
      method: 'GET',
      headers: { accept: 'image/*, video/*, audio/*, */*', 'accept-encoding': 'identity' },
      lookup: createPinnedLookup(hostname, addresses),
      signal: requestSignal,
      maxHeaderSize: 16 * 1024,
    }, (incoming) => {
      const status = Number(incoming.statusCode) || 502;
      if (status < 200 || status > 599) {
        incoming.destroy();
        reject(Object.assign(new Error('Provider mengirim status HTTP yang tidak valid.'), { retryable: false }));
        return;
      }

      const headers = new Headers();
      for (const [name, value] of Object.entries(incoming.headers)) {
        if (value === undefined || name === 'set-cookie') continue;
        headers.set(name, Array.isArray(value) ? value.join(', ') : String(value));
      }

      const body = [204, 205, 304].includes(status) ? null : Readable.toWeb(incoming);
      if (body === null) incoming.resume();
      resolve(new Response(body, { status, statusText: incoming.statusMessage, headers }));
    });
    request.once('error', reject);
    request.end();
  });
}

export async function fetchPublicMedia(value) {
  let currentUrl = value;
  for (let redirect = 0; redirect <= 3; redirect += 1) {
    const { parsed, addresses } = await validatePublicMediaUrl(currentUrl);
    const response = await requestPinnedPublicMedia(parsed, addresses);
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      await response.body?.cancel?.().catch?.(() => {});
      if (!location || redirect === 3) throw Object.assign(new Error('Redirect URL media terlalu banyak atau tidak valid.'), { retryable: false });
      currentUrl = new URL(location, parsed).toString();
      continue;
    }
    return response;
  }
  throw Object.assign(new Error('Redirect URL media tidak dapat diselesaikan.'), { retryable: false });
}

async function readBoundedMedia(response, maxBytes) {
  const declaredLength = Number(response.headers.get('content-length') ?? 0);
  if (declaredLength > maxBytes) {
    await response.body?.cancel?.().catch?.(() => {});
    throw Object.assign(new Error('Media provider terlalu besar untuk dikirim.'), { retryable: false });
  }
  if (!response.body?.getReader) {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > maxBytes) throw Object.assign(new Error('Media provider terlalu besar untuk dikirim.'), { retryable: false });
    return buffer;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw Object.assign(new Error('Media provider terlalu besar untuk dikirim.'), { retryable: false });
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

function collectUrls(value, path = [], output = [], seen = new Set()) {
  if (isMediaUrl(value)) {
    output.push({ url: value, path });
    return output;
  }
  if (!value || typeof value !== 'object' || seen.has(value)) return output;
  seen.add(value);

  if (Array.isArray(value)) {
    value.forEach((item, index) => collectUrls(item, [...path, String(index)], output, seen));
    return output;
  }

  for (const [key, child] of Object.entries(value)) {
    collectUrls(child, [...path, key.toLowerCase()], output, seen);
  }
  return output;
}

export function uniqueDownloaderMediaItems(items) {
  const seen = new Set();
  const unique = [];
  for (const item of Array.isArray(items) ? items : []) {
    const url = findDownloaderUrl(item, { kind: 'auto' });
    if (!url || seen.has(url)) continue;
    seen.add(url);
    unique.push(item);
  }
  return unique;
}

export function classifyDownloaderMedia(item, url) {
  const mime = String(item?.mimeType ?? item?.mimetype ?? item?.type ?? '').toLowerCase();
  if (mime.includes('image') || /\.(?:jpe?g|png|webp|gif)(?:$|\?)/i.test(String(url))) return 'image';
  if (mime.includes('audio') || /\.(?:mp3|m4a|aac|ogg|opus|wav|flac)(?:$|\?)/i.test(String(url))) return 'audio';
  return 'video';
}

function scoreCandidate(candidate, preferredTerms = []) {
  const haystack = candidate.path.join(' ').toLowerCase();
  return preferredTerms.reduce((score, term, index) => (
    haystack.includes(term.toLowerCase()) ? score + (preferredTerms.length - index) : score
  ), 0);
}

function chooseUrl(result, preferredTerms = [], extensions = []) {
  const candidates = collectUrls(result);
  const ranked = candidates
    .map((candidate) => ({
      ...candidate,
      score: scoreCandidate(candidate, preferredTerms)
        + (extensions.some((ext) => candidate.url.toLowerCase().split('?')[0].endsWith(ext)) ? 3 : 0),
    }))
    .sort((a, b) => b.score - a.score);
  return ranked[0]?.url ?? null;
}

export function findDownloaderUrls(response, { kind = 'video' } = {}) {
  const result = response?.result ?? response?.data ?? response;
  const candidates = collectUrls(result);
  const preferred = kind === 'audio'
    ? ['audio', 'mp3', 'music', 'm4a', 'audio_url', 'download_audio']
    : kind === 'image'
      ? ['images', 'image', 'photo', 'picture', 'jpg', 'png', 'webp']
      : kind === 'auto'
        ? ['video', 'mp4', 'play', 'download', 'video_url', 'no_watermark', 'images', 'image', 'photo', 'picture']
        : ['video', 'mp4', 'play', 'download', 'video_url', 'no_watermark'];
  const extensions = kind === 'audio'
    ? ['.mp3', '.m4a', '.aac', '.ogg', '.opus']
    : kind === 'image'
      ? ['.jpg', '.jpeg', '.png', '.webp']
      : ['.mp4', '.webm', '.mov', '.mkv'];
  return candidates
    .map((candidate) => ({ ...candidate, score: scoreCandidate(candidate, preferred) + (extensions.some((ext) => candidate.url.toLowerCase().split('?')[0].endsWith(ext)) ? 3 : 0) }))
    .sort((a, b) => b.score - a.score)
    .map((candidate) => candidate.url);
}

export function findDownloaderUrl(response, options = {}) {
  return findDownloaderUrls(response, options)[0] ?? null;
}

function isLikelyMediaBuffer(buffer, kind) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16) return false;

  if (kind === 'image') {
    return buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))
      || buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
      || (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP');
  }

  if (kind === 'audio') {
    return buffer.subarray(0, 4).toString('ascii') === 'OggS'
      || buffer.subarray(0, 3).toString('ascii') === 'ID3'
      || (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0)
      || (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WAVE')
      || buffer.subarray(0, 4).toString('ascii') === 'fLaC'
      || buffer.subarray(4, 8).toString('ascii') === 'ftyp';
  }

  return buffer.subarray(4, 8).toString('ascii') === 'ftyp'
    || buffer.subarray(0, 4).toString('ascii') === 'RIFF'
    || buffer.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
}

export function isRetryableMediaStatus(status) {
  const code = Number(status);
  return Number.isInteger(code) && (code >= 500 || [408, 425, 429].includes(code));
}

async function downloadUrl(url, { maxBytes = MAX_DOWNLOADER_VIDEO_BYTES, retries = 2, kind = 'video' } = {}) {
  let lastError = null;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const response = await fetchPublicMedia(url);
      if (!response.ok) {
        const error = new Error(`Gagal mengambil media provider (${response.status}).`);
        error.status = response.status;
        error.retryable = isRetryableMediaStatus(response.status);
        throw error;
      }
      const length = Number(response.headers.get('content-length') ?? 0);
      if (length > maxBytes) throw new Error('Media provider terlalu besar untuk dikirim.');

      const buffer = await readBoundedMedia(response, maxBytes);
      if (!buffer.length) throw new Error('Provider mengembalikan media kosong.');
      if (buffer.length > maxBytes) throw new Error('Media provider terlalu besar untuk dikirim.');
      if (!isLikelyMediaBuffer(buffer, kind)) {
        throw new Error('Provider tidak mengembalikan file media yang valid.');
      }
      return buffer;
    } catch (error) {
      lastError = error;
      if (error?.retryable === false || attempt >= retries) break;
      await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
    }
  }

  throw lastError ?? new Error('Gagal mengambil media provider.');
}

export function isWhatsAppMediaSizeError(error) {
  const candidates = [
    error?.message,
    error?.code,
    error?.status,
    error?.output?.statusCode,
    error?.data?.statusCode,
    error?.response?.status,
    error?.cause?.message,
  ];
  const text = candidates.filter((value) => value !== undefined && value !== null)
    .map((value) => String(value)).join(' ').toLowerCase();
  return /413|payload too large|request entity too large|file.{0,12}too large|media.{0,12}too large|message.{0,12}too large|size.{0,12}limit|larger than.{0,20}allowed|exceeds.{0,20}(?:size|limit)/i.test(text);
}

export async function sendDownloaderMedia(ctx, buffer, type, options = {}) {
  try {
    return await ctx.media.send(buffer, type, options);
  } catch (error) {
    if (type !== 'video' || !isWhatsAppMediaSizeError(error)) throw error;
    if (typeof ctx.media?.toCompress !== 'function') {
      throw new Error('WhatsApp menolak ukuran video asli dan Media Compressor tidak tersedia untuk fallback.');
    }
    const compressed = await ctx.media.toCompress(buffer, {
      sourceType: 'video',
      maxOutputBytes: COMPRESSED_VIDEO_TARGET_BYTES,
    });
    if (!Buffer.isBuffer(compressed) || compressed.length < 16 || compressed.length >= buffer.length
      || !isLikelyMediaBuffer(compressed, 'video')) {
      throw new Error('WhatsApp menolak video asli. Media Compressor tidak menghasilkan video yang lebih kecil dan valid.');
    }
    try {
      return await ctx.media.send(compressed, 'video', options);
    } catch (compressionError) {
      if (isWhatsAppMediaSizeError(compressionError)) {
        throw new Error('WhatsApp tetap menolak video setelah kompresi adaptif. Ukuran hasil: ' + (compressed.length / 1024 / 1024).toFixed(2) + ' MB.');
      }
      throw compressionError;
    }
  }
}

export async function replyWithDownloaderMedia(ctx, response, { kind = 'video', caption = null, filename = null } = {}) {
  const result = response?.result ?? response?.data ?? response;
  const mediaItems = Array.isArray(result) ? result
    : [result?.medias, result?.items, result?.data].find(Array.isArray) ?? [];
  if (mediaItems.length) {
    let sent = 0;
    const sentContent = new Set();
    for (const item of uniqueDownloaderMediaItems(mediaItems).slice(0, 10)) {
      const url = findDownloaderUrl(item, { kind: 'auto' });
      if (!url) continue;
      const mediaKind = classifyDownloaderMedia(item, url);
      if (kind === 'video' && mediaKind === 'audio') continue;
      if (kind === 'audio' && mediaKind !== 'audio') continue;
      if (kind === 'image' && mediaKind !== 'image') continue;
      const maxBytes = mediaKind === 'image' ? 15 * 1024 * 1024 : mediaKind === 'audio' ? 50 * 1024 * 1024 : MAX_DOWNLOADER_VIDEO_BYTES;
      const media = await downloadUrl(url, { kind: mediaKind, maxBytes });
      // Different provider URLs can still point to identical bytes. Avoid
      // sending the same file more than once while preserving real carousels.
      const contentHash = createHash('sha256').update(media).digest('hex');
      const contentKey = mediaKind + ':' + contentHash;
      if (sentContent.has(contentKey)) continue;
      sentContent.add(contentKey);
      const sendOptions = mediaKind === 'audio'
        ? { mimetype: item?.mimeType ?? item?.mimetype ?? 'audio/mpeg', ptt: false, caption }
        : mediaKind === 'image'
          ? { mimetype: item?.mimeType ?? item?.mimetype ?? 'image/jpeg', caption }
          : { mimetype: item?.mimeType ?? item?.mimetype ?? 'video/mp4', caption };
      await sendDownloaderMedia(ctx, media, mediaKind, sendOptions);
      sent += 1;
    }
    if (!sent) throw new Error('Provider tidak mengembalikan media yang cocok dengan jenis permintaan.');
    return;
  }
  const slideImages = Array.isArray(result?.images) ? [...new Set(result.images.filter(isMediaUrl))] : [];
  if (slideImages.length) {
    const sentImages = new Set();
    for (const url of slideImages) {
      const media = await downloadUrl(url, { kind: 'image', maxBytes: 15 * 1024 * 1024 });
      const contentHash = createHash('sha256').update(media).digest('hex');
      if (sentImages.has(contentHash)) continue;
      sentImages.add(contentHash);
      await sendDownloaderMedia(ctx, media, 'image', { caption });
    }
    return;
  }

  const urls = findDownloaderUrls(response, { kind });
  const url = urls[0];
  if (!url) {
    const errorMessage = response?.error?.message ?? response?.error ?? 'Downloader tidak mengembalikan media yang dapat digunakan.';
    throw new Error(String(errorMessage));
  }

  const candidate = collectUrls(result).find((item) => item.url === url);
  const imagePath = candidate?.path.some((part) => /^(images?|photos?|pictures?)$/i.test(part));
  const mediaKind = kind === 'auto'
    ? (imagePath || /\\.(?:jpe?g|png|webp)(?:$|\\?)/i.test(url) ? 'image' : 'video')
    : kind;
  const media = await downloadUrl(url, { kind: mediaKind, maxBytes: mediaKind === 'image' ? 15 * 1024 * 1024 : MAX_DOWNLOADER_VIDEO_BYTES });
  if (mediaKind === 'audio') return sendDownloaderMedia(ctx, media, 'audio', { mimetype: 'audio/mpeg', fileName: filename, caption });
  if (mediaKind === 'image') return sendDownloaderMedia(ctx, media, 'image', { mimetype: 'image/jpeg', caption });
  return sendDownloaderMedia(ctx, media, 'video', { mimetype: 'video/mp4', fileName: filename, caption });
}

export async function replyWithDownloaderAudio(ctx, response, { caption = null, filename = 'skyverse-audio.mp3' } = {}) {
  const url = findDownloaderUrl(response, { kind: 'audio' });
  if (!url) {
    const errorMessage = response?.error?.message ?? response?.error ?? 'Downloader tidak mengembalikan audio yang dapat digunakan.';
    throw new Error(String(errorMessage));
  }

  const source = await downloadUrl(url, { maxBytes: 50 * 1024 * 1024, kind: 'audio' });
  const audio = await ctx.media.toMp3(source);
  if (!Buffer.isBuffer(audio) || audio.length < 1024 || audio.subarray(0, 3).toString('ascii') !== 'ID3') {
    throw new Error('Audio hasil konversi MP3 tidak valid.');
  }

  return ctx.media.send(audio, 'audio', {
    mimetype: 'audio/mpeg',
    fileName: filename,
    caption,
  });
}
