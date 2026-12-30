import { executeGroupAdmin } from '../../services/group-admin.js';

export const command = {
  name: 'add',
  description: 'Menambahkan anggota grup.',
  category: 'admin',
  access: 'admin',
  aliases: [],
  usage: 'add',
  permission: 'admin',
  cooldown: 2000,
  async execute(ctx) { return executeGroupAdmin(ctx, 'add'); },
};
