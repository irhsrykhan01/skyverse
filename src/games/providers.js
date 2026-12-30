import { createProviderHttpClient } from '../services/providers/http.js';
import WORD_BANK from './word-bank.json' with { type: 'json' };
import { ECONOMY_GAME_RULES } from '../economy/gameRules.js';

const gameHttp = createProviderHttpClient({
  timeoutMs: ECONOMY_GAME_RULES.games.providerTimeoutMs,
  retries: ECONOMY_GAME_RULES.games.providerRetries,
  failureThreshold: 5,
  cooldownMs: 15_000,
});

const DAY = 24 * 60 * 60 * 1000;
const IMAGE_HOSTS = ['cademedia.com', 'images.dog.ceo', 'raw.githubusercontent.com', 'rickandmortyapi.com', 'flagcdn.com'];

const LOCAL_QUIZ = [
  { question: 'Planet terbesar di tata surya adalah?', correct_answer: 'Jupiter', incorrect_answers: ['Mars', 'Bumi', 'Venus'] },
  { question: 'Berapa jumlah sisi pada segitiga?', correct_answer: '3', incorrect_answers: ['2', '4', '5'] },
  { question: 'Ibu kota Jepang adalah?', correct_answer: 'Tokyo', incorrect_answers: ['Osaka', 'Kyoto', 'Nagoya'] },
  { question: 'Bahasa pemrograman yang berjalan di browser web adalah?', correct_answer: 'JavaScript', incorrect_answers: ['SQL', 'Bash', 'C'] },
  { question: 'Satu byte terdiri dari berapa bit?', correct_answer: '8', incorrect_answers: ['4', '16', '32'] },
  { question: 'Hewan mamalia terbesar di dunia adalah?', correct_answer: 'Paus biru', incorrect_answers: ['Gajah Afrika', 'Jerapah', 'Hiu putih'] },
  { question: 'Benua terbesar berdasarkan luas wilayah adalah?', correct_answer: 'Asia', incorrect_answers: ['Afrika', 'Eropa', 'Amerika Selatan'] },
  { question: 'Simbol kimia untuk air adalah?', correct_answer: 'H2O', incorrect_answers: ['CO2', 'O2', 'NaCl'] },
  { question: 'Berapa hasil dari 12 × 8?', correct_answer: '96', incorrect_answers: ['86', '108', '92'] },
  { question: 'Warna primer pada model RGB adalah?', correct_answer: 'Merah, hijau, biru', incorrect_answers: ['Merah, kuning, biru', 'Hitam, putih, abu-abu', 'Cyan, magenta, kuning'] },
];

const LOCAL_COUNTRIES = [
  { name: 'Indonesia', alpha2Code: 'ID', alpha3Code: 'IDN' },
  { name: 'Malaysia', alpha2Code: 'MY', alpha3Code: 'MYS' },
  { name: 'Singapore', alpha2Code: 'SG', alpha3Code: 'SGP' },
  { name: 'Japan', alpha2Code: 'JP', alpha3Code: 'JPN' },
  { name: 'South Korea', alpha2Code: 'KR', alpha3Code: 'KOR' },
  { name: 'China', alpha2Code: 'CN', alpha3Code: 'CHN' },
  { name: 'United States', alpha2Code: 'US', alpha3Code: 'USA' },
  { name: 'United Kingdom', alpha2Code: 'GB', alpha3Code: 'GBR' },
  { name: 'France', alpha2Code: 'FR', alpha3Code: 'FRA' },
  { name: 'Germany', alpha2Code: 'DE', alpha3Code: 'DEU' },
  { name: 'Brazil', alpha2Code: 'BR', alpha3Code: 'BRA' },
  { name: 'Canada', alpha2Code: 'CA', alpha3Code: 'CAN' },
  { name: 'Australia', alpha2Code: 'AU', alpha3Code: 'AUS' },
  { name: 'India', alpha2Code: 'IN', alpha3Code: 'IND' },
  { name: 'Egypt', alpha2Code: 'EG', alpha3Code: 'EGY' },
  { name: 'Italy', alpha2Code: 'IT', alpha3Code: 'ITA' },
  { name: 'Mexico', alpha2Code: 'MX', alpha3Code: 'MEX' },
  { name: 'Thailand', alpha2Code: 'TH', alpha3Code: 'THA' },
  { name: 'Philippines', alpha2Code: 'PH', alpha3Code: 'PHL' },
  { name: 'Vietnam', alpha2Code: 'VN', alpha3Code: 'VNM' },
];

function randomInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function pick(items) {
  return items[randomInt(0, items.length - 1)];
}

function shuffle(items) {
  const result = [...items];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const target = randomInt(0, index);
    [result[index], result[target]] = [result[target], result[index]];
  }
  return result;
}

function decodeText(value) {
  let text = String(value ?? '');
  try { text = decodeURIComponent(text.replace(/\+/g, '%20')); } catch {}
  return text
    .replace(/&quot;/gi, '"')
    .replace(/&#039;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([\da-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)));
}

export async function readBoundedResponseBody(response, maxBytes) {
  const limit = Math.max(1, Math.floor(Number(maxBytes) || 0));
  if (!limit) throw new TypeError('Batas ukuran respons game tidak valid.');
  const declaredLength = Number(response?.headers?.get?.('content-length') ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > limit) {
    await response.body?.cancel?.().catch?.(() => {});
    throw new Error('Respons game API melewati batas ukuran yang diizinkan.');
  }

  if (!response?.body?.getReader) {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > limit) throw new Error('Respons game API melewati batas ukuran yang diizinkan.');
    return buffer;
  }

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => {});
        throw new Error('Respons game API melewati batas ukuran yang diizinkan.');
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

function assertAllowedUrl(value, allowedHosts) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || !allowedHosts.some((host) => url.hostname === host || url.hostname.endsWith('.' + host))) {
    throw new Error('Host sumber media game tidak diizinkan.');
  }
  return url;
}

async function requestJson(value, allowedHosts) {
  const url = assertAllowedUrl(value, allowedHosts);
  return gameHttp.requestJson('game-api:' + url.hostname, url, {
    timeoutMs: ECONOMY_GAME_RULES.games.providerTimeoutMs,
    retries: ECONOMY_GAME_RULES.games.providerRetries,
    maxBytes: 3 * 1024 * 1024,
    headers: { accept: 'application/json', 'user-agent': 'SkyVerse-Game/1.0' },
  });
}

async function cacheOrLoad(repository, key, ttl, loader) {
  const cached = repository.getCache(key);
  if (cached !== null && cached !== undefined) return cached;
  const value = await loader();
  repository.setCache(key, value, Date.now() + ttl);
  return value;
}

async function loadTriviaPool(repository) {
  const cached = repository.getCache('quiz:trivia-pool');
  if (Array.isArray(cached) && cached.length) return cached;
  const response = await requestJson(
    'https://opentdb.com/api.php?amount=10&type=multiple&encode=url3986',
    ['opentdb.com'],
  );
  if (response.response_code !== 0 || !Array.isArray(response.results) || !response.results.length) {
    throw new Error('Open Trivia DB belum menyediakan soal saat ini.');
  }
  repository.setCache('quiz:trivia-pool', response.results, Date.now() + 30 * 60 * 1000);
  return response.results;
}

let triviaPool = [];
let triviaPoolLoading = null;

async function createQuizQuestion(repository) {
  if (!triviaPool.length) {
    if (!triviaPoolLoading) {
      triviaPoolLoading = (async () => {
        try {
          triviaPool = await loadTriviaPool(repository);
        } catch {
          triviaPool = [...LOCAL_QUIZ];
          repository.setCache('quiz:trivia-pool', triviaPool, Date.now() + 5 * 60 * 1000);
        }
      })().finally(() => { triviaPoolLoading = null; });
    }
    await triviaPoolLoading;
  }

  let raw = triviaPool.shift();
  if (!raw) {
    const local = pick(LOCAL_QUIZ);
    raw = {
      question: local.question,
      correct_answer: local.correct_answer,
      incorrect_answers: local.incorrect_answers,
    };
  } else {
    repository.setCache('quiz:trivia-pool', triviaPool, Date.now() + 30 * 60 * 1000);
  }

  const question = decodeText(raw.question);
  const correct = decodeText(raw.correct_answer);
  const options = shuffle([correct, ...(raw.incorrect_answers ?? []).map(decodeText)]);
  const correctIndex = options.findIndex((value) => normalizeForComparison(value) === normalizeForComparison(correct));
  const prompt = ['🧠 ' + question, '', ...options.map((value, index) => (index + 1) + '. ' + value)].join('\n');
  return {
    prompt,
    answer: correct,
    acceptedAnswers: [String(correctIndex + 1), correct],
    imageUrl: null,
  };
}

