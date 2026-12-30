import { randomUUID } from 'node:crypto';
import { ECONOMY_CONFIG, formatCoinDisplay, formatLimitDisplay, getEconomyDay } from './config.js';
import { reserveDailyIncome } from './income.js';

const HOUR = ECONOMY_CONFIG.income.hourly.cooldownMs;
const DAY = 24 * 60 * 60 * 1000;
const DAILY_LIMIT = ECONOMY_CONFIG.limits.dailyWalletLimit;
const MAX_REDEEM_REWARD = ECONOMY_CONFIG.limits.maxRedeemReward;
const HOURLY_REWARD = ECONOMY_CONFIG.income.hourly.reward;
const DAILY_REWARDS = ECONOMY_CONFIG.income.daily.rewardsByStreak;
const SHOP = ECONOMY_CONFIG.spending.shop.limitItems;
const GAME_REWARDS = ECONOMY_CONFIG.income.games.rewards;
const todayWIB = getEconomyDay;
const validInt = (value) => {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? value : 0;
  if (typeof value !== 'string' || !/^\d+$/.test(value.trim())) return 0;
  const parsed = Number(value.trim());
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
};
const normalizeAccountJid = (value) => {
  if (typeof value !== 'string') return '';
  const match = value.trim().toLowerCase().match(/^([^@\s]+)@([^@\s]+)$/);
  return match ? `${match[1].split(':')[0]}@${match[2]}` : '';
};
const isTransferJid = (value) => /^[^@\s]+@(s\.whatsapp\.net|lid|hosted\.lid)$/i.test(String(value ?? '').trim());
const MAX_COIN_BALANCE = ECONOMY_CONFIG.limits.maxCoinBalance;
const normalizePhoneDigits = (value) => String(value ?? '').split('@')[0].split(':')[0].replace(/\D/g, '');
const GROUP_MEMBER_TOUCH_INTERVAL_MS = 60_000;
const MAX_GROUP_MEMBER_TOUCH_CACHE = 20_000;

