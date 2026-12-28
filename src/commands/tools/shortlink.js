import { isIP } from 'node:net';
import { monitoredFetch } from '../../services/providers/http.js';
import { isPrivateAddress } from '../../services/providers/downloader-response.js';

export function validatePublicUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('URL tidak valid. Sertakan https:// atau http://.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Hanya URL HTTP(S) publik tanpa kredensial yang didukung.');
  }

  // WHATWG URL normalizes shorthand/octal/hex IPv4 forms before this check.
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  const localSuffixes = ['.localhost', '.local', '.lan', '.internal', '.test', '.invalid', '.example', '.home.arpa'];
  if (!host || host === 'localhost' || !host.includes('.') && isIP(host) === 0
    || localSuffixes.some((suffix) => host.endsWith(suffix))
    || (isIP(host) !== 0 && isPrivateAddress(host))) {
    throw new Error('URL jaringan lokal, privat, atau khusus tidak dapat dipendekkan.');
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
    const response = await monitoredFetch('isgd-shortlink', fetch, endpoint, {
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
