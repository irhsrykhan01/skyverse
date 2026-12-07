export function getReconnectDelay(attempt, random = Math.random) {
  const safeAttempt = Math.max(1, Math.floor(Number(attempt) || 1));
  const exponent = Math.min(safeAttempt - 1, 4);
  const ceiling = Math.min(30_000, 2_000 * (2 ** exponent));
  const sample = Number(random());
  const normalized = Number.isFinite(sample) ? Math.min(1, Math.max(0, sample)) : 0.5;

  // Keep retry timing bounded while spreading reconnects across multiple bots.
  return Math.round(ceiling * (0.8 + normalized * 0.2));
}
