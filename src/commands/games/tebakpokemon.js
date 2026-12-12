import { startGame } from '../../games/manager.js';

export const command = {
  name: 'tebakpokemon',
  description: 'Menebak nama Pokémon dari artwork resminya.',
  category: 'games',
  aliases: ['tpokemon'],
  usage: 'tebakpokemon',
  permission: 'user',
  minArgs: 0,
  maxArgs: 0,
  cooldown: 3000,
  cost: 0,
  async execute(ctx) {
    await startGame(ctx, 'tebakpokemon');
  },
};
