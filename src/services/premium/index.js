import { normalizePhoneNumber } from '../../security/identity.js';
import { ECONOMY_CONFIG } from '../../economy/config.js';

const DAY = 24 * 60 * 60 * 1000;
const YEAR = 365 * DAY;
const MAX_DURATION = 10 * YEAR;

export function parsePremiumDuration(input) {
  const value = String(input ?? '').trim().toLowerCase();
  if (value === 'lifetime' || value === 'permanent' || value === 'forever') {
    return Object.freeze({ lifetime: true, milliseconds: null, label: 'Lifetime' });
  }
  const match = /^(\d{1,4})(mo|d|w|y)$/.exec(value);
  if (!match) throw new Error('Durasi tidak valid. Gunakan contoh 1d, 7d, 30d, 90d, 1w, 1y, atau lifetime.');
  const amount = Number(match[1]);
  const unit = match[2];
  const multiplier = unit === 'y' ? YEAR : unit === 'w' ? 7 * DAY : unit === 'mo' ? 30 * DAY : DAY;
  const milliseconds = amount * multiplier;
  if (!Number.isSafeInteger(milliseconds) || milliseconds < DAY || milliseconds > MAX_DURATION) {
    throw new Error('Durasi harus minimal 1 hari dan maksimal 10 tahun.');
  }
  return Object.freeze({
    lifetime: false,
    milliseconds,
    label: amount + (unit === 'y' ? ' tahun' : unit === 'w' ? ' minggu' : unit === 'mo' ? ' bulan (30 hari)' : ' hari'),
  });
}

function formatPhone(number) {
  const digits = normalizePhoneNumber(number);
  if (!digits) return '-';
  return '+' + digits;
}

export function maskPhone(number) {
  const digits = normalizePhoneNumber(number);
  if (!digits) return 'Nomor tidak tersedia';
  if (digits.length < 7) return '+' + digits;
  return '+' + digits.slice(0, 4) + '****' + digits.slice(-3);
}

