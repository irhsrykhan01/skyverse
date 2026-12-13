import fs from 'node:fs';
import { prepareWAMessageMedia } from '@whiskeysockets/baileys';
import { getMenuCategoryLabel, resolveMenuCategory } from '../../core/menu-categories.js';

const SUPPORT_URL = 'https://saweria.co/irhsrykhan';
const SUPPORT_THUMBNAIL = new URL('../../../assets/link-preview/skylabs-banner.jpg.b64', import.meta.url);

async function buildCategoryMenu(ctx, category) {
  const permissionLevel = await ctx.permissionLevel('admin');
  const commands = ctx.registry.availableForChat(ctx.chatType, permissionLevel)
    .filter((item) => item.category === category);
  if (!commands.length) return null;

  const userNumber = ctx.senderNumber
    ? `+${String(ctx.senderNumber).replace(/^\\+/, '')}`
    : 'Tidak tersedia';
  const tier = ctx.isOwner
    ? 'Owner'
    : ctx.user?.is_premium
      ? 'Premium User'
      : 'Free User';
  const label = getMenuCategoryLabel(category);
  const lines = [
    '╭───〔 *SKYVERSE BOT* 〕───',
    '│',
    `│ ◦ *User*          : ${userNumber}`,
    `│ ◦ *Tier*          : ${tier}`,
    `│ ◦ *Total Command* : ${commands.length} Commands`,
    '│',
    '╰────────────────────',
    `> ${label} — daftar command yang tersedia.`,
    '\u034F'.repeat(1800),
    '',
    `╭─「 *${label.toUpperCase()}* 」`,
  ];

  commands.forEach((item, index) => {
    const branch = index === commands.length - 1 ? '╰' : '├';
    lines.push(`${branch} ${ctx.config.prefix}${item.name}`);
  });
  lines.push('', 'Support SkyVerse:', SUPPORT_URL);
  return lines.join('\\n');
}

export const command = {
  name: 'categorymenu',
  description: 'Menampilkan seluruh command kategori terpilih dalam pesan teks.',
  category: 'system',
  permission: 'user',
  hidden: true,
  minArgs: 1,
  maxArgs: 1,
  usage: 'categorymenu <category>',
  async execute(ctx) {
    const requested = String(ctx.parsed.args[0] ?? '').trim();
    const category = resolveCategory(requested);
    if (!category) {
      await ctx.reply(`Kategori tidak tersedia: ${requested}`);
      return;
    }

    const text = await buildCategoryMenu(ctx, category);
    if (!text) {
      await ctx.reply(`Belum ada command yang tersedia dalam kategori ${getMenuCategoryLabel(category)}.`);
      return;
    }

    const encodedThumbnail = fs.readFileSync(SUPPORT_THUMBNAIL, 'utf8').replace(/\\s+/g, '');
    const thumbnail = Buffer.from(encodedThumbnail, 'base64');
    if (!thumbnail.length) throw new Error('Thumbnail link preview category menu kosong.');

    let highQualityThumbnail;
    let jpegThumbnail = thumbnail;
    try {
      const prepared = await prepareWAMessageMedia(
        { image: thumbnail },
        { upload: ctx.socket.waUploadToServer, mediaTypeOverride: 'thumbnail-link' },
      );
      highQualityThumbnail = prepared?.imageMessage;
      if (highQualityThumbnail?.jpegThumbnail) {
        jpegThumbnail = Buffer.from(highQualityThumbnail.jpegThumbnail);
      }
    } catch (error) {
      console.warn('[SkyVerse] Category menu thumbnail upload failed:', error?.message ?? error);
    }

    const linkPreview = {
      'canonical-url': SUPPORT_URL,
      'matched-text': SUPPORT_URL,
      title: 'SkyLabs — SkyVerse',
      description: 'Dukung pengembangan SkyVerse dan kirim request fitur.',
      jpegThumbnail,
      ...(highQualityThumbnail ? { highQualityThumbnail } : {}),
    };
    const quote = ctx.isChannel || ctx.isBroadcast ? {} : { quoted: ctx.message };
    const sent = await ctx.socket.sendMessage(ctx.chatId, { text, linkPreview }, quote);
    if (!sent?.key?.id) throw new Error('Baileys tidak mengembalikan message key untuk category menu.');
  },
};

function resolveCategory(value) {
  return resolveMenuCategory(value);
}
