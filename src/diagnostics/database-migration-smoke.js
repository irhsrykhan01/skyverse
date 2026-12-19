import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createDatabase } from '../database/database.js';
import { runMigrations } from '../database/migrations.js';

const root = await mkdtemp(join(tmpdir(), 'skyverse-db-migrations-'));
const databasePath = join(root, 'migration.sqlite');
const logger = { info() {}, debug() {}, warn() {}, error() {} };
let database;

try {
  database = await createDatabase(databasePath, logger);

  database.exec('CREATE TABLE transaction_probe (value TEXT PRIMARY KEY)');
  assert.throws(() => database.transaction(() => {
    database.exec('INSERT INTO transaction_probe (value) VALUES (?)', ['rollback-me']);
    throw new Error('intentional rollback');
  }), /intentional rollback/);
  assert.equal(database.get('SELECT COUNT(*) AS count FROM transaction_probe').count, 0,
    'A failed transaction must roll back every write.');

  assert.throws(() => database.transaction(async () => {
    database.exec('INSERT INTO transaction_probe (value) VALUES (?)', ['async-write']);
  }), /synchronous/);
  assert.equal(database.get('SELECT COUNT(*) AS count FROM transaction_probe').count, 0,
    'An asynchronous callback must not be accepted as a completed transaction.');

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

  console.log('Database transaction/migration smoke passed: rollback atomicity, async callback rejection, failed DDL rollback, migration idempotency, and duplicate-ID validation.');
} finally {
  if (database) await database.close().catch(() => {});
  await rm(root, { recursive: true, force: true });
}
