import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabase } from '../database/database.js';
import { createRepositories } from '../database/repositories.js';

const directory = await mkdtemp(join(tmpdir(), 'skyverse-reliability-smoke-'));
const path = join(directory, 'primary.sqlite');
const logger = { info() {}, debug() {}, warn() {}, error() {} };
let primary;
let restored;
try {
  primary = await createDatabase(path, logger);
  const initialDatabaseStatus = primary.getStatus();
  assert.equal(initialDatabaseStatus.closed, false, 'New database must report itself as open.');
  assert.equal(typeof initialDatabaseStatus.dirty, 'boolean', 'Database status must expose its dirty flag.');
  assert.equal(initialDatabaseStatus.backupInProgress, false, 'Backup must not remain marked active after initialization.');
  assert.ok(initialDatabaseStatus.lastBackupAt > 0, 'Initialization must create a verified first backup snapshot.');
  const repositoryWrites = { count: 0 };
  const repositories = createRepositories({
    exec: (...args) => { repositoryWrites.count += 1; return primary.exec(...args); },
    get: (...args) => primary.get(...args),
    all: (...args) => primary.all(...args),
  });
  const userJid = '628123456789@s.whatsapp.net';
  const firstUser = repositories.users.upsert({ jid: userJid, phoneJid: userJid, pushName: 'Smoke User' });
  assert.equal(firstUser.created, true, 'A new user must be inserted.');
  repositoryWrites.count = 0;
  const unchangedUser = repositories.users.upsert({ jid: userJid, phoneJid: userJid, pushName: 'Smoke User' });
  assert.equal(repositoryWrites.count, 0, 'Unchanged user data must not cause a SQLite write.');
  assert.equal(unchangedUser.user.updated_at, firstUser.user.updated_at, 'No-op user upsert must preserve updated_at.');
  repositoryWrites.count = 0;
  const changedUser = repositories.users.upsert({ jid: userJid, phoneJid: userJid, pushName: 'Updated Smoke User' });
  assert.equal(repositoryWrites.count, 1, 'Changed user data must be persisted exactly once.');
  assert.equal(changedUser.user.push_name, 'Updated Smoke User', 'Changed user data must be returned immediately.');
  const groupJid = '120363000000000000@g.us';
  repositoryWrites.count = 0;
  repositories.groups.upsert({ jid: groupJid, subject: 'SkyVerse Smoke' });
  assert.equal(repositoryWrites.count, 1, 'A new group must be inserted.');
  repositoryWrites.count = 0;
  repositories.groups.upsert({ jid: groupJid });
  assert.equal(repositoryWrites.count, 0, 'An unchanged group must not cause a SQLite write.');
  assert.equal(primary.get('SELECT subject FROM groups WHERE jid = ?', [groupJid])?.subject, 'SkyVerse Smoke', 'A subject-less group upsert must not erase the saved subject.');

  primary.exec(
    'INSERT INTO groups (jid, subject, created_at, updated_at) VALUES (?, ?, ?, ?)',
    ['backup-smoke@g.us', 'Backup Smoke', Date.now(), Date.now()],
  );
  await primary.persist();
  assert.equal(primary.getStatus().dirty, false, 'Successful snapshot flush must clear the dirty flag.');
  assert.equal(primary.getStatus().flushInProgress, false, 'Completed snapshot flush must clear the active flush indicator.');
  await primary.backup(true);
  assert.ok(primary.getStatus().backupAgeMs >= 0, 'Database status must report backup age.');
  assert.equal(primary.getStatus().backupInProgress, false, 'Completed backup must clear the active backup indicator.');
  const backupPath = primary.backupPath;
  const backupBytes = await readFile(backupPath);
  assert.ok(backupBytes.length > 100, 'SQLite backup snapshot is empty.');
  await primary.close();
  assert.equal(primary.getStatus().closed, true, 'Closed database must expose its closed state.');
  primary = null;

  await writeFile(path, Buffer.from('intentionally-corrupted-sqlite-file'));
  restored = await createDatabase(path, logger);
  assert.equal(restored.get('SELECT subject FROM groups WHERE jid = ?', ['backup-smoke@g.us'])?.subject, 'Backup Smoke');
  const directoryEntries = await readdir(directory);
  assert.ok(directoryEntries.some((name) => name.startsWith('primary.sqlite.corrupt-')), 'Damaged primary database was not preserved before recovery.');
  await restored.close();
  restored = null;
} finally {
  if (restored) await restored.close();
  if (primary) await primary.close();
  await rm(directory, { recursive: true, force: true });
}
console.log('Reliability smoke tests passed: atomic SQLite backup snapshot and readable recovery copy.');
