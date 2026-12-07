import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generateMonthFromFirstDay,
  validateScheduleConflicts,
  validateTeacherAvailability,
  getRequiredTravelBufferMinutes,
} from '../lib/schedule-engine.js';
import { parseBankCsv, buildUnpaidListFromCsv, computePaymentEntryId } from '../lib/billing-csv.js';

test('schedule engine detects branch travel buffer and online distinction', () => {
  assert.equal(getRequiredTravelBufferMinutes('亀岡', '長岡京', 'in_person', 'in_person'), 45);
  assert.equal(getRequiredTravelBufferMinutes('亀岡', 'オンライン', 'in_person', 'online'), 10);
  assert.equal(getRequiredTravelBufferMinutes('亀岡', '亀岡', 'in_person', 'in_person'), 0);

  const conflicts = validateScheduleConflicts([
    {
      scheduleId: 's1',
      date: '2026-12-07',
      branch: '亀岡',
      timeSlot: '16:00-17:20',
      teacherName: '見本 先生',
      studentName: '生徒A',
      lessonMode: 'in_person',
    },
    {
      scheduleId: 's2',
      date: '2026-12-07',
      branch: '長岡京',
      timeSlot: '17:30-18:50',
      teacherName: '見本 先生',
      studentName: '生徒B',
      lessonMode: 'in_person',
    },
  ]);
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].type, 'TEACHER_CONFLICT');
});

test('teacher availability checks branch permission and unavailable dates', () => {
  const teacher = {
    name: '見本 先生',
    status: '在職中',
    branches: ['亀岡'],
    availableDays: ['月曜日'],
    workStart: '15:00',
    workEnd: '21:00',
    unavailableDates: ['2026-12-07'],
  };
  const issues = validateTeacherAvailability(teacher, {
    scheduleId: 's1',
    date: '2026-12-07',
    dayOfWeek: '月曜日',
    branch: '長岡京',
    timeSlot: '16:00-17:20',
  });
  assert.ok(issues.some((i) => i.code === 'BRANCH_NOT_ALLOWED'));
  assert.ok(issues.some((i) => i.code === 'TEACHER_ON_LEAVE'));
});

test('billing CSV detects overpayment and duplicate entries', () => {
  const csv = [
    '取引番号,引落日,請求ID,生徒名,入金額,結果',
    'TX-01,2026-12-01,2026-12_stu1,サンプル 太郎,20000,成功',
    'TX-01,2026-12-01,2026-12_stu1,サンプル 太郎,20000,成功',
  ].join('\n');
  const rows = parseBankCsv(csv);
  const bills = [
    {
      billingId: '2026-12_stu1',
      yearMonth: '2026-12',
      studentId: 'stu1',
      studentName: 'サンプル 太郎',
      branch: '亀岡',
      billedAmount: 16000,
      paidAmount: 0,
    },
  ];
  const res = buildUnpaidListFromCsv(rows, bills, { yearMonth: '2026-12' });
  assert.equal(res.duplicateRows.length, 1);
  assert.equal(res.overpaymentList.length, 1);
  assert.equal(res.overpaymentList[0].overpaymentAmount, 4000);
  assert.equal(res.unpaidList.length, 0);
});

test('billing CSV skips duplicate transaction IDs within the same file', () => {
  const csv = [
    '取引番号,引落日,請求ID,生徒名,入金額,結果',
    'TX-DUP,2026-12-01,2026-12_stu1,サンプル 太郎,5000,成功',
    'TX-DUP,2026-12-01,2026-12_stu1,サンプル 太郎,5000,成功',
  ].join('\n');
  const rows = parseBankCsv(csv);
  const bills = [{ billingId: '2026-12_stu1', yearMonth: '2026-12', studentId: 'stu1', studentName: 'サンプル 太郎', billedAmount: 10000, paidAmount: 0 }];
  const result = buildUnpaidListFromCsv(rows, bills, { yearMonth: '2026-12' });
  assert.equal(result.duplicateRows.length, 1);
  assert.equal(result.reconciledBilling[0].paidAmount, 5000);
  assert.equal(result.appliedPaymentIds.length, 1);
});

test('bank CSV parser supports quoted commas and multiline cells', () => {
  const rows = parseBankCsv('取引番号,備考,入金額\r\nTX-1,"1行目,説明\n2行目",1000');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].備考, '1行目,説明\n2行目');
});

test('bank CSV parser rejects unclosed quotes', () => {
  assert.throws(() => parseBankCsv('取引番号,備考\nTX-1,"閉じていない'), /引用符が閉じられていません/);
});

test('month schedule generates from day 1 to month end', () => {
  const entries = generateMonthFromFirstDay('2026-12', [
    {
      assignmentId: 'def_1',
      dayOfWeek: '月曜日',
      branch: '亀岡',
      timeSlot: '17:00-18:20',
      teacherName: '見本 先生',
      studentName: 'サンプル 太郎',
      subject: '数学',
    },
  ]);
  assert.ok(entries.length >= 4);
  assert.equal(entries[0].date.startsWith('2026-12-'), true);
});


test('schedule month generator handles leap years and rejects invalid month strings', () => {
  const feb = generateMonthFromFirstDay('2028-02', [
    { assignmentId: 'leap', dayOfWeek: '火曜日', branch: '亀岡', timeSlot: '17:00-18:20', teacherName: '講師', studentName: '生徒', subject: '数学' },
  ]);
  assert.ok(feb.some((row) => row.date === '2028-02-29'));
  assert.deepEqual(generateMonthFromFirstDay('2028-13', []), []);
  assert.deepEqual(generateMonthFromFirstDay('2028-2', []), []);
  assert.deepEqual(generateMonthFromFirstDay('1899-12', []), []);
});

test('bank CSV rejects duplicate headers and enforces row limit', () => {
  assert.throws(() => parseBankCsv('取引番号,取引番号\nTX-1,TX-2'), /重複した列名/);
  assert.throws(() => parseBankCsv('A\n1\n2', { maxRows: 1 }), /上限/);
});

test('payment entry IDs remain stable for explicit transaction IDs', () => {
  const row = { '取引番号': 'BANK-0001', '入金額': '1000', rowIndex: 2 };
  assert.equal(computePaymentEntryId(row, '2026-12'), computePaymentEntryId({ ...row, rowIndex: 9 }, '2026-12'));
});

test('ambiguous same-name billing matches are not auto-applied', () => {
  const rows = parseBankCsv('取引番号,生徒名,入金額,結果\nTX-AMB,佐藤 花子,4000,成功');
  const bills = [
    { billingId: 'b1', yearMonth: '2026-12', studentId: 's1', studentName: '佐藤 花子', billedAmount: 4000, paidAmount: 0 },
    { billingId: 'b2', yearMonth: '2026-12', studentId: 's2', studentName: '佐藤 花子', billedAmount: 4000, paidAmount: 0 },
  ];
  const result = buildUnpaidListFromCsv(rows, bills, { yearMonth: '2026-12' });
  assert.equal(result.unmatchedRows.length, 1);
  assert.equal(result.appliedPaymentIds.length, 0);
  assert.ok(result.reconciledBilling.every((bill) => bill.paidAmount === 0));
});
