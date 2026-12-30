import { runMigrations } from '../database/migrations.js';

export function migrateGameSchema(database) {
  return runMigrations(database, [{
    id: 'games.schema.v1',
    up(db) {
  const statements = [
    `CREATE TABLE IF NOT EXISTS game_sessions (
      chat_id TEXT PRIMARY KEY,
      game TEXT NOT NULL,
      starter_jid TEXT NOT NULL,
      payload TEXT NOT NULL,
      answer TEXT NOT NULL,
      accepted_answers TEXT NOT NULL DEFAULT '[]',
      image_url TEXT,
      message_id TEXT,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    )`,
    'CREATE INDEX IF NOT EXISTS idx_game_sessions_expiry ON game_sessions(expires_at)',
    `CREATE TABLE IF NOT EXISTS game_scores (
      user_jid TEXT NOT NULL,
      game TEXT NOT NULL,
      points INTEGER NOT NULL DEFAULT 0,
      wins INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (user_jid, game)
    )`,
    'CREATE INDEX IF NOT EXISTS idx_game_scores_rank ON game_scores(game, points DESC, wins DESC)',
    `CREATE TABLE IF NOT EXISTS game_cache (
      cache_key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    'CREATE INDEX IF NOT EXISTS idx_game_cache_expiry ON game_cache(expires_at)',
  ];
      for (const statement of statements) db.exec(statement);
    },
  }, {
    id: 'games.schema.v2.word-cache',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS game_words_cache (
          chat_id TEXT PRIMARY KEY,
          used_ids TEXT NOT NULL DEFAULT '[]',
          updated_at INTEGER NOT NULL
        )
      `);
      db.exec('CREATE INDEX IF NOT EXISTS idx_game_words_cache_updated ON game_words_cache(updated_at)');
    },
  }, {
    id: 'games.schema.v3.stage2-games',
    up(db) {
      db.exec(`CREATE TABLE IF NOT EXISTS stage2_sessions (
        chat_id TEXT PRIMARY KEY,
        game TEXT NOT NULL,
        state_json TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      )`);
      db.exec('CREATE INDEX IF NOT EXISTS idx_stage2_sessions_expiry ON stage2_sessions(expires_at)');
      db.exec(`CREATE TABLE IF NOT EXISTS stage2_suit_duels (
        duel_id TEXT PRIMARY KEY,
        chat_id TEXT NOT NULL,
        player1 TEXT NOT NULL,
        player2 TEXT NOT NULL,
        stake INTEGER NOT NULL DEFAULT 0 CHECK (stake >= 0),
        status TEXT NOT NULL,
        choices_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      )`);
      db.exec('CREATE INDEX IF NOT EXISTS idx_stage2_suit_duels_status_expiry ON stage2_suit_duels(status,expires_at)');
      db.exec(`CREATE TABLE IF NOT EXISTS stage2_player_locks (
        player_jid TEXT PRIMARY KEY,
        duel_id TEXT NOT NULL REFERENCES stage2_suit_duels(duel_id) ON DELETE CASCADE
      )`);
      db.exec('CREATE INDEX IF NOT EXISTS idx_stage2_player_locks_duel ON stage2_player_locks(duel_id)');
      db.exec(`CREATE TABLE IF NOT EXISTS suit_pair_limits (
        user_jid TEXT NOT NULL,
        opponent_jid TEXT NOT NULL,
        last_played_at INTEGER NOT NULL,
        PRIMARY KEY(user_jid,opponent_jid)
      )`);
      const pairLimitColumns = new Set(db.all('PRAGMA table_info(suit_pair_limits)').map((column) => column.name));
      if (!pairLimitColumns.has('day_wib')) db.exec("ALTER TABLE suit_pair_limits ADD COLUMN day_wib TEXT NOT NULL DEFAULT ''");
      if (!pairLimitColumns.has('duel_count')) db.exec('ALTER TABLE suit_pair_limits ADD COLUMN duel_count INTEGER NOT NULL DEFAULT 0 CHECK (duel_count >= 0)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_suit_pair_limits_day ON suit_pair_limits(day_wib,duel_count)');
    },
  }]);
}
