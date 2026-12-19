import assert from 'node:assert/strict';
import {
  createPublicDownloaderProvider,
  normalizePinterestResponse,
  normalizeTikTokResponse,
} from '../services/providers/public-downloader.js';
import {
  isRetryableMediaStatus,
  isWhatsAppMediaSizeError,
  sendDownloaderMedia,
} from '../services/providers/downloader-response.js';

const calls = [];
const downloader = createPublicDownloaderProvider({
  baseUrl: 'https://primary-api.example',
  fallbackBaseUrl: 'https://fallback-api.example',
  thirdBaseUrl: 'https://third-api.example',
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
  ['primary-api.example', '/api/downloader/ttdl'],
  ['fallback-api.example', '/api/downloader/ttdl'],
  ['third-api.example', '/api/downloader/ttdl'],
], 'TikTok fallback must skip providers already confirmed to fail and try each documented Tioo server once.');
assert.ok(calls.every((call) => call.signal), 'Every TikTok provider request must retain an abort timeout signal.');
assert.equal(calls.length, 3, 'A failed TikTok chain must not multiply provider retries.');

const tiktokVideo = normalizeTikTokResponse({
  status: true,
  title: 'TikTok video',
  video: ['https://cdn.example.test/video.mp4'],
  audio: ['https://cdn.example.test/audio.m4a'],
  creator: 'skyverse',
}, 'https://www.tiktok.com/@skyverse/video/123456789');
assert.equal(tiktokVideo.result.medias.length, 2, 'TikTok video and soundtrack must both normalize.');
assert.equal(tiktokVideo.result.medias[0].type, 'video');
assert.equal(tiktokVideo.result.medias[1].mimeType, 'audio/mp4', 'M4A must not be mislabeled as MP3.');

const tiktokSlideshow = normalizeTikTokResponse({
  status: true,
  title: 'TikTok photo post',
  data: {
    image_post_info: {
      images: [
        { display_image: { url_list: ['https://cdn.example.test/slide-1.jpg'] } },
        { display_image: { url_list: ['https://cdn.example.test/slide-2.jpg'] } },
      ],
    },
  },
}, 'https://www.tiktok.com/@skyverse/photo/123456789');
assert.equal(tiktokSlideshow.result.medias.length, 2, 'TikTok slideshow images must be preserved.');
assert.ok(tiktokSlideshow.result.medias.every((item) => item.type === 'image'));

const pinterestVideo = normalizePinterestResponse({
  success: true,
  result: {
    title: 'Pinterest video',
    is_video: true,
    image: 'https://cdn.example.test/poster.jpg',
    images: { orig: { url: 'https://cdn.example.test/poster-original.jpg' } },
    videos: { video_list: { V_720P: { url: 'https://cdn.example.test/pinterest.mp4' } } },
  },
});
assert.equal(pinterestVideo.result.medias.length, 1, 'Pinterest video must not send its poster as a second media item.');
assert.equal(pinterestVideo.result.medias[0].url, 'https://cdn.example.test/pinterest.mp4');

const pinterestImage = normalizePinterestResponse({
  success: true,
  result: {
    title: 'Pinterest image',
    is_video: false,
    images: {
      orig: { url: 'https://cdn.example.test/original.jpg' },
      '736x': { url: 'https://cdn.example.test/736.jpg' },
      '474x': { url: 'https://cdn.example.test/474.jpg' },
    },
  },
});
assert.equal(pinterestImage.result.medias.length, 1, 'Pinterest image pins must use one best-quality image, not every thumbnail size.');
assert.equal(pinterestImage.result.medias[0].url, 'https://cdn.example.test/original.jpg');

assert.equal(isRetryableMediaStatus(404), false, 'Permanent HTTP 404 must not be retried.');
assert.equal(isRetryableMediaStatus(422), false, 'Permanent HTTP 422 must not be retried.');
assert.equal(isRetryableMediaStatus(429), true, 'HTTP 429 should be retryable.');
assert.equal(isRetryableMediaStatus(503), true, 'HTTP 5xx should be retryable.');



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


assert(isWhatsAppMediaSizeError({ status: 413 }), 'HTTP 413 must be recognized as a WhatsApp media size rejection.');
assert(isWhatsAppMediaSizeError(new Error('Request Entity Too Large')), 'Request Entity Too Large must trigger the compressor fallback.');
assert(!isWhatsAppMediaSizeError(new Error('Connection reset by peer')), 'Network failures must not trigger unnecessary video recompression.');

const originalVideo = Buffer.alloc(1024, 1);
const compressedVideo = Buffer.alloc(512);
compressedVideo.write('ftyp', 4, 'ascii');
const sendAttempts = [];
let compressionCalls = 0;
await sendDownloaderMedia({
  media: {
    send: async (buffer, type) => {
      sendAttempts.push({ buffer, type });
      if (sendAttempts.length === 1) throw Object.assign(new Error('Request Entity Too Large'), { status: 413 });
      return 'sent-compressed';
    },
    toCompress: async (buffer, options) => {
      compressionCalls += 1;
      assert.equal(buffer, originalVideo, 'Compressor must receive the original downloaded video.');
      assert.equal(options.sourceType, 'video', 'Compressor must be explicitly told to process video.');
      assert.equal(options.maxOutputBytes, 20 * 1024 * 1024, 'Compressor target must be bounded.');
      return compressedVideo;
    },
  },
}, originalVideo, 'video', { mimetype: 'video/mp4' });
assert.equal(compressionCalls, 1, 'A real size rejection must invoke adaptive compression exactly once.');
assert.equal(sendAttempts.length, 2, 'The compressed video must be retried exactly once.');
assert.equal(sendAttempts[0].buffer, originalVideo, 'The original video must be attempted first without recompression.');
assert.equal(sendAttempts[1].buffer, compressedVideo, 'The compressed result must be used only after the original send is rejected.');
assert.equal(sendAttempts[1].type, 'video', 'The fallback must remain a video message.');

let rawSendCount = 0;
let unnecessaryCompressionCount = 0;
await sendDownloaderMedia({
  media: {
    send: async () => { rawSendCount += 1; return 'sent-original'; },
    toCompress: async () => { unnecessaryCompressionCount += 1; return compressedVideo; },
  },
}, originalVideo, 'video');
assert.equal(rawSendCount, 1, 'A successful original upload must not be sent twice.');
assert.equal(unnecessaryCompressionCount, 0, 'A successful original upload must not be compressed.');

console.log('Downloader smoke tests passed: TikTok fallback, Newisty queued YouTube, and SaveDock MCP YouTube.');
