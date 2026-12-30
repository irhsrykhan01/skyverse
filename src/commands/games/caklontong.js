import { startStage2Game } from '../../games/stage2.js';

export const command = {
  name: 'caklontong',
  description: 'Mulai tebak-tebakan plesetan khas Indonesia.',
  category: 'games',
  aliases: [],
  usage: 'caklontong',
  permission: 'user',
  minArgs: 0,
  maxArgs: 0,
  cooldown: 15000,
  cost: 0,
  async execute(ctx) {
    await startStage2Game(ctx, 'caklontong');
  },
};
