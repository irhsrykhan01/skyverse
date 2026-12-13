const MAX_QR_IMAGE_BYTES = 8 * 1024 * 1024;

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
    if (media.buffer.length > MAX_QR_IMAGE_BYTES) throw new Error('Ukuran gambar maksimal 8 MB.');
    const form = new FormData();
    form.set('file', new Blob([media.buffer], { type: media.mimetype || 'image/jpeg' }), 'skyverse-qr-image');
    const response = await fetch('https://api.qrserver.com/v1/read-qr-code/', {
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
