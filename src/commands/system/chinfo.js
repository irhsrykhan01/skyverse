import { extractInviteCode } from '../../services/newsletter.js';

function normalizeMetadata(value, fallbackId) {
  const data = value?.newsletterMetadata ?? value?.metadata ?? value?.data ?? value?.result ?? value ?? {};
  const thread = data.thread_metadata ?? data.threadMetadata ?? {};
  return {
    id: data.id ?? fallbackId ?? '-',
    name: data.name ?? thread.name?.text ?? thread.name ?? '-',
    description: data.description ?? thread.description?.text ?? thread.description ?? '-',
    subscribers: data.subscribers ?? data.subscriberCount ?? thread.subscribers_count ?? thread.subscribersCount ?? '-',
    verification: data.verification ?? thread.verification ?? data.state ?? '-',
  };
}

export function parseChannelReference(value) {
  const raw = String(value ?? '').trim();
  if (/^[0-9]+@newsletter$/.test(raw)) return { type: 'jid', value: raw };
  const code = extractInviteCode(raw);
  if (code && /^[A-Za-z0-9_-]{5,}$/.test(code)) return { type: 'invite', value: code };
  return null;
}

export const command = {
  name: 'chinfo',
  description: 'Menampilkan informasi WhatsApp Channel.',
  category: 'system',
  permission: 'user',
  usage: 'chinfo [link/JID]',
  minArgs: 0,
  maxArgs: 1,
  async execute(ctx) {
    try {
      const supplied = ctx.parsed.args[0];
      const saved = !supplied ? ctx.newsletter.getSaved(ctx) : null;
      const reference = supplied ? parseChannelReference(supplied)
        : saved?.id ? { type: 'jid', value: saved.id } : null;
      if (!reference) return ctx.reply('Channel belum diatur. Gunakan .setchannel atau masukkan link/JID channel.');
      if (typeof ctx.socket.newsletterMetadata !== 'function') return ctx.reply('Informasi Channel tidak tersedia pada versi Baileys ini.');
      const metadata = normalizeMetadata(await ctx.socket.newsletterMetadata(reference.type, reference.value), reference.type === 'jid' ? reference.value : null);
      const lines = [
        '*INFORMASI WHATSAPP CHANNEL*',
        'Nama: ' + String(metadata.name || '-'),
        'ID: ' + String(metadata.id || '-'),
        'Pengikut: ' + String(metadata.subscribers ?? '-'),
        'Deskripsi: ' + String(metadata.description || '-').replace(/@[a-z.]+/gi, '[ID]').replace(/[\r\n]+/g, ' ').slice(0, 500),
        'Verifikasi/State: ' + String(metadata.verification || '-'),
      ];
      await ctx.reply(lines.join('\n'));
    } catch {
      await ctx.reply('Channel tidak ditemukan, bersifat privat, atau informasinya tidak dapat diakses. Periksa kembali link/JID dan coba lagi.');
    }
  },
};
