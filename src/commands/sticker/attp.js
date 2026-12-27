import { renderAttpFrames, ATTP_MAX_TEXT_LENGTH } from '../../platform/whatsapp/attp-canvas.js';
import { preserveMultilineText } from '../../utils/text.js';

export const command = {
  name: 'attp',
  description: 'Membuat stiker teks animasi dengan efek pop berwarna.',
  category: 'sticker',
  aliases: ['animtext'],
  usage: 'attp <teks>',
  permission: 'user',
  minArgs: 1,
  maxArgs: null,
  cooldown: 5000,
  async execute(ctx) {
    const text = preserveMultilineText(ctx.parsed.rawArgs ?? '').trim();
    if (!text || text.length > ATTP_MAX_TEXT_LENGTH) {
      throw new Error(`Teks ATTP wajib diisi dan maksimal ${ATTP_MAX_TEXT_LENGTH} karakter.`);
    }
    ctx.media.enqueue(async () => {
      const frames = renderAttpFrames(text);
      const sticker = await ctx.media.toAnimatedStickerFromFrames(frames);
      await ctx.media.send(sticker, 'sticker');
    });
  },
};
