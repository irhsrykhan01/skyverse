import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import initSqlJs from 'sql.js';
import { performance } from 'node:perf_hooks';
import { monitoredFetch } from '../services/providers/http.js';

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const WASM_DIR = join(MODULE_DIR, '../../node_modules/sql.js/dist');
const API_VERSION = 'v4';
const BACKUP_PREFIX = 'skyverse/backups/';
const LATEST_FILE = 'skyverse/latest.json';
const AUTH_CACHE_MS = 20 * 60 * 60 * 1000;
const SLOW_SBE_SYNC_OPERATION_MS = 100;

function recordSbeSyncOperation(logger, operation, startedAt, details = {}) {
  const durationMs = Number((performance.now() - startedAt).toFixed(1));
  if (durationMs < SLOW_SBE_SYNC_OPERATION_MS) return durationMs;
  try {
    logger.warn('SBE synchronous operation delayed the Node.js event loop.', {
      operation,
      durationMs,
      thresholdMs: SLOW_SBE_SYNC_OPERATION_MS,
      ...details,
    });
  } catch {}
  return durationMs;
}

function measureSbeSyncOperation(logger, operation, callback, details = {}) {
  const startedAt = performance.now();
  try {
    return callback();
  } finally {
    recordSbeSyncOperation(logger, operation, startedAt, details);
  }
}

function hash(buffer, algorithm) {
  return createHash(algorithm).update(buffer).digest('hex');
}

function encodeFileName(name) {
  return name.split('/').map(encodeURIComponent).join('/');
}

function missingFile(error) {
  return error?.code === 'ENOENT';
}

async function readJson(url, headers = {}) {
  const response = await monitoredFetch('backblaze-b2', fetch, url, {
    method: 'GET',
    headers,
    signal: AbortSignal.timeout(30_000),
  });
  const body = await response.text();
  let data = {};
  try { data = body ? JSON.parse(body) : {}; } catch {}
  if (!response.ok) {
    const detail = data.message || data.code || body.slice(0, 240) || response.statusText;
    const error = new Error('Backblaze B2 ' + response.status + ': ' + detail);
    error.status = response.status;
    error.code = data.code;
    throw error;
  }
  return data;
}

function assertConfig(config) {
  const missing = [];
  if (!config.b2KeyId) missing.push('B2_KEY_ID');
  if (!config.b2ApplicationKey) missing.push('B2_APPLICATION_KEY');
  if (!config.b2Bucket) missing.push('B2_BUCKET');
  if (missing.length) throw new Error('Konfigurasi SBE belum lengkap: ' + missing.join(', ') + '.');
}

async function authorize(config) {
  const basic = Buffer.from(config.b2KeyId + ':' + config.b2ApplicationKey).toString('base64');
  const result = await readJson('https://api.backblazeb2.com/b2api/' + API_VERSION + '/b2_authorize_account', {
    Authorization: 'Basic ' + basic,
  });
  const storage = result.apiInfo?.storageApi || {};
  const allowed = storage.allowed || {};
  const buckets = Array.isArray(allowed.buckets) ? allowed.buckets : [];
  const matchedBucket = buckets.find((bucket) =>
    (config.b2BucketId && bucket.id === config.b2BucketId)
    || bucket.name === config.b2Bucket,
  );
  const bucketId = config.b2BucketId || matchedBucket?.id || null;
  const bucketName = matchedBucket?.name || config.b2Bucket;
  if (!bucketId) {
    throw new Error('ID bucket tidak tersedia dari Application Key. Isi B2_BUCKET_ID dengan ID bucket skyverse-backups.');
  }
  if (bucketName !== config.b2Bucket) {
    throw new Error('Nama bucket pada konfigurasi tidak cocok dengan Application Key Backblaze.');
  }
  if (buckets.length && !buckets.some((bucket) => bucket.id === bucketId)) {
    throw new Error('Application Key tidak memiliki akses ke bucket yang dikonfigurasi.');
  }
  if (!storage.apiUrl || !storage.downloadUrl || !result.authorizationToken) {
    throw new Error('Respons otorisasi Backblaze tidak lengkap.');
  }
  return Object.freeze({
    apiUrl: storage.apiUrl,
    downloadUrl: storage.downloadUrl,
    token: result.authorizationToken,
    bucketId,
    bucketName,
    expiresAt: Date.now() + AUTH_CACHE_MS,
  });
}

