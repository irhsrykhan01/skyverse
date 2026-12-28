import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { config } from '../config/index.js';
import { monitoredFetch, reportProviderFailure, reportProviderSuccess } from './providers/http.js';
import { runProcess } from './media/ffmpeg.js';

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MIN_OUTPUT_BYTES = 50 * 1024;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const MAX_DOWNLOAD_BYTES = 100 * 1024 * 1024;
const DEFAULT_DURATION_SEC = 58;
const DEFAULT_COOLDOWN_MS = 5 * 60 * 1000;
const REQUEST_GAP_MS = 1750;
const VIDEO_HEADERS = Object.freeze({
  accept: '*/*',
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
});

let lastApiRequestAt = 0;
let postingStatus = false;
const cooldowns = new Map();

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function clampStatusCount(value, fallback = 3) {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(parsed)) return Math.max(1, Math.min(10, fallback));
  return Math.max(1, Math.min(10, parsed));
}

export function normalizeTikwmUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value.trim(), 'https://www.tikwm.com');
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
}

export function parseTikwmFeedPayload(payload) {
  const data = payload?.data;
  const entries = Array.isArray(data) ? data : Array.isArray(data?.videos) ? data.videos : [];
  return entries.map((item) => {
    const id = String(item?.id ?? item?.video_id ?? item?.aweme_id ?? '').trim();
    const play = normalizeTikwmUrl(item?.play ?? item?.hdplay ?? item?.wmplay);
    const duration = Number(item?.duration);
    if (!id || !play || !Number.isFinite(duration) || duration <= 0) return null;
    return {
      id,
      play,
      duration,
      title: String(item?.title ?? '').trim().slice(0, 300),
      author: String(item?.author?.nickname ?? item?.author?.unique_id ?? '').trim().slice(0, 80),
    };
  }).filter(Boolean);
}

export function filterStatusDuration(videos, maxDurationSec = DEFAULT_DURATION_SEC) {
  const limit = Number.isFinite(Number(maxDurationSec)) && Number(maxDurationSec) > 0
    ? Number(maxDurationSec)
    : DEFAULT_DURATION_SEC;
  return (Array.isArray(videos) ? videos : []).filter((video) =>
    video && Number.isFinite(Number(video.duration)) && Number(video.duration) > 0
    && Number(video.duration) <= limit && typeof video.play === 'string' && /^https:\/\//i.test(video.play),
  );
}

export function isValidPrivateStatusJid(jid) {
  return typeof jid === 'string'
    && /^[1-9][0-9]{7,14}@s\.whatsapp\.net$/.test(jid)
    && !jid.includes(':');
}

export function resolvePrivateStatusJid(candidates) {
  const values = Array.isArray(candidates) ? candidates : [candidates];
  return values.find(isValidPrivateStatusJid) ?? null;
}

export function createStatusCache({ cachePath = './data/tiktok-status-cache.json', now = () => Date.now() } = {}) {
  let cache = null;
  let writeQueue = Promise.resolve();

  async function load() {
    if (cache) return cache;
    try {
      const parsed = JSON.parse(await readFile(cachePath, 'utf8'));
      cache = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      cache = {};
    }
    prune();
    return cache;
  }

  function prune() {
    if (!cache) return;
    const cutoff = now() - CACHE_TTL_MS;
    for (const [user, entries] of Object.entries(cache)) {
      if (!entries || typeof entries !== 'object' || Array.isArray(entries)) {
        delete cache[user];
        continue;
      }
      for (const [id, timestamp] of Object.entries(entries)) {
        if (id === '__statusMessages' && timestamp && typeof timestamp === 'object') {
          for (const [messageId, sentAt] of Object.entries(timestamp)) {
            if (!Number.isFinite(Number(sentAt)) || Number(sentAt) < cutoff) delete timestamp[messageId];
          }
          if (!Object.keys(timestamp).length) delete entries[id];
          continue;
        }
        if (!Number.isFinite(Number(timestamp)) || Number(timestamp) < cutoff) delete entries[id];
      }
      if (!Object.keys(entries).length) delete cache[user];
    }
  }

  async function persist() {
    const snapshot = JSON.stringify(cache ?? {});
    writeQueue = writeQueue.catch(() => {}).then(async () => {
      await mkdir(dirname(cachePath), { recursive: true });
      const temporaryPath = cachePath + '.tmp';
      await writeFile(temporaryPath, snapshot, 'utf8');
      await rename(temporaryPath, cachePath);
    });
    await writeQueue;
  }

  return Object.freeze({
    async has(userJid, videoId) {
      await load();
      prune();
      return Boolean(cache[userJid]?.[videoId]);
    },
    async mark(userJid, videoId) {
      await load();
      prune();
      cache[userJid] ??= {};
      cache[userJid][videoId] = now();
      await persist();
    },
    async filterFresh(userJid, videos) {
      await load();
      prune();
      const seen = cache[userJid] ?? {};
      return videos.filter((video) => !seen[video.id]);
    },
    async recordStatusMessage(userJid, messageId) {
      if (!messageId) return;
      await load();
      prune();
      cache[userJid] ??= {};
      cache[userJid].__statusMessages ??= {};
      cache[userJid].__statusMessages[String(messageId)] = now();
      await persist();
    },
    async getStatusMessages(userJid) {
      await load();
      prune();
      return Object.keys(cache[userJid]?.__statusMessages ?? {});
    },
    async cleanup() {
      await load();
      prune();
      await persist();
    },
  });
}

