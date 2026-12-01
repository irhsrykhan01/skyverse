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
import { loadAuthState } from './auth.js';
import { createWhatsAppLogger } from './logger.js';

function normalizePairingNumber(value) {
  const digits = String(value ?? '').replace(/\D/g, '');
  return digits.length >= 8 ? digits : null;
}

function formatPairingCode(value) {
  const compact = String(value ?? '').replace(/\s+/g, '');
  return compact.match(/.{1,4}/g)?.join('-') ?? compact;
}

export function createWhatsAppConnection({ config, logger, onSocket }) {
  let socket = null;
  let stopping = false;
  let reconnectTimer = null;
  let reconnectAttempt = 0;
  let forceQrNextConnection = false;
  const baileysLogger = createWhatsAppLogger(config.whatsappLogLevel);

  async function resolveWhatsAppVersion() {
    try {
      const result = await fetchLatestWaWebVersion();
      if (Array.isArray(result?.version) && result.version.length === 3) {
        logger.info(`Menggunakan versi WhatsApp Web live: ${result.version.join('.')}`);
        return result.version;
      }
    } catch (error) {
      logger.warn(`Gagal mengambil versi WhatsApp Web live = ${error?.message ?? String(error)}`);
    }

    try {
      const result = await fetchLatestBaileysVersion();
      if (Array.isArray(result?.version) && result.version.length === 3) {
        logger.warn(`Fallback ke versi Baileys: ${result.version.join('.')}`);
        return result.version;
      }
    } catch (error) {
      logger.warn(`Gagal mengambil versi fallback Baileys = ${error?.message ?? String(error)}`);
    }

    logger.warn('Versi WhatsApp tidak berhasil diperbarui; Baileys akan menggunakan versi bawaannya.');
    return undefined;
  }

  async function connect() {
    if (stopping || socket) return socket;

    const { state, saveCreds } = await loadAuthState(config.authPath);
    const version = await resolveWhatsAppVersion();
    const pairingEnabled = Boolean(config.usePairingCode) && !state.creds.registered && !forceQrNextConnection;
    forceQrNextConnection = false;
    let pairingRequested = false;

    socket = makeWASocket({
      ...(version ? { version } : {}),
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, baileysLogger),
      },
      browser: Browsers.macOS('Google Chrome'),
      logger: baileysLogger,
      markOnlineOnConnect: false,
      generateHighQualityLinkPreview: false,
      syncFullHistory: false,
      qrTimeout: 180_000,
    });

    socket.ev.on('creds.update', saveCreds);

    socket.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
      if (qr) {
        if (pairingEnabled && !pairingRequested) {
          pairingRequested = true;
          const phoneNumber = normalizePairingNumber(config.pairingNumber);

          if (!phoneNumber) {
            logger.warn('USE_PAIRING_CODE aktif tetapi PAIRING_NUMBER kosong/tidak valid. Menampilkan QR sebagai fallback.');
            qrcode.generate(qr, { small: true });
          } else {
            logger.info('Meminta pairing code WhatsApp...');
            try {
              const code = await socket.requestPairingCode(phoneNumber);
              logger.info(`Kode pairing WhatsApp: ${formatPairingCode(code)}`);
              logger.info('Masukkan kode tersebut dari WhatsApp → Perangkat tertaut → Tautkan perangkat → Tautkan dengan nomor telepon.');
            } catch (error) {
              logger.error(`Gagal meminta pairing code = ${error?.message ?? String(error)}`);
              logger.info('Pairing code gagal, QR ditampilkan sebagai fallback.');
              qrcode.generate(qr, { small: true });
            }
          }
        } else if (!pairingEnabled) {
          logger.info('Scan QR WhatsApp untuk menghubungkan perangkat.');
          qrcode.generate(qr, { small: true });
        }
      }

      if (connection === 'open') {
        reconnectAttempt = 0;
        logger.info('Terhubung, SkyVerse siap digunakan.');
      }

      if (connection === 'close') {
        const statusCode = new Boom(lastDisconnect?.error)?.output?.statusCode;
        const loggedOut = statusCode === DisconnectReason.loggedOut;
        socket = null;

        if (stopping) {
          logger.warn(`WhatsApp terputus${statusCode ? ` (kode ${statusCode})` : ''}.`);
          return;
        }

        if (loggedOut) {
          logger.warn('Sesi WhatsApp sudah logout. Menghapus sesi lama agar QR baru dapat dibuat...');
          try {
            await rm(config.authPath, { recursive: true, force: true });
            forceQrNextConnection = true;
            reconnectAttempt = 0;
            logger.info('Sesi lama berhasil dibersihkan. SkyVerse akan membuat koneksi baru dan menampilkan QR.');
            scheduleReconnect(statusCode);
          } catch (error) {
            logger.error(`Gagal membersihkan sesi WhatsApp = ${error?.message ?? String(error)}. Hapus folder auth secara manual lalu restart.`);
          }
          return;
        }

        scheduleReconnect(statusCode);
      }
    });

    if (onSocket) await onSocket(socket);
    return socket;
  }

  function scheduleReconnect(statusCode) {
    if (reconnectTimer || stopping) return;
    reconnectAttempt += 1;
    const delay = Math.min(30_000, 2_000 * 2 ** Math.min(reconnectAttempt - 1, 4));

    logger.warn(`Koneksi WhatsApp terputus. Mencoba terhubung lagi dalam ${Math.ceil(delay / 1000)} detik${statusCode ? ` (kode ${statusCode})` : ''}.`);

    reconnectTimer = setTimeout(async () => {
      reconnectTimer = null;
      try { await connect(); }
      catch (error) {
        socket = null;
        logger.error(`Error reconnect = ${error?.message ?? String(error)}`);
        scheduleReconnect(undefined);
      }
    }, delay);
  }

  async function start() {
    stopping = false;
    await connect();
  }

  async function stop() {
    stopping = true;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (socket) {
      try { socket.end(undefined); }
      catch (error) { logger.debug('Socket close failed', { error: error?.message ?? String(error) }); }
    }
    socket = null;
  }

  return Object.freeze({
    start,
    stop,
    get socket() { return socket; },
  });
}
