import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createDatabase } from '../database/database.js';
import { migrateEconomySchema } from '../economy/schema.js';
import { migrateBanSchema, canonicalPhoneJid, isBanned, shouldBlockBannedSender } from '../security/bans.js';
import { createCommandRegistry } from '../commands/registry.js';
import { formatAfkDuration } from '../commands/general/afklist.js';
import { validateFeedback, submitFeedback } from '../services/user-feedback.js';
import { parseChannelReference, command as chinfoCommand } from '../commands/system/chinfo.js';
import { command as banCommand } from '../commands/owner/ban.js';
import { command as unbanCommand } from '../commands/owner/unban.js';
import changelog from '../data/changelog.json' with { type: 'json' };

const root = await mkdtemp(join(tmpdir(), 'skyverse-stage3-smoke-'));
let database;
const owner = '628999999999@s.whatsapp.net';
const user = '628111111111@s.whatsapp.net';
const lid = '111111111111111@lid';
const group = '120363000000000001@g.us';
const repositories = {
  users: {
    getPhoneJidByLid(value) { return value === lid ? user : null; },
    getIdentityMapping(value) { return value === lid ? { pn_jid: user } : null; },
  },
};
const sent = [];
const socket = {
  user: { id: '628777777777:1@s.whatsapp.net' },
  async sendMessage(jid, payload) {
    if (this.failNext) { this.failNext = false; throw new Error('mock send failed'); }
    sent.push({ jid, payload });
    return { key: { id: 'mock-' + sent.length } };
  },
};
const baseContext = () => ({
  socket, repositories, economy: { database }, config: { ownerNumber: '628999999999' },
  senderJid: user, senderPhoneJid: user, senderNumber: '628111111111',
  user: { push_name: 'Tester' }, message: { pushName: 'Tester', message: { extendedTextMessage: { contextInfo: {} } } },
  chatId: group, chatType: 'group', isGroup: true, isPrivate: false, isOwner: false,
  parsed: { args: [], rawArgs: '' },
  async reply(value) { sent.push({ jid: group, payload: { text: String(value) } }); },
  async getGroupMetadata() { return { subject: 'Smoke Group' }; },
});

