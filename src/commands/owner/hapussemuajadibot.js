export const command = {
  name: 'hapussemuajadibot',
  description: 'Menghapus seluruh session JadiBot setelah konfirmasi.',
  category: 'owner',
  access: 'owner',
  permission: 'owner',
  usage: 'hapussemuajadibot konfirmasi',
  minArgs: 0,
  maxArgs: 1,
  async execute(ctx) {
    if (!ctx.isPrivate) {
      await ctx.reply('Demi keamanan, jalankan .hapussemuajadibot hanya melalui chat pribadi dengan SkyVerse.');
      return;
    }
    if (String(ctx.parsed.args[0] ?? '').toLowerCase() !== 'konfirmasi') {
      await ctx.reply('⚠️ *KONFIRMASI PENGHAPUSAN SEMUA JADIBOT*\n\nPerintah ini akan menghentikan seluruh koneksi JadiBot dan menghapus seluruh folder session tambahannya. Session utama SkyVerse tetap aman.\n\nUntuk melanjutkan, kirim:\n*.hapussemuajadibot konfirmasi*');
      return;
    }
    if (!ctx.jadibot?.removeAll) {
      await ctx.reply('Layanan pengelolaan JadiBot belum tersedia.');
      return;
    }
    const result = await ctx.jadibot.removeAll();
    await ctx.reply(result.removed
      ? 'Seluruh session JadiBot berhasil dihapus (' + result.removed + ' session). Session utama SkyVerse tidak disentuh. Jika perangkat masih tertaut, lepaskan juga dari pengaturan WhatsApp masing-masing akun.'
      : 'Tidak ada session JadiBot yang tersimpan. Session utama SkyVerse tetap aman.');
  },
};
