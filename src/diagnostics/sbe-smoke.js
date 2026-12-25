import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import initSqlJs from 'sql.js';
import { loadConfig } from '../config/env.js';
import { createSBE, restoreSBEOnBootstrap } from '../backup/sbe.js';

const logger = { info() {}, warn() {}, error() {} };
const originalFetch = globalThis.fetch;
const objects = new Map();
const json = (value, status = 200) => new Response(JSON.stringify(value), {
  status,
  headers: { 'Content-Type': 'application/json' },
});

globalThis.fetch = async (input, options = {}) => {
  const url = new URL(String(input));
  if (url.pathname.endsWith('/b2_authorize_account')) {
    return json({
      authorizationToken: 'mock-account-token',
      apiInfo: { storageApi: {
        apiUrl: 'https://b2-api.test',
        downloadUrl: 'https://b2-download.test',
        allowed: { buckets: [{ id: 'mock-bucket-id', name: 'skyverse-backups' }] },
      } },
    });
  }
  if (url.pathname.endsWith('/b2_get_upload_url')) {
    return json({ uploadUrl: 'https://b2-upload.test/upload', authorizationToken: 'mock-upload-token' });
  }
  if (url.hostname === 'b2-upload.test' && options.method === 'POST') {
    const fileName = decodeURIComponent(options.headers['X-Bz-File-Name']);
    objects.set(fileName, Buffer.from(options.body));
    return json({ fileName, action: 'upload' });
  }
  if (url.hostname === 'b2-download.test') {
    const prefix = '/file/skyverse-backups/';
    const fileName = decodeURIComponent(url.pathname.slice(prefix.length));
    const bytes = objects.get(fileName);
    return bytes ? new Response(bytes) : json({ code: 'file_not_present', message: 'File not present' }, 404);
  }
  if (url.pathname.endsWith('/b2_list_file_names')) {
    const prefix = url.searchParams.get('prefix') || '';
    const files = [...objects.entries()]
      .filter(([name]) => name.startsWith(prefix))
      .map(([fileName, bytes]) => ({
        fileName, action: 'upload', contentLength: bytes.length, uploadTimestamp: Date.now(),
      }));
    return json({ files });
  }
  return json({ code: 'not_found', message: 'Mock route not found' }, 404);
};

