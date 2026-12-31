export const command = {
  name: 'listremind',
  description: 'Menampilkan pengingat aktif milikmu.',
  category: 'tools',
  usage: 'listremind',
  examples: ['listremind'],
  permission: 'user',
  minArgs: 0,
  maxArgs: 0,
  cooldown: 2000,
  async execute(ctx) {
    const owner = ctx.senderPhoneJid || ctx.senderJid;
    if (!owner || !ctx.reminders) throw new Error('Layanan pengingat belum tersedia.');
    const items = ctx.reminders.list(owner, 100);
    if (!items.length) return ctx.reply('Kamu belum memiliki pengingat aktif.');
    const now = Date.now();
    const lines = items.slice(0, 25).map((item, index) => {
      const remaining = Math.max(0, item.due_at - now);
      const minutes = Math.ceil(remaining / 60000);
      const schedule = new Date(item.due_at).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' });
      return (index + 1) + '. [' + item.id.slice(0, 8) + '] ' + item.message.slice(0, 110)
        + '\n   ' + schedule + ' WIB (±' + minutes + ' menit lagi)';
    });
    if (items.length > 25) lines.push('… dan ' + (items.length - 25) + ' pengingat lainnya.');
    return ctx.reply('*Pengingat Aktif*\n' + lines.join('\n'));
  },
};
