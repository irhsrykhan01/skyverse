import 'dotenv/config';
import { dirname, resolve } from 'node:path';
import { config } from './config/index.js';
import { createCommandRegistry } from './commands/registry.js';
import { createDatabase, createRepositories } from './database/index.js';
import { createSBE, restoreSBEOnBootstrap } from './backup/sbe.js';
import { createLifecycle } from './core/lifecycle.js';
import { createMessageEngine } from './message/engine.js';
import { createMessageDeduplicator } from './utils/idempotency.js';
import { createJadibotManager } from './services/jadibot/manager.js';
import { createWhatsAppConnection } from './platform/whatsapp/index.js';
import { createIdentity } from './security/identity.js';
import { createProviderManager } from './services/providers/manager.js';
import { EconomyManager } from './economy/manager.js';
import { migrateEconomySchema } from './economy/schema.js';
import { migrateGameSchema } from './games/schema.js';
import { migrateAttendanceSchema, createAttendanceService } from './services/attendance.js';
import { migrateReminderSchema, createReminderService } from './services/reminders.js';
import { createPremiumService } from './services/premium/index.js';
import { createLogger } from './utils/logger.js';
import { reportError } from './utils/error-handler.js';
import { acquireProcessLock } from './utils/process-lock.js';
import { createEventLoopMonitor } from './diagnostics/event-loop-monitor.js';
import { getAttpRenderStats } from './platform/whatsapp/attp-canvas.js';
const logger = createLogger(config.logLevel);
const identity = createIdentity({ config });
const providers = createProviderManager(config);
let lifecycle = null;
let processLockRelease = null;

async function releaseRuntimeLock() {
  if (!processLockRelease) return;
  const release = processLockRelease;
  processLockRelease = null;
  try { await release(); }
  catch (error) { reportError(logger, error, { context: 'process-lock-release' }); }
}

const ANSI = Object.freeze({
  reset: '\x1b[0m',
  cyan: '\x1b[96;1m',
  magenta: '\x1b[95;1m',
  blue: '\x1b[94m',
});
function paintBanner(text, color) {
  return process.env.NO_COLOR === undefined && process.env.FORCE_COLOR !== '0'
    ? color + text + ANSI.reset : text;
}
function printBanner() {
  console.log(paintBanner('  ╭────────────────────────────╮', ANSI.blue));
  console.log(paintBanner('  │      ✦ SKYVERSE BOT ✦      │', ANSI.cyan));
  console.log(paintBanner('  │      WhatsApp Automation   │', ANSI.magenta));
  console.log(paintBanner('  ╰────────────────────────────╯', ANSI.blue));
}

function clearTerminal() {
  if (process.stdout.isTTY) process.stdout.write('\x1b[2J\x1b[H');
}

function installNoiseFilter() {
  const originalConsoleError = console.error.bind(console);
  console.error = (...args) => {
    const text = args.map((value) => String(value)).join(' ');
    if (/Failed to decrypt message with any known session|Bad MAC|Session error:/i.test(text)) {
      logger.error(`WhatsApp decryption error = ${text.replace(/\s+/g, ' ').trim()}`);
      return;
    }
    originalConsoleError(...args);
  };
}

function assertRuntime() {
  const major = Number(process.versions.node.split('.')[0]);
  if (major < 20) {
    throw new Error(`SkyVerse membutuhkan Node.js 20 atau lebih baru. Versi saat ini: ${process.versions.node}`);
  }
}

