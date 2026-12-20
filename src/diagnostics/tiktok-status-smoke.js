import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  clampStatusCount,
  createStatusCache,
  createTikTokStatusService,
  filterStatusDuration,
  isValidPrivateStatusJid,
  parseTikwmFeedPayload,
  resolvePrivateStatusJid,
} from '../services/tiktok-status.js';

const parsedArray = parseTikwmFeedPayload({
  code: 0,
  data: [
    { id: 'video-a', play: '/video/a.mp4', duration: 20, title: 'A' },
    { id: 'video-b', play: 'https://cdn.example/b.mp4', duration: 65 },
    { id: 'slide-only', images: ['/img/1.jpg'], duration: 10 },
  ],
});
assert.equal(parsedArray.length, 2);
assert.equal(parsedArray[0].play, 'https://www.tikwm.com/video/a.mp4');

const parsedVideos = parseTikwmFeedPayload({
  code: 0,
  data: { videos: [{ video_id: 'video-c', hdplay: '/video/c.mp4', duration: 12 }] },
});
assert.equal(parsedVideos[0].id, 'video-c');
assert.equal(filterStatusDuration(parsedArray, 58).length, 1);
assert.equal(filterStatusDuration(parsedArray, 70).length, 2);

assert.equal(clampStatusCount('0'), 1);
assert.equal(clampStatusCount('3'), 3);
assert.equal(clampStatusCount('10'), 10);
assert.equal(clampStatusCount('99'), 10);
assert.equal(clampStatusCount('invalid'), 3);
assert.equal(clampStatusCount('invalid', 20), 10);

assert.equal(isValidPrivateStatusJid('628123456789@s.whatsapp.net'), true);
assert.equal(isValidPrivateStatusJid('12345@lid'), false);
assert.equal(isValidPrivateStatusJid(''), false);
assert.equal(resolvePrivateStatusJid(['12345@lid', null, '628123456789@s.whatsapp.net']), '628123456789@s.whatsapp.net');
assert.equal(resolvePrivateStatusJid(['12345@lid', null]), null);

const directory = await mkdtemp(join(tmpdir(), 'skyverse-ttstatus-test-'));
try {
  let now = 1_000_000;
  const cache = createStatusCache({ cachePath: join(directory, 'cache.json'), now: () => now });
  await cache.mark('628111111111@s.whatsapp.net', 'video-1');
  assert.equal(await cache.has('628111111111@s.whatsapp.net', 'video-1'), true);
  assert.equal((await cache.filterFresh('628111111111@s.whatsapp.net', [
    { id: 'video-1' }, { id: 'video-2' },
  ])).length, 1);
  now += 24 * 60 * 60 * 1000 + 1;
  assert.equal(await cache.has('628111111111@s.whatsapp.net', 'video-1'), false);

  const service = createTikTokStatusService({
    cachePath: join(directory, 'service-cache.json'),
    cooldownMs: 300_000,
    fetchImpl: async () => { throw new Error('fetch should not be called in cooldown test'); },
    now: () => now,
  });
  assert.equal((await service.checkCooldown('628111111111@s.whatsapp.net')).allowed, true);
  service.startCooldown('628111111111@s.whatsapp.net');
  const cooldown = await service.checkCooldown('628111111111@s.whatsapp.net');
  assert.equal(cooldown.allowed, false);
  assert.equal(cooldown.remainingMs, 300_000);
} finally {
  await rm(directory, { recursive: true, force: true });
}

console.log('TikTok Status smoke test: semua pemeriksaan lulus.');
