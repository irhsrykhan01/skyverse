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
  }]);
}
