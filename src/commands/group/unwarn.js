import { createGroupWarningService } from '../../services/group-warnings.js';
import { findGroupParticipant, getGroupTarget } from '../../services/group-target.js';

export const command = {
  name: 'unwarn',
  description: 'Mengurangi satu peringatan anggota group.',
  category: 'admin',
  access: 'admin',
  aliases: [],
  usage: 'unwarn @member',
  permission: 'admin',
  minArgs: 1,
  maxArgs: 1,
  cooldown: 2000,
  async execute(ctx) {
    if (!ctx.isGroup) throw new Error('Command ini hanya bisa dipakai di group.');
    const target = getGroupTarget(ctx.message, ctx.parsed.args);
    if (!target) throw new Error('Mention member yang ingin dikurangi warning-nya.');
    const metadata = await ctx.getGroupMetadata();
    const participant = findGroupParticipant(metadata.participants, target);
    if (!participant) throw new Error('Target bukan anggota group.');
    const warningAliases = [participant.id, participant.lid, participant.pn, target].filter(Boolean);
    const mentionTarget = participant.id ?? participant.lid ?? participant.pn ?? target;
    const service = createGroupWarningService(ctx.repositories);
    const count = service.remove(ctx.chatId, warningAliases);
    await ctx.reply(`✅ Warning dikurangi.\nTarget: @${mentionTarget.split('@')[0]}\nJumlah tersisa: ${count}`, {
      sendOptions: { mentions: [mentionTarget] },
    });
  },
};
