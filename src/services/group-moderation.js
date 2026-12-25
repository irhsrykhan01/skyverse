const SETTINGS_KEY = 'group.security';
const MAX_BADWORDS = 100;
const MAX_SPAM_TRACKERS = 10_000;
const SPAM_WINDOW_MS = 8_000;
const SPAM_THRESHOLD = 5;
const DUPLICATE_WINDOW_MS = 30_000;
const DUPLICATE_THRESHOLD = 3;
const MENTION_THRESHOLD = 5;
const CAPS_MIN_LETTERS = 15;
const CAPS_RATIO = 0.8;
const DEFAULT_BADWORDS = Object.freeze([
  'anjing', 'anjir', 'anjay', 'asu', 'babi', 'bangsat', 'bajingan',
  'brengsek', 'kampret', 'keparat', 'sialan', 'setan', 'monyet',
  'kontol', 'memek', 'ngentot', 'entot', 'jancuk', 'jancok', 'cok',
  'tolol', 'goblok', 'goblog', 'bodoh', 'bego', 'dungu', 'idiot',
  'tai', 'taik', 'pukimak', 'kimak', 'puki', 'pepek', 'titit',
  'lonte', 'jablay', 'perek', 'sange', 'fuck', 'fucking', 'shit',
  'bullshit', 'bitch', 'bastard', 'asshole', 'dick', 'pussy',
  'motherfucker', 'damn', 'wtf',
]);
const DEFAULT_BADWORD_SET = new Set(DEFAULT_BADWORDS);
const LEET_MAP = Object.freeze({ '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '8': 'b', '@': 'a', '$': 's' });
const LINK_PATTERN = /(?:https?:\/\/|www\.|(?:chat\.)?whatsapp\.com\/|wa\.me\/|(?:t\.me|telegram\.me)\/|discord\.gg\/|(?:[a-z0-9-]{1,63}\.){1,10}(?:com|net|org|id|co|io|me|gg|xyz|info|biz|app|dev|site|online|store|top|link|tv)(?:[/:?#]|\b))/i;

function normalizeWord(value) {
  return String(value ?? '').normalize('NFKC').trim().toLocaleLowerCase('id-ID').replace(/\s+/g, ' ');
}

function normalizeSettings(value) {
  let parsed = {};
  try { parsed = value ? JSON.parse(value) : {}; } catch {}
  return {
    antilink: parsed?.antilink === true,
    antispam: parsed?.antispam === true,
    antibadword: parsed?.antibadword === true,
    anticaps: parsed?.anticaps === true,
    antimention: parsed?.antimention === true,
    antiduplicate: parsed?.antiduplicate === true,
    badwords: [...new Set((Array.isArray(parsed?.badwords) ? parsed.badwords : [])
      .map(normalizeWord).filter((word) => word && word.length <= 80 && !DEFAULT_BADWORD_SET.has(word)))].slice(0, MAX_BADWORDS),
  };
}

export function isGroupModerationEnabled(settings) {
  return Boolean(settings?.antilink || settings?.antispam || settings?.antibadword
    || settings?.anticaps || settings?.antimention || settings?.antiduplicate);
}

export function shouldBlockGroupMessage(settings, { metadataAvailable, botIsAdmin } = {}) {
  return isGroupModerationEnabled(settings) && (!metadataAvailable || !botIsAdmin);
}

function buildBadwordPattern(word) {
  const chars = normalizeWord(word).replace(/[^\p{L}\p{N}]/gu, '');
  if (!chars) return null;
  const body = [...chars].map((char) => char + '+').join('[^\\p{L}\\p{N}]*');
  return new RegExp('(?<![\\p{L}\\p{N}])' + body + '(?![\\p{L}\\p{N}])', 'iu');
}

function normalizeForBadwordMatch(value) {
  return String(value ?? '').normalize('NFKC').toLocaleLowerCase('id-ID')
    .replace(/[0-9@$]/g, (char) => LEET_MAP[char] ?? char);
}

const DEFAULT_BADWORD_PATTERNS = new Map(
  DEFAULT_BADWORDS.map((word) => [word, buildBadwordPattern(word)]),
);
const CUSTOM_BADWORD_PATTERN_CACHE_LIMIT = 512;
const customBadwordPatternCache = new Map();

function getBadwordPattern(word) {
  const normalized = normalizeWord(word);
  if (DEFAULT_BADWORD_PATTERNS.has(normalized)) return DEFAULT_BADWORD_PATTERNS.get(normalized);
  const cached = customBadwordPatternCache.get(normalized);
  if (cached) {
    customBadwordPatternCache.delete(normalized);
    customBadwordPatternCache.set(normalized, cached);
    return cached;
  }
  const pattern = buildBadwordPattern(normalized);
  if (!pattern) return null;
  customBadwordPatternCache.set(normalized, pattern);
  if (customBadwordPatternCache.size > CUSTOM_BADWORD_PATTERN_CACHE_LIMIT) {
    customBadwordPatternCache.delete(customBadwordPatternCache.keys().next().value);
  }
  return pattern;
}

function getLetterStats(value) {
  const letters = String(value ?? '').match(/\p{L}/gu) ?? [];
  if (letters.length < CAPS_MIN_LETTERS) return { count: letters.length, ratio: 0 };
  const uppercase = letters.filter((letter) => letter === letter.toLocaleUpperCase('id-ID')
    && letter !== letter.toLocaleLowerCase('id-ID')).length;
  return { count: letters.length, ratio: uppercase / letters.length };
}

export function createGroupModerationService(repositories, { now = () => Date.now() } = {}) {
  const spamTrackers = new Map();
  const duplicateTrackers = new Map();
  const settingsCache = new Map();
  const SETTINGS_CACHE_TTL_MS = 15_000;
  const MAX_SETTINGS_CACHE = 1_000;
  const TRACKER_PRUNE_INTERVAL_MS = 30_000;
  let lastTrackerPruneAt = 0;

  function pruneTrackers(timestamp) {
    if (timestamp - lastTrackerPruneAt < TRACKER_PRUNE_INTERVAL_MS) return;
    lastTrackerPruneAt = timestamp;
    for (const [key, timestamps] of spamTrackers) {
      if (!timestamps.length || timestamp - timestamps[timestamps.length - 1] > SPAM_WINDOW_MS) {
        spamTrackers.delete(key);
      }
    }
    for (const [key, entry] of duplicateTrackers) {
      if (timestamp - entry.lastAt > DUPLICATE_WINDOW_MS) duplicateTrackers.delete(key);
    }
  }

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
    if (!['antilink', 'antispam', 'antibadword', 'anticaps', 'antimention', 'antiduplicate'].includes(feature)) {
      throw new TypeError('Fitur moderasi tidak dikenal.');
    }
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

  function checkBadwordWithSettings(settings, text) {
    if (!settings.antibadword) return null;
    const body = normalizeForBadwordMatch(text);
    if (!body.trim()) return null;
    for (const word of DEFAULT_BADWORDS) {
      if (DEFAULT_BADWORD_PATTERNS.get(word)?.test(body)) return { reason: 'badword', matched: word };
    }
    for (const word of settings.badwords) {
      if (getBadwordPattern(word)?.test(body)) return { reason: 'badword', matched: word };
    }
    return null;
  }

  function checkBadword(groupJid, text) {
    return checkBadwordWithSettings(getStored(groupJid), text);
  }

  function checkMessage(groupJid, senderJid, text, { mentions = [] } = {}) {
    const settings = getStored(groupJid);
    const body = String(text ?? '').trim();
    if (!body) return null;
    const timestamp = now();
    pruneTrackers(timestamp);
    if (settings.antilink && LINK_PATTERN.test(body)) return { reason: 'link' };
    const badword = checkBadwordWithSettings(settings, body);
    if (badword) return badword;

    const uniqueMentions = new Set(mentions.map(String));
    if (settings.antimention && uniqueMentions.size >= MENTION_THRESHOLD) {
      return { reason: 'mention_spam', count: uniqueMentions.size };
    }

    if (settings.anticaps) {
      const stats = getLetterStats(body);
      if (stats.count >= CAPS_MIN_LETTERS && stats.ratio >= CAPS_RATIO) {
        return { reason: 'caps', ratio: stats.ratio };
      }
    }

    if (settings.antiduplicate && senderJid && body.length >= 8) {
      const key = groupJid + ':' + senderJid;
      const normalized = normalizeWord(body);
      const previous = duplicateTrackers.get(key);
      const recent = previous?.text === normalized && timestamp - previous.lastAt <= DUPLICATE_WINDOW_MS
        ? { count: previous.count + 1, text: normalized, lastAt: timestamp }
        : { count: 1, text: normalized, lastAt: timestamp };
      if (duplicateTrackers.size >= MAX_SPAM_TRACKERS && !duplicateTrackers.has(key)) {
        const oldest = duplicateTrackers.keys().next().value;
        if (oldest) duplicateTrackers.delete(oldest);
      }
      duplicateTrackers.delete(key);
      duplicateTrackers.set(key, recent);
      if (recent.count >= DUPLICATE_THRESHOLD) {
        duplicateTrackers.delete(key);
        return { reason: 'duplicate', count: recent.count };
      }
    }

    if (settings.antispam && senderJid) {
      const key = groupJid + ':' + senderJid;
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

export const groupModerationDefaults = Object.freeze({
  badwords: DEFAULT_BADWORDS,
  spamWindowMs: SPAM_WINDOW_MS,
  spamThreshold: SPAM_THRESHOLD,
  duplicateWindowMs: DUPLICATE_WINDOW_MS,
  duplicateThreshold: DUPLICATE_THRESHOLD,
  mentionThreshold: MENTION_THRESHOLD,
  capsMinLetters: CAPS_MIN_LETTERS,
  capsRatio: CAPS_RATIO,
});