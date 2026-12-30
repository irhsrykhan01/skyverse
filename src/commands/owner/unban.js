import { canonicalPhoneJid } from '../../security/bans.js';

export const command = {
  name: 'unban',
  description: 'Membuka blokir pengguna bot.',
  category: 'owner',
  permission: 'owner',
  usage: 'unban @target|reply|nomor',
  minArgs: 0,
  maxArgs: 1,
  async execute(ctx) {
    const mentioned = ctx.message?.message?.extendedTextMessage?.contextInfo?.mentionedJid ?? [];
    const reply = ctx.message?.message?.extendedTextMessage?.contextInfo?.participant
      ?? ctx.message?.message?.extendedTextMessage?.contextInfo?.participantAlt;
    const target = canonicalPhoneJid(mentioned[0] ?? reply ?? ctx.parsed.args[0], ctx.repositories);
    if (!target) return ctx.reply('Target tidak valid. Gunakan tag, reply, atau nomor WhatsApp.');
    const result = ctx.economy.database.exec('DELETE FROM banned_users WHERE user_jid=?', [target]);
    const changes = Number(ctx.economy.database.get('SELECT changes() AS count')?.count ?? 0);
    await ctx.reply(changes ? 'Ban untuk +' + target.split('@')[0] + ' berhasil dibuka.' : 'Nomor tersebut tidak sedang di-ban.');
  },
};
