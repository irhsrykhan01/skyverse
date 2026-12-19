import assert from 'node:assert/strict';
import { detectAssistantIntent, buildAssistantKnowledge, createSkyVerseAssistant, formatAssistantAnswer } from '../assistant/index.js';

const commands = [{ name: 'tiktok' }, { name: 'menu' }, { name: 'sticker' }];
assert.equal(detectAssistantIntent({ text: 'Besok sekolah libur nggak?', commands }), false);
assert.equal(detectAssistantIntent({ text: 'Cara pakai .tiktok gimana?', commands }), true);
assert.equal(detectAssistantIntent({ text: 'Aku bingung cara menggunakan fitur downloader', commands }), true);
assert.equal(detectAssistantIntent({ text: 'ini gimana cara pake nya', commands }), true);
assert.equal(detectAssistantIntent({ text: 'itu bagaimana cara menggunakannya?', commands }), true);
assert.equal(detectAssistantIntent({ text: 'Aku lagi makan bakso nih', commands }), false);
assert.equal(detectAssistantIntent({ text: 'Halo semua, gimana kabar?', commands }), false);
assert.equal(detectAssistantIntent({ text: 'Tolong bantu aku dong', commands, mentionedBot: true }), true);
assert.equal(detectAssistantIntent({ text: '1+1 berapa?', commands, mentionedBot: true }), true);
assert.equal(detectAssistantIntent({ text: '1+1 berapa SkyVerse?', commands }), true);
assert.equal(detectAssistantIntent({ text: 'halo skyverse apa kabar?', commands }), true);
assert.equal(detectAssistantIntent({ text: 'skyverse woii', commands }), true);
assert.equal(detectAssistantIntent({ text: 'apa kabar kamu?', commands, mentionedBot: true }), true);
assert.equal(detectAssistantIntent({ text: 'Apa ibu kota Jepang?', commands, replyToBot: true }), true);
assert.equal(detectAssistantIntent({ text: 'Apa ibu kota Jepang?', commands }), false);
assert.equal(detectAssistantIntent({ text: '.menu', commands }), false);

const registry = {
  all: () => [{
    name: 'menu', aliases: [], description: 'Menu', usage: 'menu',
    examples: [], category: 'general', permission: 'user',
  }],
};
assert.match(buildAssistantKnowledge(registry, '.'), /"name":"menu"/);
const formatted = formatAssistantAnswer('*Cara pakai*\n1. Reply gambar\n2. Ketik *.smeme teks atas | teks bawah*\n\nContoh: *.smeme halo | dunia*');
assert.match(formatted, /\n1\. Reply gambar/);
assert.match(formatted, /\n\nContoh:/);
assert.match(formatted, /\*Cara pakai\*/);
assert.equal(formatAssistantAnswer('Baris satu\nBaris dua'), 'Baris satu\nBaris dua');

const baseConfig = {
  assistantEnabled: true, geminiApiKey: 'test-key', geminiModel: 'test-model',
  prefix: '.', assistantGroupEnabled: true, assistantPrivateEnabled: true,
  assistantExplainErrors: true,
};
const logger = { warn() {} };
const disabled = createSkyVerseAssistant({
  config: { ...baseConfig, geminiApiKey: '' }, logger, registry,
});
assert.equal(disabled.enabled, false);

// A normal assistant answer must not consume the separate command-error allowance.
let requestCount = 0;
let capturedRequest = '';
const fetchImpl = async (_url, options) => {
  requestCount += 1;
  capturedRequest = options.body;
  return {
    ok: true,
    json: async () => ({
      candidates: [{ content: { parts: [{ text: 'Penjelasan singkat.' }] } }],
    }),
  };
};
const assistant = createSkyVerseAssistant({ config: baseConfig, logger, registry, fetchImpl });
const sent = [];
const send = async (message) => { sent.push(message); };
const incomingHandled = await assistant.handleIncoming({
  text: 'Bagaimana cara menggunakan fitur menu SkyVerse?',
  chatId: '6281234567890@s.whatsapp.net',
  senderJid: '6281234567890@s.whatsapp.net',
  send,
});
assert.equal(incomingHandled, true);
assert.match(capturedRequest, /paling banyak satu rekomendasi command/i);
assert.match(capturedRequest, /Jangan pernah menyarankan \.calculator untuk jokes/i);
assert.match(capturedRequest, /jokes.*\.quiz/s);
const errorExplained = await assistant.explainCommandError({
  commandName: 'tiktok',
  safeMessage: 'Provider sedang tidak tersedia.',
  chatId: '6281234567890@s.whatsapp.net',
  senderJid: '6281234567890@s.whatsapp.net',
  send,
});
assert.equal(errorExplained, true);
assert.equal(requestCount, 2, 'error explanation should run immediately after a chat answer');
assert.equal(sent.length, 2);
assert.match(sent[1], /hubungi Owner SkyVerse melalui \*\.owner\*/i, 'Command error explanation must direct users to the configured owner contact command.');
assert.match(sent[1], /sertakan nama command/i, 'Command error explanation must tell users what information to report.');

// Repeated error explanations remain rate-limited within the error lane.
const repeatedError = await assistant.explainCommandError({
  commandName: 'tiktok',
  safeMessage: 'Timeout provider yang berbeda.',
  chatId: '6281234567890@s.whatsapp.net',
  senderJid: '6281234567890@s.whatsapp.net',
  send,
});
assert.equal(repeatedError, false);
assert.equal(requestCount, 2);

// The timeout must include response.json(), not stop as soon as fetch() returns.
let bodySignal = null;
let bodyWasAborted = false;
const slowBodyAssistant = createSkyVerseAssistant({
  config: baseConfig,
  logger,
  registry,
  requestTimeoutMs: 5,
  fetchImpl: async (_url, options) => ({
    ok: true,
    json: async () => new Promise((resolve, reject) => {
      bodySignal = options.signal;
      const bodyTimer = setTimeout(() => resolve({
        candidates: [{ content: { parts: [{ text: 'Respons terlambat.' }] } }],
      }), 40);
      options.signal.addEventListener('abort', () => {
        clearTimeout(bodyTimer);
        bodyWasAborted = true;
        const error = new Error('request aborted while reading response body');
        error.name = 'AbortError';
        reject(error);
      }, { once: true });
    }),
  }),
});
const slowBodyHandled = await slowBodyAssistant.handleIncoming({
  text: 'Bagaimana cara menggunakan fitur menu SkyVerse?',
  chatId: '6281234567891@s.whatsapp.net',
  senderJid: '6281234567891@s.whatsapp.net',
  send,
});
assert.equal(slowBodyHandled, false, 'A Gemini response body that exceeds the timeout must not be delivered.');
assert.ok(bodySignal?.aborted && bodyWasAborted, 'Gemini timeout must abort response-body parsing after fetch resolves.');

// Non-2xx provider responses must fail gracefully and log the HTTP status.
let providerWarning = null;
const rateLimitedAssistant = createSkyVerseAssistant({
  config: baseConfig,
  logger: { warn: (message, details) => { providerWarning = { message, details }; } },
  registry,
  fetchImpl: async () => ({ ok: false, status: 429 }),
});
const rateLimitedHandled = await rateLimitedAssistant.handleIncoming({
  text: 'Bagaimana cara menggunakan fitur menu SkyVerse?',
  chatId: '6281234567892@s.whatsapp.net',
  senderJid: '6281234567892@s.whatsapp.net',
  send,
});
assert.equal(rateLimitedHandled, false);
assert.equal(providerWarning?.details?.status, 429);

console.log('SkyVerse Assistant smoke tests passed.');