async function downloadByName(auth, fileName) {
  const url = auth.downloadUrl + '/file/' + encodeURIComponent(auth.bucketName) + '/' + encodeFileName(fileName);
  const response = await monitoredFetch('backblaze-b2', fetch, url, {
    headers: { Authorization: auth.token },
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    let detail = body;
    try {
      const parsed = JSON.parse(body);
      detail = parsed.message || parsed.code || body;
    } catch {}
    const error = new Error('Backblaze download ' + response.status + ': ' + String(detail).slice(0, 240));
    error.status = response.status;
    throw error;
  }
  return Buffer.from(await response.arrayBuffer());
}

async function listFiles(auth, prefix) {
  const url = new URL(auth.apiUrl + '/b2api/' + API_VERSION + '/b2_list_file_names');
  url.searchParams.set('bucketId', auth.bucketId);
  url.searchParams.set('prefix', prefix);
  url.searchParams.set('maxFileCount', '1000');
  const result = await readJson(url, { Authorization: auth.token });
  return Array.isArray(result.files) ? result.files : [];
}

async function uploadObject(auth, fileName, bytes, contentType, logger = null) {
  let lastError;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      const url = new URL(auth.apiUrl + '/b2api/' + API_VERSION + '/b2_get_upload_url');
      url.searchParams.set('bucketId', auth.bucketId);
      const upload = await readJson(url, { Authorization: auth.token });
      const response = await monitoredFetch('backblaze-b2', fetch, upload.uploadUrl, {
        method: 'POST',
        headers: {
          Authorization: upload.authorizationToken,
          'X-Bz-File-Name': encodeURIComponent(fileName),
          'Content-Type': contentType,
          'Content-Length': String(bytes.length),
          'X-Bz-Content-Sha1': measureSbeSyncOperation(logger, 'b2-upload-sha1', () => hash(bytes, 'sha1'), {
            bytes: bytes.length,
            fileName: fileName.split('/').pop(),
          }),
        },
        body: bytes,
        signal: AbortSignal.timeout(120_000),
      });
      const body = await response.text();
      let result = {};
      try { result = body ? JSON.parse(body) : {}; } catch {}
      if (!response.ok) {
        throw new Error('Backblaze upload ' + response.status + ': ' + (result.message || result.code || body.slice(0, 240)));
      }
      return result;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error('Upload Backblaze gagal.');
}

async function getLatestManifest(auth) {
  try {
    const bytes = await downloadByName(auth, LATEST_FILE);
    const manifest = JSON.parse(bytes.toString('utf8'));
    const fileName = typeof manifest?.fileName === 'string' ? manifest.fileName : '';
    const backupObjectName = fileName.startsWith(BACKUP_PREFIX)
      ? fileName.slice(BACKUP_PREFIX.length)
      : '';
    const safeBackupObjectName = /^[A-Za-z0-9][A-Za-z0-9._-]{0,180}\.sqlite$/.test(backupObjectName)
      && !backupObjectName.includes('..');
    if (manifest?.format !== 'skyverse-sbe'
      || manifest?.version !== 1
      || !safeBackupObjectName
      || !/^[a-f0-9]{64}$/.test(manifest.sha256 || '')
      || !Number.isSafeInteger(manifest.size)
      || manifest.size <= 0) {
      throw new Error('Manifest backup SkyVerse tidak valid.');
    }
    return manifest;
  } catch (error) {
    if (error.status === 404 || /file_not_present|not_found/i.test(error.message || '')) return null;
    throw error;
  }
}

async function validateSnapshot(bytes, logger, reason = 'unknown') {
  const SQL = await initSqlJs({ locateFile: (file) => join(WASM_DIR, file) });
  const candidate = measureSbeSyncOperation(logger, 'sqlite-snapshot-open', () => new SQL.Database(bytes), {
    reason,
    bytes: bytes.byteLength,
  });
  try {
    const checks = measureSbeSyncOperation(logger, 'sqlite-snapshot-integrity-check', () => candidate.exec('PRAGMA integrity_check;')
      .flatMap((result) => result.values || [])
      .map((row) => String(row[0])), {
      reason,
      bytes: bytes.byteLength,
    });
    if (!checks.length || checks.some((value) => value !== 'ok')) {
      throw new Error('Pemeriksaan integritas SQLite gagal.');
    }
    const users = measureSbeSyncOperation(logger, 'sqlite-snapshot-schema-check', () =>
      candidate.exec("SELECT name FROM sqlite_master WHERE type='table' AND name='users';"), {
      reason,
      bytes: bytes.byteLength,
    });
    if (!users.length || !users[0].values?.length) {
      throw new Error('Snapshot tidak dikenali sebagai database SkyVerse (tabel users tidak ditemukan).');
    }
  } finally {
    candidate.close();
  }
}

export async function restoreSBEOnBootstrap({ config, logger }) {
  if (!config.sbeEnabled || !config.sbeAutoRestore) {
    return Object.freeze({ restored: false, reason: 'disabled' });
  }
  const databasePath = config.databasePath;
  const localBackupPath = databasePath + '.backup';

  async function inspectLocalSnapshot(path, reason) {
    let bytes;
    try {
      bytes = await readFile(path);
    } catch (error) {
      if (missingFile(error)) return Object.freeze({ path, exists: false, valid: false });
      throw error;
    }
    try {
      await validateSnapshot(bytes, logger, reason);
      return Object.freeze({ path, exists: true, valid: true });
    } catch (error) {
      logger.warn('SBE found an invalid local SQLite snapshot; it will be preserved unless a verified cloud restore succeeds.', {
        path,
        reason,
        error: error?.message ?? String(error),
      });
      return Object.freeze({ path, exists: true, valid: false, error });
    }
  }

  const [primary, localBackup] = await Promise.all([
    inspectLocalSnapshot(databasePath, 'local-primary'),
    inspectLocalSnapshot(localBackupPath, 'local-backup'),
  ]);
  if (primary.valid || localBackup.valid) {
    return Object.freeze({
      restored: false,
      reason: 'local-data-exists',
      validLocalSource: primary.valid ? 'primary' : 'backup',
    });
  }

  assertConfig(config);
  const auth = await authorize(config);
  const manifest = await getLatestManifest(auth);
  if (!manifest) {
    logger.info('SBE: belum ada backup cloud; SkyVerse akan membuat database baru.');
    return Object.freeze({ restored: false, reason: 'no-cloud-backup' });
  }
  const bytes = await downloadByName(auth, manifest.fileName);
  const restoreDigest = measureSbeSyncOperation(logger, 'restore-sha256', () => hash(bytes, 'sha256'), {
    bytes: bytes.length,
  });
  if (bytes.length !== manifest.size || restoreDigest !== manifest.sha256) {
    throw new Error('SBE menolak restore: ukuran atau SHA-256 snapshot tidak cocok.');
  }
  await validateSnapshot(bytes, logger, 'cloud-restore');
  await mkdir(dirname(databasePath), { recursive: true });
  const quarantined = [];
  for (const local of [primary, localBackup]) {
    if (!local.exists || local.valid) continue;
    const quarantinePath = local.path + '.corrupt-' + Date.now() + '-' + randomUUID() + '.sbe';
    await rename(local.path, quarantinePath);
    quarantined.push(quarantinePath);
    logger.warn('SBE preserved an invalid local database before restoring the verified cloud snapshot.', {
      originalPath: local.path,
      quarantinedPath: quarantinePath,
    });
  }
  const temporaryPath = databasePath + '.sbe-restore-' + process.pid + '-' + randomUUID() + '.tmp';
  try {
    await writeFile(temporaryPath, bytes, { flag: 'wx' });
    await rename(temporaryPath, databasePath);
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => {});
    throw error;
  }
  logger.info('SBE: database cloud diverifikasi dan dipulihkan sebelum database dibuka.', {
    createdAt: manifest.createdAt,
    size: bytes.length,
    quarantinedLocalFiles: quarantined.length,
  });
  return Object.freeze({ restored: true, createdAt: manifest.createdAt, size: bytes.length, quarantined });
}

