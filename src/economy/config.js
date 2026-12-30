/**
 * Single source of truth for SkyVerse economy tuning.
 *
 * Values in this file are policy/configuration only. Existing balances,
 * XP, premium entitlements and wallet limits are never migrated or rewritten.
 */
export const UNLIMITED_SYMBOL = '\u221E';

export const ECONOMY_CONFIG = Object.freeze({
  timezone: 'Asia/Jakarta',
  currency: Object.freeze({ name: 'Coin', symbol: '🪙' }),
  premium: Object.freeze({ coinBonuses: Object.freeze({ 604800000: 1000, 2592000000: 5000, 7776000000: 20000 }) }),
  limits: Object.freeze({
    dailyWalletLimit: 10,
    maxCoinBalance: Number.MAX_SAFE_INTEGER,
    maxRedeemReward: 1_000_000,
    maxRedeemUses: 10_000,
  }),
  income: Object.freeze({
    dailyCap: 300,
    hourly: Object.freeze({ reward: 15, cooldownMs: 90 * 60 * 1000 }),
    daily: Object.freeze({ rewardsByStreak: Object.freeze([80, 95, 110, 125, 140, 165, 275]) }),
    attendance: Object.freeze({
      rewards: Object.freeze({ Hadir: 12, Izin: 5, Sakit: 5, Alpha: 0 }),
      durationMs: 15 * 60 * 1000,
    }),
    games: Object.freeze({
      dailyCap: 300,
      cooldownMs: 5 * 60 * 1000,
      rewards: Object.freeze([
        Object.freeze({ value: 2, weight: 40 }),
        Object.freeze({ value: 3, weight: 25 }),
        Object.freeze({ value: 5, weight: 18 }),
        Object.freeze({ value: 7, weight: 10 }),
        Object.freeze({ value: 10, weight: 5 }),
        Object.freeze({ value: 14, weight: 2 }),
      ]),
    }),
  }),
  spending: Object.freeze({
    transfer: Object.freeze({
      minAmount: 100,
      maxAmount: 5_000,
      feeRate: 0.05,
      feeRounding: 'ceil',
    }),
    shop: Object.freeze({
      limitItems: Object.freeze([
        Object.freeze({ amount: 5, price: 150 }),
        Object.freeze({ amount: 10, price: 270 }),
        Object.freeze({ amount: 25, price: 600 }),
        Object.freeze({ amount: 50, price: 1_125 }),
      ]),
    }),
  }),
  progression: Object.freeze({
    gamePoints: 10,
    gameDurationMs: 60 * 1000,
  }),
});

export function getEconomyDay(timestamp = Date.now()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: ECONOMY_CONFIG.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(timestamp);
}

export function formatCoinDisplay(value, unlimited = false) {
  if (unlimited === true) return UNLIMITED_SYMBOL;
  const amount = Number(value);
  return Number.isSafeInteger(amount) && amount >= 0 ? amount.toLocaleString('id-ID') : '0';
}

export function formatLimitDisplay(value, unlimited = false) {
  if (unlimited === true) return UNLIMITED_SYMBOL;
  const amount = Number(value);
  return Number.isSafeInteger(amount) && amount >= 0 ? amount.toLocaleString('id-ID') : '0';
}
