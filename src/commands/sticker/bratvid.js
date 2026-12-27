import { preserveMultilineText } from '../../utils/text.js';

export const command = {
  name: 'bratvid',
  description: 'Membuat stiker animasi Brat dari beberapa frame gambar.',
  category: 'sticker',
  aliases: [],
  usage: 'bratvid <teks>',
  permission: 'user',
  access: 'premium',
  minArgs: 1,
  cooldown: 5000,
  async execute(ctx) {
    const text = preserveMultilineText(ctx.parsed.rawArgs ?? '').trim();
    ctx.media.enqueue(async () => {
      const frames = await ctx.providers.makers.bratFrames(text);
      const animated = await ctx.media.toAnimatedStickerFromFrames(frames);
      await ctx.socket.sendMessage(ctx.chatId, { sticker: animated }, { quoted: ctx.message });
    });
  },
};
