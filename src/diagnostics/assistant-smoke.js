import assert from 'node:assert/strict';
import { executeCommandViaAssistant } from '../assistant/command-executor.js';
import {
  detectAssistantIntent,
  buildAssistantKnowledge,
  createSkyVerseAssistant,
  formatAssistantAnswer,
} from '../assistant/index.js';

const safeCommands = [
  {
    name: 'menu',
    aliases: [],
    description: 'Menampilkan menu command SkyVerse.',
    usage: 'menu',
    examples: [],
    category: 'general',
    permission: 'user',
    access: 'npc',
    minArgs: 0,
    maxArgs: null,
    cooldown: 0,
    enabled: true,
    hidden: false,
  },
  {
    name: 'yt',
    aliases: [],
    description: 'Mengunduh video dari URL publik.',
    usage: 'yt <url>',
    examples: [],
    category: 'downloader',
    permission: 'user',
    access: 'npc',
    minArgs: 0,
    maxArgs: null,
    cooldown: 0,
    enabled: true,
    hidden: false,
  },
  {
    name: 'sticker',
    aliases: [],
    description: 'Membuat stiker dari media yang direply.',
    usage: 'sticker',
    examples: [],
    category: 'sticker-media',
    permission: 'user',
    access: 'npc',
    minArgs: 0,
    maxArgs: null,
    cooldown: 0,
    enabled: true,
    hidden: false,
  },
  {
    name: 'adminreport',
    aliases: [],
    description: 'Command admin-only untuk pengujian allowlist.',
    usage: 'adminreport',
    examples: [],
    category: 'group',
    permission: 'admin',
    access: 'admin',
    minArgs: 0,
    maxArgs: null,
    cooldown: 0,
    enabled: true,
    hidden: false,
  },
  {
    name: 'setwelcome',
    aliases: [],
    description: 'Mengubah template welcome grup.',
    usage: 'setwelcome <teks>',
    examples: [],
    category: 'group',
    permission: 'admin',
    access: 'admin',
    minArgs: 1,
    maxArgs: null,
    cooldown: 0,
    enabled: true,
    hidden: false,
  },
  {
    name: 'transfer',
    aliases: [],
    description: 'Mengirim coin ke pengguna lain.',
    usage: 'transfer <target> <nominal>',
    examples: [],
    category: 'economy',
    permission: 'user',
    access: 'npc',
    minArgs: 2,
    maxArgs: null,
    cooldown: 0,
    enabled: true,
    hidden: false,
  },
  {
    name: 'buy',
    aliases: [],
    description: 'Membeli item dari shop.',
    usage: 'buy <item>',
    examples: [],
    category: 'economy',
    permission: 'user',
    access: 'npc',
    minArgs: 1,
    maxArgs: null,
    cooldown: 0,
    enabled: true,
    hidden: false,
  },
  {
    name: 'upgradeitem',
    aliases: [],
    description: 'Mengubah level item dan menggunakan coin.',
    usage: 'upgradeitem <item>',
    examples: [],
    category: 'economy',
    permission: 'user',
    access: 'npc',
    minArgs: 1,
    maxArgs: null,
    cooldown: 0,
    enabled: true,
    hidden: false,
  },
  {
    name: 'eval',
    aliases: [],
    description: 'Command internal berbahaya untuk pengujian allowlist.',
    usage: 'eval',
    examples: [],
    category: 'owner',
    permission: 'owner',
    access: 'owner',
    minArgs: 0,
    maxArgs: null,
    cooldown: 0,
    enabled: true,
    hidden: false,
  },
];

const commandMap = new Map(safeCommands.map((command) => [command.name, command]));
const registry = {
  all: ({ includeHidden = true } = {}) => safeCommands.filter((command) => includeHidden || !command.hidden),
  resolve: (name) => commandMap.get(String(name).trim().toLowerCase()),
};

const logger = { warn() {} };
const baseConfig = {
  assistantEnabled: true,
  geminiApiKey: 'test-key',
  geminiModel: 'gemini-3.5-flash-lite',
  prefix: '.',
  assistantGroupEnabled: true,
  assistantPrivateEnabled: true,
  assistantExplainErrors: true,
};

