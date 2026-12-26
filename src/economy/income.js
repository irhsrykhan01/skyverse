import { ECONOMY_CONFIG, getEconomyDay } from './config.js';

// Must be called inside the caller's SQLite transaction. The composite primary
// key makes the cap global per canonical user and WIB day, across all chats.
export function reserveDailyIncome(database, userJid, requestedAmount, at = Date.now(), currentBalance = null) {
  const requested = Number(requestedAmount);
  const cap = ECONOMY_CONFIG.income.dailyCap;
  if (!userJid || !Number.isSafeInteger(requested) || requested < 1) {
    return { ok: false, amount: 0, reason: 'amount', remaining: 0 };
  }
  const day = getEconomyDay(at);
  const row = database.get(
    'SELECT amount FROM economy_daily_income WHERE user_jid = ? AND income_day = ?',
    [userJid, day],
  );
  const earned = Number(row?.amount ?? 0);
  if (!Number.isSafeInteger(earned) || earned < 0) {
    return { ok: false, amount: 0, reason: 'ledger_invalid', remaining: 0 };
  }
  const remaining = Math.max(0, cap - earned);
  const balance = currentBalance == null ? null : Number(currentBalance);
  if (balance != null && (!Number.isSafeInteger(balance) || balance < 0)) {
    return { ok: false, amount: 0, reason: 'balance_limit', remaining, cap };
  }
  const cappedRequest = Math.min(requested, remaining);
  const balanceRoom = balance == null ? Number.MAX_SAFE_INTEGER : Number.MAX_SAFE_INTEGER - balance;
  if (balanceRoom < cappedRequest) {
    return { ok: false, amount: 0, reason: 'balance_limit', remaining, cap };
  }
  const amount = cappedRequest;
  if (amount < 1) return { ok: false, amount: 0, reason: 'daily_cap', remaining: 0, cap };
  database.exec(
    `INSERT INTO economy_daily_income (user_jid, income_day, amount, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(user_jid, income_day) DO UPDATE SET
       amount = economy_daily_income.amount + excluded.amount,
       updated_at = excluded.updated_at`,
    [userJid, day, amount, at],
  );
  return { ok: true, amount, remaining: remaining - amount, capped: amount < requested, cap, day };
}
