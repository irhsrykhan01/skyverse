import { resolveUserDisplay } from '../../security/user-display.js';

function getTarget(ctx) {
  const mentioned = ctx.message?.message?.extendedTextMessage?.contextInfo?.mentionedJid
    ?? ctx.message?.message?.imageMessage?.contextInfo?.mentionedJid
    ?? ctx.message?.message?.videoMessage?.contextInfo?.mentionedJid;
  if (Array.isArray(mentioned) && mentioned[0]) return mentioned[0];
  return ctx.senderJid;
}

export const command = {
  name: 'profile',
  description: 'Menampilkan profile user dan statistik command.',
  category: 'general',
  aliases: ['me'],
  usage: 'profile [@user]',
  permission: 'user',
  minArgs: 0,
  maxArgs: null,
  cooldown: 3000,
  async execute(ctx) {
    const target = getTarget(ctx);
    const user = ctx.repositories.users.get(target);
    const commandUsage = ctx.repositories.commands.userCommandUsage(target);
    const premium = ctx.premium.getByJid(target) ?? (user?.number ? ctx.premium.getByNumber(user.number) : null);
    const premiumStatus = premium?.active ? (premium.expires_at == null ? 'Premium Lifetime' : 'Premium sampai ' + new Date(Number(premium.expires_at)).toLocaleDateString('id-ID', { timeZone: 'Asia/Jakarta' })) : 'Free';
    const afkRaw = ctx.repositories.settings.get('user', target, 'user.afk', null);
    let afkText = 'Tidak';
    try {
      const afk = afkRaw ? JSON.parse(afkRaw) : null;
      if (afk?.enabled) afkText = `Ya — ${afk.reason || 'AFK'}`;
    } catch {}

    const wallet = user && typeof ctx.economy?.getWallet === 'function'
      ? ctx.economy.getWallet(target, { pushName: user.push_name ?? null })
      : null;
    const identity = resolveUserDisplay({
      jid: target,
      user,
      pushName: target === ctx.senderJid ? ctx.message?.pushName ?? null : null,
      phoneJid: user?.number ? String(user.number) + '@s.whatsapp.net' : null,
    });
    const number = user?.number
      ? resolveUserDisplay({ jid: target, phoneJid: String(user.number) + '@s.whatsapp.net' }).phone
      : identity.phone ?? 'Tidak tersedia';
    await ctx.reply([
      '╭─〔 *PROFILE* 〕',
      `│ Nama     : ${identity.label}`,
      `│ Nomor    : ${number}`,
      `│ Commands : ${Number(commandUsage || 0).toLocaleString('id-ID')}`,
      `│ AFK      : ${afkText}`,
      `│ Membership: ${premiumStatus}`,
      ...(wallet ? [
        `│ Coin     : ${wallet.coinDisplay}`,
        `│ Limit    : ${wallet.limitDisplay}`,
      ] : []),
      user?.created_at ? `│ Sejak    : ${new Date(user.created_at).toLocaleDateString('id-ID')}` : '│ Sejak    : -',
      '╰────────────────',
    ].join('\n'), {
      sendOptions: target?.includes('@') ? { mentions: [target] } : {},
    });
  },
};
