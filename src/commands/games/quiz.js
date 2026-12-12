import { startGame } from '../../games/manager.js';

export const command = {
  name: 'quiz',
  description: 'Memulai kuis pengetahuan umum dengan pilihan jawaban.',
  category: 'games',
  aliases: [],
  usage: 'quiz',
  permission: 'user',
  minArgs: 0,
  maxArgs: 0,
  cooldown: 3000,
  cost: 0,
  async execute(ctx) {
    await startGame(ctx, 'quiz');
  },
};
