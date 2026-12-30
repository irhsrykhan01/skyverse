import { submitFeedback } from '../../services/user-feedback.js';

export const command = {
  name: 'request',
  description: 'Mengirim saran atau permintaan fitur kepada Owner.',
  category: 'general',
  permission: 'user',
  usage: 'request <isi saran/fitur>',
  minArgs: 1,
  maxArgs: null,
  async execute(ctx) { await submitFeedback(ctx, 'request'); },
};
