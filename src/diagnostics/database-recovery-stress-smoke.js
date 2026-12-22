import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createDatabase } from '../database/database.js';
import { createRepositories } from '../database/repositories.js';
import { migrateEconomySchema } from '../economy/schema.js';
import { EconomyManager } from '../economy/manager.js';
import { migrateAttendanceSchema, createAttendanceService } from '../services/attendance.js';
import { loadAuthState, resolveSafeAuthPath } from '../platform/whatsapp/auth.js';

const silentLogger = { info() {}, debug() {}, warn() {}, error() {} };
const root = await mkdtemp(join(tmpdir(), 'skyverse-db-recovery-'));
const databasePath = join(root, 'data', 'skyverse.sqlite');
const authRoot = join(root, 'sessions');
const authPath = join(authRoot, 'whatsapp');
let database;

try {
  database = await createDatabase(databasePath, silentLogger);
  migrateEconomySchema(database);
  migrateAttendanceSchema(database);
  let repositories = createRepositories(database);
  let economy = new EconomyManager({ repositories, database });
  let attendance = createAttendanceService({ database, economy, repositories });

  const userCount = 40;
  const rounds = 50;
  for (let userIndex = 0; userIndex < userCount; userIndex += 1) {
    const jid = `stress-user-${userIndex}@s.whatsapp.net`;
    repositories.users.upsert({ jid, pushName: `Stress User ${userIndex}` });
    for (let round = 0; round < rounds; round += 1) {
      assert.equal(economy.addCoins(jid, 2, `stress-credit:${round}`).ok, true);
      assert.equal(economy.spendCoins(jid, 1, `stress-debit:${round}`).ok, true);
    }
    assert.equal(economy.getCoins(jid), 100 + rounds);
    assert.equal(database.get('SELECT COUNT(*) AS count FROM economy_transactions WHERE user_jid = ?', [jid]).count, rounds * 2);
  }

  const reservationUser = 'limit-reservation@s.whatsapp.net';
  economy.ensureUser(reservationUser);
  const dailyReservation = economy.consumeLimit(reservationUser);
  assert.equal(dailyReservation.ok, true);
  assert.equal(database.get('SELECT status FROM economy_limit_reservations WHERE id=?', [dailyReservation.reservationId]).status, 'pending');
  await economy.persist();
  await database.close();
  database = await createDatabase(databasePath, silentLogger);
  migrateEconomySchema(database);
  migrateAttendanceSchema(database);
  repositories = createRepositories(database);
  const restartedEconomy = new EconomyManager({ repositories, database });
  economy = restartedEconomy;
  attendance = createAttendanceService({ database, economy, repositories });
  assert.deepEqual(restartedEconomy.recoverPendingLimitReservations(), { recovered: 1, restored: 1 });
  assert.equal(restartedEconomy.getWallet(reservationUser).dailyLimit, 10, 'A pending daily Limit reservation must be refunded after restart.');
  assert.deepEqual(restartedEconomy.recoverPendingLimitReservations(), { recovered: 0, restored: 0 }, 'Recovery must be idempotent.');

  const committedReservation = restartedEconomy.consumeLimit(reservationUser);
  assert.equal(committedReservation.ok, true);
  assert.equal(restartedEconomy.commitLimit(reservationUser, committedReservation), true);
  assert.deepEqual(restartedEconomy.recoverPendingLimitReservations(), { recovered: 0, restored: 0 }, 'Committed Limit usage must not be refunded after restart.');
  assert.equal(restartedEconomy.getWallet(reservationUser).dailyLimit, 9);

  database.exec('UPDATE economy_wallets SET daily_limit=0 WHERE user_jid=?', [reservationUser]);
  assert.equal(restartedEconomy.addLimit(reservationUser, 2).ok, true);
  const bonusReservation = restartedEconomy.consumeLimit(reservationUser);
  assert.equal(bonusReservation.ok, true);
  assert.equal(bonusReservation.source, 'bonus');
  assert.equal(restartedEconomy.recoverPendingLimitReservations().restored, 1);
  assert.equal(restartedEconomy.getWallet(reservationUser).bonusLimit, 2, 'An interrupted bonus Limit reservation must be restored after restart.');

  const staleDailyUser = 'stale-daily-reservation@s.whatsapp.net';
  restartedEconomy.ensureUser(staleDailyUser);
  const staleDailyReservation = restartedEconomy.consumeLimit(staleDailyUser);
  assert.equal(staleDailyReservation.ok, true);
  database.exec("UPDATE economy_wallets SET last_daily_reset='2000-01-01' WHERE user_jid=?", [staleDailyUser]);
  const staleRecovery = restartedEconomy.recoverPendingLimitReservations();
  assert.equal(staleRecovery.recovered, 1);
  assert.equal(staleRecovery.restored, 0, 'A previous-day daily reservation must not restore quota into a new day.');
  assert.equal(database.get('SELECT status FROM economy_limit_reservations WHERE id=?', [staleDailyReservation.reservationId]).status, 'refunded');

  const burstUser = 'limit-burst@s.whatsapp.net';
  economy.ensureUser(burstUser);
  const dailyBurst = Array.from({ length: 30 }, () => economy.consumeLimit(burstUser));
  const dailyBurstReceipts = dailyBurst.filter((receipt) => receipt.ok);
  assert.equal(dailyBurstReceipts.length, 10, 'Rapid daily Limit consumption exceeded the configured quota.');
  assert.equal(economy.getWallet(burstUser).dailyLimit, 0, 'Rapid daily Limit consumption produced an invalid balance.');
  for (const receipt of dailyBurstReceipts) {
    assert.equal(economy.commitLimit(burstUser, receipt), true, 'A successful daily reservation could not be committed.');
  }
  assert.equal(database.get("SELECT COUNT(*) AS count FROM economy_limit_reservations WHERE user_jid=? AND status='committed'", [burstUser]).count, 10);

  assert.equal(economy.addLimit(burstUser, 5).ok, true);
  const bonusBurst = Array.from({ length: 12 }, () => economy.consumeLimit(burstUser));
  const bonusBurstReceipts = bonusBurst.filter((receipt) => receipt.ok);
  assert.equal(bonusBurstReceipts.length, 5, 'Rapid bonus Limit consumption exceeded the purchased quota.');
  assert.equal(economy.getWallet(burstUser).bonusLimit, 0, 'Rapid bonus Limit consumption produced an invalid balance.');
  for (const receipt of bonusBurstReceipts) {
    assert.equal(economy.commitLimit(burstUser, receipt), true, 'A successful bonus reservation could not be committed.');
  }

  const attendanceMembers = ['attendee-a@s.whatsapp.net', 'attendee-b@s.whatsapp.net'];
  const session = attendance.create({
    chatId: 'db-recovery@g.us',
    subject: 'Database recovery stress',
    startedBy: 'admin@s.whatsapp.net',
    members: attendanceMembers,
    now: Date.now(),
  });
  assert.equal(session.ok, true);
  assert.equal(attendance.updateVote(session.session.id, attendanceMembers[0], 'Hadir'), true);
  assert.equal(attendance.updateVote(session.session.id, attendanceMembers[1], 'Izin'), true);
  const firstFinalize = attendance.finalize(session.session.id, 'stress-test');
  const balanceAfterFirstFinalize = economy.getCoins(attendanceMembers[0]);
  const secondFinalize = attendance.finalize(session.session.id, 'duplicate-finalize');
  assert.equal(secondFinalize.session.status, 'closed');
  assert.equal(economy.getCoins(attendanceMembers[0]), balanceAfterFirstFinalize, 'Repeated attendance finalization must not pay twice.');
  assert.equal(database.get("SELECT COUNT(*) AS count FROM economy_transactions WHERE reason = ?", [`attendance:${session.session.id}:${attendanceMembers[0]}`]).count, 1);
  assert.equal(firstFinalize.members.length, 2);

  const integrityBeforeBackup = database.integrityCheck();
  assert.equal(integrityBeforeBackup.ok, true, 'Database integrity failed before backup.');
  await database.persist();
  await database.backup(true);
  const expectedCoins = economy.getCoins('stress-user-0@s.whatsapp.net');
  const expectedAttendanceStatus = attendance.getMembers(session.session.id).sort((a, b) => a.user_jid.localeCompare(b.user_jid)).map((member) => member.status);
  await database.close();
  database = null;

  await writeFile(databasePath, Buffer.from('not a sqlite database; deliberately corrupted'));
  database = await createDatabase(databasePath, silentLogger);
  assert.equal(database.getStatus().recoveredFromBackup, true, 'Corrupt primary database was not recovered from backup.');
  assert.equal(database.integrityCheck().ok, true, 'Recovered database failed integrity validation.');
  assert.equal(database.get('SELECT COUNT(*) AS count FROM users').count, userCount + 5);
  assert.equal(database.get('SELECT coins FROM users WHERE jid = ?', ['stress-user-0@s.whatsapp.net']).coins, expectedCoins);
  assert.deepEqual(
    database.all('SELECT status FROM attendance_members WHERE session_id = ? ORDER BY user_jid', [session.session.id]).map((row) => row.status),
    expectedAttendanceStatus,
    'Attendance state did not survive backup recovery.',
  );
  assert.equal(database.get('SELECT COUNT(*) AS count FROM economy_transactions').count, userCount * rounds * 2 + 2);
  console.log('Database integrity/recovery stress passed: 40 users, 4,000 economy ledger entries, attendance idempotency, and corrupt-primary backup recovery.');
  await database.close();
  database = null;

  await mkdir(authRoot, { recursive: true });
  const safeAuthPath = resolveSafeAuthPath('./sessions/whatsapp', root);
  assert.equal(safeAuthPath, authPath);
  assert.throws(() => resolveSafeAuthPath('../outside', root), /AUTH_PATH harus menunjuk/);
  const auth = await loadAuthState(safeAuthPath);
  await auth.saveCreds();
  const credsPath = join(safeAuthPath, 'creds.json');
  const storedCreds = JSON.parse(await readFile(credsPath, 'utf8'));
  assert.equal(typeof storedCreds, 'object');
  const restoredAuth = await loadAuthState(safeAuthPath);
  assert.equal(typeof restoredAuth.state.creds, 'object');
  assert.equal(restoredAuth.state.creds.registered, false, 'Session credentials did not reload consistently.');
  console.log('WhatsApp auth persistence smoke passed: safe path validation and multi-file credential reload.');
} finally {
  if (database) await database.close().catch(() => {});
  await rm(root, { recursive: true, force: true });
}
