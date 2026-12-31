const DURATION = /^(\d{1,6})(m|h|d)$/i;
const MAX_DELAY_MS = 30 * 24 * 60 * 60 * 1000;

export function parseReminderDelay(value, now = Date.now()) {
  const match = String(value).match(DURATION);
  if (!match) throw new Error('Format waktu: 10m (menit), 2h (jam), atau 1d (hari).');
  const amount = Number(match[1]);
  const unit = match[2].toLowerCase();
  const multiplier = unit === 'm' ? 60_000 : unit === 'h' ? 3_600_000 : 86_400_000;
  const delay = amount * multiplier;
  if (!Number.isSafeInteger(delay) || delay < 60_000 || delay > MAX_DELAY_MS) {
    throw new Error('Pengingat minimal 1 menit dan maksimal 30 hari.');
  }
  return now + delay;
}

export const command = {
  name: 'remind',
  description: 'Membuat, melihat, dan membatalkan pengingat pribadi.',
  category: 'tools',
  aliases: ['reminder', 'ingatkan'],
  usage: 'remind <10m|2h|1d> <pesan> | remind list | remind cancel <ID>',
  examples: ['remind 10m Minum air', 'remind 2h Cek tugas', 'remind list', 'remind cancel a1b2c3d4'],
  permission: 'user',
  minArgs: 1,
  maxArgs: null,
  cooldown: 2000,
  async execute(ctx) {
    const reminderOwner = ctx.senderPhoneJid || ctx.senderJid;
    if (!reminderOwner) throw new Error('Identitas pengirim tidak tersedia.');
    if (!ctx.isPrivate) throw new Error('Untuk menjaga privasi, gunakan .remind melalui chat pribadi dengan bot.');
    const [action, ...parts] = ctx.parsed.args;
    if (action.toLowerCase() === 'list') {
      const items = ctx.reminders.list(reminderOwner);
      if (!items.length) { await ctx.reply('Kamu belum memiliki pengingat aktif.'); return; }
      await ctx.reply(['*Pengingat Aktif*', ...items.map((item, index) =>
        `${index + 1}. [${item.id.slice(0, 8)}] ${item.message}\n   ${new Date(item.due_at).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })} WIB`,
      )].join('\n'));
      return;
    }
    if (action.toLowerCase() === 'cancel') {
      const id = parts[0]?.toLowerCase();
      if (!id || !/^[a-f0-9]{8}$/.test(id)) throw new Error('Format: remind cancel <8 karakter ID>. Cek ID dengan remind list.');
      const cancelledId = ctx.reminders.cancel(id, reminderOwner);
      if (cancelledId) ctx.cancelScheduledReminder?.(cancelledId);
      await ctx.reply(cancelledId ? `Pengingat ${id} berhasil dibatalkan.` : 'Pengingat tidak ditemukan, sudah terkirim, atau bukan milikmu.');
      return;
    }
    if (parts.length < 1) throw new Error('Masukkan pesan pengingat setelah durasi. Contoh: remind 10m Kerjakan PR.');
    const dueAt = parseReminderDelay(action);
    const message = parts.join(' ').trim();
    if (!message || message.length > 300) throw new Error('Pesan pengingat wajib diisi dan maksimal 300 karakter.');
    const reminder = ctx.reminders.create({ userJid: reminderOwner, chatId: ctx.chatId, message, dueAt });
    ctx.scheduleReminder(reminder.id);
    await ctx.reply(`Pengingat berhasil dibuat!\nID: ${reminder.id.slice(0, 8)}\nPesan: ${message}\nWaktu: ${new Date(dueAt).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })} WIB`);
  },
};