function createContext(dispatchCommand, overrides = {}) {
  return {
    registry,
    message: { key: { id: 'original-message-id' } },
    socket: { sendMessage: async () => ({ key: { id: 'sent-message-id' } }) },
    chatId: '120363000000000000@g.us',
    senderJid: '6281234567890@s.whatsapp.net',
    senderPhoneJid: '6281234567890@s.whatsapp.net',
    isGroup: true,
    isOwner: false,
    isAdmin: false,
    prefix: '.',
    messageType: 'text',
    quoted: null,
    getIsAdmin: async () => true,
    dispatchCommand,
    ...overrides,
  };
}

function createCallResponse(name, rawArgs = '', extraParts = []) {
  return {
    candidates: [{
      content: {
        role: 'model',
        parts: [
          { functionCall: { name, args: { rawArgs } } },
          ...extraParts,
        ],
      },
    }],
  };
}

function createTextResponse(text) {
  return { candidates: [{ content: { role: 'model', parts: [{ text }] } }] };
}

function createFetcher(responses, capturedRequests = []) {
  return async (_url, options) => {
    capturedRequests.push(JSON.parse(options.body));
    const next = responses.shift();
    if (next instanceof Error) throw next;
    if (typeof next === 'function') return next(options);
    return {
      ok: next?.ok ?? true,
      status: next?.status ?? 200,
      json: async () => next?.payload ?? next,
    };
  };
}

assert.equal(detectAssistantIntent({ text: 'Besok sekolah libur nggak?', commands: safeCommands }), false);
assert.equal(detectAssistantIntent({ text: 'Cara pakai .yt gimana?', commands: safeCommands }), true);
assert.equal(detectAssistantIntent({ text: 'Download video dari link ini https://example.com/video', commands: safeCommands }), true);
assert.equal(detectAssistantIntent({ text: 'Buat stiker dari gambar ini', commands: safeCommands }), true);
assert.equal(detectAssistantIntent({ text: 'Kompres video ini', commands: safeCommands }), true);
assert.equal(detectAssistantIntent({ text: 'Hitung 125 + 275', commands: safeCommands }), true);
assert.equal(detectAssistantIntent({ text: 'Aku lagi nonton video lucu', commands: safeCommands }), false);
assert.equal(detectAssistantIntent({ text: 'Aku bingung cara menggunakan fitur downloader', commands: safeCommands }), true);
assert.equal(detectAssistantIntent({ text: 'ini gimana cara pakenya', commands: safeCommands }), true);
assert.equal(detectAssistantIntent({ text: 'Aku lagi makan bakso nih', commands: safeCommands }), false);
assert.equal(detectAssistantIntent({ text: 'Tolong bantu aku dong', commands: safeCommands, mentionedBot: true }), true);
assert.equal(detectAssistantIntent({ text: '.menu', commands: safeCommands }), false);

assert.match(buildAssistantKnowledge(registry, '.'), /"name":"menu"/);
const formatted = formatAssistantAnswer('*Cara pakai*\n1. Reply gambar\n2. Ketik *.sticker*\n\nContoh: *.sticker*');
assert.match(formatted, /\n1\. Reply gambar/);
assert.match(formatted, /\n\nContoh:/);
assert.equal(formatAssistantAnswer('Baris satu\nBaris dua'), 'Baris satu\nBaris dua');

const disabled = createSkyVerseAssistant({
  config: { ...baseConfig, geminiApiKey: '' },
  logger,
  registry,
});
assert.equal(disabled.enabled, false);

// Native Function Calling sends only allowlisted safe tools to Gemini.
{
  const requests = [];
  const assistant = createSkyVerseAssistant({
    config: baseConfig,
    logger,
    registry,
    fetchImpl: createFetcher([createTextResponse('Halo!')], requests),
  });
  const sent = [];
  await assistant.handleIncoming({
    text: 'Halo SkyVerse\nAda fitur apa?',
    chatId: '120363000000000000@g.us',
    senderJid: '6281234567890@s.whatsapp.net',
    mentionedBot: true,
    send: async (text) => sent.push(text),
    originalContext: createContext(async () => ({ executed: false })),
  });

  assert.equal(requests.length, 1);
  assert.equal(requests[0].tools.length, 1);
  assert.ok(Array.isArray(requests[0].tools[0].functionDeclarations));
  const declarations = requests[0].tools[0].functionDeclarations;
  assert.ok(declarations.some((tool) => tool.name === 'skyverse_menu'));
  assert.ok(declarations.some((tool) => tool.name === 'skyverse_yt'));
  assert.ok(declarations.some((tool) => tool.name === 'skyverse_sticker'));
  assert.ok(declarations.some((tool) => tool.name === 'skyverse_adminreport'));
  assert.ok(declarations.some((tool) => tool.name === 'skyverse_setwelcome'));
  assert.ok(declarations.some((tool) => tool.name === 'skyverse_transfer'));
  assert.ok(declarations.some((tool) => tool.name === 'skyverse_buy'));
  assert.ok(declarations.some((tool) => tool.name === 'skyverse_upgradeitem'));
  assert.equal(declarations.some((tool) => tool.name === 'skyverse_eval'), false);
  assert.equal(requests[0].toolConfig.functionCallingConfig.mode, 'AUTO');
  assert.match(requests[0].systemInstruction.parts[0].text, /DILARANG mengklaim command sudah dijalankan/i);
  assert.match(requests[0].systemInstruction.parts[0].text, /balas YA atau BATAL/i);
  assert.match(requests[0].contents[0].parts[0].text, /Halo SkyVerse\nAda fitur apa\?/);
  assert.match(requests[0].contents[0].parts[0].text, /Pengirim adalah admin grup: ya/);
  assert.equal(sent.length, 1);
  assert.equal(sent[0], 'Halo!');
}