export function createTikTokStatusService({
  cachePath = './data/tiktok-status-cache.json',
  cooldownMs = DEFAULT_COOLDOWN_MS,
  maxDurationSec = DEFAULT_DURATION_SEC,
  apiBaseUrl = 'https://www.tikwm.com/api/',
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
} = {}) {
  const cache = createStatusCache({ cachePath, now });

  async function requestJson(url) {
    const remaining = REQUEST_GAP_MS - (now() - lastApiRequestAt);
    if (remaining > 0) await wait(remaining);
    lastApiRequestAt = now();
    const response = await monitoredFetch('tiktok-status-feed', fetchImpl, url, {
      headers: { ...VIDEO_HEADERS, accept: 'application/json, text/plain, */*' },
      signal: AbortSignal.timeout(18_000),
    }, { reportSuccess: false });
    if (!response.ok) {
      const error = new Error(response.status === 429
        ? 'TikTok sedang membatasi permintaan. Coba lagi beberapa saat.'
        : `TikWM gagal merespons (HTTP ${response.status}).`);
      error.status = response.status;
      throw error;
    }
    const payload = await response.json();
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error('Respons TikWM tidak memiliki format JSON yang valid.');
    }
    if (Number(payload.code) !== 0) {
      reportProviderFailure('tiktok-status-feed', { code: 'PROVIDER_REJECTED' });
      throw new Error(String(payload.msg ?? 'TikWM tidak menyediakan video saat ini.'));
    }
    const videos = parseTikwmFeedPayload(payload);
    reportProviderSuccess('tiktok-status-feed');
    return videos;
  }

  async function getFeed({ keyword = null, count = 20 } = {}) {
    const normalizedBaseUrl = String(apiBaseUrl).endsWith('/') ? String(apiBaseUrl) : String(apiBaseUrl) + '/';
    const endpoint = new URL(keyword ? 'feed/search' : 'feed/list', normalizedBaseUrl);
    endpoint.search = new URLSearchParams({
      ...(keyword ? { keywords: String(keyword).trim() } : {}),
      region: 'ID',
      count: String(Math.max(1, Math.min(20, count))),
    }).toString();
    return filterStatusDuration(await requestJson(endpoint), maxDurationSec);
  }

  async function checkCooldown(userJid) {
    const until = cooldowns.get(userJid) ?? 0;
    const remaining = until - now();
    if (remaining > 0) return { allowed: false, remainingMs: remaining };
    if (until) cooldowns.delete(userJid);
    return { allowed: true, remainingMs: 0 };
  }

  function startCooldown(userJid) {
    cooldowns.set(userJid, now() + cooldownMs);
  }

  async function withPostingLock(task) {
    if (postingStatus) throw new Error('SkyVerse sedang mengirim Status pengguna lain. Coba lagi sebentar.');
    postingStatus = true;
    try {
      return await task();
    } finally {
      postingStatus = false;
    }
  }

  async function withPreparedVideo(video, task) {
    const directory = await mkdtemp(join(tmpdir(), 'skyverse-ttstatus-'));
    const rawPath = join(directory, 'raw.mp4');
    const finalPath = join(directory, 'status.mp4');
    try {
      const response = await fetchImpl(video.play, {
        headers: VIDEO_HEADERS,
        signal: AbortSignal.timeout(45_000),
      });
      if (!response.ok) throw new Error(`Gagal mengunduh video TikTok (HTTP ${response.status}).`);
      const declaredSize = Number(response.headers.get('content-length') ?? 0);
      if (declaredSize > MAX_DOWNLOAD_BYTES) throw new Error('Ukuran video sumber terlalu besar untuk diproses.');
      const chunks = [];
      let downloadedBytes = 0;
      if (!response.body) throw new Error('Stream video TikTok kosong.');
      for await (const chunk of response.body) {
        const part = Buffer.from(chunk);
        downloadedBytes += part.length;
        if (downloadedBytes > MAX_DOWNLOAD_BYTES) {
          await response.body.cancel?.().catch(() => {});
          throw new Error('Ukuran video sumber melewati batas unduhan 100 MB.');
        }
        chunks.push(part);
      }
      if (downloadedBytes < 16) {
        throw new Error('Ukuran video sumber tidak valid atau terlalu kecil.');
      }
      const buffer = Buffer.concat(chunks, downloadedBytes);
      await writeFile(rawPath, buffer);

      const probe = await runProcess('ffprobe', [
        '-v', 'error',
        '-show_entries', 'format=duration:stream=codec_type',
        '-of', 'json',
        rawPath,
      ], { timeoutMs: 20_000, queueWaitTimeoutMs: 15_000 });
      const metadata = JSON.parse(probe.stdout);
      const duration = Number(metadata.format?.duration);
      if (!Number.isFinite(duration) || duration <= 0 || duration > maxDurationSec) {
        throw new Error(`Durasi video tidak valid atau melebihi batas ${maxDurationSec} detik.`);
      }
      if (!metadata.streams?.some((stream) => stream.codec_type === 'video')) {
        throw new Error('Media TikTok tidak memiliki stream video.');
      }

      await runProcess('ffmpeg', [
        '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
        '-i', rawPath,
        '-map', '0:v:0',
        '-map', '0:a:0?',
        '-map_metadata', '-1',
        '-map_chapters', '-1',
        '-sn', '-dn',
        '-c:v', 'libx264',
        '-crf', '27',
        '-preset', 'fast',
        '-pix_fmt', 'yuv420p',
        '-c:a', 'aac',
        '-b:a', '64k',
        '-ac', '1',
        '-movflags', '+faststart',
        '-fs', String(MAX_OUTPUT_BYTES + 1),
        finalPath,
      ], { timeoutMs: 90_000, queueWaitTimeoutMs: 20_000 });

      const finalStat = await stat(finalPath);
      if (finalStat.size < MIN_OUTPUT_BYTES || finalStat.size > MAX_OUTPUT_BYTES) {
        throw new Error('Hasil kompresi harus berukuran 50 KB sampai 16 MB.');
      }
      const finalBuffer = await readFile(finalPath);
      if (finalBuffer.length < MIN_OUTPUT_BYTES || finalBuffer.length > MAX_OUTPUT_BYTES) {
        throw new Error('File hasil kompresi tidak lolos pemeriksaan ukuran.');
      }
      return await task(finalBuffer, { duration, size: finalBuffer.length, finalPath });
    } finally {
      await rm(directory, { recursive: true, force: true }).catch(() => {});
    }
  }

  return Object.freeze({
    getFeed,
    cache,
    checkCooldown,
    startCooldown,
    withPostingLock,
    withPreparedVideo,
    getStatus() {
      return Object.freeze({ postingStatus, cooldownUsers: cooldowns.size });
    },
  });
}

export const tikTokStatusService = createTikTokStatusService({
  cachePath: config.tiktokStatusCachePath,
  cooldownMs: config.tiktokStatusCooldownMs,
  maxDurationSec: config.tiktokStatusMaxDurationSec,
  apiBaseUrl: config.tikwmApiUrl,
});
