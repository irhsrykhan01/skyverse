import { rm } from 'node:fs/promises';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
} from '@whiskeysockets/baileys';
import { Boom } from '@hapi/boom';
import qrcode from 'qrcode-terminal';
import { formatSafeAuthPath, loadAuthState, resolveSafeAuthPath } from './auth.js';
import { createWhatsAppLogger } from './logger.js';
import { getReconnectDelay } from './retry.js';
import { createRecentMessageCache } from './message-cache.js';

export const WHATSAPP_KEEP_ALIVE_INTERVAL_MS = 30_000;
// Baileys 7.2.3 closes the transport when a keep-alive ping is unanswered
// for keepAliveIntervalMs + 5 seconds. This is diagnostic, not a SocketConfig option.
export const WHATSAPP_KEEP_ALIVE_TIMEOUT_MS = WHATSAPP_KEEP_ALIVE_INTERVAL_MS + 5_000;
const BAILEYS_VERSION_FETCH_TIMEOUT_MS = 8_000;
const BAILEYS_VERSION_RETRY_COOLDOWN_MS = 60_000;

export function normalizePairingNumber(value) {
  const rawDigits = String(value ?? '').replace(/\D/g, '');
  const digits = rawDigits.startsWith('0') ? '62' + rawDigits.slice(1) : rawDigits;
  return digits.length >= 8 && digits.length <= 15 ? digits : null;
}

function formatPairingCode(value) {
  const compact = String(value ?? '').replace(/\s+/g, '');
  return compact.match(/.{1,4}/g)?.join('-') ?? compact;
}

function getDisconnectStatus(error) {
  if (!error) return null;

  const directStatus = error?.output?.statusCode ?? error?.statusCode ?? error?.status;
  if (directStatus !== null && directStatus !== undefined) {
    const numericStatus = Number(directStatus);
    if (Number.isFinite(numericStatus)) return numericStatus;
  }

  try {
    const boomStatus = new Boom(error).output?.statusCode;
    return Number.isFinite(Number(boomStatus)) ? Number(boomStatus) : null;
  } catch {
    return null;
  }
}

export function getWebSocketTransportState(transport) {
  if (!transport) return 'unavailable';
  if (transport.isOpen) return 'open';
  if (transport.isConnecting) return 'connecting';
  if (transport.isClosed) return 'closed';
  if (transport.isClosing) return 'closing';
  return 'unknown';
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
    ? rawMessage
      .replace(/\b\d{8,15}\b/g, '[nomor disamarkan]')
      .replace(/\b((?:pairing\s*)?code\s*[:=]\s*)[A-Z0-9-]{4,16}\b/gi, '$1[kode disamarkan]')
      .replace(/\b(?=[A-Z0-9]{6,16}\b)(?=[A-Z0-9]*\d)[A-Z0-9]+\b/gi, '[kode disamarkan]')
      .slice(0, 160)
    : 'tidak tersedia';
  return 'name=' + name + ', status=' + (statusCode ?? 'unknown') + ', message=' + message;
}

