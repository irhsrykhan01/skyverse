function formatRuntimeErrors(entries) {
  const rows = Array.isArray(entries) ? entries : [];
  if (!rows.length) {
    return '*SKYVERSE ERROR MONITOR*\n\nTidak ada error aktif yang belum terselesaikan.';
  }
  const lines = [
    '*SKYVERSE ERROR MONITOR*',
    '',
    'Error aktif: ' + rows.length,
    'Error akan hilang setelah command terkait berhasil berjalan kembali.',
    '',
  ];
  for (const [index, entry] of rows.entries()) {
    const command = String(entry.command ?? 'unknown').replace(/[^a-z0-9_-]/gi, '').slice(0, 40) || 'unknown';
    const code = String(entry.code ?? 'ERROR').replace(/[^a-z0-9_-]/gi, '').slice(0, 40) || 'ERROR';
    const summary = String(entry.summary ?? 'Detail tidak tersedia.')
      .replace(/https?:\/\/[^\s]+/gi, '[URL disembunyikan]')
      .replace(/\bBearer\s+\S+/gi, 'Bearer [REDACTED]')
      .replace(/\b(api[_-]?key|access[_-]?token|authorization|password|secret)\b\s*[:=]\s*[^,\s]+/gi, '[credential disembunyikan]')
      .replace(/\s+/g, ' ')
      .slice(0, 180);
    const date = new Date(Number(entry.lastAt) || Number(entry.at) || Date.now())
      .toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'short', timeStyle: 'medium' }) + ' WIB';
    lines.push(
      (index + 1) + '. *.' + command + '* — ' + code,
      '   Detail: ' + summary,
      '   Terjadi: ' + date + (Number(entry.count) > 1 ? ' (' + entry.count + ' kali)' : ''),
      '',
    );
  }
  return lines.join('\n').trim();
}

export const command = {
  name: 'listerror',
  description: 'Menampilkan error SkyVerse yang masih aktif dan belum terselesaikan.',
  category: 'owner',
  permission: 'owner',
  usage: 'listerror',
  examples: ['listerror'],
  async execute(ctx) {
    const errors = ctx.apiWatchdog?.getRuntimeErrors?.({ limit: 15 }) ?? [];
    await ctx.reply(formatRuntimeErrors(errors));
  },
};
