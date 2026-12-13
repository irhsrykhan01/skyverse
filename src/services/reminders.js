import { randomUUID } from 'node:crypto';

export function migrateReminderSchema(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS reminders (
      id TEXT PRIMARY KEY,
      user_jid TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      message TEXT NOT NULL,
      due_at INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at INTEGER NOT NULL,
      delivered_at INTEGER
    )
  `);
  database.exec('CREATE INDEX IF NOT EXISTS idx_reminders_pending_due ON reminders(status, due_at)');
  database.exec('CREATE INDEX IF NOT EXISTS idx_reminders_user ON reminders(user_jid, status, due_at)');
}

export function createReminderService(database) {
  const getPending = () => database.all("SELECT * FROM reminders WHERE status = 'pending' ORDER BY due_at ASC");
  function create({ userJid, chatId, message, dueAt, now = Date.now() }) {
    if (!userJid || !chatId || !Number.isFinite(dueAt) || dueAt <= now) throw new Error('Data pengingat tidak valid.');
    const id = randomUUID();
    database.exec("INSERT INTO reminders (id, user_jid, chat_id, message, due_at, status, created_at) VALUES (?, ?, ?, ?, ?, 'pending', ?)",
      [id, userJid, chatId, String(message).slice(0, 300), dueAt, now]);
    return database.get('SELECT * FROM reminders WHERE id = ?', [id]);
  }
  function list(userJid, limit = 10) {
    return database.all("SELECT id, message, due_at FROM reminders WHERE user_jid = ? AND status = 'pending' ORDER BY due_at ASC LIMIT ?",
      [userJid, Math.max(1, Math.min(20, limit))]);
  }
  function cancel(id, userJid) {
    const reminder = database.get("SELECT id FROM reminders WHERE substr(id, 1, 8) = ? AND user_jid = ? AND status = 'pending'", [id, userJid]);
    if (!reminder) return false;
    database.exec("UPDATE reminders SET status = 'cancelled' WHERE id = ? AND status = 'pending'", [reminder.id]);
    return true;
  }
  function markDelivered(id, now = Date.now()) {
    database.exec("UPDATE reminders SET status = 'delivered', delivered_at = ? WHERE id = ? AND status = 'pending'", [now, id]);
    return database.get('SELECT status FROM reminders WHERE id = ?', [id])?.status === 'delivered';
  }
  return Object.freeze({ getPending, create, list, cancel, markDelivered });
}