export class EconomyManager {
  constructor({ repositories, database, config = {} }) {
    if (!repositories?.users || !repositories?.economy || !database) throw new Error('EconomyManager membutuhkan repositories dan database.');
    this.repositories = repositories;
    this.database = database;
    this.dailyLimit = Math.max(1, validInt(config.economyDailyLimit ?? DAILY_LIMIT));
    this.ownerNumber = normalizePhoneDigits(config.ownerNumber);
    this.limitReceipts = new WeakSet();
    this.groupMemberTouches = new Map();
  }
  ensureUser(id, options = {}) {
    if (!id) throw new Error('Economy user ID wajib diisi.');
    this.repositories.users.upsert({ jid: id, ...options });
    const now = Date.now();
    const today = todayWIB(now);
    let wallet = this.database.get('SELECT last_daily_reset FROM economy_wallets WHERE user_jid=?', [id]);
    if (!wallet) {
      this.database.exec('INSERT OR IGNORE INTO economy_wallets (user_jid, daily_limit, bonus_limit, last_daily_reset, updated_at) VALUES (?, ?, 0, ?, ?)', [id, this.dailyLimit, today, now]);
      wallet = this.database.get('SELECT last_daily_reset FROM economy_wallets WHERE user_jid=?', [id]);
    }
    // The initial row is created with today's reset marker, so only an existing
    // wallet from a previous day needs an update.
    if (wallet?.last_daily_reset !== today) {
      this.database.exec('UPDATE economy_wallets SET daily_limit=?,last_daily_reset=?,updated_at=? WHERE user_jid=?', [this.dailyLimit, today, now, id]);
    }
    return this.repositories.users.get(id);
  }
  getWallet(id, options = {}) {
    const user = this.ensureUser(id, options);
    const wallet = this.database.get('SELECT * FROM economy_wallets WHERE user_jid = ?', [id]);
    const incomeDay = todayWIB();
    const incomeRow = this.database.get(
      'SELECT amount FROM economy_daily_income WHERE user_jid = ? AND income_day = ?',
      [id, incomeDay],
    );
    const incomeToday = Math.max(0, Number(incomeRow?.amount) || 0);
    const incomeCap = ECONOMY_CONFIG.income.dailyCap;
    const owner = this.isOwnerAccount(id, user);
    const coinUnlimited = owner || Number(user.coin_unlimited) === 1;
    const limitUnlimited = owner || this.isPremiumLimitUnlimited(id);
    return Object.freeze({
      id,
      isOwner: owner,
      coins: Math.max(0, Number(user.coins) || 0),
      coinUnlimited,
      coinDisplay: formatCoinDisplay(user.coins, coinUnlimited),
      limitUnlimited,
      limit: limitUnlimited ? Infinity : Math.max(0, Number(wallet.daily_limit) || 0) + Math.max(0, Number(wallet.bonus_limit) || 0),
      limitDisplay: formatLimitDisplay(
        Math.max(0, Number(wallet.daily_limit) || 0) + Math.max(0, Number(wallet.bonus_limit) || 0),
        limitUnlimited,
      ),
      dailyLimit: Number(wallet.daily_limit) || 0,
      bonusLimit: Number(wallet.bonus_limit) || 0,
      streak: Number(user.daily_streak) || 0,
      incomeDay,
      incomeToday,
      incomeCap,
      incomeRemaining: Math.max(0, incomeCap - incomeToday),
      transferFeeRate: ECONOMY_CONFIG.spending.transfer.feeRate,
      transferMinAmount: ECONOMY_CONFIG.spending.transfer.minAmount,
      transferMaxAmount: ECONOMY_CONFIG.spending.transfer.maxAmount,
    });
  }
  getCoins(id) { return this.getWallet(id).coins; }
  formatCoinBalance(id, value = undefined) {
    const user = this.repositories.users.get(id);
    const balance = value === undefined ? user?.coins : value;
    return formatCoinDisplay(balance, this.isCoinUnlimited(id, user));
  }
  formatLimitBalance(id, value = undefined) {
    if (value === undefined) {
      const wallet = this.getWallet(id);
      return wallet.limitDisplay;
    }
    return formatLimitDisplay(value, this.isPremiumLimitUnlimited(id));
  }
  isOwnerAccount(id, user = null) {
    if (!this.ownerNumber || typeof id !== 'string') return false;
    const normalizedJid = normalizeAccountJid(id);
    if (normalizedJid.endsWith('@s.whatsapp.net')
      && normalizePhoneDigits(normalizedJid) === this.ownerNumber) return true;
    const account = user ?? this.repositories.users.get(id);
    return normalizePhoneDigits(account?.number) === this.ownerNumber;
  }
  isCoinUnlimited(id, user = null) {
    if (this.isOwnerAccount(id, user)) return true;
    const account = user ?? this.repositories.users.get(id);
    return Number(account?.coin_unlimited) === 1;
  }
  isPremiumLimitUnlimited(id, now = Date.now()) {
    if (this.isOwnerAccount(id)) return true;
    if (!id || typeof this.database.get !== 'function') return false;
    const hasTable = this.database.get("SELECT 1 AS found FROM sqlite_master WHERE type='table' AND name='premium_memberships'");
    if (!hasTable) return false;
    return Boolean(this.database.get(
      "SELECT 1 AS active FROM premium_memberships WHERE jid=? AND status='active' AND (expires_at IS NULL OR expires_at>?) LIMIT 1",
      [id, now],
    ));
  }
  addCoins(id, amount, reason = 'unknown', options = {}) {
    this.ensureUser(id, options);
    const value = validInt(amount);
    if (value <= 0) return { ok: false, balance: this.getCoins(id), added: 0, reason: 'amount' };
    if (this.isCoinUnlimited(id)) {
      return { ok: true, balance: this.getCoins(id), added: 0, unlimited: true };
    }
    return this.repositories.economy.credit({ userJid: id, amount: value, reason });
  }
  addIncome(id, amount, reason = 'income', options = {}) {
    this.ensureUser(id, options);
    const value = validInt(amount);
    if (value <= 0) return { ok: false, balance: this.getCoins(id), added: 0, reason: 'amount' };
    const now = Number.isFinite(Number(options.now)) ? Number(options.now) : Date.now();
    let result;
    this.database.transaction(() => {
      const user = this.database.get('SELECT coins FROM users WHERE jid=?', [id]);
      if (!user) throw new Error('Economy user not found: ' + id);
      const currentBalance = Number(user.coins);
      const income = reserveDailyIncome(this.database, id, value, now, currentBalance);
      if (!income.ok) {
        result = { ...income, balance: Number.isSafeInteger(currentBalance) ? currentBalance : 0, added: 0 };
        return;
      }
      const balance = currentBalance + income.amount;
      if (!Number.isSafeInteger(currentBalance) || currentBalance < 0
        || !Number.isSafeInteger(balance) || balance > MAX_COIN_BALANCE) {
        throw new RangeError('Coin balance exceeds the safe integer range.');
      }
      this.database.exec('UPDATE users SET coins=?,updated_at=? WHERE jid=?', [balance, now, id]);
      this.database.exec(
        "INSERT INTO economy_transactions (user_jid,type,amount,balance_after,reason,created_at) VALUES (?,'credit',?,?,?,?)",
        [id, income.amount, balance, reason, now],
      );
      result = { ...income, ok: true, amount: income.amount, added: income.amount, balance };
    });
    return result;
  }
  addCoinsOnce(id, amount, reason, idempotencyKey, options = {}) {
    this.ensureUser(id, options);
    const value = validInt(amount);
    if (value <= 0) return { ok: false, balance: this.getCoins(id), added: 0, reason: 'amount' };
    if (this.isCoinUnlimited(id)) {
      return { ok: true, balance: this.getCoins(id), added: 0, unlimited: true };
    }
    return this.repositories.economy.creditOnce({
      userJid: id,
      amount: value,
      reason,
      idempotencyKey,
    });
  }
  spendCoins(id, amount, reason = 'feature', options = {}) {
    this.ensureUser(id, options);
    const value = validInt(amount);
    if (value <= 0) return { ok: false, balance: this.getCoins(id), required: value };
    if (this.isCoinUnlimited(id)) return { ok: true, balance: this.getCoins(id), spent: 0, required: value, unlimited: true };
    return this.repositories.economy.debit({ userJid: id, amount: value, reason });
  }
  persist() { return this.database.persist(); }
  consumeLimit(id, options = {}) {
    this.ensureUser(id, options);
    if (this.isPremiumLimitUnlimited(id)) {
      const owner = this.isOwnerAccount(id);
      const receipt = { ok: true, source: owner ? 'owner' : 'premium', premium: !owner, unlimited: true };
      this.limitReceipts.add(receipt);
      return receipt;
    }
    let result = { ok: false };
    this.database.transaction(() => {
      const wallet = this.database.get('SELECT daily_limit,bonus_limit,last_daily_reset FROM economy_wallets WHERE user_jid=?', [id]);
      if (!wallet) return;
      const daily = Number(wallet.daily_limit), bonus = Number(wallet.bonus_limit);
      if (!Number.isSafeInteger(daily) || !Number.isSafeInteger(bonus) || daily < 0 || bonus < 0) return;
      let source = null;
      if (daily > 0) {
        this.database.exec('UPDATE economy_wallets SET daily_limit=daily_limit-1,updated_at=? WHERE user_jid=?', [Date.now(),id]);
        source = 'daily';
      } else if (bonus > 0) {
        this.database.exec('UPDATE economy_wallets SET bonus_limit=bonus_limit-1,updated_at=? WHERE user_jid=?', [Date.now(),id]);
        source = 'bonus';
      }
      if (!source) return;
      const reservationId = randomUUID();
      const resetDay = source === 'daily' ? wallet.last_daily_reset : null;
      this.database.exec(
        'INSERT INTO economy_limit_reservations (id,user_jid,source,reset_day,status,created_at) VALUES (?,?,?,?,?,?)',
        [reservationId,id,source,resetDay,'pending',Date.now()],
      );
      result = { ok: true, source, resetDay, reservationId };
    });
    if (result.ok) this.limitReceipts.add(result);
    return result;
  }
  commitLimit(id, receipt) {
    if (!receipt || typeof receipt !== 'object' || !receipt.ok || !this.limitReceipts.has(receipt)) return false;
    if (receipt.unlimited === true && ['owner', 'premium'].includes(receipt.source)) { this.limitReceipts.delete(receipt); return true; }
    if (typeof receipt.reservationId !== 'string') return false;
    let committed = false;
    this.database.transaction(() => {
      const reservation = this.database.get(
        'SELECT status FROM economy_limit_reservations WHERE id=? AND user_jid=?',
        [receipt.reservationId,id],
      );
      if (reservation?.status === 'committed') { committed = true; return; }
      if (reservation?.status !== 'pending') return;
      this.database.exec(
        "UPDATE economy_limit_reservations SET status='committed',finished_at=? WHERE id=? AND user_jid=? AND status='pending'",
        [Date.now(),receipt.reservationId,id],
      );
      committed = this.database.get(
        'SELECT status FROM economy_limit_reservations WHERE id=? AND user_jid=?',
        [receipt.reservationId,id],
      )?.status === 'committed';
    });
    if (committed) this.limitReceipts.delete(receipt);
    return committed;
  }
  refundLimit(id, receipt) {
    if (!receipt || typeof receipt !== 'object' || !receipt.ok || !this.limitReceipts.has(receipt)) return false;
    if (receipt.premium === true && receipt.source === 'premium') { this.limitReceipts.delete(receipt); return true; }
    if (typeof receipt.reservationId !== 'string') return false;
    let refunded = false;
    this.database.transaction(() => {
      const reservation = this.database.get(
        'SELECT source,reset_day,status FROM economy_limit_reservations WHERE id=? AND user_jid=?',
        [receipt.reservationId,id],
      );
      if (reservation?.status !== 'pending') return;
      const wallet = this.database.get('SELECT daily_limit,bonus_limit,last_daily_reset FROM economy_wallets WHERE user_jid=?', [id]);
      if (!wallet) return;
      const source = reservation.source;
      const column = source === 'bonus' ? 'bonus_limit' : source === 'daily' ? 'daily_limit' : null;
      if (!column) return;
      // A daily reservation from a previous WIB day is closed without restoring
      // quota into the new day's allowance. Bonus quota is never reset.
      const shouldRestore = source !== 'daily' || (wallet.last_daily_reset === reservation.reset_day && reservation.reset_day === todayWIB());
      if (shouldRestore) {
        const currentLimit = Number(wallet[column]);
        const totalLimit = Number(wallet.daily_limit) + Number(wallet.bonus_limit);
        if (!Number.isSafeInteger(currentLimit) || currentLimit < 0
          || !Number.isSafeInteger(totalLimit) || !Number.isSafeInteger(totalLimit + 1)
          || !Number.isSafeInteger(currentLimit + 1)) return;
        this.database.exec(`UPDATE economy_wallets SET ${column}=${column}+1,updated_at=? WHERE user_jid=?`, [Date.now(),id]);
      }
      this.database.exec(
        "UPDATE economy_limit_reservations SET status='refunded',finished_at=? WHERE id=? AND user_jid=? AND status='pending'",
        [Date.now(),receipt.reservationId,id],
      );
      refunded = true;
    });
    if (refunded) this.limitReceipts.delete(receipt);
    return refunded;
  }
  recoverPendingLimitReservations() {
    let recovered = 0;
    let restored = 0;
    this.database.transaction(() => {
      const pending = this.database.all(
        "SELECT id,user_jid,source,reset_day FROM economy_limit_reservations WHERE status='pending' ORDER BY created_at,id",
      );
      for (const reservation of pending) {
        const wallet = this.database.get(
          'SELECT daily_limit,bonus_limit,last_daily_reset FROM economy_wallets WHERE user_jid=?',
          [reservation.user_jid],
        );
        if (!wallet) {
          this.database.exec(
            "UPDATE economy_limit_reservations SET status='refunded',finished_at=? WHERE id=? AND status='pending'",
            [Date.now(),reservation.id],
          );
          recovered += 1;
          continue;
        }
        const column = reservation.source === 'bonus' ? 'bonus_limit'
          : reservation.source === 'daily' ? 'daily_limit' : null;
        if (!column) continue;
        const shouldRestore = reservation.source !== 'daily'
          || (wallet.last_daily_reset === reservation.reset_day && reservation.reset_day === todayWIB());
        if (shouldRestore) {
          const currentLimit = Number(wallet[column]);
          const totalLimit = Number(wallet.daily_limit) + Number(wallet.bonus_limit);
          if (!Number.isSafeInteger(currentLimit) || currentLimit < 0
            || !Number.isSafeInteger(totalLimit) || !Number.isSafeInteger(totalLimit + 1)
            || !Number.isSafeInteger(currentLimit + 1)) continue;
          this.database.exec(`UPDATE economy_wallets SET ${column}=${column}+1,updated_at=? WHERE user_jid=?`, [Date.now(),reservation.user_jid]);
          restored += 1;
        }
        this.database.exec(
          "UPDATE economy_limit_reservations SET status='refunded',finished_at=? WHERE id=? AND status='pending'",
          [Date.now(),reservation.id],
        );
        recovered += 1;
      }
      const retentionCutoff = Date.now() - 90 * DAY;
      this.database.exec(
        "DELETE FROM economy_limit_reservations WHERE status IN ('committed','refunded') AND finished_at < ?",
        [retentionCutoff],
      );
    });
    return { recovered, restored };
  }
  gameReward() {
    const total = GAME_REWARDS.reduce((sum, item) => sum + item.weight, 0);
    let pick = Math.random() * total;
    for (const item of GAME_REWARDS) { pick -= item.weight; if (pick < 0) return item.value; }
    return GAME_REWARDS[0].value;
  }
  claimHourly(id, now = Date.now(), options = {}) {
    this.ensureUser(id, options);
    let result;
    this.database.transaction(() => {
      const user = this.database.get('SELECT coins, last_hourly_claim FROM users WHERE jid = ?', [id]);
      const remaining = Math.max(0, HOUR - (now - (Number(user.last_hourly_claim) || 0)));
      if (remaining) { result = { ok: false, remaining, balance: Number(user.coins) || 0 }; return; }
      const currentBalance = Math.max(0, Number(user.coins) || 0);
      const income = reserveDailyIncome(this.database, id, HOURLY_REWARD, now, currentBalance);
      if (!income.ok) { result = { ...income, balance: currentBalance }; return; }
      const balance = currentBalance + income.amount;
      if (!Number.isSafeInteger(currentBalance) || !Number.isSafeInteger(balance) || balance > MAX_COIN_BALANCE) {
        throw new RangeError('Coin balance exceeds the safe integer range.');
      }
      this.database.exec('UPDATE users SET coins = ?, last_hourly_claim = ?, updated_at = ? WHERE jid = ?', [balance, now, now, id]);
      this.database.exec("INSERT INTO economy_transactions (user_jid,type,amount,balance_after,reason,created_at) VALUES (?,'credit',?,?,?,?)", [id, income.amount, balance, 'hourly:claim', now]);
      result = { ok: true, amount: income.amount, balance, remainingIncome: income.remaining, capped: income.capped };
    });
    return result;
  }
  claimDaily(id, now = Date.now(), options = {}) {
    this.ensureUser(id, options);
    const today = todayWIB(now);
    let result;
    this.database.transaction(() => {
      const user = this.database.get('SELECT coins,last_daily_claim,daily_streak FROM users WHERE jid = ?', [id]);
      if (user.last_daily_claim === today) { result = { ok: false, already: true, balance: Number(user.coins) || 0 }; return; }
      const yesterday = todayWIB(now - DAY);
      const streak = user.last_daily_claim === yesterday ? Math.min(7, (Number(user.daily_streak) || 0) + 1) : 1;
      const amount = DAILY_REWARDS[streak - 1];
      const currentBalance = Math.max(0, Number(user.coins) || 0);
      const income = reserveDailyIncome(this.database, id, amount, now, currentBalance);
      if (!income.ok) { result = { ...income, balance: currentBalance }; return; }
      const balance = currentBalance + income.amount;
      if (!Number.isSafeInteger(currentBalance) || !Number.isSafeInteger(balance) || balance > MAX_COIN_BALANCE) {
        throw new RangeError('Coin balance exceeds the safe integer range.');
      }
      this.database.exec('UPDATE users SET coins=?,last_daily_claim=?,daily_streak=?,updated_at=? WHERE jid=?', [balance, today, streak, now, id]);
      this.database.exec("INSERT INTO economy_transactions (user_jid,type,amount,balance_after,reason,created_at) VALUES (?,'credit',?,?,?,?)", [id, income.amount, balance, 'daily:claim', now]);
      result = { ok: true, amount: income.amount, balance, streak, remainingIncome: income.remaining, capped: income.capped };
    });
    return result;
  }
  buyLimit(id, amount, options = {}) {
    const item = SHOP.find((entry) => entry.amount === validInt(amount));
    if (!item) return { ok: false, reason: 'item' };
    if (this.isPremiumLimitUnlimited(id)) {
      return {
        ok: false,
        reason: 'limit_unlimited',
        amount: item.amount,
        balance: this.getCoins(id),
        balanceDisplay: this.formatCoinBalance(id),
      };
    }
    this.ensureUser(id, options);
    let result;
    this.database.transaction(() => {
      const user = this.database.get('SELECT coins,coin_unlimited,number FROM users WHERE jid=?', [id]);
      const balance = Number(user.coins) || 0;
      const coinUnlimited = this.isCoinUnlimited(id, user);
      const wallet = this.database.get('SELECT daily_limit,bonus_limit FROM economy_wallets WHERE user_jid=?', [id]);
      const dailyLimit = Number(wallet.daily_limit);
      const currentBonus = Number(wallet.bonus_limit);
      const totalLimit = dailyLimit + currentBonus;
      if (!Number.isSafeInteger(balance) || !Number.isSafeInteger(dailyLimit)
        || !Number.isSafeInteger(currentBonus) || dailyLimit < 0 || currentBonus < 0
        || !Number.isSafeInteger(totalLimit) || !Number.isSafeInteger(totalLimit + item.amount)) {
        result = { ok: false, reason: 'balance_limit', balance };
        return;
      }
      if (!coinUnlimited && balance < item.price) { result = { ok: false, reason: 'funds', balance, price: item.price }; return; }
      const nextBalance = coinUnlimited ? balance : balance - item.price;
      if (!coinUnlimited) this.database.exec('UPDATE users SET coins=?,updated_at=? WHERE jid=?', [nextBalance, Date.now(), id]);
      this.database.exec('UPDATE economy_wallets SET bonus_limit=?,updated_at=? WHERE user_jid=?', [currentBonus + item.amount, Date.now(), id]);
      if (!coinUnlimited) this.database.exec("INSERT INTO economy_transactions (user_jid,type,amount,balance_after,reason,created_at) VALUES (?,'debit',?,?,?,?)", [id, item.price, nextBalance, 'shop:limit', Date.now()]);
      result = {
        ok: true,
        amount: item.amount,
        price: coinUnlimited ? 0 : item.price,
        balance: nextBalance,
        unlimited: coinUnlimited,
        balanceDisplay: formatCoinDisplay(nextBalance, coinUnlimited),
      };
    });
    return result;
  }
  transfer(from, to, amount, options = {}) {
    const value = validInt(amount);
    if (!isTransferJid(from) || !isTransferJid(to)) return { ok: false, reason: 'recipient' };
    if (value < ECONOMY_CONFIG.spending.transfer.minAmount
      || value > ECONOMY_CONFIG.spending.transfer.maxAmount) return { ok: false, reason: 'amount' };

    const normalizeList = (items) => (Array.isArray(items) ? items : [items])
      .map(normalizeAccountJid).filter(Boolean);
    const senderAliases = new Set([from, ...normalizeList(options.senderAliases)].map(normalizeAccountJid).filter(Boolean));
    const recipientCandidates = [...new Set([to, ...normalizeList(options.recipientAliases)]
      .map(normalizeAccountJid).filter(Boolean))];
    if (recipientCandidates.some((jid) => senderAliases.has(jid))) return { ok: false, reason: 'self' };

    const botAliases = new Set([
      ...normalizeList(options.botJid),
      ...normalizeList(options.botAliases),
    ]);
    if (recipientCandidates.some((jid) => botAliases.has(jid))) return { ok: false, reason: 'bot' };

    const feeRate = Number(ECONOMY_CONFIG.spending.transfer.feeRate);
    if (!Number.isFinite(feeRate) || feeRate < 0 || feeRate >= 1) {
      throw new RangeError('Transfer fee configuration is invalid.');
    }
    const fee = ECONOMY_CONFIG.spending.transfer.feeRounding === 'ceil'
      ? Math.ceil(value * feeRate)
      : Math.round(value * feeRate);
    const totalDebit = value + fee;
    if (!Number.isSafeInteger(fee) || fee < 0 || !Number.isSafeInteger(totalDebit)) {
      return { ok: false, reason: 'amount' };
    }

    this.ensureUser(from, options);
    let receiver = null;
    for (const candidate of recipientCandidates) {
      const existing = this.database.get('SELECT jid,is_bot,coins FROM users WHERE jid=?', [candidate]);
      if (existing?.is_bot) return { ok: false, reason: 'bot' };
      if (existing) { receiver = existing; break; }
    }
    if (!receiver) {
      const rawRecipient = recipientCandidates[0];
      this.ensureUser(rawRecipient);
      receiver = this.database.get('SELECT jid,is_bot,coins FROM users WHERE jid=?', [rawRecipient]);
    }
    if (!receiver || receiver.is_bot) return { ok: false, reason: 'recipient' };
    const recipientJid = receiver.jid;

    let result;
    this.database.transaction(() => {
      const sender = this.database.get('SELECT coins,coin_unlimited,number FROM users WHERE jid=?', [from]);
      const currentReceiver = this.database.get('SELECT coins,is_bot,coin_unlimited,number FROM users WHERE jid=?', [recipientJid]);
      if (!sender || !currentReceiver) { result = { ok: false, reason: 'recipient' }; return; }
      if (currentReceiver.is_bot) { result = { ok: false, reason: 'bot' }; return; }
      const balance = Number(sender.coins);
      const senderUnlimited = this.isCoinUnlimited(from, sender)
        || normalizeList(options.senderAliases).some((alias) => this.isOwnerAccount(alias));
      const receiverUnlimited = this.isCoinUnlimited(recipientJid, currentReceiver)
        || recipientCandidates.some((candidate) => this.isOwnerAccount(candidate));
      if (senderUnlimited && !receiverUnlimited) {
        result = {
          ok: false,
          reason: 'unlimited_sender_transfer_blocked',
          balance,
          unlimited: true,
        };
        return;
      }
      const chargedFee = senderUnlimited ? 0 : fee;
      const chargedTotalDebit = value + chargedFee;
      const receiverBalanceBefore = Number(currentReceiver.coins);
      if (!Number.isSafeInteger(balance) || balance < 0
        || !Number.isSafeInteger(receiverBalanceBefore) || receiverBalanceBefore < 0) {
        result = { ok: false, reason: 'balance_limit', balance: Number.isSafeInteger(balance) ? balance : 0 };
        return;
      }
      if (!senderUnlimited && balance < chargedTotalDebit) {
        result = { ok: false, reason: 'funds', balance, amount: value, fee: chargedFee, totalDebit: chargedTotalDebit };
        return;
      }
      const senderBalance = senderUnlimited ? balance : balance - chargedTotalDebit;
      const receiverBalance = receiverUnlimited ? receiverBalanceBefore : receiverBalanceBefore + value;
      if (!receiverUnlimited && (!Number.isSafeInteger(receiverBalance) || receiverBalance > MAX_COIN_BALANCE)) {
        result = { ok: false, reason: 'recipient_balance_limit', balance };
        return;
      }
      const now = Date.now();
      if (!senderUnlimited) this.database.exec('UPDATE users SET coins=?,updated_at=? WHERE jid=?', [senderBalance, now, from]);
      if (!receiverUnlimited) this.database.exec('UPDATE users SET coins=?,updated_at=? WHERE jid=?', [receiverBalance, now, recipientJid]);
      this.database.exec(
        "INSERT INTO economy_transactions (user_jid,type,amount,balance_after,reason,created_at) VALUES (?, 'transfer_out', ?, ?, ?, ?)",
        [from, value, senderBalance, recipientJid, now],
      );
      if (chargedFee > 0) {
        this.database.exec(
          "INSERT INTO economy_transactions (user_jid,type,amount,balance_after,reason,created_at) VALUES (?, 'transfer_fee', ?, ?, ?, ?)",
          [from, chargedFee, senderBalance, 'transfer:fee:5%', now],
        );
      }
      this.database.exec(
        "INSERT INTO economy_transactions (user_jid,type,amount,balance_after,reason,created_at) VALUES (?, 'transfer_in', ?, ?, ?, ?)",
        [recipientJid, value, receiverBalance, from, now],
      );
      result = { ok: true, amount: value, fee: chargedFee, totalDebit: senderUnlimited ? 0 : chargedTotalDebit, balance: senderBalance, recipientJid, unlimited: senderUnlimited };
    });
    return result;
  }
  createCode({ code, amount, maxUses, expiresAt = null, createdBy }) {
    const normalized = String(code || '').trim().toUpperCase();
    const reward = validInt(amount), uses = validInt(maxUses);
    if (!/^[A-Z0-9_-]{4,32}$/.test(normalized) || reward < 1 || reward > MAX_REDEEM_REWARD || uses < 1 || uses > 10000) return { ok: false };
    try { this.database.exec('INSERT INTO economy_redeem_codes(code,amount,max_uses,expires_at,created_by,created_at) VALUES(?,?,?,?,?,?)', [normalized,reward,uses,expiresAt,createdBy,Date.now()]); return { ok: true, code: normalized }; }
    catch (error) {
      if (/UNIQUE constraint failed: economy_redeem_codes\.code/i.test(String(error?.message ?? error))) return { ok: false, duplicate: true };
      throw error;
    }
  }
  redeem(id, code, options = {}) {
    this.ensureUser(id, options);
    const normalized = String(code || '').trim().toUpperCase();
    let result;
    this.database.transaction(() => {
      const item = this.database.get('SELECT * FROM economy_redeem_codes WHERE code=?', [normalized]);
      if (!item || (item.expires_at && Number(item.expires_at) <= Date.now()) || Number(item.uses) >= Number(item.max_uses)) { result = { ok: false }; return; }
      if (this.database.get('SELECT code FROM economy_redeem_uses WHERE code=? AND user_jid=?', [normalized,id])) { result = { ok: false, used: true }; return; }
      const user = this.database.get('SELECT coins FROM users WHERE jid=?', [id]);
      const currentBalance = Math.max(0, Number(user.coins) || 0);
      const now = Date.now();
      const income = reserveDailyIncome(this.database, id, Number(item.amount), now, currentBalance);
      if (!income.ok) { result = { ...income, balance: currentBalance }; return; }
      const balance = currentBalance + income.amount;
      if (!Number.isSafeInteger(currentBalance) || !Number.isSafeInteger(balance) || balance > MAX_COIN_BALANCE) {
        throw new RangeError('Coin balance exceeds the safe integer range.');
      }
      this.database.exec('UPDATE users SET coins=?,updated_at=? WHERE jid=?', [balance,now,id]);
      this.database.exec('UPDATE economy_redeem_codes SET uses=uses+1 WHERE code=?', [normalized]);
      this.database.exec('INSERT INTO economy_redeem_uses(code,user_jid,redeemed_at) VALUES(?,?,?)', [normalized,id,now]);
      this.database.exec("INSERT INTO economy_transactions (user_jid,type,amount,balance_after,reason,created_at) VALUES (?,'credit',?,?,?,?)", [id,income.amount,balance,'redeem:'+normalized,now]);
      result = { ok: true, amount: income.amount, requestedAmount: Number(item.amount), balance, remainingIncome: income.remaining, capped: income.capped };
    });
    return result;
  }
  leaderboard(groupId, limit = 10) {
    return this.database.all('SELECT u.jid,u.push_name,u.coins FROM economy_group_members gm JOIN users u ON u.jid=gm.user_jid WHERE gm.group_jid=? ORDER BY u.coins DESC LIMIT ?', [groupId, Math.max(1, Math.min(10, validInt(limit) || 10))]);
  }
  touchGroupMember(groupId, userId) {
    if (!groupId?.endsWith('@g.us') || !userId) return false;
    const key = `${groupId}:${userId}`;
    const now = Date.now();
    const previous = this.groupMemberTouches.get(key);
    if (previous !== undefined && now - previous < GROUP_MEMBER_TOUCH_INTERVAL_MS) return false;

    this.database.exec('INSERT INTO economy_group_members(group_jid,user_jid,last_seen_at) VALUES(?,?,?) ON CONFLICT(group_jid,user_jid) DO UPDATE SET last_seen_at=excluded.last_seen_at', [groupId,userId,now]);
    this.groupMemberTouches.delete(key);
    this.groupMemberTouches.set(key, now);
    while (this.groupMemberTouches.size > MAX_GROUP_MEMBER_TOUCH_CACHE) {
      this.groupMemberTouches.delete(this.groupMemberTouches.keys().next().value);
    }
    return true;
  }
  addLimit(id, amount) {
    if (this.isPremiumLimitUnlimited(id)) return { ok: false, reason: 'limit_unlimited', wallet: this.getWallet(id) };
    this.ensureUser(id);
    const value = validInt(amount);
    if (value < 1 || value > 100000) return { ok: false };
    const wallet = this.database.get('SELECT daily_limit,bonus_limit FROM economy_wallets WHERE user_jid=?', [id]);
    const daily = Number(wallet.daily_limit);
    const current = Number(wallet.bonus_limit);
    const total = daily + current;
    if (!Number.isSafeInteger(daily) || !Number.isSafeInteger(current) || daily < 0 || current < 0
      || !Number.isSafeInteger(total) || !Number.isSafeInteger(total + value)) {
      return { ok: false, reason: 'balance_limit' };
    }
    this.database.exec('UPDATE economy_wallets SET bonus_limit=bonus_limit+?,updated_at=? WHERE user_jid=?', [value,Date.now(),id]);
    return { ok: true, wallet: this.getWallet(id) };
  }
  takeLimit(id, amount) {
    if (this.isPremiumLimitUnlimited(id)) return { ok: false, reason: 'limit_unlimited', wallet: this.getWallet(id) };
    this.ensureUser(id);
    const value = validInt(amount);
    if (value < 1) return { ok: false };
    let result = { ok: false };
    this.database.transaction(() => {
      const wallet = this.database.get('SELECT daily_limit,bonus_limit FROM economy_wallets WHERE user_jid=?', [id]);
      const daily = Number(wallet.daily_limit), bonus = Number(wallet.bonus_limit);
      const total = daily + bonus;
      if (!Number.isSafeInteger(daily) || !Number.isSafeInteger(bonus) || daily < 0 || bonus < 0
        || !Number.isSafeInteger(total) || total < value) { result = { ok: false, total: Number.isSafeInteger(total) ? total : 0 }; return; }
      const fromBonus = Math.min(bonus, value);
      const fromDaily = value - fromBonus;
      this.database.exec('UPDATE economy_wallets SET bonus_limit=bonus_limit-?,daily_limit=daily_limit-?,updated_at=? WHERE user_jid=?', [fromBonus,fromDaily,Date.now(),id]);
      result = { ok: true, wallet: this.getWallet(id) };
    });
    return result;
  }
  steal(attackerJid, victimJid, options = {}) {
    const rules = options.rules ?? {
      attackerMinBalance: 150, victimMinBalance: 300, successRate: 0.4,
      successPercentMin: 5, successPercentMax: 10, successHardCap: 250,
      failureFinePercent: 10, failureFineMin: 50, failureFineMax: 150,
      attackerCooldownMs: 3600000, victimShieldMs: 7200000, attemptsPerWibDay: 5,
    };
    const attacker = normalizeAccountJid(attackerJid), victim = normalizeAccountJid(victimJid);
    const now = Number.isSafeInteger(options.now) ? options.now : Date.now();
    if (!attacker || !victim || attacker === victim) return { ok: false, reason: 'self' };
    this.ensureUser(attacker, { pushName: options.attackerName ?? null });
    this.ensureUser(victim, { pushName: options.victimName ?? null });
    let result = null;
    this.database.transaction(() => {
      const a = this.database.get('SELECT jid,coins,is_bot FROM users WHERE jid=?', [attacker]);
      const v = this.database.get('SELECT jid,coins,is_bot FROM users WHERE jid=?', [victim]);
      if (!a || !v) { result = { ok: false, reason: 'account' }; return; }
      if (a.is_bot || v.is_bot || this.isCoinUnlimited(attacker, a) || this.isCoinUnlimited(victim, v)
        || this.isOwnerAccount(attacker, a) || this.isOwnerAccount(victim, v)
        || (options.botAliases ?? []).includes(attacker) || (options.botAliases ?? []).includes(victim)
        || (options.ownerAliases ?? []).includes(attacker) || (options.ownerAliases ?? []).includes(victim)) {
        result = { ok: false, reason: 'protected' }; return;
      }
      const ab = Number(a.coins), vb = Number(v.coins);
      if (!Number.isFinite(ab) || !Number.isSafeInteger(ab) || ab < rules.attackerMinBalance) {
        result = { ok: false, reason: 'attacker_funds', balance: Number.isFinite(ab) ? ab : 0 }; return;
      }
      if (!Number.isFinite(vb) || !Number.isSafeInteger(vb) || vb < rules.victimMinBalance) {
        result = { ok: false, reason: 'victim_funds' }; return;
      }
      const day = todayWIB(now);
      const used = Number(this.database.get(
        'SELECT used FROM economy_daily_limits WHERE user_jid=? AND limit_key=? AND limit_day=?',
        [attacker, 'steal_attempts', day],
      )?.used ?? 0);
      if (used >= rules.attemptsPerWibDay) { result = { ok: false, reason: 'daily_limit' }; return; }
      const cooldown = Number(this.database.get(
        'SELECT expires_at FROM economy_cooldowns WHERE user_jid=? AND cooldown_key=?',
        [attacker, 'steal_attacker'],
      )?.expires_at ?? 0);
      if (cooldown > now) { result = { ok: false, reason: 'cooldown', remaining: cooldown - now }; return; }
      const shield = Number(this.database.get(
        'SELECT expires_at FROM economy_cooldowns WHERE user_jid=? AND cooldown_key=?',
        [victim, 'steal_shield'],
      )?.expires_at ?? 0);
      if (shield > now) { result = { ok: false, reason: 'shield', remaining: shield - now }; return; }
      this.database.exec(`INSERT INTO economy_daily_limits(user_jid,limit_key,limit_day,used,updated_at) VALUES(?,?,?,?,?)
        ON CONFLICT(user_jid,limit_key,limit_day) DO UPDATE SET used=used+1,updated_at=excluded.updated_at`,
      [attacker, 'steal_attempts', day, 1, now]);
      this.database.exec(`INSERT INTO economy_cooldowns(user_jid,cooldown_key,expires_at,updated_at) VALUES(?,?,?,?)
        ON CONFLICT(user_jid,cooldown_key) DO UPDATE SET expires_at=excluded.expires_at,updated_at=excluded.updated_at`,
      [attacker, 'steal_attacker', now + rules.attackerCooldownMs, now]);
      if (Math.random() < rules.successRate) {
        const pct = rules.successPercentMin + Math.random() * (rules.successPercentMax - rules.successPercentMin);
        const amount = Math.min(rules.successHardCap, Math.max(1, Math.floor(vb * pct / 100)));
        const nextA = ab + amount, nextV = vb - amount;
        if (!Number.isSafeInteger(nextA) || nextA > MAX_COIN_BALANCE) { result = { ok: false, reason: 'balance_limit' }; return; }
        this.database.exec('UPDATE users SET coins=?,updated_at=? WHERE jid=?', [nextA, now, attacker]);
        this.database.exec('UPDATE users SET coins=?,updated_at=? WHERE jid=?', [nextV, now, victim]);
        this.database.exec("INSERT INTO economy_transactions(user_jid,type,amount,balance_after,reason,created_at) VALUES(?,'steal_in',?,?,?,?)", [attacker, amount, nextA, victim, now]);
        this.database.exec("INSERT INTO economy_transactions(user_jid,type,amount,balance_after,reason,created_at) VALUES(?,'steal_out',?,?,?,?)", [victim, amount, nextV, attacker, now]);
        this.database.exec(`INSERT INTO economy_cooldowns(user_jid,cooldown_key,expires_at,updated_at) VALUES(?,?,?,?)
          ON CONFLICT(user_jid,cooldown_key) DO UPDATE SET expires_at=excluded.expires_at,updated_at=excluded.updated_at`,
        [victim, 'steal_shield', now + rules.victimShieldMs, now]);
        result = { ok: true, success: true, amount, attackerBalance: nextA, victimBalance: nextV };
      } else {
        const fine = Math.min(rules.failureFineMax, Math.max(rules.failureFineMin, Math.floor(ab * rules.failureFinePercent / 100)));
        const charged = Math.min(ab, fine), nextA = ab - charged;
        this.database.exec('UPDATE users SET coins=?,updated_at=? WHERE jid=?', [nextA, now, attacker]);
        this.database.exec("INSERT INTO economy_transactions(user_jid,type,amount,balance_after,reason,created_at) VALUES(?,'steal_fine',?,?,?,?)", [attacker, charged, nextA, 'steal:failed:coin_sink', now]);
        result = { ok: true, success: false, fine: charged, attackerBalance: nextA };
      }
    });
    return result;
  }
  resetEconomy(id) {
    this.ensureUser(id);
    const now = Date.now();
    this.database.transaction(() => {
      this.database.exec('UPDATE users SET coins=100,last_daily_claim=NULL,daily_streak=0,last_hourly_claim=0,last_claim_at=0,updated_at=? WHERE jid=?', [now,id]);
      this.database.exec('UPDATE economy_wallets SET daily_limit=?,bonus_limit=0,last_daily_reset=?,updated_at=? WHERE user_jid=?', [this.dailyLimit,todayWIB(now),now,id]);
      this.database.exec("INSERT INTO economy_transactions (user_jid,type,amount,balance_after,reason,created_at) VALUES (?,'admin_reset',0,100,'admin:reseteco',?)", [id,now]);
    });
    return this.getWallet(id);
  }
  history(id, limit = 20) { this.ensureUser(id); return this.repositories.economy.history(id, limit); }
}
export const economyDefaults = Object.freeze({ newUserCoins: 100, dailyLimit: DAILY_LIMIT, hourlyReward: HOURLY_REWARD, hourlyCooldownMs: HOUR, dailyRewards: DAILY_REWARDS, shop: SHOP, gameRewards: GAME_REWARDS, dailyIncomeCap: ECONOMY_CONFIG.income.dailyCap, transferFeeRate: ECONOMY_CONFIG.spending.transfer.feeRate });
