import { startGame } from '../../games/manager.js';

export const command = {
  name: 'tebakgambar',
  description: 'Menebak ras anjing dari gambar acak.',
  category: 'games',
  aliases: ['tgambar'],
  usage: 'tebakgambar',
  permission: 'user',
  minArgs: 0,
  maxArgs: 0,
  cooldown: 3000,
  cost: 0,
  async execute(ctx) {
    await startGame(ctx, 'tebakgambar');
  },
};
