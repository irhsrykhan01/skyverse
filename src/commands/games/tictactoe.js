import {
  createTicTacToeChallenge, startTicTacToe, renderBoard, stopTicTacToe,
  setTicTacToeInviteMessage, expireTicTacToeChallenge, updateTicTacToeMessage,
} from '../../games/tictactoe.js';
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
        return raw.includes('@') ? raw : `${raw.replace(/\\D/g, '')}@s.whatsapp.net`;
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

    if (!playAgainstBot) {
      const challenge = createTicTacToeChallenge(ctx.chatId, { player1, player2 });
      if (!challenge) {
        await ctx.reply('Salah satu pemain atau grup masih memiliki sesi Tic-Tac-Toe aktif. Selesaikan atau tunggu sesi sebelumnya berakhir.');
        return;
      }
      let sent;
      try {
        sent = await ctx.socket.sendMessage(ctx.chatId, {
          text: [
            '🎮 *UNDANGAN TIC-TAC-TOE*',
            `❌ @${player1.split('@')[0]} menantang @${player2.split('@')[0]}!`,
            '',
            'Pemain kedua, balas pesan undangan ini dengan:',
            '*TERIMA* — untuk mulai bermain.',
            '*TOLAK* — untuk menolak undangan.',
            '',
            '⏳ Undangan berlaku selama 60 detik. Jika tidak dijawab, undangan otomatis kedaluwarsa.',
          ].join('\\n'),
          mentions: [player1, player2],
        }, { quoted: ctx.message });
      } catch (error) {
        expireTicTacToeChallenge(ctx.chatId, challenge.createdAt, Number.MAX_SAFE_INTEGER);
        throw error;
      }
      if (!sent?.key?.id) {
        expireTicTacToeChallenge(ctx.chatId, challenge.createdAt, Number.MAX_SAFE_INTEGER);
        await ctx.reply('Undangan gagal dikirim karena pesan tidak mendapatkan ID.');
        return;
      }
      setTicTacToeInviteMessage(ctx.chatId, sent.key.id);
      const timer = setTimeout(async () => {
        const expired = expireTicTacToeChallenge(ctx.chatId, challenge.createdAt);
        if (expired) {
          try {
            await ctx.socket.sendMessage(ctx.chatId, {
              text: `⏰ Undangan Tic-Tac-Toe untuk @${expired.player2.split('@')[0]} kedaluwarsa. Game tidak jadi dimulai.`,
              mentions: [expired.player2],
            });
          } catch {}
        }
      }, Math.max(0, challenge.expiresAt - Date.now()));
      timer.unref?.();
      return;
    }

    const game = startTicTacToe(ctx.chatId, { player1, player2, player2Bot: true });
    if (!game) {
      await ctx.reply('Kamu atau grup masih memiliki sesi Tic-Tac-Toe aktif. Selesaikan dulu sebelum memulai game baru.');
      return;
    }
    let sent;
    try {
      sent = await ctx.socket.sendMessage(ctx.chatId, {
        text: [
          '🎮 *TIC-TAC-TOE*',
          '🤖 Mode: Lawan Bot (Normal–Hard)',
          '',
          `❌ @${player1.split('@')[0]}`,
          '⭕ SkyVerse AI',
          '',
          renderBoard(game.board),
          '',
          `Giliran: @${player1.split('@')[0]}`,
          'Pilih kotak dengan membalas pesan ini memakai angka 1–9.',
          '⏳ Jika tidak ada langkah selama 5 menit, sesi otomatis dihentikan.',
        ].join('\\n'),
        mentions: [player1],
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
