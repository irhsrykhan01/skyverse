import { executeGroupAdmin } from '../../services/group-admin.js';

export const command = {
  name: 'promote',
  description: 'Menjadikan anggota sebagai admin.',
  category: 'admin',
  access: 'admin',
  aliases: [],
  usage: 'promote',
  permission: 'admin',
  cooldown: 2000,
  async execute(ctx) { return executeGroupAdmin(ctx, 'promote'); },
};