// Sensitive group settings are proposed first and display the exact multiline arguments.
{
  const requests = [];
  const sent = [];
  const welcomeText = 'Halo anggota baru\n1. Pertama\n2. Kedua\n\n3. Ketiga';
  const assistant = createSkyVerseAssistant({
    config: baseConfig,
    logger,
    registry,
    fetchImpl: createFetcher([createCallResponse('skyverse_setwelcome', welcomeText)], requests),
  });
  let dispatchCount = 0;
  const firstContext = createContext(async () => {
    dispatchCount += 1;
    return { executed: true, status: 'ok' };
  });

  await assistant.handleIncoming({
    text: 'SkyVerse, ubah pesan welcome grup',
    chatId: firstContext.chatId,
    senderJid: firstContext.senderJid,
    mentionedBot: true,
    send: async (text) => sent.push(text),
    originalContext: firstContext,
  });

  assert.equal(dispatchCount, 0);
  assert.equal(requests.length, 1);
  assert.equal(assistant.getStats().pendingConfirmations, 1);
  assert.match(sent[0], /Command: \.setwelcome/);
  assert.ok(sent[0].includes(welcomeText), 'Confirmation must preserve exact newlines and blank lines.');
  assert.match(sent[0], /Balas YA untuk menjalankan atau BATAL untuk membatalkan/i);
}

// A sensitive command with fewer than its declared required arguments is not staged.
{
  const requests = [];
  const sent = [];
  const assistant = createSkyVerseAssistant({
    config: baseConfig,
    logger,
    registry,
    fetchImpl: createFetcher([createCallResponse('skyverse_transfer', '628111111111')], requests),
  });
  let dispatchCount = 0;
  const context = createContext(async () => {
    dispatchCount += 1;
    return { executed: true, status: 'ok' };
  });
  await assistant.handleIncoming({
    text: 'SkyVerse, transfer coin ke 628111111111',
    chatId: context.chatId,
    senderJid: context.senderJid,
    mentionedBot: true,
    send: async (text) => sent.push(text),
    originalContext: context,
  });

  assert.equal(dispatchCount, 0);
  assert.equal(assistant.getStats().pendingConfirmations, 0);
  assert.match(sent[0], /semua argumen yang diperlukan/i);
}

// A different sender in the same group cannot confirm another user's pending action.
{
  const requests = [];
  const sent = [];
  const assistant = createSkyVerseAssistant({
    config: baseConfig,
    logger,
    registry,
    fetchImpl: createFetcher([createCallResponse('skyverse_transfer', '628111111111 5000')], requests),
  });
  let dispatchCount = 0;
  const ownerContext = createContext(async () => {
    dispatchCount += 1;
    return { executed: true, status: 'ok' };
  });
  await assistant.handleIncoming({
    text: 'SkyVerse, transfer 5000 coin ke 628111111111',
    chatId: ownerContext.chatId,
    senderJid: ownerContext.senderJid,
    mentionedBot: true,
    send: async (text) => sent.push(text),
    originalContext: ownerContext,
  });

  const otherSender = '628999999999@s.whatsapp.net';
  await assistant.handleIncoming({
    text: 'YA',
    chatId: ownerContext.chatId,
    senderJid: otherSender,
    send: async (text) => sent.push(text),
    originalContext: createContext(async () => {
      dispatchCount += 1;
      return { executed: true, status: 'ok' };
    }, { senderJid: otherSender, senderPhoneJid: otherSender }),
  });

  assert.equal(dispatchCount, 0);
  assert.equal(assistant.getStats().pendingConfirmations, 1);
  assert.ok(sent[0].includes('628111111111 5000'), 'Confirmation must display the exact transfer target and amount.');
}

