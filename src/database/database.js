import { readFile, open, mkdir, rename, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import initSqlJs from 'sql.js';

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const WASM_DIR = join(MODULE_DIR, '../../node_modules/sql.js/dist');

export async function createDatabase(databasePath, logger) {
  const SQL = await initSqlJs({ locateFile: (file) => join(WASM_DIR, file) });
  await mkdir(dirname(databasePath), { recursive: true });

  let database;
  try {
    database = new SQL.Database(await readFile(databasePath));
    logger.info('SQLite database loaded', { path: databasePath });
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
    database = new SQL.Database();
    logger.info('SQLite database created', { path: databasePath });
  }

  database.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS users (
      jid TEXT PRIMARY KEY, number TEXT, push_name TEXT,
      is_bot INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      coins INTEGER NOT NULL DEFAULT 100,
      xp INTEGER NOT NULL DEFAULT 0,
      is_premium INTEGER NOT NULL DEFAULT 0,
      premium_until INTEGER,
      last_claim_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS groups (
      jid TEXT PRIMARY KEY, subject TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS settings (
      scope TEXT NOT NULL, scope_id TEXT NOT NULL, key TEXT NOT NULL,
      value TEXT, updated_at INTEGER NOT NULL,
      PRIMARY KEY (scope, scope_id, key)
    );
    CREATE TABLE IF NOT EXISTS command_stats (
      command TEXT PRIMARY KEY, usage_count INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS user_command_stats (
      user_jid TEXT NOT NULL, command TEXT NOT NULL,
      usage_count INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL,
      PRIMARY KEY (user_jid, command)
    );
    CREATE TABLE IF NOT EXISTS economy_transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_jid TEXT NOT NULL,
      type TEXT NOT NULL,
      amount INTEGER NOT NULL,
      balance_after INTEGER NOT NULL,
      reason TEXT,
      created_at INTEGER NOT NULL
    );
  `);

  const migrationStatement = database.prepare('PRAGMA table_info(users)');
  const columns = [];
  try {
    while (migrationStatement.step()) columns.push(migrationStatement.getAsObject().name);
  } finally {
    migrationStatement.free();
  }

  const migrations = [
    ['coins', 'ALTER TABLE users ADD COLUMN coins INTEGER NOT NULL DEFAULT 100'],
    ['xp', 'ALTER TABLE users ADD COLUMN xp INTEGER NOT NULL DEFAULT 0'],
    ['is_premium', 'ALTER TABLE users ADD COLUMN is_premium INTEGER NOT NULL DEFAULT 0'],
    ['premium_until', 'ALTER TABLE users ADD COLUMN premium_until INTEGER'],
    ['last_claim_at', 'ALTER TABLE users ADD COLUMN last_claim_at INTEGER NOT NULL DEFAULT 0'],
  ];

  let migrated = false;
  for (const [name, sql] of migrations) {
    if (!columns.includes(name)) {
      database.exec(sql);
      migrated = true;
    }
  }

  let dirty = true;
  let dirtyVersion = 1;
  let closed = false;
  let flushPromise = null;

  async function writeSnapshotPass() {
    const writeVersion = dirtyVersion;
    const exported = Buffer.from(database.export());
    const temporaryPath = databasePath + '.' + process.pid + '.' + randomUUID() + '.tmp';
    let fileHandle = null;

    try {
      fileHandle = await open(temporaryPath, 'wx');
      await fileHandle.writeFile(exported);
      await fileHandle.sync();
      await fileHandle.close();
      fileHandle = null;

      await rename(temporaryPath, databasePath);

      try {
        const directoryHandle = await open(dirname(databasePath), 'r');
        try {
          await directoryHandle.sync();
        } finally {
          await directoryHandle.close();
        }
      } catch (error) {
        if (!['EINVAL', 'ENOTSUP', 'EISDIR', 'EPERM'].includes(error?.code)) throw error;
        logger.debug('Database directory sync is unavailable on this filesystem.', {
          code: error?.code,
        });
      }

      if (dirtyVersion === writeVersion) dirty = false;
    } catch (error) {
      if (fileHandle) await fileHandle.close().catch(() => {});
      await rm(temporaryPath, { force: true }).catch(() => {});
      throw error;
    }
  }

  async function persist() {
    if (closed || !dirty) return;
    if (flushPromise) {
      await flushPromise;
      if (!closed && dirty) return persist();
      return;
    }

    const pending = (async () => {
      let passes = 0;
      do {
        await writeSnapshotPass();
        passes += 1;
      } while (!closed && dirty && passes < 3);
    })();

    const wrapped = pending.finally(() => {
      if (flushPromise === wrapped) flushPromise = null;
    });
    flushPromise = wrapped;
    return wrapped;
  }

  const flushTimer = setInterval(() => {
    persist().catch((error) => logger.error('Database auto-save failed', {
      error: error?.message ?? String(error),
    }));
  }, 10_000);
  flushTimer.unref?.();

  function markDirty() {
    dirty = true;
    dirtyVersion += 1;
  }

  function transaction(callback) {
    database.exec('BEGIN IMMEDIATE');
    try {
      const result = callback();
      database.exec('COMMIT');
      markDirty();
      return result;
    } catch (error) {
      try { database.exec('ROLLBACK'); } catch {}
      throw error;
    }
  }

  function exec(sql, params = []) {
    const statement = database.prepare(sql);
    try {
      statement.bind(params);
      while (statement.step()) statement.getAsObject();
    } finally {
      statement.free();
    }
    markDirty();
  }

  function get(sql, params = []) {
    const statement = database.prepare(sql);
    try {
      statement.bind(params);
      return statement.step() ? statement.getAsObject() : undefined;
    } finally {
      statement.free();
    }
  }

  function all(sql, params = []) {
    const statement = database.prepare(sql);
    const rows = [];
    try {
      statement.bind(params);
      while (statement.step()) rows.push(statement.getAsObject());
      return rows;
    } finally {
      statement.free();
    }
  }

  async function close() {
    if (closed) return;
    clearInterval(flushTimer);
    do {
      await persist();
    } while (dirty);
    database.close();
    closed = true;
  }

  if (migrated) logger.info('SQLite schema migrated.');

  return Object.freeze({
    exec,
    transaction,
    get,
    all,
    persist,
    close,
    markDirty,
    get path() { return databasePath; },
  });
}
