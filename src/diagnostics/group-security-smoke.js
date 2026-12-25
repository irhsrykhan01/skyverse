import assert from 'node:assert/strict';
import { createGroupModerationService, groupModerationDefaults, isGroupModerationEnabled, shouldBlockGroupMessage } from '../services/group-moderation.js';
import { createGroupWarningService, kickAfterWarningLimit, GROUP_WARNING_LIMIT } from '../services/group-warnings.js';
import { command as antibadwordCommand } from '../commands/group/antibadword.js';
import { command as badwordCommand } from '../commands/group/badword.js';

const store = new Map();
const repositories = { settings: {
  get(scope, scopeId, key, fallback = null) { return store.get([scope, scopeId, key].join(':')) ?? fallback; },
  set(scope, scopeId, key, value) { store.set([scope, scopeId, key].join(':'), String(value)); },
} };
let clock = 10_000;
const service = createGroupModerationService(repositories, { now: () => clock });
const group = 'security-smoke@g.us';
const sender = 'user-smoke@s.whatsapp.net';

assert.equal(service.get(group).antilink, false);
assert.equal(isGroupModerationEnabled(service.get(group)), false, 'Disabled moderation must not block normal group processing.');
assert.equal(isGroupModerationEnabled({ antilink: true }), true, 'Enabled anti-link must activate fail-closed metadata handling.');
assert.equal(isGroupModerationEnabled({ antispam: true }), true, 'Enabled anti-spam must activate fail-closed metadata handling.');
assert.equal(isGroupModerationEnabled({ antibadword: true }), true, 'Enabled anti-badword must activate fail-closed metadata handling.');
assert.equal(shouldBlockGroupMessage({ antilink: true }, { metadataAvailable: false, botIsAdmin: false }), true, 'Metadata failure must block bot processing when moderation is enabled.');
assert.equal(shouldBlockGroupMessage({ antispam: true }, { metadataAvailable: true, botIsAdmin: false }), true, 'Missing bot-admin permission must block bot processing when moderation is enabled.');
assert.equal(shouldBlockGroupMessage({ antibadword: true }, { metadataAvailable: true, botIsAdmin: true }), false, 'Verified metadata and bot-admin permission must allow normal moderation processing.');
assert.equal(shouldBlockGroupMessage({ antilink: false, antispam: false, antibadword: false }, { metadataAvailable: false, botIsAdmin: false }), false, 'Metadata failure must not block groups with moderation disabled.');
service.setFeature(group, 'antilink', true);
for (const link of [
  'cek https://example.com',
  'www.example.com',
  'join chat.whatsapp.com/abc123',
  'wa.me/628123456789',
  'discord.gg/example',
  'example.co.uk',
  'example.ai',
  'example.tech',
  'example.de',
]) {
  assert.equal(service.checkMessage(group, sender, link).reason, 'link', 'Anti-link missed: ' + link);
}
assert.equal(service.checkMessage(group, sender, '.'.repeat(20_000) + ' example.com').reason, 'link',
  'Anti-link must remain effective on long dot-heavy messages without unbounded regex backtracking.');
service.setFeature(group, 'antilink', false);
assert.equal(service.checkMessage(group, sender, 'cek https://example.com'), null);

assert.ok(groupModerationDefaults.badwords.length >= 15);
service.setFeature(group, 'antibadword', true);
assert.equal(service.checkMessage(group, sender, 'dasar ANJING kamu').reason, 'badword');
assert.equal(service.checkMessage(group, sender, 'dasar goblok kamu').reason, 'badword');
assert.equal(service.checkMessage(group, sender, 'dasar a.n.j.i.n.g kamu').reason, 'badword', 'Badword matcher must catch punctuation obfuscation.');
assert.equal(service.checkMessage(group, sender, 'dasar 4nj1ng kamu').reason, 'badword', 'Badword matcher must catch common leetspeak substitutions.');
assert.equal(service.checkMessage(group, sender, 'anjinggg kamu').reason, 'badword', 'Badword matcher must catch repeated-letter evasion.');
assert.equal(service.checkMessage(group, sender, 'anjinglaut bukan kata makian utuh'), null);
service.addBadword(group, 'kata terlarang');
assert.equal(service.checkMessage(group, sender, 'ini KATA TERLARANG ya').reason, 'badword');
assert.equal(service.removeBadword(group, 'kata terlarang').removed, true);
assert.equal(service.checkMessage(group, sender, 'ini kata terlarang'), null);
assert.equal(service.removeBadword(group, 'anjing').builtIn, true);

