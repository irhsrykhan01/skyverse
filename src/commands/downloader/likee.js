import { replyWithDownloaderMedia } from '../../services/providers/downloader-response.js';

export const command = {
  name: 'likee',
  description: 'Download video Likee publik dari link berbagi.',
  category: 'downloader',
  aliases: [],
  usage: 'likee <url>',
  permission: 'user',
  minArgs: 1,
  maxArgs: 1,
  cooldown: 5000,
  async execute(ctx) {
    const response = await ctx.providers.downloader.likee(ctx.parsed.args[0]);
    await replyWithDownloaderMedia(ctx, response, { kind: 'auto' });
  },
};
