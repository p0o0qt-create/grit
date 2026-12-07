import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildUnsubmittedReports,
  getStudentCandidateIds,
  getTeacherCandidateIds,
  isBranchScoped,
  isAssignedTeacher,
} from '../lib/schedule-api-helpers.js';

test('schedule visibility helpers constrain users to their branch and assignment', () => {
  const reception = { role: 'reception', branch: '大阪支部' };
  assert.equal(isBranchScoped(reception, '大阪支部'), true);
  assert.equal(isBranchScoped(reception, '京都支部'), false);
  assert.equal(isBranchScoped({ role: 'hq' }, '京都支部'), true);
  assert.deepEqual([...getStudentCandidateIds({ studentId: 's1', linkedStudentIds: ['s2', 's1'] })], ['s1', 's2']);
  assert.deepEqual([...getTeacherCandidateIds({ teacherId: 't1', linkedTeacherId: 't2' })], ['t1', 't2']);
});

test('assigned teacher must match branch and teacher identity', () => {
  const user = { role: 'teacher', branch: '大阪支部', teacherId: 't-01', name: '講師A' };
  assert.equal(isAssignedTeacher(user, { branch: '大阪支部', teacherId: 't-01' }), true);
  assert.equal(isAssignedTeacher(user, { branch: '大阪支部', teacherId: 't-02', teacherName: '講師B' }), false);
  assert.equal(isAssignedTeacher(user, { branch: '京都支部', teacherId: 't-01' }), false);
});

test('unsubmitted report calculation excludes submitted, dismissed, absent and future lessons', () => {
  const now = new Date('2026-12-07T12:00:00+09:00');
  const schedules = [
    { scheduleId: 'old-1', date: '2026-12-01', timeSlot: '10:00-11:00', studentName: '生徒A', teacherName: '講師A' },
    { scheduleId: 'old-2', date: '2026-12-01', timeSlot: '11:00-12:00', studentName: '生徒B' },
    { scheduleId: 'absent', date: '2026-12-01', timeSlot: '12:00-13:00', studentName: '生徒C', status: 'absent' },
    { scheduleId: 'future', date: '2026-12-08', timeSlot: '10:00-11:00', studentName: '生徒D' },
  ];
  const result = buildUnsubmittedReports(
    schedules,
    [{ scheduleId: 'old-1', studentName: '生徒A' }],
    now,
    [{ scheduleId: 'old-2', studentName: '生徒B' }],
  );
  assert.deepEqual(result, []);
});
