import { findGroupParticipant, getGroupTarget, participantMatchesAny } from '../../services/group-target.js';

export const command = {
  name: 'transfer',
  description: 'Mengirim Coin ke anggota grup.',
  category: 'economy',
  access: 'npc',
  aliases: ['tf'],
  usage: 'transfer @user (100-5000)',
  permission: 'user',
  minArgs: 1,
  maxArgs: 2,
  cooldown: 3000,
  cost: 0,
  async execute(ctx) {
    if (!ctx.isGroup) throw new Error('Transfer Coin hanya dapat dilakukan di dalam grup.');
    const target = getGroupTarget(ctx.message, ctx.parsed.args);
    const amount = Number(ctx.parsed.args.at(-1));
    if (!target || !Number.isSafeInteger(amount)) {
      await ctx.reply('Tag/reply anggota lalu masukkan nominal. Contoh: .transfer @user 500');
      return;
    }

    const metadata = await ctx.getGroupMetadata();
    const participant = findGroupParticipant(metadata?.participants, target);
    if (!participant) throw new Error('Penerima harus merupakan anggota grup ini.');
    if (participantMatchesAny(participant, [ctx.senderJid, ctx.senderPhoneJid])) {
      throw new Error('Tidak dapat transfer Coin ke akun sendiri.');
    }

    const recipient = participant.id ?? target;
    const result = ctx.economy.transfer(ctx.senderJid, recipient, amount, {
      pushName: ctx.message?.pushName ?? null,
    });
    if (!result.ok) {
      await ctx.reply(result.reason === 'funds'
        ? 'Coin kamu tidak cukup. Saldo: ' + result.balance
        : result.reason === 'recipient_balance_limit'
          ? 'Saldo penerima sudah mencapai batas aman Coin. Transfer dibatalkan.'
          : result.reason === 'balance_limit'
            ? 'Saldo pengirim atau penerima tidak valid. Transfer dibatalkan.'
            : 'Transfer minimal 100 dan maksimal 5.000 Coin.');
      return;
    }

    await ctx.reply(
      '✅ Transfer ' + amount + ' 🪙 berhasil ke @' + recipient.split('@')[0]
      + '.\nSaldo kamu: ' + result.balance + ' 🪙',
      { sendOptions: { mentions: [recipient] } },
    );
    await ctx.economy.persist();
  },
};
