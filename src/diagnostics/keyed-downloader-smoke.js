import assert from 'node:assert/strict';
import { createKeyedDownloaderProvider } from '../services/providers/keyed-downloader.js';
import { loadConfig } from '../config/env.js';

const calls = [];
const provider = createKeyedDownloaderProvider({
  fastSaverApiKey: 'fs_test_secret',
  boxlandApiKey: 'bxl_test_secret',
  httpOptions: { retries: 0 },
  fetchImpl: async (input, options = {}) => {
    const url = new URL(input);
    calls.push({
      host: url.host,
      path: url.pathname,
      method: options.method ?? 'GET',
      fastKey: options.headers?.['X-Api-Key'] === 'fs_test_secret',
      boxKey: options.headers?.['X-API-Key'] === 'bxl_test_secret',
      hasKeyInUrl: url.href.includes('test_secret'),
    });

    if (url.host === 'api.fastsaver.io' && url.pathname.endsWith('/fetch')) {
      const source = url.searchParams.get('url') ?? '';
      if (source.includes('instagram.com')) {
        return Response.json({
          ok: true,
          type: 'album',
          caption: 'Authorized Instagram album',
          items: [
            { type: 'image', download_url: 'https://cdn.example.test/photo-1.jpg' },
            { type: 'image', download_url: 'https://cdn.example.test/photo-2.jpg' },
          ],
        });
      }
      if (source.includes('/photo/')) {
        return Response.json({
          ok: true,
          type: 'slideshow',
          items: [{ type: 'audio', download_url: 'https://cdn.example.test/slideshow-music.m4a' }],
        });
      }
      if (source.includes('tiktok.com')) {
        return Response.json({
          ok: true,
          type: 'video',
          caption: 'Authorized TikTok video',
          download_url: 'https://cdn.example.test/tiktok.mp4',
          music_url: 'https://cdn.example.test/tiktok.mp3',
        });
      }
      if (source.includes('instagram.com/stories/')) {
        return Response.json({
          ok: true,
          type: 'video',
          download_url: 'https://cdn.example.test/story.mp4',
        });
      }
      if (source.includes('likee.video')) {
        return Response.json({
          ok: true,
          type: 'video',
          download_url: 'https://cdn.example.test/likee.mp4',
        });
      }
      if (source.includes('pinterest.com')) {
        return Response.json({
          ok: true,
          type: 'video',
          download_url: 'https://cdn.example.test/pinterest-video.mp4',
        });
      }
      if (source.includes('facebook.com')) {
        return new Response('temporary upstream error', { status: 503 });
      }
      throw new Error('Unexpected FastSaver URL: ' + source);
    }

    if (url.host === 'boxland.app' && url.pathname.endsWith('/video/info')) {
      const source = url.searchParams.get('url') ?? '';
      if (source.includes('/photo/')) {
        return Response.json({
          type: 'photos',
          title: 'Authorized TikTok slideshow',
          photos: [
            { download_url: 'https://boxland.app/dl/slide-1.jpg' },
            { download_url: 'https://boxland.app/dl/slide-2.jpg' },
          ],
        });
      }
      return Response.json({
        type: 'video',
        site: 'Facebook',
        title: 'Authorized Facebook video',
        formats: [
          { label: 'HD', kind: 'video', ext: 'mp4', download_url: 'https://boxland.app/dl/video.mp4' },
          { label: 'Audio', kind: 'audio', ext: 'm4a', download_url: 'https://boxland.app/dl/audio.m4a' },
        ],
      });
    }

    if (url.host === 'api.fastsaver.io' && url.pathname.endsWith('/youtube/download')) {
      assert.equal(options.method, 'POST');
      assert.deepEqual(JSON.parse(options.body), {
        url: 'https://www.youtube.com/watch?v=video12345',
        format: '720p',
      });
      return Response.json({
        ok: true,
        filename: 'authorized-video.mp4',
        download_url: 'https://drogon.fastsaver.io/dl/video12345',
      });
    }

    throw new Error('Unexpected provider request: ' + url.href);
  },
});

const instagram = await provider.instagram('https://www.instagram.com/p/ABC123/');
assert.equal(instagram.result.title, 'Authorized Instagram album');
assert.equal(instagram.result.medias.length, 2);
assert.ok(instagram.result.medias.every((item) => item.type === 'image'));

