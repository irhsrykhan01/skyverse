import { replyWithProviderSticker } from '../../services/providers/media-response.js';
import { preserveMultilineText } from '../../utils/text.js';

export const command = {
  name: 'brat',
  description: 'Membuat stiker Brat dari teks menggunakan aqul-brat.',
  category: 'sticker',
  aliases: [],
  usage: 'brat <teks>',
  permission: 'user',
  minArgs: 1,
  cooldown: 3000,
  async execute(ctx) {
    const response = await ctx.providers.makers.brat(preserveMultilineText(ctx.parsed.rawArgs ?? '').trim());
    await replyWithProviderSticker(ctx, response, { baseUrl: ctx.config.bratBaseUrl });
  },
};
