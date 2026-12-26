import { randomUUID } from 'node:crypto';
import { runMigrations } from '../database/migrations.js';
import { ECONOMY_CONFIG } from '../economy/config.js';

export const ATTENDANCE_REWARDS = ECONOMY_CONFIG.income.attendance.rewards;
export const ATTENDANCE_STATUSES = Object.freeze(Object.keys(ATTENDANCE_REWARDS));
export const ATTENDANCE_DURATION_MS = ECONOMY_CONFIG.income.attendance.durationMs;

export function migrateAttendanceSchema(database) {
  return runMigrations(database, [{
    id: 'attendance.schema.v1',
    up(db) {
  // The database adapter's exec() prepares one SQL statement at a time.
  // Keep each DDL statement separate so every table and index is actually created.
  db.exec(`
    CREATE TABLE IF NOT EXISTS attendance_sessions (
      id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, subject TEXT, started_by TEXT NOT NULL,
      poll_message_id TEXT, report_message_id TEXT, started_at INTEGER NOT NULL,
      ends_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'active',
      closed_at INTEGER, close_reason TEXT
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_attendance_chat_status ON attendance_sessions(chat_id, status)');
  db.exec(`
    CREATE TABLE IF NOT EXISTS attendance_members (
      session_id TEXT NOT NULL, user_jid TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'Alpha',
      updated_at INTEGER NOT NULL, PRIMARY KEY (session_id, user_jid),
      FOREIGN KEY (session_id) REFERENCES attendance_sessions(id) ON DELETE CASCADE
    )
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS attendance_member_aliases (
      session_id TEXT NOT NULL, alias_jid TEXT NOT NULL, user_jid TEXT NOT NULL,
      PRIMARY KEY (session_id, alias_jid),
      FOREIGN KEY (session_id, user_jid) REFERENCES attendance_members(session_id, user_jid) ON DELETE CASCADE
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_attendance_members_session ON attendance_members(session_id, status)');
    },
  }]);
}
export function createAttendanceService({ database, economy, repositories }) {
  const getSession = (id) => id ? database.get('SELECT * FROM attendance_sessions WHERE id = ?', [id]) : null;
  const getActive = (chatId) => database.get("SELECT * FROM attendance_sessions WHERE chat_id = ? AND status IN ('active','closing') ORDER BY started_at DESC LIMIT 1", [chatId]) ?? null;
  const getByPollMessage = (chatId, messageId) => database.get('SELECT * FROM attendance_sessions WHERE chat_id = ? AND poll_message_id = ? ORDER BY started_at DESC LIMIT 1', [chatId, messageId]) ?? null;
  const getMembers = (id) => database.all('SELECT user_jid, status FROM attendance_members WHERE session_id = ? ORDER BY status, user_jid', [id]);
  const getPendingSessions = () => database.all("SELECT * FROM attendance_sessions WHERE status IN ('active','closing') ORDER BY started_at");

  function create({ chatId, subject, startedBy, members, now = Date.now() }) {
    const active = getActive(chatId);
    if (active) return { ok: false, reason: 'active', session: active };
    const id = randomUUID();
    const safeMembers = (Array.isArray(members) ? members : []).map((entry) => typeof entry === 'string' ? { jid: entry, aliases: [entry] } : ({ jid: entry?.jid, aliases: Array.isArray(entry?.aliases) ? entry.aliases : [entry?.jid] })).filter((entry) => typeof entry.jid === 'string' && entry.jid.includes('@'));
    const uniqueMembers = [...new Map(safeMembers.map((entry) => [entry.jid, entry])).values()];
    database.transaction(() => {
      database.exec("INSERT INTO attendance_sessions (id, chat_id, subject, started_by, started_at, ends_at, status) VALUES (?, ?, ?, ?, ?, ?, 'active')",
        [id, chatId, String(subject || 'Grup WhatsApp').slice(0, 120), startedBy, now, now + ATTENDANCE_DURATION_MS]);
      for (const member of uniqueMembers) {
        database.exec("INSERT OR IGNORE INTO attendance_members (session_id, user_jid, status, updated_at) VALUES (?, ?, 'Alpha', ?)", [id, member.jid, now]);
        for (const alias of new Set([member.jid, ...member.aliases].filter((jid) => typeof jid === 'string' && jid.includes('@')))) {
          database.exec('INSERT OR IGNORE INTO attendance_member_aliases (session_id, alias_jid, user_jid) VALUES (?, ?, ?)', [id, alias, member.jid]);
        }
      }
    });
    return { ok: true, session: getSession(id) };
  }
  function setPollMessageId(id, messageId) {
    if (!id || !messageId) return false;
    database.exec("UPDATE attendance_sessions SET poll_message_id = ? WHERE id = ? AND status = 'active'", [messageId, id]);
    return true;
  }
  function setReportMessageId(id, messageId) {
    if (!id || !messageId) return false;
    database.exec("UPDATE attendance_sessions SET report_message_id = ? WHERE id = ? AND status IN ('active','closing')", [messageId, id]);
    return true;
  }
  function abort(id) {
    if (!id) return false;
    database.exec("UPDATE attendance_sessions SET status = 'aborted', closed_at = ? WHERE id = ? AND status = 'active'", [Date.now(), id]);
    return true;
  }
  function updateVotes(id, votes) {
    const session = getSession(id);
    if (!session || session.status !== 'active') return false;
    const valid = (Array.isArray(votes) ? votes : []).filter((vote) => vote && typeof vote.userJid === 'string' && ATTENDANCE_STATUSES.includes(vote.status));
    database.transaction(() => {
      database.exec("UPDATE attendance_members SET status = 'Alpha', updated_at = ? WHERE session_id = ?", [Date.now(), id]);
      for (const vote of valid) {
        const canonical = database.get('SELECT user_jid FROM attendance_member_aliases WHERE session_id = ? AND alias_jid = ?', [id, vote.userJid])?.user_jid ?? vote.userJid;
        database.exec('UPDATE attendance_members SET status = ?, updated_at = ? WHERE session_id = ? AND user_jid = ?', [vote.status, Date.now(), id, canonical]);
      }
    });
    return true;
  }
  function updateVote(id, userJid, status) {
    const session = getSession(id);
    if (!session || session.status !== 'active' || typeof userJid !== 'string' || !ATTENDANCE_STATUSES.includes(status)) return false;
    const canonical = database.get('SELECT user_jid FROM attendance_member_aliases WHERE session_id = ? AND alias_jid = ?', [id, userJid])?.user_jid ?? userJid;
    database.exec('UPDATE attendance_members SET status = ?, updated_at = ? WHERE session_id = ? AND user_jid = ?', [status, Date.now(), id, canonical]);
    return true;
  }
    function finalize(id, closeReason = 'timeout') {
    const session = getSession(id);
    if (!session || session.status === 'aborted') return null;
    if (session.status === 'active') database.exec("UPDATE attendance_sessions SET status = 'closing', close_reason = ? WHERE id = ? AND status = 'active'", [closeReason, id]);
    const closing = getSession(id);
    if (!closing || !['closing','closed'].includes(closing.status)) return null;
    const members = getMembers(id);
    for (const member of members) {
      const amount = ATTENDANCE_REWARDS[member.status] ?? 0;
      if (!amount) continue;
      const reason = `attendance:${id}:${member.user_jid}`;
      const paid = database.get("SELECT id FROM economy_transactions WHERE user_jid = ? AND type = 'credit' AND reason = ? LIMIT 1", [member.user_jid, reason]);
      if (paid) continue;
      const user = repositories.users.get(member.user_jid);
      economy.addIncome(member.user_jid, amount, reason, { pushName: user?.push_name ?? null });
    }
    database.exec("UPDATE attendance_sessions SET status = 'closed', closed_at = COALESCE(closed_at, ?) WHERE id = ?", [Date.now(), id]);
    return { session: getSession(id), members };
  }
  return Object.freeze({ getSession, getActive, getByPollMessage, getMembers, getPendingSessions, create, setPollMessageId, setReportMessageId, abort, updateVotes, updateVote, finalize });
}
