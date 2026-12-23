import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../config/env.js';
import { createSBE, restoreSBEOnBootstrap } from '../backup/sbe.js';

const logger = {
  info() {},
  warn() {},
  error() {},
};

const disabledConfig = loadConfig({});
assert.equal(disabledConfig.sbeEnabled, false, 'SBE must remain disabled by default.');
assert.equal(disabledConfig.sbeIntervalMs, 6 * 60 * 60 * 1000, 'Default SBE interval must be six hours.');
const disabled = createSBE({ config: disabledConfig, database: {}, logger });
assert.equal(disabled.getStatus().enabled, false, 'Disabled SBE status is incorrect.');
await assert.rejects(disabled.backupNow(), /SBE belum aktif/i);

const directory = await mkdtemp(join(tmpdir(), 'skyverse-sbe-smoke-'));
try {
  const databasePath = join(directory, 'skyverse.sqlite');
  await writeFile(databasePath, 'existing-local-database');
  const enabledWithoutCredentials = loadConfig({
    SBE_ENABLED: 'true',
    DATABASE_PATH: databasePath,
  });
  const restore = await restoreSBEOnBootstrap({ config: enabledWithoutCredentials, logger });
  assert.equal(restore.reason, 'local-data-exists', 'SBE must never overwrite an existing local database.');
  const incomplete = createSBE({ config: enabledWithoutCredentials, database: {}, logger });
  await incomplete.start();
  assert.match(incomplete.getStatus().lastError, /B2_KEY_ID/);
  await assert.rejects(incomplete.backupNow(), /B2_KEY_ID/);
} finally {
  await rm(directory, { recursive: true, force: true });
}

console.log('SBE smoke passed.');