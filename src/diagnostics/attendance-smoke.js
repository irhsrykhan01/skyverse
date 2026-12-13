import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createDatabase } from '../database/database.js';
import { ATTENDANCE_DURATION_MS, ATTENDANCE_REWARDS, ATTENDANCE_STATUSES, migrateAttendanceSchema, createAttendanceService } from '../services/attendance.js';
import { createRepositories } from '../database/repositories.js';

import { decryptPollVote, getAggregateVotesInPollMessage } from '@whiskeysockets/baileys';

assert.equal(typeof decryptPollVote, 'function');
assert.equal(typeof getAggregateVotesInPollMessage, 'function');
assert.equal(ATTENDANCE_DURATION_MS, 15 * 60 * 1000);
assert.deepEqual(ATTENDANCE_STATUSES, ['Hadir', 'Izin', 'Sakit', 'Alpha']);
assert.equal(ATTENDANCE_REWARDS.Hadir, 20);
assert.equal(ATTENDANCE_REWARDS.Izin, 8);
assert.equal(ATTENDANCE_REWARDS.Sakit, 8);
assert.equal(ATTENDANCE_REWARDS.Alpha, 0);

const directory = await mkdtemp(join(tmpdir(), 'skyverse-attendance-smoke-'));
const database = await createDatabase(join(directory, 'attendance.sqlite'), { info() {}, debug() {}, warn() {}, error() {} });
try {
  migrateAttendanceSchema(database);
  const tables = new Set(database.all("SELECT name FROM sqlite_master WHERE type = 'table'").map((row) => row.name));
  for (const table of ['attendance_sessions', 'attendance_members', 'attendance_member_aliases']) {
    assert(tables.has(table), 'Attendance migration did not create ' + table);
  }
  const repositories = createRepositories(database);
  const service = createAttendanceService({ database, economy: { addCoins() { throw new Error('No rewards expected in this schema smoke test.'); } }, repositories });
  const created = service.create({
    chatId: 'attendance-smoke@g.us',
    subject: 'Attendance smoke',
    startedBy: 'admin@s.whatsapp.net',
    members: [{ jid: 'member@s.whatsapp.net', aliases: ['member@s.whatsapp.net', '12345@lid'] }],
    now: 1_000,
  });
  assert.equal(created.ok, true, 'Attendance session could not be created after migration.');
  assert.equal(service.getMembers(created.session.id).length, 1, 'Attendance member was not persisted.');
  assert.equal(service.updateVote(created.session.id, '12345@lid', 'Hadir'), true, 'Attendance alias vote update failed.');
  assert.equal(service.getMembers(created.session.id)[0].status, 'Hadir', 'Attendance vote was not stored.');
} finally {
  await database.close();
  await rm(directory, { recursive: true, force: true });
}
console.log('Attendance smoke tests passed.');
