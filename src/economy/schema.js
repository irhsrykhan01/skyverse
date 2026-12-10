export function migrateEconomySchema(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS economy_wallets (
      user_jid TEXT PRIMARY KEY,
      daily_limit INTEGER NOT NULL DEFAULT 10,
      bonus_limit INTEGER NOT NULL DEFAULT 0,
      last_daily_reset TEXT,
      daily_streak INTEGER NOT NULL DEFAULT 0,
      last_daily_claim TEXT,
      last_hourly_claim INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS economy_group_members (
      group_jid TEXT NOT NULL,
      user_jid TEXT NOT NULL,
      last_seen_at INTEGER NOT NULL,
      PRIMARY KEY (group_jid, user_jid)
    );
    CREATE TABLE IF NOT EXISTS economy_redeem_codes (
      code TEXT PRIMARY KEY,
      amount INTEGER NOT NULL,
      max_uses INTEGER NOT NULL,
      uses INTEGER NOT NULL DEFAULT 0,
      expires_at INTEGER,
      created_by TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS economy_redeem_uses (
      code TEXT NOT NULL,
      user_jid TEXT NOT NULL,
      redeemed_at INTEGER NOT NULL,
      PRIMARY KEY (code, user_jid)
    );
    CREATE INDEX IF NOT EXISTS idx_economy_group_members_rank
      ON economy_group_members(group_jid, user_jid);
    CREATE INDEX IF NOT EXISTS idx_economy_transactions_user
      ON economy_transactions(user_jid, id DESC);
  `);
  const columns = database.all('PRAGMA table_info(users)').map((row) => row.name);
  if (!columns.includes('last_daily_claim')) database.exec('ALTER TABLE users ADD COLUMN last_daily_claim TEXT');
  if (!columns.includes('daily_streak')) database.exec('ALTER TABLE users ADD COLUMN daily_streak INTEGER NOT NULL DEFAULT 0');
  if (!columns.includes('last_hourly_claim')) database.exec('ALTER TABLE users ADD COLUMN last_hourly_claim INTEGER NOT NULL DEFAULT 0');
  if (!columns.includes('daily_limit')) database.exec('ALTER TABLE users ADD COLUMN daily_limit INTEGER NOT NULL DEFAULT 10');
  if (!columns.includes('bonus_limit')) database.exec('ALTER TABLE users ADD COLUMN bonus_limit INTEGER NOT NULL DEFAULT 0');
}
