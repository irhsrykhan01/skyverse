import { toCompress } from '../../services/media/ffmpeg.js';

export const command = {
  name: 'compress',
  description: 'Mengecilkan ukuran gambar atau video secara lokal.',
  category: 'sticker-media',
  aliases: ['kompres'],
  usage: 'compress (reply/kirim gambar atau video)',
  permission: 'user',
  minArgs: 0,
  maxArgs: 0,
  cooldown: 5000,
  async execute(ctx) {
    ctx.media.enqueue(async () => {
    const media = await ctx.media.download();
    const sourceType = media.type === 'image' || (media.type === 'document' && /^image\//i.test(media.mimetype ?? ''))
      ? 'image'
      : media.type === 'video' || (media.type === 'document' && /^video\//i.test(media.mimetype ?? ''))
        ? 'video'
        : null;
    if (!sourceType) throw new Error('compress hanya menerima gambar atau video.');
    const output = await toCompress(media.buffer, { sourceType });
    if (!Buffer.isBuffer(output) || output.length < 1024) throw new Error('Hasil kompresi kosong atau tidak valid.');
    const before = (media.buffer.length / 1024 / 1024).toFixed(2);
    const after = (output.length / 1024 / 1024).toFixed(2);
    if (sourceType === 'image') {
      await ctx.media.send(output, 'image', { mimetype: 'image/jpeg', caption: `Kompresi SkyVerse: ${before} MB → ${after} MB` });
    } else {
      await ctx.media.send(output, 'video', { mimetype: 'video/mp4', caption: `Kompresi SkyVerse: ${before} MB → ${after} MB` });
    }
    });
  },
};
