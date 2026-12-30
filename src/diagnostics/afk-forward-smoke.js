import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createDatabase } from '../database/database.js';
import { createRepositories } from '../database/repositories.js';
import { createAfkService } from '../services/afk.js';
import { command as afkCommand } from '../commands/user/afk.js';
import { isViewOnceMessage } from '../message/engine.js';

const root = await mkdtemp(join(tmpdir(), 'skyverse-afk-forward-'));
const databasePath = join(root, 'afk.sqlite');
const logger = { info() {}, debug() {}, warn() {}, error() {} };
const lid = '120788002808007@lid';
const pn = '6281234567890@s.whatsapp.net';
const group = '120363000000000000@g.us';
let database;

try {
  database = await createDatabase(databasePath, logger);
  let repositories = createRepositories(database);
  repositories.users.upsertIdentityMapping({ lid, pnJid: pn, displayName: 'User AFK' });

  const commandReplies = [];
  const commandContext = {
    senderJid: lid,
    senderPhoneJid: pn,
    parsed: { rawArgs: 'makan dulu\nsebentar ya' },
    repositories,
    reply: async (text) => commandReplies.push(text),
  };
  await afkCommand.execute(commandContext);

  const afk = createAfkService(repositories);
  const state = afk.get({ senderJid: pn });
  assert.ok(state, '.afk must persist an enabled AFK session.');
  assert.equal(state.reason, 'makan dulu\nsebentar ya', 'AFK reason must preserve multiline text.');
  assert.ok(state.aliases.includes(lid) && state.aliases.includes(pn),
    'LID and PN aliases must belong to the same AFK session.');
  assert.equal(commandReplies.length, 1);
  assert.match(commandReplies[0], /AFK aktif/);
  assert.ok(!afk.get({ senderJid: lid })?.enabled === false || afk.get({ senderJid: lid })?.enabled,
    '.afk must not clear its own session.');

  // Session data must survive closing and reopening the SQLite database.
  await database.close();
  database = await createDatabase(databasePath, logger);
  repositories = createRepositories(database);
  const persistedAfk = createAfkService(repositories);
  const persisted = persistedAfk.get({ senderJid: pn });
  assert.ok(persisted, 'AFK status must survive SQLite reopen.');
  assert.equal(persisted.userId, lid);
  assert.equal(persisted.reason, 'makan dulu\nsebentar ya');

  // LID -> PN resolution is required before a PM destination can be used.
  assert.equal(repositories.users.getPhoneJidByLid(lid), pn);
  assert.equal(repositories.users.getLidByPhoneJid(pn), lid);

  // The session-wide PM cap is reserved synchronously and cannot be exceeded.
  for (let index = 0; index < 12; index += 1) {
    assert.equal(persistedAfk.reserveForward({ senderJid: pn }, persistedAfk.get({ senderJid: lid }), 12), true,
      'Each of the first 12 PM reservations must succeed.');
  }
  assert.equal(persistedAfk.reserveForward({ senderJid: pn }, persistedAfk.get({ senderJid: lid }), 12), false,
    'The 13th PM reservation must be rejected.');
  assert.equal(persistedAfk.get({ senderJid: lid }).forwardedCount, 12);

  // Failed, cooldown-blocked, unresolved, and over-cap messages share the
  // persistent per-session recap queue; multiline text is retained verbatim.
  const missedText = '[Gagal dikirim ke PM] Baris pertama\nBaris kedua\n\nBaris keempat';
  assert.equal(persistedAfk.recordMissed(persisted, {
    chatId: group,
    senderJid: '6281111111111@s.whatsapp.net',
    senderName: 'Pengirim Tes',
    groupName: 'Grup Smoke',
    summary: missedText,
    createdAt: Date.now(),
  }), true);
  const recap = persistedAfk.getMissed(persisted);
  assert.equal(recap.length, 1);
  assert.equal(recap[0].summary, missedText, 'AFK recap must preserve multiline message content.');
  assert.equal(recap[0].sender_name, 'Pengirim Tes');
  assert.equal(recap[0].group_name, 'Grup Smoke');

  // A view-once marker is recognized through direct media, nested wrappers,
  // and ephemeralMessage. No media bytes are needed in this test.
  assert.equal(isViewOnceMessage({ message: { imageMessage: { viewOnce: true } } }), true);
  assert.equal(isViewOnceMessage({ message: { videoMessage: { viewOnce: true } } }), true);
  assert.equal(isViewOnceMessage({ message: { ephemeralMessage: {
    message: { viewOnceMessageV2: { message: { imageMessage: {} } } },
  } } }), true);
  assert.equal(isViewOnceMessage({ message: { conversation: 'pesan biasa' } }), false);

  const enginePath = fileURLToPath(new URL('../message/engine.js', import.meta.url));
  const engineSource = await readFile(enginePath, 'utf8');
  assert.match(engineSource, /const AFK_PM_COOLDOWN_MS = 45_000/);
  assert.match(engineSource, /const AFK_GROUP_NOTICE_COOLDOWN_MS = 20_000/);
  assert.match(engineSource, /const MAX_AFK_FORWARD_PER_SESSION = 12/);
  assert.match(engineSource, /await socket\.sendMessage\(phoneJid, \{\s*text: header/);
  assert.match(engineSource, /if \(viewOnce\)\s*\{[\s\S]*?tidak diteruskan ke PM demi privasi/);
  assert.match(engineSource, /afk\.recordMissed\(state, \{ \.\.\.inboxEntry, summary: '\[PM tidak tersedia\] '/);
  assert.match(engineSource, /afk\.recordMissed\(state, \{ \.\.\.inboxEntry, summary: '\[Gagal dikirim ke PM\] '/);
  assert.match(engineSource, /getContextInfos\(message\)/);
  assert.match(engineSource, /mentionedJid/);
  assert.match(engineSource, /info\?\.participantAlt/);
  assert.match(engineSource, /pmNote = pmSent \? ' \(pesan telah diteruskan ke PM\)' : ''/);
  assert.match(engineSource, /timeZone: 'Asia\/Jakarta'/);
  assert.match(engineSource, /if \(content\?\.protocolMessage \|\| content\?\.reactionMessage \|\| message\?\.messageStubType != null\) return/);
  assert.match(engineSource, /if \(ownAfk && !isAfkCommand\)/);
  assert.match(engineSource, /afk\.clearMissed\(ownAfk\)/);

  console.log('AFK forward smoke passed: persistent .afk session, multiline reason and recap, LID/PN identity, 12-message cap, viewOnce detection, PM fallback invariants, WIB timestamp, and non-user-event exclusions.');
} finally {
  if (database) await database.close().catch(() => {});
  await rm(root, { recursive: true, force: true });
}
