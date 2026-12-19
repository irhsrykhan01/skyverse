import { open, readFile, unlink, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

function isProcessAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

export async function acquireProcessLock(lockPath, {
  pid = process.pid,
  startedAt = new Date().toISOString(),
  isAlive = isProcessAlive,
} = {}) {
  if (typeof lockPath !== 'string' || !lockPath.trim()) {
    throw new TypeError('A non-empty process lock path is required.');
  }
  await mkdir(dirname(lockPath), { recursive: true });
  const token = randomUUID();
  const payload = JSON.stringify({ pid, startedAt, token });

  for (let attempt = 0; attempt < 2; attempt += 1) {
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
      let current;
      try {
        current = JSON.parse(await readFile(lockPath, 'utf8'));
      } catch (readError) {
        throw new Error('SkyVerse process lock exists but is unreadable. Inspect and remove the stale lock file only after confirming no SkyVerse process is running.', { cause: readError });
      }
      if (isAlive(Number(current?.pid))) {
        throw new Error('Another SkyVerse process is already running (PID ' + Number(current.pid) + '). Refusing to start a second WhatsApp client.');
      }
      await unlink(lockPath);
    }
  }
  throw new Error('Unable to acquire the SkyVerse process lock.');
}