export function createSBE({ config, database, logger }) {
  let timer = null;
  let stopped = false;
  let inProgress = null;
  let lastBackupAt = null;
  let lastError = null;
  let auth = null;
  let authPromise = null;

  async function getAuth() {
    if (auth && auth.expiresAt > Date.now()) return auth;
    if (!authPromise) {
      authPromise = authorize(config)
        .then((value) => { auth = value; return value; })
        .finally(() => { authPromise = null; });
    }
    return authPromise;
  }

  async function backupNow() {
    if (!config.sbeEnabled) throw new Error('SBE belum aktif. Atur SBE_ENABLED=true pada environment.');
    assertConfig(config);
    if (stopped) throw new Error('SBE sedang dihentikan.');
    if (inProgress) return inProgress;

    const pending = (async () => {
      await database.persist();
      const bytes = database.exportSnapshot();
      await validateSnapshot(bytes, logger, 'cloud-backup');
      const cloud = await getAuth();
      const createdAt = new Date().toISOString();
      const sourceSha256 = measureSbeSyncOperation(logger, 'backup-source-sha256', () => hash(bytes, 'sha256'), {
        bytes: bytes.length,
      });
      const sourceSha1 = measureSbeSyncOperation(logger, 'backup-source-sha1', () => hash(bytes, 'sha1'), {
        bytes: bytes.length,
      });
      const fileName = BACKUP_PREFIX + 'skyverse-' + Date.now() + '-' + sourceSha256.slice(0, 12) + '.sqlite';
      await uploadObject(cloud, fileName, bytes, 'application/vnd.sqlite3', logger);

      const downloaded = await downloadByName(cloud, fileName);
      const digest = measureSbeSyncOperation(logger, 'backup-download-sha256', () => hash(downloaded, 'sha256'), {
        bytes: downloaded.length,
      });
      if (downloaded.length !== bytes.length || digest !== sourceSha256) {
        throw new Error('Verifikasi unduhan backup dari Backblaze gagal.');
      }

      const manifest = {
        format: 'skyverse-sbe',
        version: 1,
        createdAt,
        fileName,
        size: bytes.length,
        sha256: digest,
        sha1: sourceSha1,
        database: 'sqlite',
      };
      await uploadObject(cloud, LATEST_FILE, Buffer.from(JSON.stringify(manifest, null, 2)), 'application/json', logger);
      lastBackupAt = Date.now();
      lastError = null;
      logger.info('SBE: backup cloud berhasil diunggah dan diverifikasi.', {
        fileName,
        size: bytes.length,
        sha256: digest,
      });
      return Object.freeze({ ok: true, fileName, size: bytes.length, sha256: digest, createdAt });
    })();

    const wrapped = pending.catch((error) => {
      lastError = error?.message || String(error);
      throw error;
    }).finally(() => {
      if (inProgress === wrapped) inProgress = null;
    });
    inProgress = wrapped;
    return wrapped;
  }

  async function listBackups() {
    if (!config.sbeEnabled) throw new Error('SBE belum aktif.');
    const cloud = await getAuth();
    const files = await listFiles(cloud, BACKUP_PREFIX);
    return files
      .filter((file) => file.action === 'upload' && file.fileName.endsWith('.sqlite'))
      .sort((a, b) => (b.uploadTimestamp || 0) - (a.uploadTimestamp || 0))
      .slice(0, 20)
      .map((file) => Object.freeze({
        fileName: file.fileName,
        size: Number(file.contentLength) || 0,
        createdAt: file.uploadTimestamp ? new Date(file.uploadTimestamp).toISOString() : null,
      }));
  }

  function getStatus() {
    return Object.freeze({
      enabled: config.sbeEnabled,
      provider: 'Backblaze B2 Native API',
      inProgress: Boolean(inProgress),
      lastBackupAt,
      lastError,
      intervalMs: config.sbeIntervalMs,
    });
  }

  async function start() {
    if (!config.sbeEnabled || timer) return;
    try {
      assertConfig(config);
    } catch (error) {
      lastError = error?.message || String(error);
      logger.warn('SBE is enabled but its Backblaze configuration is incomplete; cloud backups are paused.', { error: lastError });
      return;
    }
    timer = setInterval(() => {
      backupNow().catch((error) => logger.error('SBE scheduled backup failed.', {
        error: error?.message || String(error),
      }));
    }, config.sbeIntervalMs);
    timer.unref?.();
    try {
      const cloud = await getAuth();
      const latest = await getLatestManifest(cloud);
      const timestamp = latest ? Date.parse(latest.createdAt) : 0;
      if (!latest || !Number.isFinite(timestamp) || Date.now() - timestamp >= config.sbeIntervalMs) {
        await backupNow();
      } else {
        lastBackupAt = timestamp;
      }
    } catch (error) {
      lastError = error?.message || String(error);
      logger.warn('SBE cloud startup check failed; local SQLite remains active.', { error: lastError });
    }
  }

  async function stop() {
    if (timer) clearInterval(timer);
    timer = null;
    if (inProgress) await inProgress.catch(() => {});
    if (config.sbeEnabled && !stopped) {
      try {
        await backupNow();
      } catch (error) {
        logger.error('SBE final cloud backup failed.', { error: error?.message || String(error) });
      }
    }
    stopped = true;
  }

  return Object.freeze({ start, stop, backupNow, listBackups, getStatus });
}
