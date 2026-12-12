const SETTINGS_KEY = 'group.security';
const MAX_BADWORDS = 100;
const MAX_SPAM_TRACKERS = 10_000;
const SPAM_WINDOW_MS = 8_000;
const SPAM_THRESHOLD = 5;
const LINK_PATTERN = /(?:https?:\/\/|www\.|chat\.whatsapp\.com\/|(?:t\.me|telegram\.me)\/)/i;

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
      .map(normalizeWord).filter((word) => word && word.length <= 80))].slice(0, MAX_BADWORDS),
  };
}

export function createGroupModerationService(repositories, { now = () => Date.now() } = {}) {
  const spamTrackers = new Map();

  function get(groupJid) {
    if (!groupJid?.endsWith('@g.us')) return normalizeSettings(null);
    return normalizeSettings(repositories.settings.get('group', groupJid, SETTINGS_KEY, null));
  }

  function save(groupJid, settings) {
    if (!groupJid?.endsWith('@g.us')) throw new TypeError('Group JID tidak valid.');
    const normalized = normalizeSettings(JSON.stringify(settings));
    repositories.settings.set('group', groupJid, SETTINGS_KEY, JSON.stringify(normalized));
    return normalized;
  }

  function setFeature(groupJid, feature, enabled) {
    if (!['antilink', 'antispam', 'antibadword'].includes(feature)) {
      throw new TypeError('Fitur moderasi tidak dikenal.');
    }
    const settings = get(groupJid);
    settings[feature] = Boolean(enabled);
    return save(groupJid, settings);
  }

  function addBadword(groupJid, value) {
    const word = normalizeWord(value);
    if (word.length < 2 || word.length > 80) throw new RangeError('Kata harus terdiri dari 2–80 karakter.');
    const settings = get(groupJid);
    if (settings.badwords.includes(word)) return { added: false, settings };
    if (settings.badwords.length >= MAX_BADWORDS) throw new RangeError('Daftar kata terlarang sudah mencapai batas 100.');
    settings.badwords.push(word);
    return { added: true, settings: save(groupJid, settings) };
  }

  function removeBadword(groupJid, value) {
    const word = normalizeWord(value);
    const settings = get(groupJid);
    const next = settings.badwords.filter((item) => item !== word);
    const removed = next.length !== settings.badwords.length;
    settings.badwords = next;
    return { removed, settings: removed ? save(groupJid, settings) : settings };
  }

  function checkMessage(groupJid, senderJid, text) {
    const settings = get(groupJid);
    const body = String(text ?? '').trim();
    if (!body) return null;

    if (settings.antilink && LINK_PATTERN.test(body)) return { reason: 'link' };

    const normalizedBody = normalizeWord(body);
    if (settings.antibadword) {
      const matched = settings.badwords.find((word) => normalizedBody.includes(word));
      if (matched) return { reason: 'badword', matched };
    }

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

  return Object.freeze({
    get,
    setFeature,
    addBadword,
    removeBadword,
    checkMessage,
  });
}