const directory = await mkdtemp(join(tmpdir(), 'skyverse-sbe-smoke-'));
let service;
try {
  const SQL = await initSqlJs({
    locateFile: (file) => join(dirname(fileURLToPath(import.meta.url)), '../../node_modules/sql.js/dist', file),
  });
  const source = new SQL.Database();
  source.exec("CREATE TABLE users (jid TEXT PRIMARY KEY); INSERT INTO users (jid) VALUES ('sbe-smoke@s.whatsapp.net');");
  const snapshot = Buffer.from(source.export());
  source.close();

  const backupPath = join(directory, 'source.sqlite');
  const config = loadConfig({
    SBE_ENABLED: 'true',
    SBE_INTERVAL_HOURS: '6',
    B2_KEY_ID: 'mock-key-id',
    B2_APPLICATION_KEY: 'mock-application-key',
    B2_BUCKET: 'skyverse-backups',
    DATABASE_PATH: backupPath,
  });
  const database = {
    async persist() {},
    exportSnapshot() { return Buffer.from(snapshot); },
  };
  service = createSBE({ config, database, logger });
  await service.start();
  assert.equal(service.getStatus().enabled, true, 'SBE should be enabled.');
  assert.ok(service.getStatus().lastBackupAt, 'Startup should create the first cloud backup.');
  const backups = await service.listBackups();
  assert.equal(backups.length, 1, 'The uploaded snapshot should appear in the cloud listing.');
  assert.equal(backups[0].size, snapshot.length, 'Cloud listing should report the snapshot size.');

  const restorePath = join(directory, 'restored', 'skyverse.sqlite');
  const restoreConfig = loadConfig({
    SBE_ENABLED: 'true',
    SBE_AUTO_RESTORE: 'true',
    B2_KEY_ID: 'mock-key-id',
    B2_APPLICATION_KEY: 'mock-application-key',
    B2_BUCKET: 'skyverse-backups',
    DATABASE_PATH: restorePath,
  });
  const restored = await restoreSBEOnBootstrap({ config: restoreConfig, logger });
  assert.equal(restored.restored, true, 'An empty new VPS should restore the cloud snapshot.');
  assert.deepEqual(await readFile(restorePath), snapshot, 'Restored SQLite bytes must match the uploaded snapshot.');

  const validManifest = Buffer.from(objects.get('skyverse/latest.json'));
  const maliciousManifest = JSON.parse(validManifest.toString('utf8'));
  maliciousManifest.fileName = 'skyverse/backups/../../outside.sqlite';
  objects.set('skyverse/latest.json', Buffer.from(JSON.stringify(maliciousManifest)));
  const invalidManifestConfig = loadConfig({
    SBE_ENABLED: 'true',
    SBE_AUTO_RESTORE: 'true',
    B2_KEY_ID: 'mock-key-id',
    B2_APPLICATION_KEY: 'mock-application-key',
    B2_BUCKET: 'skyverse-backups',
    DATABASE_PATH: join(directory, 'malicious', 'skyverse.sqlite'),
  });
  await assert.rejects(
    restoreSBEOnBootstrap({ config: invalidManifestConfig, logger }),
    /manifest backup skyverse tidak valid/i,
    'Cloud manifest must not be allowed to reference an object path outside the backup prefix.',
  );
  objects.set('skyverse/latest.json', validManifest);

  const localGuardPath = join(directory, 'existing.sqlite');
  await import('node:fs/promises').then(({ writeFile }) => writeFile(localGuardPath, snapshot));
  const guardedConfig = loadConfig({
    SBE_ENABLED: 'true',
    DATABASE_PATH: localGuardPath,
  });
  const guarded = await restoreSBEOnBootstrap({ config: guardedConfig, logger });
  assert.equal(guarded.reason, 'local-data-exists', 'Cloud restore must not overwrite a valid existing local database.');
  assert.deepEqual(await readFile(localGuardPath), snapshot, 'A valid local database must remain untouched without cloud credentials.');

  const corruptLocalPath = join(directory, 'corrupt-local', 'skyverse.sqlite');
  const { mkdir, writeFile, readdir } = await import('node:fs/promises');
  await mkdir(dirname(corruptLocalPath), { recursive: true });
  await writeFile(corruptLocalPath, 'corrupt-primary');
  await writeFile(corruptLocalPath + '.backup', 'corrupt-backup');
  const corruptConfig = loadConfig({
    SBE_ENABLED: 'true',
    SBE_AUTO_RESTORE: 'true',
    B2_KEY_ID: 'mock-key-id',
    B2_APPLICATION_KEY: 'mock-application-key',
    B2_BUCKET: 'skyverse-backups',
    DATABASE_PATH: corruptLocalPath,
  });
  const recoveredCorrupt = await restoreSBEOnBootstrap({ config: corruptConfig, logger });
  assert.equal(recoveredCorrupt.restored, true,
    'SBE must recover from cloud when both local database snapshots exist but fail integrity validation.');
  assert.equal(recoveredCorrupt.quarantined.length, 2,
    'Both corrupt local database files must be preserved before cloud restore.');
  assert.deepEqual(await readFile(corruptLocalPath), snapshot,
    'Verified cloud snapshot must replace the invalid primary database.');
  const preserved = await readdir(dirname(corruptLocalPath));
  assert.equal(preserved.filter((name) => name.includes('.corrupt-') && name.endsWith('.sbe')).length, 2,
    'Corrupt primary and backup files must remain available for forensic recovery.');
  console.log('SBE end-to-end smoke passed: cloud restore, valid-local protection, and corrupt-local recovery.');
} finally {
  await service?.stop?.().catch(() => {});
  globalThis.fetch = originalFetch;
  await rm(directory, { recursive: true, force: true });
}
