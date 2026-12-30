import { executeGroupAdmin } from '../../services/group-admin.js';

export const command = {
  name: 'setgc',
  description: 'Mengubah nama, deskripsi, atau foto grup.',
  category: 'admin',
  access: 'admin',
  aliases: [],
  usage: 'setgc',
  permission: 'admin',
  cooldown: 2000,
  async execute(ctx) { return executeGroupAdmin(ctx, 'setgc'); },
};
