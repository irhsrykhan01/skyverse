const SETTINGS_KEY = 'group.security';
const MAX_BADWORDS = 100;
const MAX_SPAM_TRACKERS = 10_000;
const SPAM_WINDOW_MS = 8_000;
const SPAM_THRESHOLD = 5;
const DEFAULT_BADWORDS = Object.freeze([
  'anjing', 'anjir', 'asu', 'babi', 'bangsat', 'bajingan', 'brengsek',
  'kampret', 'keparat', 'kontol', 'memek', 'ngentot', 'jancuk',
  'tolol', 'goblok', 'idiot', 'tai', 'fuck', 'shit', 'bitch', 'asshole',
]);
const DEFAULT_BADWORD_SET = new Set(DEFAULT_BADWORDS);
const LINK_PATTERN = /(?:https?:\/\/|www\.|(?:chat\.)?whatsapp\.com\/|wa\.me\/|(?:t\.me|telegram\.me)\/|discord\.gg\/|(?:[a-z0-9-]+\.)+(?:com|net|org|id|co|io|me|gg|xyz|info|biz|app|dev|site|online|store|top|link|tv)(?:[/:?#]|\b))/i;

function normalizeWord(value) {
  return String(value ?? '').trim().toLocaleLowerCase('id-ID').replace(/\s+/g, ' ');
}

function normalizeSettings(value) {
  let parsed = {};
  try { parsed = value ? JSON.parse(value) : {}; } catch {}
  return {
    antilink: parsed?.antilink === true,
    antispam: parsed?.antispam === true,
    antibadword: parsed?.antibadword === true,
    badwords: [...new Set((Array.isArray(parsed?.badwords) ? parsed.badwords : [])
      .map(normalizeWord).filter((word) => word && word.length <= 80 && !DEFAULT_BADWORD_SET.has(word)))].slice(0, MAX_BADWORDS),
  };
}

export function isGroupModerationEnabled(settings) {
  return Boolean(settings?.antilink || settings?.antispam || settings?.antibadword);
}

export function shouldBlockGroupMessage(settings, { metadataAvailable, botIsAdmin } = {}) {
  return isGroupModerationEnabled(settings) && (!metadataAvailable || !botIsAdmin);
}

export function createGroupModerationService(repositories, { now = () => Date.now() } = {}) {
  const spamTrackers = new Map();
  const settingsCache = new Map();
  const SETTINGS_CACHE_TTL_MS = 15_000;
  const MAX_SETTINGS_CACHE = 1_000;

  function getStored(groupJid) {
    if (!groupJid?.endsWith('@g.us')) return normalizeSettings(null);
    const timestamp = now();
    const cached = settingsCache.get(groupJid);
    if (cached && cached.expiresAt > timestamp) return { ...cached.settings, badwords: [...cached.settings.badwords] };
    const settings = normalizeSettings(repositories.settings.get('group', groupJid, SETTINGS_KEY, null));
    settingsCache.delete(groupJid);
    settingsCache.set(groupJid, { settings, expiresAt: timestamp + SETTINGS_CACHE_TTL_MS });
    while (settingsCache.size > MAX_SETTINGS_CACHE) settingsCache.delete(settingsCache.keys().next().value);
    return { ...settings, badwords: [...settings.badwords] };
  }

  function get(groupJid) {
    const settings = getStored(groupJid);
    return Object.freeze({ ...settings, badwords: [...DEFAULT_BADWORDS, ...settings.badwords], defaultBadwordCount: DEFAULT_BADWORDS.length });
  }
  function save(groupJid, settings) {
    if (!groupJid?.endsWith('@g.us')) throw new TypeError('Group JID tidak valid.');
    const normalized = normalizeSettings(JSON.stringify(settings));
    repositories.settings.set('group', groupJid, SETTINGS_KEY, JSON.stringify(normalized));
    settingsCache.delete(groupJid);
    settingsCache.set(groupJid, { settings: normalized, expiresAt: now() + SETTINGS_CACHE_TTL_MS });
    while (settingsCache.size > MAX_SETTINGS_CACHE) settingsCache.delete(settingsCache.keys().next().value);
    return get(groupJid);
  }
  function setFeature(groupJid, feature, enabled) {
    if (!['antilink', 'antispam', 'antibadword'].includes(feature)) throw new TypeError('Fitur moderasi tidak dikenal.');
    const settings = getStored(groupJid);
    settings[feature] = Boolean(enabled);
    return save(groupJid, settings);
  }
  function addBadword(groupJid, value) {
    const word = normalizeWord(value);
    if (word.length < 2 || word.length > 80) throw new RangeError('Kata harus terdiri dari 2–80 karakter.');
    if (DEFAULT_BADWORD_SET.has(word)) return { added: false, builtIn: true, settings: get(groupJid) };
    const settings = getStored(groupJid);
    if (settings.badwords.includes(word)) return { added: false, settings: get(groupJid) };
    if (settings.badwords.length >= MAX_BADWORDS) throw new RangeError('Daftar kata tambahan sudah mencapai batas 100.');
    settings.badwords.push(word);
    return { added: true, settings: save(groupJid, settings) };
  }
  function removeBadword(groupJid, value) {
    const word = normalizeWord(value);
    if (DEFAULT_BADWORD_SET.has(word)) return { removed: false, builtIn: true, settings: get(groupJid) };
    const settings = getStored(groupJid);
    const next = settings.badwords.filter((item) => item !== word);
    const removed = next.length !== settings.badwords.length;
    settings.badwords = next;
    return { removed, settings: removed ? save(groupJid, settings) : get(groupJid) };
  }
  function checkBadword(groupJid, text) {
    const settings = get(groupJid);
    if (!settings.antibadword) return null;
    const body = String(text ?? '').trim();
    if (!body) return null;
    const normalizedBody = ' ' + normalizeWord(body).replace(/[^\p{L}\p{N}]+/gu, ' ').trim() + ' ';
    const matched = settings.badwords.find((word) => {
      const normalizedWord = normalizeWord(word).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
      return normalizedWord && normalizedBody.includes(' ' + normalizedWord + ' ');
    });
    return matched ? { reason: 'badword', matched } : null;
  }
  function checkMessage(groupJid, senderJid, text) {
    const settings = get(groupJid);
    const body = String(text ?? '').trim();
    if (!body) return null;
    if (settings.antilink && LINK_PATTERN.test(body)) return { reason: 'link' };
    const badword = checkBadword(groupJid, body);
    if (badword) return badword;
    if (settings.antispam && senderJid) {
      const key = groupJid + ':' + senderJid;
      const timestamp = now();
      const recent = (spamTrackers.get(key) ?? []).filter((entry) => timestamp - entry < SPAM_WINDOW_MS);
      recent.push(timestamp);
      if (spamTrackers.size >= MAX_SPAM_TRACKERS && !spamTrackers.has(key)) {
        const oldest = spamTrackers.keys().next().value;
        if (oldest) spamTrackers.delete(oldest);
      }
      spamTrackers.delete(key);
      spamTrackers.set(key, recent);
      if (recent.length >= SPAM_THRESHOLD) {
        spamTrackers.delete(key);
        return { reason: 'spam', count: recent.length };
      }
    }
    return null;
  }
  return Object.freeze({ get, setFeature, addBadword, removeBadword, checkBadword, checkMessage });
}
export const groupModerationDefaults = Object.freeze({ badwords: DEFAULT_BADWORDS, spamWindowMs: SPAM_WINDOW_MS, spamThreshold: SPAM_THRESHOLD });
