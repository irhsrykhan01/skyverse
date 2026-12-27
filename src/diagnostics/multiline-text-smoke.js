import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { parseIncomingMessage } from '../message/parser.js';
import { command as setWelcomeCommand } from '../commands/group/setwelcome.js';
import { createDatabase } from '../database/database.js';
import { createRepositories } from '../database/repositories.js';

const expected = 'Halo\n1. Pertama\n2. Kedua\n\n3. Ketiga';
const incoming = {
  message: {
    extendedTextMessage: {
      text: '.setwelcome ' + expected,
      contextInfo: {
        quotedMessage: {
          extendedTextMessage: { text: 'Kutipan pertama\nKutipan kedua\n\nKutipan keempat' },
        },
      },
    },
  },
};

const parsed = parseIncomingMessage(incoming, '.');
assert.equal(parsed.name, 'setwelcome');
assert.equal(parsed.rawArgs, expected, 'Command parser must preserve every newline and blank line.');
assert.deepEqual(parsed.rawArgs.split('\n'), ['Halo', '1. Pertama', '2. Kedua', '', '3. Ketiga']);
assert.equal(parsed.quotedText, 'Kutipan pertama\nKutipan kedua\n\nKutipan keempat',
  'Quoted multiline text must retain line order and blank lines.');

const root = await mkdtemp(join(tmpdir(), 'skyverse-multiline-smoke-'));
const databasePath = join(root, 'multiline.sqlite');
const logger = { info() {}, debug() {}, warn() {}, error() {} };
let database;
try {
  database = await createDatabase(databasePath, logger);
  const repositories = createRepositories(database);
  const chatId = 'multiline-regression@g.us';
  const replies = [];
  await setWelcomeCommand.execute({
    isGroup: true,
    chatId,
    config: { prefix: '.' },
    parsed,
    repositories,
    reply: async (message) => replies.push(message),
  });

  const stored = repositories.settings.get('group', chatId, 'group.welcome', null);
  assert.ok(stored, 'Welcome template must be persisted.');
  assert.equal(JSON.parse(stored).text, expected, 'Welcome template must survive SQLite round-trip unchanged.');
  assert.equal(JSON.parse(repositories.settings.get('group', chatId, 'group.welcome')).text, expected,
    'A fresh settings read must return the same multiline welcome template.');
  assert.equal(replies.length, 1);
  assert.ok(replies[0].includes(expected), 'Welcome preview must contain the original multiline text.');
  assert.equal(replies[0].split('\n').slice(-5).join('\n'), expected,
    'Welcome preview must preserve the exact line structure.');
} finally {
  if (database) await database.close().catch(() => {});
  await rm(root, { recursive: true, force: true });
}

async function listJavaScriptFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await listJavaScriptFiles(path));
    else if (entry.isFile() && entry.name.endsWith('.js')) files.push(path);
  }
  return files;
}

function inspectStringLiterals(source) {
  const findings = [];
  const literals = source.matchAll(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/gs);
  for (const match of literals) {
    const value = match[0].slice(1, -1);
    if (/\\\\n/.test(value)) {
      findings.push({ kind: 'double-escaped-newline', value: value.slice(0, 100) });
    }
    if (/\\n\//.test(value)) {
      findings.push({ kind: 'escaped-newline-before-slash', value: value.slice(0, 100) });
    }
    if (/(?:^|\s|["'(])\/\s*n(?:\s|["' )]|$)/.test(value)
      && !/(?:https?:\/\/|www\.)/i.test(value)
      && !/(?:^|\s|["'])\/(?:[^\s"']+)/.test(value)) {
      findings.push({ kind: 'slash-n-display-text', value: value.slice(0, 100) });
    }
  }
  return findings;
}
const scanRoots = ['src/commands', 'src/utils', 'src/message', 'src/services'];
const scanFiles = (await Promise.all(scanRoots.map((path) => listJavaScriptFiles(new URL('../../' + path, import.meta.url).pathname))))
  .flat();
const staticFindings = [];
for (const file of scanFiles) {
  if (file.endsWith('/src/utils/text.js')) continue;
  // FFmpeg drawtext uses a literal \\n sequence as its filter-level line-break delimiter.
  if (file.endsWith('/src/services/media/ffmpeg.js')) continue;
  const source = await readFile(file, 'utf8');
  for (const finding of inspectStringLiterals(source)) {
    staticFindings.push({ file: relative(new URL('../../', import.meta.url).pathname, file), ...finding });
  }
}
assert.deepEqual(staticFindings, [],
  'Display strings must not contain verified broken newline escapes; inspect findings before changing valid regex, URLs, or paths.');

console.log('Multiline text smoke passed: parser line preservation, SQLite welcome round-trip, quoted multiline text, preview rendering, and static display-string scan.');
