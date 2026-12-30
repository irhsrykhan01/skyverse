import { runMigrations } from '../database/migrations.js';

export function migrateEconomySchema(database) {
  return runMigrations(database, [{
    id: 'economy.schema.v1',
    up(db) {
  const statements = [
    'CREATE TABLE IF NOT EXISTS economy_wallets (user_jid TEXT PRIMARY KEY, daily_limit INTEGER NOT NULL DEFAULT 10, bonus_limit INTEGER NOT NULL DEFAULT 0, last_daily_reset TEXT, updated_at INTEGER NOT NULL)',
    'CREATE TABLE IF NOT EXISTS economy_group_members (group_jid TEXT NOT NULL, user_jid TEXT NOT NULL, last_seen_at INTEGER NOT NULL, PRIMARY KEY (group_jid, user_jid))',
    'CREATE TABLE IF NOT EXISTS economy_redeem_codes (code TEXT PRIMARY KEY, amount INTEGER NOT NULL, max_uses INTEGER NOT NULL, uses INTEGER NOT NULL DEFAULT 0, expires_at INTEGER, created_by TEXT NOT NULL, created_at INTEGER NOT NULL)',
    'CREATE TABLE IF NOT EXISTS economy_redeem_uses (code TEXT NOT NULL, user_jid TEXT NOT NULL, redeemed_at INTEGER NOT NULL, PRIMARY KEY (code, user_jid))',
    'CREATE INDEX IF NOT EXISTS idx_economy_group_members_rank ON economy_group_members(group_jid, user_jid)',
    'CREATE INDEX IF NOT EXISTS idx_economy_transactions_user ON economy_transactions(user_jid, id DESC)',
  ];
      for (const statement of statements) db.exec(statement);
  const columns = db.all('PRAGMA table_info(users)').map((row) => row.name);
  const migrations = [
    ['last_daily_claim', 'ALTER TABLE users ADD COLUMN last_daily_claim TEXT'],
    ['daily_streak', 'ALTER TABLE users ADD COLUMN daily_streak INTEGER NOT NULL DEFAULT 0'],
    ['last_hourly_claim', 'ALTER TABLE users ADD COLUMN last_hourly_claim INTEGER NOT NULL DEFAULT 0'],
    ['daily_limit', 'ALTER TABLE users ADD COLUMN daily_limit INTEGER NOT NULL DEFAULT 10'],
    ['bonus_limit', 'ALTER TABLE users ADD COLUMN bonus_limit INTEGER NOT NULL DEFAULT 0'],
  ];
  for (const [name, sql] of migrations) if (!columns.includes(name)) db.exec(sql);
    },
  }, {
    id: 'economy.schema.v2',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS economy_limit_reservations (
          id TEXT PRIMARY KEY,
          user_jid TEXT NOT NULL,
          source TEXT NOT NULL CHECK (source IN ('daily','bonus')),
          reset_day TEXT,
          status TEXT NOT NULL CHECK (status IN ('pending','committed','refunded')),
          created_at INTEGER NOT NULL,
          finished_at INTEGER
        )
      `);
      db.exec("CREATE INDEX IF NOT EXISTS idx_economy_limit_reservations_pending ON economy_limit_reservations(status,created_at)");
      db.exec("CREATE INDEX IF NOT EXISTS idx_economy_limit_reservations_user ON economy_limit_reservations(user_jid,created_at)");
      db.exec("CREATE INDEX IF NOT EXISTS idx_economy_limit_reservations_finished ON economy_limit_reservations(status,finished_at)");
    },
  }, {
    id: 'economy.schema.v3',
    up(db) {
      const columns = db.all('PRAGMA table_info(economy_transactions)').map((row) => row.name);
      if (!columns.includes('idempotency_key')) {
        db.exec('ALTER TABLE economy_transactions ADD COLUMN idempotency_key TEXT');
      }
      db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_economy_transactions_idempotency ON economy_transactions(idempotency_key) WHERE idempotency_key IS NOT NULL');
    },
  }, {
    id: 'economy.schema.v4.daily-income-ledger',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS economy_daily_income (
          user_jid TEXT NOT NULL,
          income_day TEXT NOT NULL,
          amount INTEGER NOT NULL CHECK (amount >= 0),
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (user_jid, income_day)
        )
      `);
    },
  }, {
    id: 'economy.schema.v5.game-rules',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS economy_cooldowns (
          user_jid TEXT NOT NULL,
          cooldown_key TEXT NOT NULL,
          expires_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (user_jid, cooldown_key)
        );
        CREATE INDEX IF NOT EXISTS idx_economy_cooldowns_expiry ON economy_cooldowns(expires_at);
        CREATE TABLE IF NOT EXISTS economy_daily_limits (
          user_jid TEXT NOT NULL,
          limit_key TEXT NOT NULL,
          limit_day TEXT NOT NULL,
          used INTEGER NOT NULL DEFAULT 0 CHECK (used >= 0),
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (user_jid, limit_key, limit_day)
        );
        CREATE INDEX IF NOT EXISTS idx_economy_daily_limits_day ON economy_daily_limits(limit_day);
        CREATE TABLE IF NOT EXISTS suit_pair_limits (
          user_jid TEXT NOT NULL,
          opponent_jid TEXT NOT NULL,
          last_played_at INTEGER NOT NULL,
          PRIMARY KEY (user_jid, opponent_jid)
        );
        CREATE TABLE IF NOT EXISTS suit_pair_limits (
          user_jid TEXT NOT NULL,
          opponent_jid TEXT NOT NULL,
          last_played_at INTEGER NOT NULL,
          PRIMARY KEY (user_jid, opponent_jid)
        );
      `);
    },
  }, {
    id: 'economy.schema.v6.steal-guard-tables',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS economy_cooldowns (
          user_jid TEXT NOT NULL,
          cooldown_key TEXT NOT NULL,
          expires_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (user_jid, cooldown_key)
        )
      `);
      db.exec('CREATE INDEX IF NOT EXISTS idx_economy_cooldowns_expiry ON economy_cooldowns(expires_at)');
      db.exec(`
        CREATE TABLE IF NOT EXISTS economy_daily_limits (
          user_jid TEXT NOT NULL,
          limit_key TEXT NOT NULL,
          limit_day TEXT NOT NULL,
          used INTEGER NOT NULL DEFAULT 0 CHECK (used >= 0),
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (user_jid, limit_key, limit_day)
        )
      `);
      db.exec('CREATE INDEX IF NOT EXISTS idx_economy_daily_limits_day ON economy_daily_limits(limit_day)');
      db.exec(`
        CREATE TABLE IF NOT EXISTS suit_pair_limits (
          user_jid TEXT NOT NULL,
          opponent_jid TEXT NOT NULL,
          last_played_at INTEGER NOT NULL,
          PRIMARY KEY (user_jid, opponent_jid)
        )
      `);
    },
  }]);
}