// Only the original sender in the original chat can confirm; execution uses the real dispatcher.
{
  const requests = [];
  const sent = [];
  const assistant = createSkyVerseAssistant({
    config: baseConfig,
    logger,
    registry,
    fetchImpl: createFetcher([createCallResponse('skyverse_setwelcome', 'Halo\n1. Pertama\n2. Kedua')], requests),
  });
  let dispatchCount = 0;
  const firstContext = createContext(async () => ({ executed: false }));
  await assistant.handleIncoming({
    text: 'SkyVerse, ubah welcome',
    chatId: firstContext.chatId,
    senderJid: firstContext.senderJid,
    mentionedBot: true,
    send: async (text) => sent.push(text),
    originalContext: firstContext,
  });

  const confirmationContext = createContext(async ({ command, rawArgs, flags, onMessageSent }) => {
    dispatchCount += 1;
    assert.equal(command.name, 'setwelcome');
    assert.equal(rawArgs, 'Halo\n1. Pertama\n2. Kedua');
    assert.deepEqual(flags, { isAssistantDispatch: true, aiDepth: 1 });
    onMessageSent();
    return { executed: true, status: 'ok' };
  });
  await assistant.handleIncoming({
    text: 'YA',
    chatId: confirmationContext.chatId,
    senderJid: confirmationContext.senderJid,
    send: async (text) => sent.push(text),
    originalContext: confirmationContext,
  });

  assert.equal(dispatchCount, 1);
  assert.equal(assistant.getStats().pendingConfirmations, 0);
  assert.equal(requests.length, 1, 'Confirmation must not call Gemini again.');
  assert.equal(sent.length, 1, 'Dispatcher reply prevents a duplicate assistant response.');
}

// BATAL consumes the pending action without touching the dispatcher.
{
  const requests = [];
  const sent = [];
  const assistant = createSkyVerseAssistant({
    config: baseConfig,
    logger,
    registry,
    fetchImpl: createFetcher([createCallResponse('skyverse_buy', 'premium-monthly')], requests),
  });
  let dispatchCount = 0;
  const context = createContext(async () => {
    dispatchCount += 1;
    return { executed: true, status: 'ok' };
  });
  await assistant.handleIncoming({
    text: 'SkyVerse, beli item premium-monthly',
    chatId: context.chatId,
    senderJid: context.senderJid,
    mentionedBot: true,
    send: async (text) => sent.push(text),
    originalContext: context,
  });
  await assistant.handleIncoming({
    text: 'BATAL',
    chatId: context.chatId,
    senderJid: context.senderJid,
    send: async (text) => sent.push(text),
    originalContext: context,
  });
  await assistant.handleIncoming({
    text: 'YA',
    chatId: context.chatId,
    senderJid: context.senderJid,
    send: async (text) => sent.push(text),
    originalContext: context,
  });

  assert.equal(dispatchCount, 0);
  assert.equal(assistant.getStats().pendingConfirmations, 0);
  assert.match(sent[1], /dibatalkan/i);
}

