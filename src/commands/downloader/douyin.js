import { replyWithDownloaderMedia } from '../../services/providers/downloader-response.js';

export const command = {
  name: 'douyin',
  description: 'Download video atau foto publik Douyin.',
  category: 'downloader',
  aliases: ['dy'],
  usage: 'douyin <url>',
  permission: 'user',
  minArgs: 1,
  maxArgs: 1,
  cooldown: 5000,
  async execute(ctx) {
    const response = await ctx.providers.downloader.douyin(ctx.parsed.args[0]);
    const result = response?.result ?? response?.data ?? response;
    const medias = Array.isArray(result?.medias) ? result.medias : [];
    const images = medias.filter((item) => item?.type === 'image');
    const video = medias.find((item) => item?.type === 'video');

    // Douyin photo posts are image carousels; video posts may expose multiple
    // quality variants. Send every slide, but only one video to avoid duplicates.
    if (images.length) {
      await replyWithDownloaderMedia(ctx, { ...response, result: { ...result, medias: images } }, { kind: 'image' });
      return;
    }
    if (video) {
      await replyWithDownloaderMedia(ctx, { ...response, result: { ...result, medias: [video] } }, { kind: 'video' });
      return;
    }
    await replyWithDownloaderMedia(ctx, response, { kind: 'video' });
  },
};
