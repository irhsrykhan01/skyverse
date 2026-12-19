const MIN_A = 2;
const MAX_A = 50;
const MIN_B = 2;
const MAX_B = 20;
const WIN_REWARD = [2, 6];

function randomInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function createQuestion() {
  const a = randomInt(MIN_A, MAX_A);
  const b = randomInt(MIN_B, MAX_B);
  const operators = ['+', '-', '*'];
  const operator = operators[randomInt(0, operators.length - 1)];
  const answer = operator === '+' ? a + b : operator === '-' ? a - b : a * b;
  return { a, b, operator, answer };
}

const sessions = new Map();
const SESSION_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_ACTIVE_SESSIONS = 5_000;

function pruneExpiredSessions(now = Date.now()) {
  for (const [userId, session] of sessions) {
    if (now - session.lastActionAt > SESSION_TIMEOUT_MS) sessions.delete(userId);
  }
}

export function getMathQuizSessionStats() {
  return Object.freeze({ activeSessions: sessions.size, maxActiveSessions: MAX_ACTIVE_SESSIONS });
}

export function startMathQuiz(userId, { chatId = null, gameMessageId = null, now = Date.now() } = {}) {
  pruneExpiredSessions(now);
  if (sessions.size >= MAX_ACTIVE_SESSIONS && !sessions.has(userId)) return null;
  const question = createQuestion();
  const session = { ...question, chatId, gameMessageId, startedAt: now, lastActionAt: now };
  sessions.set(userId, session);
  return session;
}

export function getMathQuiz(userId) {
  const session = sessions.get(userId);
  if (!session) return null;
  if (Date.now() - session.lastActionAt > SESSION_TIMEOUT_MS) {
    sessions.delete(userId);
    return null;
  }
  return { ...session };
}

export function updateMathQuizMessage(userId, gameMessageId) {
  const session = sessions.get(userId);
  if (session) session.gameMessageId = gameMessageId;
}

export function isMathQuizReply(userId, { chatId, stanzaId } = {}) {
  const session = getMathQuiz(userId);
  return Boolean(session && session.gameMessageId && session.gameMessageId === stanzaId
    && (!session.chatId || session.chatId === chatId));
}

export function stopMathQuiz(userId) {
  sessions.delete(userId);
}

export function answerMathQuiz(userId, answer, { chatId } = {}) {
  const session = getMathQuiz(userId);
  if (!session) return { ok: false, reason: 'not_started' };
  if (session.chatId && chatId && session.chatId !== chatId) return { ok: false, reason: 'wrong_chat' };
  const value = Number(answer);
  if (!Number.isFinite(value) || !Number.isInteger(value)) return { ok: false, reason: 'invalid' };
  stopMathQuiz(userId);
  if (value === session.answer) {
    return { ok: true, result: 'win', reward: randomInt(WIN_REWARD[0], WIN_REWARD[1]), answer: session.answer };
  }
  return { ok: true, result: 'lose', answer: session.answer };
}

export function formatMathQuestion(session) {
  return `${session.a} ${session.operator} ${session.b} = ?`;
}
