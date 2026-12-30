import { submitFeedback } from '../../services/user-feedback.js';

export const command = {
  name: 'report',
  description: 'Mengirim laporan bug atau masalah kepada Owner.',
  category: 'general',
  permission: 'user',
  usage: 'report <isi laporan bug/masalah>',
  minArgs: 1,
  maxArgs: null,
  async execute(ctx) { await submitFeedback(ctx, 'report'); },
};