// Pending confirmations expire and are removed automatically.
{
  const requests = [];
  const sent = [];
  const assistant = createSkyVerseAssistant({
    config: baseConfig,
    logger,
    registry,
    pendingConfirmationTtlMs: 5,
    fetchImpl: createFetcher([createCallResponse('skyverse_transfer', '628111111111 5000')], requests),
  });
  let dispatchCount = 0;
  const context = createContext(async () => {
    dispatchCount += 1;
    return { executed: true, status: 'ok' };
  });
  await assistant.handleIncoming({
    text: 'SkyVerse, transfer 5000 coin',
    chatId: context.chatId,
    senderJid: context.senderJid,
    mentionedBot: true,
    send: async (text) => sent.push(text),
    originalContext: context,
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  await assistant.handleIncoming({
    text: 'YA',
    chatId: context.chatId,
    senderJid: context.senderJid,
    send: async (text) => sent.push(text),
    originalContext: context,
  });

  assert.equal(dispatchCount, 0);
  assert.equal(assistant.getStats().pendingConfirmations, 0);
}

// Tool execution gets its own per-user cooldown in addition to the Gemini request cooldown.
{
  const requests = [];
  const assistant = createSkyVerseAssistant({
    config: baseConfig,
    logger,
    registry,
    toolCooldownMs: 15000,
    fetchImpl: createFetcher([createCallResponse('skyverse_menu')], requests),
  });
  const context = createContext(async () => ({ executed: true, status: 'ok' }));
  await assistant.handleIncoming({
    text: 'SkyVerse, tampilkan menu',
    chatId: context.chatId,
    senderJid: context.senderJid,
    mentionedBot: true,
    send: async () => {},
    originalContext: context,
  });
  assert.equal(assistant.getStats().toolCooldownEntries, 1);
}

// If the real dispatcher already sent the menu response, Gemini must not send a second reply.
{
  const requests = [];
  const sent = [];
  const assistant = createSkyVerseAssistant({
    config: baseConfig,
    logger,
    registry,
    fetchImpl: createFetcher([createCallResponse('skyverse_menu')], requests),
  });
  let dispatchCount = 0;
  const context = createContext(async ({ flags, onMessageSent }) => {
    dispatchCount += 1;
    assert.deepEqual(flags, { isAssistantDispatch: true, aiDepth: 1 });
    onMessageSent();
    return { executed: true, status: 'ok' };
  });

  await assistant.handleIncoming({
    text: 'SkyVerse, buka menu',
    chatId: context.chatId,
    senderJid: context.senderJid,
    mentionedBot: true,
    send: async (text) => sent.push(text),
    originalContext: context,
  });

  assert.equal(requests.length, 1);
  assert.equal(dispatchCount, 1);
  assert.equal(sent.length, 0);
}

// A successful silent command gets a functionResponse, then one text-only Gemini follow-up.
{
  const requests = [];
  const sent = [];
  const assistant = createSkyVerseAssistant({
    config: baseConfig,
    logger,
    registry,
    fetchImpl: createFetcher([
      createCallResponse('skyverse_menu'),
      createTextResponse('Menu berhasil diproses.'),
    ], requests),
  });
  const context = createContext(async () => ({
    executed: true,
    status: 'ok',
    messageCountSent: 0,
    summary: 'Menu diproses oleh dispatcher.',
  }));

  await assistant.handleIncoming({
    text: 'SkyVerse, tampilkan menu',
    chatId: context.chatId,
    senderJid: context.senderJid,
    mentionedBot: true,
    send: async (text) => sent.push(text),
    originalContext: context,
  });

  assert.equal(requests.length, 2);
  assert.equal(requests[0].tools.length, 1);
  assert.equal(requests[1].tools, undefined, 'Follow-up must not expose tools again.');
  assert.equal(requests[1].contents.length, 3);
  assert.equal(
    requests[1].contents[2].parts[0].functionResponse.response.executed,
    true,
  );
  assert.equal(sent.length, 1);
  assert.equal(sent[0], 'Menu berhasil diproses.');
}

// Missing downloader URL must ask for the URL without invoking the dispatcher.
{
  const requests = [];
  const sent = [];
  const assistant = createSkyVerseAssistant({
    config: baseConfig,
    logger,
    registry,
    fetchImpl: createFetcher([createCallResponse('skyverse_yt')], requests),
  });
  let dispatchCount = 0;
  const context = createContext(async () => {
    dispatchCount += 1;
    return { executed: true, status: 'ok' };
  });

  await assistant.handleIncoming({
    text: 'SkyVerse, download video ini',
    chatId: context.chatId,
    senderJid: context.senderJid,
    mentionedBot: true,
    send: async (text) => sent.push(text),
    originalContext: context,
  });

  assert.equal(dispatchCount, 0);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /kirim link video/i);
}

// A generic "ok" status without explicit executed=true must not become a success claim.
{
  const requests = [];
  const sent = [];
  const assistant = createSkyVerseAssistant({
    config: baseConfig,
    logger,
    registry,
    fetchImpl: createFetcher([createCallResponse('skyverse_menu')], requests),
  });
  const context = createContext(async () => ({
    status: 'ok',
    messageCountSent: 0,
    summary: 'Dispatcher belum mengonfirmasi eksekusi.',
  }));

  await assistant.handleIncoming({
    text: 'SkyVerse, proses menu ini',
    chatId: context.chatId,
    senderJid: context.senderJid,
    mentionedBot: true,
    send: async (text) => sent.push(text),
    originalContext: context,
  });

  assert.equal(requests.length, 1);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /Dispatcher belum mengonfirmasi eksekusi/i);
  assert.doesNotMatch(sent[0], /berhasil dijalankan/i);
}

