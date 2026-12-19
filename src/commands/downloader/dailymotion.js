import { replyWithDownloaderMedia } from '../../services/providers/downloader-response.js';

export const command = {
  name: 'dailymotion',
  description: 'Download video Dailymotion publik.',
  category: 'downloader',
  aliases: [],
  usage: 'dailymotion <url>',
  permission: 'user',
  minArgs: 1,
  maxArgs: 1,
  cooldown: 5000,
  async execute(ctx) {
    const response = await ctx.providers.downloader.dailymotion(ctx.parsed.args[0]);
    await replyWithDownloaderMedia(ctx, response, { kind: 'auto' });
  },
};
