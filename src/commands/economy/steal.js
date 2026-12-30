import { findGroupParticipant, getGroupTarget, participantMatchesAny } from '../../services/group-target.js';
import { ECONOMY_GAME_RULES } from '../../economy/gameRules.js';
import { resolveUserDisplay } from '../../security/user-display.js';

export const command = {
  name: 'steal',
  description: 'Mencoba mencuri sebagian Coin anggota grup.',
  category: 'economy',
  access: 'npc',
  aliases: [],
  usage: 'steal @user',
  permission: 'user',
  minArgs: 0,
  maxArgs: 1,
  cooldown: 0,
  cost: 0,
  async execute(ctx) {
    if (!ctx.isGroup) {
      await ctx.reply('Command .steal hanya dapat digunakan di grup.');
      return;
    }
    const target = getGroupTarget(ctx.message, ctx.parsed.args);
    if (!target) {
      await ctx.reply('Tag atau reply anggota yang ingin menjadi target. Contoh: .steal @user');
      return;
    }
    const metadata = await ctx.getGroupMetadata();
    const participant = findGroupParticipant(metadata?.participants, target);
    if (!participant) {
      await ctx.reply('Target harus merupakan anggota grup ini.');
      return;
    }
    const senderAliases = [ctx.senderJid, ctx.senderPhoneJid].filter(Boolean);
    const targetAliases = [participant.id, participant.pn, participant.lid, target].filter(Boolean);
    if (participantMatchesAny(participant, senderAliases)) {
      await ctx.reply('Tidak dapat mencuri Coin dari akun sendiri.');
      return;
    }
    const botAliases = [ctx.socket?.user?.id, ctx.socket?.user?.pn, ctx.socket?.user?.lid].filter(Boolean);
    if (participantMatchesAny(participant, botAliases)) {
      await ctx.reply('Akun bot tidak dapat menjadi target .steal.');
      return;
    }
    const mappedPhone = [participant.lid, participant.id, target]
      .filter((jid) => typeof jid === 'string' && jid.endsWith('@lid'))
      .map((lid) => ctx.repositories.users.getPhoneJidByLid?.(lid))
      .find(Boolean);
    const candidateJids = [participant.pn, mappedPhone, participant.id, participant.lid, target]
      .filter((jid) => typeof jid === 'string' && jid)
      .map((jid) => jid.replace(/:\\d+@/, '@'));
    const victimJid = candidateJids.find((jid) => ctx.repositories.users.get(jid))
      ?? participant.pn ?? mappedPhone ?? participant.id ?? participant.lid ?? target;
    const mappedAttackerPhone = String(ctx.senderJid ?? '').endsWith('@lid')
      ? ctx.repositories.users.getPhoneJidByLid?.(ctx.senderJid)
      : null;
    const attackerJid = ctx.senderPhoneJid ?? mappedAttackerPhone ?? ctx.senderJid;
    const result = ctx.economy.steal(attackerJid, victimJid, {
      rules: ECONOMY_GAME_RULES.steal,
      attackerName: ctx.message?.pushName ?? null,
      victimName: participant.notify ?? participant.name ?? null,
      botAliases,
    });
    const victim = resolveUserDisplay({
      jid: victimJid,
      user: ctx.repositories.users.get(victimJid),
      participant,
      pushName: participant.notify ?? participant.name ?? null,
      phoneJid: participant.pn ?? null,
    }).label;
    if (!result.ok) {
      const messages = {
        self: 'Tidak dapat mencuri Coin dari akun sendiri.',
        protected: 'Owner, Premium Unlimited, dan akun bot tidak dapat menjadi target atau pelaku .steal.',
        account: 'Data akun penyerang atau target tidak tersedia.',
        attacker_funds: 'Saldo kamu minimal harus 150 Coin untuk mencoba .steal.',
        victim_funds: 'Target harus memiliki minimal 300 Coin agar dapat menjadi target .steal.',
        daily_limit: 'Batas percobaan .steal hari ini sudah mencapai 5 kali.',
        cooldown: 'Cooldown .steal masih aktif. Coba lagi nanti.',
        shield: 'Target sedang dilindungi shield .steal. Coba target lain.',
        balance: 'Saldo tidak valid. Transaksi dibatalkan.',
        balance_limit: 'Transaksi dibatalkan karena batas aman saldo Coin.',
      };
      await ctx.reply(messages[result.reason] ?? 'Percobaan .steal tidak dapat diproses.');
      return;
    }
    if (result.success) {
      await ctx.reply('🎯 Berhasil mencuri ' + result.amount.toLocaleString('id-ID')
        + ' Coin dari ' + victim + '.\nSaldo kamu: ' + result.attackerBalance.toLocaleString('id-ID') + ' Coin.',
      { sendOptions: { mentions: [victimJid] } });
    } else {
      await ctx.reply('❌ Gagal mencuri Coin dari ' + victim + '. Denda '
        + result.fine.toLocaleString('id-ID') + ' Coin telah dibakar dan tidak diberikan kepada target.'
        + '\nSaldo kamu: ' + result.attackerBalance.toLocaleString('id-ID') + ' Coin.',
      { sendOptions: { mentions: [victimJid] } });
    }
    await ctx.economy.persist();
  },
};
