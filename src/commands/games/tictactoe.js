import { startTicTacToe, renderBoard, stopTicTacToe, updateTicTacToeMessage } from '../../games/tictactoe.js';
import { findGroupParticipant, participantMatchesAny } from '../../services/group-target.js';

export const command = {
  name: 'tictactoe',
  description: 'Memulai Tic-Tac-Toe melawan anggota grup atau AI SkyVerse.',
  category: 'games',
  aliases: ['ttt'],
  usage: 'tictactoe @pemain | tictactoe @SkyVerse',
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
    const botIdentity = ctx.socket?.user ?? {};
    const normalizeJid = (value) => {
      const raw = String(value ?? '').trim();
      if (!raw) return '';
      const at = raw.indexOf('@');
      return at < 0 ? raw.split(':')[0] : `${raw.slice(0, at).split(':')[0]}@${raw.slice(at + 1).toLowerCase()}`;
    };
    const botJids = [botIdentity.id, botIdentity.lid, botIdentity.phoneNumber]
      .filter(Boolean)
      .map((value) => {
        const raw = String(value);
        return raw.includes('@') ? raw : `${raw.replace(/\D/g, '')}@s.whatsapp.net`;
      });
    const botAccounts = new Set(botJids.map(normalizeJid));
    const targetAccounts = new Set([target, player2Participant?.id, player2Participant?.pn, player2Participant?.lid].filter(Boolean).map(normalizeJid));
    const playAgainstBot = [...targetAccounts].some((jid) => botAccounts.has(jid));
    if (!playAgainstBot && !player2Participant) {
      await ctx.reply('Pemain kedua harus merupakan anggota grup ini atau tag akun bot SkyVerse.');
      return;
    }
    if (!playAgainstBot && participantMatchesAny(player2Participant, [ctx.senderJid, ctx.senderPhoneJid])) {
      await ctx.reply('Pilih anggota grup lain, bukan akun kamu sendiri.');
      return;
    }

    const player1 = player1Participant?.id ?? ctx.senderJid;
    const player2 = playAgainstBot
      ? (botJids.find((jid) => jid.endsWith('@s.whatsapp.net')) ?? botJids[0] ?? target)
      : (player2Participant.id ?? target);
    if (normalizeJid(player1) === normalizeJid(player2)) {
      await ctx.reply('Kamu tidak bisa bermain melawan akunmu sendiri.');
      return;
    }
    const game = startTicTacToe(ctx.chatId, { player1, player2, player2Bot: playAgainstBot });
    if (!game) {
      await ctx.reply('Salah satu pemain atau grup masih memiliki game Tic-Tac-Toe aktif. Selesaikan dulu sebelum memulai game baru.');
      return;
    }
    let sent;
    try {
      sent = await ctx.socket.sendMessage(ctx.chatId, {
        text: [
          '🎮 *TIC-TAC-TOE*',
          playAgainstBot ? '🤖 Mode: Lawan Bot (Normal–Hard)' : '',
          '',
          `❌ @${player1.split('@')[0]}`,
          `⭕ ${playAgainstBot ? 'SkyVerse AI' : '@' + player2.split('@')[0]}`,
          '',
          renderBoard(game.board),
          '',
          `Giliran: @${player1.split('@')[0]}`,
          'Pilih kotak dengan membalas pesan ini memakai angka 1–9.',
        ].join('\n'),
        mentions: playAgainstBot ? [player1] : [player1, player2],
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
