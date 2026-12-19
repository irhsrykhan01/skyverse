import assert from 'node:assert/strict';
import { startBombGame, stopBombGame, getBombSessionStats } from '../games/bomb.js';
import { startMathQuiz, stopMathQuiz, getMathQuizSessionStats } from '../games/mathquiz.js';
import {
  startTicTacToe,
  expireTicTacToe,
  createTicTacToeChallenge,
  expireTicTacToeChallenge,
  getTicTacToeSessionStats,
  TICTACTOE_CHALLENGE_TIMEOUT_MS,
  TICTACTOE_TURN_TIMEOUT_MS,
} from '../games/tictactoe.js';
import { createReminderService } from '../services/reminders.js';

const testNow = 1_000_000;

// Bomb and Math Quiz must enforce their hard caps, while allowing an existing
// participant to replace their own session without growing the registry.
const bombLimit = getBombSessionStats().maxActiveSessions;
const bombUsers = Array.from({ length: bombLimit }, (_, index) => `capacity-bomb-${index}`);
for (const user of bombUsers) {
  assert.ok(startBombGame(user, { now: testNow }), 'Bomb session should be accepted below capacity.');
}
assert.equal(getBombSessionStats().activeSessions, bombLimit);
assert.equal(startBombGame('capacity-bomb-overflow', { now: testNow }), null, 'Bomb must reject a new session at capacity.');
assert.ok(startBombGame(bombUsers[0], { now: testNow + 1 }), 'An existing Bomb participant must be allowed to refresh their session.');
assert.equal(getBombSessionStats().activeSessions, bombLimit, 'Refreshing an existing Bomb session must not exceed capacity.');
for (const user of bombUsers) stopBombGame(user);
assert.equal(getBombSessionStats().activeSessions, 0, 'Bomb capacity test must clean up every session.');

const mathLimit = getMathQuizSessionStats().maxActiveSessions;
const mathUsers = Array.from({ length: mathLimit }, (_, index) => `capacity-math-${index}`);
for (const user of mathUsers) {
  assert.ok(startMathQuiz(user, { now: testNow }), 'Math Quiz session should be accepted below capacity.');
}
assert.equal(getMathQuizSessionStats().activeSessions, mathLimit);
assert.equal(startMathQuiz('capacity-math-overflow', { now: testNow }), null, 'Math Quiz must reject a new session at capacity.');
assert.ok(startMathQuiz(mathUsers[0], { now: testNow + 1 }), 'An existing Math Quiz participant must be allowed to refresh their session.');
assert.equal(getMathQuizSessionStats().activeSessions, mathLimit, 'Refreshing an existing Math Quiz session must not exceed capacity.');
for (const user of mathUsers) stopMathQuiz(user);
assert.equal(getMathQuizSessionStats().activeSessions, 0, 'Math Quiz capacity test must clean up every session.');

// Tic-Tac-Toe has separate limits for active games and pending challenges.
const challengeLimit = 5_000;
const challengeChats = Array.from({ length: challengeLimit }, (_, index) => `capacity-challenge-${index}`);
for (let index = 0; index < challengeChats.length; index += 1) {
  assert.ok(createTicTacToeChallenge(challengeChats[index], {
    player1: `capacity-challenge-p1-${index}`,
    player2: `capacity-challenge-p2-${index}`,
    now: testNow,
  }), 'Tic-Tac-Toe challenge should be accepted below capacity.');
}
assert.equal(getTicTacToeSessionStats().activeChallenges, challengeLimit);
assert.equal(createTicTacToeChallenge('capacity-challenge-overflow', {
  player1: 'capacity-challenge-overflow-p1',
  player2: 'capacity-challenge-overflow-p2',
  now: testNow,
}), null, 'Tic-Tac-Toe must reject a new challenge at capacity.');
for (const chatId of challengeChats) {
  expireTicTacToeChallenge(chatId, undefined, testNow + TICTACTOE_CHALLENGE_TIMEOUT_MS + 1);
}
assert.equal(getTicTacToeSessionStats().activeChallenges, 0, 'Tic-Tac-Toe challenge capacity test must clean up every challenge.');

const gameChats = Array.from({ length: 5_000 }, (_, index) => `capacity-game-${index}`);
for (let index = 0; index < gameChats.length; index += 1) {
  assert.ok(startTicTacToe(gameChats[index], {
    player1: `capacity-game-p1-${index}`,
    player2: `capacity-game-p2-${index}`,
    now: testNow,
  }), 'Tic-Tac-Toe game should be accepted below capacity.');
}
assert.equal(getTicTacToeSessionStats().activeGames, gameChats.length);
assert.equal(startTicTacToe('capacity-game-overflow', {
  player1: 'capacity-game-overflow-p1',
  player2: 'capacity-game-overflow-p2',
  now: testNow,
}), null, 'Tic-Tac-Toe must reject a new game at capacity.');
for (const chatId of gameChats) {
  expireTicTacToe(chatId, testNow, testNow + TICTACTOE_TURN_TIMEOUT_MS + 1);
}
assert.equal(getTicTacToeSessionStats().activeGames, 0, 'Tic-Tac-Toe game capacity test must clean up every game.');
assert.equal(getTicTacToeSessionStats().trackedPlayers, 0, 'Tic-Tac-Toe capacity cleanup must release player indexes.');

// The per-user reminder limit must remain enforced independently of the global cap.
const reminderRows = [];
const reminderDb = {
  transaction: (callback) => callback(),
  get: (sql) => sql.includes('user_jid')
    ? { total: reminderRows.filter((row) => row.user_jid === 'capacity-user@s.whatsapp.net' && row.status === 'pending').length }
    : { total: reminderRows.filter((row) => row.status === 'pending').length },
  exec: (sql, params) => {
    if (sql.startsWith('INSERT INTO reminders')) {
      reminderRows.push({
        id: params[0],
        user_jid: params[1],
        chat_id: params[2],
        message: params[3],
        due_at: params[4],
        status: 'pending',
        created_at: params[5],
      });
    }
  },
  all: () => reminderRows,
};
const reminders = createReminderService(reminderDb);
for (let index = 0; index < 10; index += 1) {
  reminders.create({
    userJid: 'capacity-user@s.whatsapp.net',
    chatId: 'capacity-chat@s.whatsapp.net',
    message: `reminder ${index}`,
    dueAt: testNow + (index + 1) * 60_000,
    now: testNow,
  });
}
assert.throws(() => reminders.create({
  userJid: 'capacity-user@s.whatsapp.net',
  chatId: 'capacity-chat@s.whatsapp.net',
  message: 'overflow',
  dueAt: testNow + 900_000,
  now: testNow,
}), /maksimal 10 pengingat aktif/i, 'Reminder service must enforce the per-user pending limit.');
assert.equal(reminderRows.length, 10, 'Rejected reminder must not be inserted.');

console.log('Resource capacity regression tests passed: Bomb, Math Quiz, Tic-Tac-Toe games/challenges, and per-user reminders.');
