import { canonicalPhoneJid } from '../security/bans.js';

const COOLDOWN_MS = 5 * 60 * 1000;
const MAX_LENGTH = 700;

export function validateFeedback(value) {
  const text = String(value ?? '').trim();
  if (text.length < 5) return { ok: false, reason: 'minimal' };
  if (text.length > MAX_LENGTH) return { ok: false, reason: 'maximum' };
  return { ok: true, text };
}

export async function submitFeedback(ctx, type) {
  const validation = validateFeedback(ctx.parsed.rawArgs ?? '');
  if (!validation.ok) return ctx.reply(validation.reason === 'maximum'
    ? 'Pesan terlalu panjang. Maksimal 700 karakter.'
    : 'Isi pesan minimal 5 karakter.');
  const owner = canonicalPhoneJid(ctx.config.ownerNumber, ctx.repositories);
  if (!owner) return ctx.reply('Nomor Owner belum dikonfigurasi. Laporan belum dapat dikirim.');
  const sender = canonicalPhoneJid(ctx.senderPhoneJid ?? ctx.senderJid, ctx.repositories);
  if (!sender) return ctx.reply('Identitas nomor kamu belum dapat diverifikasi. Coba lagi nanti.');
  const db = ctx.economy.database;
  const key = type === 'report' ? 'report_cooldown' : 'request_cooldown';
  const now = Date.now();
  let remaining = 0;
  db.transaction(() => {
    const row = db.get('SELECT expires_at FROM economy_cooldowns WHERE user_jid=? AND cooldown_key=?', [sender, key]);
    if (Number(row?.expires_at) > now) { remaining = Number(row.expires_at) - now; return; }
    db.exec('INSERT INTO economy_cooldowns(user_jid,cooldown_key,expires_at,updated_at) VALUES(?,?,?,?) ON CONFLICT(user_jid,cooldown_key) DO UPDATE SET expires_at=excluded.expires_at,updated_at=excluded.updated_at',
      [sender, key, now + COOLDOWN_MS, now]);
  });
  if (remaining > 0) return ctx.reply('Tunggu ' + Math.ceil(remaining / 60000) + ' menit sebelum mengirim ' + (type === 'report' ? 'laporan' : 'request') + ' berikutnya.');
  let origin = 'PM';
  if (ctx.isGroup) {
    try {
      const metadata = await ctx.getGroupMetadata();
      origin = 'Grup: ' + String(metadata?.subject ?? ctx.chatId).replace(/[\r\n]+/g, ' ').slice(0, 100);
    } catch { origin = 'Grup: ' + ctx.chatId; }
  }
  const name = String(ctx.message?.pushName ?? ctx.user?.push_name ?? 'Pengguna').replace(/@[a-z.]+/gi, '[ID]').replace(/[\r\n]/g, ' ').trim().slice(0, 60) || 'Pengguna';
  const heading = type === 'report' ? 'LAPORAN BUG SKYVERSE' : 'REQUEST FITUR SKYVERSE';
  const safeContent = validation.text.replace(/@[a-z.]+/gi, '[ID]');
  const payload = '*' + heading + '*\n\nPengirim: ' + name + '\nNomor: +' + sender.split('@')[0] + '\nAsal: ' + origin + '\n\nIsi:\n' + safeContent;
  try {
    await ctx.socket.sendMessage(owner, { text: payload });
    return ctx.reply(type === 'report' ? 'Laporan berhasil dikirim ke Owner. Terima kasih.' : 'Request fitur berhasil dikirim ke Owner. Terima kasih.');
  } catch {
    db.exec('DELETE FROM economy_cooldowns WHERE user_jid=? AND cooldown_key=? AND expires_at=?', [sender, key, now + COOLDOWN_MS]);
    return ctx.reply('Pesan belum dapat dikirim ke Owner. Silakan coba lagi nanti.');
  }
}
