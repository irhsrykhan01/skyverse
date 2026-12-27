import { normalizeDisplayText } from '../utils/text.js';

const HARD_DENY_NAMES = new Set([
  'assistant', 'ai', 'gemini', 'askai', 'ask-ai',
  'addcoin', 'takecoin', 'addlimit', 'takelimit', 'reseteco', 'createcode',
  'addprem', 'delprem', 'extendprem', 'premall',
  'jadibot', 'hapusjadibot', 'hapussemuajadibot',
  'backup', 'backuplist', 'backupstatus', 'restore', 'restoredb', 'resetdb',
  'eval', 'exec', 'shell', 'restart', 'shutdown', 'logout', 'editconfig', 'editenv',
  'listprem', 'preminfo', 'listjadibot', 'premlist',
]);

const HARD_DENY_PATTERNS = Object.freeze([
  /^(?:assistant|gemini|ask.?ai)(?:$|[-_])/i,
  /^(?:eval|exec|shell|restart|shutdown|logout)(?:$|[-_])/i,
  /^(?:restore|reset).*(?:db|database|config|env)$/i,
]);

const SENSITIVE_NAMES = new Set([
  'transfer', 'buy', 'buyitem', 'shopbuy', 'purchase', 'buyupgrade', 'upgradepremium',
  'buylimit', 'buycoin', 'buycoins', 'upgrade', 'sell', 'claim', 'dailyclaim', 'redeem', 'absen',
  'delete', 'clear', 'setwelcome', 'setgoodbye', 'setrules', 'setdesc',
  'setname', 'setsubject', 'setdescription', 'setgroupname', 'setgroupdesc',
  'setppgroup', 'setgrouppicture', 'seticon', 'antilink', 'antibadword',
  'anticaps', 'antidelete', 'antiduplicate', 'antimention', 'antispam',
  'groupsecurity', 'badword', 'kick', 'warn', 'unwarn', 'left', 'tagall',
  'hidetag', 'broadcast', 'bc', 'setchannel', 'upch', 'promote', 'demote',
  'add', 'remove', 'mute', 'unmute', 'open', 'close', 'lock', 'unlock',
  'approve', 'reject', 'revoke', 'invite', 'groupinvite',
]);

const READ_ONLY_ECONOMY_NAMES = new Set(['balance', 'shop', 'transactions', 'profile', 'leaderboard', 'leaderboardgame']);

const SAFE_NAMES = new Set([
  'menu', 'allmenu', 'categorymenu', 'help', 'info', 'ping', 'health', 'owner',
  'balance', 'shop', 'transactions', 'profile', 'leaderboard', 'leaderboardgame',
  'premium', 'premstatus',
  'capcut', 'dailymotion', 'douyin', 'fb', 'ig', 'igstory', 'kuaishou', 'likee',
  'pinterest', 'rednote', 'snackvideo', 'threads', 'tt', 'ttmp3', 'ttstatus',
  'twitter', 'yt', 'ytmp3',
  'bomb', 'mathquiz', 'quiz', 'susunkata', 'tebakbendera', 'tebakgambar',
  'tebakkarakter', 'tebakpokemon', 'tictactoe',
  'attp', 'brat', 'bratvid', 'iqc', 'smeme', 'stickerwatermark',
  'compress', 'saudio', 'sticker', 'togif', 'toimg', 'tomp3', 'tomp4', 'tonote',
  'tovideo', 'tovn',
  'base64', 'calculator', 'hd', 'removebg', 'konversi', 'persen', 'readqr', 'shortlink',
  'texttoqr', 'time', 'translate', 'weather', 'remind', 'npm', 'wiki', 'afk',
  'link', 'welcome', 'getidch',
]);

const SAFE_CATEGORY_LABELS = Object.freeze({
  general: 'Informasi, menu, bantuan, dan status bot.',
  economy: 'Informasi ekonomi yang tidak mengubah saldo atau melakukan pembelian.',
  user: 'Informasi profil dan aktivitas pengguna.',
  premium: 'Informasi status dan manfaat premium.',
  downloader: 'Mengambil media dari URL publik yang didukung.',
  games: 'Memulai atau memainkan permainan yang tersedia.',
  sticker: 'Membuat atau mengolah gambar dan stiker.',
  'sticker-media': 'Mengonversi atau mengolah media yang diberikan pengguna.',
  tools: 'Utilitas teks, QR, kalkulasi, waktu, cuaca, dan penerjemahan.',
  explore: 'Mencari informasi paket atau ensiklopedia.',
  group: 'Informasi grup yang tidak mengubah pengaturan atau keanggotaan.',
  channel: 'Informasi atau operasi channel yang telah diklasifikasikan aman.',
});

