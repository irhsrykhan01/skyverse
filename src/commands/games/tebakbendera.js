import { startGame } from '../../games/manager.js';

export const command = {
  name: 'tebakbendera',
  description: 'Menebak nama negara dari gambar benderanya.',
  category: 'games',
  aliases: ['tbendera'],
  usage: 'tebakbendera',
  permission: 'user',
  minArgs: 0,
  maxArgs: 0,
  cooldown: 3000,
  cost: 0,
  async execute(ctx) {
    await startGame(ctx, 'tebakbendera');
  },
};
