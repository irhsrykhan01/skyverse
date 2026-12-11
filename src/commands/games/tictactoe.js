import { startTicTacToe, renderBoard, stopTicTacToe, updateTicTacToeMessage } from '../../games/tictactoe.js';
import { findGroupParticipant, participantMatchesAny } from '../../services/group-target.js';

export const command = {
  name: 'tictactoe',
  description: 'Memulai Tic-Tac-Toe dua pemain di grup.',
  category: 'games',
  aliases: ['ttt'],
  usage: 'tictactoe @pemain',
  permission: 'user',
  minArgs: 0,
  maxArgs: 1,
  cooldown: 5000,
  cost: 0,
  async execute(ctx) {
    if (!ctx.isGroup) {
      await ctx.reply('Tic-Tac-Toe hanya bisa dimainkan di grup.');
      return;
    }
    const mentioned = ctx.message?.message?.extendedTextMessage?.contextInfo?.mentionedJid ?? [];
    const target = mentioned.find(Boolean);
    if (!target) {
      await ctx.reply(`Tag satu pemain untuk memulai. Contoh: ${ctx.config.prefix}tictactoe @pemain`);
      return;
    }

    const metadata = await ctx.getGroupMetadata();
    const participants = metadata?.participants ?? [];
    const player1Participant = findGroupParticipant(participants, ctx.senderJid);
    const player2Participant = findGroupParticipant(participants, target);
    if (!player2Participant) {
      await ctx.reply('Pemain kedua harus merupakan anggota grup ini.');
      return;
    }
    if (participantMatchesAny(player2Participant, [ctx.senderJid, ctx.senderPhoneJid])) {
      await ctx.reply('Pilih anggota grup lain, bukan akun kamu sendiri.');
      return;
    }

    const player1 = player1Participant?.id ?? ctx.senderJid;
    const player2 = player2Participant.id ?? target;
    const game = startTicTacToe(ctx.chatId, { player1, player2 });
    if (!game) {
      await ctx.reply('Salah satu pemain atau grup masih memiliki game Tic-Tac-Toe aktif. Selesaikan dulu sebelum memulai game baru.');
      return;
    }
    let sent;
    try {
      sent = await ctx.socket.sendMessage(ctx.chatId, {
        text: [
          '🎮 *TIC-TAC-TOE*',
          '',
          `❌ @${player1.split('@')[0]}`,
          `⭕ @${player2.split('@')[0]}`,
          '',
          renderBoard(game.board),
          '',
          `Giliran: @${player1.split('@')[0]}`,
          'Pilih kotak dengan membalas pesan ini memakai angka 1–9.',
        ].join('\n'),
        mentions: [player1, player2],
      }, { quoted: ctx.message });
    } catch (error) {
      stopTicTacToe(ctx.chatId);
      throw error;
    }
    if (!sent?.key?.id) {
      stopTicTacToe(ctx.chatId);
      await ctx.reply('Game gagal dimulai karena pesan tidak mendapatkan ID.');
      return;
    }
    updateTicTacToeMessage(ctx.chatId, sent.key.id);
  },
};
