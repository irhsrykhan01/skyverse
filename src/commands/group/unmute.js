import { executeGroupAdmin } from '../../services/group-admin.js';

export const command = {
  name: 'unmute',
  description: 'Mencabut mute anggota.',
  category: 'admin',
  access: 'admin',
  aliases: [],
  usage: 'unmute',
  permission: 'admin',
  cooldown: 2000,
  async execute(ctx) { return executeGroupAdmin(ctx, 'unmute'); },
};
