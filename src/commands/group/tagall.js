import { preserveMultilineText } from '../../utils/text.js';

export const command = {
  name: 'tagall',
  description: 'Mention seluruh anggota group dengan teks.',
  category: 'admin',
  access: 'admin',
  aliases: [],
  usage: 'tagall [teks]',
  permission: 'admin',
  cooldown: 5000,
  async execute(ctx) {
    const text = preserveMultilineText(ctx.parsed.rawArgs ?? '');
    await ctx.group.tagAll(ctx, text);
  },
};
