import { executeGroupAdmin } from '../../services/group-admin.js';

export const command = {
  name: 'open',
  description: 'Membuka grup.',
  category: 'admin',
  access: 'admin',
  aliases: [],
  usage: 'open',
  permission: 'admin',
  cooldown: 2000,
  async execute(ctx) { return executeGroupAdmin(ctx, 'open'); },
};
