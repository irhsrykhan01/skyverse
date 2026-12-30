import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { resolveUserDisplay, formatWhatsAppMention } from '../security/user-display.js';
import { createDatabase } from '../database/database.js';
import { createRepositories } from '../database/repositories.js';
import { command as leaderboardCommand } from '../commands/user/leaderboard.js';
import { command as profileCommand } from '../commands/user/profile.js';
import { command as transactionsCommand } from '../commands/economy/transactions.js';

const sourceRoot = fileURLToPath(new URL('../', import.meta.url));
const projectRoot = fileURLToPath(new URL('../../', import.meta.url));
const knownLid = '120788002808007@lid';

const named = resolveUserDisplay({ jid: knownLid, pushName: '  Nama\n   Bersih  ' });
assert.equal(named.label, 'Nama Bersih');
assert.equal(named.label.includes('\n'), false);
assert.equal(named.label.includes(knownLid), false);

const mapped = resolveUserDisplay({
  jid: knownLid,
  lidMapping: { pn_jid: '6281234567890@s.whatsapp.net' },
});
assert.equal(mapped.label, '+62 8123-4567-890');
assert.equal(mapped.label.includes('120788002808007'), false);
assert.equal(formatWhatsAppMention('6281234567890@s.whatsapp.net'), '@6281234567890');
assert.equal(formatWhatsAppMention(knownLid), null);

const unknown = resolveUserDisplay({ jid: knownLid });
assert.equal(unknown.label, 'Pengguna ••8007');
assert.equal(unknown.label.includes('120788002808007'), false);
assert.equal(unknown.label.startsWith('@'), false);

const leaderboardMessages = [];
await leaderboardCommand.execute({
  chatId: 'anti-lid-test@g.us',
  economy: { leaderboard: () => [
    { jid: knownLid, push_name: 'Nama Leader', coins: 1000100 },
    { jid: '120788002808008@lid', push_name: '', coins: 25 },
  ] },
  reply: async (text) => leaderboardMessages.push(text),
});
assert.match(leaderboardMessages[0], /Nama Leader — 1\.000\.100/);
assert.match(leaderboardMessages[0], /Pengguna ••8008 — 25/);
assert.equal(leaderboardMessages[0].includes('120788002808007'), false);
assert.equal(leaderboardMessages[0].includes('120788002808008'), false);

const profileMessages = [];
await profileCommand.execute({
  senderJid: knownLid,
  message: { pushName: 'Nama Profil' },
  repositories: {
    users: { get: () => ({ jid: knownLid, push_name: 'Nama Profil', number: '6281234567890', created_at: 1 }) },
    commands: { userCommandUsage: () => 1000100 },
    settings: { get: () => null },
  },
  premium: { getByJid: () => null, getByNumber: () => null },
  reply: async (text) => profileMessages.push(text),
});
assert.match(profileMessages[0], /Nama Profil/);
assert.match(profileMessages[0], /1\.000\.100/);
assert.equal(profileMessages[0].includes('120788002808007'), false);

const transactionMessages = [];
await transactionsCommand.execute({
  senderJid: '628111111111@s.whatsapp.net',
  message: { pushName: 'Pengirim' },
  economy: {
    getWallet: () => ({ coinUnlimited: false }),
    history: () => [{
      type: 'transfer_out', amount: 1000100, balance_after: 0,
      reason: knownLid, created_at: Date.now(),
    }],
  },
  reply: async (text) => transactionMessages.push(text),
});
assert.match(transactionMessages[0], /1\.000\.100/);
assert.match(transactionMessages[0], /Ke Pengguna ••8007/);
assert.equal(transactionMessages[0].includes('120788002808007'), false);

