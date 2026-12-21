import { toGifPlayback } from '../../services/media/ffmpeg.js';

export const command = {
  name: 'togif',
  description: 'Mengubah video menjadi GIF animasi tanpa audio.',
  category: 'sticker-media',
  aliases: ['gif'],
  usage: 'togif (reply/kirim video)',
  permission: 'user',
  minArgs: 0,
  maxArgs: 0,
  cooldown: 5000,
  async execute(ctx) {
    ctx.media.enqueue(async () => {
    const media = await ctx.media.download();
    const isVideo = media.type === 'video' || (media.type === 'document' && /^video\//i.test(media.mimetype ?? ''));
    if (!isVideo) throw new Error('togif membutuhkan video. Reply atau kirim video terlebih dahulu.');
    const output = await toGifPlayback(media.buffer);
    if (!Buffer.isBuffer(output) || output.length < 16 || output.subarray(4, 8).toString('ascii') !== 'ftyp') {
      throw new Error('Hasil GIF playback MP4 tidak valid.');
    }
    await ctx.media.send(output, 'gif');
    });
  },
};
