import { monitoredFetch } from '../../services/providers/http.js';

const MAX_QR_IMAGE_BYTES = 1024 * 1024;

export function detectQrImageMime(buffer) {
  if (!Buffer.isBuffer(buffer)) throw new Error('Data gambar tidak valid.');
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  const gifHeader = buffer.subarray(0, 6).toString('ascii');
  if (gifHeader === 'GIF87a' || gifHeader === 'GIF89a') return 'image/gif';
  return null;
}

export function validateQrImage(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new Error('Data gambar kosong atau tidak valid.');
  if (buffer.length >= MAX_QR_IMAGE_BYTES) throw new Error('Ukuran gambar QR harus di bawah 1 MiB (1.048.576 byte).');
  const mimetype = detectQrImageMime(buffer);
  if (!mimetype) throw new Error('QRServer hanya menerima gambar JPEG, PNG, atau GIF. Format WebP perlu diubah terlebih dahulu.');
  return mimetype;
}

export const command = {
  name: 'readqr',
  description: 'Membaca isi QR Code dari gambar yang dikirim atau dibalas.',
  category: 'tools',
  aliases: ['qrread'],
  usage: 'readqr (reply/kirim gambar QR)',
  examples: ['readqr'],
  permission: 'user',
  minArgs: 0,
  maxArgs: 0,
  cooldown: 5000,
  async execute(ctx) {
    const media = await ctx.media.download();
    if (media.type !== 'image') throw new Error('Reply atau kirim gambar QR terlebih dahulu.');
    const mimetype = validateQrImage(media.buffer);
    const form = new FormData();
    form.set('file', new Blob([media.buffer], { type: mimetype }), 'skyverse-qr-image');
    const response = await monitoredFetch('qrserver-read-qr', fetch, 'https://api.qrserver.com/v1/read-qr-code/', {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(15_000),
      headers: { accept: 'application/json' },
    });
    if (!response.ok) throw new Error(`Layanan pembaca QR gagal (HTTP ${response.status}). Coba lagi nanti.`);
    const data = await response.json();
    const result = data?.[0]?.symbol?.[0];
    if (!result || result.error || typeof result.data !== 'string' || !result.data.trim()) {
      throw new Error('QR Code tidak ditemukan atau gambar tidak terbaca.');
    }
    await ctx.reply(`*Hasil Baca QR*\n\n${result.data.trim().slice(0, 3500)}\n\nSumber: QRServer`);
  },
};