// A failed deferred downloader with no dispatcher reply must still report its actual error.
{
  const requests = [];
  const sent = [];
  const assistant = createSkyVerseAssistant({
    config: baseConfig,
    logger,
    registry,
    fetchImpl: createFetcher([
      createCallResponse('skyverse_yt', 'https://youtube.com/watch?v=smoke-test'),
    ], requests),
  });
  const context = createContext(async () => ({
    executed: false,
    status: 'error',
    messageCountSent: 0,
    summary: 'Provider gagal sebelum mengirim pesan.',
  }));

  await assistant.handleIncoming({
    text: 'SkyVerse, download video ini https://youtube.com/watch?v=smoke-test',
    chatId: context.chatId,
    senderJid: context.senderJid,
    mentionedBot: true,
    send: async (text) => sent.push(text),
    originalContext: context,
  });

  assert.equal(requests.length, 1);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /Provider gagal sebelum mengirim pesan/i);
}

// A media command without an attached/replied media object must not execute.
{
  const requests = [];
  const sent = [];
  const assistant = createSkyVerseAssistant({
    config: baseConfig,
    logger,
    registry,
    fetchImpl: createFetcher([createCallResponse('skyverse_sticker')], requests),
  });
  let dispatchCount = 0;
  const context = createContext(async () => {
    dispatchCount += 1;
    return { executed: true, status: 'ok' };
  });

  await assistant.handleIncoming({
    text: 'SkyVerse, buatkan stiker',
    chatId: context.chatId,
    senderJid: context.senderJid,
    mentionedBot: true,
    send: async (text) => sent.push(text),
    originalContext: context,
  });

  assert.equal(dispatchCount, 0);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /Reply atau lampirkan media/i);
}

// A queued sticker/media job must not get an immediate duplicate assistant reply.
{
  const requests = [];
  const sent = [];
  const assistant = createSkyVerseAssistant({
    config: baseConfig,
    logger,
    registry,
    fetchImpl: createFetcher([createCallResponse('skyverse_sticker')], requests),
  });
  const context = createContext(async () => ({
    executed: true,
    status: 'ok',
    messageCountSent: 0,
  }), {
    quoted: { type: 'image', text: '' },
  });

  await assistant.handleIncoming({
    text: 'SkyVerse, buatkan stiker',
    chatId: context.chatId,
    senderJid: context.senderJid,
    mentionedBot: true,
    send: async (text) => sent.push(text),
    originalContext: context,
  });

  assert.equal(requests.length, 1);
  assert.equal(sent.length, 0);
}

// Pseudo-XML tool syntax in model text is not a native functionCall and must never reach WhatsApp.
{
  const requests = [];
  const sent = [];
  const assistant = createSkyVerseAssistant({
    config: baseConfig,
    logger,
    registry,
    fetchImpl: createFetcher([
      createTextResponse('Saya akan menjalankan command. <call:default_api:mandatory_tool categoryNames:[QA]/>'),
    ], requests),
  });
  let dispatchCount = 0;
  const context = createContext(async () => {
    dispatchCount += 1;
    return { executed: true, status: 'ok' };
  });

  await assistant.handleIncoming({
    text: 'SkyVerse, jalankan fitur ini',
    chatId: context.chatId,
    senderJid: context.senderJid,
    mentionedBot: true,
    send: async (text) => sent.push(text),
    originalContext: context,
  });

  assert.equal(dispatchCount, 0);
  assert.equal(sent.length, 1);
  assert.doesNotMatch(sent[0], /<call:/i);
  assert.match(sent[0], /Command tidak dijalankan/i);
}

// Native API failures, including HTTP 429 and invalid JSON, return a safe fallback.
for (const failedResponse of [
  { ok: false, status: 429 },
  { ok: true, status: 200, json: async () => { throw new SyntaxError('invalid JSON'); } },
]) {
  const sent = [];
  const assistant = createSkyVerseAssistant({
    config: baseConfig,
    logger,
    registry,
    fetchImpl: async () => failedResponse,
  });
  const context = createContext(async () => ({ executed: false }));
  await assistant.handleIncoming({
    text: 'SkyVerse, halo',
    chatId: context.chatId,
    senderJid: context.senderJid,
    mentionedBot: true,
    send: async (text) => sent.push(text),
    originalContext: context,
  });
  assert.equal(sent.length, 1);
  assert.match(sent[0], /gangguan sementara/i);
}

