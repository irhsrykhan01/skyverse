import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabase } from '../database/database.js';

const directory = await mkdtemp(join(tmpdir(), 'skyverse-reliability-smoke-'));
const path = join(directory, 'primary.sqlite');
const logger = { info() {}, debug() {}, warn() {}, error() {} };
let primary;
let restored;
try {
  primary = await createDatabase(path, logger);
  primary.exec(
    'INSERT INTO groups (jid, subject, created_at, updated_at) VALUES (?, ?, ?, ?)',
    ['backup-smoke@g.us', 'Backup Smoke', Date.now(), Date.now()],
  );
  await primary.persist();
  await primary.backup();
  const backupPath = primary.backupPath;
  const backupBytes = await readFile(backupPath);
  assert.ok(backupBytes.length > 100, 'SQLite backup snapshot is empty.');
  restored = await createDatabase(backupPath, logger);
  assert.equal(restored.get('SELECT subject FROM groups WHERE jid = ?', ['backup-smoke@g.us'])?.subject, 'Backup Smoke');
  await restored.close();
  restored = null;
  await primary.close();
  primary = null;
} finally {
  if (restored) await restored.close();
  if (primary) await primary.close();
  await rm(directory, { recursive: true, force: true });
}
console.log('Reliability smoke tests passed: atomic SQLite backup snapshot and readable recovery copy.');
