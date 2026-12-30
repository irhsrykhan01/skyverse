import { startStage2Game } from '../../games/stage2.js';

export const command = {
  name: 'sambungkata',
  description: 'Mulai lobby permainan sambung kata untuk 2–8 pemain.',
  category: 'games',
  aliases: [],
  usage: 'sambungkata',
  permission: 'user',
  minArgs: 0,
  maxArgs: 0,
  cooldown: 30000,
  cost: 0,
  async execute(ctx) {
    await startStage2Game(ctx, 'sambungkata');
  },
};
