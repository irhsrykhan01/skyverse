import { normalizePhoneNumber } from '../security/identity.js';

const KEY = 'user.afk';

export function createAfkService(repositories) {
  function getAccountJids(context) {
    const ids = new Set([context?.senderJid].filter(Boolean));
    const current = context?.senderJid ? repositories.users.get(context.senderJid) : null;
    const phoneSource = context?.senderPhoneJid ?? current?.number
      ?? (String(context?.senderJid ?? '').endsWith('@s.whatsapp.net') ? context.senderJid : null);
    const phoneNumber = normalizePhoneNumber(phoneSource);
    const alias = phoneNumber ? repositories.users.findByNumber?.(phoneNumber) : null;
    if (alias?.jid) ids.add(alias.jid);
    return [...ids];
  }

  function readJid(jid) {
    const raw = repositories.settings.get('user', jid, KEY, null);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      return parsed?.enabled ? parsed : null;
    } catch {
      return null;
    }
  }

  function get(context) {
    for (const jid of getAccountJids(context)) {
      const state = readJid(jid);
      if (state) return state;
    }
    return null;
  }

  function set(context, reason = '') {
    const value = {
      enabled: true,
      reason: String(reason).trim() || 'AFK',
      startedAt: Date.now(),
    };
    repositories.settings.set('user', context.senderJid, KEY, JSON.stringify(value));
    return value;
  }

  function clear(context) {
    for (const jid of getAccountJids(context)) {
      repositories.settings.set('user', jid, KEY, JSON.stringify({ enabled: false }));
    }
  }

  return Object.freeze({ get, set, clear });
}
