export const ECONOMY_GAME_RULES = Object.freeze({
  steal: Object.freeze({
    attackerMinBalance: 150,
    victimMinBalance: 300,
    successRate: 0.4,
    successPercentMin: 5,
    successPercentMax: 10,
    successHardCap: 250,
    failureFinePercent: 10,
    failureFineMin: 50,
    failureFineMax: 150,
    attackerCooldownMs: 60 * 60 * 1000,
    victimShieldMs: 2 * 60 * 60 * 1000,
    attemptsPerWibDay: 5,
  }),
  games: Object.freeze({
    wordHistorySize: 150,
    imageQuestionHistorySize: 100,
    imageRetryCount: 5,
    providerTimeoutMs: 9_000,
    providerRetries: 1,
  }),
});
