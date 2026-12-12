export const command = {
  name: 'absen',
  description: 'Membuka polling absensi grup selama 15 menit dan membagikan Coin setelah ditutup.',
  category: 'admin',
  access: 'admin',
  permission: 'admin',
  usage: 'absen',
  async execute(ctx) {
    if (!ctx.isGroup) {
      await ctx.reply('Command .absen hanya dapat digunakan di grup WhatsApp.');
      return;
    }
    if (ctx.attendance.getActive(ctx.chatId)) {
      await ctx.reply('Masih ada sesi absensi yang berlangsung di grup ini. Tunggu sampai selesai.');
      return;
    }
    const metadata = await ctx.getGroupMetadata();
    const botIds = new Set([ctx.socket.user?.id, ctx.socket.user?.pn, ctx.socket.user?.lid].filter(Boolean));
    const members = (metadata?.participants ?? [])
      .filter((participant) => ![participant?.id, participant?.pn, participant?.lid].some((jid) => jid && botIds.has(jid)))
      .map((participant) => {
        const aliases = [participant?.id, participant?.pn, participant?.lid].filter((jid) => typeof jid === 'string' && jid.includes('@'));
        return { jid: aliases[0], aliases };
      })
      .filter((member) => typeof member.jid === 'string' && member.jid.includes('@'));
    if (!members.length) {
      await ctx.reply('Daftar anggota grup tidak tersedia. Coba lagi setelah metadata grup berhasil dimuat.');
      return;
    }
    const created = ctx.attendance.create({ chatId: ctx.chatId, subject: metadata?.subject ?? 'Grup WhatsApp', startedBy: ctx.senderJid, members });
    if (!created.ok) {
      await ctx.reply('Sesi absensi lain sedang berlangsung di grup ini.');
      return;
    }
    const session = created.session;
    try {
      const poll = await ctx.socket.sendMessage(ctx.chatId, {
        poll: { name: '📋 ABSENSI SKYVERSE — pilih status kehadiran kamu', values: ['Hadir', 'Izin', 'Sakit', 'Alpha'], selectableCount: 1 },
      });
      if (!poll?.key?.id || !poll?.message) throw new Error('WhatsApp tidak mengembalikan data polling absensi.');
      ctx.cachePollMessage(poll);
      ctx.attendance.setPollMessageId(session.id, poll.key.id);
      let report = null;
      try {
        report = await ctx.socket.sendMessage(ctx.chatId, {
          text: [
            '📋 *REKAP ABSENSI SKYVERSE*',
            'Silakan pilih satu opsi pada polling di atas.',
            '• Hadir: 20 Coin',
            '• Izin: 8 Coin',
            '• Sakit: 8 Coin',
            '• Alpha: 0 Coin',
            '',
            'Durasi: *15 menit*',
            `Berakhir sekitar pukul *${new Date(session.ends_at).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' })} WIB*.`,
            'Daftar status akan diperbarui bot selama absensi berlangsung.',
          ].join('\n'),
        });
      } catch {
        await ctx.reply('Polling absensi berhasil dibuat, tetapi rekap terpisah gagal dikirim. Bot tetap akan menghitung suara dan membagikan Coin.');
      }
      if (report?.key?.id) ctx.attendance.setReportMessageId(session.id, report.key.id);
      ctx.scheduleAttendance(session.id);
    } catch (error) {
      ctx.attendance.abort(session.id);
      throw error;
    }
  },
};
