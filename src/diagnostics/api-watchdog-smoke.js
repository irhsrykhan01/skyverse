import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApiWatchdog } from '../services/api-watchdog.js';
import { createProviderHttpClient, monitoredFetch, setProviderHttpObserver } from '../services/providers/http.js';
import { createCommandRegistry } from '../commands/registry.js';
import { formatApiErrors, formatApiWatchdogStatus } from '../commands/owner/api.js';

const directory = await mkdtemp(join(tmpdir(), 'skyverse-api-watchdog-'));
const statePath = join(directory, 'api-watchdog.json');
const secrets = [
  'BODY_SECRET_SHOULD_NEVER_BE_STORED',
  'HEADER_SECRET_SHOULD_NEVER_BE_STORED',
  'URL_SECRET_SHOULD_NEVER_BE_STORED',
];
const sent = [];
const ownerJid = '628123456789@s.whatsapp.net';
const logger = { warn() {}, info() {}, error() {} };
let watchdog;
let restored;
try {
  watchdog = createApiWatchdog({
    config: { ownerNumber: '628123456789' },
    logger,
    filePath: statePath,
  });
  await watchdog.initialize();
  watchdog.attachSocket({
    async sendMessage(jid, payload) {
      sent.push({ jid, payload });
      return { key: { id: 'mock-message' } };
    },
  });
  setProviderHttpObserver({
    onFailure: (event) => watchdog.recordFailure(event),
    onSuccess: (event) => watchdog.recordSuccess(event),
  });

  let shouldFail = true;
  const client = createProviderHttpClient({
    fetchImpl: async () => shouldFail
      ? new Response('{"error":"' + secrets[0] + '"}', {
        status: 503,
        headers: { 'content-type': 'application/json' },
      })
      : new Response('{"ok":true}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    retries: 0,
    failureThreshold: 1,
    cooldownMs: 30_000,
  });

  await assert.rejects(
    client.requestJson('fixture-provider', 'https://fixture.invalid/?key=' + secrets[2], {
      headers: { authorization: 'Bearer ' + secrets[1], 'X-Api-Key': secrets[1] },
    }),
    (error) => error.code === 'HTTP_ERROR' && error.status === 503
      && !String(error.message).includes(secrets[0]),
  );
  await watchdog.flush();

  const failedSnapshot = watchdog.getSnapshot();
  assert.equal(failedSnapshot.activeFailures.length, 1);
  assert.equal(failedSnapshot.activeFailures[0].provider, 'fixture-provider');
  assert.equal(failedSnapshot.activeFailures[0].code, 'HTTP_ERROR');
  assert.equal(failedSnapshot.activeFailures[0].status, 503);
  assert.equal(client.getStatus()[0].state, 'open');
  assert.equal(sent.length, 1, 'A new provider failure must generate one owner notification.');
  assert.equal(sent[0].jid, ownerJid, 'The alert must be sent to the configured owner PM only.');
  assert.match(sent[0].payload.text, /SKYVERSE API WATCHDOG/);
  assert.doesNotMatch(sent[0].payload.text, /BODY_SECRET|HEADER_SECRET|URL_SECRET|authorization|api.?key|https?:\/\//i);
  assert.doesNotMatch(JSON.stringify(failedSnapshot), /BODY_SECRET|HEADER_SECRET|URL_SECRET/);

  await client.requestJson('fixture-provider', 'https://fixture.invalid/').catch((error) => {
    assert.equal(error.code, 'CIRCUIT_OPEN');
  });
  await watchdog.flush();
  assert.equal(sent.length, 1, 'Calls rejected by an open circuit must not spam the owner.');

  assert.equal(client.resetProvider('fixture-provider'), true);
  shouldFail = false;
  const recovered = await client.requestJson('fixture-provider', 'https://fixture.invalid/');
  assert.deepEqual(recovered, { ok: true });
  await watchdog.flush();
  const recoveredSnapshot = watchdog.getSnapshot();
  assert.equal(recoveredSnapshot.activeFailures.length, 0);
  assert.equal(recoveredSnapshot.history.at(-1).type, 'recovery');
  assert.equal(sent.length, 2, 'A recovery transition must notify the owner once.');
  assert.ok(sent.every((item) => item.jid === ownerJid));

  const apiFile = await readFile(statePath, 'utf8');
  assert.doesNotMatch(apiFile, /BODY_SECRET|HEADER_SECRET|URL_SECRET/);
  assert.doesNotMatch(apiFile, /authorization|X-Api-Key|Bearer /i);

  const directFailure = await monitoredFetch(
    'fixture-direct-api',
    async () => new Response('upstream failed', { status: 502 }),
    'https://fixture.invalid/direct?token=' + secrets[2],
    { headers: { authorization: 'Bearer ' + secrets[1] } },
  );
  assert.equal(directFailure.status, 502);
  await watchdog.flush();
  assert.ok(watchdog.getSnapshot().activeFailures.some((entry) => entry.provider === 'fixture-direct-api'));
  assert.equal(sent.length, 3, 'Direct fetch HTTP failures must notify the owner PM.');
  assert.equal(sent[2].jid, ownerJid);
  assert.doesNotMatch(sent[2].payload.text, /BODY_SECRET|HEADER_SECRET|URL_SECRET|authorization|https?:\/\//i);

  const directRecovery = await monitoredFetch(
    'fixture-direct-api',
    async () => new Response('ok', { status: 200 }),
    'https://fixture.invalid/direct',
  );
  assert.equal(directRecovery.status, 200);
  await watchdog.flush();
  assert.ok(!watchdog.getSnapshot().activeFailures.some((entry) => entry.provider === 'fixture-direct-api'));
  assert.equal(sent.length, 4, 'Direct fetch recovery must notify the owner PM once.');
  assert.equal(watchdog.getSnapshot().history.at(-1).type, 'recovery');
  await watchdog.recordRuntimeError({
    source: 'media-job',
    command: 'saudio',
    code: 'FFMPEG_ERROR',
    summary: 'ffmpeg failed api_key=' + secrets[1] + ' Bearer ' + secrets[1] + ' https://private.example.test/path?token=' + secrets[2],
  });
  await watchdog.flush();
  assert.equal(sent.length, 5, 'A runtime media error must immediately notify the owner.');
  assert.equal(sent[4].jid, ownerJid);
  assert.match(sent[4].payload.text, /SKYVERSE BOT ERROR/);
  assert.match(sent[4].payload.text, /Command: \.saudio/);
  assert.doesNotMatch(sent[4].payload.text, /BODY_SECRET|HEADER_SECRET|URL_SECRET|private\.example|api_key=|Bearer HEADER_SECRET/i);
  await watchdog.recordRuntimeError({
    source: 'media-job',
    command: 'saudio',
    code: 'FFMPEG_ERROR',
    summary: 'ffmpeg failed api_key=' + secrets[1] + ' Bearer ' + secrets[1] + ' https://private.example.test/path?token=' + secrets[2],
  });
  await watchdog.flush();
  assert.equal(sent.length, 5, 'Repeated identical runtime errors must be deduplicated.');
  assert.equal(watchdog.getRuntimeErrors()[0].count, 2);

  const persistedAfterDirectApi = JSON.parse(await readFile(statePath, 'utf8'));
  assert.equal(persistedAfterDirectApi.history.length, 4);
  assert.doesNotMatch(JSON.stringify(persistedAfterDirectApi), /BODY_SECRET|HEADER_SECRET|URL_SECRET|private\.example|api_key=|Bearer HEADER_SECRET/i);
  assert.equal(persistedAfterDirectApi.runtimeErrors.length, 1);

  restored = createApiWatchdog({
    config: { ownerNumber: '628123456789' },
    logger,
    filePath: statePath,
  });
  await restored.initialize();
  assert.equal(restored.getSnapshot().history.length, 4, 'Sanitized API history must survive restart.');
  assert.equal(restored.getSnapshot().activeFailures.length, 0);
  assert.equal(restored.getRuntimeErrors().length, 1, 'Active runtime errors must survive restart.');
  assert.equal(restored.getRuntimeErrors()[0].count, 2);

  const registry = await createCommandRegistry();
  const apiCommand = registry.resolve('api');
  assert.ok(apiCommand, 'The API Watchdog command must be registered.');
  assert.equal(apiCommand.permission, 'owner', 'API Watchdog commands must be owner-only.');
  assert.equal(registry.resolve('apiwatchdog')?.name, 'api');
  const listErrorCommand = registry.resolve('listerror');
  assert.ok(listErrorCommand, 'The owner error-list command must be registered.');
  assert.equal(listErrorCommand.permission, 'owner', 'Runtime error details must be owner-only.');

  const providerFacade = {
    getStatus: () => client.getStatus().map((row) => ({ ...row, provider: 'downloader:' + row.provider })),
    resetProvider: (name) => client.resetProvider(name.replace(/^downloader:/, '')),
    resetAll: () => client.resetAll(),
  };
  const replies = [];
  const ctx = {
    apiWatchdog: restored,
    providers: providerFacade,
    config: { prefix: '.' },
    parsed: { args: [] },
    async reply(value) { replies.push(String(value)); },
  };

  await listErrorCommand.execute(ctx);
  const listedErrors = replies.pop();
  assert.match(listedErrors, /SKYVERSE ERROR MONITOR/);
  assert.match(listedErrors, /\.saudio/);
  assert.doesNotMatch(listedErrors, /BODY_SECRET|HEADER_SECRET|URL_SECRET|private\.example|api_key=|Bearer HEADER_SECRET/i);
  assert.equal(await restored.resolveRuntimeErrors({ command: 'saudio' }), 1);
  assert.equal(restored.getRuntimeErrors().length, 0, 'A verified successful command must clear its active errors.');
  await listErrorCommand.execute(ctx);
  assert.match(replies.pop(), /Tidak ada error aktif/);

  await apiCommand.execute(ctx);
  assert.match(replies.pop(), /SKYVERSE API WATCHDOG/);
  ctx.parsed.args = ['errors', 'today'];
  await apiCommand.execute(ctx);
  assert.match(replies.pop(), /SKYVERSE API ERRORS/);
  ctx.parsed.args = ['test', 'downloader:fixture-provider'];
  await apiCommand.execute(ctx);
  assert.match(replies.pop(), /Mode: passive/);
  ctx.parsed.args = ['notifications'];
  await apiCommand.execute(ctx);
  assert.match(replies.pop(), /SKYVERSE API NOTIFICATIONS/);
  ctx.parsed.args = ['reset', 'all'];
  await apiCommand.execute(ctx);
  assert.match(replies.pop(), /di-reset/);
  assert.equal(client.resetProvider('fixture-provider'), false, 'Reset of a cleared circuit must be a no-op.');

  const statusText = formatApiWatchdogStatus(restored.getSnapshot(), providerFacade.getStatus());
  assert.match(statusText, /SKYVERSE API WATCHDOG/);
  assert.match(formatApiErrors([]), /Tidak ada kegagalan API/);
  const persisted = JSON.parse(await readFile(statePath, 'utf8'));
  assert.equal(persisted.version, 2);
  assert.ok(Array.isArray(persisted.history));
  assert.ok(Array.isArray(persisted.activeFailures));
  console.log('API Watchdog smoke tests passed: centralized API/runtime failures, safe persistence, owner PM alerts, recovery, .listerror, auto-resolution, and circuit reset.');
} finally {
  setProviderHttpObserver(null);
  if (watchdog) await watchdog.flush();
  if (restored) await restored.flush();
  await rm(directory, { recursive: true, force: true });
}
