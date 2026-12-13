function validatePublicUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('URL tidak valid. Sertakan https:// atau http://.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Hanya URL HTTP(S) publik tanpa kredensial yang didukung.');
  }
  const host = url.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')
    || /^(127\.|10\.|192\.168\.|169\.254\.)/.test(host)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    || host === '::1' || host.startsWith('[::1]')) {
    throw new Error('URL jaringan lokal tidak dapat dipendekkan.');
  }
  return url;
}

export const command = {
  name: 'shortlink',
  description: 'Memperpendek URL menggunakan layanan is.gd.',
  category: 'tools',
  aliases: ['shorturl'],
  usage: 'shortlink <URL>',
  examples: ['shortlink https://example.com/artikel'],
  permission: 'user',
  minArgs: 1,
  maxArgs: 1,
  cooldown: 5000,
  async execute(ctx) {
    const original = validatePublicUrl(ctx.parsed.args[0]);
    if (original.href.length > 2000) throw new Error('URL terlalu panjang (maksimal 2000 karakter).');
    const endpoint = new URL('https://is.gd/create.php');
    endpoint.search = new URLSearchParams({ format: 'simple', url: original.href }).toString();
    const response = await fetch(endpoint, {
      headers: { accept: 'text/plain', 'user-agent': 'SkyVerse/1.0' },
      signal: AbortSignal.timeout(12_000),
    });
    const result = (await response.text()).trim();
    if (!response.ok || !/^https:\/\/is\.gd\/[A-Za-z0-9]+$/.test(result)) {
      throw new Error(result.slice(0, 180) || `Layanan shortlink gagal (HTTP ${response.status}).`);
    }
    await ctx.reply(`*Shortlink berhasil dibuat*\nURL asli: ${original.href}\nURL pendek: ${result}`);
  },
};
