import assert from 'node:assert/strict';
import { startTyping, withTyping, resetTyping, getTypingStats } from '../utils/typing-presence.js';
import { parseIncomingMessage } from '../message/parser.js';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

async function main() {
  const events = [];
  const socket = {
    async sendPresenceUpdate(type, chatId) {
      events.push({ type, chatId });
    },
  };
  const chatId = 'typing-smoke@g.us';
  const options = { heartbeatMs: 10_000, maxDurationMs: 5_000 };

  // Single task sends composing once and paused exactly once on completion.
  await withTyping(socket, chatId, async () => 'done', options);
  await wait(0);
  assert.deepEqual(events.map((event) => event.type), ['composing', 'paused']);

  // A long task receives periodic composing heartbeats until it completes.
  events.length = 0;
  await withTyping(socket, chatId, () => wait(2_150), {
    heartbeatMs: 1_000,
    maxDurationMs: 5_000,
  });
  await wait(0);
  assert.ok(events.filter((event) => event.type === 'composing').length >= 3);
  assert.equal(events.at(-1).type, 'paused');

  // Overlapping tasks share one chat lease; first completion cannot pause it.
  events.length = 0;
  const first = deferred();
  const second = deferred();
  const firstTask = withTyping(socket, chatId, () => first.promise, options);
  const secondTask = withTyping(socket, chatId, () => second.promise, options);
  await wait(0);
  assert.equal(events.filter((event) => event.type === 'composing').length, 1);
  assert.equal(getTypingStats().activeTasks, 2);
  first.resolve();
  await firstTask;
  await wait(0);
  assert.equal(events.some((event) => event.type === 'paused'), false);
  second.resolve();
  await secondTask;
  await wait(0);
  assert.equal(events.filter((event) => event.type === 'paused').length, 1);
  assert.equal(getTypingStats().activeTasks, 0);

  // Nested assistant -> command bridge calls share the same reference count.
  events.length = 0;
  await withTyping(socket, chatId, async () => {
    await withTyping(socket, chatId, async () => wait(5), options);
    assert.equal(getTypingStats().activeTasks, 1);
    assert.equal(events.some((event) => event.type === 'paused'), false);
  }, options);
  await wait(0);
  assert.deepEqual(events.map((event) => event.type), ['composing', 'paused']);
  assert.deepEqual(getTypingStats(), { activeChats: 0, activeTasks: 0 });

  // Task errors propagate unchanged while finally still sends paused.
  events.length = 0;
  const taskError = new Error('expected task failure');
  await assert.rejects(
    withTyping(socket, chatId, async () => { throw taskError; }, options),
    (error) => error === taskError,
  );
  await wait(0);
  assert.deepEqual(events.map((event) => event.type), ['composing', 'paused']);

  // Presence transport failures must never fail the command or leak rejection.
  events.length = 0;
  const originalUnhandled = [];
  const onUnhandled = (reason) => originalUnhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  const brokenSocket = {
    sendPresenceUpdate(type) {
      if (type === 'composing') throw new Error('socket disconnected');
      return Promise.reject(new Error('socket disconnected'));
    },
  };
  const commandResult = await withTyping(brokenSocket, chatId, async () => 'command-ok', options);
  await wait(10);
  process.removeListener('unhandledRejection', onUnhandled);
  assert.equal(commandResult, 'command-ok');
  assert.deepEqual(originalUnhandled, []);

  // Safety cap releases its lease and heartbeat even if the task is still pending.
  events.length = 0;
  const capped = deferred();
  const cappedTask = withTyping(socket, 'typing-cap@g.us', () => capped.promise, {
    heartbeatMs: 10_000,
    maxDurationMs: 1_000,
  });
  await wait(1_100);
  assert.equal(getTypingStats().activeTasks, 0);
  assert.deepEqual(events.map((event) => event.type), ['composing', 'paused']);
  await wait(1_100);
  assert.deepEqual(events.map((event) => event.type), ['composing', 'paused']);
  capped.resolve();
  await cappedTask;
  await wait(0);
  assert.equal(events.filter((event) => event.type === 'paused').length, 1);

  // Ordinary text / silent skip is not eligible for command typing.
  events.length = 0;
  const ordinary = parseIncomingMessage({ message: { conversation: 'halo semua' } }, '.');
  const silentSkip = parseIncomingMessage({ message: { conversation: '   ' } }, '.');
  assert.equal(ordinary, null);
  assert.equal(silentSkip, null);
  assert.deepEqual(events, []);

  resetTyping();
  assert.deepEqual(getTypingStats(), { activeChats: 0, activeTasks: 0 });
  process.stdout.write('Typing presence smoke test passed.\\n');
}

main().catch((error) => {
  resetTyping();
  process.stderr.write(String(error?.stack ?? error) + '\\n');
  process.exitCode = 1;
});
