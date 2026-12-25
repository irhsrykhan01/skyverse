import { open, readFile, unlink, mkdir, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const CORRUPT_LOCK_RETRY_MS = 60;
const CORRUPT_LOCK_STALE_AFTER_MS = 30_000;

function isProcessAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

async function readLockFile(lockPath) {
  const [content, metadata] = await Promise.all([
    readFile(lockPath, 'utf8'),
    stat(lockPath),
  ]);
  return { content, metadata };
}

export async function acquireProcessLock(lockPath, {
  pid = process.pid,
  startedAt = new Date().toISOString(),
  isAlive = isProcessAlive,
} = {}) {
  if (typeof lockPath !== 'string' || !lockPath.trim()) {
    throw new TypeError('A non-empty process lock path is required.');
  }
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    throw new TypeError('A valid process ID is required for the process lock.');
  }

  await mkdir(dirname(lockPath), { recursive: true });
  const token = randomUUID();
  const payload = JSON.stringify({ pid, startedAt, token });

  for (let attempt = 0; attempt < 3; attempt += 1) {
    let handle;
    try {
      handle = await open(lockPath, 'wx', 0o600);
      await handle.writeFile(payload, 'utf8');
      await handle.sync();
      await handle.close();
      handle = null;

      let released = false;
      return async function releaseProcessLock() {
        if (released) return false;
        released = true;
        try {
          const current = JSON.parse(await readFile(lockPath, 'utf8'));
          if (current?.token !== token) return false;
          await unlink(lockPath);
          return true;
        } catch (error) {
          if (error?.code === 'ENOENT') return false;
          throw error;
        }
      };
    } catch (error) {
      await handle?.close().catch(() => {});
      if (error?.code !== 'EEXIST') throw error;

      let snapshot;
      try {
        snapshot = await readLockFile(lockPath);
      } catch (readError) {
        if (readError?.code === 'ENOENT') continue;
        throw new Error('SkyVerse process lock exists but cannot be inspected. Refusing to remove a lock whose owner cannot be verified.', { cause: readError });
      }

      let current;
      try {
        current = JSON.parse(snapshot.content);
      } catch {
        current = null;
      }

      const currentPid = Number(current?.pid);
      if (current && Number.isSafeInteger(currentPid) && currentPid > 0) {
        // PID 1 is common inside containers. A lock carrying our own PID is
        // not treated as a competing process; other live PIDs remain protected.
        if (currentPid !== pid && isAlive(currentPid)) {
          throw new Error('Another SkyVerse process is already running (PID ' + currentPid + '). Refusing to start a second WhatsApp client.');
        }
      } else {
        // open('wx') makes the lock visible before its JSON payload is written.
        // Give that writer time to finish before classifying the file as corrupt.
        await delay(CORRUPT_LOCK_RETRY_MS);
        let retrySnapshot;
        try {
          retrySnapshot = await readLockFile(lockPath);
        } catch (readError) {
          if (readError?.code === 'ENOENT') continue;
          throw new Error('SkyVerse process lock disappeared or became unreadable while being inspected.', { cause: readError });
        }

        try {
          current = JSON.parse(retrySnapshot.content);
        } catch {
          current = null;
        }

        if (!current) {
          const unchanged = retrySnapshot.content === snapshot.content
            && retrySnapshot.metadata.ino === snapshot.metadata.ino
            && retrySnapshot.metadata.mtimeMs === snapshot.metadata.mtimeMs;
          const oldEnough = Date.now() - retrySnapshot.metadata.mtimeMs >= CORRUPT_LOCK_STALE_AFTER_MS;
          if (!unchanged) continue;
          if (!oldEnough) {
            throw new Error('SkyVerse process lock is empty or incomplete and too recent to classify as stale. Wait for the lock writer to finish, then retry startup.');
          }
          try {
            await unlink(lockPath);
          } catch (unlinkError) {
            if (unlinkError?.code === 'ENOENT') continue;
            throw unlinkError;
          }
          continue;
        }
      }

      const verifiedPid = Number(current?.pid);
      if (!Number.isSafeInteger(verifiedPid) || verifiedPid <= 0) {
        throw new Error('SkyVerse process lock contains invalid ownership data. Refusing to remove it automatically.');
      }
      if (verifiedPid !== pid && isAlive(verifiedPid)) {
        throw new Error('Another SkyVerse process is already running (PID ' + verifiedPid + '). Refusing to start a second WhatsApp client.');
      }

      // Remove only the exact stale file version that was inspected.
      const latest = await readLockFile(lockPath).catch((readError) => {
        if (readError?.code === 'ENOENT') return null;
        throw readError;
      });
      if (!latest) continue;
      if (latest.content !== retryContent(current, snapshot.content) && latest.content !== snapshot.content) {
        let latestLock;
        try { latestLock = JSON.parse(latest.content); } catch { latestLock = null; }
        if (latestLock?.token !== current?.token) continue;
      }
      await unlink(lockPath).catch((unlinkError) => {
        if (unlinkError?.code !== 'ENOENT') throw unlinkError;
      });
    }
  }

  throw new Error('Unable to acquire the SkyVerse process lock.');
}

function retryContent(current, originalContent) {
  return current ? JSON.stringify(current) : originalContent;
}
