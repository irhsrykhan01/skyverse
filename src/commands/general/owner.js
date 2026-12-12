export const command = {
  name: 'owner',
  description: 'Mengirim kontak pemilik SkyVerse.',
  category: 'general',
  aliases: ['creator'],
  permission: 'user',
  async execute(ctx) {
    if (!ctx.config.ownerNumber) {
      await ctx.reply('Owner belum dikonfigurasi. Isi OWNER_NUMBER pada environment SkyVerse.');
      return;
    }

    const number = ctx.config.ownerNumber.replace(/\D/g, '');
    const contactName = 'Owner SkyVerse';
    const vcard = [
      'BEGIN:VCARD',
      'VERSION:3.0',
      'FN:' + contactName,
      'ORG:SkyVerse',
      'TEL;type=CELL;type=VOICE;waid=' + number + ':+'.concat(number),
      'END:VCARD',
    ].join('\n');

    try {
      await ctx.socket.sendMessage(ctx.chatId, {
        contacts: {
          displayName: contactName,
          contacts: [{ displayName: contactName, vcard }],
        },
      });
    } catch {
      await ctx.reply('Kontak Owner SkyVerse: +' + number);
    }

    await ctx.reply(
      'Jika kamu membutuhkan bantuan, ingin melaporkan kendala, atau memiliki pertanyaan terkait SkyVerse, silakan hubungi Owner melalui kontak di atas. Jelaskan keperluanmu dengan jelas agar dapat dibantu dengan lebih mudah.'
    );
  },
};