export function createPremiumService({ database, repositories, logger = console }) {
  if (!database || !repositories?.users) throw new TypeError('Premium service membutuhkan database dan repositories.');
  database.exec(`
    CREATE TABLE IF NOT EXISTS premium_memberships (
      jid TEXT PRIMARY KEY,
      number TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','expired','revoked')),
      started_at INTEGER NOT NULL,
      expires_at INTEGER,
      granted_by TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      notified_24h_at INTEGER,
      notified_1h_at INTEGER,
      expired_notified_at INTEGER
    )
  `);
  const membershipColumns = database.all('PRAGMA table_info(premium_memberships)').map((column) => column.name);
  if (!membershipColumns.includes('expired_notified_at')) {
    database.exec('ALTER TABLE premium_memberships ADD COLUMN expired_notified_at INTEGER');
  }
  database.exec('CREATE INDEX IF NOT EXISTS idx_premium_status_expiry ON premium_memberships(status, expires_at)');
  // Reconcile pre-existing Lifetime memberships without touching their Coin balances.
  database.exec(
    `UPDATE users SET coin_unlimited=1,updated_at=?
     WHERE coin_unlimited<>1 AND jid IN (
       SELECT jid FROM premium_memberships WHERE status='active' AND expires_at IS NULL
     )`,
    [Date.now()],
  );
  database.exec('CREATE INDEX IF NOT EXISTS idx_premium_expired_notifications_v2 ON premium_memberships(status, expired_notified_at, updated_at, jid)');
  database.exec('DROP INDEX IF EXISTS idx_premium_expired_notifications');
  database.exec(`
    CREATE TABLE IF NOT EXISTS premium_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      jid TEXT NOT NULL,
      number TEXT NOT NULL,
      action TEXT NOT NULL,
      duration_ms INTEGER,
      coin_bonus INTEGER NOT NULL DEFAULT 0,
      previous_expires_at INTEGER,
      expires_at INTEGER,
      actor TEXT,
      created_at INTEGER NOT NULL
    )
  `);
  const historyColumns = database.all('PRAGMA table_info(premium_history)').map((column) => column.name);
  if (!historyColumns.includes('coin_bonus')) database.exec('ALTER TABLE premium_history ADD COLUMN coin_bonus INTEGER NOT NULL DEFAULT 0');
  database.exec('CREATE INDEX IF NOT EXISTS idx_premium_history_jid_created ON premium_history(jid, created_at DESC)');

  function resolveTarget(number, { createIfMissing = true } = {}) {
    const rawDigits = normalizePhoneNumber(number);
    const normalized = rawDigits?.startsWith('0') ? '62' + rawDigits.slice(1) : rawDigits;
    if (!normalized || normalized.length < 8 || normalized.length > 15) {
      throw new Error('Nomor WhatsApp tidak valid. Gunakan format internasional, contoh 6281234567890.');
    }
    const existing = repositories.users.findByNumber(normalized);
    const jid = existing?.jid ?? normalized + '@s.whatsapp.net';
    if (!existing && createIfMissing) repositories.users.upsert({ jid, phoneJid: jid, pushName: null, isBot: false });
    return { jid, number: normalized };
  }

  function getByJid(jid, now = Date.now()) {
    if (!jid) return null;
    const row = database.get('SELECT * FROM premium_memberships WHERE jid = ?', [jid]);
    if (!row) return null;
    const active = row.status === 'active' && (row.expires_at == null || Number(row.expires_at) > now);
    return Object.freeze({ ...row, status: active ? row.status : row.status === 'active' ? 'expired' : row.status, active, remainingMs: active && row.expires_at != null ? Math.max(0, Number(row.expires_at) - now) : null });
  }

  function getByNumber(number, now = Date.now()) {
    const target = resolveTarget(number, { createIfMissing: false });
    return getByJid(target.jid, now);
  }

  function syncUser(jid, isPremium, expiresAt) {
    database.exec(
      'UPDATE users SET is_premium = ?, premium_until = ?, updated_at = ? WHERE jid = ?',
      [isPremium ? 1 : 0, expiresAt ?? null, Date.now(), jid],
    );
  }

  function recordHistory({ jid, number, action, durationMs = null, previousExpiresAt = null, expiresAt = null, actor = null, now = Date.now() }) {
    database.exec(
      `INSERT INTO premium_history
       (jid, number, action, duration_ms, previous_expires_at, expires_at, actor, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [jid, number, action, durationMs, previousExpiresAt, expiresAt, actor, now],
    );
    return Number(database.get('SELECT last_insert_rowid() AS id')?.id) || 0;
  }

  function applyPremiumBenefit({ jid, action, duration, historyId, now }) {
    if (duration.lifetime) {
      database.exec('UPDATE users SET coin_unlimited=1,updated_at=? WHERE jid=?', [now, jid]);
      return { coinBonus: 0, coinUnlimited: true };
    }
    const coinBonus = Number(ECONOMY_CONFIG.premium.coinBonuses[duration.milliseconds]) || 0;
    const user = database.get('SELECT coins,coin_unlimited FROM users WHERE jid=?', [jid]);
    if (!user) throw new Error('Premium user wallet not found: ' + jid);
    if (Number(user.coin_unlimited) === 1) return { coinBonus: 0, coinUnlimited: true };
    if (coinBonus > 0) {
      const balance = Number(user.coins);
      const nextBalance = balance + coinBonus;
      if (!Number.isSafeInteger(balance) || balance < 0 || !Number.isSafeInteger(nextBalance)
        || nextBalance > ECONOMY_CONFIG.limits.maxCoinBalance) throw new RangeError('Premium Coin bonus exceeds the wallet balance limit.');
      database.exec('UPDATE users SET coins=?,updated_at=? WHERE jid=?', [nextBalance, now, jid]);
      database.exec(
        `INSERT INTO economy_transactions (user_jid,type,amount,balance_after,reason,created_at,idempotency_key)
         VALUES (?,'premium_bonus',?,?,?,?,?)`,
        [jid, coinBonus, nextBalance, 'premium:' + action, now, 'premium:' + action + ':' + jid + ':' + historyId],
      );
    }
    database.exec('UPDATE premium_history SET coin_bonus=? WHERE id=?', [coinBonus, historyId]);
    return { coinBonus, coinUnlimited: false };
  }

  function grant(number, durationInput, actor, now = Date.now()) {
    const duration = parsePremiumDuration(durationInput);
    const target = resolveTarget(number);
    const existing = database.get('SELECT * FROM premium_memberships WHERE jid = ?', [target.jid]);
    if (existing?.status === 'active' && (existing.expires_at == null || Number(existing.expires_at) > now)) {
      return { ok: false, reason: 'already_active', membership: getByJid(target.jid, now) };
    }
    const expiresAt = duration.lifetime ? null : now + duration.milliseconds;
    let resultBenefit = { coinBonus: 0, coinUnlimited: false };
    database.transaction(() => {
      database.exec(
        `INSERT INTO premium_memberships
         (jid, number, status, started_at, expires_at, granted_by, created_at, updated_at, notified_24h_at, notified_1h_at)
         VALUES (?, ?, 'active', ?, ?, ?, ?, ?, NULL, NULL)
         ON CONFLICT(jid) DO UPDATE SET
           number=excluded.number, status='active', started_at=excluded.started_at,
           expires_at=excluded.expires_at, granted_by=excluded.granted_by,
           updated_at=excluded.updated_at, notified_24h_at=NULL, notified_1h_at=NULL, expired_notified_at=NULL`,
        [target.jid, target.number, now, expiresAt, actor ?? null, now, now],
      );
      syncUser(target.jid, true, expiresAt);
      const historyId = recordHistory({ jid: target.jid, number: target.number, action: 'grant', durationMs: duration.milliseconds, expiresAt, actor, now });
      resultBenefit = applyPremiumBenefit({ jid: target.jid, action: 'grant', duration, historyId, now });
    });
    return { ok: true, membership: getByJid(target.jid, now), duration, ...resultBenefit };
  }

  function extend(number, durationInput, actor, now = Date.now()) {
    const target = resolveTarget(number, { createIfMissing: false });
    const duration = parsePremiumDuration(durationInput);
    const existing = database.get('SELECT * FROM premium_memberships WHERE jid = ?', [target.jid]);
    if (!existing || existing.status !== 'active' || (existing.expires_at != null && Number(existing.expires_at) <= now)) {
      return { ok: false, reason: 'not_active' };
    }
    if (existing.expires_at == null || duration.lifetime) return { ok: false, reason: 'lifetime' };
    const expiresAt = Math.max(now, Number(existing.expires_at)) + duration.milliseconds;
    let resultBenefit = { coinBonus: 0, coinUnlimited: false };
    database.transaction(() => {
      database.exec(
        'UPDATE premium_memberships SET expires_at=?,updated_at=?,notified_24h_at=NULL,notified_1h_at=NULL WHERE jid=?',
        [expiresAt, now, target.jid],
      );
      syncUser(target.jid, true, expiresAt);
      const historyId = recordHistory({ jid: target.jid, number: target.number, action: 'extend', durationMs: duration.milliseconds, previousExpiresAt: Number(existing.expires_at), expiresAt, actor, now });
      resultBenefit = applyPremiumBenefit({ jid: target.jid, action: 'extend', duration, historyId, now });
    });
    return { ok: true, membership: getByJid(target.jid, now), duration, ...resultBenefit };
  }

  function revoke(number, actor, now = Date.now()) {
    const target = resolveTarget(number, { createIfMissing: false });
    const existing = database.get('SELECT * FROM premium_memberships WHERE jid = ?', [target.jid]);
    if (!existing || existing.status !== 'active') return { ok: false, reason: 'not_active' };
    database.transaction(() => {
      database.exec('UPDATE premium_memberships SET status = \'revoked\',updated_at=? WHERE jid=?', [now, target.jid]);
      syncUser(target.jid, false, null);
      database.exec('UPDATE users SET coin_unlimited=0,updated_at=? WHERE jid=?', [now, target.jid]);
      recordHistory({ jid: target.jid, number: target.number, action: 'revoke', previousExpiresAt: existing.expires_at, actor, now });
    });
    return { ok: true, membership: getByJid(target.jid, now) };
  }

  const MAINTENANCE_BATCH_SIZE = 50;

  function expire(now = Date.now()) {
    const due = database.all(
      'SELECT jid,number,expires_at FROM premium_memberships WHERE status=\'active\' AND expires_at IS NOT NULL AND expires_at<=? ORDER BY expires_at ASC LIMIT ?',
      [now, MAINTENANCE_BATCH_SIZE],
    );
    if (!due.length) return [];
    database.transaction(() => {
      for (const row of due) {
        database.exec('UPDATE premium_memberships SET status=\'expired\',updated_at=? WHERE jid=? AND status=\'active\'', [now, row.jid]);
        syncUser(row.jid, false, null);
        database.exec('UPDATE users SET coin_unlimited=0,updated_at=? WHERE jid=?', [now, row.jid]);
        recordHistory({ jid: row.jid, number: row.number, action: 'expire', previousExpiresAt: Number(row.expires_at), actor: 'system', now });
      }
    });
    return due;
  }

  function dueNotifications(now = Date.now()) {
    const oneHourFromNow = now + 60 * 60 * 1000;
    const oneDayFromNow = now + DAY;
    const rows = database.all(
      `SELECT jid,number,expires_at,notified_24h_at,notified_1h_at
       FROM premium_memberships
       WHERE status='active'
         AND expires_at IS NOT NULL
         AND expires_at>?
         AND expires_at<=?
         AND (
           (expires_at>? AND notified_24h_at IS NULL)
           OR (expires_at<=? AND notified_1h_at IS NULL)
         )
       ORDER BY expires_at ASC
       LIMIT ?`,
      [now, oneDayFromNow, oneHourFromNow, oneHourFromNow, MAINTENANCE_BATCH_SIZE],
    );
    return rows.map((row) => {
      const remaining = Number(row.expires_at) - now;
      return {
        jid: row.jid, number: row.number, expiresAt: Number(row.expires_at),
        remainingMs: remaining, kind: remaining <= 60 * 60 * 1000 ? '1h' : '24h',
      };
    });
  }

  function list({ activeOnly = false, now = Date.now(), limit = 200 } = {}) {
    const rows = database.all(
      `SELECT jid,number,status,started_at,expires_at,granted_by,created_at,updated_at
       FROM premium_memberships ${activeOnly ? "WHERE status='active' AND (expires_at IS NULL OR expires_at>?)" : ''}
       ORDER BY CASE WHEN expires_at IS NULL THEN 1 ELSE 0 END, expires_at ASC, number ASC LIMIT ?`,
      activeOnly ? [now, Math.max(1, Math.min(500, limit))] : [Math.max(1, Math.min(500, limit))],
    );
    return rows.map((row) => {
      const active = row.status === 'active' && (row.expires_at == null || Number(row.expires_at) > now);
      return Object.freeze({ ...row, status: active ? row.status : row.status === 'active' ? 'expired' : row.status, active });
    });
  }

  function stats(now = Date.now()) {
    const all = database.get('SELECT COUNT(*) AS total FROM premium_memberships');
    const active = database.get("SELECT COUNT(*) AS total FROM premium_memberships WHERE status='active' AND (expires_at IS NULL OR expires_at>?)", [now]);
    const expired = database.get("SELECT COUNT(*) AS total FROM premium_memberships WHERE status='expired' OR (status='active' AND expires_at IS NOT NULL AND expires_at<=?)", [now]);
    const revoked = database.get("SELECT COUNT(*) AS total FROM premium_memberships WHERE status='revoked'");
    return Object.freeze({ total: Number(all?.total) || 0, active: Number(active?.total) || 0, expired: Number(expired?.total) || 0, revoked: Number(revoked?.total) || 0 });
  }

  function history(number, limit = 10) {
    const target = resolveTarget(number, { createIfMissing: false });
    return database.all(
      'SELECT action,duration_ms,coin_bonus,previous_expires_at,expires_at,actor,created_at FROM premium_history WHERE jid=? ORDER BY id DESC LIMIT ?',
      [target.jid, Math.max(1, Math.min(50, Number(limit) || 10))],
    );
  }

  let notificationRun = null;

  function isSocketOpen(socket) {
    if (!socket?.sendMessage) return false;
    const transport = socket.ws ?? socket.websocket;
    if (!transport) return true;
    if (typeof transport.isOpen === 'boolean') return transport.isOpen;
    const readyState = transport.readyState;
    return readyState === undefined || readyState === 1;
  }

  async function processNotifications(socket, now = Date.now()) {
    if (!socket?.sendMessage) return { expired: 0, notified: 0 };
    if (notificationRun) return notificationRun;
    const run = (async () => {
      const expired = expire(now);
      const due = dueNotifications(now);
      let notified = 0;
      for (const row of due) {
        if (!isSocketOpen(socket)) break;
        const remaining = row.kind === '1h' ? 'kurang dari 1 jam' : 'kurang dari 24 jam';
        try {
          await socket.sendMessage(row.jid, {
            text: [
              '⏳ *SKYVERSE PREMIUM*',
              'Masa aktif Premium kamu akan berakhir ' + remaining + '. Hubungi Owner jika ingin memperpanjang membership.',
            ].join('\n'),
          });
          const column = row.kind === '1h' ? 'notified_1h_at' : 'notified_24h_at';
          database.exec(`UPDATE premium_memberships SET ${column}=?,updated_at=? WHERE jid=? AND ${column} IS NULL`, [now, now, row.jid]);
          notified += 1;
        } catch (error) {
          logger.warn?.('Premium expiry notification failed.', { jid: row.jid, error: error?.message ?? String(error) });
          if (!isSocketOpen(socket)) break;
        }
      }
      const expiredPending = database.all(
        "SELECT jid FROM premium_memberships WHERE status='expired' AND expired_notified_at IS NULL ORDER BY updated_at ASC LIMIT ?",
        [MAINTENANCE_BATCH_SIZE],
      );
      let expiryNotified = 0;
      for (const row of expiredPending) {
        if (!isSocketOpen(socket)) break;
        try {
          await socket.sendMessage(row.jid, {
            text: [
              'ℹ️ *SKYVERSE PREMIUM*',
              'Masa aktif Premium kamu telah berakhir. Akun kembali menggunakan akses Free. Hubungi Owner jika ingin membeli atau mengaktifkan Premium kembali.',
            ].join('\n'),
          });
          database.exec('UPDATE premium_memberships SET expired_notified_at=?,updated_at=? WHERE jid=? AND expired_notified_at IS NULL', [now, now, row.jid]);
          expiryNotified += 1;
        } catch (error) {
          logger.warn?.('Premium expiry notice failed.', { jid: row.jid, error: error?.message ?? String(error) });
          if (!isSocketOpen(socket)) break;
        }
      }
      if (expired.length || notified || expiryNotified) await database.persist();
      return { expired: expired.length, notified, expiryNotified };
    })();
    let wrapped;
    wrapped = run.finally(() => {
      if (notificationRun === wrapped) notificationRun = null;
    });
    notificationRun = wrapped;
    return wrapped;
  }

  return Object.freeze({
    grant, extend, revoke, expire, dueNotifications, processNotifications,
    getByJid, getByNumber, list, stats, history,
    persist: () => database.persist(),
    isActive: (jid, now = Date.now()) => Boolean(getByJid(jid, now)?.active),
    formatPhone,
  });
}
