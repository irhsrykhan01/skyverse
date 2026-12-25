import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  createJadibotManager,
  normalizeJadibotNumber,
  resolveJadibotAuthPath,
} from '../services/jadibot/manager.js';

assert.equal(normalizeJadibotNumber('081234567890'), '6281234567890');
assert.equal(normalizeJadibotNumber('+62 812-3456-7890'), '6281234567890');
assert.equal(normalizeJadibotNumber('not-a-number'), null);

const originalCwd = process.cwd();
const temporaryRoot = await mkdtemp(join(tmpdir(), 'skyverse-jadibot-smoke-'));
try {
  process.chdir(temporaryRoot);
  const primaryAuthPath = resolve(temporaryRoot, 'sessions', 'whatsapp');
  const primaryMarker = join(primaryAuthPath, 'primary-session-marker.txt');
  await mkdir(primaryAuthPath, { recursive: true });
  await writeFile(primaryMarker, 'primary-session-must-remain-untouched', 'utf8');

  const childAuthPath = resolveJadibotAuthPath('081234567890', './sessions/whatsapp');
  assert.equal(childAuthPath, resolve(temporaryRoot, 'sessions', 'jadibot', '6281234567890'));
  assert.notEqual(childAuthPath, primaryAuthPath);
  assert.throws(
    () => resolveJadibotAuthPath('6281234567890', './sessions/jadibot/6281234567890'),
    /bertabrakan dengan session utama/,
  );
  assert.throws(
    () => resolveJadibotAuthPath('6281234567890', './sessions/jadibot'),
    /bertabrakan dengan session utama/,
  );

  const sentMessages = [];
  const primarySocket = {
    ev: { on() {} },
    sendMessage: async (jid, payload) => {
      sentMessages.push({ jid, payload });
      return { key: { id: 'pairing-message' } };
    },
  };
  const logger = { info() {}, warn() {}, error() {} };
  const manager = createJadibotManager({
    config: { authPath: './sessions/whatsapp', whatsappLogLevel: 'silent' },
    logger,
    createChildEngine: () => ({ attach() {} }),
    connectionFactory: ({ onPairingCode }) => ({
      start: async () => onPairingCode('ABCD1234', '6281234567890'),
      stop: async () => {},
    }),
  });

  manager.setPrimarySocket(primarySocket);
  const result = await manager.add('081234567890', '6280000000000@s.whatsapp.net');
  assert.deepEqual(result, { ok: true, alreadyLinked: false, number: '6281234567890' });
  assert.equal(sentMessages.length, 1);
  assert.equal(sentMessages[0].jid, '6280000000000@s.whatsapp.net');
  assert.match(sentMessages[0].payload.text, /ABCD-1234/);
  assert.equal(manager.getStats().active, 1);
  assert.equal(manager.getStats().configured, 1);
  const manifest = JSON.parse(await readFile(join(temporaryRoot, 'sessions', 'jadibot', 'instances.json'), 'utf8'));
  assert.deepEqual(manifest.sessions.map((item) => item.number), ['6281234567890']);

  const firstAuthPath = resolve(temporaryRoot, 'sessions', 'jadibot', '6281234567890');
  await mkdir(firstAuthPath, { recursive: true });
  await writeFile(join(firstAuthPath, 'creds.json'), 'child-one', 'utf8');
  const removedOne = await manager.remove('081234567890');
  assert.deepEqual(removedOne, { ok: true, removed: true, number: '6281234567890' });
  assert.equal(manager.getStats().active, 0);
  await assert.rejects(readFile(join(firstAuthPath, 'creds.json')), { code: 'ENOENT' });

  const secondNumber = '6281234567891';
  await manager.add(secondNumber, '6280000000000@s.whatsapp.net');
  const secondAuthPath = resolve(temporaryRoot, 'sessions', 'jadibot', secondNumber);
  await mkdir(secondAuthPath, { recursive: true });
  await writeFile(join(secondAuthPath, 'creds.json'), 'child-two', 'utf8');
  const internationalStalePath = resolve(temporaryRoot, 'sessions', 'jadibot', '447700900123');
  await mkdir(internationalStalePath, { recursive: true });
  await writeFile(join(internationalStalePath, 'creds.json'), 'stale-international-session', 'utf8');
  const removedAll = await manager.removeAll();
  assert.deepEqual(removedAll, { ok: true, removed: 1 });
  assert.equal(manager.getStats().active, 0);
  assert.equal(manager.getStats().configured, 0);
  await assert.rejects(readFile(join(secondAuthPath, 'creds.json')), { code: 'ENOENT' });
  await assert.rejects(readFile(join(internationalStalePath, 'creds.json')), { code: 'ENOENT' },
    'removeAll must clean validated international session directory names, not only Indonesian 62-prefix numbers.');
  const emptyManifest = JSON.parse(await readFile(join(temporaryRoot, 'sessions', 'jadibot', 'instances.json'), 'utf8'));
  assert.deepEqual(emptyManifest.sessions, []);
  assert.deepEqual(await manager.list(), []);

  const staleOnlyPath = resolve(temporaryRoot, 'sessions', 'jadibot', '447700900125');
  await mkdir(staleOnlyPath, { recursive: true });
  await writeFile(join(staleOnlyPath, 'creds.json'), 'stale-only', 'utf8');
  const staleOnlyResult = await manager.removeAll();
  assert.deepEqual(staleOnlyResult, { ok: true, removed: 0 });
  await assert.rejects(readFile(join(staleOnlyPath, 'creds.json')), { code: 'ENOENT' },
    'removeAll must clean stale auth directories when the manifest is already empty.');

  const markerContent = await readFile(primaryMarker, 'utf8');
  assert.equal(markerContent, 'primary-session-must-remain-untouched');
  await manager.stopAll();
  assert.equal(await readFile(primaryMarker, 'utf8'), 'primary-session-must-remain-untouched');

  let pairingStartedResolve;
  const pairingStarted = new Promise((resolvePromise) => { pairingStartedResolve = resolvePromise; });
  let childEngineStopped = false;
  const shutdownManager = createJadibotManager({
    config: { authPath: './sessions/whatsapp', whatsappLogLevel: 'silent' },
    logger,
    createChildEngine: () => ({
      attach() {},
      stop: async () => { childEngineStopped = true; },
    }),
    connectionFactory: () => ({
      start: async () => { pairingStartedResolve(); },
      stop: async () => {
        assert.equal(childEngineStopped, true,
          'JadiBot message engine must drain before its WhatsApp socket closes.');
      },
    }),
  });
  const pendingAdd = shutdownManager.add('447700900124', '6280000000000@s.whatsapp.net')
    .then(() => null, (error) => error);
  await pairingStarted;
  const shutdown = shutdownManager.stopAll();
  const shutdownError = await pendingAdd;
  await shutdown;
  assert.match(shutdownError?.message ?? '', /dihentikan/i);
  assert.equal(childEngineStopped, true, 'Child engine must stop before the child connection.');
  const shutdownManifest = JSON.parse(await readFile(join(temporaryRoot, 'sessions', 'jadibot', 'instances.json'), 'utf8'));
  assert.ok(shutdownManifest.sessions.some((item) => item.number === '447700900124'),
    'Shutdown during pairing must preserve the manifest entry and auth directory for recovery.');
  console.log('JadiBot smoke test passed: serialized manifest operations, shutdown-safe pairing, international cleanup, and primary session preservation.');
} finally {
  process.chdir(originalCwd);
  await rm(temporaryRoot, { recursive: true, force: true });
}
