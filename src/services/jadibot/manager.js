import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createWhatsAppConnection, normalizePairingNumber } from '../../platform/whatsapp/connection.js';
import { loadAuthState, resolveSafeAuthPath } from '../../platform/whatsapp/auth.js';

const PAIRING_TIMEOUT_MS = 45_000;

export function normalizeJadibotNumber(value) {
  return normalizePairingNumber(value);
}

function pathsOverlap(left, right) {
  const leftToRight = relative(left, right);
  const rightToLeft = relative(right, left);
  const isInside = (value) => value === '' || (value !== '..' && !value.startsWith('..' + sep) && !isAbsolute(value));
  return isInside(leftToRight) || isInside(rightToLeft);
}

export function resolveJadibotAuthPath(number, mainAuthPath, cwd = process.cwd()) {
  const normalized = normalizeJadibotNumber(number);
  if (!normalized) throw new Error('Nomor WhatsApp tidak valid.');
  const jadibotRoot = resolve(cwd, 'sessions', 'jadibot');
  const childPath = resolveSafeAuthPath('./sessions/jadibot/' + normalized, cwd);
  const primaryPath = resolveSafeAuthPath(mainAuthPath, cwd);
  if (pathsOverlap(jadibotRoot, primaryPath) || pathsOverlap(childPath, primaryPath)) {
    throw new Error('Direktori JadiBot bertabrakan dengan session utama. Tidak ada perubahan yang dilakukan.');
  }
  return childPath;
}

function formatPairingCode(value) {
  const compact = String(value ?? '').replace(/\s+/g, '');
  return compact.match(/.{1,4}/g)?.join('-') ?? compact;
}

