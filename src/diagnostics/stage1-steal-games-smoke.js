import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createDatabase } from '../database/database.js';
import { createRepositories } from '../database/repositories.js';
import { migrateEconomySchema } from '../economy/schema.js';
import { migrateGameSchema } from '../games/schema.js';
import { EconomyManager } from '../economy/manager.js';
import { ECONOMY_GAME_RULES } from '../economy/gameRules.js';

const root = await mkdtemp(join(tmpdir(), 'skyverse-stage1-smoke-'));
let database;
const originalFetch = globalThis.fetch;

try {
  database = await createDatabase(join(root, 'stage1.sqlite'), {
    info() {}, debug() {}, warn() {}, error() {},
  });
  database.exec(
    "INSERT OR IGNORE INTO schema_migrations(migration_id,applied_at) VALUES('economy.schema.v5.game-rules',?)",
    [Date.now()],
  );
  migrateEconomySchema(database);
  database.exec(
    "INSERT OR IGNORE INTO schema_migrations(migration_id,applied_at) VALUES('games.schema.v1',?)",
    [Date.now()],
  );
  migrateGameSchema(database);
  assert.ok(database.get(
    "SELECT migration_id FROM schema_migrations WHERE migration_id='economy.schema.v6.steal-guard-tables'",
  ), 'Economy v6 forward migration must run when v5 is already applied.');
  assert.ok(database.get(
    "SELECT migration_id FROM schema_migrations WHERE migration_id='games.schema.v2.word-cache'",
  ), 'Game v2 forward migration must run when v1 is already applied.');
  for (const table of ['economy_cooldowns', 'economy_daily_limits', 'suit_pair_limits', 'game_words_cache']) {
    assert.equal(database.get(
      "SELECT name FROM sqlite_master WHERE type='table' AND name=?",
      [table],
    )?.name, table, 'Idempotent migrations must create ' + table + '.');
  }
  const repositories = createRepositories(database);
  const economy = new EconomyManager({
    repositories,
    database,
    config: { ownerNumber: '628999999999' },
  });

  const attacker = '628111111111@s.whatsapp.net';
  const victim = '628222222222@s.whatsapp.net';
  economy.ensureUser(attacker);
  economy.ensureUser(victim);
  database.exec('UPDATE users SET coins=1000 WHERE jid IN (?,?)', [attacker, victim]);

  const originalRandom = Math.random;
  try {
    Math.random = () => 0;
    const stolen = economy.steal(attacker, victim, { rules: ECONOMY_GAME_RULES.steal, now: Date.now() });
    assert.equal(stolen.ok, true);
    assert.equal(stolen.success, true);
    assert.ok(stolen.amount >= 50 && stolen.amount <= 100);
    assert.equal(economy.getCoins(attacker), 1000 + stolen.amount);
    assert.equal(economy.getCoins(victim), 1000 - stolen.amount);
    assert.equal(database.get(
      "SELECT COUNT(*) AS count FROM economy_transactions WHERE user_jid=? AND type='steal_in'",
      [attacker],
    ).count, 1);
    assert.equal(database.get(
      "SELECT COUNT(*) AS count FROM economy_transactions WHERE user_jid=? AND type='steal_out'",
      [victim],
    ).count, 1);
    const incomeDay = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Jakarta',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(Date.now());
    for (const userJid of [attacker, victim]) {
      assert.equal(database.get(
        'SELECT amount FROM economy_daily_income WHERE user_jid=? AND income_day=?',
        [userJid, incomeDay],
      )?.amount ?? 0, 0, 'steal_in and steal_out must not consume daily income cap.');
    }
    const shieldAttacker = '628333333333@s.whatsapp.net';
    economy.ensureUser(shieldAttacker);
    database.exec('UPDATE users SET coins=1000 WHERE jid=?', [shieldAttacker]);
    const shielded = economy.steal(shieldAttacker, victim, { rules: ECONOMY_GAME_RULES.steal });
    assert.equal(shielded.reason, 'shield');
  } finally {
    Math.random = originalRandom;
  }

  const raceAttacker = '628333333333@s.whatsapp.net';
  const raceVictim = '628666666666@s.whatsapp.net';
  economy.ensureUser(raceAttacker);
  economy.ensureUser(raceVictim);
  database.exec('UPDATE users SET coins=1000 WHERE jid IN (?,?)', [raceAttacker, raceVictim]);
  const race = await Promise.all([
    Promise.resolve().then(() => economy.steal(raceAttacker, raceVictim)),
    Promise.resolve().then(() => economy.steal(raceAttacker, raceVictim)),
  ]);
  assert.equal(race.filter((result) => result.ok).length, 1,
    'Concurrent steal requests must serialize to one attempt through the attacker cooldown.');

  const owner = '628999999999@s.whatsapp.net';
  economy.ensureUser(owner);
  database.exec('UPDATE users SET coins=1000 WHERE jid=?', [owner]);
  assert.equal(economy.steal(attacker, owner, { rules: ECONOMY_GAME_RULES.steal }).reason, 'protected',
    'Owner account must be protected from steal.');
  assert.equal(economy.steal(owner, victim, { rules: ECONOMY_GAME_RULES.steal }).reason, 'protected',
    'Owner must not be allowed to steal.');

  const infinityAttacker = '628777777778@s.whatsapp.net';
  const infinityVictim = '628777777779@s.whatsapp.net';
  economy.ensureUser(infinityAttacker);
  economy.ensureUser(infinityVictim);
  database.exec('UPDATE users SET coins=? WHERE jid=?', ['Infinity', infinityAttacker]);
  database.exec('UPDATE users SET coins=1000 WHERE jid=?', [infinityVictim]);
  assert.equal(economy.steal(infinityAttacker, infinityVictim).reason, 'attacker_funds',
    'Non-finite balances must be rejected safely.');

  const failureRules = { ...ECONOMY_GAME_RULES.steal, attackerCooldownMs: 0, victimShieldMs: 0, successRate: 0 };
  const capAttacker = '628444444444@s.whatsapp.net';
  economy.ensureUser(capAttacker);
  database.exec('UPDATE users SET coins=1000 WHERE jid=?', [capAttacker]);
  for (let index = 0; index < 5; index += 1) {
    const target = '62855' + String(index).padStart(6, '0') + '@s.whatsapp.net';
    economy.ensureUser(target);
    database.exec('UPDATE users SET coins=1000 WHERE jid=?', [target]);
    const balanceBefore = economy.getCoins(capAttacker);
    const expectedFine = Math.min(
      failureRules.failureFineMax,
      Math.max(
        failureRules.failureFineMin,
        Math.floor(balanceBefore * failureRules.failureFinePercent / 100),
      ),
    );
    const result = economy.steal(capAttacker, target, { rules: failureRules });
    assert.equal(result.ok, true);
    assert.equal(result.success, false);
    assert.equal(result.fine, expectedFine,
      'Failure fine must be calculated as 10% of the current attacker balance, within configured bounds.');
    assert.equal(result.attackerBalance, balanceBefore - expectedFine,
      'Failure fine must be deducted from attacker balance as a coin sink.');
  }
  const overLimitTarget = '628559999999@s.whatsapp.net';
  economy.ensureUser(overLimitTarget);
  database.exec('UPDATE users SET coins=1000 WHERE jid=?', [overLimitTarget]);
  assert.equal(economy.steal(capAttacker, overLimitTarget, { rules: failureRules }).reason, 'daily_limit');
  assert.equal(database.get(
    "SELECT COUNT(*) AS count FROM economy_transactions WHERE user_jid=? AND type='steal_fine'",
    [capAttacker],
  ).count, 5, 'Failed attempts must burn fines rather than credit victims.');
  const capIncomeDay = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(Date.now());
  assert.equal(database.get(
    'SELECT amount FROM economy_daily_income WHERE user_jid=? AND income_day=?',
    [capAttacker, capIncomeDay],
  )?.amount ?? 0, 0, 'steal_fine must not consume daily income cap.');

  const originalFetchForProvider = globalThis.fetch;
  const mockResponses = [
    new Response(JSON.stringify({ status: true, data: { index: 9001, img: 'https://cademedia.com/dead.jpg', jawaban: 'KATA SALAH', deskripsi: 'Soal rusak' } }), { status: 200, headers: { 'content-type': 'application/json' } }),
    new Response('missing', { status: 404, headers: { 'content-type': 'text/plain' } }),
    new Response(JSON.stringify({ status: true, data: { index: 9002, img: 'https://cademedia.com/live.jpg', jawaban: 'SERING MIMISAN', deskripsi: 'Gambar skor seri dan mimpi' } }), { status: 200, headers: { 'content-type': 'application/json' } }),
    new Response(Buffer.from([0xff, 0xd8, 0xff, 0xd9]), { status: 200, headers: { 'content-type': 'image/jpeg' } }),
  ];
  globalThis.fetch = async () => mockResponses.shift() ?? new Response('missing', { status: 404 });
  const { createGameQuestion } = await import('../games/providers.js?stage1-smoke');
  const imageRepo = {
    getCache() { return []; },
    setCache() { return true; },
    getWordHistory() { return []; },
    setWordHistory() { return true; },
  };
  const picture = await createGameQuestion('tebakgambar', imageRepo, 'stage1-smoke@g.us');
  assert.equal(picture.answer, 'SERING MIMISAN');
  assert.match(picture.prompt, /Gambar skor seri/);
  assert.equal(picture.imageMimetype, 'image/jpeg');
  assert.ok(Buffer.isBuffer(picture.imageBuffer));
  globalThis.fetch = originalFetchForProvider;

  const { createGameQuestion: createWordQuestion } = await import('../games/providers.js');
  const usedIds = [];
  const wordRepo = {
    getWordHistory() { return usedIds; },
    setWordHistory(_chat, ids) { usedIds.splice(0, usedIds.length, ...ids); },
  };
  const first150 = new Set();
  for (let index = 0; index < 150; index += 1) {
    const question = await createWordQuestion('susunkata', wordRepo, 'word-smoke@g.us');
    assert.notEqual(question.prompt.split('\n')[2].toLowerCase(), question.answer);
    assert.match(question.prompt, /Kategori: .+\nPetunjuk: .+/);
    assert.ok(/^[a-z]{4,9}$/.test(question.answer));
    assert.equal(first150.has(question.answer), false, 'Word shuffle bag repeated before 150 unique words.');
    first150.add(question.answer);
  }
  assert.equal(first150.size, 150);

  const { startGame, cleanupGameTimers } = await import('../games/manager.js');
  const fakeSession = { ok: true };
  let active = null;
  const gameRepo = {
    getSession() { return active; },
    startSession() { active = { game: 'susunkata' }; return fakeSession; },
    setSessionMessageId() { return true; },
    finishSession() { const previous = active; active = null; return previous; },
  };
  const sent = { key: { id: 'timer-smoke-message' } };
  const context = {
    chatId: 'timer-smoke@g.us',
    senderJid: '628777777777@s.whatsapp.net',
    repositories: { games: gameRepo },
    socket: { async sendMessage() {} },
    async reply() { return sent; },
    media: { async send() { return sent; } },
  };
  await startGame(context, 'susunkata');
  assert.equal(cleanupGameTimers(), 1, 'Game timer registry did not clear the active timer.');
  assert.equal(cleanupGameTimers(), 0, 'Game timer cleanup must be idempotent.');

  console.log('Stage 1 steal/games smoke: PASS');
} finally {
  globalThis.fetch = originalFetch;
  if (database) await database.close();
  await rm(root, { recursive: true, force: true });
}
