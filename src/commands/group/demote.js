import { executeGroupAdmin } from '../../services/group-admin.js';

export const command = {
  name: 'demote',
  description: 'Menurunkan admin grup.',
  category: 'admin',
  access: 'admin',
  aliases: [],
  usage: 'demote',
  permission: 'admin',
  cooldown: 2000,
  async execute(ctx) { return executeGroupAdmin(ctx, 'demote'); },
};
