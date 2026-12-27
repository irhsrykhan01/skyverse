import { replyWithProviderMedia } from '../../services/providers/media-response.js';
import { preserveMultilineText } from '../../utils/text.js';

export const command = {
  name: 'iqc',
  description: 'Membuat IQC dari teks menggunakan Nexray.',
  category: 'sticker',
  aliases: [],
  usage: 'iqc <teks>',
  permission: 'user',
  minArgs: 1,
  cooldown: 3000,
  cost: 10,
  async execute(ctx) {
    const response = await ctx.providers.makers.iqc(preserveMultilineText(ctx.parsed.rawArgs ?? '').trim());
    await replyWithProviderMedia(ctx, response, 'image', null, { baseUrl: ctx.config.nexrayBaseUrl });
  },
};
