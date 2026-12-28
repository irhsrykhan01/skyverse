import { monitoredFetch } from '../../services/providers/http.js';

export const NPM_MAX_PACKAGE_LENGTH = 214;

export function normalizeNpmPackage(value) {
  const name = String(value ?? '').trim();
  if (!name || name.length > NPM_MAX_PACKAGE_LENGTH || !/^(?:@[a-z0-9._~-]+\/)?[a-z0-9._~-]+$/i.test(name)) {
    throw new Error('Nama package NPM tidak valid.');
  }
  return name;
}

export function formatNpmPackage(data) {
  const name = String(data?.name ?? '').trim();
  const version = String(data?.['dist-tags']?.latest ?? '').trim();
  const description = String(data?.description ?? 'Tidak ada deskripsi.').trim();
  const url = `https://www.npmjs.com/package/${encodeURIComponent(name).replace('%2F', '/')}`;
  if (!name || !version) throw new Error('Registry NPM tidak mengembalikan metadata package yang valid.');
  return [
    '*SkyVerse NPM Explorer*',
    `Package: *${name}*`,
    `Versi terbaru: ${version}`,
    '',
    description.slice(0, 900),
    '',
    `Maintainers: ${Array.isArray(data.maintainers) ? data.maintainers.length : 0}`,
    `Lisensi: ${data.license || 'Tidak dicantumkan'}`,
    `Link: ${url}`,
    '',
    '_Sumber: npm registry_',
  ].join('\n');
}

export const command = {
  name: 'npm',
  description: 'Melihat informasi package dari registry NPM.',
  category: 'explore',
  aliases: ['npmpkg'],
  usage: 'npm <nama-package>',
  examples: ['npm axios', 'npm @whiskeysockets/baileys'],
  permission: 'user',
  minArgs: 1,
  maxArgs: 1,
  cooldown: 5000,
  async execute(ctx) {
    const name = normalizeNpmPackage(ctx.parsed.args[0]);
    const endpoint = new URL(`https://registry.npmjs.org/${encodeURIComponent(name).replace('%2F', '%2F')}`);
    const response = await monitoredFetch('npm-registry', fetch, endpoint, {
      headers: { accept: 'application/vnd.npm.install-v1+json', 'user-agent': 'SkyVerse/1.0' },
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 404) throw new Error(`Package NPM "${name}" tidak ditemukan.`);
    if (!response.ok) throw new Error(`Registry NPM gagal merespons (HTTP ${response.status}). Coba lagi nanti.`);
    await ctx.reply(formatNpmPackage(await response.json()));
  },
};
