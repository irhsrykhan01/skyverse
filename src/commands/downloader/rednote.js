import { replyWithDownloaderMedia } from '../../services/providers/downloader-response.js';

export const command = {
  name: 'rednote',
  description: 'Download media RedNote/Xiaohongshu publik.',
  category: 'downloader',
  aliases: ['xhs'],
  usage: 'rednote <url>',
  permission: 'user',
  minArgs: 1,
  maxArgs: 1,
  cooldown: 5000,
  async execute(ctx) {
    const response = await ctx.providers.downloader.rednote(ctx.parsed.args[0]);
    await replyWithDownloaderMedia(ctx, response, { kind: 'auto' });
  },
};
