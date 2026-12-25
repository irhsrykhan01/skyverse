import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createDatabase } from '../database/database.js';
import { runMigrations } from '../database/migrations.js';
import { migrateEconomySchema } from '../economy/schema.js';
import { migrateGameSchema } from '../games/schema.js';
import { migrateAttendanceSchema } from '../services/attendance.js';
import { migrateReminderSchema } from '../services/reminders.js';

const root = await mkdtemp(join(tmpdir(), 'skyverse-db-migrations-'));
const databasePath = join(root, 'migration.sqlite');
const logger = { info() {}, debug() {}, warn() {}, error() {} };
let database;

try {
  database = await createDatabase(databasePath, logger);
  assert.equal(database.get("SELECT COUNT(*) AS count FROM schema_migrations WHERE migration_id='core.schema.v1'").count, 1,
    'Parameterized sql.js Database.exec must register the core schema migration exactly once.');

  const diagnosticSnapshot = database.exportSnapshot();
  assert.ok(Buffer.isBuffer(diagnosticSnapshot), 'Database snapshot export must return a Buffer.');
  const initialDatabaseStatus = database.getStatus();
  assert.equal(initialDatabaseStatus.lastSnapshotBytes, diagnosticSnapshot.byteLength,
    'Database status must expose the last exported snapshot size.');
  assert.ok(Number.isFinite(initialDatabaseStatus.lastSnapshotExportMs),
    'Database status must expose snapshot export duration.');
  assert.equal(typeof initialDatabaseStatus.slowSyncOperationCount, 'number',
    'Database status must expose the slow synchronous operation counter.');

  database.exec('CREATE TABLE transaction_probe (value TEXT PRIMARY KEY)');
  assert.throws(() => database.transaction(() => {
    database.exec('INSERT INTO transaction_probe (value) VALUES (?)', ['rollback-me']);
    throw new Error('intentional rollback');
  }), /intentional rollback/);
  assert.equal(database.get('SELECT COUNT(*) AS count FROM transaction_probe').count, 0,
    'A failed transaction must roll back every write.');

  let asyncCallbackInvoked = false;
  assert.throws(() => database.transaction(async () => {
    asyncCallbackInvoked = true;
    await Promise.resolve();
    database.exec('INSERT INTO transaction_probe (value) VALUES (?)', ['async-write']);
  }), /synchronous/);
  await Promise.resolve();
  assert.equal(asyncCallbackInvoked, false,
    'Native async transaction callbacks must be rejected before their body can schedule out-of-transaction writes.');
  assert.equal(database.get('SELECT COUNT(*) AS count FROM transaction_probe').count, 0,
    'An asynchronous callback must not be accepted as a completed transaction.');

  let escapedContinuationStarted = false;
  assert.throws(() => database.transaction(() => {
    escapedContinuationStarted = true;
    return Promise.resolve().then(() => {
      database.exec('INSERT INTO transaction_probe (value) VALUES (?)', ['escaped-async-write']);
    });
  }), /synchronous/);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(escapedContinuationStarted, true,
    'A Promise-returning synchronous wrapper should be invoked and then rejected as an invalid transaction callback.');
  assert.equal(database.get('SELECT COUNT(*) AS count FROM transaction_probe').count, 0,
    'AsyncLocalStorage transaction scope must prevent escaped Promise continuations from writing after rollback.');

  const failingMigration = [{
    id: 'diagnostics.atomic-failure.v1',
    up(db) {
      db.exec('CREATE TABLE migration_partial_probe (value TEXT)');
      throw new Error('intentional migration failure');
    },
  }];
  assert.throws(() => runMigrations(database, failingMigration), /intentional migration failure/);
  assert.equal(database.get("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name='migration_partial_probe'").count, 0,
    'Failed migration must roll back its partial DDL.');
  assert.equal(database.get('SELECT COUNT(*) AS count FROM schema_migrations WHERE migration_id = ?', ['diagnostics.atomic-failure.v1']).count, 0,
    'Failed migration must not be marked as applied.');

  const successfulMigration = [{
    id: 'diagnostics.atomic-failure.v1',
    up(db) {
      db.exec('CREATE TABLE migration_partial_probe (value TEXT)');
      db.exec("INSERT INTO migration_partial_probe (value) VALUES ('applied')");
    },
  }];
  runMigrations(database, successfulMigration);
  runMigrations(database, successfulMigration);
  assert.equal(database.get('SELECT COUNT(*) AS count FROM migration_partial_probe').count, 1,
    'A migration rerun must not execute an already-applied migration.');
  assert.equal(database.get('SELECT COUNT(*) AS count FROM schema_migrations WHERE migration_id = ?', ['diagnostics.atomic-failure.v1']).count, 1,
    'A migration must be recorded exactly once.');

  const duplicateIds = [
    { id: 'diagnostics.duplicate.v1', up() {} },
    { id: 'diagnostics.duplicate.v1', up() {} },
  ];
  assert.throws(() => runMigrations(database, duplicateIds), /Duplicate migration ID/);

  const schemaMigrations = [migrateEconomySchema, migrateGameSchema, migrateAttendanceSchema, migrateReminderSchema];
  for (const migrate of schemaMigrations) migrate(database);
  for (const migrate of schemaMigrations) migrate(database);
  const appliedSchemaIds = database.all('SELECT migration_id FROM schema_migrations').map((row) => row.migration_id);
  for (const expectedId of ['economy.schema.v1', 'games.schema.v1', 'attendance.schema.v1', 'reminders.schema.v1']) {
    assert.equal(appliedSchemaIds.filter((migrationId) => migrationId === expectedId).length, 1,
      'Feature schema migration must be registered exactly once: ' + expectedId);
  }
  assert.equal(database.integrityCheck().ok, true, 'Schema migrations must preserve SQLite integrity.');

  const firstClose = database.close();
  const concurrentClose = database.close();
  await Promise.all([firstClose, concurrentClose]);
  assert.equal(database.getStatus().closed, true, 'Concurrent close calls must await the same completed cleanup.');
  assert.throws(() => database.exec('INSERT INTO transaction_probe (value) VALUES (?)', ['after-close']), /ditutup/,
    'Writes must be rejected after shutdown begins.');

  console.log('Database transaction/migration smoke passed: rollback atomicity, async callback rejection, failed DDL rollback, idempotency, parameterized core migration, and concurrent close.');
} finally {
  if (database) await database.close().catch(() => {});
  await rm(root, { recursive: true, force: true });
}
