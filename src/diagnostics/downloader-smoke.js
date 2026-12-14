import assert from 'node:assert/strict';
import { createPublicDownloaderProvider } from '../services/providers/public-downloader.js';

const calls = [];
const downloader = createPublicDownloaderProvider({
  baseUrl: 'https://primary-api.example',
  fallbackBaseUrl: 'https://fallback-api.example',
  tikwmUrl: 'https://tikwm.example/api/',
  tiktokWorkerUrl: 'https://worker.example/download',
  fetchImpl: async (input, options = {}) => {
    const url = new URL(input);
    calls.push({
      host: url.host,
      pathname: url.pathname,
      signal: Boolean(options.signal),
    });
    return new Response('temporary upstream failure', { status: 503 });
  },
});

await assert.rejects(
  downloader.tiktok('https://www.tiktok.com/@skyverse/video/123456789'),
  /semua provider gratis gagal/i,
);
assert.deepEqual(calls.map(({ host, pathname }) => [host, pathname]), [
  ['tikwm.example', '/api/'],
  ['worker.example', '/download'],
  ['primary-api.example', '/api/downloader/tiktok'],
  ['fallback-api.example', '/api/downloader/ttdl'],
], 'TikTok fallback should try each configured provider once and route the final attempt to the alternate API server.');
assert.ok(calls.every((call) => call.signal), 'Every TikTok provider request must retain an abort timeout signal.');
assert.equal(calls.length, 4, 'A failed TikTok chain must not multiply provider retries.');

console.log('Downloader smoke tests passed: bounded TikTok waterfall and alternate-server fallback.');
