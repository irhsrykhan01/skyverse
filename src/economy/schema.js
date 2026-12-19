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
  }]);
}
