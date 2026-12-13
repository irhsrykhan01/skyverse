import { toGif } from '../../services/media/ffmpeg.js';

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
    const media = await ctx.media.download();
    const isVideo = media.type === 'video' || (media.type === 'document' && /^video\//i.test(media.mimetype ?? ''));
    if (!isVideo) throw new Error('togif membutuhkan video. Reply atau kirim video terlebih dahulu.');
    const output = await toGif(media.buffer);
    if (!Buffer.isBuffer(output) || output.length < 16 || output.subarray(0, 6).toString('ascii') !== 'GIF89a' && output.subarray(0, 6).toString('ascii') !== 'GIF87a') {
      throw new Error('Hasil GIF tidak valid.');
    }
    await ctx.media.send(output, 'document', { mimetype: 'image/gif', fileName: 'SkyVerse.gif' });
  },
};
