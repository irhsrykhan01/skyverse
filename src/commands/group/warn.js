import { createGroupWarningService, kickAfterWarningLimit, GROUP_WARNING_LIMIT } from '../../services/group-warnings.js';
import { findGroupParticipant, getGroupTarget, participantMatchesAny } from '../../services/group-target.js';
import { resolveUserDisplay } from '../../security/user-display.js';

export const command = {
  name: 'warn',
  description: 'Memberi peringatan kepada anggota group dan menyimpannya secara persisten.',
  category: 'admin',
  access: 'admin',
  aliases: [],
  usage: 'warn @member [alasan]',
  permission: 'admin',
  minArgs: 1,
  maxArgs: null,
  cooldown: 2000,
  async execute(ctx) {
    if (!ctx.isGroup) throw new Error('Command ini hanya bisa dipakai di group.');
    const target = getGroupTarget(ctx.message, ctx.parsed.args);
    if (!target) throw new Error('Mention member yang ingin diberi peringatan.');
    const metadata = await ctx.getGroupMetadata();
    const participant = findGroupParticipant(metadata.participants, target);
    if (!participant) throw new Error('Target bukan anggota group.');
    if (participantMatchesAny(participant, [ctx.senderJid, ctx.senderPhoneJid])) throw new Error('Kamu tidak bisa memberi warning ke diri sendiri.');
    const warningAliases = [participant.id, participant.lid, participant.pn, target].filter(Boolean);
    const mentionTarget = participant.id ?? participant.lid ?? participant.pn ?? target;

    const reason = ctx.parsed.args.filter((item) => !String(item).includes('@')).join(' ').trim() || 'Tidak ada alasan';
    const service = createGroupWarningService(ctx.repositories);
    const count = service.add(ctx.chatId, warningAliases);
    let escalation = null;
    if (count > GROUP_WARNING_LIMIT) {
      try {
        escalation = await kickAfterWarningLimit({ socket: ctx.socket, groupJid: ctx.chatId, participant, warningCount: count });
      } catch {
        escalation = { kicked: false, reason: 'kick_failed' };
      }
    }
    const actionText = escalation?.kicked
      ? '\n🚫 Batas 5 warning terlampaui. Target otomatis dikeluarkan dari grup.'
      : escalation?.reason === 'kick_failed'
        ? '\n⚠️ Auto-kick gagal. Pastikan bot adalah admin grup.'
        : escalation?.reason === 'admin_exempt'
          ? '\nℹ️ Target adalah admin grup, sehingga tidak terkena auto-kick.'
          : '';
    const user = ctx.repositories.users.get(mentionTarget) ?? ctx.repositories.users.get(target);
    const identity = resolveUserDisplay({ jid: mentionTarget, user, participant, pushName: participant.notify ?? participant.name ?? null, phoneJid: participant.pn ?? null });
    await ctx.reply(`⚠️ Warning diberikan.\nTarget: ${identity.label}\nJumlah: ${count}/${GROUP_WARNING_LIMIT}${actionText}\nAlasan: ${reason}`, {
      sendOptions: { mentions: [mentionTarget] },
    });
  },
};