// The request timeout remains active through response.json() consumption.
{
  let bodySignal = null;
  let bodyWasAborted = false;
  const assistant = createSkyVerseAssistant({
    config: baseConfig,
    logger,
    registry,
    requestTimeoutMs: 5,
    fetchImpl: async (_url, options) => ({
      ok: true,
      status: 200,
      json: async () => new Promise((resolve, reject) => {
        bodySignal = options.signal;
        const bodyTimer = setTimeout(() => resolve(createTextResponse('Jawaban terlambat.')), 40);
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
  const sent = [];
  const context = createContext(async () => ({ executed: false }));
  await assistant.handleIncoming({
    text: 'SkyVerse, halo',
    chatId: context.chatId,
    senderJid: context.senderJid,
    mentionedBot: true,
    send: async (text) => sent.push(text),
    originalContext: context,
  });
  assert.equal(sent.length, 1);
  assert.match(sent[0], /gangguan sementara/i);
  assert.ok(bodySignal?.aborted && bodyWasAborted);
}

// Command-error explanations keep an independent rate-limit lane and remain truthful.
{
  let requests = 0;
  const assistant = createSkyVerseAssistant({
    config: baseConfig,
    logger,
    registry,
    fetchImpl: async () => {
      requests += 1;
      return { ok: true, status: 200, json: async () => createTextResponse('Provider sedang tidak tersedia.') };
    },
  });
  const sent = [];
  const send = async (text) => sent.push(text);
  const incomingHandled = await assistant.handleIncoming({
    text: 'Bagaimana cara menggunakan menu SkyVerse?',
    chatId: '6281234567890@s.whatsapp.net',
    senderJid: '6281234567890@s.whatsapp.net',
    mentionedBot: true,
    send,
    originalContext: createContext(async () => ({ executed: false }), { isGroup: false }),
  });
  assert.equal(incomingHandled, true);

  const errorExplained = await assistant.explainCommandError({
    commandName: 'yt',
    safeMessage: 'Provider sedang tidak tersedia.',
    chatId: '6281234567890@s.whatsapp.net',
    senderJid: '6281234567890@s.whatsapp.net',
    send,
  });
  assert.equal(errorExplained, true);
  assert.equal(requests, 2);
  assert.match(sent.at(-1), /hubungi Owner SkyVerse melalui \*\.owner\*/i);
  assert.match(sent.at(-1), /sertakan nama command/i);
}


// Stage 5: assistant execution integrity
// A safe tool call reaches the real dispatcher exactly once with the untouched WhatsApp context.
{
  const requests = [];
  const sent = [];
  const assistant = createSkyVerseAssistant({
    config: baseConfig,
    logger,
    registry,
    fetchImpl: createFetcher([createCallResponse('skyverse_menu')], requests),
  });
  const originalContext = createContext(async (dispatch) => {
    assert.equal(dispatch.originalContext, originalContext);
    assert.equal(dispatch.command, commandMap.get('menu'));
    assert.equal(dispatch.commandName, 'menu');
    assert.equal(dispatch.rawArgs, '');
    assert.equal(dispatch.originalContext.senderJid, '6281234567890@s.whatsapp.net');
    assert.equal(dispatch.originalContext.message.key.id, 'original-message-id');
    assert.equal(dispatch.originalContext.isAdmin, false);
    assert.deepEqual(dispatch.flags, { isAssistantDispatch: true, aiDepth: 1 });
    dispatch.onMessageSent();
    return { executed: true, status: 'ok', messageCountSent: 1 };
  });
  await assistant.handleIncoming({
    text: 'SkyVerse, tampilkan menu',
    chatId: originalContext.chatId,
    senderJid: originalContext.senderJid,
    mentionedBot: true,
    send: async (value) => sent.push(value),
    originalContext,
  });
  assert.equal(requests.length, 1, 'A sent dispatcher reply must not trigger a Gemini follow-up.');
  assert.equal(sent.length, 0, 'A sent dispatcher reply must not be duplicated by the assistant.');
}

// Assistant self-calls and forbidden owner/system tools fail closed before dispatch.
for (const forbiddenTool of ['skyverse_assistant', 'skyverse_eval', 'skyverse_system']) {
  const requests = [];
  const sent = [];
  const assistant = createSkyVerseAssistant({
    config: baseConfig,
    logger,
    registry,
    fetchImpl: createFetcher([createCallResponse(forbiddenTool)], requests),
  });
  let dispatchCount = 0;
  const originalContext = createContext(async () => {
    dispatchCount += 1;
    return { executed: true, status: 'ok' };
  });
  await assistant.handleIncoming({
    text: 'SkyVerse, jalankan tool internal',
    chatId: originalContext.chatId,
    senderJid: originalContext.senderJid,
    mentionedBot: true,
    send: async (value) => sent.push(value),
    originalContext,
  });
  assert.equal(dispatchCount, 0, forbiddenTool + ' must never reach the dispatcher.');
  assert.equal(sent.length, 1);
  assert.match(sent[0], /tidak tersedia|tidak diizinkan/i);
}

// A non-admin's confirmed admin action still goes through the original permission gate.
{
  const requests = [];
  const sent = [];
  const assistant = createSkyVerseAssistant({
    config: baseConfig,
    logger,
    registry,
    fetchImpl: createFetcher([createCallResponse('skyverse_adminreport')], requests),
  });
  let permissionChecks = 0;
  let commandExecutions = 0;
  const originalContext = createContext(async ({ command, originalContext: passedContext }) => {
    permissionChecks += 1;
    assert.equal(passedContext, originalContext);
    assert.equal(command, commandMap.get('adminreport'));
    if (!passedContext.isAdmin) {
      return { executed: false, status: 'denied', summary: 'Permission admin diperlukan oleh dispatcher asli.' };
    }
    commandExecutions += 1;
    return { executed: true, status: 'ok' };
  }, { isAdmin: false, getIsAdmin: async () => false });

  await assistant.handleIncoming({
    text: 'SkyVerse, jalankan laporan admin',
    chatId: originalContext.chatId,
    senderJid: originalContext.senderJid,
    mentionedBot: true,
    send: async (value) => sent.push(value),
    originalContext,
  });
  assert.equal(permissionChecks, 0, 'Sensitive admin action must wait for confirmation.');
  assert.equal(assistant.getStats().pendingConfirmations, 1);

  await assistant.handleIncoming({
    text: 'YA',
    chatId: originalContext.chatId,
    senderJid: originalContext.senderJid,
    send: async (value) => sent.push(value),
    originalContext,
  });
  assert.equal(permissionChecks, 1, 'Confirmed action must pass through the original dispatcher.');
  assert.equal(commandExecutions, 0, 'The original non-admin permission check must reject the action.');
  assert.match(sent.at(-1), /Permission admin diperlukan/i);
}

// The executor independently rejects recursive assistant, owner, eval, and system commands.
{
  const context = createContext(async () => {
    assert.fail('Forbidden commands must not invoke dispatchCommand.');
  });
  for (const commandName of ['assistant', 'eval', 'system']) {
    const result = await executeCommandViaAssistant({
      commandName,
      rawArgs: '',
      originalContext: context,
      confirmation: { confirmed: true, chatId: context.chatId, senderKey: context.senderJid, createdAt: Date.now() },
    });
    assert.ok(['blocked', 'denied', 'not_found'].includes(result.status), commandName + ' must fail closed.');
    assert.equal(result.executed, false);
  }
}

// Gemini transport rejection is contained and does not emit an unhandledRejection.
{
  const unhandled = [];
  const listener = (error) => unhandled.push(error);
  process.on('unhandledRejection', listener);
  try {
    const sent = [];
    const assistant = createSkyVerseAssistant({
      config: baseConfig,
      logger,
      registry,
      fetchImpl: async () => { throw new Error('mock Gemini network failure'); },
    });
    const originalContext = createContext(async () => {
      assert.fail('Gemini failure must not dispatch a command.');
    });
    await assistant.handleIncoming({
      text: 'SkyVerse, halo',
      chatId: originalContext.chatId,
      senderJid: originalContext.senderJid,
      mentionedBot: true,
      send: async (value) => sent.push(value),
      originalContext,
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(sent.length, 1);
    assert.match(sent[0], /gangguan sementara/i);
    assert.deepEqual(unhandled, []);
  } finally {
    process.removeListener('unhandledRejection', listener);
  }
}

console.log('SkyVerse Assistant Function Calling smoke tests passed.');
