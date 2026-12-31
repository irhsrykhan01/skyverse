export const command = {
  name: 'delremind',
  description: 'Membatalkan pengingat aktif milikmu.',
  category: 'tools',
  usage: 'delremind <8 karakter ID>',
  examples: ['delremind a1b2c3d4'],
  permission: 'user',
  minArgs: 1,
  maxArgs: 1,
  cooldown: 2000,
  async execute(ctx) {
    const id = String(ctx.parsed.args[0] ?? '').trim().toLowerCase();
    if (!/^[a-f0-9]{8}$/.test(id)) throw new Error('Masukkan 8 karakter ID pengingat. Gunakan .listremind untuk melihat ID.');
    const owner = ctx.senderPhoneJid || ctx.senderJid;
    if (!owner || !ctx.reminders) throw new Error('Layanan pengingat belum tersedia.');
    const fullId = ctx.reminders.cancel(id, owner);
    if (!fullId) return ctx.reply('Pengingat tidak ditemukan, sudah selesai, atau bukan milikmu.');
    ctx.cancelScheduledReminder?.(fullId);
    return ctx.reply('Pengingat ' + id + ' berhasil dibatalkan dan timer-nya dihentikan.');
  },
};