function normalizeName(value) {
  return String(value ?? '').trim().toLowerCase();
}

function isHardDenied(command) {
  const name = normalizeName(command?.name);
  return HARD_DENY_NAMES.has(name)
    || HARD_DENY_PATTERNS.some((pattern) => pattern.test(name))
    || command?.permission === 'owner'
    || command?.access === 'owner'
    || command?.category === 'owner';
}

export function classifyAssistantCommand(command) {
  if (!command || typeof command !== 'object') {
    return Object.freeze({ classification: 'DILARANG', status: 'blocked', reason: 'Command tidak valid.' });
  }

  const name = normalizeName(command.name);
  if (isHardDenied(command)) {
    return Object.freeze({ classification: 'DILARANG', status: 'blocked', reason: 'Command sistem, owner, atau asisten tidak boleh dipanggil oleh Gemini.' });
  }
  if (command.enabled === false || command.hidden === true) {
    return Object.freeze({ classification: 'DILARANG', status: 'denied', reason: 'Command sedang nonaktif atau tersembunyi.' });
  }
  if (
    SENSITIVE_NAMES.has(name)
    || (String(command.category ?? '').toLowerCase() === 'economy' && !READ_ONLY_ECONOMY_NAMES.has(name))
    || String(command.permission ?? '').toLowerCase() === 'admin'
    || String(command.access ?? '').toLowerCase() === 'admin'
  ) {
    return Object.freeze({ classification: 'SENSITIF', status: 'needs_confirm', reason: 'Command memerlukan konfirmasi eksplisit pengguna.' });
  }
  if (SAFE_NAMES.has(name)) {
    return Object.freeze({ classification: 'AMAN', status: 'ok', reason: 'Command tercantum dalam allowlist aman.' });
  }
  return Object.freeze({ classification: 'DILARANG', status: 'denied', reason: 'Command tidak tercantum dalam allowlist asisten.' });
}

function compactDescription(command) {
  const description = String(command.description ?? '').replace(/\s+/g, ' ').trim();
  const usage = command.usage ? ` Format: .${command.usage}.` : '';
  const category = SAFE_CATEGORY_LABELS[command.category];
  return `${description || category || 'Jalankan fitur SkyVerse yang tersedia.'}${usage}`.slice(0, 260);
}

/**
 * Build a compact, metadata-driven list of tools. DILARANG commands are never
 * exposed to Gemini. Sensitive tools are proposals only and require an explicit
 * sender/chat-bound confirmation before the executor can run them.
 */
export function buildAssistantToolRegistry(registry, { categories = null, includeSensitive = true, limit = 40 } = {}) {
  if (!registry || typeof registry.all !== 'function') return Object.freeze([]);
  const allowedCategories = categories ? new Set(categories.map(normalizeName)) : null;
  const maximum = Math.max(1, Math.min(80, Number.isInteger(limit) ? limit : 40));
  const candidates = registry.all({ includeHidden: false })
    .map((command) => ({ command, policy: classifyAssistantCommand(command) }))
    .filter(({ command, policy }) => (
      policy.classification !== 'DILARANG'
      && (includeSensitive || policy.classification !== 'SENSITIF')
      && (!allowedCategories || allowedCategories.has(normalizeName(command.category)))
    ));
  candidates.sort((left, right) => (
    Number(right.policy.classification === 'SENSITIF')
    - Number(left.policy.classification === 'SENSITIF')
  ));

  return Object.freeze(candidates.slice(0, maximum).map(({ command, policy }) => Object.freeze({
    name: `skyverse_${command.name}`,
    commandName: command.name,
    classification: policy.classification,
    description: compactDescription(command),
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        rawArgs: Object.freeze({
          type: 'string',
          description: 'Argumen command sebagai teks asli. Pertahankan newline dan baris kosong; jangan menggabungkan baris.',
        }),
      }),
      required: Object.freeze(command.minArgs > 0 ? ['rawArgs'] : []),
    }),
    aliases: Object.freeze([...command.aliases]),
    category: command.category,
    usage: command.usage,
  })));
}

/** Resolve a proposed tool name against the live command registry and policy. */
export function resolveAssistantTool(registry, proposedName) {
  if (!registry || typeof registry.resolve !== 'function') return null;
  const rawName = normalizeName(proposedName).replace(/^skyverse_/, '');
  if (!rawName) return null;
  const command = registry.resolve(rawName);
  if (!command) return null;
  return Object.freeze({ command, policy: classifyAssistantCommand(command) });
}

/** Normalize line endings without collapsing whitespace or blank lines. */
export function normalizeAssistantRawArgs(rawArgs) {
  return normalizeDisplayText(String(rawArgs ?? ''));
}
