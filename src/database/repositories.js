import { normalizePhoneNumber } from '../security/identity.js';
import { reserveDailyIncome } from '../economy/income.js';

function parseSafeInteger(value) {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? value : null;
  if (typeof value !== 'string' || !/^\d+$/.test(value.trim())) return null;
  const parsed = Number(value.trim());
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function phoneFromJid(phoneJid) {
  if (!phoneJid) return null;
  const raw = String(phoneJid).trim();
  if (raw.includes('@lid') || raw.includes('@hosted.lid')) return null;
  const base = raw.split('@')[0].split(':')[0];
  const digits = normalizePhoneNumber(base);
  return digits || null;
}

export function createRepositories(database) {
  function upsertUser({ jid, phoneJid = null, pushName = null, isBot = false }) {
    if (!jid) return { created: false, user: undefined };
    const existing = getUser(jid);
    const now = Date.now();
    const incomingNumber = phoneFromJid(phoneJid);
    const number = incomingNumber ?? existing?.number ?? null;
    const nextPushName = pushName ?? existing?.push_name ?? null;
    const nextIsBot = isBot ? 1 : 0;

    if (existing) {
      const unchanged = (existing.number ?? null) === number
        && (existing.push_name ?? null) === nextPushName
        && Number(existing.is_bot) === nextIsBot;
      if (unchanged) return { created: false, user: existing };

      database.exec(
        `UPDATE users SET number = ?, push_name = ?, is_bot = ?, updated_at = ? WHERE jid = ?`,
        [number, nextPushName, nextIsBot, now, jid],
      );
      return {
        created: false,
        user: { ...existing, number, push_name: nextPushName, is_bot: nextIsBot, updated_at: now },
      };
    }

    database.exec(
      `INSERT INTO users (jid, number, push_name, is_bot, created_at, updated_at, coins)
       VALUES (?, ?, ?, ?, ?, ?, 100)`,
      [jid, number, nextPushName, nextIsBot, now, now],
    );
    return { created: true, user: getUser(jid) };
  }

  function upsertIdentityMapping({ lid, pnJid = null, displayName = null }) {
    const normalizedLid = typeof lid === 'string' ? lid.trim() : '';
    const normalizedPn = typeof pnJid === 'string' ? pnJid.trim().replace(/:\d+@/, '@') : null;
    const safePn = normalizedPn && /^[1-9][0-9]{7,14}@s\.whatsapp\.net$/.test(normalizedPn) ? normalizedPn : null;
    const safeName = typeof displayName === 'string'
      ? displayName.replace(/[\u0000-\u001F\u007F-\u009F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 48) || null
      : null;
    if (!normalizedLid.endsWith('@lid') || (!safePn && !safeName)) return false;
    database.exec(
      `INSERT INTO user_identity_mappings (lid, pn_jid, display_name, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(lid) DO UPDATE SET
         pn_jid = COALESCE(NULLIF(excluded.pn_jid, ''), user_identity_mappings.pn_jid),
         display_name = COALESCE(excluded.display_name, user_identity_mappings.display_name),
         updated_at = excluded.updated_at`,
      [normalizedLid, safePn ?? '', safeName, Date.now()],
    );
    return true;
  }

  function getIdentityMapping(lid) {
    if (typeof lid !== 'string' || !lid.endsWith('@lid')) return null;
    return database.get('SELECT lid, pn_jid, display_name FROM user_identity_mappings WHERE lid = ?', [lid]) ?? null;
  }

  function getPhoneJidByLid(lid) {
    const mapping = getIdentityMapping(lid);
    return typeof mapping?.pn_jid === 'string' && mapping.pn_jid.endsWith('@s.whatsapp.net') ? mapping.pn_jid : null;
  }

  function getLidByPhoneJid(pnJid) {
    const normalized = typeof pnJid === 'string' ? pnJid.trim().replace(/:\d+@/, '@') : '';
    if (!/^[1-9][0-9]{7,14}@s\.whatsapp\.net$/.test(normalized)) return null;
    const row = database.get(
      'SELECT lid FROM user_identity_mappings WHERE pn_jid = ? ORDER BY updated_at DESC LIMIT 1',
      [normalized],
    );
    return row?.lid ?? null;
  }

  function upsertGroup({ jid, subject = null }) {
    if (!jid) return;
    const existing = database.get('SELECT subject FROM groups WHERE jid = ?', [jid]);
    const now = Date.now();
    if (existing) {
      const nextSubject = subject ?? existing.subject ?? null;
      if ((existing.subject ?? null) === nextSubject) return;
      database.exec('UPDATE groups SET subject = ?, updated_at = ? WHERE jid = ?', [nextSubject, now, jid]);
      return;
    }
    database.exec(
      `INSERT INTO groups (jid, subject, created_at, updated_at) VALUES (?, ?, ?, ?)`,
      [jid, subject, now, now],
    );
  }

  function incrementCommand(command, userJid = null) {
    const now = Date.now();
    database.transaction(() => {
      database.exec(
        `INSERT INTO command_stats (command, usage_count, updated_at)
         VALUES (?, 1, ?)
         ON CONFLICT(command) DO UPDATE SET usage_count = usage_count + 1, updated_at = excluded.updated_at`,
        [command, now],
      );

      if (userJid) {
        database.exec(
          `INSERT INTO user_command_stats (user_jid, command, usage_count, updated_at)
           VALUES (?, ?, 1, ?)
           ON CONFLICT(user_jid, command)
           DO UPDATE SET usage_count = usage_count + 1, updated_at = excluded.updated_at`,
          [userJid, command, now],
        );
      }
    });
  }

  function getSetting(scope, scopeId, key, fallback = null) {
    const row = database.get(
      'SELECT value FROM settings WHERE scope = ? AND scope_id = ? AND key = ?',
      [scope, scopeId, key],
    );
    return row?.value ?? fallback;
  }

  function setSetting(scope, scopeId, key, value) {
    database.exec(
      `INSERT INTO settings (scope, scope_id, key, value, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(scope, scope_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      [scope, scopeId, key, String(value), Date.now()],
    );
  }

  function addAfkInbox(entry) {
    const afkUserJid = String(entry?.afkUserJid ?? '').trim();
    const sessionStartedAt = Number(entry?.sessionStartedAt);
    const chatId = String(entry?.chatId ?? '').trim();
    const senderJid = String(entry?.senderJid ?? '').trim();
    if (!afkUserJid || !Number.isSafeInteger(sessionStartedAt) || sessionStartedAt <= 0 || !chatId || !senderJid) {
      throw new TypeError('AFK inbox entry is invalid.');
    }
    const now = Number.isFinite(Number(entry.createdAt)) ? Number(entry.createdAt) : Date.now();
    const clean = (value, max) => String(value ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ').slice(0, max);
    database.transaction(() => {
      database.exec('DELETE FROM afk_inbox WHERE created_at < ?', [now - 7 * 24 * 60 * 60 * 1000]);
      database.exec(
        `INSERT INTO afk_inbox
          (afk_user_jid, session_started_at, chat_id, sender_jid, sender_name, group_name, summary, reason, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [afkUserJid, sessionStartedAt, chatId, senderJid, clean(entry.senderName, 80) || 'Anggota grup',
          clean(entry.groupName, 100) || 'Grup', clean(entry.summary, 500) || '[Pesan tidak tersedia]',
          clean(entry.reason, 200), now],
      );
      const overflow = database.all(
        'SELECT id FROM afk_inbox WHERE afk_user_jid = ? AND session_started_at = ? ORDER BY id DESC LIMIT -1 OFFSET 50',
        [afkUserJid, sessionStartedAt],
      );
      for (const row of overflow) database.exec('DELETE FROM afk_inbox WHERE id = ?', [row.id]);
    });
    return true;
  }

  function listAfkInbox(afkUserJid, sessionStartedAt, limit = 50) {
    if (!afkUserJid || !Number.isSafeInteger(Number(sessionStartedAt))) return [];
    return database.all(
      `SELECT id, afk_user_jid, session_started_at, chat_id, sender_jid, sender_name,
              group_name, summary, reason, created_at
       FROM afk_inbox
       WHERE afk_user_jid = ? AND session_started_at = ?
       ORDER BY id DESC LIMIT ?`,
      [afkUserJid, Number(sessionStartedAt), Math.max(1, Math.min(50, Number(limit) || 50))],
    );
  }

  function clearAfkInbox(afkUserJid, sessionStartedAt) {
    if (!afkUserJid || !Number.isSafeInteger(Number(sessionStartedAt))) return 0;
    const rows = database.all(
      'SELECT id FROM afk_inbox WHERE afk_user_jid = ? AND session_started_at = ?',
      [afkUserJid, Number(sessionStartedAt)],
    );
    database.exec('DELETE FROM afk_inbox WHERE afk_user_jid = ? AND session_started_at = ?', [afkUserJid, Number(sessionStartedAt)]);
    return rows.length;
  }

  function stats() {
    return database.all('SELECT command, usage_count FROM command_stats ORDER BY usage_count DESC');
  }

  function userStats(limit = 20) {
    return database.all(
      `SELECT user_jid, SUM(usage_count) AS usage_count
       FROM user_command_stats GROUP BY user_jid
       ORDER BY usage_count DESC LIMIT ?`,
      [Math.max(1, Math.min(100, Number(limit) || 20))],
    );
  }

  function userCommandUsage(userJid) {
    if (!userJid) return 0;
    const row = database.get(
      'SELECT COALESCE(SUM(usage_count), 0) AS usage_count FROM user_command_stats WHERE user_jid = ?',
      [userJid],
    );
    return Number(row?.usage_count) || 0;
  }

  function getUser(jid) {
    return jid ? database.get(
      `SELECT jid, number, push_name, is_bot, created_at, updated_at,
              coins, xp, is_premium, premium_until, coin_unlimited, last_claim_at
       FROM users WHERE jid = ?`,
      [jid],
    ) : undefined;
  }

  function findUserByNumber(number) {
    const normalized = normalizePhoneNumber(number);
    if (!normalized) return undefined;
    const match = database.get(
      'SELECT jid FROM users WHERE number = ? ORDER BY updated_at DESC, jid LIMIT 1',
      [normalized],
    );
    return match ? getUser(match.jid) : undefined;
  }

  function updateWallet(jid, { coins, isPremium, premiumUntil, lastClaimAt }) {
    const user = getUser(jid);
    if (!user) return undefined;
    const coinBalance = parseSafeInteger(coins);
    if (coinBalance === null) throw new TypeError('Wallet Coin balance must be a non-negative safe integer.');
    database.exec(
      `UPDATE users SET coins = ?, is_premium = ?, premium_until = ?, last_claim_at = ?, updated_at = ? WHERE jid = ?`,
      [
        coinBalance,
        isPremium ? 1 : 0,
        premiumUntil == null ? null : Number(premiumUntil),
        Math.max(0, Math.floor(Number(lastClaimAt) || 0)),
        Date.now(),
        jid,
      ],
    );
    return getUser(jid);
  }

  function transferEconomy({ userJid, type, amount, balanceAfter, reason = null, at = Date.now() }) {
    const nextBalance = parseSafeInteger(balanceAfter);
    const value = parseSafeInteger(amount);
    if (nextBalance === null || nextBalance < 0
      || value === null || value < 1) {
      throw new RangeError('Economy transaction exceeds the safe integer range.');
    }
    database.transaction(() => {
      const result = database.get('SELECT jid FROM users WHERE jid = ?', [userJid]);
      if (!result) throw new Error(`Economy user not found: ${userJid}`);
      database.exec('UPDATE users SET coins = ?, updated_at = ? WHERE jid = ?', [nextBalance, at, userJid]);
      database.exec(
        `INSERT INTO economy_transactions (user_jid, type, amount, balance_after, reason, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [userJid, type, value, nextBalance, reason, at],
      );
    });
    return getUser(userJid);
  }

  function creditEconomy({ userJid, amount, reason = 'credit', at = Date.now() }) {
    const value = parseSafeInteger(amount);
    let balance = 0;
    let ok = false;
    database.transaction(() => {
      const user = getUser(userJid);
      if (!user) throw new Error(`Economy user not found: ${userJid}`);
      balance = Math.max(0, Number(user.coins) || 0);
      if (Number(user.coin_unlimited) === 1) { ok = true; return; }
      const nextBalance = balance + value;
      if (!Number.isSafeInteger(value) || value < 1 || !Number.isSafeInteger(balance)
        || !Number.isSafeInteger(nextBalance)) return;
      balance = nextBalance;
      database.exec('UPDATE users SET coins = ?, updated_at = ? WHERE jid = ?', [balance, at, userJid]);
      database.exec(
        `INSERT INTO economy_transactions (user_jid, type, amount, balance_after, reason, created_at)
         VALUES (?, 'credit', ?, ?, ?, ?)`,
        [userJid, value, balance, reason, at],
      );
      ok = true;
    });
    return { ok, balance, added: ok ? value : 0, ...(ok ? {} : { reason: 'balance_limit' }) };
  }

  function creditEconomyOnce({ userJid, amount, reason = 'credit', idempotencyKey, at = Date.now() }) {
    const value = parseSafeInteger(amount);
    const key = String(idempotencyKey ?? '').trim();
    if (!userJid || !key || key.length > 200 || !Number.isSafeInteger(value) || value < 1) {
      throw new TypeError('Idempotent economy credit data is invalid.');
    }

    let result = null;
    database.transaction(() => {
      const existing = database.get(
        'SELECT balance_after FROM economy_transactions WHERE idempotency_key = ?',
        [key],
      );
      if (existing) {
        result = {
          ok: false,
          duplicate: true,
          balance: Number(existing.balance_after) || 0,
          added: 0,
          reason: 'already_credited',
        };
        return;
      }

      const user = getUser(userJid);
      if (!user) throw new Error(`Economy user not found: ${userJid}`);
      const currentBalance = Number(user.coins);
      const income = reserveDailyIncome(database, userJid, value, at, currentBalance);
      if (!income.ok) {
        result = { ...income, balance: Number.isSafeInteger(currentBalance) ? currentBalance : 0, added: 0 };
        return;
      }
      const creditedValue = income.amount;
      const nextBalance = currentBalance + creditedValue;
      if (!Number.isSafeInteger(currentBalance) || currentBalance < 0
        || !Number.isSafeInteger(nextBalance) || nextBalance > Number.MAX_SAFE_INTEGER) {
        throw new RangeError('Coin balance exceeds the safe integer range.');
      }

      database.exec('UPDATE users SET coins = ?, updated_at = ? WHERE jid = ?', [nextBalance, at, userJid]);
      database.exec(
        `INSERT INTO economy_transactions (user_jid, type, amount, balance_after, reason, created_at, idempotency_key)
         VALUES (?, 'credit', ?, ?, ?, ?, ?)`,
        [userJid, creditedValue, nextBalance, reason, at, key],
      );
      result = { ok: true, balance: nextBalance, added: creditedValue, amount: creditedValue, remaining: income.remaining, capped: income.capped };
    });
    return result;
  }

  function debitEconomy({ userJid, amount, reason = 'debit', at = Date.now() }) {
    const value = parseSafeInteger(amount);
    let balance = 0;
    let ok = false;
    database.transaction(() => {
      const user = getUser(userJid);
      if (!user) throw new Error(`Economy user not found: ${userJid}`);
      balance = Math.max(0, Number(user.coins) || 0);
      if (Number(user.coin_unlimited) === 1) { ok = true; return; }
      if (!Number.isSafeInteger(value) || value < 1 || !Number.isSafeInteger(balance) || balance < value) return;
      balance -= value;
      database.exec('UPDATE users SET coins = ?, updated_at = ? WHERE jid = ?', [balance, at, userJid]);
      database.exec(
        `INSERT INTO economy_transactions (user_jid, type, amount, balance_after, reason, created_at)
         VALUES (?, 'debit', ?, ?, ?, ?)`,
        [userJid, value, balance, reason, at],
      );
      ok = true;
    });
    return { ok, balance, spent: ok ? value : 0, required: Number.isSafeInteger(value) ? value : 0 };
  }

  function claimEconomy({ userJid, amount, now, cooldownMs, reason = 'claim' }) {
    const value = parseSafeInteger(amount);
    let result = null;
    database.transaction(() => {
      const user = getUser(userJid);
      if (!user) throw new Error(`Economy user not found: ${userJid}`);
      const lastClaimAt = Math.max(0, Number(user.last_claim_at) || 0);
      const remaining = Math.max(0, cooldownMs - (now - lastClaimAt));
      if (remaining > 0) {
        result = { ok: false, remaining, balance: Math.max(0, Number(user.coins) || 0) };
        return;
      }
      const currentBalance = Math.max(0, Number(user.coins) || 0);
      const balance = currentBalance + value;
      if (!Number.isSafeInteger(value) || value < 1 || !Number.isSafeInteger(currentBalance)
        || !Number.isSafeInteger(balance) || balance > Number.MAX_SAFE_INTEGER) {
        result = { ok: false, reason: 'balance_limit', balance: currentBalance };
        return;
      }
      database.exec('UPDATE users SET coins = ?, last_claim_at = ?, updated_at = ? WHERE jid = ?', [balance, now, now, userJid]);
      database.exec(
        `INSERT INTO economy_transactions (user_jid, type, amount, balance_after, reason, created_at)
         VALUES (?, 'credit', ?, ?, ?, ?)`,
        [userJid, value, balance, reason, now],
      );
      result = { ok: true, amount: value, balance, nextClaimAt: now + cooldownMs };
    });
    return result;
  }

  function logEconomyTransaction({ userJid, type, amount, balanceAfter, reason = null, at = Date.now() }) {
    const value = parseSafeInteger(amount);
    const nextBalance = parseSafeInteger(balanceAfter);
    if (!userJid || !type || value === null || value < 0 || nextBalance === null || nextBalance < 0) {
      throw new TypeError('Economy transaction amount or balance is invalid.');
    }
    database.exec(
      `INSERT INTO economy_transactions (user_jid, type, amount, balance_after, reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [userJid, type, value, nextBalance, reason, at],
    );
  }

  function economyTransactions(userJid, limit = 50) {
    return database.all(
      `SELECT type, amount, balance_after, reason, created_at
       FROM economy_transactions WHERE user_jid = ?
       ORDER BY id DESC LIMIT ?`,
      [userJid, Math.max(1, Math.min(200, Number(limit) || 50))],
    );
  }

  function parseGameSession(row) {
    if (!row) return null;
    let payload = {};
    let acceptedAnswers = [];
    try { payload = JSON.parse(row.payload || '{}'); } catch {}
    try { acceptedAnswers = JSON.parse(row.accepted_answers || '[]'); } catch {}
    return {
      chatId: row.chat_id,
      game: row.game,
      starterJid: row.starter_jid,
      answer: row.answer,
      acceptedAnswers: Array.isArray(acceptedAnswers) ? acceptedAnswers : [],
      imageUrl: row.image_url ?? null,
      messageId: row.message_id ?? null,
      createdAt: Number(row.created_at),
      expiresAt: Number(row.expires_at),
      payload,
      prompt: String(payload.prompt ?? ''),
    };
  }

  function getGameSession(chatId, { includeExpired = false, now = Date.now() } = {}) {
    if (!chatId) return null;
    const row = database.get('SELECT * FROM game_sessions WHERE chat_id = ?', [chatId]);
    if (!row) return null;
    if (!includeExpired && Number(row.expires_at) <= now) {
      database.exec('DELETE FROM game_sessions WHERE chat_id = ?', [chatId]);
      return null;
    }
    return parseGameSession(row);
  }

  function startGameSession({ chatId, game, starterJid, answer, acceptedAnswers = [], payload = {}, imageUrl = null, expiresAt, now = Date.now() }) {
    if (!chatId || !game || !starterJid || !String(answer ?? '').trim()) {
      throw new TypeError('Data sesi game tidak lengkap.');
    }
    return database.transaction(() => {
      const existing = database.get('SELECT * FROM game_sessions WHERE chat_id = ?', [chatId]);
      if (existing && Number(existing.expires_at) > now) {
        return { ok: false, session: parseGameSession(existing) };
      }
      if (existing) database.exec('DELETE FROM game_sessions WHERE chat_id = ?', [chatId]);
      database.exec(
        `INSERT INTO game_sessions
         (chat_id, game, starter_jid, payload, answer, accepted_answers, image_url, message_id, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
        [chatId, game, starterJid, JSON.stringify(payload ?? {}), String(answer),
          JSON.stringify(Array.isArray(acceptedAnswers) ? acceptedAnswers : []), imageUrl, now, expiresAt],
      );
      return { ok: true, session: getGameSession(chatId, { includeExpired: true, now }) };
    });
  }

  function setGameSessionMessageId(chatId, messageId) {
    if (!chatId || !messageId) return false;
    database.exec('UPDATE game_sessions SET message_id = ? WHERE chat_id = ?', [String(messageId), chatId]);
    return true;
  }

  function finishGameSession(chatId, messageId = null) {
    if (!chatId) return null;
    return database.transaction(() => {
      const row = database.get('SELECT * FROM game_sessions WHERE chat_id = ?', [chatId]);
      if (!row || (messageId && row.message_id !== messageId)) return null;
      const session = parseGameSession(row);
      database.exec('DELETE FROM game_sessions WHERE chat_id = ?', [chatId]);
      return session;
    });
  }

  function addGameScore(userJid, game, points = 10, now = Date.now()) {
    const value = parseSafeInteger(points);
    if (!userJid || !game || !Number.isSafeInteger(value) || value < 1) {
      throw new TypeError('Skor game tidak valid.');
    }
    database.transaction(() => {
      database.exec(
        `INSERT INTO game_scores (user_jid, game, points, wins, updated_at)
         VALUES (?, ?, ?, 1, ?)
         ON CONFLICT(user_jid, game) DO UPDATE SET
           points = points + excluded.points,
           wins = wins + 1,
           updated_at = excluded.updated_at`,
        [userJid, game, value, now],
      );
    });
    return database.get('SELECT user_jid, game, points, wins, updated_at FROM game_scores WHERE user_jid = ? AND game = ?', [userJid, game]);
  }

  function completeGameWin({ chatId, messageId, userJid, points = 10, reward = 0, now = Date.now() }) {
    const scoreValue = parseSafeInteger(points);
    const rewardValue = parseSafeInteger(reward);
    if (!chatId || !messageId || (userJid && (!Number.isSafeInteger(scoreValue) || scoreValue < 1))
      || !Number.isSafeInteger(rewardValue) || rewardValue < 0) {
      throw new TypeError('Data penyelesaian game tidak valid.');
    }

    return database.transaction(() => {
      const row = database.get('SELECT * FROM game_sessions WHERE chat_id = ?', [chatId]);
      if (!row || row.message_id !== String(messageId)) return { ok: false, reason: 'session_missing' };
      if (Number(row.expires_at) <= now) return { ok: false, reason: 'expired' };

      const session = parseGameSession(row);
      let score = null;
      let credit = { ok: false, balance: null, added: 0, reason: 'no_player' };

      if (userJid) {
        const user = getUser(userJid);
        if (!user) throw new Error('Game winner account not found: ' + userJid);

        database.exec(
          `INSERT INTO game_scores (user_jid, game, points, wins, updated_at)
           VALUES (?, ?, ?, 1, ?)
           ON CONFLICT(user_jid, game) DO UPDATE SET
             points = points + excluded.points,
             wins = wins + 1,
             updated_at = excluded.updated_at`,
          [userJid, session.game, scoreValue, now],
        );
        score = database.get(
          'SELECT user_jid, game, points, wins, updated_at FROM game_scores WHERE user_jid = ? AND game = ?',
          [userJid, session.game],
        );

        const currentBalance = Number(user.coins);
        const income = rewardValue > 0 ? reserveDailyIncome(database, userJid, rewardValue, now, currentBalance)
          : { ok: false, amount: 0, reason: 'amount', remaining: 0 };
        const creditedValue = income.ok ? income.amount : 0;
        const nextBalance = currentBalance + creditedValue;
        if (creditedValue > 0 && Number.isSafeInteger(currentBalance) && currentBalance >= 0
          && Number.isSafeInteger(nextBalance) && nextBalance <= Number.MAX_SAFE_INTEGER) {
          database.exec('UPDATE users SET coins = ?, updated_at = ? WHERE jid = ?', [nextBalance, now, userJid]);
          database.exec(
            `INSERT INTO economy_transactions (user_jid, type, amount, balance_after, reason, created_at)
             VALUES (?, 'credit', ?, ?, ?, ?)`,
            [userJid, creditedValue, nextBalance, 'game:' + session.game + ':win', now],
          );
          credit = { ok: true, balance: nextBalance, added: creditedValue, amount: creditedValue, remaining: income.remaining, capped: income.capped };
        } else {
          credit = {
            ok: false,
            balance: Number.isSafeInteger(currentBalance) && currentBalance >= 0 ? currentBalance : 0,
            added: 0,
            reason: rewardValue > 0 ? (income.reason ?? 'balance_limit') : 'amount',
            remaining: income.remaining ?? 0,
          };
        }
      }

      database.exec('DELETE FROM game_sessions WHERE chat_id = ? AND message_id = ?', [chatId, String(messageId)]);
      return { ok: true, session, score, credit };
    });
  }

  function getWordHistory(chatId) {
    if (!chatId) return [];
    const row = database.get('SELECT used_ids FROM game_words_cache WHERE chat_id=?', [chatId]);
    try {
      const ids = JSON.parse(row?.used_ids ?? '[]');
      return Array.isArray(ids) ? ids.filter(Number.isSafeInteger) : [];
    } catch { return []; }
  }

  function setWordHistory(chatId, ids) {
    if (!chatId || !Array.isArray(ids)) return false;
    database.exec(
      `INSERT INTO game_words_cache(chat_id,used_ids,updated_at) VALUES(?,?,?)
       ON CONFLICT(chat_id) DO UPDATE SET used_ids=excluded.used_ids,updated_at=excluded.updated_at`,
      [chatId, JSON.stringify(ids.filter(Number.isSafeInteger).slice(-150)), Date.now()],
    );
    return true;
  }

  function gameLeaderboard(game = null, limit = 10) {
    const safeLimit = Math.max(1, Math.min(50, Math.floor(Number(limit) || 10)));
    const sql = `SELECT s.user_jid,
        COALESCE(NULLIF(u.push_name, ''), SUBSTR(s.user_jid, 1, INSTR(s.user_jid, '@') - 1)) AS name,
        SUM(s.points) AS points,
        SUM(s.wins) AS wins
      FROM game_scores s
      LEFT JOIN users u ON u.jid = s.user_jid`
      + (game ? ' WHERE s.game = ?' : '')
      + ' GROUP BY s.user_jid ORDER BY points DESC, wins DESC, s.user_jid ASC LIMIT ?';
    return database.all(sql, game ? [game, safeLimit] : [safeLimit]);
  }

  function getGameCache(key, now = Date.now()) {
    if (!key) return null;
    const row = database.get('SELECT value, expires_at FROM game_cache WHERE cache_key = ?', [key]);
    if (!row) return null;
    if (Number(row.expires_at) <= now) {
      database.exec('DELETE FROM game_cache WHERE cache_key = ?', [key]);
      return null;
    }
    try { return JSON.parse(row.value); } catch {
      database.exec('DELETE FROM game_cache WHERE cache_key = ?', [key]);
      return null;
    }
  }

  function setGameCache(key, value, expiresAt = Date.now() + 60 * 60 * 1000) {
    if (!key || !Number.isFinite(Number(expiresAt))) return false;
    database.exec(
      `INSERT INTO game_cache (cache_key, value, expires_at, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(cache_key) DO UPDATE SET
         value = excluded.value, expires_at = excluded.expires_at, updated_at = excluded.updated_at`,
      [key, JSON.stringify(value), Number(expiresAt), Date.now()],
    );
    const overflow = database.all('SELECT cache_key FROM game_cache ORDER BY updated_at DESC LIMIT -1 OFFSET 500');
    for (const row of overflow) database.exec('DELETE FROM game_cache WHERE cache_key = ?', [row.cache_key]);
    return true;
  }

  return Object.freeze({
    users: Object.freeze({ upsert: upsertUser, get: getUser, findByNumber: findUserByNumber, updateWallet, upsertIdentityMapping, getIdentityMapping, getPhoneJidByLid, getLidByPhoneJid }),
    groups: Object.freeze({ upsert: upsertGroup }),
    commands: Object.freeze({ increment: incrementCommand, stats, userStats, userCommandUsage }),
    economy: Object.freeze({
      transactions: logEconomyTransaction,
      transfer: transferEconomy,
      credit: creditEconomy,
      creditOnce: creditEconomyOnce,
      debit: debitEconomy,
      claim: claimEconomy,
      history: economyTransactions,
    }),
    settings: Object.freeze({ get: getSetting, set: setSetting }),
    afkInbox: Object.freeze({ add: addAfkInbox, list: listAfkInbox, clear: clearAfkInbox }),
    games: Object.freeze({
      getSession: getGameSession,
      startSession: startGameSession,
      setSessionMessageId: setGameSessionMessageId,
      finishSession: finishGameSession,
      addScore: addGameScore,
      completeWin: completeGameWin,
      leaderboard: gameLeaderboard,
      getCache: getGameCache,
      setCache: setGameCache,
      getWordHistory,
      setWordHistory,
    }),
  });
}
