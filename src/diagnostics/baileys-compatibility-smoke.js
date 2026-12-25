import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  generateWAMessageFromContent,
  makeCacheableSignalKeyStore,
  proto,
  useMultiFileAuthState,
} from '@whiskeysockets/baileys';
import {
  getWebSocketTransportState,
  isPairingCodeEnabled,
  isPairingModeRequested,
  normalizePairingNumber,
  WHATSAPP_KEEP_ALIVE_INTERVAL_MS,
  WHATSAPP_KEEP_ALIVE_TIMEOUT_MS,
} from '../platform/whatsapp/connection.js';
import { loadAuthState } from '../platform/whatsapp/auth.js';
import { sendA2UITest } from '../platform/whatsapp/a2ui.js';
import { createRichMessage, sendRichMessage } from '../platform/whatsapp/rich.js';

const installedPackage = JSON.parse(
  await readFile(join(process.cwd(), 'node_modules/@whiskeysockets/baileys/package.json'), 'utf8'),
);
assert.match(installedPackage.version, /^7\.2\.[24]$/);

for (const [name, value] of Object.entries({
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  generateWAMessageFromContent,
  makeCacheableSignalKeyStore,
  proto,
  useMultiFileAuthState,
})) {
  assert.ok(value, 'Baileys export missing: ' + name);
}
assert.equal(typeof Browsers.ubuntu, 'function');
assert.equal(typeof fetchLatestBaileysVersion, 'function');
assert.equal(typeof makeCacheableSignalKeyStore, 'function');
assert.equal(typeof useMultiFileAuthState, 'function');
assert.equal(typeof proto.Message?.InteractiveMessage?.NativeFlowMessage?.NativeFlowButton?.create, 'function');
assert.equal(typeof proto.Message?.InteractiveMessage?.create, 'function');

assert.equal(normalizePairingNumber('081234567890'), '6281234567890');
assert.equal(isPairingModeRequested({ usePairingCode: true }, { registered: false }), true);
assert.equal(isPairingCodeEnabled(
  { usePairingCode: true, pairingNumber: '081234567890' },
  { registered: false },
), true);
assert.equal(isPairingModeRequested({ usePairingCode: true }, { registered: true }), false);
assert.equal(typeof DisconnectReason.restartRequired, 'number');
assert.equal(WHATSAPP_KEEP_ALIVE_INTERVAL_MS, 30_000,
  'SkyVerse must use the verified Baileys 7.2.3 keep-alive interval explicitly.');
assert.equal(WHATSAPP_KEEP_ALIVE_TIMEOUT_MS, 35_000,
  'Keep-alive timeout must preserve Baileys interval plus its 5-second response window.');
assert.equal(getWebSocketTransportState({ isOpen: true }), 'open');
assert.equal(getWebSocketTransportState({ isConnecting: true }), 'connecting');
assert.equal(getWebSocketTransportState({ isClosed: true, isClosing: true }), 'closed');
assert.equal(getWebSocketTransportState({ isClosing: true }), 'closing');
assert.equal(getWebSocketTransportState(null), 'unavailable');

const authDirectory = await mkdtemp(join(tmpdir(), 'skyverse-baileys-compat-'));
try {
  const auth = await loadAuthState(authDirectory);
  assert.ok(auth.state?.creds, 'Multi-file auth credentials were not initialized');
  assert.ok(auth.state?.keys, 'Multi-file auth keys were not initialized');
  assert.equal(typeof auth.saveCreds, 'function');
  await auth.saveCreds();
} finally {
  await rm(authDirectory, { recursive: true, force: true });
}

const relayed = [];
const socket = {
  user: { id: '6281234567890@s.whatsapp.net' },
  async relayMessage(jid, message, options) {
    relayed.push({ jid, message, options });
  },
};

const testJid = '6281234567890@s.whatsapp.net';
await sendA2UITest(socket, testJid);
assert.equal(relayed.length, 1, 'A2UI interactive message was not relayed');
const interactive = relayed[0].message?.viewOnceMessage?.message?.interactiveMessage;
assert.ok(interactive, 'A2UI InteractiveMessage envelope is missing');
const nativeFlowButtons = interactive.nativeFlowMessage?.buttons ?? [];
assert.equal(nativeFlowButtons.length, 3, 'A2UI NativeFlow button count changed');
assert.deepEqual(
  nativeFlowButtons.map((item) => item.name),
  ['quick_reply', 'single_select', 'cta_url'],
);

const htmlPayload = '<!doctype html><html lang="id"><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'"></head><body><h1>SkyVerse</h1></body></html>';
const richMessage = createRichMessage({ htmlPayload });
await sendRichMessage(socket, testJid, richMessage, { title: 'SkyVerse compatibility test' });
assert.equal(relayed.length, 2, 'Rich Response message was not relayed');
const richEnvelope = relayed[1].message?.botForwardedMessage?.message?.richResponseMessage;
assert.ok(richEnvelope, 'Rich Response protobuf envelope is missing');
assert.ok(richEnvelope.unifiedResponse?.data?.length, 'Rich Response unified payload is empty');

console.log(
  'Baileys compatibility smoke passed: version=' + installedPackage.version
  + ', multi-file auth, pairing helpers, NativeFlow A2UI, and Rich Response.',
);
