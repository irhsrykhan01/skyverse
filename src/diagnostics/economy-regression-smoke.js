import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createDatabase } from '../database/database.js';
import { createRepositories } from '../database/repositories.js';
import { migrateEconomySchema } from '../economy/schema.js';
import { migrateGameSchema } from '../games/schema.js';
import { EconomyManager } from '../economy/manager.js';
import { ECONOMY_CONFIG, UNLIMITED_SYMBOL, getEconomyDay } from '../economy/config.js';
import { buildMenuBody } from '../commands/general/menu.js';
import { command as balanceCommand } from '../commands/economy/balance.js';
import { command as transactionsCommand } from '../commands/economy/transactions.js';
import { command as shopCommand } from '../commands/economy/shop.js';
import { command as buyCommand } from '../commands/economy/buy.js';
import { command as profileCommand } from '../commands/user/profile.js';

const root = await mkdtemp(join(tmpdir(), 'skyverse-economy-regression-'));
const databasePath = join(root, 'economy-regression.sqlite');
const logger = { info() {}, debug() {}, warn() {}, error() {} };
let database;

try {
  database = await createDatabase(databasePath, logger);

  // Simulate a pre-economy-schema user and transaction already stored in production.
  const legacyJid = '628111111111@s.whatsapp.net';
  const legacyCreatedAt = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const legacyPremiumUntil = Date.now() + 45 * 24 * 60 * 60 * 1000;
  database.exec(
    `INSERT INTO users
      (jid, number, push_name, is_bot, created_at, updated_at, coins, xp, is_premium, premium_until, last_claim_at)
     VALUES (?, ?, ?, 0, ?, ?, 4321, 9876, 1, ?, 123456789)`,
    [legacyJid, '628111111111', 'Legacy Wallet', legacyCreatedAt, legacyCreatedAt, legacyPremiumUntil],
  );
  database.exec(
    `INSERT INTO economy_transactions (user_jid, type, amount, balance_after, reason, created_at)
     VALUES (?, 'credit', 321, 4321, 'legacy:seed', ?)`,
    [legacyJid, legacyCreatedAt],
  );
  const legacyBefore = database.get(
    'SELECT coins, xp, is_premium, premium_until, created_at, last_claim_at FROM users WHERE jid=?',
    [legacyJid],
  );
  const legacyTransactionBefore = database.get(
    "SELECT type, amount, balance_after, reason, created_at FROM economy_transactions WHERE user_jid=? AND reason='legacy:seed'",
    [legacyJid],
  );

  migrateEconomySchema(database);
  migrateGameSchema(database);
  migrateEconomySchema(database);
  migrateGameSchema(database);

  const legacyAfter = database.get(
    'SELECT coins, xp, is_premium, premium_until, created_at, last_claim_at FROM users WHERE jid=?',
    [legacyJid],
  );
  const legacyTransactionAfter = database.get(
    "SELECT type, amount, balance_after, reason, created_at FROM economy_transactions WHERE user_jid=? AND reason='legacy:seed'",
    [legacyJid],
  );
  assert.deepEqual(legacyAfter, legacyBefore,
    'Economy schema migration must preserve legacy Coin, XP, Premium, expiry, creation, and claim data.');
  assert.deepEqual(legacyTransactionAfter, legacyTransactionBefore,
    'Economy schema migration must preserve existing transaction history.');
  assert.equal(database.get(
    "SELECT COUNT(*) AS count FROM schema_migrations WHERE migration_id='economy.schema.v4.daily-income-ledger'",
  ).count, 1, 'Daily income ledger migration must be registered once.');
  assert.equal(database.get(
    "SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name='economy_daily_income'",
  ).count, 1, 'Daily income ledger table must exist after migration.');

  const repositories = createRepositories(database);
  const economy = new EconomyManager({ repositories, database, config: { ownerNumber: '628999999999' } });
  const wallet = economy.getWallet(legacyJid);
  assert.equal(wallet.coins, 4321, 'Legacy wallet balance must remain unchanged after EconomyManager initialization.');
  assert.equal(wallet.incomeCap, ECONOMY_CONFIG.income.dailyCap);
  assert.equal(wallet.transferFeeRate, ECONOMY_CONFIG.spending.transfer.feeRate);
  assert.equal(wallet.incomeRemaining, wallet.incomeCap,
    'A user without an income row must see the full daily allowance.');

  // Concurrent calls are serialized by synchronous BEGIN IMMEDIATE transactions.
  const dailyRaceJid = '628222222222@s.whatsapp.net';
  const dailyRaceNow = Date.now();
  const dailyClaims = await Promise.all(Array.from({ length: 24 }, () =>
    Promise.resolve().then(() => economy.claimDaily(dailyRaceJid, dailyRaceNow))));
  assert.equal(dailyClaims.filter((result) => result.ok).length, 1,
    'Concurrent daily claims must produce exactly one successful reward.');
  assert.equal(database.get('SELECT daily_streak FROM users WHERE jid=?', [dailyRaceJid]).daily_streak, 1,
    'Concurrent daily claims must advance the streak only once.');
  assert.equal(database.get(
    'SELECT amount FROM economy_daily_income WHERE user_jid=? AND income_day=?',
    [dailyRaceJid, getEconomyDay(dailyRaceNow)],
  ).amount, ECONOMY_CONFIG.income.daily.rewardsByStreak[0],
  'Concurrent daily claims must reserve the daily income only once.');

  const hourlyRaceJid = '628333333333@s.whatsapp.net';
  const hourlyRaceNow = Date.now();
  const hourlyClaims = await Promise.all(Array.from({ length: 24 }, () =>
    Promise.resolve().then(() => economy.claimHourly(hourlyRaceJid, hourlyRaceNow))));
  assert.equal(hourlyClaims.filter((result) => result.ok).length, 1,
    'Concurrent hourly claims must produce exactly one successful reward.');
  assert.equal(database.get('SELECT COUNT(*) AS count FROM economy_transactions WHERE user_jid=? AND reason=?',
    [hourlyRaceJid, 'hourly:claim']).count, 1,
  'Concurrent hourly claims must write one transaction record.');

  // Concurrent transfers must never overdraw the sender; fee is charged once per transfer.
  const senderJid = '628444444444@s.whatsapp.net';
  const recipientJid = '628555555555@s.whatsapp.net';
  economy.getWallet(senderJid);
  economy.getWallet(recipientJid);
  database.exec('UPDATE users SET coins=1000 WHERE jid=?', [senderJid]);
  const initialRecipientBalance = economy.getCoins(recipientJid);
  const transfers = await Promise.all(Array.from({ length: 20 }, () =>
    Promise.resolve().then(() => economy.transfer(senderJid, recipientJid, 100))));
  const successfulTransfers = transfers.filter((result) => result.ok);
  assert.equal(successfulTransfers.length, 9,
    'Concurrent transfers must stop when the sender cannot cover amount plus fee.');
  assert.equal(successfulTransfers.reduce((sum, result) => sum + result.fee, 0), 45,
    'Every successful transfer must charge exactly the configured 5% fee.');
  assert.equal(economy.getCoins(senderJid), 55,
    'Concurrent transfers must not overdraw the sender.');
  assert.equal(economy.getCoins(recipientJid), initialRecipientBalance + 900,
    'Recipient must receive the full requested amount for every successful transfer.');
  assert.equal(database.get(
    "SELECT COUNT(*) AS count FROM economy_transactions WHERE user_jid=? AND type='transfer_fee'",
    [senderJid],
  ).count, 9, 'Each successful transfer must create exactly one fee history row.');
  assert.equal(database.get(
    "SELECT COUNT(*) AS count FROM economy_transactions WHERE user_jid=? AND type='transfer_in'",
    [recipientJid],
  ).count, 9, 'Each successful transfer must create exactly one recipient history row.');

  // Redeem code max-use enforcement must remain atomic under concurrent users.
  const redeemCode = economy.createCode({
    code: 'RACE-REDEEM',
    amount: 50,
    maxUses: 1,
    createdBy: 'economy-regression-owner',
  });
  assert.equal(redeemCode.ok, true, 'Redeem concurrency fixture must be created.');
  const redeemUsers = Array.from({ length: 20 }, (_, index) =>
    '62866' + String(index).padStart(6, '0') + '@s.whatsapp.net');
  const redeemResults = await Promise.all(redeemUsers.map((jid) =>
    Promise.resolve().then(() => economy.redeem(jid, 'RACE-REDEEM'))));
  assert.equal(redeemResults.filter((result) => result.ok).length, 1,
    'A one-use redeem code must be credited to exactly one concurrent claimant.');
  assert.equal(database.get('SELECT uses FROM economy_redeem_codes WHERE code=?', ['RACE-REDEEM']).uses, 1,
    'Concurrent redeem attempts must not exceed max_uses.');
  assert.equal(database.get('SELECT COUNT(*) AS count FROM economy_redeem_uses WHERE code=?', ['RACE-REDEEM']).count, 1,
    'Concurrent redeem attempts must create one unique redemption record.');

  // Game completion, score, Coin reward, and daily income reservation are one atomic operation.
  const gameWinner = '628777777777@s.whatsapp.net';
  economy.getWallet(gameWinner);
  const gameNow = Date.now();
  const gameChat = 'economy-regression-game@g.us';
  const gameSession = repositories.games.startSession({
    chatId: gameChat,
    game: 'quiz',
    starterJid: gameWinner,
    answer: 'skyverse',
    payload: { prompt: 'Regression test' },
    expiresAt: gameNow + 60_000,
    now: gameNow,
  });
  assert.equal(gameSession.ok, true, 'Game reward fixture session must start.');
  repositories.games.setSessionMessageId(gameChat, 'ECONOMY-REGRESSION-GAME');
  const gameReward = economy.gameReward();
  assert.ok(ECONOMY_CONFIG.income.games.rewards.some((entry) => entry.value === gameReward),
    'Game reward must be selected from the configured reward distribution.');
  const gameWins = await Promise.all(Array.from({ length: 16 }, () =>
    Promise.resolve().then(() => repositories.games.completeWin({
      chatId: gameChat,
      messageId: 'ECONOMY-REGRESSION-GAME',
      userJid: gameWinner,
      points: ECONOMY_CONFIG.progression.gamePoints,
      reward: gameReward,
      now: gameNow,
    }))));
  assert.equal(gameWins.filter((result) => result.ok).length, 1,
    'Concurrent completion of one game session must award only once.');
  assert.equal(economy.getCoins(gameWinner), 100 + gameReward,
    'Game reward must credit Coin exactly once.');
  assert.equal(database.get(
    "SELECT COUNT(*) AS count FROM economy_transactions WHERE user_jid=? AND reason='game:quiz:win'",
    [gameWinner],
  ).count, 1, 'Game reward must create one transaction history row.');
  assert.equal(database.get(
    'SELECT amount FROM economy_daily_income WHERE user_jid=? AND income_day=?',
    [gameWinner, getEconomyDay(gameNow)],
  ).amount, gameReward, 'Game reward must reserve the shared daily income ledger.');

  // Wallet, menu, and history render the same configuration and persisted state.
  const walletReply = [];
  await balanceCommand.execute({
    economy,
    senderJid: senderJid,
    message: { pushName: 'Transfer Sender' },
    reply: async (message) => walletReply.push(message),
  });
  assert.match(walletReply[0], /PENDAPATAN HARIAN/i);
  assert.match(walletReply[0], /Fee: 5%/);
  assert.match(walletReply[0], /100–5\.000 🪙/);

  const historyReply = [];
  await transactionsCommand.execute({
    economy,
    senderJid,
    reply: async (message) => historyReply.push(message),
  });
  assert.match(historyReply[0], /Fee transfer/);
  assert.match(historyReply[0], /Transfer keluar/);
  assert.match(historyReply[0], /Saldo setelah transaksi/);

  const menuBody = await buildMenuBody({
    permissionLevel: async () => 'user',
    registry: { availableForChat: () => [] },
    chatType: 'group',
    isPremium: false,
    isOwner: false,
    senderNumber: '628444444444',
    senderJid,
    message: { pushName: 'Transfer Sender' },
    economy,
  });
  assert.match(menuBody, /Wallet\*\s+: 55 Coin/);
  assert.match(menuBody, /Income harian/);
  assert.match(menuBody, /Transfer fee\*\s*:\s*5%/);

  // The configured Owner gets permanent virtual unlimited Coin and Limit.
  const ownerJid = '628999999999@s.whatsapp.net';
  const ownerWallet = economy.getWallet(ownerJid);
  assert.equal(ownerWallet.isOwner, true);
  assert.equal(ownerWallet.coinUnlimited, true);
  assert.equal(ownerWallet.limitUnlimited, true);
  assert.equal(ownerWallet.limit, Infinity);
  assert.equal(UNLIMITED_SYMBOL, '∞');
  const ownerStoredBalance = ownerWallet.coins;
  const ownerLimitReceipt = economy.consumeLimit(ownerJid);
  assert.equal(ownerLimitReceipt.ok, true);
  assert.equal(ownerLimitReceipt.source, 'owner');
  assert.equal(economy.commitLimit(ownerJid, ownerLimitReceipt), true);
  assert.equal(economy.spendCoins(ownerJid, 5000, 'owner-smoke').ok, true);
  assert.equal(economy.getCoins(ownerJid), ownerStoredBalance);
  const ownerBonusBeforeBuy = database.get('SELECT bonus_limit FROM economy_wallets WHERE user_jid=?', [ownerJid]).bonus_limit;
  const ownerBuy = economy.buyLimit(ownerJid, 5);
  assert.equal(ownerBuy.ok, false);
  assert.equal(ownerBuy.reason, 'limit_unlimited');
  assert.equal(economy.getCoins(ownerJid), ownerStoredBalance);
  assert.equal(database.get('SELECT bonus_limit FROM economy_wallets WHERE user_jid=?', [ownerJid]).bonus_limit, ownerBonusBeforeBuy,
    'Owner Unlimited Limit must not accumulate unnecessary finite bonus quota.');
  const ownerRecipient = '628999999998@s.whatsapp.net';
  const ownerRecipientBalance = economy.getCoins(ownerRecipient);
  const ownerTransfer = economy.transfer(ownerJid, ownerRecipient, 100);
  assert.equal(ownerTransfer.ok, false,
    'An unlimited Coin account must not mint transferable Coin into an ordinary wallet.');
  assert.equal(ownerTransfer.reason, 'unlimited_sender_transfer_blocked');
  assert.equal(economy.getCoins(ownerJid), ownerStoredBalance);
  assert.equal(economy.getCoins(ownerRecipient), ownerRecipientBalance,
    'A blocked unlimited-to-regular transfer must not credit the recipient.');
  const regularSender = '628999999997@s.whatsapp.net';
  economy.getWallet(regularSender);
  database.exec('UPDATE users SET coins=200 WHERE jid=?', [regularSender]);
  const beforeOwnerReceive = economy.getCoins(ownerJid);
  const transferToOwner = economy.transfer(regularSender, ownerJid, 100);
  assert.equal(transferToOwner.ok, true);
  assert.equal(economy.getCoins(ownerJid), beforeOwnerReceive);

  // Owner detection must retain the mapped phone number when the canonical
  // account key is a LID; transaction queries must not drop the number column.
  const ownerLidJid = '120999999999999@lid';
  economy.getWallet(ownerLidJid);
  database.exec('UPDATE users SET number=?,coins=900,coin_unlimited=0 WHERE jid=?', ['628999999999', ownerLidJid]);
  const ownerLidWallet = economy.getWallet(ownerLidJid);
  assert.equal(ownerLidWallet.coinUnlimited, true);
  assert.equal(ownerLidWallet.limitUnlimited, true);
  const ownerLidRecipient = '628999999993@s.whatsapp.net';
  economy.getWallet(ownerLidRecipient);
  const ownerLidStored = database.get('SELECT coins FROM users WHERE jid=?', [ownerLidJid]).coins;
  const ownerLidRecipientStored = database.get('SELECT coins FROM users WHERE jid=?', [ownerLidRecipient]).coins;
  const ownerLidTransfer = economy.transfer(ownerLidJid, ownerLidRecipient, 100);
  assert.equal(ownerLidTransfer.ok, false);
  assert.equal(ownerLidTransfer.reason, 'unlimited_sender_transfer_blocked');
  assert.equal(database.get('SELECT coins FROM users WHERE jid=?', [ownerLidJid]).coins, ownerLidStored);
  assert.equal(database.get('SELECT coins FROM users WHERE jid=?', [ownerLidRecipient]).coins, ownerLidRecipientStored);
  const ownerLidBuy = economy.buyLimit(ownerLidJid, 5);
  assert.equal(ownerLidBuy.ok, false);
  assert.equal(ownerLidBuy.reason, 'limit_unlimited');
  assert.equal(database.get('SELECT coins FROM users WHERE jid=?', [ownerLidJid]).coins, ownerLidStored);

  const ownerBalanceReply = [];
  await balanceCommand.execute({ economy, senderJid: ownerJid, reply: async (message) => ownerBalanceReply.push(message) });
  assert.match(ownerBalanceReply[0], /Coin: ∞/);
  assert.match(ownerBalanceReply[0], /Limit: ∞/);

  const ownerMenuBody = await buildMenuBody({
    permissionLevel: async () => 'owner',
    registry: { availableForChat: () => [] },
    chatType: 'group',
    isPremium: true,
    isOwner: true,
    senderNumber: '628999999999',
    senderJid: ownerJid,
    economy,
  });
  assert.match(ownerMenuBody, /Wallet.*∞ Coin/);
  assert.match(ownerMenuBody, /Limit.*∞/);

  const ownerHistoryReply = [];
  await transactionsCommand.execute({ economy, senderJid: ownerJid, reply: async (message) => ownerHistoryReply.push(message) });
  assert.match(ownerHistoryReply[0], /Saldo setelah transaksi: ∞/);


  // Unlimited Coin is virtual: displays and purchase receipts use the same
  // central formatter while the persisted integer balance remains untouched.
  const infiniteCoinJid = '628999999996@s.whatsapp.net';
  economy.getWallet(infiniteCoinJid);
  database.exec('UPDATE users SET coins=777,coin_unlimited=1 WHERE jid=?', [infiniteCoinJid]);
  const infiniteCoinBefore = database.get('SELECT coins FROM users WHERE jid=?', [infiniteCoinJid]).coins;
  const infiniteCoinWallet = economy.getWallet(infiniteCoinJid);
  assert.equal(infiniteCoinWallet.coinDisplay, UNLIMITED_SYMBOL);
  assert.equal(infiniteCoinWallet.limitUnlimited, false);
  assert.equal(economy.formatCoinBalance(infiniteCoinJid), UNLIMITED_SYMBOL);
  const infiniteCoinSpend = economy.spendCoins(infiniteCoinJid, 250, 'shop:non-limit-fixture');
  assert.equal(infiniteCoinSpend.ok, true);
  assert.equal(infiniteCoinSpend.unlimited, true);
  assert.equal(database.get('SELECT coins FROM users WHERE jid=?', [infiniteCoinJid]).coins, infiniteCoinBefore,
    'A non-limit purchase through spendCoins must not debit an unlimited wallet.');

  const infiniteBalanceReply = [];
  await balanceCommand.execute({
    economy,
    senderJid: infiniteCoinJid,
    reply: async (message) => infiniteBalanceReply.push(message),
  });
  assert.match(infiniteBalanceReply[0], /Coin: ∞/);
  const infiniteShopReply = [];
  await shopCommand.execute({
    economy,
    senderJid: infiniteCoinJid,
    config: { prefix: '.' },
    reply: async (message) => infiniteShopReply.push(message),
  });
  assert.match(infiniteShopReply[0], /Saldo Coin: ∞/);
  const infiniteBuyReply = [];
  await buyCommand.execute({
    economy,
    senderJid: infiniteCoinJid,
    parsed: { args: ['5'] },
    message: { pushName: 'Infinite Coin User' },
    reply: async (message) => infiniteBuyReply.push(message),
  });
  assert.match(infiniteBuyReply[0], /Saldo Coin: ∞/);
  assert.doesNotMatch(infiniteBuyReply[0], /777/,
    'Shop receipts must not expose the raw stored balance for unlimited Coin.');
  assert.equal(database.get('SELECT coins FROM users WHERE jid=?', [infiniteCoinJid]).coins, infiniteCoinBefore,
    'Buying a limit with unlimited Coin must not debit the stored integer balance.');
  assert.equal(database.get('SELECT bonus_limit FROM economy_wallets WHERE user_jid=?', [infiniteCoinJid]).bonus_limit, 5,
    'Unlimited Coin may purchase a normal finite Limit wallet.');

  // Active Premium grants unlimited Limit, even when Coin remains finite.
  database.exec('CREATE TABLE premium_memberships (jid TEXT PRIMARY KEY,status TEXT NOT NULL,expires_at INTEGER)');
  const infiniteLimitJid = '628999999995@s.whatsapp.net';
  economy.getWallet(infiniteLimitJid);
  database.exec('UPDATE users SET coins=1250 WHERE jid=?', [infiniteLimitJid]);
  database.exec(
    "INSERT INTO premium_memberships (jid,status,expires_at) VALUES (?,'active',NULL)",
    [infiniteLimitJid],
  );
  const infiniteLimitBefore = database.get('SELECT coins FROM users WHERE jid=?', [infiniteLimitJid]).coins;
  const infiniteLimitBonusBefore = database.get('SELECT bonus_limit FROM economy_wallets WHERE user_jid=?', [infiniteLimitJid]).bonus_limit;
  const infiniteLimitWallet = economy.getWallet(infiniteLimitJid);
  assert.equal(infiniteLimitWallet.limitUnlimited, true);
  assert.equal(infiniteLimitWallet.limitDisplay, UNLIMITED_SYMBOL);
  assert.equal(infiniteLimitWallet.coinDisplay, '1.250');
  const infiniteLimitBalanceReply = [];
  await balanceCommand.execute({
    economy,
    senderJid: infiniteLimitJid,
    reply: async (message) => infiniteLimitBalanceReply.push(message),
  });
  assert.match(infiniteLimitBalanceReply[0], /Coin: 1\.250/);
  assert.match(infiniteLimitBalanceReply[0], /Limit: ∞/);
  const infiniteLimitShopReply = [];
  await shopCommand.execute({
    economy,
    senderJid: infiniteLimitJid,
    config: { prefix: '.' },
    reply: async (message) => infiniteLimitShopReply.push(message),
  });
  assert.match(infiniteLimitShopReply[0], /Status Limit kamu: Unlimited \(∞\)/);
  const infiniteLimitBuyReply = [];
  await buyCommand.execute({
    economy,
    senderJid: infiniteLimitJid,
    parsed: { args: ['5'] },
    message: { pushName: 'Premium Limit User' },
    reply: async (message) => infiniteLimitBuyReply.push(message),
  });
  assert.match(infiniteLimitBuyReply[0], /Limit kamu sudah Unlimited \(∞\)/);
  assert.equal(database.get('SELECT coins FROM users WHERE jid=?', [infiniteLimitJid]).coins, infiniteLimitBefore,
    'Buying Limit while already unlimited must not debit Coin.');
  assert.equal(database.get('SELECT bonus_limit FROM economy_wallets WHERE user_jid=?', [infiniteLimitJid]).bonus_limit, infiniteLimitBonusBefore,
    'Buying Limit while already unlimited must not add finite bonus Limit.');

  const normalBuyerJid = '628999999994@s.whatsapp.net';
  economy.getWallet(normalBuyerJid);
  database.exec('UPDATE users SET coins=1250 WHERE jid=?', [normalBuyerJid]);
  const normalBuyReply = [];
  await buyCommand.execute({
    economy,
    senderJid: normalBuyerJid,
    parsed: { args: ['5'] },
    message: { pushName: 'Normal Buyer' },
    reply: async (message) => normalBuyReply.push(message),
  });
  assert.match(normalBuyReply[0], /Saldo Coin: 1\.100/);
  assert.equal(database.get('SELECT coins FROM users WHERE jid=?', [normalBuyerJid]).coins, 1100,
    'Normal wallet purchase must debit the configured price atomically.');
  const normalBalanceReply = [];
  await balanceCommand.execute({
    economy,
    senderJid: normalBuyerJid,
    reply: async (message) => normalBalanceReply.push(message),
  });
  assert.match(normalBalanceReply[0], /Coin: 1\.100/);
  assert.match(normalBalanceReply[0], /Limit: 15/);
  const normalShopReply = [];
  await shopCommand.execute({
    economy,
    senderJid: normalBuyerJid,
    config: { prefix: '.' },
    reply: async (message) => normalShopReply.push(message),
  });
  assert.match(normalShopReply[0], /Saldo Coin: 1\.100/);
  const normalProfileReply = [];
  await profileCommand.execute({
    senderJid: normalBuyerJid,
    message: { pushName: 'Normal Buyer' },
    repositories: {
      users: repositories.users,
      commands: { userCommandUsage: () => 0 },
      settings: { get: () => null },
    },
    premium: { getByJid: () => null, getByNumber: () => null },
    economy,
    reply: async (message) => normalProfileReply.push(message),
  });
  assert.match(normalProfileReply[0], /Coin\s+: 1\.100/);
  assert.match(normalProfileReply[0], /Limit\s+: 15/);
  assert.equal(database.integrityCheck().ok, true,
    'Unlimited and finite purchase scenarios must preserve SQLite integrity.');

  const profileReply = [];
  await profileCommand.execute({
    senderJid: infiniteLimitJid,
    message: { pushName: 'Premium Limit User' },
    repositories: {
      users: repositories.users,
      commands: { userCommandUsage: () => 0 },
      settings: { get: () => null },
    },
    premium: { getByJid: () => ({ active: true, expires_at: null }), getByNumber: () => null },
    economy,
    reply: async (message) => profileReply.push(message),
  });
  assert.match(profileReply[0], /Coin\s+: 1\.250/);
  assert.match(profileReply[0], /Limit\s+: ∞/);

  assert.equal(database.integrityCheck().ok, true,
    'Economy regression scenarios must preserve SQLite integrity.');
  console.log('Economy regression smoke passed: legacy preservation, atomic claims/transfers/redeem/game rewards, centralized infinity display, unlimited purchase guards, finite shop debit, and anti-mint transfer protection.');
} finally {
  if (database) await database.close().catch(() => {});
  await rm(root, { recursive: true, force: true });
}
