import { generateGeminiText } from '../../assistant/gemini-text.js';
import { exploreProviders, friendlyExploreError, trimWhatsApp } from '../../services/explore-providers.js';

const CACHE_TTL = 12 * 60 * 60 * 1000;
const LOCAL_DICTIONARY = Object.freeze({
  abadi: 'kekal; tidak berkesudahan.',
  air: 'cairan jernih tidak berwarna, tidak berasa, dan tidak berbau yang diperlukan dalam kehidupan.',
  bahasa: 'sistem lambang bunyi yang digunakan oleh anggota masyarakat untuk bekerja sama, berinteraksi, dan mengidentifikasi diri.',
  buku: 'lembar kertas yang berjilid, berisi tulisan atau kosong.',
  cahaya: 'sinar atau terang yang memungkinkan mata menangkap bayangan benda di sekitarnya.',
  demokrasi: 'bentuk atau sistem pemerintahan yang seluruh rakyatnya turut serta memerintah melalui wakil yang dipilih.',
  ekosistem: 'tatanan kesatuan antara unsur lingkungan hidup yang saling memengaruhi.',
  literasi: 'kemampuan individu dalam membaca, menulis, mengolah informasi, dan memahami konteks.',
  teknologi: 'metode ilmiah untuk mencapai tujuan praktis atau keseluruhan sarana untuk menyediakan barang yang diperlukan bagi kelangsungan hidup manusia.',
});

export function normalizeKBBIWord(value) {
  const word = String(value ?? '').trim().toLocaleLowerCase('id-ID').replace(/\s+/g, ' ');
  if (!word || word.length > 60 || !/^[\p{L}][\p{L}\s'-]*$/u.test(word)) {
    throw new Error('Masukkan satu kata bahasa Indonesia. Contoh: .kbbi literasi');
  }
  return word;
}

export function formatKBBIResult(word, definition, source, stale = false) {
  return trimWhatsApp([
    '*SkyVerse — Kamus Bahasa Indonesia*',
    'Kata: *' + word + '*',
    'Makna: ' + definition,
    '',
    '_Sumber: ' + source + (stale ? ' · cache terakhir' : '') + '_',
  ].join('\n'), 1200);
}

export async function lookupKBBI(word, { config = {}, gemini = generateGeminiText } = {}) {
  const local = LOCAL_DICTIONARY[word];
  if (local) return { definition: local, source: 'Kamus ringkas lokal SkyVerse' };
  if (!config?.geminiApiKey || typeof gemini !== 'function') {
    throw new Error('Kata belum ada di kamus lokal dan Gemini tidak dikonfigurasi. Coba kata lain atau aktifkan Gemini melalui konfigurasi bot.');
  }
  const answer = await gemini({
    config,
    prompt: 'Jelaskan makna kata bahasa Indonesia "' + word + '" secara ringkas. Utamakan makna baku. Jika tidak yakin atau kata tidak dikenal, jawab persis: TIDAK_DIketahui. Jangan membuat contoh atau asal-usul kata yang tidak dapat dipastikan.',
  });
  const definition = String(answer ?? '').trim();
  if (!definition || /TIDAK_DIketahui/i.test(definition)) throw new Error('Makna kata tidak berhasil diverifikasi. Coba kata lain.');
  return { definition: definition.slice(0, 700), source: 'Gemini AI (bukan kutipan resmi KBBI)' };
}

export const command = {
  name: 'kbbi',
  description: 'Mencari makna kata dari kamus lokal atau bantuan Gemini.',
  category: 'explore',
  usage: 'kbbi <kata>',
  examples: ['kbbi literasi', 'kbbi ekosistem'],
  permission: 'user',
  minArgs: 1,
  maxArgs: null,
  cooldown: 5000,
  async execute(ctx) {
    const word = normalizeKBBIWord(ctx.parsed.rawArgs);
    let result;
    try {
      result = await exploreProviders.cached('kbbi:' + word, CACHE_TTL, () => lookupKBBI(word, { config: ctx.config }));
    } catch (error) {
      if (error?.message && !error?.code && !error?.status) throw error;
      throw new Error(friendlyExploreError(error));
    }
    await ctx.reply(formatKBBIResult(word, result.value.definition, result.value.source, result.stale));
  },
};
