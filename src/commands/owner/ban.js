import { canonicalPhoneJid } from '../../security/bans.js';

function getTarget(ctx) {
  const mentioned = ctx.message?.message?.extendedTextMessage?.contextInfo?.mentionedJid ?? [];
  const reply = ctx.message?.message?.extendedTextMessage?.contextInfo?.participant
    ?? ctx.message?.message?.extendedTextMessage?.contextInfo?.participantAlt;
  if (mentioned[0]) return { jid: canonicalPhoneJid(mentioned[0], ctx.repositories), inlineTarget: true };
  if (reply) return { jid: canonicalPhoneJid(reply, ctx.repositories), inlineTarget: false };
  return { jid: canonicalPhoneJid(ctx.parsed.args[0], ctx.repositories), inlineTarget: true };
}

export const command = {
  name: 'ban',
  description: 'Memblokir pengguna dari seluruh fitur bot.',
  category: 'owner',
  permission: 'owner',
  usage: 'ban @target|reply|nomor [alasan]',
  minArgs: 0,
  maxArgs: null,
  async execute(ctx) {
    const { jid: target, inlineTarget } = getTarget(ctx);
    const owner = canonicalPhoneJid(ctx.config.ownerNumber, ctx.repositories);
    const bot = canonicalPhoneJid(ctx.socket?.user?.pn ?? ctx.socket?.user?.id, ctx.repositories);
    if (!target) return ctx.reply('Target tidak valid. Gunakan tag, reply, atau nomor WhatsApp.');
    if (target === owner || ctx.identity?.isOwner?.(target)) return ctx.reply('Owner selalu kebal dan tidak dapat di-ban.');
    if (target === canonicalPhoneJid(ctx.senderPhoneJid ?? ctx.senderJid, ctx.repositories)) return ctx.reply('Kamu tidak dapat memblokir akun sendiri.');
    if (bot && target === bot) return ctx.reply('Akun bot tidak dapat di-ban.');
    const rawReason = inlineTarget ? ctx.parsed.rawArgs.replace(/^\S+\s*/, '') : ctx.parsed.rawArgs;
    const reason = rawReason.trim().replace(/@[a-z.]+/gi, '[ID]').slice(0, 300) || '-';
    const db = ctx.economy.database;
    db.exec('INSERT INTO banned_users(user_jid,reason,banned_by,banned_at) VALUES(?,?,?,?) ON CONFLICT(user_jid) DO UPDATE SET reason=excluded.reason,banned_by=excluded.banned_by,banned_at=excluded.banned_at',
      [target, reason, canonicalPhoneJid(ctx.senderPhoneJid ?? ctx.senderJid, ctx.repositories) ?? 'owner', Date.now()]);
    await ctx.reply('Pengguna +' + target.split('@')[0] + ' berhasil di-ban. Alasan: ' + reason);
  },
};
