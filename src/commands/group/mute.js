import { executeGroupAdmin } from '../../services/group-admin.js';

export const command = {
  name: 'mute',
  description: 'Membisukan anggota grup.',
  category: 'admin',
  access: 'admin',
  aliases: [],
  usage: 'mute',
  permission: 'admin',
  cooldown: 2000,
  async execute(ctx) { return executeGroupAdmin(ctx, 'mute'); },
};
