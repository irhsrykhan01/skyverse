import { exploreProviders, friendlyExploreError, sendExploreImage, trimWhatsApp } from '../../services/explore-providers.js';

const CACHE_TTL = 15 * 60 * 1000;
const API_BASE = 'https://api.github.com';

export function parseGitHubTarget(value) {
  const input = String(value ?? '').trim();
  if (!input || input.length > 180 || /[\s?#%\\]/.test(input)) {
    throw new Error('Masukkan username atau owner/repo yang valid. Contoh: .github torvalds atau .github facebook/react');
  }
  const parts = input.split('/');
  const validOwner = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
  const validRepo = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,99})$/;
  if (parts.length > 2 || !validOwner.test(parts[0]) || (parts.length === 2 && !validRepo.test(parts[1]))) {
    throw new Error('Format username/repository tidak valid. Contoh: .github torvalds atau .github facebook/react');
  }
  return parts.length === 1
    ? { type: 'user', value: parts[0] }
    : { type: 'repo', value: parts.join('/') };
}

function githubHeaders() {
  const headers = {
    accept: 'application/vnd.github+json',
    'user-agent': 'SkyVerse-Bot',
    'x-github-api-version': '2022-11-28',
  };
  const token = String(process.env.GITHUB_TOKEN ?? '').trim();
  if (token) headers.authorization = 'Bearer ' + token;
  return headers;
}

export function formatGitHubUser(user) {
  return trimWhatsApp([
    '*SkyVerse — GitHub User*',
    'Nama: ' + (user.name || '-'),
    'Username: @' + user.login,
    'Bio: ' + (user.bio || '-'),
    'Repo publik: ' + (user.public_repos ?? 0),
    'Followers: ' + (user.followers ?? 0),
    'Following: ' + (user.following ?? 0),
    'Lokasi: ' + (user.location || '-'),
    'Profil: https://github.com/' + user.login,
  ].join('\n'), 1800);
}

export function formatGitHubRepo(repo) {
  return trimWhatsApp([
    '*SkyVerse — GitHub Repository*',
    'Nama: *' + repo.full_name + '*',
    'Deskripsi: ' + (repo.description || '-'),
    'Bahasa: ' + (repo.language || '-'),
    'Stars: ' + (repo.stargazers_count ?? 0),
    'Forks: ' + (repo.forks_count ?? 0),
    'Open issues: ' + (repo.open_issues_count ?? 0),
    'Update: ' + (repo.updated_at || '-'),
    'Repo: https://github.com/' + repo.full_name,
  ].join('\n'), 1800);
}

function githubError(error) {
  if (Number(error?.status) === 403 || Number(error?.status) === 429) {
    return 'GitHub API mencapai rate limit publik. Coba lagi nanti atau konfigurasi GITHUB_TOKEN untuk kuota terautentikasi.';
  }
  if (Number(error?.status) === 404) return 'Username atau repository GitHub tidak ditemukan.';
  return friendlyExploreError(error);
}

export const command = {
  name: 'github',
  description: 'Melihat profil pengguna atau repository GitHub.',
  category: 'explore',
  usage: 'github <username | owner/repo>',
  examples: ['github torvalds', 'github facebook/react'],
  permission: 'user',
  minArgs: 1,
  maxArgs: 1,
  cooldown: 7000,
  async execute(ctx) {
    const target = parseGitHubTarget(ctx.parsed.rawArgs);
    const path = target.type === 'user'
      ? '/users/' + encodeURIComponent(target.value)
      : '/repos/' + target.value.split('/').map(encodeURIComponent).join('/');
    let result;
    try {
      result = await exploreProviders.cached('github:' + target.type + ':' + target.value.toLowerCase(), CACHE_TTL, () =>
        exploreProviders.requestJson('github-rest', API_BASE + path, {
          headers: githubHeaders(),
          validate: (value) => target.type === 'user'
            ? typeof value?.login === 'string' && Number.isFinite(Number(value.public_repos))
            : typeof value?.full_name === 'string' && Number.isFinite(Number(value.stargazers_count)),
        }),
      );
    } catch (error) {
      throw new Error(githubError(error));
    }

    const data = result.value;
    const caption = target.type === 'user'
      ? formatGitHubUser(data)
      : formatGitHubRepo(data);
    const avatar = target.type === 'user' ? data.avatar_url : data.owner?.avatar_url;
    if (avatar) {
      try {
        const url = new URL(avatar);
        if (url.protocol === 'https:' && url.hostname === 'avatars.githubusercontent.com') {
          const image = await exploreProviders.requestBuffer('github-avatar', url, {
            expectedContentType: 'image/', maxBytes: 1_500_000,
          });
          if (await sendExploreImage(ctx, image.data, image.contentType, caption)) return;
        }
      } catch (error) {
        console.warn('[SkyVerse .github] Avatar unavailable; using text response:', error?.message ?? error);
      }
    }
    await ctx.reply(caption);
  },
};