try {
  database = await createDatabase(join(root, 'stage3.sqlite'), { info() {}, warn() {}, error() {} });
  migrateEconomySchema(database);
  const execStatements = [];
  const migrationDatabase = {
    exec(sql, params) {
      execStatements.push(String(sql));
      assert.equal((String(sql).match(/;/g) ?? []).length, 0, 'Each database.exec call must contain one SQL statement only.');
      return database.exec(sql, params);
    },
    get: (...args) => database.get(...args),
    all: (...args) => database.all(...args),
    transaction: (callback) => database.transaction(callback),
  };
  migrateBanSchema(migrationDatabase);
  assert.ok(database.get("SELECT 1 FROM schema_migrations WHERE migration_id='security.banned-users.v1'"));
  assert.ok(database.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='banned_users'"));
  assert.ok(execStatements.some((sql) => sql.startsWith('CREATE TABLE IF NOT EXISTS banned_users')));
  assert.ok(execStatements.some((sql) => sql.startsWith('CREATE INDEX IF NOT EXISTS idx_banned_users_banned_at')));
  assert.ok(execStatements.every((sql) => !sql.includes(';')), 'No database.exec call may contain multiple SQL statements.');
  const appliedBefore = database.get("SELECT applied_at FROM schema_migrations WHERE migration_id='economy.schema.v5.game-rules'");
  migrateBanSchema(database);
  assert.equal(database.get("SELECT applied_at FROM schema_migrations WHERE migration_id='economy.schema.v5.game-rules'")?.applied_at, appliedBefore?.applied_at,
    'Previously applied economy migration must remain untouched.');

  assert.equal(canonicalPhoneJid('08 111-111-111', repositories), user);
  assert.equal(canonicalPhoneJid(lid, repositories), user);
  database.exec('INSERT INTO banned_users(user_jid,reason,banned_by,banned_at) VALUES(?,?,?,?)', [user, 'test', owner, Date.now()]);
  assert.equal(isBanned(database, user), true);
  assert.equal(shouldBlockBannedSender({ database, senderJid: lid, senderPhoneJid: null, repositories, identity: { isOwner: () => false } }), true);
  assert.equal(shouldBlockBannedSender({ database, senderJid: owner, senderPhoneJid: owner, repositories, identity: { isOwner: () => true } }), false);
  assert.equal(isBanned(undefined, user), false, 'Missing database must not block a sender.');
  assert.equal(isBanned({ get: () => undefined }, user), false, 'A database without the ban table must not block a sender.');
  assert.equal(shouldBlockBannedSender({}), false, 'Minimal message contexts without sender/database must pass the early gate.');

  const banCtx = baseContext();
  banCtx.senderJid = owner;
  banCtx.senderPhoneJid = owner;
  banCtx.senderNumber = owner.split('@')[0];
  banCtx.isOwner = true;
  banCtx.parsed = { args: ['08111111111'], rawArgs: '08111111111 test' };
  await banCommand.execute(banCtx);
  assert.equal(database.get('SELECT reason FROM banned_users WHERE user_jid=?', [user]).reason, 'test');
  banCtx.parsed = { args: ['628999999999'], rawArgs: '628999999999' };
  await banCommand.execute(banCtx);
  assert.ok(sent.at(-1).payload.text.includes('Owner'));
  const selfBanCtx = baseContext();
  selfBanCtx.parsed = { args: ['628111111111'], rawArgs: '628111111111' };
  await banCommand.execute(selfBanCtx);
  assert.ok(sent.at(-1).payload.text.includes('akun sendiri'));
  banCtx.parsed = { args: ['628777777777'], rawArgs: '628777777777' };
  await banCommand.execute(banCtx);
  assert.ok(sent.at(-1).payload.text.includes('Akun bot'));
  banCtx.message.message.extendedTextMessage.contextInfo.mentionedJid = [lid];
  banCtx.parsed = { args: [], rawArgs: '' };
  await banCommand.execute(banCtx);
  assert.equal(database.get('SELECT user_jid FROM banned_users WHERE user_jid=?', [user]).user_jid, user);
  const unbanCtx = baseContext();
  unbanCtx.senderJid = owner;
  unbanCtx.senderPhoneJid = owner;
  unbanCtx.senderNumber = owner.split('@')[0];
  unbanCtx.isOwner = true;
  unbanCtx.message.message.extendedTextMessage.contextInfo.mentionedJid = [lid];
  unbanCtx.parsed = { args: [], rawArgs: '' };
  await unbanCommand.execute(unbanCtx);
  assert.equal(isBanned(database, user), false);
  banCtx.message.message.extendedTextMessage.contextInfo.mentionedJid = [];
  banCtx.message.message.extendedTextMessage.contextInfo.participant = lid;
  banCtx.parsed = { args: [], rawArgs: 'dibutuhkan untuk pengujian' };
  await banCommand.execute(banCtx);
  assert.equal(database.get('SELECT reason FROM banned_users WHERE user_jid=?', [user]).reason, 'dibutuhkan untuk pengujian', 'Reply-based ban must preserve the full optional reason.');
  unbanCtx.message.message.extendedTextMessage.contextInfo.mentionedJid = [];
  unbanCtx.message.message.extendedTextMessage.contextInfo.participant = lid;
  unbanCtx.parsed = { args: [], rawArgs: '' };
  await unbanCommand.execute(unbanCtx);
  assert.equal(isBanned(database, user), false, 'Reply-based unban must work without command arguments.');

  assert.equal(formatAfkDuration(30_000), '< 1m');
  assert.equal(formatAfkDuration(8 * 60_000), '8m');
  assert.equal(formatAfkDuration(72 * 60_000), '1j 12m');
  assert.equal(formatAfkDuration(26 * 60 * 60_000), '1h 2j');
  database.exec('INSERT INTO users(jid,number,push_name,is_bot,created_at,updated_at,coins) VALUES(?,?,?,?,?,?,?)', [user,'628111111111','Tester',0,Date.now(),Date.now(),100]);
  database.exec('INSERT INTO economy_group_members(group_jid,user_jid,last_seen_at) VALUES(?,?,?)', [group,lid,Date.now()]);
  database.exec('INSERT INTO settings(scope,scope_id,key,value,updated_at) VALUES(?,?,?,?,?)', ['user',lid,'user.afk',JSON.stringify({enabled:true,pn_jid:user,reason:'Istirahat',startedAt:Date.now()-8*60000}),Date.now()]);
  const registry = await createCommandRegistry();
  const afkCommand = registry.resolve('afklist');
  const afkCtx = baseContext();
  await afkCommand.execute(afkCtx);
  assert.ok(sent.at(-1).payload.text.includes('Istirahat'));
  assert.ok(!sent.at(-1).payload.text.includes('@lid'));
  database.exec('DELETE FROM settings WHERE scope=? AND scope_id=? AND key=?', ['user',lid,'user.afk']);
  await afkCommand.execute(afkCtx);
  assert.ok(sent.at(-1).payload.text.includes('Tidak ada anggota'));
  afkCtx.isGroup = false;
  await afkCommand.execute(afkCtx);
  assert.ok(sent.at(-1).payload.text.includes('hanya dapat digunakan di grup'));

  assert.equal(Array.isArray(changelog), true);
  assert.equal(changelog.length, 3);
  const changelogCommand = registry.resolve('changelog');
  const changeCtx = baseContext();
  changeCtx.parsed = { args: [], rawArgs: '' };
  await changelogCommand.execute(changeCtx);
  assert.ok(sent.at(-1).payload.text.includes('Tahap 3'));
  assert.ok(!sent.at(-1).payload.text.includes('\\n'));
  changeCtx.parsed = { args: ['2'], rawArgs: '2' };
  await changelogCommand.execute(changeCtx);
  assert.ok(sent.at(-1).payload.text.includes('Tahap 2'));
  assert.ok(!sent.at(-1).payload.text.includes('Tahap 1'));

  assert.equal(validateFeedback('').reason, 'minimal');
  assert.equal(validateFeedback('abcd').reason, 'minimal');
  assert.equal(validateFeedback('x'.repeat(701)).reason, 'maximum');
  assert.equal(validateFeedback('Bug terjadi').ok, true);
  const reportCtx = baseContext();
  reportCtx.parsed = { rawArgs: 'Bug terjadi saat menjalankan command.' };
  await submitFeedback(reportCtx, 'report');
  assert.equal(sent.at(-2).jid, owner);
  assert.ok(sent.at(-2).payload.text.includes('+628111111111'));
  assert.ok(!sent.at(-2).payload.text.includes('@lid'));
  await submitFeedback(reportCtx, 'report');
  assert.ok(sent.at(-1).payload.text.includes('Tunggu'));
  reportCtx.parsed = { rawArgs: 'Saran fitur baru untuk bot.' };
  await submitFeedback(reportCtx, 'request');
  assert.equal(sent.at(-2).jid, owner);
  await submitFeedback(reportCtx, 'request');
  assert.ok(sent.at(-1).payload.text.includes('Tunggu'), 'Request cooldown must be independent and persistent by type.');
  const noOwnerCtx = baseContext();
  noOwnerCtx.config = { ownerNumber: '' };
  noOwnerCtx.parsed = { rawArgs: 'Laporan tanpa konfigurasi Owner.' };
  await submitFeedback(noOwnerCtx, 'report');
  assert.ok(sent.at(-1).payload.text.includes('belum dikonfigurasi'));
  database.exec('DELETE FROM economy_cooldowns WHERE user_jid=? AND cooldown_key=?', [user,'report_cooldown']);
  socket.failNext = true;
  reportCtx.parsed = { rawArgs: 'Laporan mock gagal dikirim.' };
  await submitFeedback(reportCtx, 'report');
  assert.ok(sent.at(-1).payload.text.includes('belum dapat dikirim'));
  assert.equal(database.get('SELECT 1 FROM economy_cooldowns WHERE user_jid=? AND cooldown_key=?', [user,'report_cooldown']), undefined);

  assert.deepEqual(parseChannelReference('https://whatsapp.com/channel/Abcde_123'), { type: 'invite', value: 'Abcde_123' });
  assert.deepEqual(parseChannelReference('120363000000000001@newsletter'), { type: 'jid', value: '120363000000000001@newsletter' });
  assert.equal(parseChannelReference('not-a-channel'), null);
  const channelCtx = baseContext();
  channelCtx.parsed = { args: [], rawArgs: '' };
  channelCtx.newsletter = { getSaved: () => ({ id: '120363000000000001@newsletter' }) };
  socket.newsletterMetadata = async () => ({ id: '120363000000000001@newsletter', name: 'SkyVerse', subscribers: 123, description: 'Channel resmi', verification: 'VERIFIED' });
  await chinfoCommand.execute(channelCtx);
  assert.ok(sent.at(-1).payload.text.includes('SkyVerse'));
  socket.newsletterMetadata = async () => ({ id: '120363000000000001@newsletter' });
  await chinfoCommand.execute(channelCtx);
  assert.ok(sent.at(-1).payload.text.includes('Nama: -'));
  channelCtx.newsletter = { getSaved: () => null };
  await chinfoCommand.execute(channelCtx);
  assert.ok(sent.at(-1).payload.text.includes('belum diatur'));
  channelCtx.parsed = { args: ['https://whatsapp.com/channel/Abcde_123'], rawArgs: 'https://whatsapp.com/channel/Abcde_123' };
  socket.newsletterMetadata = async () => { throw new Error('private channel'); };
  await chinfoCommand.execute(channelCtx);
  assert.ok(sent.at(-1).payload.text.includes('tidak ditemukan'));

  const visible = registry.all({ includeHidden: false });
  assert.equal(visible.length, 156, 'Total Command must be exactly 156.');
  for (const name of ['ban','unban','afklist','changelog','report','request','chinfo']) assert.ok(registry.resolve(name), 'Missing .' + name);
  const expected = { owner: ['ban','unban'], general: ['afklist','changelog','report','request'], system: ['chinfo'] };
  for (const [category,names] of Object.entries(expected)) {
    const actual = visible.filter((item)=>item.category===category && names.includes(item.name)).map((item)=>item.name);
    assert.deepEqual(actual,names);
  }
  assert.equal(new Set(visible.map((item)=>item.name)).size, 156);
  console.log('Stage 3 owner/general/system smoke tests passed: ban gate, AFK reuse, changelog, feedback cooldowns, newsletter metadata, and 156 commands.');
} finally {
  await database?.close?.();
  await rm(root, { recursive: true, force: true });
}
