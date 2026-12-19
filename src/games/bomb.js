const GRID_SIZE = 9;

const WIN_REWARDS = Object.freeze([
  { value: 5, weight: 40 },
  { value: 8, weight: 25 },
  { value: 12, weight: 18 },
  { value: 18, weight: 10 },
  { value: 25, weight: 5 },
  { value: 35, weight: 2 },
]);

const LOSE_REWARDS = Object.freeze([
  { value: 2, weight: 50 },
  { value: 3, weight: 30 },
  { value: 5, weight: 15 },
  { value: 8, weight: 5 },
]);

const SESSION_TIMEOUT_MS = 15 * 60 * 1000;
const sessions = new Map();
const MAX_ACTIVE_SESSIONS = 5_000;

function pruneExpiredSessions(now = Date.now()) {
  for (const [userId, session] of sessions) {
    if (now - session.lastActionAt > SESSION_TIMEOUT_MS) sessions.delete(userId);
  }
}

export function getBombSessionStats() {
  return Object.freeze({ activeSessions: sessions.size, maxActiveSessions: MAX_ACTIVE_SESSIONS });
}

function randomInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function weightedRandom(table) {
  const total = table.reduce((sum, item) => sum + item.weight, 0);
  let cursor = Math.random() * total;

  for (const item of table) {
    cursor -= item.weight;
    if (cursor < 0) return item.value;
  }

  return table[table.length - 1].value;
}

function cell(index, opened) {
  return opened.has(index) ? '✅' : `${index}\uFE0F\u20E3`;
}

function makeBoard(opened = new Set()) {
  const cells = Array.from({ length: GRID_SIZE }, (_, i) => cell(i + 1, opened));
  const rows = [];

  for (let i = 0; i < cells.length; i += 3) {
    rows.push(cells.slice(i, i + 3).join(' '));
  }

  return rows.join('\n');
}

export function startBombGame(userId, { chatId = null, gameMessageId = null, now = Date.now() } = {}) {
  pruneExpiredSessions(now);
  if (sessions.size >= MAX_ACTIVE_SESSIONS && !sessions.has(userId)) return null;
  const session = {
    userId,
    chatId,
    gameMessageId,
    bomb: randomInt(1, GRID_SIZE),
    opened: new Set(),
    startedAt: now,
    lastActionAt: now,
  };

  sessions.set(userId, session);

  return {
    ...session,
    opened: new Set(session.opened),
    board: makeBoard(session.opened),
    bomb: undefined,
  };
}

export function getBombGame(userId) {
  const session = sessions.get(userId);
  if (!session) return null;

  if (Date.now() - session.lastActionAt > SESSION_TIMEOUT_MS) {
    sessions.delete(userId);
    return null;
  }

  return {
    ...session,
    opened: new Set(session.opened),
    board: makeBoard(session.opened),
    bomb: undefined,
  };
}

export function updateBombMessage(userId, gameMessageId) {
  const session = sessions.get(userId);
  if (session) session.gameMessageId = gameMessageId;
}

export function stopBombGame(userId) {
  sessions.delete(userId);
}

export function isBombReply(userId, { chatId, stanzaId } = {}) {
  const session = sessions.get(userId);
  if (!session || !stanzaId) return false;

  if (Date.now() - session.lastActionAt > SESSION_TIMEOUT_MS) {
    sessions.delete(userId);
    return false;
  }

  return session.chatId === chatId && session.gameMessageId === stanzaId;
}

export function guessBomb(userId, guess, { now = Date.now() } = {}) {
  const session = sessions.get(userId);
  if (!session) return { ok: false, reason: 'not_started' };

  if (now - session.lastActionAt > SESSION_TIMEOUT_MS) {
    sessions.delete(userId);
    return { ok: false, reason: 'expired' };
  }

  const value = Number(String(guess).trim());
  if (!Number.isInteger(value) || value < 1 || value > GRID_SIZE) {
    return { ok: false, reason: 'invalid' };
  }

  if (session.opened.has(value)) {
    return { ok: false, reason: 'already_opened', value };
  }

  session.lastActionAt = now;

  if (value === session.bomb) {
    const reward = weightedRandom(LOSE_REWARDS);
    const bomb = session.bomb;
    sessions.delete(userId);

    return {
      ok: true,
      result: 'lose',
      bomb,
      selected: value,
      reward,
    };
  }

  session.opened.add(value);
  const remaining = GRID_SIZE - 1 - session.opened.size;
  if (remaining === 0) {
    const reward = weightedRandom(WIN_REWARDS);
    sessions.delete(userId);
    return { ok: true, result: 'win', selected: value, reward, opened: [...session.opened], remaining: 0, board: makeBoard(session.opened) };
  }
  return { ok: true, result: 'safe', selected: value, reward: 0, opened: [...session.opened], remaining, board: makeBoard(session.opened) };
}

export function formatBombBoard(userId) {
  const session = sessions.get(userId);
  return session ? makeBoard(session.opened) : null;
}
