import { runMigrations } from '../database/migrations.js';

export function migrateBanSchema(database) {
  return runMigrations(database, [{
    id: 'security.banned-users.v1',
    up(db) {
      db.exec('CREATE TABLE IF NOT EXISTS banned_users (user_jid TEXT PRIMARY KEY, reason TEXT, banned_by TEXT NOT NULL, banned_at INTEGER NOT NULL)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_banned_users_banned_at ON banned_users(banned_at)');
    },
  }]);
}

export function canonicalPhoneJid(value, repositories) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  if (raw.endsWith('@s.whatsapp.net')) {
    const digits = raw.split('@')[0].split(':')[0].replace(/\D/g, '');
    return /^[1-9][0-9]{7,14}$/.test(digits) ? digits + '@s.whatsapp.net' : null;
  }
  if (raw.endsWith('@lid') || raw.endsWith('@hosted.lid')) {
    const mapped = repositories?.users?.getPhoneJidByLid?.(raw)
      ?? repositories?.users?.getIdentityMapping?.(raw)?.pn_jid;
    return canonicalPhoneJid(mapped, repositories);
  }
  let digits = raw.replace(/\D/g, '');
  if (digits.startsWith('0')) digits = '62' + digits.slice(1);
  else if (digits.startsWith('8')) digits = '62' + digits;
  return /^[1-9][0-9]{7,14}$/.test(digits) ? digits + '@s.whatsapp.net' : null;
}

export function isBanned(database, jid) {
  if (!database || typeof database.get !== 'function' || !jid) return false;
  const table = database.get(\"SELECT 1 AS found FROM sqlite_master WHERE type='table' AND name='banned_users'\");
  if (!table) return false;
  return Boolean(database.get('SELECT 1 AS banned FROM banned_users WHERE user_jid=?', [jid]));
}

export function shouldBlockBannedSender({ database, senderJid, senderPhoneJid, repositories, identity }) {
  const canonical = canonicalPhoneJid(senderPhoneJid ?? senderJid, repositories);
  if (identity?.isOwner?.(senderPhoneJid || canonical || senderJid)) return false;
  return Boolean(canonical && isBanned(database, canonical));
}
