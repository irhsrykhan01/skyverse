import { rm } from 'node:fs/promises';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  makeCacheableSignalKeyStore,
} from '@whiskeysockets/baileys';
import { Boom } from '@hapi/boom';
import qrcode from 'qrcode-terminal';
import { formatSafeAuthPath, loadAuthState, resolveSafeAuthPath } from './auth.js';
import { createWhatsAppLogger } from './logger.js';
import { getReconnectDelay } from './retry.js';

export function normalizePairingNumber(value) {
  const digits = String(value ?? '').replace(/\D/g, '');
  return digits.length >= 8 ? digits : null;
}

function formatPairingCode(value) {
  const compact = String(value ?? '').replace(/\s+/g, '');
  return compact.match(/.{1,4}/g)?.join('-') ?? compact;
}

function getDisconnectStatus(error) {
  if (!error) return null;
  try {
    return new Boom(error).output?.statusCode ?? error?.statusCode ?? error?.status ?? null;
  } catch {
    return error?.statusCode ?? error?.status ?? null;
  }
}

export function isPairingModeRequested(config, creds) {
  return Boolean(config?.usePairingCode) && !Boolean(creds?.registered);
}

export function isPairingCodeEnabled(config, creds) {
  return isPairingModeRequested(config, creds)
    && Boolean(normalizePairingNumber(config?.pairingNumber));
}

function describeDisconnect(error, statusCode) {
  const name = typeof error?.name === 'string' ? error.name.slice(0, 48) : 'Error';
  const rawMessage = error?.output?.payload?.message ?? error?.message;
  const message = typeof rawMessage === 'string'
    ? rawMessage.replace(/\b\d{8,15}\b/g, '[nomor disamarkan]')
      .replace(/\b[A-Z0-9]{6,12}\b/gi, '[kode disamarkan]').slice(0, 160)
    : 'tidak tersedia';
  return 'name=' + name + ', status=' + (statusCode ?? 'unknown') + ', message=' + message;
}

