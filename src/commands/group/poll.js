import { executeGroupAdmin } from '../../services/group-admin.js';

export const command = {
  name: 'poll',
  description: 'Membuat polling grup.',
  category: 'admin',
  access: 'admin',
  aliases: [],
  usage: 'poll',
  permission: 'admin',
  cooldown: 2000,
  async execute(ctx) { return executeGroupAdmin(ctx, 'poll'); },
};
