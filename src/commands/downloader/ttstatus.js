import {
  clampStatusCount,
  isValidPrivateStatusJid,
  tikTokStatusService,
} from '../../services/tiktok-status.js';

const UPLOAD_GAP_MIN_MS = 60_000;
const UPLOAD_GAP_MAX_MS = 90_000;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const randomDelay = () => UPLOAD_GAP_MIN_MS
  + Math.floor(Math.random() * (UPLOAD_GAP_MAX_MS - UPLOAD_GAP_MIN_MS + 1));

function pickRandom(items, count) {
  const pool = [...items];
  for (let index = pool.length - 1; index > 0; index -= 1) {
    const target = Math.floor(Math.random() * (index + 1));
    [pool[index], pool[target]] = [pool[target], pool[index]];
  }
  return pool.slice(0, count);
}

function helpText(prefix) {
  return [
    '*TikTok ke WhatsApp Status — SkyVerse*',
    '',
    `• ${prefix}ttstatus — kirim 5 video trending Indonesia.`,
    `• ${prefix}ttstatus 1-10 — tentukan jumlah video (maksimal 10).`,
    `• ${prefix}ttstatus cari <kata kunci> — cari video TikTok, maksimal 10.`,
    `• ${prefix}ttstatus test — tes privat (khusus owner).`,
    '',
    '*Privasi:* Status dikirim menggunakan statusJidList yang hanya berisi nomor peminta. Jika nomor tidak bisa diverifikasi, pengiriman dibatalkan.',
    '*Masa tayang:* Status mengikuti masa berlaku WhatsApp, sekitar 24 jam.',
    '*Jeda unggahan:* 60–90 detik antarvideo. Ini membatasi lonjakan pengiriman, bukan jaminan bebas pembatasan WhatsApp.',
    '*Cooldown:* 5 menit per pengguna setelah pengiriman berhasil.',
    '',
    'Simpan nomor WhatsApp bot di kontak agar Status lebih mudah muncul dan dapat dilihat sesuai pengaturan privasi WhatsApp.',
  ].join('\n');
}

async function resolveTarget(ctx) {
  const target = await ctx.resolveStatusTargetJid?.();
  if (!isValidPrivateStatusJid(target)) {
    await ctx.reply('Nomor WhatsApp kamu belum bisa diverifikasi dengan aman. Status tidak dikirim. Coba lagi nanti atau periksa sinkronisasi kontak WhatsApp.');
    return null;
  }
  return target;
}

async function sendOneStatus(ctx, targetJid, video, index, total, { test = false } = {}) {
  const caption = [
    video.title || 'TikTok video',
    video.author ? `@ ${video.author}` : '',
    'Dikirim oleh SkyVerse',
  ].filter(Boolean).join('\n').slice(0, 500);

  return tikTokStatusService.withPreparedVideo(video, async (buffer, metadata) => {
    const sent = await ctx.socket.sendMessage('status@broadcast', {
      video: buffer,
      mimetype: 'video/mp4',
      caption,
    }, {
      statusJidList: [targetJid],
    });
    const messageId = sent?.key?.id ?? null;
    await tikTokStatusService.cache.mark(targetJid, video.id);
    if (messageId) await tikTokStatusService.cache.recordStatusMessage(targetJid, messageId);

    if (test) {
      console.info('[SkyVerse][TikTokStatus][OWNER_TEST]', {
        rawSender: ctx.senderJid ?? null,
        resolvedTargetJid: targetJid,
        statusJidList: [targetJid],
        messageId,
        durationSec: metadata.duration,
        outputBytes: metadata.size,
      });
    }
    return { messageId, duration: metadata.duration, size: metadata.size, index, total };
  });
}

