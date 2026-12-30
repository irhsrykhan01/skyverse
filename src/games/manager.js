import { createGameQuestion, fetchGameImage } from './providers.js';
import { ECONOMY_CONFIG } from '../economy/config.js';
import { resolveUserDisplay } from '../security/user-display.js';
import { cleanupStage2Timers } from './stage2.js';

export const GAME_LABELS = Object.freeze({
  quiz: 'QUIZ',
  tebakgambar: 'TEBAK GAMBAR',
  tebakpokemon: 'TEBAK POKÉMON',
  tebakbendera: 'TEBAK BENDERA',
  susunkata: 'SUSUN KATA',
  tebakkarakter: 'TEBAK KARAKTER',
});

const GAME_DURATION_MS = ECONOMY_CONFIG.progression.gameDurationMs;
const GAME_POINTS = ECONOMY_CONFIG.progression.gamePoints;
const gameExpiryTimers = new Map();

export function cleanupGameTimers() {
  for (const timer of gameExpiryTimers.values()) clearTimeout(timer);
  const count = gameExpiryTimers.size;
  gameExpiryTimers.clear();
  return count + cleanupStage2Timers();
}

function clearGameTimer(chatId) {
  const timer = gameExpiryTimers.get(chatId);
  if (timer) clearTimeout(timer);
  gameExpiryTimers.delete(chatId);
}

function normalizeAnswer(value) {
  return String(value ?? '').normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function formatQuestion(game, question) {
  return [
    '🎮 *' + GAME_LABELS[game] + '*',
    '',
    question.prompt,
    '',
    '⏳ Waktu: 60 detik',
    'Balas pesan ini dengan jawabanmu.',
  ].join('\n');
}

export async function startGame(ctx, game) {
  if (!Object.hasOwn(GAME_LABELS, game)) {
    await ctx.reply('Mode game tidak dikenal.');
    return;
  }

  const active = ctx.repositories.games.getSession(ctx.chatId);
  if (active) {
    await ctx.reply('Masih ada sesi *' + GAME_LABELS[active.game] + '* yang aktif di chat ini. Selesaikan atau tunggu 60 detik sebelum memulai game baru.');
    return;
  }

  let question;
  let image = null;
  try {
    question = await createGameQuestion(game, ctx.repositories.games, ctx.chatId);
    if (question.imageUrl) image = question.imageBuffer
      ? { buffer: question.imageBuffer, mimetype: question.imageMimetype ?? 'image/jpeg' }
      : await fetchGameImage(question.imageUrl);
  } catch (error) {
    await ctx.reply('Data game sedang tidak tersedia. Coba lagi sebentar lagi.\n\n' + String(error?.message ?? error).slice(0, 160));
    return;
  }

  const now = Date.now();
  const created = ctx.repositories.games.startSession({
    chatId: ctx.chatId,
    game,
    starterJid: ctx.senderJid,
    answer: question.answer,
    acceptedAnswers: question.acceptedAnswers,
    payload: { prompt: question.prompt },
    imageUrl: question.imageUrl,
    expiresAt: now + GAME_DURATION_MS,
    now,
  });
  if (!created.ok) {
    await ctx.reply('Sudah ada game aktif di chat ini. Selesaikan game tersebut terlebih dahulu.');
    return;
  }

  let sent;
  try {
    const caption = formatQuestion(game, question);
    sent = image
      ? await ctx.media.send(image.buffer, 'image', { mimetype: image.mimetype, caption })
      : await ctx.reply(caption);
    if (!sent?.key?.id) throw new Error('Pesan game tidak mendapatkan ID.');
    ctx.repositories.games.setSessionMessageId(ctx.chatId, sent.key.id);
    clearGameTimer(ctx.chatId);
    const timer = setTimeout(async () => {
      gameExpiryTimers.delete(ctx.chatId);
      const expired = ctx.repositories.games.finishSession(ctx.chatId, sent.key.id);
      if (!expired) return;
      try {
        await ctx.socket.sendMessage(ctx.chatId, {
          text: '⏰ Waktu ' + GAME_LABELS[game] + ' habis. Jawaban: *' + expired.answer + '*',
        });
      } catch {}
    }, Math.max(1, now + GAME_DURATION_MS - Date.now()));
    timer.unref?.();
    gameExpiryTimers.set(ctx.chatId, timer);
  } catch (error) {
    clearGameTimer(ctx.chatId);
    ctx.repositories.games.finishSession(ctx.chatId);
    throw error;
  }
}

export function isGameSessionReply(repositories, chatId, stanzaId) {
  if (!chatId || !stanzaId) return false;
  const session = repositories.games.getSession(chatId, { includeExpired: true });
  return Boolean(session?.messageId && session.messageId === stanzaId);
}

export async function handleGameSessionReply({ repositories, economy, socket, chatId, message, senderJid, stanzaId, answer }) {
  const session = repositories.games.getSession(chatId, { includeExpired: true });
  if (!session || !session.messageId || session.messageId !== stanzaId) return false;

  const replyOptions = message?.key?.remoteJid?.endsWith('@newsletter') ? {} : { quoted: message };
  if (session.expiresAt <= Date.now()) {
    clearGameTimer(chatId);
    repositories.games.finishSession(chatId, stanzaId);
    await socket.sendMessage(chatId, {
      text: '⏰ Waktu habis! Jawaban yang benar: *' + session.answer + '*',
    }, replyOptions);
    return true;
  }

  const normalized = normalizeAnswer(answer);
  const accepted = [...new Set([session.answer, ...(session.acceptedAnswers ?? [])].map(normalizeAnswer).filter(Boolean))];
  if (!normalized || !accepted.includes(normalized)) {
    await socket.sendMessage(chatId, {
      text: 'Belum tepat. Coba lagi, waktu permainan masih berjalan.',
    }, replyOptions);
    return true;
  }

  clearGameTimer(chatId);
  const reward = senderJid ? economy.gameReward() : 0;
  const completion = repositories.games.completeWin({
    chatId,
    messageId: stanzaId,
    userJid: senderJid,
    points: GAME_POINTS,
    reward,
  });
  if (!completion.ok) return true;
  const { score, credit } = completion;
  await economy.persist();
  const name = resolveUserDisplay({ jid: senderJid, user: repositories.users?.get?.(senderJid) ?? null, pushName: message?.pushName ?? null }).label;
  await socket.sendMessage(chatId, {
    text: [
      '✅ *JAWABAN BENAR!*',
      'Pemain: ' + name,
      'Jawaban: *' + session.answer + '*',
      '+' + GAME_POINTS + ' poin',
      credit.ok ? '+' + reward + ' 🪙 Coin' : 'Reward Coin tidak dapat ditambahkan karena saldo mencapai batas aman.',
      score ? 'Total poin ' + GAME_LABELS[session.game] + ': ' + score.points : '',
      '',
      'Mulai lagi dengan .' + session.game + '.',
    ].filter(Boolean).join('\n'),
  }, replyOptions);
  return true;
}
