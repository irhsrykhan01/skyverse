import { sendA2UIMenu } from '../../platform/whatsapp/a2ui.js';
import { UNLIMITED_SYMBOL } from '../../economy/config.js';
import { resolveUserDisplay } from '../../security/user-display.js';

export async function buildMenuBody(ctx) {
  const permissionLevel = await ctx.permissionLevel('admin');
  const commands = ctx.registry.availableForChat(ctx.chatType, permissionLevel, { isPremium: ctx.isPremium });
  const identity = resolveUserDisplay({
    jid: ctx.senderJid,
    pushName: ctx.message?.pushName ?? null,
    phoneJid: ctx.senderNumber ? String(ctx.senderNumber).replace(/^\\+/, '') + '@s.whatsapp.net' : null,
  });
  const tier = ctx.isOwner
    ? 'Owner'
    : ctx.isPremium
      ? 'Premium User'
      : 'Free User';
  const wallet = ctx.economy?.getWallet?.(ctx.senderJid, {
    pushName: ctx.message?.pushName ?? null,
  });
  const economySummary = wallet
    ? [
      '│ ◦ *Wallet*        : ' + (wallet.coinUnlimited ? UNLIMITED_SYMBOL + ' Coin' : wallet.coins.toLocaleString('id-ID') + ' Coin'),
      '│ ◦ *Limit*         : ' + (wallet.limitUnlimited ? UNLIMITED_SYMBOL : wallet.limit.toLocaleString('id-ID')),
      '│ ◦ *Income harian* : ' + wallet.incomeToday.toLocaleString('id-ID')
        + '/' + wallet.incomeCap.toLocaleString('id-ID') + ' Coin',
      '│ ◦ *Transfer fee* : ' + (wallet.transferFeeRate * 100).toLocaleString('id-ID') + '%',
    ]
    : [];

  return [
    '╭───〔 *SKYVERSE BOT* 〕───',
    '│',
    '│ ◦ *User*          : ' + identity.label,
    '│ ◦ *Tier*          : ' + tier,
    '│ ◦ *Total Command* : ' + commands.length.toLocaleString('id-ID') + ' Commands',
    ...economySummary,
    '│',
    '╰────────────────────',
    'Selamat datang di Skyverse Bot!. ☁',
    '',
    '> SkyVerse adalah bot WhatsApp atau asisten virtual WhatsApp yang siap bantu kamu bikin stiker, download video, sampai main game seru!',
    '',
    'Butuh bantuan atau ingin request fitur? Ketik *.owner* untuk menghubungi admin.',
  ].join('\n');
}

export const command = {
  name: 'menu',
  description: 'Menampilkan menu utama SkyVerse dengan A2UI.',
  category: 'general',
  aliases: [],
  permission: 'user',
  usage: 'menu',
  async execute(ctx) {
    await sendA2UIMenu(ctx.socket, ctx.chatId, {
      config: ctx.config,
      registry: ctx.registry,
      chatType: ctx.chatType,
      permissionLevel: await ctx.permissionLevel('admin'),
      isPremium: ctx.isPremium,
      body: await buildMenuBody(ctx),
    });
  },
};
