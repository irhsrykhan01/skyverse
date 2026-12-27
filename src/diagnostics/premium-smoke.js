import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabase } from '../database/database.js';
import { createRepositories } from '../database/repositories.js';
import { createPremiumService, parsePremiumDuration } from '../services/premium/index.js';
import { EconomyManager } from '../economy/manager.js';
import { migrateEconomySchema } from '../economy/schema.js';
import { createCommandRegistry } from '../commands/registry.js';
import { resolveMenuCategory } from '../core/menu-categories.js';

const DAY = 24 * 60 * 60 * 1000;
const directory = await mkdtemp(join(tmpdir(), 'skyverse-premium-smoke-'));
const database = await createDatabase(join(directory, 'premium.sqlite'), {
  info() {}, debug() {}, warn() {}, error() {},
});

try {
  const repositories = createRepositories(database);
  migrateEconomySchema(database);
  const premium = createPremiumService({ database, repositories, logger: { warn() {} } });
  const economy = new EconomyManager({ repositories, database });
  const notificationIndex = database.all('PRAGMA index_info(idx_premium_expired_notifications_v2)')
    .map((column) => column.name);
  assert.deepEqual(notificationIndex, ['status', 'expired_notified_at', 'updated_at', 'jid'],
    'Expired notification index must match its filter and ORDER BY columns.');

  assert.equal(parsePremiumDuration('1d').milliseconds, DAY);
  assert.equal(parsePremiumDuration('3d').milliseconds, 3 * DAY);
  assert.equal(parsePremiumDuration('1w').milliseconds, 7 * DAY);
  assert.equal(parsePremiumDuration('1mo').milliseconds, 30 * DAY);
  assert.equal(parsePremiumDuration('1y').milliseconds, 365 * DAY);
  assert.equal(parsePremiumDuration('lifetime').lifetime, true);
  assert.throws(() => parsePremiumDuration('0d'), /minimal 1 hari/);
  assert.throws(() => parsePremiumDuration('30'), /Durasi tidak valid/);
  assert.throws(() => parsePremiumDuration('1m'), /Durasi tidak valid/);
  assert.throws(() => parsePremiumDuration('11y'), /maksimal 10 tahun/);

  assert.throws(() => premium.grant('6287777777777', 'invalid-duration', 'owner@s.whatsapp.net', Date.now()), /Durasi tidak valid/);
  assert.equal(repositories.users.findByNumber('6287777777777'), undefined,
    'An invalid premium duration must not create a user record.');

  const now = Date.now();
  const granted = premium.grant('6281234567890', '7d', 'owner@s.whatsapp.net', now);
  assert.equal(granted.ok, true);
  assert.equal(granted.membership.active, true);
  assert.equal(granted.membership.expires_at, now + 7 * DAY);
  assert.equal(repositories.users.get('6281234567890@s.whatsapp.net').is_premium, 1);
  assert.equal(repositories.users.get('6281234567890@s.whatsapp.net').coins, 1100,
    '7-day Premium must grant 1,000 permanent Coin.');
  assert.equal(premium.grant('6281234567890', '3d', 'owner@s.whatsapp.net', now).reason, 'already_active');

  const extended = premium.extend('6281234567890', '3d', 'owner@s.whatsapp.net', now + DAY);
  assert.equal(extended.ok, true);
  assert.equal(extended.membership.expires_at, now + 10 * DAY);
  assert.equal(repositories.users.get('6281234567890@s.whatsapp.net').coins, 1100,
    'An unlisted 3-day extension must not grant a package bonus.');

  repositories.users.upsert({ jid: 'premium-lid@lid', phoneJid: '6282222222222@s.whatsapp.net', pushName: 'LID Premium' });
  const lidGrant = premium.grant('082222222222', '2d', 'owner@s.whatsapp.net', now);
  assert.equal(lidGrant.ok, true);
  assert.equal(lidGrant.membership.jid, 'premium-lid@lid');
  assert.equal(premium.isActive('premium-lid@lid', now), true);
  assert.equal(premium.getByNumber('6282222222222', now).active, true);

  const package30 = premium.grant('6289876543211', '30d', 'owner@s.whatsapp.net', now);
  const package90 = premium.grant('6289876543212', '90d', 'owner@s.whatsapp.net', now);
  assert.equal(package30.ok, true);
  assert.equal(package90.ok, true);
  assert.equal(repositories.users.get('6289876543211@s.whatsapp.net').coins, 5100);
  assert.equal(repositories.users.get('6289876543212@s.whatsapp.net').coins, 20100);

  const lifetime = premium.grant('6289876543210', 'lifetime', 'owner@s.whatsapp.net', now);
  assert.equal(lifetime.ok, true);
  assert.equal(lifetime.membership.expires_at, null);
  assert.equal(repositories.users.get('6289876543210@s.whatsapp.net').coin_unlimited, 1);
  assert.equal(economy.getWallet('6289876543210@s.whatsapp.net').coinUnlimited, true);
  assert.equal(economy.isPremiumLimitUnlimited('6281234567890@s.whatsapp.net', now + DAY), true,
    'Every active finite Premium membership must bypass the daily Limit counter.');
  assert.equal(economy.isPremiumLimitUnlimited('6281234567890@s.whatsapp.net', now + 11 * DAY), false,
    'Premium Limit Unlimited must stop at the exact membership expiry.');
  database.exec('UPDATE users SET coin_unlimited=0 WHERE jid=?', ['6289876543210@s.whatsapp.net']);
  createPremiumService({ database, repositories, logger: { warn() {} } });
  assert.equal(repositories.users.get('6289876543210@s.whatsapp.net').coin_unlimited, 1,
    'Startup reconciliation must restore the unlimited Coin entitlement for an existing active Lifetime membership.');
  const unlimitedReceipt = economy.consumeLimit('6289876543210@s.whatsapp.net');
  assert.equal(unlimitedReceipt.ok, true);
  assert.equal(unlimitedReceipt.source, 'premium');
  assert.equal(economy.commitLimit('6289876543210@s.whatsapp.net', unlimitedReceipt), true);
  const balanceBeforeSpend = economy.getCoins('6289876543210@s.whatsapp.net');
  assert.equal(economy.spendCoins('6289876543210@s.whatsapp.net', 500, 'premium-smoke').ok, true);
  assert.equal(economy.getCoins('6289876543210@s.whatsapp.net'), balanceBeforeSpend);
  assert.equal(premium.extend('6289876543210', '1d', 'owner@s.whatsapp.net', now).reason, 'lifetime');

  const revoked = premium.revoke('6289876543210', 'owner@s.whatsapp.net', now + 1);
  assert.equal(revoked.ok, true);
  assert.equal(repositories.users.get('6289876543210@s.whatsapp.net').is_premium, 0);
  assert.equal(repositories.users.get('6289876543210@s.whatsapp.net').coin_unlimited, 0);

  // Premium maintenance queries must use bounded batches and preserve 24h/1h semantics.
  const boundary24h = premium.grant('6281111111112', '1d', 'owner@s.whatsapp.net', now);
  const boundary1h = premium.grant('6281111111113', '1d', 'owner@s.whatsapp.net', now);
  assert.equal(boundary24h.ok, true);
  assert.equal(boundary1h.ok, true);
  assert.equal(premium.dueNotifications(now + DAY - 2 * 60 * 60 * 1000)
    .some((item) => item.number === '6281111111112' && item.kind === '24h'), true);
  assert.equal(premium.dueNotifications(now + DAY - 30 * 60 * 1000)
    .some((item) => item.number === '6281111111113' && item.kind === '1h'), true);
  // Keep boundary fixtures out of the later notification-delivery assertions.
  assert.equal(premium.revoke('6281111111112', 'owner@s.whatsapp.net', now + 1).ok, true);
  assert.equal(premium.revoke('6281111111113', 'owner@s.whatsapp.net', now + 1).ok, true);

  const bulkNow = now;
  database.exec('BEGIN');
  for (let index = 0; index < 125; index += 1) {
    const jid = `bulk-expired-${index}@s.whatsapp.net`;
    database.exec(
      `INSERT INTO premium_memberships
       (jid,number,status,started_at,expires_at,created_at,updated_at)
       VALUES (?,?, 'active', ?, ?, ?, ?)`,
      [jid, String(6285000000000 + index), bulkNow - 2 * DAY, bulkNow - DAY, bulkNow - DAY, bulkNow - DAY],
    );
  }
  database.exec('COMMIT');
  assert.equal(premium.expire(bulkNow).length, 50, 'expire must process a bounded batch');
  assert.equal(premium.expire(bulkNow).length, 50, 'expire must continue in the next batch');
  assert.equal(premium.expire(bulkNow).length, 25, 'expire must finish the remaining batch');
  // Bulk fixtures validate expiry batching only; do not let them pollute delivery assertions.
  database.exec("UPDATE premium_memberships SET status='revoked' WHERE jid LIKE 'bulk-expired-%@s.whatsapp.net'");

  const expiring = premium.grant('6281111111111', '1d', 'owner@s.whatsapp.net', now);
  assert.equal(expiring.ok, true);
  const notifications = premium.dueNotifications(now + DAY - 30 * 60 * 1000);
  assert.equal(notifications.some((item) => item.number === '6281111111111' && item.kind === '1h'), true);
  const sentNotices = [];
  const noticeSocket = { sendMessage: async (jid, payload) => { sentNotices.push({ jid, payload }); } };
  const noticeResult = await premium.processNotifications(noticeSocket, now + DAY - 30 * 60 * 1000);
  assert.equal(noticeResult.notified, 1);
  assert.equal(sentNotices.some((item) => item.payload.text.includes('kurang dari 1 jam')), true);
  assert.equal(sentNotices[0].payload.text.includes('\n'), true, 'Premium notice must contain a real newline.');
  assert.equal(sentNotices[0].payload.text.includes('\\n'), false, 'Premium notice must not contain a literal escaped newline.');
  const expiryResult = await premium.processNotifications(noticeSocket, now + DAY + 1);
  assert.equal(expiryResult.expired, 1);
  assert.equal(expiryResult.expiryNotified, 1);
  assert.equal(sentNotices.some((item) => item.payload.text.includes('telah berakhir')), true);
  assert.equal(premium.isActive('6281111111111@s.whatsapp.net', now + DAY + 1), false);
  assert.equal(repositories.users.get('6281111111111@s.whatsapp.net').is_premium, 0);
  premium.expire(now + 10 * DAY + 1);
  assert.equal(premium.isActive('6281234567890@s.whatsapp.net', now + 10 * DAY + 1), false,
    'Finite Premium must expire after its extended membership period.');
  assert.equal(economy.isPremiumLimitUnlimited('6281234567890@s.whatsapp.net', now + 10 * DAY + 1), false,
    'Expired Premium must immediately return to the regular Limit policy.');
  assert.equal(repositories.users.get('6281234567890@s.whatsapp.net').coins, 1100,
    'Premium Coin bonus must remain after membership expiry.');

  const closedSocketMember = premium.grant('6281111111122', '1d', 'owner@s.whatsapp.net', now);
  assert.equal(closedSocketMember.ok, true);
  const closedSocketSends = [];
  const closedSocketResult = await premium.processNotifications({
    ws: { isOpen: false },
    sendMessage: async (...args) => { closedSocketSends.push(args); },
  }, now + DAY + 1);
  assert.equal(closedSocketSends.length, 0, 'A closed Baileys WebSocketClient must not receive premium notifications.');
  assert.equal(closedSocketResult.expiryNotified, 0, 'Closed-socket notifications must remain pending.');
  assert.equal(database.get('SELECT expired_notified_at FROM premium_memberships WHERE jid=?', ['6281111111122@s.whatsapp.net']).expired_notified_at, null,
    'An expired notification must remain pending when Baileys transport is closed.');

  assert.equal(resolveMenuCategory('premium'), 'premium');
  assert.equal(resolveMenuCategory('Premium'), 'premium');
  const registry = await createCommandRegistry();
  assert.equal(registry.availableForChat('private', 'user').some((item) => item.access === 'premium'), false);
  assert.equal(registry.availableForChat('private', 'user', { isPremium: true }).some((item) => item.access === 'premium'), true);
  for (const name of ['stickerwatermark', 'bratvid', 'hd', 'removebg', 'igstory']) {
    assert.equal(registry.resolve(name)?.access, 'premium', name + ' must be Premium-only');
  }
  for (const name of ['addprem', 'delprem', 'listprem', 'extendprem', 'preminfo', 'premall']) {
    assert.equal(registry.resolve(name)?.permission, 'owner', name + ' must be Owner-only');
  }
  for (const name of ['premium', 'premlist', 'premstatus']) {
    assert.ok(registry.resolve(name), name + ' command must be registered');
  }

  await database.persist();
  console.log('SkyVerse Premium smoke tests passed.');
} finally {
  await database.close();
  await rm(directory, { recursive: true, force: true });
}