function normalizeForComparison(value) {
  return String(value ?? '').normalize('NFKD').replace(/\p{Diacritic}/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ').trim();
}

async function createTebakGambarQuestion(repository, chatId) {
  const historyKey = 'siputzx:tebakgambar:used:' + String(chatId ?? 'global');
  const previous = repository.getCache(historyKey);
  const used = new Set(Array.isArray(previous) ? previous.map(Number).filter(Number.isFinite) : []);
  let lastError = null;

  for (let attempt = 0; attempt < ECONOMY_GAME_RULES.games.imageRetryCount; attempt += 1) {
    try {
      const data = await requestJson('https://api.siputzx.my.id/api/games/tebakgambar', ['api.siputzx.my.id']);
      const item = data?.data;
      const index = Number(item?.index);
      const imageUrl = String(item?.img ?? '').trim();
      const answer = String(item?.jawaban ?? '').trim();
      const description = String(item?.deskripsi ?? '').trim();
      if (data?.status !== true || !Number.isSafeInteger(index) || !imageUrl || !answer) {
        throw new Error('Format soal Tebak Gambar dari provider tidak valid.');
      }
      if (used.has(index)) {
        lastError = new Error('Provider mengirim soal Tebak Gambar yang baru saja dipakai.');
        continue;
      }
      const parsed = assertAllowedUrl(imageUrl, IMAGE_HOSTS);
      const image = await fetchGameImage(parsed.href);
      used.add(index);
      repository.setCache(historyKey, [...used].slice(-ECONOMY_GAME_RULES.games.imageQuestionHistorySize),
        Date.now() + 30 * DAY);
      return {
        prompt: description || 'Tebak gambar berikut.',
        answer,
        acceptedAnswers: [answer],
        imageUrl: parsed.href,
        imageBuffer: image.buffer,
        imageMimetype: image.mimetype,
      };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error('Soal Tebak Gambar sedang tidak tersedia.');
}

async function createPokemonQuestion(repository) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const id = randomInt(1, 1025);
    try {
      const pokemon = await cacheOrLoad(repository, 'pokemon:' + id, 30 * DAY, () =>
        requestJson('https://pokeapi.co/api/v2/pokemon/' + id, ['pokeapi.co']));
      const imageUrl = pokemon.sprites?.other?.['official-artwork']?.front_default
        ?? pokemon.sprites?.front_default;
      if (!imageUrl) throw new Error('Artwork Pokémon tidak tersedia.');
      const name = String(pokemon.name ?? '').replace(/-/g, ' ');
      return {
        prompt: 'Siapakah Pokémon yang terlihat pada gambar ini?',
        answer: name,
        acceptedAnswers: [name, pokemon.name],
        imageUrl,
      };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error('Data Pokémon sedang tidak tersedia.');
}

async function createFlagQuestion(repository) {
  let countries;
  try {
    countries = await cacheOrLoad(repository, 'countries:all', 7 * DAY, async () => {
      const data = await requestJson(
        'https://countries.dev/countries?fields=name,alpha2Code,alpha3Code',
        ['countries.dev'],
      );
      const list = Array.isArray(data) ? data : data?.countries;
      if (!Array.isArray(list) || !list.length) throw new Error('Daftar negara tidak valid.');
      const valid = list.filter((item) => item?.name && /^[A-Za-z]{2}$/.test(String(item.alpha2Code ?? '')));
      if (!valid.length) throw new Error('Data negara tidak memiliki kode ISO yang valid.');
      return valid;
    });
  } catch {
    countries = LOCAL_COUNTRIES;
  }
  const country = pick(countries);
  const code = String(country.alpha2Code).toLowerCase();
  return {
    prompt: 'Bendera negara manakah ini?',
    answer: String(country.name),
    acceptedAnswers: [country.name, country.alpha2Code, country.alpha3Code].filter(Boolean),
    imageUrl: 'https://flagcdn.com/w320/' + code + '.png',
  };
}

async function createCharacterQuestion(repository) {
  const firstPage = await cacheOrLoad(repository, 'rickmorty:page:1', DAY, () =>
    requestJson('https://rickandmortyapi.com/api/character?page=1', ['rickandmortyapi.com']));
  const count = Math.max(1, Number(firstPage.info?.count) || 826);
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const id = randomInt(1, count);
    try {
      const character = await cacheOrLoad(repository, 'rickmorty:character:' + id, 7 * DAY, () =>
        requestJson('https://rickandmortyapi.com/api/character/' + id, ['rickandmortyapi.com']));
      if (!character.name || !character.image) throw new Error('Data karakter tidak lengkap.');
      return {
        prompt: 'Siapakah nama karakter dari serial Rick and Morty ini?',
        answer: character.name,
        acceptedAnswers: [character.name],
        imageUrl: character.image,
      };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error('Data karakter sedang tidak tersedia.');
}

function createWordQuestion(repository, chatId) {
  const bank = WORD_BANK.filter((entry) => /^[a-z]{4,9}$/.test(entry.word)
    && entry.category && entry.hint);
  const previous = repository.getWordHistory?.(chatId) ?? [];
  const used = new Set(previous);
  let candidates = bank.filter((entry) => !used.has(entry.id));
  if (!candidates.length) {
    used.clear();
    candidates = [...bank];
  }
  const entry = pick(candidates);
  repository.setWordHistory?.(chatId, [...used, entry.id].slice(-ECONOMY_GAME_RULES.games.wordHistorySize));

  const letters = [...entry.word];
  let scrambled = entry.word;
  for (let attempt = 0; attempt < 20 && scrambled === entry.word; attempt += 1) {
    scrambled = shuffle(letters).join('');
  }
  if (scrambled === entry.word) {
    const different = letters.findIndex((letter) => letter !== letters[0]);
    if (different > 0) [letters[0], letters[different]] = [letters[different], letters[0]];
    scrambled = letters.join('');
  }
  return {
    prompt: ['🔤 Susun huruf berikut menjadi kata yang benar:', '', scrambled.toUpperCase(),
      '', 'Kategori: ' + entry.category, 'Petunjuk: ' + entry.hint].join('\\n'),
    answer: entry.word,
    acceptedAnswers: [entry.word],
    imageUrl: null,
  };
}

export async function createGameQuestion(game, repository, chatId = null) {
  switch (game) {
    case 'quiz': return createQuizQuestion(repository);
    case 'tebakgambar': return createTebakGambarQuestion(repository, chatId);
    case 'tebakpokemon': return createPokemonQuestion(repository);
    case 'tebakbendera': return createFlagQuestion(repository);
    case 'susunkata': return createWordQuestion(repository, chatId);
    case 'tebakkarakter': return createCharacterQuestion(repository);
    default: throw new Error('Mode game tidak dikenal.');
  }
}

export async function fetchGameImage(value) {
  const url = assertAllowedUrl(value, IMAGE_HOSTS);
  const result = await gameHttp.requestBuffer('game-image:' + url.hostname, url, {
    timeoutMs: ECONOMY_GAME_RULES.games.providerTimeoutMs,
    retries: ECONOMY_GAME_RULES.games.providerRetries,
    maxBytes: 5 * 1024 * 1024,
    expectedContentType: 'image/',
    headers: { accept: 'image/*', 'user-agent': 'SkyVerse-Game/1.0' },
  });
  if (!result.data?.length) throw new Error('Gambar game kosong.');
  return { buffer: result.data, mimetype: result.contentType.split(';')[0].trim().toLowerCase() };
}
