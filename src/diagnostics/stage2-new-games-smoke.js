import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createDatabase } from '../database/database.js';
import { createRepositories } from '../database/repositories.js';
import { migrateEconomySchema } from '../economy/schema.js';
import { migrateGameSchema } from '../games/schema.js';
import { EconomyManager } from '../economy/manager.js';
import { createCommandRegistry } from '../commands/registry.js';
import {
  startStage2Game, startSuitChallenge, handleStage2Message, joinStage2Game,
  cleanupStage2Timers, settleStage2Duel,
} from '../games/stage2.js';
import { cleanupGameTimers } from '../games/manager.js';

const root = await mkdtemp(join(tmpdir(), 'skyverse-stage2-smoke-'));
let database;
const sent = [];
const socket = { async sendMessage(chatId, payload) { sent.push({ chatId, payload }); return { key: { id: 'mock-' + sent.length } }; } };
const logger = { info() {}, debug() {}, warn() {}, error() {} };
const group = '120363000000000001@g.us';
const p1 = '628111111111@s.whatsapp.net';
const p2 = '628222222222@s.whatsapp.net';
const p3 = '628333333333@s.whatsapp.net';
const lid1 = '111111111111111@lid';
const repositories = {
  users: {
    getPhoneJidByLid(jid) { return jid === lid1 ? p1 : null; },
    getIdentityMapping(jid) { return jid === lid1 ? { pn_jid: p1 } : null; },
  },
  games: { getSession() { return null; } },
};
let economy;
const makeContext = (sender = p1) => ({
  isGroup: true, chatId: group, senderJid: sender, senderPhoneJid: sender,
  repositories, economy, socket, message: { key: { id: 'mock-message', remoteJid: group } },
  async reply(text, options = {}) { sent.push({ chatId: group, payload: { text, ...options.sendOptions } }); },
});

