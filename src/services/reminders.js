import { randomUUID } from 'node:crypto';
import { runMigrations } from '../database/migrations.js';

export function migrateReminderSchema(database) {
  return runMigrations(database, [{
    id: 'reminders.schema.v1',
    up(db) {
  db.exec(`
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
  db.exec('CREATE INDEX IF NOT EXISTS idx_reminders_pending_due ON reminders(status, due_at)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_reminders_user ON reminders(user_jid, status, due_at)');
    },
  }]);
}
const MAX_PENDING_REMINDERS_PER_USER = 10;
const MAX_PENDING_REMINDERS_GLOBAL = 5_000;

export function getReminderDeliveryTarget(reminder) {
  const userJid = String(reminder?.user_jid ?? '');
  if (!userJid.endsWith('@s.whatsapp.net') && !userJid.endsWith('@lid') && !userJid.endsWith('@hosted.lid')) {
    throw new Error('Identitas pemilik pengingat tidak valid; pengingat tidak dikirim ke chat bersama.');
  }
  return userJid;
}

export function createReminderService(database) {
  const getPending = () => database.all("SELECT * FROM reminders WHERE status = 'pending' ORDER BY due_at ASC");
  const getPendingById = (id) => database.get("SELECT * FROM reminders WHERE id = ? AND status = 'pending'", [id]) ?? null;

  function create({ userJid, chatId, message, dueAt, now = Date.now() }) {
    const normalizedMessage = String(message ?? '').trim();
    if (typeof userJid !== 'string' || !userJid || typeof chatId !== 'string' || !chatId
      || !Number.isSafeInteger(dueAt) || dueAt <= now
      || !normalizedMessage || normalizedMessage.length > 300) {
      throw new Error('Data pengingat tidak valid.');
    }
    const id = randomUUID();
    return database.transaction(() => {
      const pendingCount = database.get(
        "SELECT COUNT(*) AS total FROM reminders WHERE user_jid = ? AND status = 'pending'",
        [userJid],
      )?.total ?? 0;
      const globalPendingCount = database.get(
        "SELECT COUNT(*) AS total FROM reminders WHERE status = 'pending'",
      )?.total ?? 0;
      if (globalPendingCount >= MAX_PENDING_REMINDERS_GLOBAL) {
        throw new Error('Kapasitas pengingat global sedang penuh. Coba lagi setelah sebagian pengingat selesai atau dibatalkan.');
      }
      if (pendingCount >= MAX_PENDING_REMINDERS_PER_USER) {
        throw new Error(`Maksimal ${MAX_PENDING_REMINDERS_PER_USER} pengingat aktif per pengguna. Batalkan salah satu sebelum membuat yang baru.`);
      }
      database.exec("INSERT INTO reminders (id, user_jid, chat_id, message, due_at, status, created_at) VALUES (?, ?, ?, ?, ?, 'pending', ?)",
        [id, userJid, chatId, normalizedMessage, dueAt, now]);
      return database.get('SELECT * FROM reminders WHERE id = ?', [id]);
    });
  }
  function list(userJid, limit = 10) {
    return database.all("SELECT id, message, due_at FROM reminders WHERE user_jid = ? AND status = 'pending' ORDER BY due_at ASC LIMIT ?",
      [userJid, Math.max(1, Math.min(20, limit))]);
  }
  function cancel(id, userJid) {
    return database.transaction(() => {
      const reminder = database.get("SELECT id FROM reminders WHERE substr(id, 1, 8) = ? AND user_jid = ? AND status = 'pending'", [id, userJid]);
      if (!reminder) return null;
      database.exec("UPDATE reminders SET status = 'cancelled' WHERE id = ? AND status = 'pending'", [reminder.id]);
      return reminder.id;
    });
  }
  function markDelivered(id, now = Date.now()) {
    database.exec("UPDATE reminders SET status = 'delivered', delivered_at = ? WHERE id = ? AND status = 'pending'", [now, id]);
    return database.get('SELECT status FROM reminders WHERE id = ?', [id])?.status === 'delivered';
  }
  return Object.freeze({ getPending, getPendingById, create, list, cancel, markDelivered });
}
