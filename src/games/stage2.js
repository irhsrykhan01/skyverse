import { randomUUID } from 'node:crypto';
import { reserveDailyIncome } from '../economy/income.js';
import { getEconomyDay } from '../economy/config.js';
import { ECONOMY_GAME_RULES } from '../economy/gameRules.js';

let stage2DataPromise;
let dictionaryCache;
async function loadStage2Data() {
  if (!stage2DataPromise) stage2DataPromise = Promise.all([
    import('./caklontong-bank.json', { with: { type: 'json' } }),
    import('./family100-bank.json', { with: { type: 'json' } }),
  ]).then(([caklontong, family100]) => ({ caklontong: caklontong.default, family100: family100.default }));
  return stage2DataPromise;
}
async function getDictionary() {
  if (!dictionaryCache) {
    const data = await import('./sambungkata-words.json', { with: { type: 'json' } });
    dictionaryCache = new Set(data.default.filter((word) => typeof word === 'string' && /^[a-z]{3,}$/.test(word)));
  }
  return dictionaryCache;
}

const timers = new Map();
const activeWords = new Set();
const MAX_CACHE = Math.max(ECONOMY_GAME_RULES.games.caklontong.historySize, ECONOMY_GAME_RULES.games.family100.historySize);
const normalize = (value) => String(value ?? '').normalize('NFKD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const canonical = (value, repositories) => {
  const raw = String(value ?? '').trim().replace(/:\\d+@/, '@');
  if (!raw) return '';
  if (raw.endsWith('@s.whatsapp.net')) return raw;
  if (raw.endsWith('@lid')) { const mapped = repositories?.users?.getPhoneJidByLid?.(raw) ?? repositories?.users?.getIdentityMapping?.(raw)?.pn_jid ?? ''; return String(mapped).endsWith('@s.whatsapp.net') ? mapped : ''; }
  return '';
};
const timerKey = (kind, id) => kind + ':' + id;
function schedule(kind, id, ms, callback) {
  const key = timerKey(kind, id);
  const previous = timers.get(key);
  if (previous) clearTimeout(previous);
  const timer = setTimeout(() => { timers.delete(key); Promise.resolve(callback()).catch(() => {}); }, Math.max(1, ms));
  timer.unref?.();
  timers.set(key, timer);
}
function clearTimer(kind, id) {
  const key = timerKey(kind, id);
  const timer = timers.get(key);
  if (timer) clearTimeout(timer);
  timers.delete(key);
}
export function cleanupStage2Timers() {
  const count = timers.size;
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
  return count;
}
function getSession(db, chatId) {
  const row = db.get('SELECT * FROM stage2_sessions WHERE chat_id=?', [chatId]);
  if (!row) return null;
  try { return { ...row, state: JSON.parse(row.state_json) }; } catch { return null; }
}
function saveSession(db, chatId, game, state, startedAt, expiresAt) {
  db.exec('INSERT INTO stage2_sessions(chat_id,game,state_json,started_at,expires_at) VALUES(?,?,?,?,?) ON CONFLICT(chat_id) DO UPDATE SET game=excluded.game,state_json=excluded.state_json,started_at=excluded.started_at,expires_at=excluded.expires_at', [chatId, game, JSON.stringify(state), startedAt, expiresAt]);
}
function updateSession(db, chatId, state, expiresAt = null) {
  db.exec('UPDATE stage2_sessions SET state_json=?,expires_at=COALESCE(?,expires_at) WHERE chat_id=?', [JSON.stringify(state), expiresAt, chatId]);
}
function deleteSession(db, chatId) { clearTimer('group', chatId); db.exec('DELETE FROM stage2_sessions WHERE chat_id=?', [chatId]); }
function history(db, chatId, game) {
  const key = 'stage2:' + game + ':' + chatId;
  const row = db.get('SELECT value FROM game_cache WHERE cache_key=? AND expires_at>?', [key, Date.now()]);
  try { return JSON.parse(row?.value ?? '[]'); } catch { return []; }
}
function addHistory(db, chatId, game, id, max) {
  const key = 'stage2:' + game + ':' + chatId;
  const values = [...history(db, chatId, game).filter((value) => value !== id), id].slice(-max);
  db.exec('INSERT INTO game_cache(cache_key,value,expires_at,updated_at) VALUES(?,?,?,?) ON CONFLICT(cache_key) DO UPDATE SET value=excluded.value,expires_at=excluded.expires_at,updated_at=excluded.updated_at', [key, JSON.stringify(values), Date.now() + 30 * 86400000, Date.now()]);
}
function pickUnused(db, chatId, game, bank) {
  const previous = history(db, chatId, game);
  const used = new Set(previous);
  const candidates = bank.filter((item) => !used.has(item.id));
  const fallback = bank.filter((item) => item.id !== previous.at(-1));
  const pool = candidates.length ? candidates : (fallback.length ? fallback : bank);
  const item = pool[Math.floor(Math.random() * pool.length)];
  addHistory(db, chatId, game, item.id, MAX_CACHE);
  return item;
}
function creditGame(db, jid, amount, reason, now = Date.now()) {
  if (!jid || !Number.isSafeInteger(amount) || amount < 1) return { ok: false, added: 0 };
  let result = { ok: false, added: 0 };
  db.transaction(() => {
    const user = db.get('SELECT coins,coin_unlimited FROM users WHERE jid=?', [jid]);
    if (!user) return;
    const balance = Number(user.coins);
    if (Number(user.coin_unlimited) === 1 || !Number.isSafeInteger(balance) || balance < 0) return;
    const income = reserveDailyIncome(db, jid, amount, now, balance);
    if (!income.ok) { result = { ok: false, added: 0, reason: income.reason }; return; }
    const next = balance + income.amount;
    if (!Number.isSafeInteger(next)) return;
    db.exec('UPDATE users SET coins=?,updated_at=? WHERE jid=?', [next, now, jid]);
    db.exec("INSERT INTO economy_transactions(user_jid,type,amount,balance_after,reason,created_at) VALUES(?,'credit',?,?,?,?)", [jid, income.amount, next, reason, now]);
    result = { ok: true, added: income.amount, balance: next };
  });
  return result;
}
function finishAndPay(db, chatId, game, winners, baseReward) {
  let paid = [];
  db.transaction(() => {
    const row = db.get('SELECT game,state_json FROM stage2_sessions WHERE chat_id=?', [chatId]);
    if (!row || row.game !== game) return;
    const unique = [...new Set(winners.filter(Boolean))];
    const share = unique.length ? Math.floor(baseReward / unique.length) : 0;
    for (const jid of unique) {
      const user = db.get('SELECT coins,coin_unlimited FROM users WHERE jid=?', [jid]);
      const balance = Number(user?.coins);
      if (!user || Number(user.coin_unlimited) === 1 || !Number.isSafeInteger(balance) || balance < 0) continue;
      const income = reserveDailyIncome(db, jid, share, Date.now(), balance);
      if (!income.ok) continue;
      const next = balance + income.amount;
      if (!Number.isSafeInteger(next)) continue;
      db.exec('UPDATE users SET coins=?,updated_at=? WHERE jid=?', [next, Date.now(), jid]);
      db.exec("INSERT INTO economy_transactions(user_jid,type,amount,balance_after,reason,created_at) VALUES(?,'credit',?,?,?,?)", [jid, income.amount, next, 'game:' + game + ':win', Date.now()]);
      paid.push({ jid, amount: income.amount });
    }
    db.exec('DELETE FROM stage2_sessions WHERE chat_id=? AND game=?', [chatId, game]);
  });
  clearTimer('group', chatId);
  return paid;
}
export async function startStage2Game(ctx, game) {
  if (!ctx.isGroup) return ctx.reply('Game ini hanya tersedia di grup.');
  const db = ctx.database?.raw ?? ctx.repositories.database ?? ctx.economy?.database;
  if (!db) return ctx.reply('Database game tidak tersedia.');
  if (ctx.repositories.games.getSession(ctx.chatId) || getSession(db, ctx.chatId)) {
    return ctx.reply('Masih ada sesi game aktif di grup ini.');
  }
  const now = Date.now();
  const data = await loadStage2Data();
  if (game === 'caklontong') {
    const q = pickUnused(db, ctx.chatId, game, data.caklontong);
    const rules = ECONOMY_GAME_RULES.games.caklontong;
    const state = { id: q.id, question: q.soal, answer: q.jawaban, aliases: q.aliases ?? [], description: q.deskripsi, starter: canonical(ctx.senderPhoneJid ?? ctx.senderJid, ctx.repositories), hinted: false, reward: rules.rewardMin + Math.floor(Math.random() * (rules.rewardMax - rules.rewardMin + 1)) };
    saveSession(db, ctx.chatId, game, state, now, now + rules.durationMs);
    await ctx.reply('🧩 *CAKLONTONG*\n' + q.soal + '\n\n⏳ 45 detik. Ketik .hint untuk petunjuk atau .nyerah setelah 10 detik.');
    schedule('group', ctx.chatId, rules.durationMs, async () => expireGroup(ctx.socket, db, ctx.chatId, game));
    return;
  }
  if (game === 'family100') {
    const q = pickUnused(db, ctx.chatId, game, data.family100);
    const state = { id: q.id, question: q.soal, slots: q.jawaban.map((a) => ({ answer: a.jawaban ?? a, aliases: a.aliases ?? [], by: null })), contributors: [], starter: canonical(ctx.senderPhoneJid ?? ctx.senderJid, ctx.repositories), extended: false, scoreAt: 0 };
    const rules = ECONOMY_GAME_RULES.games.family100;
    saveSession(db, ctx.chatId, game, state, now, now + rules.durationMs);
    await ctx.reply('👨‍👩‍👧‍👦 *FAMILY 100*\n' + q.soal + '\n\nTemukan ' + state.slots.length + ' jawaban. Waktu 90 detik. .nyerah tersedia setelah 20 detik.');
    schedule('group', ctx.chatId, rules.durationMs, async () => expireGroup(ctx.socket, db, ctx.chatId, game));
    return;
  }
  if (game === 'sambungkata') {
    const dictionary = await getDictionary();
    const endings = new Map();
    for (const candidate of dictionary) endings.set(candidate[0], (endings.get(candidate[0]) ?? 0) + 1);
    const starters = [...dictionary].filter((word) => (endings.get(word.at(-1)) ?? 0) >= 5);
    const word = starters[Math.floor(Math.random() * starters.length)];
    const state = { players: [], turn: 0, lives: {}, used: [word], words: 0, phase: 'lobby', starter: canonical(ctx.senderPhoneJid ?? ctx.senderJid, ctx.repositories) };
    const rules = ECONOMY_GAME_RULES.games.sambungkata;
    saveSession(db, ctx.chatId, game, state, now, now + rules.durationMs);
    await ctx.reply('🔤 *SAMBUNG KATA*\nLobby dibuka 30 detik. Ketik .join untuk ikut (2–8 pemain).\nKata awal: *' + word + '*');
    schedule('group', ctx.chatId, rules.durationMs, async () => {
      const session = getSession(db, ctx.chatId);
      if (!session || session.game !== game || session.state.phase !== 'lobby') return;
      if (session.state.players.length < rules.minPlayers) { deleteSession(db, ctx.chatId); return ctx.socket.sendMessage(ctx.chatId, { text: 'Lobby dibatalkan: minimal 2 pemain berbeda.' }); }
      const next = { ...session.state, phase: 'playing', turn: 0, playerCount: session.state.players.length, players: session.state.players.slice(0, 8) };
      for (const player of next.players) next.lives[player] = rules.lives;
      updateSession(db, ctx.chatId, next, Date.now() + rules.turnMs);
      await ctx.socket.sendMessage(ctx.chatId, { text: '🚦 Mulai! Giliran @' + next.players[0].split('@')[0] + '. Sambungkan dari huruf *' + next.used.at(-1).at(-1) + '*.', mentions: [next.players[0]] });
      scheduleWordTurn(ctx.socket, db, ctx.chatId);
    });
  }
}
async function expireGroup(socket, db, chatId, game) {
  const session = getSession(db, chatId);
  if (!session || session.game !== game) return;
  const state = session.state;
  if (game === 'caklontong') await socket.sendMessage(chatId, { text: '⏰ Waktu habis! Jawaban: *' + state.answer + '*\nPenjelasan: ' + state.description });
  else if (game === 'family100') await socket.sendMessage(chatId, { text: '⏰ Waktu habis! Jawaban:\n' + state.slots.map((slot, i) => (i + 1) + '. ' + (slot.by ? slot.answer : '— ' + slot.answer)).join('\n') });
  deleteSession(db, chatId);
}
function scheduleWordTurn(socket, db, chatId) {
  schedule('group', chatId, ECONOMY_GAME_RULES.games.sambungkata.turnMs, async () => {
    const session = getSession(db, chatId);
    if (!session || session.game !== 'sambungkata' || session.state.phase !== 'playing') return;
    const state = session.state;
    const player = state.players[state.turn];
    state.lives[player] -= 1;
    if (state.lives[player] <= 0) state.players.splice(state.turn, 1);
    else state.turn = (state.turn + 1) % state.players.length;
    if (state.players.length < 2) {
      const winner = state.players[0];
      const rules = ECONOMY_GAME_RULES.games.sambungkata;
      const reward = state.words >= rules.minWordsForReward ? Math.min(rules.rewardMax, rules.rewardBase + rules.rewardPerPlayer * (state.playerCount ?? (state.players.length + 1))) : 0;
      const paid = winner && reward ? creditGame(db, winner, reward, 'game:sambungkata:win') : null;
      deleteSession(db, chatId);
      return socket.sendMessage(chatId, { text: '🏁 Sambung Kata selesai. Pemenang: ' + (winner ?? 'tidak ada') + '. Reward: ' + (paid?.added ?? 0) + ' Coin.' });
    }
    state.turn %= state.players.length;
    updateSession(db, chatId, state, Date.now() + ECONOMY_GAME_RULES.games.sambungkata.turnMs);
    await socket.sendMessage(chatId, { text: '⏰ Waktu giliran habis. Nyawa ' + player.split('@')[0] + ' berkurang. Giliran @' + state.players[state.turn].split('@')[0] + '.', mentions: [state.players[state.turn]] });
    scheduleWordTurn(socket, db, chatId);
  });
}
export function isStage2PrivateAllowed(db, jid) {
  const canonicalJid = canonical(jid, null);
  return Boolean(db?.get?.("SELECT 1 AS ok FROM stage2_player_locks l JOIN stage2_suit_duels d ON d.duel_id=l.duel_id WHERE l.player_jid=? AND d.status='choosing' AND d.expires_at>?", [canonicalJid, Date.now()]));
}
export async function startSuitChallenge(ctx, targetJid, stake) {
  if (!ctx.isGroup) return ctx.reply('.suit hanya dapat dimulai dari grup.');
  const db = ctx.economy.database;
  const player = canonical(ctx.senderPhoneJid ?? ctx.senderJid, ctx.repositories);
  const target = canonical(targetJid, ctx.repositories);
  if (!player || !target || player === target) return ctx.reply('Target tidak valid atau sama dengan akun sendiri.');
  if (!Number.isSafeInteger(stake) || stake < 0 || (stake !== 0 && (stake < ECONOMY_GAME_RULES.games.suit.minStake || stake > ECONOMY_GAME_RULES.games.suit.maxStake))) return ctx.reply('Taruhan harus 0 untuk mode santai atau 25–250 Coin untuk mode bertaruh.');
  if (stake > 0 && (ctx.economy.isOwnerAccount(player) || ctx.economy.isOwnerAccount(target))) return ctx.reply('Owner tidak dapat ikut duel bertaruh.');
  if (ctx.economy.getCoins(player) < stake || ctx.economy.getCoins(target) < stake) return ctx.reply('Saldo kedua pemain tidak cukup untuk taruhan.');
  const duelId = randomUUID(), now = Date.now();
  let ok = false;
  db.transaction(() => {
    if (db.get('SELECT 1 FROM stage2_player_locks WHERE player_jid IN (?,?)', [player, target])) return;
    db.exec('INSERT INTO stage2_suit_duels(duel_id,chat_id,player1,player2,stake,status,choices_json,created_at,expires_at) VALUES(?,?,?,?,?,"pending","{}",?,?)', [duelId, ctx.chatId, player, target, stake, now, now + ECONOMY_GAME_RULES.games.suit.acceptMs]);
    db.exec('INSERT INTO stage2_player_locks(player_jid,duel_id) VALUES(?,?)', [player, duelId]);
    db.exec('INSERT INTO stage2_player_locks(player_jid,duel_id) VALUES(?,?)', [target, duelId]);
    ok = true;
  });
  if (!ok) return ctx.reply('Salah satu pemain masih memiliki duel .suit aktif.');
  await ctx.reply('🥊 Undangan .suit untuk @' + target.split('@')[0] + '. Balas .suit terima atau .suit tolak dalam 45 detik. Taruhan: ' + stake + ' Coin.', { sendOptions: { mentions: [target] } });
  schedule('duel', duelId, ECONOMY_GAME_RULES.games.suit.acceptMs, async () => cancelDuel(ctx.socket, db, duelId, 'Undangan .suit kedaluwarsa.'));
}
async function cancelDuel(socket, db, duelId, reason) {
  db.transaction(() => {
    db.exec('DELETE FROM stage2_player_locks WHERE duel_id=?', [duelId]);
    db.exec("UPDATE stage2_suit_duels SET status='cancelled' WHERE duel_id=? AND status IN ('pending','choosing')", [duelId]);
  });
  clearTimer('duel', duelId);
  const duel = db.get('SELECT chat_id FROM stage2_suit_duels WHERE duel_id=?', [duelId]);
  if (duel) await socket.sendMessage(duel.chat_id, { text: reason });
}
export async function settleStage2Duel(socket, db, duelId) {
  const duel = db.get('SELECT * FROM stage2_suit_duels WHERE duel_id=?', [duelId]);
  if (!duel || duel.status !== 'choosing') return;
  let resultText = '';
  db.transaction(() => {
    const current = db.get('SELECT * FROM stage2_suit_duels WHERE duel_id=? AND status=?', [duelId, 'choosing']);
    if (!current) return;
    const choices = JSON.parse(current.choices_json || '{}');
    const p1 = choices[current.player1], p2 = choices[current.player2];
    if (!p1 || !p2 || p1 === p2) {
      if (current.stake > 0) {
        for (const jid of [current.player1, current.player2]) {
          const user = db.get('SELECT coins FROM users WHERE jid=?', [jid]);
          const balance = Number(user?.coins);
          if (!Number.isSafeInteger(balance)) continue;
          const next = balance + current.stake;
          db.exec('UPDATE users SET coins=?,updated_at=? WHERE jid=?', [next, Date.now(), jid]);
          db.exec("INSERT INTO economy_transactions(user_jid,type,amount,balance_after,reason,created_at) VALUES(?,'credit',?,?,?,?)", [jid, current.stake, next, 'game:suit:refund', Date.now()]);
        }
      }
      resultText = '🤝 Duel .suit berakhir seri atau timeout. Taruhan dikembalikan 100%.';
    } else {
      const winner = (p1 === 'batu' && p2 === 'gunting') || (p1 === 'gunting' && p2 === 'kertas') || (p1 === 'kertas' && p2 === 'batu') ? current.player1 : current.player2;
      if (current.stake > 0) {
        const user = db.get('SELECT coins FROM users WHERE jid=?', [winner]);
        const balance = Number(user?.coins);
        const gross = current.stake * 2;
        const tax = Math.floor(current.stake * ECONOMY_GAME_RULES.games.suit.taxRate);
        const payout = gross - tax;
        if (Number.isSafeInteger(balance) && Number.isSafeInteger(balance + payout)) {
          db.exec('UPDATE users SET coins=?,updated_at=? WHERE jid=?', [balance + payout, Date.now(), winner]);
          db.exec("INSERT INTO economy_transactions(user_jid,type,amount,balance_after,reason,created_at) VALUES(?,'credit',?,?,?,?)", [winner, gross, balance + gross, 'game:suit:payout:gross', Date.now()]);
          db.exec("INSERT INTO economy_transactions(user_jid,type,amount,balance_after,reason,created_at) VALUES(?,'debit',?,?,?,?)", [winner, tax, balance + payout, 'game:suit:tax-sink', Date.now()]);
        }
      }
      resultText = '🏆 Pemenang .suit: @' + winner.split('@')[0] + '.\nPilihan: ' + p1 + ' vs ' + p2 + '. Payout bersih setelah pajak 10%.';
    }
    db.exec("UPDATE stage2_suit_duels SET status='finished' WHERE duel_id=?", [duelId]);
    db.exec('DELETE FROM stage2_player_locks WHERE duel_id=?', [duelId]);
  });
  if (!resultText) return;
  clearTimer('duel', duelId);
  await socket.sendMessage(duel.chat_id, { text: resultText, mentions: [duel.player1, duel.player2] });
}
export async function handleStage2Message({ socket, message, chatId, senderJid, senderPhoneJid, text, isGroup, isAdmin = false, repositories, database }) {
  const raw = String(text ?? '').trim();
  const sender = canonical(senderPhoneJid ?? senderJid, repositories);
  const db = database;
  if (!raw || !sender || !db) return false;
  const privateChat = !isGroup;
  if (privateChat) {
    const duel = db.get("SELECT d.* FROM stage2_suit_duels d JOIN stage2_player_locks l ON l.duel_id=d.duel_id WHERE l.player_jid=? AND d.status='choosing' AND d.expires_at>?", [sender, Date.now()]);
    if (!duel) return false;
    const choice = normalize(raw);
    if (!['batu','gunting','kertas'].includes(choice)) return false;
    let accepted = false;
    db.transaction(() => {
      const current = db.get("SELECT choices_json FROM stage2_suit_duels WHERE duel_id=? AND status='choosing'", [duel.duel_id]);
      if (!current) return;
      const choices = JSON.parse(current.choices_json || '{}');
      if (choices[sender]) return;
      choices[sender] = choice;
      db.exec('UPDATE stage2_suit_duels SET choices_json=? WHERE duel_id=? AND status=?', [JSON.stringify(choices), duel.duel_id, 'choosing']);
      accepted = true;
    });
    if (accepted) await socket.sendMessage(chatId, { text: 'Pilihan kamu sudah terkunci. Tunggu lawan.' });
    if (accepted) {
      const fresh = db.get('SELECT choices_json FROM stage2_suit_duels WHERE duel_id=?', [duel.duel_id]);
      const choices = JSON.parse(fresh?.choices_json ?? '{}');
      if (choices[duel.player1] && choices[duel.player2]) await settleStage2Duel(socket, db, duel.duel_id);
    }
    return accepted;
  }
  const session = getSession(db, chatId);
  if (raw.toLowerCase() === '.suit terima' || raw.toLowerCase() === '.suit tolak') {
    const duel = db.get("SELECT * FROM stage2_suit_duels WHERE chat_id=? AND player2=? AND status='pending' ORDER BY created_at DESC LIMIT 1", [chatId, sender]);
    if (!duel) return false;
    if (raw.toLowerCase().endsWith('tolak')) { await cancelDuel(socket, db, duel.duel_id, 'Undangan .suit ditolak.'); return true; }
    let ok = false;
    db.transaction(() => {
      const current = db.get("SELECT * FROM stage2_suit_duels WHERE duel_id=? AND status='pending'", [duel.duel_id]);
      if (!current) return;
      if (current.stake > 0) {
        const [pairUser, pairOpponent] = [current.player1, current.player2].sort();
        const dayWib = getEconomyDay(Date.now());
        const pair = db.get('SELECT day_wib,duel_count FROM suit_pair_limits WHERE user_jid=? AND opponent_jid=?', [pairUser, pairOpponent]);
        if (pair?.day_wib === dayWib && Number(pair.duel_count ?? 0) >= ECONOMY_GAME_RULES.games.suit.pairLimitPerWibDay) return;
        for (const jid of [current.player1, current.player2]) {
          const user = db.get('SELECT coins,coin_unlimited FROM users WHERE jid=?', [jid]);
          const balance = Number(user?.coins);
          if (!user || Number(user.coin_unlimited) === 1 || !Number.isSafeInteger(balance) || balance < current.stake) return;
        }
        for (const jid of [current.player1, current.player2]) {
          const balance = Number(db.get('SELECT coins FROM users WHERE jid=?', [jid]).coins);
          db.exec('UPDATE users SET coins=coins-?,updated_at=? WHERE jid=?', [current.stake, Date.now(), jid]);
          db.exec("INSERT INTO economy_transactions(user_jid,type,amount,balance_after,reason,created_at) VALUES(?,'debit',?,?,?,?)", [jid, current.stake, balance - current.stake, 'game:suit:escrow', Date.now()]);
        }
        if (pair) {
          db.exec('UPDATE suit_pair_limits SET day_wib=?,duel_count=CASE WHEN day_wib=? THEN duel_count+1 ELSE 1 END,last_played_at=? WHERE user_jid=? AND opponent_jid=?', [dayWib, dayWib, Date.now(), pairUser, pairOpponent]);
        } else {
          db.exec('INSERT INTO suit_pair_limits(user_jid,opponent_jid,last_played_at,day_wib,duel_count) VALUES(?,?,?,?,1)', [pairUser, pairOpponent, Date.now(), dayWib]);
        }
      }
      db.exec("UPDATE stage2_suit_duels SET status='choosing',expires_at=? WHERE duel_id=?", [Date.now() + ECONOMY_GAME_RULES.games.suit.chooseMs, duel.duel_id]);
      ok = true;
    });
    if (!ok) {
      const [pairUser, pairOpponent] = [duel.player1, duel.player2].sort();
      const dayWib = getEconomyDay(Date.now());
      const pair = db.get('SELECT day_wib,duel_count FROM suit_pair_limits WHERE user_jid=? AND opponent_jid=?', [pairUser, pairOpponent]);
      if (pair?.day_wib === dayWib && Number(pair.duel_count ?? 0) >= ECONOMY_GAME_RULES.games.suit.pairLimitPerWibDay) {
        await cancelDuel(socket, db, duel.duel_id, 'Batas duel bertaruh pasangan ini sudah mencapai 5 kali hari ini (WIB).');
        return true;
      }
      await cancelDuel(socket, db, duel.duel_id, 'Duel batal: saldo tidak valid atau tidak cukup.');
      return true;
    }
    clearTimer('duel', duel.duel_id);
    schedule('duel', duel.duel_id, ECONOMY_GAME_RULES.games.suit.chooseMs, async () => settleStage2Duel(socket, db, duel.duel_id));
    for (const jid of [duel.player1, duel.player2]) {
      try { await socket.sendMessage(jid, { text: 'Pilih rahasia: balas pesan ini dengan batu, gunting, atau kertas. Waktu 60 detik.' }); }
      catch { await socket.sendMessage(duel.chat_id, { text: 'DM gagal untuk @' + jid.split('@')[0] + '. Pemain harus membuka PM bot dan kirim pesan terlebih dahulu.', mentions: [jid] }); }
    }
    return true;
  }
  if (!session) return false;
  const state = session.state;
  if (raw.toLowerCase() === '.join' && session?.game === 'sambungkata' && session.state.phase === 'lobby') {
    if (session.state.players.includes(sender)) return true;
    if (session.state.players.length >= ECONOMY_GAME_RULES.games.sambungkata.maxPlayers) return true;
    session.state.players.push(sender);
    updateSession(db, chatId, session.state);
    await socket.sendMessage(chatId, { text: 'Kamu bergabung ke lobby Sambung Kata. Pemain: ' + session.state.players.length + '/8.' }, { quoted: message });
    return true;
  }
  if (raw.toLowerCase() === '.hint' && session.game === 'caklontong') {
    if (state.hinted) return true;
    state.hinted = true; state.reward = Math.floor(state.reward / 2);
    updateSession(db, chatId, state);
    await socket.sendMessage(chatId, { text: '💡 Petunjuk: ' + state.description.slice(0, 80) }, { quoted: message });
    return true;
  }
  if (raw.toLowerCase() === '.nyerah') {
    if (!['caklontong', 'family100'].includes(session.game)) return false;
    const elapsed = Date.now() - session.started_at;
    const allowed = sender === state.starter || isAdmin;
    const wait = session.game === 'family100' ? ECONOMY_GAME_RULES.games.family100.giveUpAfterMs : ECONOMY_GAME_RULES.games.caklontong.giveUpAfterMs;
    if (!allowed || elapsed < wait) return true;
    if (session.game === 'caklontong') await socket.sendMessage(chatId, { text: 'Jawaban: *' + state.answer + '*\nPenjelasan: ' + state.description }, { quoted: message });
    else await socket.sendMessage(chatId, { text: 'Jawaban Family100:\n' + state.slots.map((slot) => '• ' + slot.answer).join('\n') }, { quoted: message });
    deleteSession(db, chatId); return true;
  }
  if (session.game === 'caklontong') {
    const answer = normalize(raw);
    if (![state.answer, ...(state.aliases ?? [])].map(normalize).includes(answer)) return false;
    const paid = finishAndPay(db, chatId, session.game, [sender], state.reward);
    await socket.sendMessage(chatId, { text: '✅ Benar! +' + (paid[0]?.amount ?? 0) + ' Coin.\nPenjelasan: ' + state.description }, { quoted: message });
    return true;
  }
  if (session.game === 'family100') {
    const answer = normalize(raw);
    let index = -1;
    let claimed = false;
    db.transaction(() => {
      const fresh = getSession(db, chatId);
      if (!fresh || fresh.game !== 'family100') return;
      index = fresh.state.slots.findIndex((slot) => !slot.by && [slot.answer, ...(slot.aliases ?? [])].map(normalize).includes(answer));
      if (index < 0) return;
      fresh.state.slots[index].by = sender;
      if (!fresh.state.contributors.includes(sender)) fresh.state.contributors.push(sender);
      updateSession(db, chatId, fresh.state);
      state.slots = fresh.state.slots;
      state.contributors = fresh.state.contributors;
      claimed = true;
    });
    if (!claimed) return false;
    await socket.sendMessage(chatId, { react: { text: '✅', key: message.key } }).catch(() => {});
    const now = Date.now();
    if (state.slots.every((slot) => slot.by)) {
      const rules = ECONOMY_GAME_RULES.games.family100;
      const reward = state.slots.length * rules.rewardPerSlot + (state.contributors.length >= 2 ? rules.sweepBonus : 0);
      const paid = finishAndPay(db, chatId, session.game, state.contributors, reward);
      await socket.sendMessage(chatId, { text: '🏆 Semua jawaban ditemukan!\n' + state.slots.map((slot, i) => (i + 1) + '. ' + slot.answer + ' — @' + slot.by.split('@')[0]).join('\n') + '\nReward dibagi rata: ' + paid.map((item) => item.amount).join(', ') + ' Coin.', mentions: state.contributors }, { quoted: message });
    } else {
      if (!state.extended && session.expires_at - now < 10000) {
        state.extended = true;
        const extendedExpiry = session.expires_at + ECONOMY_GAME_RULES.games.family100.extensionMs;
        updateSession(db, chatId, state, extendedExpiry);
        schedule('group', chatId, Math.max(1, extendedExpiry - now), () => expireGroup(socket, db, chatId, session.game));
      }
      if (now - state.scoreAt >= ECONOMY_GAME_RULES.games.family100.scoreThrottleMs) {
        state.scoreAt = now;
        updateSession(db, chatId, state);
        await socket.sendMessage(chatId, { text: '📊 ' + state.slots.filter((slot) => slot.by).length + '/' + state.slots.length + ' jawaban ditemukan.' }, { quoted: message });
      }
    }
    return true;
  }
  if (session.game === 'sambungkata' && state.phase === 'playing') {
    if (!/^[A-Za-z]{3,}$/.test(raw)) return false;
    if (sender !== state.players[state.turn]) return true;
    const word = raw;
    const dictionary = await getDictionary();
    const previous = state.used.at(-1);
    const formatValid = /^[a-z]{3,}$/.test(word);
    const startsCorrectly = formatValid && Boolean(previous) && word[0] === previous.at(-1);
    const unused = startsCorrectly && !state.used.includes(word);
    const inDictionary = unused && dictionary.has(word);
    const valid = formatValid && startsCorrectly && unused && inDictionary;
    if (!valid) {
      state.lives[sender] -= 1;
      if (state.lives[sender] <= 0) state.players.splice(state.turn, 1);
      else state.turn = (state.turn + 1) % state.players.length;
    } else {
      state.used.push(word);
      state.words += 1;
      state.turn = (state.turn + 1) % state.players.length;
    }
    if (state.players.length < 2) {
      const winner = state.players[0];
      const rules = ECONOMY_GAME_RULES.games.sambungkata;
      const reward = state.words >= rules.minWordsForReward
        ? Math.min(rules.rewardMax, rules.rewardBase + rules.rewardPerPlayer * (state.playerCount ?? state.players.length))
        : 0;
      const paid = winner && reward ? creditGame(db, winner, reward, 'game:sambungkata:win') : null;
      deleteSession(db, chatId);
      await socket.sendMessage(chatId, {
        text: '🏁 Sambung Kata selesai. Pemenang: ' + (winner ?? 'tidak ada') + '. Reward: ' + (paid?.added ?? 0) + ' Coin.',
      });
      return true;
    }
    updateSession(db, chatId, state, Date.now() + ECONOMY_GAME_RULES.games.sambungkata.turnMs);
    const nextPlayer = state.players[state.turn];
    const feedback = valid
      ? '🔤 Kata diterima: *' + word + '*'
      : '⚠️ Kata tidak valid. Nyawa ' + state.lives[sender] + ' tersisa untuk pemain ini.';
    await socket.sendMessage(chatId, {
      text: feedback + '\nGiliran berikutnya: @' + nextPlayer.split('@')[0] + '.',
      mentions: [nextPlayer],
    }, { quoted: message });
    scheduleWordTurn(socket, db, chatId);
    return true;
  }
  return false;
}
export async function joinStage2Game(ctx) {
  const db = ctx.economy.database;
  const session = getSession(db, ctx.chatId);
  if (!session || session.game !== 'sambungkata' || session.state.phase !== 'lobby') return ctx.reply('Tidak ada lobby Sambung Kata yang terbuka.');
  const jid = canonical(ctx.senderPhoneJid ?? ctx.senderJid, ctx.repositories);
  if (session.state.players.includes(jid)) return ctx.reply('Kamu sudah terdaftar.');
  if (session.state.players.length >= ECONOMY_GAME_RULES.games.sambungkata.maxPlayers) return ctx.reply('Lobby sudah penuh (8 pemain).');
  session.state.players.push(jid);
  updateSession(db, ctx.chatId, session.state);
  return ctx.reply('Kamu bergabung. Pemain: ' + session.state.players.length + '/8.');
}
