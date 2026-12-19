import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { acquireProcessLock } from '../utils/process-lock.js';

const directory = await mkdtemp(join(tmpdir(), 'skyverse-process-lock-'));
const lockPath = join(directory, 'data', 'skyverse.lock');
try {
  const release = await acquireProcessLock(lockPath, { pid: 12345, isAlive: () => true });
  await assert.rejects(
    acquireProcessLock(lockPath, { pid: 67890, isAlive: () => true }),
    /already running/i,
    'A second process must not acquire the same runtime lock.',
  );
  assert.equal(JSON.parse(await readFile(lockPath, 'utf8')).pid, 12345);
  assert.equal(await release(), true);
  assert.equal(await release(), false);

  const staleLock = JSON.stringify({ pid: 12345, startedAt: 'stale', token: 'stale-token' });
  await writeFile(lockPath, staleLock, { mode: 0o600 });
  const releaseAfterRecovery = await acquireProcessLock(lockPath, {
    pid: 67890,
    isAlive: () => false,
  });
  assert.equal(JSON.parse(await readFile(lockPath, 'utf8')).pid, 67890);
  assert.equal(await releaseAfterRecovery(), true);

  const releaseOwnershipSafe = await acquireProcessLock(lockPath, { pid: 12345, isAlive: () => true });
  await rm(lockPath, { force: true });
  await writeFile(lockPath, JSON.stringify({ pid: 99999, token: 'replacement' }));
  assert.equal(await releaseOwnershipSafe(), false, 'A process must never remove a lock it no longer owns.');
  assert.equal(JSON.parse(await readFile(lockPath, 'utf8')).token, 'replacement');
} finally {
  await rm(directory, { recursive: true, force: true });
}
console.log('Execution integrity smoke tests passed: single-instance lock, stale-lock recovery, idempotent release and lock ownership.');