const tiktok = await provider.tiktok('https://www.tiktok.com/@owner/video/1234567890');
assert.equal(tiktok.result.video, 'https://cdn.example.test/tiktok.mp4');
assert.equal(tiktok.result.audio, 'https://cdn.example.test/tiktok.mp3');

const slideshow = await provider.tiktok('https://www.tiktok.com/@owner/photo/1234567890');
assert.equal(slideshow.result.medias.length, 2, 'Unsupported FastSaver slideshow must fall through to Boxland.');
assert.ok(slideshow.result.medias.every((item) => item.type === 'image'), 'Boxland slideshow photos were not normalized as images.');
assert.equal(slideshow.result.medias[0].mimeType, 'image/jpeg');

const pinterest = await provider.pinterest('https://www.pinterest.com/pin/123456789/');
assert.equal(pinterest.result.video, 'https://cdn.example.test/pinterest-video.mp4', 'Pinterest video was not normalized.');
assert.equal(pinterest.result.medias[0].mimeType, 'video/mp4');

const story = await provider.instagramStory('https://www.instagram.com/stories/owner/1234567890/');
assert.equal(story.result.video, 'https://cdn.example.test/story.mp4');
const likee = await provider.likee('https://likee.video/v/123456789');
assert.equal(likee.result.video, 'https://cdn.example.test/likee.mp4');
assert.equal((await provider.vimeo('https://vimeo.com/123456789')).result.video, 'https://boxland.app/dl/video.mp4');
assert.equal((await provider.dailymotion('https://www.dailymotion.com/video/x123abc')).result.video, 'https://boxland.app/dl/video.mp4');
assert.equal((await provider.reddit('https://www.reddit.com/r/test/comments/abc/post/')).result.video, 'https://boxland.app/dl/video.mp4');

const facebook = await provider.facebook('https://www.facebook.com/watch/?v=123');
assert.equal(facebook.result.title, 'Authorized Facebook video');
assert.equal(facebook.result.medias.length, 2);
assert.equal(facebook.result.medias.find((item) => item.type === 'audio')?.mimeType, 'audio/mp4', 'M4A MIME type must not be mislabeled as MP3.');

const youtube = await provider.youtube('https://www.youtube.com/watch?v=video12345');
assert.equal(youtube.result.video, 'https://drogon.fastsaver.io/dl/video12345');

assert.ok(calls.every((call) => !call.hasKeyInUrl), 'API keys must never be sent in query strings.');
assert.ok(calls.some((call) => call.fastKey), 'FastSaver API key must be sent in X-Api-Key header.');
assert.ok(calls.some((call) => call.boxKey), 'Boxland API key must be sent in X-API-Key header.');
assert.equal(calls.filter((call) => call.path.endsWith('/video/info')).length, 5, 'Boxland should run for unsupported TikTok slideshow and Boxland-only platform methods.');
assert.equal(calls.filter((call) => call.path.endsWith('/youtube/download')).length, 1);

const unconfigured = createKeyedDownloaderProvider({ fetchImpl: async () => {
  throw new Error('No request should be made without API keys.');
} });
assert.equal(unconfigured.isConfigured(), false);
const loadedConfig = loadConfig({ FASTSAVER_API_KEY: 'fs_config_test', BOXLAND_API_KEY: 'bxl_config_test' });
assert.equal(loadedConfig.fastSaverApiKey, 'fs_config_test');
assert.equal(loadedConfig.boxlandApiKey, 'bxl_config_test');
await assert.rejects(unconfigured.instagram('https://www.instagram.com/p/ABC123/'), /belum dikonfigurasi/i);

const limitedCalls = [];
const limited = createKeyedDownloaderProvider({
  fastSaverApiKey: 'fs_limit_test',
  fetchImpl: async (input) => {
    limitedCalls.push(String(input));
    return Response.json({ ok: true, type: 'video', download_url: 'https://cdn.example.test/limited.mp4' });
  },
});
for (let index = 0; index < 9; index += 1) {
  await limited.tiktok('https://www.tiktok.com/@owner/video/' + (1234567890 + index));
}
await assert.rejects(
  limited.tiktok('https://www.tiktok.com/@owner/video/9999999999'),
  /safety rate limit reached/i,
);
assert.equal(limitedCalls.length, 9, 'FastSaver local guard must stop the tenth request in a rolling minute.');

console.log('Keyed downloader smoke tests passed: FastSaver, Boxland fallback, Instagram albums, TikTok slideshow capability fallback, Pinterest-compatible media, audio formats, new platforms, secret handling and rate guard.');
