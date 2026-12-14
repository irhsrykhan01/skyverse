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



const youtubeCalls = [];
const youtubeDownloader = createPublicDownloaderProvider({
  baseUrl: 'https://legacy-api.example',
  fallbackBaseUrl: 'https://legacy-api.example',
  thirdBaseUrl: 'https://legacy-api.example',
  httpOptions: { retries: 0 },
  fetchImpl: async (input, options = {}) => {
    const url = new URL(input);
    youtubeCalls.push({ host: url.host, path: url.pathname, method: options.method ?? 'GET' });
    if (url.host === 'legacy-api.example') {
      return new Response('legacy provider unavailable', { status: 503 });
    }
    if (url.host === 'newisty.com' && url.pathname.endsWith('/video-downloader/info')) {
      return Response.json({ status: true, data: { title: 'Authorized test video', uploader: 'SkyVerse smoke' } });
    }
    if (url.host === 'newisty.com' && url.pathname.endsWith('/video-downloader/start')) {
      return Response.json({ status: true, data: { mode: 'queued', job_id: 'smoke-job-12345678' } });
    }
    if (url.host === 'newisty.com' && url.pathname.endsWith('/video-downloader/progress/smoke-job-12345678')) {
      return Response.json({ status: true, data: { status: 'done' } });
    }
    throw new Error('Unexpected mocked downloader request: ' + url.href);
  },
});
const youtubeResult = await youtubeDownloader.youtube('https://youtu.be/dQw4w9WgXcQ');
assert.equal(youtubeResult.result.title, 'Authorized test video', 'Newisty metadata was not preserved.');
assert.equal(youtubeResult.result.video, 'https://newisty.com/api/video-downloader/download/smoke-job-12345678', 'Newisty queued download URL was not normalized.');
assert.deepEqual(youtubeCalls.slice(0, 3).map(({ host, path }) => [host, path]), [
  ['legacy-api.example', '/api/downloader/youtube'],
  ['legacy-api.example', '/api/downloader/youtube'],
  ['legacy-api.example', '/api/downloader/youtube'],
], 'YouTube must exhaust the three configured legacy API bases before Newisty.');
assert.deepEqual(youtubeCalls.slice(3).map(({ host, path }) => [host, path]), [
  ['newisty.com', '/api/video-downloader/info'],
  ['newisty.com', '/api/video-downloader/start'],
  ['newisty.com', '/api/video-downloader/progress/smoke-job-12345678'],
], 'Newisty must read metadata, start a queued job, and poll its progress.');

const savedockCalls = [];
const savedockDownloader = createPublicDownloaderProvider({
  baseUrl: 'https://legacy-api.example',
  fallbackBaseUrl: 'https://legacy-api.example',
  thirdBaseUrl: 'https://legacy-api.example',
  httpOptions: { retries: 0 },
  fetchImpl: async (input, options = {}) => {
    const url = new URL(input);
    if (url.host === 'legacy-api.example') {
      return new Response('legacy provider unavailable', { status: 503 });
    }
    if (url.host !== 'mcp.savedock.pro') throw new Error('Unexpected mocked host: ' + url.host);
    const request = JSON.parse(options.body);
    savedockCalls.push(request.method);
    if (request.method === 'initialize') {
      return Response.json({ jsonrpc: '2.0', id: request.id, result: { protocolVersion: '2025-03-26', capabilities: {} } }, {
        headers: { 'mcp-session-id': 'smoke-session', 'content-type': 'application/json' },
      });
    }
    if (request.method === 'notifications/initialized') return new Response(null, { status: 202 });
    if (request.method === 'tools/list') {
      return Response.json({
        jsonrpc: '2.0',
        id: request.id,
        result: {
          tools: [{
            name: 'download_video',
            inputSchema: {
              type: 'object',
              properties: { url: { type: 'string' }, quality: { type: 'string', enum: ['best', '720'] } },
              required: ['url', 'quality'],
            },
          }],
        },
      });
    }
    if (request.method === 'tools/call') {
      assert.equal(request.params.name, 'download_video', 'SaveDock download tool was not selected.');
      assert.equal(request.params.arguments.url, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'SaveDock received a non-normalized URL.');
      return Response.json({
        jsonrpc: '2.0',
        id: request.id,
        result: { structuredContent: { download_url: 'https://cdn.savedock.pro/smoke-video.mp4' } },
      });
    }
    throw new Error('Unexpected mocked MCP method: ' + request.method);
  },
});
const savedockResult = await savedockDownloader.youtube('https://youtu.be/dQw4w9WgXcQ');
assert.equal(savedockResult.result.video, 'https://cdn.savedock.pro/smoke-video.mp4', 'SaveDock MCP result URL was not extracted.');
assert.deepEqual(savedockCalls, ['initialize', 'notifications/initialized', 'tools/list', 'tools/call'], 'SaveDock MCP handshake and tool invocation sequence changed.');


console.log('Downloader smoke tests passed: TikTok fallback, Newisty queued YouTube, and SaveDock MCP YouTube.');
