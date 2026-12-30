import { executeGroupAdmin } from '../../services/group-admin.js';

export const command = {
  name: 'close',
  description: 'Menutup grup.',
  category: 'admin',
  access: 'admin',
  aliases: [],
  usage: 'close',
  permission: 'admin',
  cooldown: 2000,
  async execute(ctx) { return executeGroupAdmin(ctx, 'close'); },
};
