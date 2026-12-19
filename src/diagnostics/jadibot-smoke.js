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

  const markerContent = await readFile(primaryMarker, 'utf8');
  assert.equal(markerContent, 'primary-session-must-remain-untouched');
  await manager.stopAll();
  assert.equal(await readFile(primaryMarker, 'utf8'), 'primary-session-must-remain-untouched');
  console.log('JadiBot smoke test passed: isolated auth path, private pairing delivery, and primary session preservation.');
} finally {
  process.chdir(originalCwd);
  await rm(temporaryRoot, { recursive: true, force: true });
}
