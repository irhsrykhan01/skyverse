export const command = {
  name: 'jadibot',
  description: 'Menghubungkan nomor WhatsApp tambahan sebagai JadiBot.',
  category: 'owner',
  access: 'owner',
  permission: 'owner',
  usage: 'jadibot <nomor>',
  minArgs: 1,
  maxArgs: 1,
  async execute(ctx) {
    if (!ctx.isPrivate) {
      await ctx.reply('Demi keamanan, jalankan .jadibot hanya melalui chat pribadi dengan SkyVerse.');
      return;
    }
    if (!ctx.jadibot) {
      await ctx.reply('Layanan JadiBot belum tersedia.');
      return;
    }

    const number = ctx.parsed.args[0];
    const result = await ctx.jadibot.add(number, ctx.chatId);
    if (result.alreadyLinked) {
      await ctx.reply('Nomor +' + result.number + ' sudah terhubung sebagai JadiBot. Session tambahan dipertahankan.');
      return;
    }
    await ctx.reply('Pairing code untuk nomor +' + result.number + ' sudah dikirim ke chat pribadi ini.\n\nPemilik nomor tersebut harus memasukkan kode dari perangkat WhatsApp miliknya sendiri. Session utama SkyVerse tidak berubah.');
  },
};
