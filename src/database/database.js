import { readFile, open, mkdir, rename, rm } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import initSqlJs from 'sql.js';
import { performance } from 'node:perf_hooks';
import { AsyncLocalStorage } from 'node:async_hooks';

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const WASM_DIR = join(MODULE_DIR, '../../node_modules/sql.js/dist');
const BACKUP_INTERVAL_MS = 60 * 60 * 1000;
const SLOW_SYNC_OPERATION_MS = 100;

function getSqlDiagnostic(sql) {
  const normalizedSql = String(sql).replace(/\s+/g, ' ').trim();
  const safeSqlPreview = normalizedSql
    .replace(/'(?:''|[^'])*'/g, "'?'")
    .replace(/\b\d+(?:\.\d+)?\b/g, '?')
    .slice(0, 180);
  const stackLine = new Error().stack?.split('\n')
    .slice(2)
    .find((line) => !line.includes('database.js'));

  return {
    sqlFingerprint: createHash('sha256').update(normalizedSql).digest('hex').slice(0, 16),
    sqlPreview: safeSqlPreview,
    caller: stackLine?.trim() ?? null,
  };
}

function inspectIntegrity(database) {
  const quickCheck = database.exec('PRAGMA integrity_check;').flatMap((result) => result.values ?? []).map((row) => String(row[0]));
  const foreignKeyViolations = database.exec('PRAGMA foreign_key_check;').flatMap((result) => result.values ?? []);
  const ok = quickCheck.length > 0 && quickCheck.every((entry) => entry === 'ok') && foreignKeyViolations.length === 0;
  return Object.freeze({ ok, quickCheck, foreignKeyViolations: foreignKeyViolations.length });
}