export function createWhatsAppConnection({ config, logger, onSocket, onPairingCode, onPairingError }) {
  let socket = null;
  let stopping = false;
  let reconnectTimer = null;
  let reconnectAttempt = 0;
  let connectPromise = null;
  let authSavePromise = Promise.resolve();
  let socketGeneration = 0;
  let versionResolutionRetryAt = 0;
  let versionResolutionPromise = null;
  let reconnectBlocked = false;
  let resolvedWhatsAppVersion;
  const socketDiagnostics = new WeakMap();
  const baileysLogLevel = config.whatsappLogLevel ?? 'warn';
  const baileysLogger = createWhatsAppLogger(baileysLogLevel);
  if (baileysLogLevel === 'silent') {
    logger.warn('Baileys internal diagnostics are disabled by WHATSAPP_LOG_LEVEL=silent; keep-alive transport failures may be hidden.');
  } else {
    logger.info('Baileys internal logger configured.', { level: baileysLogLevel });
  }

  function isCurrentSocket(candidate) {
    return !stopping && socket === candidate;
  }

  async function resolveWhatsAppVersion() {
    if (resolvedWhatsAppVersion) return resolvedWhatsAppVersion;
    if (Date.now() < versionResolutionRetryAt) return undefined;
    if (versionResolutionPromise) return versionResolutionPromise;

    const pending = (async () => {
      let timeout = null;
      try {
        const timeoutPromise = new Promise((_, reject) => {
          timeout = setTimeout(() => {
            reject(new Error('Pengambilan versi WhatsApp Web melewati batas ' + BAILEYS_VERSION_FETCH_TIMEOUT_MS + ' ms.'));
          }, BAILEYS_VERSION_FETCH_TIMEOUT_MS);
        });
        const result = await Promise.race([fetchLatestBaileysVersion(), timeoutPromise]);

        if (Array.isArray(result?.version) && result.version.length === 3) {
          resolvedWhatsAppVersion = result.version;
          versionResolutionRetryAt = 0;
          if (result.error) {
            logger.warn('Versi terbaru WhatsApp Web tidak dapat diambil; memakai versi bawaan Baileys: '
              + result.version.join('.') + '. Detail: ' + (result.error?.message ?? String(result.error)));
          } else {
            logger.info('Menggunakan versi WhatsApp Web: ' + result.version.join('.'));
          }
        } else {
          versionResolutionRetryAt = Date.now() + BAILEYS_VERSION_RETRY_COOLDOWN_MS;
          logger.warn('Respons versi WhatsApp Web tidak valid; memakai versi bawaan Baileys. Percobaan ulang setelah cooldown.');
        }
      } catch (error) {
        versionResolutionRetryAt = Date.now() + BAILEYS_VERSION_RETRY_COOLDOWN_MS;
        logger.warn('Pengambilan versi WhatsApp Web gagal/timeout; memakai versi bawaan Baileys. '
          + (error?.message ?? String(error)));
      } finally {
        if (timeout) clearTimeout(timeout);
      }

      return resolvedWhatsAppVersion;
    })();

    versionResolutionPromise = pending;
    try {
      return await pending;
    } finally {
      if (versionResolutionPromise === pending) versionResolutionPromise = null;
    }
  }

  function renderQr(qr) {
    logger.info('Scan QR WhatsApp untuk menghubungkan perangkat.');
    qrcode.generate(qr, { small: true });
  }

  async function handleQr(currentSocket, qr, pairingEnabled, pairingState) {
    if (!isCurrentSocket(currentSocket)) return;
    pairingState.latestQr = qr;

    if (pairingEnabled && (typeof onPairingCode === 'function' || !pairingState.failed)) {
      logger.info('Pairing Code aktif; menunggu kode. QR disimpan sebagai fallback.');
      return;
    }

    renderQr(qr);
  }

  function schedulePairingRequest(currentSocket, pairingState) {
    if (!pairingState.enabled || pairingState.requested || pairingState.timer || pairingState.failed
      || stopping || !isCurrentSocket(currentSocket)) return;

    pairingState.timer = setTimeout(async () => {
      pairingState.timer = null;
      if (stopping || !isCurrentSocket(currentSocket) || pairingState.requested) return;

      pairingState.requested = true;
      try {
        const phoneNumber = normalizePairingNumber(config.pairingNumber);
        if (!phoneNumber) throw new Error('PAIRING_NUMBER kosong/tidak valid.');

        logger.info('Meminta pairing code WhatsApp...');
        const code = await currentSocket.requestPairingCode(phoneNumber);
        if (!isCurrentSocket(currentSocket)) return;
        if (typeof code !== 'string' || !code.trim()) {
          throw new Error('Server WhatsApp tidak mengembalikan pairing code.');
        }

        pairingState.failed = false;
        if (typeof onPairingCode === 'function') {
          await onPairingCode(code, phoneNumber);
        } else {
          logger.info('Kode pairing WhatsApp: ' + formatPairingCode(code));
          logger.info('Masukkan kode tersebut dari WhatsApp → Perangkat tertaut → Tautkan perangkat → Tautkan dengan nomor telepon.');
        }
      } catch (error) {
        if (!isCurrentSocket(currentSocket)) return;
        pairingState.requested = false;
        pairingState.failed = true;
        if (typeof onPairingError === 'function') {
          try { await onPairingError(error); } catch {}
        }
        if (!isCurrentSocket(currentSocket)) return;
        logger.error('Gagal meminta pairing code = ' + (error?.message ?? String(error)));
        if (typeof onPairingCode !== 'function' && pairingState.latestQr) {
          logger.warn('Pairing Code gagal; beralih ke QR Code sebagai fallback.');
          renderQr(pairingState.latestQr);
        }
      }
    }, 2500);
  }

  async function handleConnectionUpdate(currentSocket, update, pairingEnabled, pairingState) {
    if (!isCurrentSocket(currentSocket)) return;

    const { connection, lastDisconnect, qr } = update ?? {};
    if (qr) await handleQr(currentSocket, qr, pairingEnabled, pairingState);
    if (pairingEnabled && (connection === 'connecting' || qr)) {
      schedulePairingRequest(currentSocket, pairingState);
    }
    if (!isCurrentSocket(currentSocket)) return;

    if (connection === 'open') {
      reconnectAttempt = 0;
      const diagnostics = socketDiagnostics.get(currentSocket);
      if (diagnostics) {
        diagnostics.openedAt = Date.now();
        logger.info('Diagnostik keep-alive WhatsApp aktif.', {
          socketGeneration: diagnostics.generation,
          keepAliveIntervalMs: WHATSAPP_KEEP_ALIVE_INTERVAL_MS,
          keepAliveTimeoutMs: WHATSAPP_KEEP_ALIVE_TIMEOUT_MS,
        });
      }
      logger.info('Terhubung, SkyVerse siap digunakan.');
      return;
    }

    if (connection !== 'close') return;

    if (pairingState.timer) {
      clearTimeout(pairingState.timer);
      pairingState.timer = null;
    }

    const statusCode = getDisconnectStatus(lastDisconnect?.error);
    const diagnostics = socketDiagnostics.get(currentSocket);
    if (diagnostics) {
      const now = Date.now();
      logger.warn('Diagnostik transport WhatsApp saat koneksi ditutup.', {
        socketGeneration: diagnostics.generation,
        statusCode,
        socketAgeMs: Math.max(0, now - diagnostics.createdAt),
        connectedDurationMs: diagnostics.openedAt ? Math.max(0, now - diagnostics.openedAt) : null,
        lastInboundMessageAgoMs: diagnostics.lastInboundFrameAt
          ? Math.max(0, now - diagnostics.lastInboundFrameAt) : null,
        inboundMessageCount: diagnostics.inboundFrameCount,
        lastPongAgoMs: diagnostics.lastPongAt
          ? Math.max(0, now - diagnostics.lastPongAt) : null,
        pongFrameCount: diagnostics.pongFrameCount,
        lastInboundPingAgoMs: diagnostics.lastInboundPingAt
          ? Math.max(0, now - diagnostics.lastInboundPingAt) : null,
        inboundPingFrameCount: diagnostics.inboundPingFrameCount,
        webSocketState: getWebSocketTransportState(currentSocket.ws),
        webSocketCloseCode: diagnostics.webSocketCloseCode,
        reconnectAttempt,
      });
    }
    logger.warn('Detail penutupan koneksi WhatsApp: ' + describeDisconnect(lastDisconnect?.error, statusCode));
    const statusSuffix = statusCode ? ' (kode ' + statusCode + ')' : '';
    socket = null;

    const nonRecoverableReasons = [
      DisconnectReason.connectionReplaced,
      DisconnectReason.forbidden,
      DisconnectReason.multideviceMismatch,
    ].filter((code) => Number.isFinite(code));
    if (nonRecoverableReasons.includes(statusCode)) {
      reconnectBlocked = true;
      logger.error(
        'Reconnect otomatis dihentikan karena sesi WhatsApp mengalami konflik atau penolakan permanen '
        + '(kode ' + statusCode + '). Periksa perangkat tertaut dan autentikasi, lalu restart SkyVerse setelah masalah diselesaikan.'
      );
      return;
    }

    if (statusCode === DisconnectReason.restartRequired) {
      reconnectAttempt = 0;
      // The final creds.update is emitted as part of the pairing handshake.
      // Wait for queued disk writes before creating a socket from the saved state.
      await authSavePromise;
      if (stopping) return;
      logger.info('WhatsApp meminta restart setelah handshake. Menyambungkan ulang dalam 500 ms.');
      scheduleReconnect(statusCode, 500);
      return;
    }

    // 401 means the linked device was explicitly logged out. A 500/badSession
    // is transient in Baileys and must retain auth state for a backoff reconnect.
    const shouldResetSession = statusCode === DisconnectReason.loggedOut;

    if (shouldResetSession) {
      logger.warn('Sesi WhatsApp tidak valid/logout. Menghapus sesi lama agar QR baru dapat dibuat...');
      try {
        await authSavePromise;
        if (stopping) return;
        const authPath = resolveSafeAuthPath(config.authPath, process.cwd(), 'session deletion');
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
    const pairingState = { requested: false, enabled: pairingEnabled, failed: false, timer: null, latestQr: null };
    const recentMessageCache = createRecentMessageCache({ maxEntries: 500 });
    const getStoredMessage = async (key) => recentMessageCache.get(key);
    const cacheStoredMessage = (message, options) => recentMessageCache.remember(message, options);

    const currentSocket = makeWASocket({
      ...(version ? { version } : {}),
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, baileysLogger),
      },
      browser: Browsers.ubuntu('Chrome'),
      keepAliveIntervalMs: WHATSAPP_KEEP_ALIVE_INTERVAL_MS,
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
    currentSocket.skyverseIsSoundSticker = (key) => recentMessageCache.isSoundSticker(key);
    socket = currentSocket;

    const diagnostics = {
      generation: ++socketGeneration,
      createdAt: Date.now(),
      openedAt: null,
      lastInboundFrameAt: null,
      inboundFrameCount: 0,
      lastPongAt: null,
      pongFrameCount: 0,
      lastInboundPingAt: null,
      inboundPingFrameCount: 0,
      webSocketCloseCode: null,
    };
    socketDiagnostics.set(currentSocket, diagnostics);
    const transport = currentSocket.ws;
    if (typeof transport?.on === 'function') {
      transport.on('message', () => {
        diagnostics.lastInboundFrameAt = Date.now();
        diagnostics.inboundFrameCount += 1;
      });
      // WebSocket control frames (ping/pong) are not emitted as "message".
      // Track them separately so an idle chat is not mistaken for a dead socket.
      transport.on('pong', () => {
        diagnostics.lastPongAt = Date.now();
        diagnostics.pongFrameCount += 1;
      });
      transport.on('ping', () => {
        diagnostics.lastInboundPingAt = Date.now();
        diagnostics.inboundPingFrameCount += 1;
      });
      transport.on('close', (code) => {
        const parsedCode = Number(code);
        diagnostics.webSocketCloseCode = Number.isFinite(parsedCode) ? parsedCode : null;
      });
    }

    currentSocket.ev.on('creds.update', async () => {
      // Accept the final 515 credential write after socket=null, but never let an
      // older generation overwrite credentials after a newer socket was created.
      if (stopping || diagnostics.generation !== socketGeneration) return;

      // Serialize writes so rapid credential updates cannot overwrite newer state.
      authSavePromise = authSavePromise.then(() => saveCreds()).catch((error) => {
        logger.error('Gagal menyimpan kredensial WhatsApp = ' + (error?.message ?? String(error)));
      });
      await authSavePromise;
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
    if (stopping || reconnectBlocked || socket) return socket;
    if (connectPromise) return connectPromise;

    const pending = createSocket();
    connectPromise = pending;
    try {
      return await pending;
    } finally {
      if (connectPromise === pending) connectPromise = null;
    }
  }

  function scheduleReconnect(statusCode, immediateDelay = null) {
    if (reconnectTimer || stopping || reconnectBlocked) return;

    if (immediateDelay === null) reconnectAttempt += 1;
    const delay = immediateDelay ?? getReconnectDelay(reconnectAttempt);
    const statusSuffix = statusCode ? ' (kode ' + statusCode + ')' : '';

    logger.warn(
      'Koneksi WhatsApp akan dicoba ulang dalam ' + Math.ceil(delay / 1000)
      + ' detik' + statusSuffix + '.'
    );

    reconnectTimer = setTimeout(async () => {
      reconnectTimer = null;
      try {
        // A close event may arrive while createSocket() is still resolving.
        // Let that attempt settle before deciding whether another socket is needed.
        const pending = connectPromise;
        if (pending) {
          try { await pending; } catch {}
        }
        if (!stopping && !socket) await connect();
      } catch (error) {
        logger.error('Error reconnect = ' + (error?.message ?? String(error)));
        scheduleReconnect();
      }
    }, delay);
  }

  async function start() {
    if (reconnectBlocked) {
      logger.error('Koneksi WhatsApp tidak akan dimulai ulang otomatis karena status disconnect sebelumnya bersifat non-recoverable. Restart proses setelah autentikasi diperiksa.');
      return;
    }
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
    await authSavePromise;
  }

  return Object.freeze({
    start,
    stop,
    get socket() { return socket; },
  });
}