export const command = {
  name: 'ttstatus',
  description: 'Mengirim video TikTok ke WhatsApp Status secara privat.',
  category: 'downloader',
  aliases: ['fypstatus', 'ttsw'],
  usage: 'ttstatus [1-5] | ttstatus cari <kata kunci> | ttstatus help | ttstatus test',
  examples: ['ttstatus', 'ttstatus 5', 'ttstatus cari kucing lucu', 'ttstatus help'],
  permission: 'user',
  minArgs: 0,
  cooldown: 0,
  async execute(ctx) {
    const args = ctx.parsed.args ?? [];
    const first = String(args[0] ?? '').toLowerCase();

    if (first === 'help') {
      await ctx.reply(helpText(ctx.config.prefix));
      return;
    }

    const isTest = first === 'test';
    if (isTest && !ctx.isOwner) {
      await ctx.reply('Subcommand test hanya dapat digunakan oleh owner SkyVerse.');
      return;
    }

    const targetJid = await resolveTarget(ctx);
    if (!targetJid) return;

    const ownerBypass = Boolean(ctx.isOwner);
    if (!ownerBypass) {
      const cooldown = await tikTokStatusService.checkCooldown(targetJid);
      if (!cooldown.allowed) {
        const minutes = Math.ceil(cooldown.remainingMs / 60_000);
        await ctx.reply(`Fitur ini masih cooldown. Coba lagi sekitar ${minutes} menit.`);
        return;
      }
    }

    let count = isTest ? 1 : 5;
    let keyword = null;
    if (!isTest && first === 'cari') {
      keyword = args.slice(1).join(' ').trim();
      if (!keyword) {
        await ctx.reply(`Masukkan kata kunci. Contoh: ${ctx.config.prefix}ttstatus cari kucing lucu`);
        return;
      }
      if (keyword.length > 100) {
        await ctx.reply('Kata kunci maksimal 100 karakter.');
        return;
      }
    } else if (!isTest && first) {
      if (!/^\d+$/.test(first)) {
        await ctx.reply(`Format tidak dikenali. Ketik ${ctx.config.prefix}ttstatus help untuk panduan.`);
        return;
      }
      count = clampStatusCount(first);
    }

    try {
      await tikTokStatusService.withPostingLock(async () => {
        await ctx.reply(isTest
          ? 'Menjalankan tes Status privat untuk owner. Sedang mengambil dan memproses 1 video…'
          : 'SkyVerse sedang menyiapkan video TikTok untuk Status kamu. Mohon tunggu…');

        const feed = await tikTokStatusService.getFeed({
          keyword,
          count: 20,
        });
        const fresh = await tikTokStatusService.cache.filterFresh(targetJid, feed);
        const selected = pickRandom(fresh, Math.min(count, fresh.length));
        if (!selected.length) {
          await ctx.reply('Tidak ada video baru yang memenuhi syarat saat ini. Coba lagi nanti atau gunakan kata kunci lain.');
          return;
        }

        let succeeded = 0;
        let failed = 0;
        const skipped = Math.max(0, count - selected.length);
        for (let index = 0; index < selected.length; index += 1) {
          const video = selected[index];
          try {
            await sendOneStatus(ctx, targetJid, video, index + 1, selected.length, { test: isTest });
            succeeded += 1;
          } catch (error) {
            failed += 1;
            console.error('[SkyVerse][TikTokStatus] Video gagal diproses/dikirim:', {
              videoId: video.id,
              error: error?.message ?? String(error),
            });
          }
          if (index < selected.length - 1) await wait(randomDelay());
        }

        if (succeeded > 0 && !ownerBypass) tikTokStatusService.startCooldown(targetJid);
        await ctx.reply([
          '*Pengiriman TikTok Status selesai*',
          `Berhasil: ${succeeded}`,
          `Dilewati: ${skipped}`,
          `Gagal: ${failed}`,
          '',
          'Status dikirim dengan daftar penerima privat. Periksa tab Pembaruan/Status WhatsApp.',
        ].join('\n'));
      });
    } catch (error) {
      console.error('[SkyVerse][TikTokStatus] Command gagal:', error?.message ?? String(error));
      await ctx.reply(error?.message?.includes('sedang mengirim Status')
        ? error.message
        : 'Pengiriman TikTok Status gagal karena layanan atau proses media sedang bermasalah. Coba lagi beberapa saat.');
    }
  },
};
