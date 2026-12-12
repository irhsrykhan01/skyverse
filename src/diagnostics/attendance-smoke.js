import assert from 'node:assert/strict';
import { ATTENDANCE_DURATION_MS, ATTENDANCE_REWARDS, ATTENDANCE_STATUSES } from '../services/attendance.js';
assert.equal(ATTENDANCE_DURATION_MS, 15 * 60 * 1000);
assert.deepEqual(ATTENDANCE_STATUSES, ['Hadir', 'Izin', 'Sakit', 'Alpha']);
assert.equal(ATTENDANCE_REWARDS.Hadir, 20);
assert.equal(ATTENDANCE_REWARDS.Izin, 8);
assert.equal(ATTENDANCE_REWARDS.Sakit, 8);
assert.equal(ATTENDANCE_REWARDS.Alpha, 0);
console.log('Attendance smoke tests passed.');