export async function createDatabase(databasePath, logger) {
  const SQL = await initSqlJs({ locateFile: (file) => join(WASM_DIR, file) });
  await mkdir(dirname(databasePath), { recursive: true });

  const backupPath = databasePath + '.backup';
  let database;
  let slowSyncOperationCount = 0;
  let lastSlowSyncOperation = null;
  let lastSnapshotExportMs = null;
  let lastSnapshotBytes = null;

  function recordSlowSyncOperation(operation, startedAt, details = {}) {
    const durationMs = Number((performance.now() - startedAt).toFixed(1));
    if (durationMs < SLOW_SYNC_OPERATION_MS) return durationMs;

    slowSyncOperationCount += 1;
    const diagnosticDetails = typeof details === 'function' ? details() : details;
    lastSlowSyncOperation = Object.freeze({
      operation,
      durationMs,
      thresholdMs: SLOW_SYNC_OPERATION_MS,
      occurredAt: Date.now(),
      ...diagnosticDetails,
    });
    try {
      logger.warn('SQLite synchronous operation delayed the Node.js event loop.', lastSlowSyncOperation);
    } catch {}
    return durationMs;
  }

  function runIntegrityCheck(candidate, reason) {
    const startedAt = performance.now();
    try {
      return inspectIntegrity(candidate);
    } finally {
      recordSlowSyncOperation('integrity-check', startedAt, { reason });
    }
  }

  function exportSnapshotBuffer(reason) {
    const startedAt = performance.now();
    let exported = null;
    try {
      exported = Buffer.from(database.export());
      return exported;
    } finally {
      const durationMs = Number((performance.now() - startedAt).toFixed(1));
      lastSnapshotExportMs = durationMs;
      lastSnapshotBytes = exported?.byteLength ?? null;
      recordSlowSyncOperation('database-export', startedAt, {
        reason,
        bytes: lastSnapshotBytes,
      });
    }
  }

  let primaryCandidate = null;
  let recoveredFromBackup = false;
  try {
    primaryCandidate = new SQL.Database(await readFile(databasePath));
    const integrity = runIntegrityCheck(primaryCandidate, 'startup-primary');
    if (!integrity.ok) throw new Error('Primary SQLite integrity check failed: ' + JSON.stringify(integrity));
    database = primaryCandidate;
    primaryCandidate = null;
    logger.info('SQLite database loaded', { path: databasePath });
  } catch (error) {
    primaryCandidate?.close();
    const primaryMissing = error?.code === 'ENOENT';
    let backupCandidate = null;
    try {
      backupCandidate = new SQL.Database(await readFile(backupPath));
      const integrity = runIntegrityCheck(backupCandidate, 'startup-backup');
      if (!integrity.ok) throw new Error('Backup SQLite integrity check failed: ' + JSON.stringify(integrity));
      if (primaryMissing) {
        logger.warn('Primary SQLite database is missing; recovered from the verified backup snapshot.', { backupPath });
      } else {
        const quarantinedPath = databasePath + '.corrupt-' + Date.now();
        await rename(databasePath, quarantinedPath);
        logger.warn('Primary SQLite database failed integrity validation; recovered from verified backup and preserved the damaged file.', {
          backupPath, quarantinedPath,
        });
      }
      database = backupCandidate;
      backupCandidate = null;
      recoveredFromBackup = true;
    } catch (backupError) {
      backupCandidate?.close();
      if (primaryMissing && backupError?.code === 'ENOENT') {
        database = new SQL.Database();
        logger.info('SQLite database created', { path: databasePath });
      } else if (primaryMissing) {
        throw new Error('Primary SQLite database is missing and its backup could not be verified.', { cause: backupError });
      } else {
        throw new AggregateError([error, backupError], 'Primary SQLite database and backup could not be verified.');
      }
    }
  }

  database.exec('PRAGMA foreign_keys = ON');
  let migrated = false;
  database.exec('BEGIN IMMEDIATE');
  try {
    database.exec(`
    CREATE TABLE IF NOT EXISTS users (
      jid TEXT PRIMARY KEY, number TEXT, push_name TEXT,
      is_bot INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      coins INTEGER NOT NULL DEFAULT 100,
      xp INTEGER NOT NULL DEFAULT 0,
      is_premium INTEGER NOT NULL DEFAULT 0,
      premium_until INTEGER,
      coin_unlimited INTEGER NOT NULL DEFAULT 0,
      last_claim_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS user_identity_mappings (
      lid TEXT PRIMARY KEY,
      pn_jid TEXT NOT NULL DEFAULT '',
      display_name TEXT,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_user_identity_mappings_pn ON user_identity_mappings (pn_jid);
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
    CREATE TABLE IF NOT EXISTS afk_inbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      afk_user_jid TEXT NOT NULL,
      session_started_at INTEGER NOT NULL,
      chat_id TEXT NOT NULL,
      sender_jid TEXT NOT NULL,
      sender_name TEXT NOT NULL,
      group_name TEXT NOT NULL,
      summary TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_afk_inbox_session
      ON afk_inbox (afk_user_jid, session_started_at, id);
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

  const identityColumnsStatement = database.prepare('PRAGMA table_info(user_identity_mappings)');
  const identityColumns = [];
  try {
    while (identityColumnsStatement.step()) identityColumns.push(identityColumnsStatement.getAsObject().name);
  } finally {
    identityColumnsStatement.free();
  }
  if (!identityColumns.includes('display_name')) {
    database.exec('ALTER TABLE user_identity_mappings ADD COLUMN display_name TEXT');
    migrated = true;
  }

  const migrations = [
    ['coins', 'ALTER TABLE users ADD COLUMN coins INTEGER NOT NULL DEFAULT 100'],
    ['xp', 'ALTER TABLE users ADD COLUMN xp INTEGER NOT NULL DEFAULT 0'],
    ['is_premium', 'ALTER TABLE users ADD COLUMN is_premium INTEGER NOT NULL DEFAULT 0'],
    ['premium_until', 'ALTER TABLE users ADD COLUMN premium_until INTEGER'],
    ['coin_unlimited', 'ALTER TABLE users ADD COLUMN coin_unlimited INTEGER NOT NULL DEFAULT 0'],
    ['last_claim_at', 'ALTER TABLE users ADD COLUMN last_claim_at INTEGER NOT NULL DEFAULT 0'],
  ];

  for (const [name, sql] of migrations) {
    if (!columns.includes(name)) {
      database.exec(sql);
      migrated = true;
    }
  }

    database.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        migration_id TEXT PRIMARY KEY,
        applied_at INTEGER NOT NULL
      )
    `);
    database.exec(
      "INSERT OR IGNORE INTO schema_migrations (migration_id, applied_at) VALUES ('core.schema.v1', ?)",
      [Date.now()],
    );
    database.exec(
      "INSERT OR IGNORE INTO schema_migrations (migration_id, applied_at) VALUES ('afk.inbox.v1', ?)",
      [Date.now()],
    );
    database.exec('COMMIT');
  } catch (error) {
    try { database.exec('ROLLBACK'); } catch {}
    database.close();
    throw error;
  }
  if (migrated) logger.info('SQLite core schema migrated.');

  let dirty = true;
  let dirtyVersion = 1;
  let closed = false;
  let closing = false;
  let closePromise = null;
  let flushPromise = null;

  async function writeSnapshotPass() {
    const writeVersion = dirtyVersion;
    const exported = exportSnapshotBuffer('auto-save');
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
      if (!closing && !closed && dirty) return persist();
      return;
    }

    const pending = (async () => {
      let passes = 0;
      do {
        await writeSnapshotPass();
        passes += 1;
      } while (!closed && !closing && dirty && passes < 3);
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

  let backupPromise = null;
  let lastBackupAt = 0;
  let transactionDepth = 0;
  const transactionScope = new AsyncLocalStorage();

  function assertTransactionScopeActive() {
    const scope = transactionScope.getStore();
    if (scope && !scope.active) {
      throw new Error('Database operation rejected: asynchronous work escaped a synchronous transaction callback.');
    }
  }

  function getStatementType(sql) {
    return typeof sql === 'string' ? (sql.trim().match(/^[a-z]+/i)?.[0]?.toUpperCase() ?? 'UNKNOWN') : 'UNKNOWN';
  }

  async function writeBackupSnapshot() {
    const integrity = runIntegrityCheck(database, 'backup');
    if (!integrity.ok) throw new Error('Refusing to write an invalid SQLite backup: ' + JSON.stringify(integrity));
    const exported = exportSnapshotBuffer('backup');
    const temporaryPath = backupPath + '.' + process.pid + '.' + randomUUID() + '.tmp';
    let fileHandle = null;
    try {
      fileHandle = await open(temporaryPath, 'wx');
      await fileHandle.writeFile(exported);
      await fileHandle.sync();
      await fileHandle.close();
      fileHandle = null;
      await rename(temporaryPath, backupPath);
      lastBackupAt = Date.now();
    } catch (error) {
      if (fileHandle) await fileHandle.close().catch(() => {});
      await rm(temporaryPath, { force: true }).catch(() => {});
      throw error;
    }
  }

  async function backup(force = false) {
    if (closed) return;
    if (!force && Date.now() - lastBackupAt < BACKUP_INTERVAL_MS) return;
    if (backupPromise) {
      await backupPromise;
      if (force && !closed) return backup(true);
      return;
    }
    const pending = writeBackupSnapshot();
    const wrapped = pending.finally(() => {
      if (backupPromise === wrapped) backupPromise = null;
    });
    backupPromise = wrapped;
    return wrapped;
  }

  const backupTimer = setInterval(() => {
    backup().catch((error) => logger.error('Database backup failed', { error: error?.message ?? String(error) }));
  }, BACKUP_INTERVAL_MS);
  backupTimer.unref?.();

  function markDirty() {
    dirty = true;
    dirtyVersion += 1;
  }

  function transaction(callback) {
    assertTransactionScopeActive();
    if (closed || closing) throw new Error('Database sedang ditutup atau sudah ditutup.');
    if (typeof callback !== 'function') throw new TypeError('Transaction callback harus berupa fungsi.');
    // Reject native async callbacks before invoking them. Throwing only after an
    // async callback returns a Promise is too late: its continuation can still
    // mutate the database after the SQL transaction has already rolled back.
    if (callback.constructor?.name === 'AsyncFunction') {
      throw new TypeError('Database transaction hanya menerima callback synchronous; async callback tidak boleh dijalankan.');
    }
    const startedAt = performance.now();
    transactionDepth += 1;
    let started = false;
    try {
      database.exec('BEGIN IMMEDIATE');
      started = true;
      const scope = { active: true };
      let result;
      try {
        result = transactionScope.run(scope, callback);
      } finally {
        // AsyncLocalStorage carries this scope into any Promise/timer spawned
        // by the callback. Mark it inactive before COMMIT/ROLLBACK so escaped
        // continuations cannot mutate SQLite outside the transaction.
        scope.active = false;
      }
      if (result && (typeof result === 'object' || typeof result === 'function')
        && typeof result.then === 'function') {
        Promise.resolve(result).catch(() => {});
        throw new TypeError('Database transaction hanya menerima callback synchronous; jangan gunakan async/await di dalam transaction.');
      }
      database.exec('COMMIT');
      started = false;
      markDirty();
      return result;
    } catch (error) {
      if (started) {
        try { database.exec('ROLLBACK'); } catch (rollbackError) {
          logger.error('Database transaction rollback failed', {
            error: rollbackError?.message ?? String(rollbackError),
          });
        }
      }
      throw error;
    } finally {
      transactionDepth = Math.max(0, transactionDepth - 1);
      recordSlowSyncOperation('transaction', startedAt, {
        callback: callback.name || 'anonymous',
      });
    }
  }

  function exec(sql, params = []) {
    assertTransactionScopeActive();
    if (closed || closing) throw new Error('Database sedang ditutup atau sudah ditutup.');
    const startedAt = performance.now();
    try {
      const statement = database.prepare(sql);
      try {
        statement.bind(params);
        while (statement.step()) {}
      } finally {
        statement.free();
      }
      markDirty();
    } finally {
      if (transactionDepth === 0) {
        recordSlowSyncOperation('sql-exec', startedAt, { statementType: getStatementType(sql) });
      }
    }
  }

  function get(sql, params = []) {
    assertTransactionScopeActive();
    const startedAt = performance.now();
    try {
      const statement = database.prepare(sql);
      try {
        statement.bind(params);
        return statement.step() ? statement.getAsObject() : undefined;
      } finally {
        statement.free();
      }
    } finally {
      if (transactionDepth === 0) {
        recordSlowSyncOperation('sql-get', startedAt, { statementType: getStatementType(sql) });
      }
    }
  }

  function all(sql, params = []) {
    assertTransactionScopeActive();
    const startedAt = performance.now();
    let rowCount = 0;
    try {
      const statement = database.prepare(sql);
      const rows = [];
      try {
        statement.bind(params);
        while (statement.step()) {
          rows.push(statement.getAsObject());
          rowCount += 1;
        }
        return rows;
      } finally {
        statement.free();
      }
    } finally {
      if (transactionDepth === 0) {
        recordSlowSyncOperation('sql-all', startedAt, () => ({
          statementType: getStatementType(sql),
          rowCount,
          ...getSqlDiagnostic(sql),
        }));
      }
    }
  }

  async function close() {
    if (closed) return;
    if (closePromise) return closePromise;

    closing = true;
    clearInterval(flushTimer);
    clearInterval(backupTimer);

    const pending = (async () => {
      for (let pass = 0; dirty && pass < 3; pass += 1) {
        await persist();
      }
      if (dirty) {
        throw new Error('Database close dihentikan karena snapshot masih dirty setelah 3 percobaan flush.');
      }
      try { await backup(true); }
      catch (error) {
        logger.error('Database final backup failed', { error: error?.message ?? String(error) });
      }
      database.close();
      closed = true;
    })();

    let wrapped;
    wrapped = pending.finally(() => {
      if (closePromise === wrapped) closePromise = null;
    });
    closePromise = wrapped;
    return wrapped;
  }

  if (migrated) logger.info('SQLite schema migrated.');
  try { await backup(true); }
  catch (error) { logger.warn('Initial SQLite backup failed; primary database remains active.', { error: error?.message ?? String(error) }); }

  function getStatus(now = Date.now()) {
    const timestamp = Number.isFinite(Number(now)) ? Number(now) : Date.now();
    return Object.freeze({
      dirty,
      flushInProgress: Boolean(flushPromise),
      backupInProgress: Boolean(backupPromise),
      lastBackupAt: lastBackupAt || null,
      backupAgeMs: lastBackupAt ? Math.max(0, timestamp - lastBackupAt) : null,
      recoveredFromBackup,
      closed,
      autoSaveIntervalMs: 10_000,
      backupIntervalMs: BACKUP_INTERVAL_MS,
      slowSyncOperationCount,
      lastSlowSyncOperation,
      lastSnapshotExportMs,
      lastSnapshotBytes,
    });
  }

  return Object.freeze({
    exec,
    transaction,
    get,
    all,
    persist,
    backup,
    exportSnapshot: () => exportSnapshotBuffer('manual'),
    getStatus,
    integrityCheck: () => inspectIntegrity(database),
    close,
    markDirty,
    get path() { return databasePath; },
    get backupPath() { return backupPath; },
  });
}