// The runtime command must mutate the exact moderation service used by the
// message engine, so its cache is invalidated immediately rather than later.
const commandContext = {
  isGroup: true,
  chatId: group,
  groupModeration: service,
  parsed: { args: ['on'] },
  capabilities: { group: async () => ({ known: true, isAdmin: true }) },
  reply: async () => {},
};
service.setFeature(group, 'antibadword', false);
await antibadwordCommand.execute(commandContext);
assert.equal(service.checkMessage(group, sender, 'anjing')?.reason, 'badword',
  'Antibadword command changes must be visible immediately to the engine service.');
commandContext.parsed.args = ['add', 'shared cache word'];
await badwordCommand.execute(commandContext);
assert.equal(service.checkMessage(group, sender, 'shared cache word')?.reason, 'badword',
  'Badword command changes must invalidate the shared moderation cache immediately.');

service.setFeature(group, 'anticaps', true);
assert.equal(service.checkMessage(group, sender, 'INI PESAN KAPITAL YANG SANGAT PANJANG SEKALI').reason, 'caps');
assert.equal(service.checkMessage(group, sender, 'Ini pesan normal dengan Huruf Campuran'), null);
service.setFeature(group, 'anticaps', false);

service.setFeature(group, 'antimention', true);
assert.equal(service.checkMessage(group, sender, 'halo', { mentions: ['1@s.whatsapp.net', '2@s.whatsapp.net', '3@s.whatsapp.net', '4@s.whatsapp.net'] }), null);
assert.equal(service.checkMessage(group, sender, 'halo', { mentions: ['1@s.whatsapp.net', '2@s.whatsapp.net', '3@s.whatsapp.net', '4@s.whatsapp.net', '5@s.whatsapp.net'] }).reason, 'mention_spam');
service.setFeature(group, 'antimention', false);

service.setFeature(group, 'antiduplicate', true);
assert.equal(service.checkMessage(group, sender, 'pesan sama berulang'), null);
clock += 1_000;
assert.equal(service.checkMessage(group, sender, 'pesan sama berulang'), null);
clock += 1_000;
assert.equal(service.checkMessage(group, sender, 'pesan sama berulang').reason, 'duplicate');
service.setFeature(group, 'antiduplicate', false);

service.setFeature(group, 'antispam', true);
for (let index = 0; index < 4; index += 1) assert.equal(service.checkMessage(group, sender, 'pesan ' + index), null);
assert.equal(service.checkMessage(group, sender, 'pesan kelima').reason, 'spam');
assert.equal(service.checkMessage(group, sender, 'pesan baru'), null);
clock += 9_000;
for (let index = 0; index < 4; index += 1) service.checkMessage(group, sender, 'pesan ' + index);
clock += 9_000;
assert.equal(service.checkMessage(group, sender, 'pesan setelah window'), null);
assert.throws(() => service.setFeature(group, 'unknown', true), /tidak dikenal/);
assert.throws(() => service.addBadword(group, 'x'), /2–80/);

const warningStore = new Map();
const warningRepositories = { settings: {
  get(scope, scopeId, key, fallback = null) { return warningStore.get([scope, scopeId, key].join(':')) ?? fallback; },
  set(scope, scopeId, key, value) { warningStore.set([scope, scopeId, key].join(':'), String(value)); },
} };
const warnings = createGroupWarningService(warningRepositories);
const target = { id: sender, admin: null };
for (let count = 1; count <= 5; count += 1) assert.equal(warnings.add(group, sender), count);
assert.equal(GROUP_WARNING_LIMIT, 5);
assert.equal((await kickAfterWarningLimit({ socket: { groupParticipantsUpdate: async () => { throw new Error('should not kick'); } }, groupJid: group, participant: target, warningCount: 5 })).kicked, false);
let kicked = null;
const kickResult = await kickAfterWarningLimit({
  socket: { groupParticipantsUpdate: async (jid, jids, action) => { kicked = { jid, jids, action }; return [{ status: '200' }]; } },
  groupJid: group, participant: target, warningCount: 6,
});
assert.equal(kickResult.kicked, true);
assert.deepEqual(kicked, { jid: group, jids: [sender], action: 'remove' });
assert.equal((await kickAfterWarningLimit({ socket: {}, groupJid: group, participant: { ...target, admin: 'admin' }, warningCount: 6 })).reason, 'admin_exempt');
console.log('Group security smoke tests passed: link detection, normalized built-in/custom badwords, caps, mention spam, duplicate messages, spam window, persistent warnings and sixth-warning auto-kick.');
