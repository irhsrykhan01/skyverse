import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createDatabase } from '../database/database.js';
import { createRepositories } from '../database/repositories.js';
import { createAfkService, deliverAfkForward } from '../services/afk.js';
import { command as afkCommand } from '../commands/user/afk.js';
import { getContextInfos, getMentionedJids, isViewOnceMessage } from '../message/engine.js';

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
  assert.equal(afk.get({ senderJid: lid })?.enabled, true,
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
  assert.equal(isViewOnceMessage({ message: { imageMessage: { isViewOnce: true } } }), true);
  assert.equal(isViewOnceMessage({ message: { ephemeralMessage: {
    message: { viewOnceMessageV2: { message: { imageMessage: {} } } },
  } } }), true);
  assert.equal(isViewOnceMessage({ message: { conversation: 'pesan biasa' } }), false);
  const mentionJid = '6281999999999@s.whatsapp.net';
  assert.deepEqual(getMentionedJids({
    message: { extendedTextMessage: { text: 'tag @user', contextInfo: { mentionedJid: [mentionJid] } } },
  }), [mentionJid], 'Text mentions must be extracted from contextInfo.');
  assert.deepEqual(getMentionedJids({
    message: { imageMessage: { caption: 'caption @user', contextInfo: { mentionedJid: [mentionJid] } } },
  }), [mentionJid], 'Media caption mentions must be extracted.');
  assert.deepEqual(getMentionedJids({
    message: { ephemeralMessage: { message: {
      extendedTextMessage: { text: 'ephemeral @user', contextInfo: { mentionedJid: [mentionJid] } },
    } } },
  }), [mentionJid], 'Ephemeral-wrapped mentions must be extracted.');
  const replyContext = getContextInfos({
    message: { extendedTextMessage: { text: 'reply', contextInfo: {
      stanzaId: 'quoted-message', participant: lid, participantAlt: pn,
    } } },
  });
  assert.equal(replyContext.length, 1);
  assert.equal(replyContext[0].participant, lid, 'Reply participant LID must be retained.');
  assert.equal(replyContext[0].participantAlt, pn, 'Reply participant PN alternate must be retained.');


  // PM delivery is exercised against a mock socket only; no WhatsApp account is used.
  const sent = [];
  const mockSocket = {
    async sendMessage(destination, payload) {
      sent.push({ destination, payload });
      return { key: { id: 'mock-message-' + sent.length } };
    },
  };
  const header = '📩 PESAN SAAT KAMU AFK\nDari: Pengirim Tes\nGrup: Grup Smoke\nWaktu: 30 Des 2026 09.00 WIB';
  const multiline = 'Baris pertama\nBaris kedua\n\nBaris keempat';
  assert.equal(await deliverAfkForward({
    socket: mockSocket, phoneJid: pn, header, summary: multiline,
  }), true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].destination, pn);
  assert.equal(sent[0].payload.text, header + '\n\n' + multiline,
    'The PM text must preserve the full multiline body without escaped slash-n text.');

  sent.length = 0;
  const viewOnceMessage = { message: { imageMessage: { viewOnce: true } } };
  await deliverAfkForward({
    socket: mockSocket, phoneJid: pn, header, summary: '[Gambar] caption',
    viewOnce: true, mediaEntry: ['imageMessage', 'Gambar'],
    shouldForwardMedia: true, message: viewOnceMessage,
  });
  assert.equal(sent.length, 1, 'View-once must send exactly one text notification.');
  assert.equal(sent[0].destination, pn);
  assert.match(sent[0].payload.text, /tidak diteruskan ke PM demi privasi/);
  assert.equal(sent.some((entry) => entry.payload.forward), false,
    'View-once media must never be forwarded as a permanent media message.');

  sent.length = 0;
  const mediaMessage = { message: { imageMessage: { caption: 'Caption gambar' } } };
  await deliverAfkForward({
    socket: mockSocket, phoneJid: pn, header, summary: '[Gambar] Caption gambar',
    mediaEntry: ['imageMessage', 'Gambar'], shouldForwardMedia: true, message: mediaMessage,
  });
  assert.equal(sent.length, 2, 'Ordinary media sends a text summary and one safe forward.');
  assert.equal(sent[0].destination, pn);
  assert.match(sent[0].payload.text, /Caption gambar/);
  assert.equal(sent[1].destination, pn);
  assert.equal(sent[1].payload.forward, mediaMessage);

  sent.length = 0;
  await assert.rejects(
    deliverAfkForward({ socket: mockSocket, phoneJid: lid, header, summary: 'no PN' }),
    /resolved WhatsApp PN JID/,
    'An unresolved LID must never be used as a PM destination.',
  );
  assert.equal(sent.length, 0, 'Invalid PM destinations must not call sendMessage.');


  const enginePath = fileURLToPath(new URL('../message/engine.js', import.meta.url));
  const engineSource = await readFile(enginePath, 'utf8');
  const afkSource = await readFile(fileURLToPath(new URL('../services/afk.js', import.meta.url)), 'utf8');
  assert.match(engineSource, /const AFK_PM_COOLDOWN_MS = 45_000/);
  assert.match(engineSource, /const AFK_GROUP_NOTICE_COOLDOWN_MS = 20_000/);
  assert.match(engineSource, /const MAX_AFK_FORWARD_PER_SESSION = 12/);
  assert.match(engineSource, /deliverAfkForward\(\{/);
  assert.match(afkSource, /await socket\.sendMessage\(phoneJid, \{\s*text: header/);
  assert.match(afkSource, /if \(viewOnce\)\s*\{[\s\S]*?tidak diteruskan ke PM demi privasi/);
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