try {
  database = await createDatabase(join(root, 'stage2.sqlite'), logger);
  migrateEconomySchema(database);
  const legacyPair = ['628700000001@s.whatsapp.net', '628700000002@s.whatsapp.net'];
  database.exec('INSERT INTO suit_pair_limits(user_jid,opponent_jid,last_played_at) VALUES(?,?,?)', [...legacyPair, Date.now()]);
  migrateGameSchema(database);
  assert.ok(database.get("SELECT 1 FROM schema_migrations WHERE migration_id='games.schema.v2.word-cache'"), 'The test database must pass through the v2 word-cache migration.');
  assert.ok(database.get("SELECT 1 FROM schema_migrations WHERE migration_id='games.schema.v3.stage2-games'"),
    'v2 to v3 forward migration must complete.');
  assert.ok(database.get('SELECT 1 FROM suit_pair_limits WHERE user_jid=? AND opponent_jid=?', legacyPair),
    'Existing economy Suit pair history must survive the Stage 2 schema upgrade.');
  const pairColumns = new Set(database.all('PRAGMA table_info(suit_pair_limits)').map((column) => column.name));
  assert.ok(pairColumns.has('day_wib') && pairColumns.has('duel_count'), 'Stage 2 pair limit columns must be added to the existing table.');
  for (const table of ['stage2_sessions', 'stage2_suit_duels', 'stage2_player_locks', 'suit_pair_limits']) {
    assert.equal(database.get("SELECT name FROM sqlite_master WHERE type='table' AND name=?", [table])?.name, table);
  }

  const cak = JSON.parse(await readFile(new URL('../games/caklontong-bank.json', import.meta.url), 'utf8'));
  const family = JSON.parse(await readFile(new URL('../games/family100-bank.json', import.meta.url), 'utf8'));
  const words = JSON.parse(await readFile(new URL('../games/sambungkata-words.json', import.meta.url), 'utf8'));
  assert.equal(cak.length, 80);
  assert.equal(new Set(cak.map((row) => row.id)).size, 80);
  assert.equal(new Set(cak.map((row) => row.soal)).size, 80);
  assert.equal(family.length, 60);
  assert.ok(family.every((row) => row.jawaban.length >= 5 && row.jawaban.length <= 7));
  assert.ok(words.length >= 1000 && words.every((word) => /^[a-z]{3,}$/.test(word)));
  assert.equal(new Set(words).size, words.length);

  const source = await readFile(new URL('../games/stage2.js', import.meta.url), 'utf8');
  assert.match(source, /async function getDictionary\(\)[\s\S]*?import\('\.\/sambungkata-words\.json'/,
    'Dictionary must be imported lazily.');
  assert.doesNotMatch(source, /import\s+\w+\s+from\s+['"].*sambungkata-words/);

  const commandRegistry = await createCommandRegistry();
  const commands = commandRegistry.all({ includeHidden: false });
  const gameCommands = commands.filter((command) => command.category === 'games');
  const gameNames = gameCommands.map((command) => command.name);
  assert.deepEqual(gameNames, [...gameNames].sort((left, right) => left.localeCompare(right)), 'GAMES commands must remain alphabetically sorted in the existing category.');
  assert.equal(commandRegistry.byCategory().has('games'), true, 'Use the existing GAMES category.');
  assert.equal(commands.length, 135, 'Total Command must be exactly 135 after Stage 3 registration.');
  for (const name of ['caklontong', 'family100', 'sambungkata', 'suit']) {
    assert.ok(commandRegistry.resolve(name), 'Missing main command .' + name);
  }
  assert.equal(gameCommands.filter((command) => ['caklontong', 'family100', 'sambungkata', 'suit'].includes(command.name)).length, 4);
  assert.equal(new Set(commands.map((command) => command.name)).size, 135);

  const repos = createRepositories(database);
  economy = new EconomyManager({ repositories: repos, database, config: { ownerNumber: '628999999999' } });
  for (const jid of [p1, p2, p3, '628999999999@s.whatsapp.net']) economy.ensureUser(jid);
  database.exec('UPDATE users SET coins=1000 WHERE jid IN (?,?,?,?)', [p1, p2, p3, '628999999999@s.whatsapp.net']);

  const ctx = makeContext(p1);
  await startStage2Game(ctx, 'caklontong');
  let session = database.get('SELECT * FROM stage2_sessions WHERE chat_id=?', [group]);
  assert.equal(session.game, 'caklontong');
  let state = JSON.parse(session.state_json);
  const originalReward = state.reward;
  await handleStage2Message({ socket, message: ctx.message, chatId: group, senderJid: p1, senderPhoneJid: p1, text: '.hint', isGroup: true, repositories, database });
  state = JSON.parse(database.get('SELECT state_json FROM stage2_sessions WHERE chat_id=?', [group]).state_json);
  assert.equal(state.reward, Math.floor(originalReward / 2), '.hint must halve the reward.');
  await handleStage2Message({ socket, message: ctx.message, chatId: group, senderJid: p1, senderPhoneJid: p1, text: '.nyerah', isGroup: true, repositories, database, isAdmin: false });
  assert.ok(database.get('SELECT 1 FROM stage2_sessions WHERE chat_id=?', [group]), 'Surrender before the minimum wait must be rejected.');
  database.exec('UPDATE stage2_sessions SET started_at=? WHERE chat_id=?', [Date.now() - 10001, group]);
  await handleStage2Message({ socket, message: ctx.message, chatId: group, senderJid: p2, senderPhoneJid: p2, text: '.nyerah', isGroup: true, repositories, database, isAdmin: false });
  assert.ok(database.get('SELECT 1 FROM stage2_sessions WHERE chat_id=?', [group]), 'Non-starter non-admin cannot surrender the game.');
  await handleStage2Message({ socket, message: ctx.message, chatId: group, senderJid: p1, senderPhoneJid: p1, text: '.nyerah', isGroup: true, repositories, database, isAdmin: false });
  assert.equal(database.get('SELECT 1 FROM stage2_sessions WHERE chat_id=?', [group]), undefined);
  assert.ok(sent.some((item) => String(item.payload.text ?? '').includes('Penjelasan:')), 'Caklontong explanation must be shown.');
  const firstCakId = state.id;
  await startStage2Game(ctx, 'caklontong');
  session = database.get('SELECT * FROM stage2_sessions WHERE chat_id=?', [group]);
  state = JSON.parse(session.state_json);
  assert.notEqual(state.id, firstCakId, 'Caklontong must avoid recently used questions.');
  await handleStage2Message({ socket, message: ctx.message, chatId: group, senderJid: p2, senderPhoneJid: p2, text: '  ' + state.answer.toUpperCase() + '  ', isGroup: true, repositories, database });
  assert.equal(database.get('SELECT 1 FROM stage2_sessions WHERE chat_id=?', [group]), undefined,
    'Caklontong answer normalization must accept case and surrounding whitespace.');

  await startStage2Game(ctx, 'family100');
  const familyBalancesBefore = [p1, p2, p3].map((jid) => economy.getCoins(jid));
  const scoreMessagesBefore = sent.filter((item) => String(item.payload.text ?? '').startsWith('📊')).length;
  session = database.get('SELECT * FROM stage2_sessions WHERE chat_id=?', [group]);
  state = JSON.parse(session.state_json);
  const answers = state.slots.map((slot) => slot.answer);
  await handleStage2Message({ socket, message: ctx.message, chatId: group, senderJid: p1, senderPhoneJid: p1, text: answers[0], isGroup: true, repositories, database });
  const afterFirst = JSON.parse(database.get('SELECT state_json FROM stage2_sessions WHERE chat_id=?', [group]).state_json);
  assert.equal(afterFirst.slots.filter((slot) => slot.by).length, 1, 'Claiming one answer must preserve remaining slots.');
  await handleStage2Message({ socket, message: ctx.message, chatId: group, senderJid: p2, senderPhoneJid: p2, text: answers[0], isGroup: true, repositories, database });
  assert.equal(JSON.parse(database.get('SELECT state_json FROM stage2_sessions WHERE chat_id=?', [group]).state_json).slots.filter((slot) => slot.by).length, 1,
    'A claimed slot cannot be claimed twice.');
  for (let index = 1; index < answers.length; index += 1) {
    await handleStage2Message({ socket, message: ctx.message, chatId: group, senderJid: index % 2 ? p2 : p3, senderPhoneJid: index % 2 ? p2 : p3, text: answers[index], isGroup: true, repositories, database });
  }
  assert.equal(database.get('SELECT 1 FROM stage2_sessions WHERE chat_id=?', [group]), undefined,
    'Family100 must finish only after all answer slots are claimed.');
  assert.ok(sent.some((item) => String(item.payload.text ?? '').includes('Reward dibagi rata')), 'Family100 completion payout should be reported.');
  const familyBalancesAfter = [p1, p2, p3].map((jid) => economy.getCoins(jid));
  assert.equal(familyBalancesAfter.reduce((sum, value, index) => sum + value - familyBalancesBefore[index], 0), 120,
    'Family100 sweep bonus requires at least two distinct contributors and pays 6×15 + 30 Coin.');
  assert.equal(sent.filter((item) => String(item.payload.text ?? '').startsWith('📊')).length - scoreMessagesBefore, 1,
    'Family100 scoreboard must be throttled to one update within the throttle window.');

  const beforeSambungP3 = economy.getCoins(p3);
  await startStage2Game(ctx, 'sambungkata');
  session = database.get('SELECT * FROM stage2_sessions WHERE chat_id=?', [group]);
  assert.equal(session.game, 'sambungkata');
  await joinStage2Game(makeContext(p2));
  state = JSON.parse(database.get('SELECT state_json FROM stage2_sessions WHERE chat_id=?', [group]).state_json);
  assert.equal(state.players.length, 1, 'First .join should register one player.');
  await joinStage2Game(makeContext(p3));
  state = JSON.parse(database.get('SELECT state_json FROM stage2_sessions WHERE chat_id=?', [group]).state_json);
  assert.equal(state.players.length, 2, 'Second .join should register a distinct player.');
  state.phase = 'playing';
  state.turn = 0;
  state.used = ['rumah'];
  state.words = 5;
  state.playerCount = 2;
  state.lives = { [p2]: 2, [p3]: 2 };
  database.exec('UPDATE stage2_sessions SET state_json=? WHERE chat_id=?', [JSON.stringify(state), group]);
  await handleStage2Message({ socket, message: ctx.message, chatId: group, senderJid: p2, senderPhoneJid: p2, text: 'hujan dua', isGroup: true, repositories, database });
  state = JSON.parse(database.get('SELECT state_json FROM stage2_sessions WHERE chat_id=?', [group]).state_json);
  assert.equal(state.lives[p2], 2, 'Multi-word text must not be treated as a Sambung Kata turn or consume a life.');
  await handleStage2Message({ socket, message: ctx.message, chatId: group, senderJid: p3, senderPhoneJid: p3, text: 'hujan', isGroup: true, repositories, database });
  state = JSON.parse(database.get('SELECT state_json FROM stage2_sessions WHERE chat_id=?', [group]).state_json);
  assert.equal(state.words, 5, 'A non-current player cannot hijack the turn.');
  await handleStage2Message({ socket, message: ctx.message, chatId: group, senderJid: p2, senderPhoneJid: p2, text: 'Hujan', isGroup: true, repositories, database });
  state = JSON.parse(database.get('SELECT state_json FROM stage2_sessions WHERE chat_id=?', [group]).state_json);
  assert.equal(state.lives[p2], 1, 'Uppercase input must fail the strict lowercase-only word rule.');
  const validChainWord = words.find((word) => word.startsWith('h') && word !== 'rumah');
  assert.ok(validChainWord, 'Dictionary must contain a word that can continue the smoke chain.');
  await handleStage2Message({ socket, message: ctx.message, chatId: group, senderJid: p3, senderPhoneJid: p3, text: validChainWord, isGroup: true, repositories, database });
  state = JSON.parse(database.get('SELECT state_json FROM stage2_sessions WHERE chat_id=?', [group]).state_json);
  assert.equal(state.words, 6, 'A valid dictionary word must advance the accepted-word count.');
  await handleStage2Message({ socket, message: ctx.message, chatId: group, senderJid: p2, senderPhoneJid: p2, text: 'zzzzzzzz', isGroup: true, repositories, database });
  assert.equal(database.get('SELECT 1 FROM stage2_sessions WHERE chat_id=?', [group]), undefined,
    'Player elimination must end the session when only one player remains.');
  assert.equal(economy.getCoins(p3), beforeSambungP3 + 50, 'Six valid words must unlock the two-player winner reward.');

  const beforeSuit = economy.getCoins(p1);
  const beforeSuitP2 = economy.getCoins(p2);
  const suitContext = makeContext(p1);
  const duelStart = sent.length;
  await startSuitChallenge(suitContext, p2, 25);
  await startSuitChallenge(makeContext(p1), p3, 25);
  assert.equal(database.get("SELECT COUNT(*) AS count FROM stage2_suit_duels WHERE status='pending'").count, 1, 'A player cannot open a second concurrent duel.');
  let duel = database.get("SELECT * FROM stage2_suit_duels WHERE status='pending' ORDER BY created_at DESC LIMIT 1");
  assert.ok(duel);
  assert.equal(database.get('SELECT COUNT(*) AS count FROM stage2_player_locks WHERE duel_id=?', [duel.duel_id]).count, 2,
    'A duel must atomically lock both players.');
  await handleStage2Message({ socket, message: ctx.message, chatId: group, senderJid: p2, senderPhoneJid: p2, text: '.suit terima', isGroup: true, repositories, database });
  assert.equal(economy.getCoins(p1), beforeSuit - 25, 'Player one stake must be escrowed on acceptance.');
  assert.equal(economy.getCoins(p2), beforeSuitP2 - 25, 'Player two stake must be escrowed on acceptance.');
  await handleStage2Message({ socket, message: { key: { remoteJid: p1 } }, chatId: p1, senderJid: lid1, senderPhoneJid: p1, text: 'batu', isGroup: false, repositories, database });
  await handleStage2Message({ socket, message: { key: { remoteJid: p2 } }, chatId: p2, senderJid: p2, senderPhoneJid: p2, text: 'gunting', isGroup: false, repositories, database });
  assert.equal(economy.getCoins(p1), beforeSuit + 23, 'Winner must receive 2x stake less the 10% coin sink.');
  assert.equal(database.get("SELECT amount FROM economy_transactions WHERE reason='game:suit:tax-sink' ORDER BY created_at DESC LIMIT 1").amount, 2, 'Ten percent of stake must be recorded as coin sink.');
  assert.equal(database.get("SELECT amount FROM economy_transactions WHERE reason='game:suit:payout:gross' ORDER BY created_at DESC LIMIT 1").amount, 50,
    'Suit ledger must record gross winnings before the coin sink.');
  assert.equal(database.get("SELECT balance_after FROM economy_transactions WHERE reason='game:suit:tax-sink' ORDER BY created_at DESC LIMIT 1").balance_after, economy.getCoins(p1),
    'Tax sink ledger balance must match the actual winner balance.');
  assert.equal(database.get('SELECT COUNT(*) AS count FROM suit_pair_limits WHERE user_jid=? AND opponent_jid=?', [p1, p2]).count, 1);
  assert.equal(database.get('SELECT duel_count FROM suit_pair_limits WHERE user_jid=? AND opponent_jid=?', [p1, p2]).duel_count, 1);
  assert.equal(database.get('SELECT COUNT(*) AS count FROM stage2_player_locks').count, 0,
    'Finished duel must release player locks.');

  const afterWinP1 = economy.getCoins(p1);
  const afterWinP2 = economy.getCoins(p2);
  for (let index = 1; index < 5; index += 1) {
    await startSuitChallenge(suitContext, p2, 25);
    await handleStage2Message({ socket, message: ctx.message, chatId: group, senderJid: p2, senderPhoneJid: p2, text: '.suit terima', isGroup: true, repositories, database });
    await handleStage2Message({ socket, message: { key: { remoteJid: p1 } }, chatId: p1, senderJid: p1, senderPhoneJid: p1, text: 'batu', isGroup: false, repositories, database });
    await handleStage2Message({ socket, message: { key: { remoteJid: p2 } }, chatId: p2, senderJid: p2, senderPhoneJid: p2, text: 'batu', isGroup: false, repositories, database });
  }
  assert.equal(economy.getCoins(p1), afterWinP1, 'Tie rounds must refund player one completely.');
  assert.equal(economy.getCoins(p2), afterWinP2, 'Tie rounds must refund player two completely.');
  assert.equal(database.get('SELECT duel_count FROM suit_pair_limits WHERE user_jid=? AND opponent_jid=?', [p1, p2]).duel_count, 5);
  await startSuitChallenge(suitContext, p2, 25);
  await handleStage2Message({ socket, message: ctx.message, chatId: group, senderJid: p2, senderPhoneJid: p2, text: '.suit terima', isGroup: true, repositories, database });
  assert.equal(database.get("SELECT COUNT(*) AS count FROM stage2_suit_duels WHERE status='choosing'").count, 0,
    'Sixth betting duel must be blocked by the daily pair limit.');

  const beforeTimeoutP1 = economy.getCoins(p1);
  const beforeTimeoutP3 = economy.getCoins(p3);
  await startSuitChallenge(suitContext, p3, 25);
  await handleStage2Message({ socket, message: ctx.message, chatId: group, senderJid: p3, senderPhoneJid: p3, text: '.suit terima', isGroup: true, repositories, database });
  const timeoutDuel = database.get("SELECT duel_id FROM stage2_suit_duels WHERE player1=? AND player2=? AND status='choosing' ORDER BY created_at DESC LIMIT 1", [p1, p3]);
  await handleStage2Message({ socket, message: { key: { remoteJid: p1 } }, chatId: p1, senderJid: lid1, senderPhoneJid: null, text: 'batu', isGroup: false, repositories, database });
  await settleStage2Duel(socket, database, timeoutDuel.duel_id);
  assert.equal(economy.getCoins(p1), beforeTimeoutP1, 'Timeout must refund player one escrow.');
  assert.equal(economy.getCoins(p3), beforeTimeoutP3, 'Timeout must refund player two escrow.');

  const owner = '628999999999@s.whatsapp.net';
  await startSuitChallenge(suitContext, p1, 0);
  const selfRows = database.get("SELECT COUNT(*) AS count FROM stage2_suit_duels WHERE player1=player2").count;
  assert.equal(selfRows, 0, 'Self challenge must be rejected.');
  const ownerContext = makeContext(owner);
  await startSuitChallenge(ownerContext, p2, 25);
  assert.equal(database.get("SELECT COUNT(*) AS count FROM stage2_suit_duels WHERE player1=? AND player2=?", [owner, p2]).count, 0,
    'Owner cannot start a betting duel.');

  cleanupGameTimers();
  assert.equal(cleanupStage2Timers(), 0, 'Game shutdown cleanup must clear all Stage 2 timers.');
  console.log('Stage 2 new games smoke: PASS');
} finally {
  cleanupGameTimers();
  if (database) await database.close();
  await rm(root, { recursive: true, force: true });
}
