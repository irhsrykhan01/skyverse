import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { toChannelSoundStickerFromBuffers } from '../services/media/channel-sound-sticker.js';
import { runProcess } from '../services/media/ffmpeg.js';

const directory = await mkdtemp(join(tmpdir(), 'skyverse-sound-duration-'));
const imagePath = join(directory, 'visual.png');
const audioPath = join(directory, 'source-audio.ogg');

try {
  await runProcess('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
    '-f', 'lavfi', '-i', 'color=c=blue:s=256x256:r=1',
    '-frames:v', '1', imagePath,
  ], { timeoutMs: 15_000 });

  await runProcess('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
    '-t', '50',
    '-af', 'aresample=48000:async=1:first_pts=0',
    '-c:a', 'libopus', '-b:a', '24k', '-ar', '48000', '-ac', '1',
    '-f', 'ogg', audioPath,
  ], { timeoutMs: 20_000 });

  const image = await readFile(imagePath);
  const audio = await readFile(audioPath);
  const groupOutput = await toChannelSoundStickerFromBuffers(image, audio, { chatType: 'group' });
  assert.ok(groupOutput.sticker.length > 16 && groupOutput.sticker.length <= 500 * 1024);
  assert.ok(groupOutput.audio.length > 100 && groupOutput.audio.length <= 256 * 1024);
  assert.ok(groupOutput.audioSeconds > 44 && groupOutput.audioSeconds <= 45.5);
  assert.ok(groupOutput.stickerSeconds > 5 && groupOutput.stickerSeconds <= 6.2);
  assert.equal(groupOutput.audioLimitSeconds, 45);

  const channelOutput = await toChannelSoundStickerFromBuffers(image, audio, { chatType: 'channel' });
  assert.ok(channelOutput.sticker.length > 16 && channelOutput.sticker.length <= 500 * 1024);
  assert.ok(channelOutput.audio.length > 100 && channelOutput.audio.length <= 256 * 1024);
  assert.ok(channelOutput.audioSeconds > 9 && channelOutput.audioSeconds <= 10.5);
  assert.ok(channelOutput.stickerSeconds > 5 && channelOutput.stickerSeconds <= 6.2);
  assert.equal(channelOutput.audioLimitSeconds, 10);

  console.log('Sound Sticker duration smoke passed: separate audio retains up to 45s in groups and is capped at 10s in newsletters; visual remains six seconds.');
} finally {
  await rm(directory, { recursive: true, force: true }).catch(() => {});
}
