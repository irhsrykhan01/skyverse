const SUPPORTED_COMBINATIONS = new Map([
  ['1f525+1f603', Object.freeze({
    url: 'https://www.gstatic.com/android/keyboard/emojikitchen/20201001/u1f603/u1f603_u1f525.png',
    left: '🔥',
    right: '😃',
  })],
  ['2615+2648', Object.freeze({
    url: 'https://www.gstatic.com/android/keyboard/emojikitchen/20260128/u2615/u2615_u2648.png',
    left: '☕',
    right: '♈',
  })],
]);

export function splitEmojiPair(input) {
  const text = String(input ?? '').trim();
  if (!text) throw new Error('Gunakan format: .emojimix 🔥+😃');
  const parts = text.includes('+')
    ? text.split('+').map((part) => part.trim())
    : text.split(/\s+/u).filter(Boolean);
  if (parts.length !== 2 || parts.some((part) => !part)) {
    throw new Error('Masukkan tepat dua emoji. Contoh: .emojimix 🔥+😃');
  }
  if (typeof Intl.Segmenter !== 'function') {
    throw new Error('Runtime Node.js tidak mendukung pemisahan emoji Unicode dengan aman.');
  }
  const segmenter = new Intl.Segmenter('id', { granularity: 'grapheme' });
  const graphemes = parts.flatMap((part) =>
    [...segmenter.segment(part)].map((item) => item.segment),
  );
  if (graphemes.length !== 2 || graphemes.some((emoji) => !/\p{Extended_Pictographic}/u.test(emoji))) {
    throw new Error('Masukkan tepat dua emoji. Contoh: .emojimix 🔥+😃');
  }
  return graphemes;
}

function codepointKey(emoji) {
  return Array.from(emoji.normalize('NFC'))
    .filter((character) => character !== '\uFE0F' && character !== '\uFE0E')
    .map((character) => character.codePointAt(0).toString(16))
    .join('-');
}

export function resolveEmojiKitchenUrl(first, second) {
  const a = codepointKey(first);
  const b = codepointKey(second);
  const direct = SUPPORTED_COMBINATIONS.get(a + '+' + b);
  if (direct) return direct.url;
  const reverse = SUPPORTED_COMBINATIONS.get(b + '+' + a);
  if (reverse) return reverse.url;
  throw new Error('Kombinasi emoji belum didukung.');
}

export function isValidEmojiKitchenUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:'
      && url.hostname === 'www.gstatic.com'
      && /^\/android\/keyboard\/emojikitchen\/\d{8}\/u[0-9a-f-]+\/u[0-9a-f-]+_u[0-9a-f-]+\.png$/i.test(url.pathname);
  } catch {
    return false;
  }
}
