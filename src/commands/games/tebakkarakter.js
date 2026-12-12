import { startGame } from '../../games/manager.js';

export const command = {
  name: 'tebakkarakter',
  description: 'Menebak karakter Rick and Morty dari gambarnya.',
  category: 'games',
  aliases: ['tkarakter'],
  usage: 'tebakkarakter',
  permission: 'user',
  minArgs: 0,
  maxArgs: 0,
  cooldown: 3000,
  cost: 0,
  async execute(ctx) {
    await startGame(ctx, 'tebakkarakter');
  },
};