async function main() {
  clearTerminal();
  installNoiseFilter();
  printBanner();
  logger.success('SkyVerse starting', { node: process.version, pid: process.pid });

  assertRuntime();
  processLockRelease = await acquireProcessLock(resolve(dirname(resolve(config.databasePath)), '.skyverse-instance.lock'));
  logger.info('Single-instance runtime lock acquired.', { pid: process.pid });

  await restoreSBEOnBootstrap({ config, logger });
  const database = await createDatabase(config.databasePath, logger);
  const sbe = createSBE({ config, database, logger });
  migrateEconomySchema(database);
  migrateGameSchema(database);
  migrateAttendanceSchema(database);
  migrateReminderSchema(database);
  const reminders = createReminderService(database);
  const repositories = createRepositories(database);
  const premium = createPremiumService({ database, repositories, logger });
  const economy = new EconomyManager({ repositories, database, config });
  const limitRecovery = economy.recoverPendingLimitReservations();
  if (limitRecovery.recovered > 0) {
    await economy.persist();
    logger.warn('Recovered unfinished Limit reservations from the previous process.', limitRecovery);
  }
  const attendance = createAttendanceService({ database, economy, repositories });
  const registry = await createCommandRegistry();
  logger.info(`Memuat ${registry.all().length} command.`);

  const ingressCoordinator = createMessageDeduplicator({ ttlMs: 120_000, maxEntries: 20_000 });
  const commandExecutionCoordinator = createMessageDeduplicator({ ttlMs: 5 * 60_000, maxEntries: 20_000 });
  let jadibotManager = null;
  const createEngine = (primaryRuntime, instanceNumber = null) => createMessageEngine({
    config,
    logger,
    identity,
    registry,
    repositories,
    economy,
    premium,
    providers,
    database,
    sbe,
    attendance,
    reminders,
    jadibotManager,
    primaryRuntime,
    instanceNumber,
    ingressCoordinator,
    commandExecutionCoordinator,
  });

  jadibotManager = createJadibotManager({
    config,
    logger,
    createChildEngine: (number) => createEngine(false, number),
  });
  const messageEngine = createEngine(true);
  const whatsapp = createWhatsAppConnection({
    config,
    logger,
    onSocket: async (socket) => {
      messageEngine.attach(socket);
      jadibotManager.setPrimarySocket(socket);
    },
  });
  const runtimeMonitor = createEventLoopMonitor({
    logger,
    getContext: () => {
      const engineStats = messageEngine.getRuntimeStats();
      const databaseStats = database.getStatus();
      const sbeStats = sbe.getStatus();
      const attpStats = getAttpRenderStats();
      return {
        whatsappSocketPresent: Boolean(whatsapp.socket),
        whatsappSocketState: whatsapp.socket?.getStatus?.() ?? null,
        activeMessageWorkers: engineStats.activeWorkers,
        pendingMessages: engineStats.pendingMessages,
        queuedChats: engineStats.queuedChats,
        mediaActiveProcesses: engineStats.media?.active ?? null,
        mediaWaitingProcesses: engineStats.media?.waiting ?? null,
        databaseDirty: databaseStats.dirty,
        databaseFlushInProgress: databaseStats.flushInProgress,
        databaseLastSnapshotExportMs: databaseStats.lastSnapshotExportMs,
        databaseLastSnapshotBytes: databaseStats.lastSnapshotBytes,
        databaseSlowSyncOperationCount: databaseStats.slowSyncOperationCount,
        databaseLastSlowSyncOperation: databaseStats.lastSlowSyncOperation,
        sbeBackupInProgress: sbeStats.inProgress,
        sbeBackupIntervalMs: sbeStats.intervalMs,
        sbeLastBackupAt: sbeStats.lastBackupAt,
        attpRenderCount: attpStats.renderCount,
        attpLastRenderDurationMs: attpStats.durationMs,
        attpLastRenderFrameCount: attpStats.frameCount,
        attpLastRenderOutputBytes: attpStats.outputBytes,
        attpLastRenderInputLength: attpStats.inputLength,
        attpLastRenderAt: attpStats.completedAt,
      };
    },
  });
  lifecycle = createLifecycle({ logger, whatsapp, database, jadibotManager, sbe, runtimeMonitor });

  logger.info('Menghubungkan ke WhatsApp...');
  await lifecycle.start();
}

const shutdownSignals = ['SIGINT', 'SIGTERM'];
for (const signal of shutdownSignals) {
  process.once(signal, async () => {
    try {
      await lifecycle?.stop(signal);
      logger.info('SkyVerse dihentikan.');
      process.exitCode = 0;
    } catch (error) {
      reportError(logger, error, { context: 'shutdown' });
      process.exitCode = 1;
    } finally {
      await releaseRuntimeLock();
    }
  });
}

let fatalShutdownStarted = false;

async function shutdownAfterFatal(label, error) {
  if (fatalShutdownStarted) return;
  fatalShutdownStarted = true;
  reportError(logger, error, { context: 'fatal', details: { label } });
  const forceExit = setTimeout(() => process.exit(1), 15_000);
  try {
    await lifecycle?.stop(label);
  } catch (shutdownError) {
    reportError(logger, shutdownError, { context: 'fatal-shutdown' });
  } finally {
    await releaseRuntimeLock();
    clearTimeout(forceExit);
    process.exit(1);
  }
}

process.on('uncaughtException', (error) => {
  void shutdownAfterFatal('uncaughtException', error);
});

process.on('unhandledRejection', (reason) => {
  void shutdownAfterFatal('unhandledRejection', reason);
});

main().catch(async (error) => {
  reportError(logger, error, { context: 'startup' });
  await releaseRuntimeLock();
  process.exitCode = 1;
});
