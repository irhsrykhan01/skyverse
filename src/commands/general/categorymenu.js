import { sendA2UICategoryMenu } from '../../platform/whatsapp/a2ui.js';
import { resolveMenuCategory } from '../../core/menu-categories.js';

export const command = {
  name: 'categorymenu',
  description: 'Menampilkan daftar command dalam kategori yang dipilih.',
  category: 'system',
  permission: 'user',
  hidden: true,
  minArgs: 1,
  maxArgs: 2,
  usage: 'categorymenu <category> [page]',
  async execute(ctx) {
    const requested = String(ctx.parsed.args[0] ?? '').trim();
    const category = resolveMenuCategory(requested);
    if (!category) {
      await ctx.reply(`Kategori tidak tersedia: ${requested}`);
      return;
    }
    const rawPage = ctx.parsed.args[1] ?? '1';
    if (!/^\d+$/.test(rawPage) || Number(rawPage) < 1) {
      await ctx.reply('Nomor halaman harus berupa bilangan bulat positif.');
      return;
    }
    const permissionLevel = await ctx.permissionLevel('admin');
    await sendA2UICategoryMenu(ctx.socket, ctx.chatId, {
      permissionLevel,
      config: ctx.config,
      registry: ctx.registry,
      chatType: ctx.chatType,
      category,
      page: Number(rawPage),
    });
  },
};
