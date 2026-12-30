import {
  createTicTacToeChallenge, setTicTacToeInviteMessage, expireTicTacToeChallenge,
} from '../../games/tictactoe.js';
import { sendA2UITicTacToe } from '../../platform/whatsapp/a2ui.js';
import { findGroupParticipant, participantMatchesAny } from '../../services/group-target.js';
import { resolveUserDisplay } from '../../security/user-display.js';

function normalizeJid(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  const at = raw.indexOf('@');
  return at < 0 ? raw.split(':')[0] : raw.slice(0, at).split(':')[0] + '@' + raw.slice(at + 1).toLowerCase();
}

function getReplyTarget(message) {
  const content = message?.message ?? message ?? {};
  const contextInfo = content.extendedTextMessage?.contextInfo
    ?? content.imageMessage?.contextInfo
    ?? content.videoMessage?.contextInfo
    ?? content.documentMessage?.contextInfo
    ?? null;
  const participant = contextInfo?.participant ?? null;
  return participant && /@(s\.whatsapp\.net|lid|hosted\.lid)$/.test(participant) ? participant : null;
}

export const command = {
  name: 'tictactoe',
  description: 'Mainkan Tic-Tac-Toe interaktif melawan AI atau tantang anggota grup.',
  category: 'games',
  aliases: ['ttt'],
  usage: 'tictactoe [ai|cpu] | tictactoe @pemain | reply pesan pemain dengan .tictactoe',
  permission: 'user',
  minArgs: 0,
  maxArgs: 1,
  cooldown: 5000,
  cost: 0,
  async execute(ctx) {
    const args = Array.isArray(ctx.parsed?.args) ? ctx.parsed.args : [];
    const mode = String(args[0] ?? '').trim().toLowerCase();
    if (mode && !['ai', 'cpu'].includes(mode) && !mode.startsWith('@')) {
      await ctx.reply('Mode tidak dikenal. Gunakan .tictactoe, .tictactoe ai, atau .tictactoe cpu. Untuk PvP, tag atau reply pesan anggota grup.');
      return;
    }

    const mentioned = ctx.message?.message?.extendedTextMessage?.contextInfo?.mentionedJid ?? [];
    const target = mentioned.find(Boolean) ?? getReplyTarget(ctx.message);
    const botIdentity = ctx.socket?.user ?? {};
    const botAccounts = new Set(
      [botIdentity.id, botIdentity.lid, botIdentity.pn, botIdentity.phoneNumber]
        .filter(Boolean)
        .map((value) => {
          const raw = String(value);
          return normalizeJid(raw.includes('@') ? raw : raw.replace(/\D/g, '') + '@s.whatsapp.net');
        }),
    );
    const targetIsBot = target ? botAccounts.has(normalizeJid(target)) : false;

    // No target, explicit AI mode, or a reply/mention to SkyVerse opens the
    // self-contained WebView game. It works in both groups and private chats.
    if (!target || mode === 'ai' || mode === 'cpu' || targetIsBot) {
      try {
        await sendA2UITicTacToe(ctx.socket, ctx.chatId);
      } catch (error) {
        await ctx.reply('Kartu Tic-Tac-Toe belum berhasil dikirim. ' + String(error?.message ?? error).slice(0, 180));
        throw error;
      }
      return;
    }

    if (!ctx.isGroup) {
      await ctx.reply('Mode PvP hanya tersedia di grup. Untuk bermain melawan AI, gunakan .tictactoe.');
      return;
    }

    const metadata = await ctx.getGroupMetadata();
    const participants = metadata?.participants ?? [];
    const player1Participant = findGroupParticipant(participants, ctx.senderJid);
    const player2Participant = findGroupParticipant(participants, target);
    if (!player2Participant) {
      await ctx.reply('Pemain kedua harus merupakan anggota grup ini. Untuk melawan AI, gunakan .tictactoe ai.');
      return;
    }
    if (participantMatchesAny(player2Participant, [ctx.senderJid, ctx.senderPhoneJid])) {
      await ctx.reply('Pilih anggota grup lain, bukan akun kamu sendiri.');
      return;
    }

    const player1 = player1Participant?.id ?? ctx.senderJid;
    const player2 = player2Participant.id ?? target;
    if (normalizeJid(player1) === normalizeJid(player2)) {
      await ctx.reply('Kamu tidak bisa bermain melawan akunmu sendiri.');
      return;
    }

    const player1User = ctx.repositories?.users?.get?.(player1) ?? null;
    const player2User = ctx.repositories?.users?.get?.(player2) ?? null;
    const player1Display = resolveUserDisplay({ jid: player1, user: player1User, participant: player1Participant, pushName: player1Participant?.notify ?? player1Participant?.name ?? (player1 === ctx.senderJid ? ctx.message?.pushName : null), phoneJid: player1Participant?.pn ?? null }).label;
    const player2Display = resolveUserDisplay({ jid: player2, user: player2User, participant: player2Participant, pushName: player2Participant?.notify ?? player2Participant?.name ?? null, phoneJid: player2Participant?.pn ?? null }).label;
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
          '❌ ' + player1Display + ' menantang ' + player2Display + '!',
          '',
          'Pemain kedua, balas pesan undangan ini dengan:',
          '*TERIMA* — untuk mulai bermain.',
          '*TOLAK* — untuk menolak undangan.',
          '',
          '⏳ Undangan berlaku selama 60 detik. Jika tidak dijawab, undangan otomatis kedaluwarsa.',
        ].join('\n'),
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
            text: '⏰ Undangan Tic-Tac-Toe untuk ' + resolveUserDisplay({ jid: expired.player2, user: ctx.repositories?.users?.get?.(expired.player2) ?? null }).label + ' kedaluwarsa. Game tidak jadi dimulai.',
            mentions: [expired.player2],
          });
        } catch {}
      }
    }, Math.max(0, challenge.expiresAt - Date.now()));
    timer.unref?.();
  },
};
