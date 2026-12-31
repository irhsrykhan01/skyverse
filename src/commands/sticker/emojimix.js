import { exploreProviders, friendlyExploreError } from '../../services/explore-providers.js';
import { mediaJobLimiter } from '../../services/media-job-limiter.js';
import { resolveEmojiKitchenUrl, splitEmojiPair } from '../../services/emoji-kitchen.js';

export const command = {
  name: 'emojimix',
  description: 'Menggabungkan dua emoji menjadi stiker Emoji Kitchen.',
  category: 'sticker',
  usage: 'emojimix <emoji1>+<emoji2>',
  examples: ['emojimix 🔥+😃', 'emojimix ☕ ♈'],
  permission: 'user',
  minArgs: 1,
  maxArgs: null,
  cooldown: 5000,
  async execute(ctx) {
    const [first, second] = splitEmojiPair(ctx.parsed.rawArgs);
    const imageUrl = resolveEmojiKitchenUrl(first, second);
    await mediaJobLimiter.run(async () => {
      try {
        const image = await exploreProviders.requestBuffer('emoji-kitchen-gstatic', imageUrl, {
          expectedContentType: 'image/png',
          maxBytes: 1_500_000,
        });
        const sticker = await ctx.media.toSticker(image.data);
        await ctx.media.send(sticker, 'sticker');
      } catch (error) {
        if (Number(error?.status) === 404) throw new Error('Kombinasi emoji belum didukung.');
        throw new Error(friendlyExploreError(error));
      }
    });
  },
};
