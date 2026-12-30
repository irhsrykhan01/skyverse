import { startStage2Game } from '../../games/stage2.js';

export const command = {
  name: 'family100',
  description: 'Mulai permainan tebak jawaban survei Family 100.',
  category: 'games',
  aliases: [],
  usage: 'family100',
  permission: 'user',
  minArgs: 0,
  maxArgs: 0,
  cooldown: 20000,
  cost: 0,
  async execute(ctx) {
    await startStage2Game(ctx, 'family100');
  },
};
