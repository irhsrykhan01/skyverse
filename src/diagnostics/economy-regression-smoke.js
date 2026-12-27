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
  const ownerBuy = economy.buyLimit(ownerJid, 5);
  assert.equal(ownerBuy.ok, true);
  assert.equal(ownerBuy.price, 0);
  assert.equal(economy.getCoins(ownerJid), ownerStoredBalance);
  const ownerRecipient = '628999999998@s.whatsapp.net';
  const ownerTransfer = economy.transfer(ownerJid, ownerRecipient, 100);
  assert.equal(ownerTransfer.ok, true);
  assert.equal(ownerTransfer.fee, 0);
  assert.equal(ownerTransfer.totalDebit, 0);
  assert.equal(economy.getCoins(ownerJid), ownerStoredBalance);
  const regularSender = '628999999997@s.whatsapp.net';
  economy.getWallet(regularSender);
  database.exec('UPDATE users SET coins=200 WHERE jid=?', [regularSender]);
  const beforeOwnerReceive = economy.getCoins(ownerJid);
  const transferToOwner = economy.transfer(regularSender, ownerJid, 100);
  assert.equal(transferToOwner.ok, true);
  assert.equal(economy.getCoins(ownerJid), beforeOwnerReceive);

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

  assert.equal(database.integrityCheck().ok, true,
    'Economy regression scenarios must preserve SQLite integrity.');
  console.log('Economy regression smoke passed: legacy migration preservation, concurrent hourly/daily claims, atomic concurrent transfer fees, redeem max-use, one-time game rewards, wallet/menu/history configuration sync.');
} finally {
  if (database) await database.close().catch(() => {});
  await rm(root, { recursive: true, force: true });
}
