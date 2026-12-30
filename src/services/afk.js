import { normalizePhoneNumber } from '../security/identity.js';

const KEY = 'user.afk';

function normalizeJid(value) {
  const raw = String(value ?? '').trim();
  if (!raw.includes('@')) return null;
  return raw.replace(/:\d+@/, '@');
}

function isPhoneJid(value) {
  return typeof value === 'string' && /^[1-9][0-9]{7,14}@s\.whatsapp\.net$/.test(value);
}


export async function deliverAfkForward({
  socket,
  phoneJid,
  header,
  summary,
  viewOnce = false,
  mediaEntry = null,
  shouldForwardMedia = false,
  message = null,
}) {
  if (typeof phoneJid !== 'string' || !/^[1-9][0-9]{7,14}@s\\.whatsapp\\.net$/.test(phoneJid)) {
    throw new TypeError('AFK PM destination must be a resolved WhatsApp PN JID.');
  }
  if (!socket || typeof socket.sendMessage !== 'function') {
    throw new TypeError('AFK PM socket is unavailable.');
  }
  if (viewOnce) {
    await socket.sendMessage(phoneJid, {
      text: header + '\\n\\n[Pesan sekali liat — tidak diteruskan ke PM demi privasi]',
    });
    return true;
  }
  if (mediaEntry) {
    await socket.sendMessage(phoneJid, { text: header + '\\n\\n' + summary });
    if (shouldForwardMedia && message) {
      try {
        await socket.sendMessage(phoneJid, { forward: message, force: true });
      } catch {
        // The text summary is already delivered and remains the safe fallback.
      }
    }
    return true;
  }
  await socket.sendMessage(phoneJid, { text: header + '\\n\\n' + summary });
  return true;
}
\nexport function createAfkService(repositories) {
  function getAccountJids(context) {
    const ids = new Set([normalizeJid(context?.senderJid), normalizeJid(context?.senderPhoneJid)].filter(Boolean));
    const sender = normalizeJid(context?.senderJid);
    const current = sender ? repositories.users.get(sender) : null;
    if (sender?.endsWith('@s.whatsapp.net')) {
      const mappedLid = repositories.users.getLidByPhoneJid?.(sender);
      if (mappedLid) ids.add(normalizeJid(mappedLid));
    }
    const phoneSource = context?.senderPhoneJid ?? current?.number
      ?? (sender?.endsWith('@s.whatsapp.net') ? sender : null);
    const phoneNumber = normalizePhoneNumber(phoneSource);
    const alias = phoneNumber ? repositories.users.findByNumber?.(phoneNumber) : null;
    if (alias?.jid) ids.add(normalizeJid(alias.jid));
    if (sender?.endsWith('@lid')) {
      const mapped = repositories.users.getPhoneJidByLid?.(sender);
      if (mapped) ids.add(normalizeJid(mapped));
    }
    for (const jid of [...ids]) {
      if (jid?.endsWith('@lid')) {
        const mapped = repositories.users.getPhoneJidByLid?.(jid);
        if (mapped) ids.add(normalizeJid(mapped));
      }
    }
    return [...ids].filter(Boolean);
  }

  function readJid(jid) {
    const raw = repositories.settings.get('user', jid, KEY, null);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      return parsed?.enabled ? { ...parsed, userId: parsed.userId ?? jid, aliases: Array.isArray(parsed.aliases) ? parsed.aliases : [jid] } : null;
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
    const aliases = getAccountJids(context);
    const canonicalJid = normalizeJid(context?.senderJid);
    if (!canonicalJid) throw new TypeError('AFK sender JID is invalid.');
    const value = {
      enabled: true,
      userId: canonicalJid,
      jid: canonicalJid,
      aliases: [...new Set([canonicalJid, ...aliases])],
      lid: canonicalJid.endsWith('@lid') ? canonicalJid : aliases.find((jid) => jid.endsWith('@lid')) ?? null,
      pn_jid: isPhoneJid(normalizeJid(context?.senderPhoneJid)) ? normalizeJid(context.senderPhoneJid) : aliases.find(isPhoneJid) ?? null,
      reason: String(reason).trim() || 'AFK',
      startedAt: Date.now(),
      forwardedCount: 0,
    };
    for (const jid of value.aliases) {
      repositories.settings.set('user', jid, KEY, JSON.stringify(value));
    }
    return value;
  }

  function clear(context, state = get(context)) {
    const aliases = new Set([...getAccountJids(context), ...(Array.isArray(state?.aliases) ? state.aliases : [])]);
    for (const jid of aliases) repositories.settings.set('user', jid, KEY, JSON.stringify({ enabled: false }));
    return state ?? null;
  }

  function reserveForward(context, state, limit = 12) {
    if (!state?.userId || !Number.isFinite(Number(state.startedAt))) return false;
    const current = get(context) ?? state;
    if (Number(current.forwardedCount || 0) >= Math.max(1, Math.floor(Number(limit) || 12))) return false;
    const next = { ...current, forwardedCount: Math.max(0, Number(current.forwardedCount) || 0) + 1 };
    const aliases = new Set([current.userId, ...(Array.isArray(current.aliases) ? current.aliases : []), ...getAccountJids(context)]);
    for (const jid of aliases) repositories.settings.set('user', jid, KEY, JSON.stringify(next));
    return true;
  }

  function recordMissed(state, entry) {
    if (!state?.userId || !Number.isFinite(Number(state.startedAt))) return false;
    return repositories.afkInbox?.add?.({
      afkUserJid: state.userId,
      sessionStartedAt: Number(state.startedAt),
      reason: state.reason ?? '',
      ...entry,
    }) ?? false;
  }

  function getMissed(state, limit = 50) {
    if (!state?.userId || !Number.isFinite(Number(state.startedAt))) return [];
    return repositories.afkInbox?.list?.(state.userId, Number(state.startedAt), limit) ?? [];
  }

  function clearMissed(state) {
    if (!state?.userId || !Number.isFinite(Number(state.startedAt))) return 0;
    return repositories.afkInbox?.clear?.(state.userId, Number(state.startedAt)) ?? 0;
  }

  return Object.freeze({ get, set, clear, reserveForward, recordMissed, getMissed, clearMissed });
}