export function createWhatsAppConnection({ config, logger, onSocket }) {
  let socket = null;
  let stopping = false;
  let reconnectTimer = null;
  let reconnectAttempt = 0;
  let connectPromise = null;
  const baileysLogger = createWhatsAppLogger(config.whatsappLogLevel);

  function isCurrentSocket(candidate) {
    return !stopping && socket === candidate;
  }

  async function resolveWhatsAppVersion() {
    try {
      const result = await fetchLatestWaWebVersion();
      if (Array.isArray(result?.version) && result.version.length === 3) {
        logger.info('Menggunakan versi WhatsApp Web live: ' + result.version.join('.'));
        return result.version;
      }
    } catch (error) {
      logger.warn('Gagal mengambil versi WhatsApp Web live = ' + (error?.message ?? String(error)));
    }

    try {
      const result = await fetchLatestBaileysVersion();
      if (Array.isArray(result?.version) && result.version.length === 3) {
        logger.warn('Fallback ke versi Baileys: ' + result.version.join('.'));
        return result.version;
      }
    } catch (error) {
      logger.warn('Gagal mengambil versi fallback Baileys = ' + (error?.message ?? String(error)));
    }

    logger.warn('Versi WhatsApp tidak berhasil diperbarui; Baileys akan menggunakan versi bawaannya.');
    return undefined;
  }

  async function handleQr(currentSocket, qr, pairingModeRequested, pairingState) {
    if (!isCurrentSocket(currentSocket)) return;

    // Pairing mode must never print or fall back to a QR code.
    if (pairingModeRequested) {
      if (pairingState.requested) return;
      pairingState.requested = true;
      const phoneNumber = normalizePairingNumber(config.pairingNumber);

      if (!phoneNumber) {
        logger.error('USE_PAIRING_CODE aktif, tetapi PAIRING_NUMBER kosong/tidak valid. QR tidak akan ditampilkan.');
        return;
      }

      logger.info('Meminta pairing code WhatsApp...');
      try {
        const code = await currentSocket.requestPairingCode(phoneNumber);
        if (!isCurrentSocket(currentSocket)) return;
        logger.info('Kode pairing WhatsApp: ' + formatPairingCode(code));
        logger.info('Masukkan kode tersebut dari WhatsApp → Perangkat tertaut → Tautkan perangkat → Tautkan dengan nomor telepon.');
      } catch (error) {
        if (!isCurrentSocket(currentSocket)) return;
        logger.error('Gagal meminta pairing code = ' + (error?.message ?? String(error)));
        logger.warn('Pairing Code gagal diminta. QR tetap dinonaktifkan; periksa diagnostik koneksi.');
      }
      return;
    }

    logger.info('Scan QR WhatsApp untuk menghubungkan perangkat.');
    qrcode.generate(qr, { small: true });
  }

  async function handleConnectionUpdate(currentSocket, update, pairingModeRequested, pairingState) {
    if (!isCurrentSocket(currentSocket)) return;

    const { connection, lastDisconnect, qr } = update ?? {};
    if (qr) await handleQr(currentSocket, qr, pairingModeRequested, pairingState);
    if (!isCurrentSocket(currentSocket)) return;

    if (connection === 'open') {
      reconnectAttempt = 0;
      logger.info('Terhubung, SkyVerse siap digunakan.');
      return;
    }

    if (connection !== 'close') return;

    const statusCode = getDisconnectStatus(lastDisconnect?.error);
    logger.warn('Detail penutupan koneksi WhatsApp: ' + describeDisconnect(lastDisconnect?.error, statusCode));
    const statusSuffix = statusCode ? ' (kode ' + statusCode + ')' : '';
    socket = null;

    const shouldResetSession = statusCode === DisconnectReason.loggedOut
      || (DisconnectReason.badSession !== undefined && statusCode === DisconnectReason.badSession);

    if (shouldResetSession) {
      logger.warn('Sesi WhatsApp tidak valid/logout. Menghapus sesi lama agar QR baru dapat dibuat...');
      try {
        const authPath = resolveSafeAuthPath(config.authPath);
        await rm(authPath, { recursive: true, force: true });
        if (stopping) return;
        const pairingCanResume = isPairingCodeEnabled(config, { registered: false });
        reconnectAttempt = 0;
        logger.info(pairingCanResume
          ? 'Sesi lama berhasil dibersihkan. Pairing Code akan dicoba kembali pada koneksi baru.'
          : 'Sesi lama berhasil dibersihkan. Koneksi baru akan menggunakan QR karena Pairing Code tidak aktif atau nomor tidak valid.');
        scheduleReconnect(statusCode);
      } catch (error) {
        logger.error('Gagal membersihkan sesi WhatsApp = ' + (error?.message ?? String(error)) + '. Hapus folder auth secara manual lalu restart.');
      }
      return;
    }

    logger.warn('Koneksi WhatsApp terputus' + statusSuffix + '.');
    scheduleReconnect(statusCode);
  }

  async function createSocket() {
    const authPath = resolveSafeAuthPath(config.authPath);
    const { state, saveCreds } = await loadAuthState(authPath);
    if (stopping) return null;

    const version = await resolveWhatsAppVersion();
    if (stopping) return null;

    const pairingNumberValid = Boolean(normalizePairingNumber(config.pairingNumber));
    const pairingModeRequested = isPairingModeRequested(config, state.creds);
    const pairingEnabled = isPairingCodeEnabled(config, state.creds);
    logger.info(
      'Diagnostik WhatsApp: USE_PAIRING_CODE=' + (config.usePairingCode ? 'true' : 'false')
      + ', PAIRING_NUMBER=' + (pairingNumberValid ? 'valid' : 'missing/invalid')
      + ', sessionRegistered=' + (state.creds.registered ? 'true' : 'false')
      + ', pairingActive=' + (pairingEnabled ? 'true' : 'false')
      + ', AUTH_PATH=' + formatSafeAuthPath(authPath)
    );
    const pairingState = { requested: false };
    const pollMessageStore = new Map();
    const getStoredMessage = async (key) => pollMessageStore.get(String(key?.remoteJid || '') + ':' + String(key?.id || ''));
    const cacheStoredMessage = (message) => {
      const key = message?.key;
      if (!key?.remoteJid || !key?.id || !message?.message) return false;
      const hasPoll = message.message.pollCreationMessage || message.message.pollCreationMessageV2 || message.message.pollCreationMessageV3;
      if (!hasPoll) return false;
      const cacheKey = String(key.remoteJid) + ':' + String(key.id);
      pollMessageStore.delete(cacheKey);
      pollMessageStore.set(cacheKey, message.message);
      while (pollMessageStore.size > 500) pollMessageStore.delete(pollMessageStore.keys().next().value);
      return true;
    };

    const currentSocket = makeWASocket({
      ...(version ? { version } : {}),
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, baileysLogger),
      },
      browser: Browsers.macOS('Google Chrome'),
      printQRInTerminal: false,
      logger: baileysLogger,
      markOnlineOnConnect: false,
      generateHighQualityLinkPreview: false,
      syncFullHistory: false,
      qrTimeout: 180_000,
      getMessage: getStoredMessage,
    });

    currentSocket.skyverseGetMessage = getStoredMessage;
    currentSocket.skyverseCacheMessage = cacheStoredMessage;
    socket = currentSocket;

    currentSocket.ev.on('creds.update', () => {
      if (!isCurrentSocket(currentSocket)) return;
      // Persist credentials without allowing an async listener rejection to escape.
      void Promise.resolve()
        .then(() => saveCreds())
        .catch((error) => {
          logger.error('Gagal menyimpan kredensial WhatsApp = ' + (error?.message ?? String(error)));
        });
    });

    currentSocket.ev.on('connection.update', (update) => {
      void handleConnectionUpdate(currentSocket, update, pairingEnabled, pairingState)
        .catch((error) => {
          if (isCurrentSocket(currentSocket)) {
            logger.error('Error memproses perubahan koneksi WhatsApp = ' + (error?.message ?? String(error)));
          }
        });
    });

    try {
      if (onSocket) await onSocket(currentSocket);
    } catch (error) {
      if (socket === currentSocket) socket = null;
      try { currentSocket.end(error); } catch {}
      throw error;
    }

    return currentSocket;
  }

  async function connect() {
    if (stopping || socket) return socket;
    if (connectPromise) return connectPromise;

    const pending = createSocket();
    connectPromise = pending;
    try {
      return await pending;
    } finally {
      if (connectPromise === pending) connectPromise = null;
    }
  }

  function scheduleReconnect(statusCode) {
    if (reconnectTimer || stopping) return;

    reconnectAttempt += 1;
    const delay = getReconnectDelay(reconnectAttempt);
    const statusSuffix = statusCode ? ' (kode ' + statusCode + ')' : '';

    logger.warn(
      'Koneksi WhatsApp akan dicoba ulang dalam ' + Math.ceil(delay / 1000)
      + ' detik' + statusSuffix + '.'
    );

    reconnectTimer = setTimeout(async () => {
      reconnectTimer = null;
      try {
        await connect();
      } catch (error) {
        logger.error('Error reconnect = ' + (error?.message ?? String(error)));
        scheduleReconnect();
      }
    }, delay);
  }

  async function start() {
    if (stopping) stopping = false;
    if (socket || reconnectTimer) return;

    try {
      await connect();
    } catch (error) {
      logger.error('Koneksi WhatsApp gagal saat startup = ' + (error?.message ?? String(error)));
      scheduleReconnect();
    }
  }

  async function stop() {
    stopping = true;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }

    const currentSocket = socket;
    socket = null;
    if (currentSocket) {
      try { currentSocket.end(undefined); }
      catch (error) { logger.debug('Socket close failed', { error: error?.message ?? String(error) }); }
    }

    const pending = connectPromise;
    if (pending) {
      try { await pending; } catch {}
    }
  }

  return Object.freeze({
    start,
    stop,
    get socket() { return socket; },
  });
}
