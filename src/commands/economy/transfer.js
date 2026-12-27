import { findGroupParticipant, getGroupTarget, participantMatchesAny } from '../../services/group-target.js';
import { UNLIMITED_SYMBOL } from '../../economy/config.js';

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
    const amountText = String(ctx.parsed.args.at(-1) ?? '').trim();
    const amount = /^\d+$/.test(amountText) ? Number(amountText) : NaN;
    if (!target || !Number.isSafeInteger(amount) || amount < 100 || amount > 5000) {
      await ctx.reply('Tag/reply anggota lalu masukkan nominal bilangan bulat 100–5.000. Contoh: .transfer @user 500');
      return;
    }

    const metadata = await ctx.getGroupMetadata();
    const participant = findGroupParticipant(metadata?.participants, target);
    if (!participant) throw new Error('Penerima harus merupakan anggota grup ini.');
    const senderAliases = [ctx.senderJid, ctx.senderPhoneJid].filter(Boolean);
    if (participantMatchesAny(participant, senderAliases)) {
      throw new Error('Tidak dapat transfer Coin ke akun sendiri.');
    }
    const botAliases = [ctx.socket?.user?.id, ctx.socket?.user?.pn, ctx.socket?.user?.lid].filter(Boolean);
    if (participantMatchesAny(participant, botAliases)) {
      throw new Error('Tidak dapat transfer Coin ke akun bot SkyVerse.');
    }

    const recipientAliases = [participant.id, participant.pn, participant.lid, target].filter(Boolean);
    const recipient = participant.id ?? participant.pn ?? participant.lid ?? target;
    const result = ctx.economy.transfer(ctx.senderJid, recipient, amount, {
      pushName: ctx.message?.pushName ?? null,
      senderAliases,
      recipientAliases,
      botJid: botAliases,
      botAliases,
    });
    if (!result.ok) {
      await ctx.reply(result.reason === 'funds'
        ? 'Coin tidak cukup. Nominal: ' + amount + ' + fee ' + (result.fee ?? Math.ceil(amount * 0.05))
          + ' = ' + (result.totalDebit ?? amount + Math.ceil(amount * 0.05)) + ' Coin. Saldo: ' + result.balance
        : result.reason === 'self'
          ? 'Tidak dapat transfer Coin ke akun sendiri.'
          : result.reason === 'bot'
            ? 'Tidak dapat transfer Coin ke akun bot.'
            : result.reason === 'recipient'
              ? 'Penerima tidak valid atau akun tidak tersedia.'
              : result.reason === 'recipient_balance_limit'
                ? 'Saldo penerima sudah mencapai batas aman Coin. Transfer dibatalkan.'
                : result.reason === 'balance_limit'
                  ? 'Saldo pengirim atau penerima tidak valid. Transfer dibatalkan.'
                  : 'Transfer minimal 100 dan maksimal 5.000 Coin dengan nominal bilangan bulat.');
      return;
    }

    await ctx.reply(
      '✅ Transfer ' + amount + ' 🪙 berhasil ke @' + result.recipientJid.split('@')[0]
      + '.\nFee transfer: ' + result.fee + ' 🪙'
      + '\nTotal dipotong: ' + result.totalDebit + ' 🪙'
      + '\nSaldo kamu: ' + (result.unlimited ? UNLIMITED_SYMBOL : result.balance) + ' 🪙',
      { sendOptions: { mentions: [result.recipientJid] } },
    );
    await ctx.economy.persist();
  },
};
