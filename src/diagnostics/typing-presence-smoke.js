import assert from 'node:assert/strict';
import { startTyping, withTyping, resetTyping, getTypingStats } from '../utils/typing-presence.js';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  const events = [];
  const socket = {
    async sendPresenceUpdate(type, chatId) {
      events.push({ type, chatId });
    },
  };

  const stopFirst = startTyping(socket, 'typing-smoke@g.us', { heartbeatMs: 10_000, maxDurationMs: 1_000 });
  const stopSecond = startTyping(socket, 'typing-smoke@g.us', { heartbeatMs: 10_000, maxDurationMs: 1_000 });
  await wait(0);
  assert.equal(events.filter((event) => event.type === 'composing').length, 1);
  assert.equal(getTypingStats().activeTasks, 2);

  stopFirst();
  await wait(0);
  assert.equal(events.some((event) => event.type === 'paused'), false);
  stopSecond();
  await wait(0);
  assert.equal(events.filter((event) => event.type === 'paused').length, 1);
  assert.equal(getTypingStats().activeTasks, 0);

  events.length = 0;
  await assert.rejects(
    withTyping(socket, 'typing-smoke@g.us', async () => {
      throw new Error('expected task failure');
    }, { heartbeatMs: 10_000, maxDurationMs: 1_000 }),
    /expected task failure/,
  );
  await wait(0);
  assert.deepEqual(events.map((event) => event.type), ['composing', 'paused']);

  events.length = 0;
  startTyping(socket, 'typing-cap@g.us', { heartbeatMs: 10_000, maxDurationMs: 25 });
  await wait(1_050);
  assert.equal(getTypingStats().activeTasks, 0);
  assert.deepEqual(events.map((event) => event.type), ['composing', 'paused']);

  resetTyping();
  assert.equal(getTypingStats().activeChats, 0);
  process.stdout.write('Typing presence smoke test passed.\n');
}

main().catch((error) => {
  resetTyping();
  process.stderr.write(String(error?.stack ?? error) + '\n');
  process.exitCode = 1;
});
