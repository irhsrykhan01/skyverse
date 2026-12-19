export const command = {
  name: 'hapusjadibot',
  description: 'Menghapus session JadiBot berdasarkan nomor.',
  category: 'owner',
  access: 'owner',
  permission: 'owner',
  usage: 'hapusjadibot <nomor>',
  minArgs: 1,
  maxArgs: 1,
  async execute(ctx) {
    if (!ctx.isPrivate) {
      await ctx.reply('Demi keamanan, jalankan .hapusjadibot hanya melalui chat pribadi dengan SkyVerse.');
      return;
    }
    if (!ctx.jadibot?.remove) {
      await ctx.reply('Layanan pengelolaan JadiBot belum tersedia.');
      return;
    }
    const result = await ctx.jadibot.remove(ctx.parsed.args[0]);
    if (!result.removed) {
      await ctx.reply('Session JadiBot untuk nomor +' + result.number + ' tidak ditemukan. Tidak ada perubahan.');
      return;
    }
    await ctx.reply('Session JadiBot +' + result.number + ' berhasil dihapus dari penyimpanan lokal dan koneksinya dihentikan. Session utama SkyVerse tidak disentuh. Jika masih tertaut, lepaskan perangkat dari pengaturan WhatsApp akun tersebut.');
  },
};
