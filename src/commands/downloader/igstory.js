import { replyWithDownloaderMedia } from '../../services/providers/downloader-response.js';

export const command = {
  name: 'igstory',
  description: 'Download Instagram Story publik yang dapat diakses provider.',
  category: 'downloader',
  aliases: [],
  usage: 'igstory <url>',
  permission: 'user',
  access: 'premium',
  minArgs: 1,
  maxArgs: 1,
  cooldown: 5000,
  async execute(ctx) {
    const response = await ctx.providers.downloader.instagramStory(ctx.parsed.args[0]);
    await replyWithDownloaderMedia(ctx, response, { kind: 'auto' });
  },
};
