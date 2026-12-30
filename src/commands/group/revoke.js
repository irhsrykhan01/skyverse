import { executeGroupAdmin } from '../../services/group-admin.js';

export const command = {
  name: 'revoke',
  description: 'Mereset link undangan grup.',
  category: 'admin',
  access: 'admin',
  aliases: [],
  usage: 'revoke',
  permission: 'admin',
  cooldown: 2000,
  async execute(ctx) { return executeGroupAdmin(ctx, 'revoke'); },
};
