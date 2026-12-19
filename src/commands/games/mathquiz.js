import { startMathQuiz, formatMathQuestion, updateMathQuizMessage, getMathQuiz, stopMathQuiz } from '../../games/mathquiz.js';

export const command = {
  name: 'mathquiz',
  description: 'Memulai kuis matematika singkat dan mendapat Coin jika benar.',
  category: 'games',
  aliases: ['mathq'],
  usage: 'mathquiz',
  permission: 'user',
  minArgs: 0,
  maxArgs: 0,
  cooldown: 5000,
  cost: 0,
  async execute(ctx) {
    if (!ctx.isGroup) {
      await ctx.reply('Math Quiz hanya bisa dimainkan di grup.');
      return;
    }
    if (getMathQuiz(ctx.senderJid)) {
      await ctx.reply('Kamu masih punya sesi Math Quiz aktif. Reply soal sebelumnya dengan jawabannya.');
      return;
    }
    const session = startMathQuiz(ctx.senderJid, { chatId: ctx.chatId });
    if (!session) {
      await ctx.reply('Server sedang mencapai kapasitas sesi game. Coba lagi setelah ada sesi yang berakhir.');
      return;
    }
    let sent;
    try {
      sent = await ctx.socket.sendMessage(ctx.chatId, {
        text: [
          '🧠 *MATH QUIZ*',
          '',
          formatMathQuestion(session),
          '',
          'Balas pesan ini dengan jawaban angka.',
          'Sesi berlaku selama 5 menit.',
        ].join('\n'),
      }, { quoted: ctx.message });
    } catch (error) {
      stopMathQuiz(ctx.senderJid);
      throw error;
    }
    if (!sent?.key?.id) {
      stopMathQuiz(ctx.senderJid);
      await ctx.reply('Kuis gagal dimulai karena pesan soal tidak mendapatkan ID.');
      return;
    }
    updateMathQuizMessage(ctx.senderJid, sent.key.id);
  },
};
