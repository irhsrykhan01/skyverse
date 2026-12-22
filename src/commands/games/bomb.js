import { startBombGame, getBombGame, stopBombGame, updateBombMessage } from '../../games/bomb.js';

const BOARD = `1️⃣ 2️⃣ 3️⃣
4️⃣ 5️⃣ 6️⃣
7️⃣ 8️⃣ 9️⃣`;

export const command = {
  name: 'bomb',
  description: 'Memulai permainan Bomb 3x3.',
  category: 'games',
  aliases: [],
  usage: 'bomb',
  permission: 'user',
  minArgs: 0,
  maxArgs: 0,
  cooldown: 3000,
  cost: 0,
  async execute(ctx) {
    if (getBombGame(ctx.senderJid)) {
      await ctx.reply('Kamu masih punya game Bomb yang sedang berjalan. Reply pesan game Bomb tersebut untuk lanjut.');
      return;
    }

    const receipt = ctx.economy.consumeLimit(ctx.senderJid, { pushName: ctx.message?.pushName ?? null });
    if (!receipt.ok) { await ctx.reply('Limit kamu habis. Tunggu reset harian atau beli tambahan di .shop.'); return; }
    try {
      await ctx.economy.persist();
    } catch (error) {
      ctx.economy.refundLimit(ctx.senderJid, receipt);
      await ctx.economy.persist().catch(() => {});
      throw error;
    }

    const session = startBombGame(ctx.senderJid, { chatId: ctx.chatId });
    if (!session) {
      ctx.economy.refundLimit(ctx.senderJid, receipt);
      await ctx.economy.persist();
      await ctx.reply('Server sedang mencapai kapasitas sesi game. Coba lagi setelah ada sesi yang berakhir.');
      return;
    }

    let sent;
    try { sent = await ctx.socket.sendMessage(ctx.chatId, {
      text: ['💣 *BOMB GAME*', '', 'Pilih Angka di bawah ini untuk di buka isinya!.', '', BOARD, '', 'Ketikkan Angka dan Reply pesan ini.'].join('\n'),
    }, { quoted: ctx.message }); } catch (error) { stopBombGame(ctx.senderJid); ctx.economy.refundLimit(ctx.senderJid, receipt); await ctx.economy.persist(); throw error; }

    if (!sent?.key?.id) {
      stopBombGame(ctx.senderJid);
      ctx.economy.refundLimit(ctx.senderJid, receipt);
      await ctx.economy.persist();
      await ctx.reply('Game gagal dimulai karena pesan game tidak mendapatkan ID.');
      return;
    }

    updateBombMessage(ctx.senderJid, sent.key.id);
    if (!ctx.economy.commitLimit(ctx.senderJid, receipt)) {
      stopBombGame(ctx.senderJid);
      if (ctx.economy.refundLimit(ctx.senderJid, receipt)) await ctx.economy.persist();
      await ctx.reply('Game gagal dimulai karena transaksi Limit tidak dapat diselesaikan. Coba lagi sebentar.');
      return;
    }
    await ctx.economy.persist();
  },
};