export function createJadibotManager({
  config,
  logger,
  createChildEngine,
  connectionFactory = createWhatsAppConnection,
}) {
  const root = resolve(process.cwd(), 'sessions', 'jadibot');
  const manifestPath = resolve(root, 'instances.json');
  const entries = new Map();
  const sessions = new Map();
  const pendingAdds = new Map();
  const pendingAddRejectors = new Map();
  const observedPrimarySockets = new WeakSet();
  let manifestQueue = Promise.resolve();
  let primarySocket = null;
  let removingAll = false;
  let restorePromise = null;
  let stopped = false;
  let stopPromise = null;

  function authPathFor(number) {
    return resolveJadibotAuthPath(number, config.authPath);
  }

  function withManifestLock(operation) {
    const pending = manifestQueue.then(operation, operation);
    manifestQueue = pending.catch(() => {});
    return pending;
  }

  async function stopSessionRuntime(session) {
    try {
      await session?.childEngine?.stop?.({ drainMedia: false });
    } finally {
      await session?.connection?.stop?.();
    }
  }

  async function persistManifest() {
    await mkdir(root, { recursive: true });
    const temporaryPath = manifestPath + '.' + process.pid + '.' + randomUUID() + '.tmp';
    try {
      await writeFile(temporaryPath, JSON.stringify({
        version: 1,
        sessions: [...entries.values()].sort((a, b) => a.number.localeCompare(b.number)),
      }, null, 2), { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      await rename(temporaryPath, manifestPath);
    } catch (error) {
      await rm(temporaryPath, { force: true }).catch(() => {});
      throw error;
    }
  }

  async function readManifest() {
    return withManifestLock(async () => {
    let raw;
    try {
      raw = await readFile(manifestPath, 'utf8');
    } catch (error) {
      if (error?.code === 'ENOENT') return;
      throw error;
    }
    const parsed = JSON.parse(raw);
    if (parsed?.version !== 1 || !Array.isArray(parsed.sessions)) {
      throw new Error('Manifest JadiBot tidak valid; file dipertahankan untuk pemeriksaan manual.');
    }
    const next = new Map();
    for (const item of parsed.sessions) {
      const number = normalizeJadibotNumber(item?.number);
      if (!number || next.has(number)) continue;
      authPathFor(number);
      next.set(number, { number, createdAt: Number(item.createdAt) || Date.now() });
    }
    entries.clear();
    for (const [number, entry] of next) entries.set(number, entry);
    });
  }

  async function startSession(number, { pairing = false, ownerJid = null, onPairingCode = null, onPairingError = null } = {}) {
    if (stopped) throw new Error('JadiBot manager sedang dihentikan.');
    if (sessions.has(number)) return sessions.get(number);

    const authPath = authPathFor(number);
    const childEngine = createChildEngine(number);
    const childConfig = Object.freeze({
      ...config,
      authPath,
      usePairingCode: pairing,
      pairingNumber: pairing ? number : '',
    });

    const connectionState = { value: 'connecting' };
    const connection = connectionFactory({
      config: childConfig,
      logger,
      onSocket: async (socket) => {
        socket.ev?.on('connection.update', ({ connection: nextState } = {}) => {
          if (nextState === 'open') connectionState.value = 'connected';
          else if (nextState === 'close') connectionState.value = 'disconnected';
          else if (nextState === 'connecting') connectionState.value = 'connecting';
        });
        await childEngine.attach(socket);
      },
      onPairingCode: async (code) => {
        if (!pairing || !ownerJid || !primarySocket) {
          throw new Error('Session utama belum siap untuk mengirim pairing code secara privat.');
        }
        const formatted = formatPairingCode(code);
        await primarySocket.sendMessage(ownerJid, {
          text: '🔐 *SKYVERSE JADIBOT — PAIRING CODE*\n\nNomor: +' + number
            + '\nKode: *' + formatted + '*\n\nMasukkan kode ini pada WhatsApp akun tersebut melalui Perangkat tertaut → Tautkan perangkat → Tautkan dengan nomor telepon.\n\nKode hanya berlaku sementara. Jangan bagikan kepada orang lain.',
        });
        onPairingCode?.(formatted);
      },
      onPairingError: (error) => onPairingError?.(error),
    });

    const session = { number, authPath, connection, childEngine, pairing, connectionState };
    sessions.set(number, session);
    try {
      await connection.start();
      return session;
    } catch (error) {
      sessions.delete(number);
      await connection.stop().catch(() => {});
      throw error;
    }
  }

  async function restoreRegisteredSessions() {
    if (stopped || restorePromise) return restorePromise;
    const pending = (async () => {
      try {
        await readManifest();
      } catch (error) {
        logger.error('JadiBot manifest tidak dapat dibaca; session utama tetap berjalan.', {
          error: error?.message ?? String(error),
        });
        return;
      }
      const registeredEntries = await withManifestLock(() => [...entries.values()]);
      for (const entry of registeredEntries) {
        if (stopped || sessions.has(entry.number)) continue;
        try {
          const authPath = authPathFor(entry.number);
          const { state } = await loadAuthState(authPath);
          if (!state?.creds?.registered) {
            logger.info('JadiBot menunggu pairing ulang dari Owner.', { number: entry.number });
            continue;
          }
          await startSession(entry.number, { pairing: false });
          logger.info('JadiBot session dipulihkan.', { number: entry.number });
        } catch (error) {
          logger.error('Gagal memulihkan JadiBot session.', {
            number: entry.number,
            error: error?.message ?? String(error),
          });
        }
      }
    })();
    restorePromise = pending;
    try {
      await pending;
    } finally {
      if (restorePromise === pending) restorePromise = null;
    }
  }

  function setPrimarySocket(socket) {
    if (!socket || observedPrimarySockets.has(socket)) return;
    observedPrimarySockets.add(socket);
    primarySocket = socket;
    socket.ev.on('connection.update', ({ connection } = {}) => {
      if (connection === 'open') void restoreRegisteredSessions();
      if (connection === 'close' && primarySocket === socket) primarySocket = null;
    });
    if (socket.user?.id) void restoreRegisteredSessions();
  }

  async function add(numberValue, ownerJid) {
    const number = normalizeJadibotNumber(numberValue);
    if (!number) throw new Error('Format nomor tidak valid. Gunakan nomor internasional, contoh: 6281234567890.');
    if (!ownerJid || typeof ownerJid !== 'string' || !ownerJid.includes('@')) {
      throw new Error('Pairing code hanya dapat dikirim ke chat pribadi Owner.');
    }
    if (pendingAdds.has(number)) return pendingAdds.get(number);

    const task = (async () => {
      await restoreRegisteredSessions();
      if (stopped || removingAll) throw new Error('JadiBot manager sedang dihentikan atau menghapus semua session.');

      const existing = await withManifestLock(() => entries.get(number) ?? null);
      if (existing) {
        const authPath = authPathFor(number);
        const { state } = await loadAuthState(authPath);
        if (state?.creds?.registered) {
          if (!sessions.has(number)) await startSession(number, { pairing: false });
          return { ok: true, alreadyLinked: true, number };
        }
      }

      const authPath = authPathFor(number);
      const primaryNumber = normalizeJadibotNumber(primarySocket?.user?.pn ?? primarySocket?.user?.id);
      if (primaryNumber && primaryNumber === number) {
        throw new Error('Nomor tersebut adalah session utama SkyVerse. Nomor utama tidak boleh didaftarkan ulang sebagai JadiBot.');
      }

      let resolveCode;
      let rejectCode;
      const codePromise = new Promise((resolvePromise, rejectPromise) => {
        resolveCode = resolvePromise;
        rejectCode = rejectPromise;
      });
      codePromise.catch(() => {});
      pendingAddRejectors.set(number, rejectCode);
      const timeout = setTimeout(() => rejectCode(new Error('Waktu tunggu pairing code habis. Coba jalankan .jadibot kembali.')), PAIRING_TIMEOUT_MS);
      timeout.unref?.();

      try {
        await withManifestLock(async () => {
          if (!entries.has(number)) {
            entries.set(number, { number, createdAt: Date.now() });
            await persistManifest();
          }
        });
        const existingSession = sessions.get(number);
        if (existingSession) {
          sessions.delete(number);
          await existingSession.connection.stop().catch(() => {});
          await rm(authPath, { recursive: true, force: true });
        }
        await startSession(number, {
          pairing: true,
          ownerJid,
          onPairingCode: resolveCode,
          onPairingError: rejectCode,
        });
        await codePromise;
        return { ok: true, alreadyLinked: false, number };
      } catch (error) {
        const session = sessions.get(number);
        if (session) {
          sessions.delete(number);
          await session.connection.stop().catch(() => {});
        }
        if (!stopped) {
          await withManifestLock(async () => {
            entries.delete(number);
            await persistManifest().catch((persistError) => {
              logger.error('Gagal memperbarui manifest setelah pairing gagal.', {
                error: persistError?.message ?? String(persistError),
              });
            });
          });
          await rm(authPath, { recursive: true, force: true }).catch((cleanupError) => {
            logger.warn('Folder autentikasi JadiBot gagal dibersihkan.', {
              error: cleanupError?.message ?? String(cleanupError),
            });
          });
        }
        throw error;
      } finally {
        clearTimeout(timeout);
        pendingAddRejectors.delete(number);
      }
    })();

    pendingAdds.set(number, task);
    try {
      return await task;
    } finally {
      if (pendingAdds.get(number) === task) pendingAdds.delete(number);
    }
  }

  async function remove(numberValue) {
    const number = normalizeJadibotNumber(numberValue);
    if (!number) throw new Error('Format nomor tidak valid. Gunakan nomor internasional, contoh: 6281234567890.');
    if (pendingAdds.has(number)) throw new Error('Pairing nomor ini masih berlangsung. Tunggu sampai proses selesai sebelum menghapus session.');
    const { entry, session } = await withManifestLock(async () => {
      const currentEntry = entries.get(number);
      const currentSession = sessions.get(number);
      if (!currentEntry && !currentSession) return { entry: null, session: null };
      entries.delete(number);
      try {
        await persistManifest();
      } catch (error) {
        if (currentEntry) entries.set(number, currentEntry);
        throw error;
      }
      return { entry: currentEntry, session: currentSession };
    });
    if (!entry && !session) return { ok: true, removed: false, number };

    if (session) {
      sessions.delete(number);
      try {
        await stopSessionRuntime(session);
      } catch (error) {
        logger.warn('Gagal menghentikan runtime JadiBot saat penghapusan.', {
          number, error: error?.message ?? String(error),
        });
      }
    }

    const authPath = authPathFor(number);
    await rm(authPath, { recursive: true, force: true });
    return { ok: true, removed: true, number };
  }

  async function removeAll() {
    if (removingAll) throw new Error('Penghapusan semua session JadiBot sedang berlangsung.');
    removingAll = true;
    try {
      if (pendingAdds.size) {
        throw new Error('Masih ada proses pairing JadiBot yang berlangsung. Tunggu sampai selesai sebelum menghapus semua session.');
      }

      const { previousEntries, previousSessions } = await withManifestLock(async () => {
        const currentEntries = [...entries.entries()];
        const currentSessions = [...sessions.entries()];
        if (!currentEntries.length && !currentSessions.length) {
          return { previousEntries: currentEntries, previousSessions: currentSessions };
        }
        entries.clear();
        try {
          await persistManifest();
        } catch (error) {
          for (const [number, entry] of currentEntries) entries.set(number, entry);
          throw error;
        }
        sessions.clear();
        return { previousEntries: currentEntries, previousSessions: currentSessions };
      });
      await Promise.allSettled(previousSessions.map(([, session]) => stopSessionRuntime(session)));

      const managedNumbers = new Set([
        ...previousEntries.map(([number]) => number),
        ...previousSessions.map(([number]) => number),
      ]);
      for (const number of managedNumbers) {
        await rm(authPathFor(number), { recursive: true, force: true });
      }

      const rootEntries = await readdir(root, { withFileTypes: true }).catch((error) => {
        if (error?.code === 'ENOENT') return [];
        throw error;
      });
      for (const item of rootEntries) {
        if (!item.isDirectory() || normalizeJadibotNumber(item.name) !== item.name) continue;
        await rm(authPathFor(item.name), { recursive: true, force: true });
      }
      return { ok: true, removed: managedNumbers.size };
    } finally {
      removingAll = false;
    }
  }

  async function stopAll() {
    if (stopPromise) return stopPromise;
    if (stopped) {
      await Promise.allSettled([...pendingAdds.values()]);
      if (restorePromise) await restorePromise.catch(() => {});
      return;
    }
    stopped = true;
    for (const rejectCode of pendingAddRejectors.values()) {
      rejectCode(new Error('JadiBot manager dihentikan sebelum pairing selesai.'));
    }
    const pending = (async () => {
      const current = [...sessions.values()];
      sessions.clear();
      await Promise.allSettled(current.map((session) => stopSessionRuntime(session)));
      if (restorePromise) await restorePromise.catch(() => {});
      await Promise.allSettled([...pendingAdds.values()]);
      primarySocket = null;
    })();
    let wrapped;
    wrapped = pending.finally(() => {
      if (stopPromise === wrapped) stopPromise = null;
    });
    stopPromise = wrapped;
    return wrapped;
  }

  return Object.freeze({
    add,
    remove,
    removeAll,
    setPrimarySocket,
    restoreRegisteredSessions,
    stopAll,
    async list() {
      await restoreRegisteredSessions();
      const result = [];
      const registeredEntries = await withManifestLock(() => [...entries.values()]);
      for (const entry of registeredEntries) {
        const authPath = authPathFor(entry.number);
        let registered = false;
        try {
          const { state } = await loadAuthState(authPath);
          registered = Boolean(state?.creds?.registered);
        } catch (error) {
          logger.warn('Gagal memeriksa status kredensial JadiBot.', {
            number: entry.number,
            error: error?.message ?? String(error),
          });
          continue;
        }
        if (!registered) continue;
        const session = sessions.get(entry.number);
        const connectionStatus = session?.connectionState?.value ?? 'disconnected';
        result.push(Object.freeze({
          number: entry.number,
          status: connectionStatus === 'connected' ? 'connected'
            : connectionStatus === 'connecting' ? 'connecting' : 'disconnected',
        }));
      }
      return result.sort((a, b) => a.number.localeCompare(b.number));
    },
    getStats: () => Object.freeze({
      configured: entries.size,
      active: sessions.size,
      pairing: pendingAdds.size,
    }),
  });
}