const databaseRoot = await mkdtemp(join(tmpdir(), 'skyverse-anti-lid-'));
let database;
try {
  database = await createDatabase(join(databaseRoot, 'anti-lid.sqlite'), { info() {}, warn() {}, error() {}, debug() {} });
  const repositories = createRepositories(database);
  const legacyJid = '120788002808007@lid';
  repositories.users.upsert({ jid: legacyJid, phoneJid: '6281234567890@s.whatsapp.net', pushName: 'Legacy Name' });
  database.exec('UPDATE users SET coins = ?, xp = ?, is_premium = ?, premium_until = ? WHERE jid = ?',
    [1000100, 7654321, 1, 1999999999999, legacyJid]);
  const before = database.get('SELECT jid, number, push_name, coins, xp, is_premium, premium_until FROM users WHERE jid = ?', [legacyJid]);
  assert.equal(repositories.users.upsertIdentityMapping({
    lid: legacyJid, pnJid: '6281234567890@s.whatsapp.net', displayName: 'Legacy Name',
  }), true);
  const after = database.get('SELECT jid, number, push_name, coins, xp, is_premium, premium_until FROM users WHERE jid = ?', [legacyJid]);
  assert.deepEqual(after, before, 'Identity mapping must not mutate legacy wallet or Premium columns.');
  assert.equal(database.get('SELECT COUNT(*) AS count FROM users WHERE jid = ?', [legacyJid]).count, 1,
    'Identity mapping must not duplicate the legacy user row.');
  assert.equal(database.get('SELECT COUNT(*) AS count FROM user_identity_mappings WHERE lid = ?', [legacyJid]).count, 1,
    'Identity mapping must be idempotent for one LID.');
  assert.equal(database.integrityCheck().ok, true, 'Anti-LID fixture database integrity must remain valid.');
} finally {
  if (database) await database.close().catch(() => {});
  await rm(databaseRoot, { recursive: true, force: true });
}

async function walk(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await walk(path));
    else if (entry.isFile() && entry.name.endsWith('.js')) files.push(path);
  }
  return files;
}

const scanned = [];
const violations = [];
const rawMentionTemplate = /@\$\{[^}\n]{0,180}\.split\(['"]@['"]\)\[0\]/g;
const rawMentionConcat = /['"]@['"]\s*\+\s*[^;\n]{0,180}\.split\(['"]@['"]\)\[0\]/g;
const rawLidText = /['"`]@\d{10,16}['"`]/g;

for (const path of await walk(sourceRoot)) {
  const sourcePath = relative(sourceRoot, path);
  if (sourcePath.startsWith('diagnostics/')) continue;
  const source = await readFile(path, 'utf8');
  scanned.push(relative(projectRoot, path));
  for (const [pattern, label] of [
    [rawMentionTemplate, 'raw @jid template display'],
    [rawMentionConcat, 'raw @jid concatenated display'],
  ]) {
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(source))) {
      const line = source.slice(0, match.index).split('\n').length;
      violations.push(relative(projectRoot, path) + ':' + line + ' ' + label);
    }
  }
  rawLidText.lastIndex = 0;
  let lidMatch;
  while ((lidMatch = rawLidText.exec(source))) {
    const lineStart = source.lastIndexOf('\n', lidMatch.index) + 1;
    const lineEnd = source.indexOf('\n', lidMatch.index);
    const lineText = source.slice(lineStart, lineEnd < 0 ? source.length : lineEnd);
    const isNumericJid = /^['"`]@\d{10,16}['"`]$/i.test(lidMatch[0]);
    const isUserFacingLid = /(?:text|caption|reply|sendMessage|push)/i.test(lineText)
      && !/(?:endsWith|includes|RegExp|\.test\()/i.test(lineText);
    if (isNumericJid || isUserFacingLid) {
      const line = source.slice(0, lidMatch.index).split('\n').length;
      violations.push(relative(projectRoot, path) + ':' + line + ' literal raw LID/number display');
    }
  }
}
assert.deepEqual(violations, [], 'Static anti-LID display scan failed:\n' + violations.join('\n'));
assert.ok(scanned.includes('src/message/engine.js'));
console.log('Anti-LID global smoke passed: pushName sanitization, PN mapping, unknown-LID fallback, leaderboard/profile/transactions, 1.000.100 formatting, legacy DB preservation, and static scan of ' + scanned.length + ' source files.');
