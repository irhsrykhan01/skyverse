import { startGame } from '../../games/manager.js';

export const command = {
  name: 'susunkata',
  description: 'Menyusun huruf acak menjadi kata yang benar.',
  category: 'games',
  aliases: ['skata'],
  usage: 'susunkata',
  permission: 'user',
  minArgs: 0,
  maxArgs: 0,
  cooldown: 3000,
  cost: 0,
  async execute(ctx) {
    await startGame(ctx, 'susunkata');
  },
};
