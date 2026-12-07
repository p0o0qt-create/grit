const WEEKDAY_ORDER = ['月曜日', '火曜日', '水曜日', '木曜日', '金曜日', '土曜日', '日曜日'];
const JS_DAY_TO_JP = ['日曜日', '月曜日', '火曜日', '水曜日', '木曜日', '金曜日', '土曜日'];

export const DEFAULT_BRANCH_TRAVEL_MINUTES = {
  '亀岡->長岡京': 45,
  '長岡京->亀岡': 45,
  '亀岡->桂': 40,
  '桂->亀岡': 40,
  '長岡京->桂': 25,
  '桂->長岡京': 25,
  '長岡京->向日': 20,
  '向日->長岡京': 20,
  '桂->太秦': 25,
  '太秦->桂': 25,
  '向日->伏見': 25,
  '伏見->向日': 25,
};

export function getRequiredTravelBufferMinutes(branchA, branchB, modeA = 'in_person', modeB = 'in_person', options = {}) {
  const bA = String(branchA || '').trim();
  const bB = String(branchB || '').trim();
  if (!bA || !bB || bA === bB) return 0;
  if (bA === 'オンライン' || bB === 'オンライン' || modeA === 'online' || modeB === 'online') {
    return Number(options.onlineBufferMin ?? 10);
  }
  const matrix = options.branchTravelMatrix || DEFAULT_BRANCH_TRAVEL_MINUTES;
  const key = `${bA}->${bB}`;
  if (matrix[key] !== undefined) return Number(matrix[key]);
  const reverseKey = `${bB}->${bA}`;
  if (matrix[reverseKey] !== undefined) return Number(matrix[reverseKey]);
  return Number(options.travelBufferMin ?? 45);
}

export function isVacantSlot(item) {
  if (item?.isVacant === true || item?.status === 'vacant') return true;
  const student = String(item?.studentName ?? '').trim();
  const subject = String(item?.subject ?? '').trim();
  return student === '' || student === '空き' || subject === '空き' || subject === '空き枠';
}

export function normalizeAssignment(item, idx = 0) {
  const vacant = isVacantSlot(item);
  const rawStudent = String(item?.studentName ?? '').trim();
  const teacherName = String(
    item?.teacherName ?? item?.teacher ?? item?.defaultTeacherName ?? ''
  ).trim();
  const rawSubject = String(item?.subject ?? '').trim();

  return {
    ...item,
    assignmentId: String(
      item?.assignmentId || `def_${String(idx + 1).padStart(3, '0')}`
    ),
    sortOrder: Number(item?.sortOrder ?? idx + 1),
    dayOfWeek: String(item?.dayOfWeek ?? '').trim(),
    branch: String(item?.branch ?? '').trim(),
    timeSlot: String(item?.timeSlot ?? '').trim(),
    teacherId: String(item?.teacherId ?? '').trim(),
    teacherName,
    defaultTeacherName: String(item?.defaultTeacherName ?? teacherName).trim(),
    studentId: String(item?.studentId ?? '').trim(),
    studentName: vacant ? (rawStudent || '空き') : rawStudent,
    school: String(item?.school ?? '').trim(),
    grade: String(item?.grade ?? '').trim(),
    subject: vacant ? (rawSubject || '空き枠') : rawSubject,
    lessonMode: item?.lessonMode === 'online' ? 'online' : 'in_person',
    isVacant: vacant,
    isActive: item?.isActive !== false && item?.isActivePair !== false,
  };
}

export function generateMonthFromFirstDay(yearMonth, assignments, existingEntries = []) {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(yearMonth));
  if (!match) return [];
  const year = Number(match[1]);
  const monthIdx = Number(match[2]) - 1;
  if (year < 1900 || year > 2200) return [];

  const lastDay = new Date(year, monthIdx + 1, 0).getDate();
  const existingMap = new Map(
    existingEntries.map((item) => [item.scheduleId, item])
  );

  const normalizedTemplates = (assignments || [])
    .map((a, i) => normalizeAssignment(a, i))
    .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));

  const result = [];
  for (let day = 1; day <= lastDay; day++) {
    const dateObj = new Date(year, monthIdx, day);
    const dayOfWeek = JS_DAY_TO_JP[dateObj.getDay()];
    const dateStr = `${year}-${String(monthIdx + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

    const dayAssignments = normalizedTemplates.filter(
      (a) => a.dayOfWeek === dayOfWeek && a.isActive !== false
    );

    dayAssignments.forEach((def, idxInDay) => {
      const scheduleId = `${dateStr}_${def.assignmentId}`;
      const saved = existingMap.get(scheduleId);
      if (saved) {
        const mergedTeacher = String(
          saved.teacherName || def.teacherName || ''
        ).trim();
        const vacant = isVacantSlot({ ...def, ...saved });
        result.push({
          ...def,
          ...saved,
          dayOrder: idxInDay + 1,
          sortOrder: def.sortOrder ?? saved.sortOrder ?? idxInDay + 1,
          teacherId: String(saved.teacherId || def.teacherId || '').trim(),
          teacherName: mergedTeacher,
          defaultTeacherName: String(
            saved.defaultTeacherName || def.defaultTeacherName || mergedTeacher
          ).trim(),
          studentId: String(saved.studentId || def.studentId || '').trim(),
          studentName: vacant
            ? (String(saved.studentName || def.studentName || '空き').trim() || '空き')
            : String(saved.studentName ?? def.studentName ?? '').trim(),
          lessonMode: saved.lessonMode === 'online' || def.lessonMode === 'online' ? 'online' : 'in_person',
          isVacant: vacant,
          status: saved.status || (vacant ? 'vacant' : 'scheduled'),
          version: Number(saved.version ?? 1),
        });
      } else {
        result.push({
          scheduleId,
          assignmentId: def.assignmentId,
          sortOrder: def.sortOrder,
          yearMonth,
          date: dateStr,
          dayOfWeek,
          dayOrder: idxInDay + 1,
          branch: def.branch,
          timeSlot: def.timeSlot,
          teacherId: def.teacherId || '',
          defaultTeacherName: def.defaultTeacherName || def.teacherName,
          teacherName: def.teacherName,
          studentId: def.studentId || '',
          studentName: def.studentName,
          school: def.school || '',
          grade: def.grade || '',
          subject: def.subject || '',
          lessonMode: def.lessonMode || 'in_person',
          isVacant: def.isVacant,
          status: def.isVacant ? 'vacant' : 'scheduled',
          isCustomized: false,
          rescheduleFromId: null,
          note: '',
          version: 1,
        });
      }
    });
  }

  for (const saved of existingEntries) {
    if (saved.yearMonth === yearMonth && !result.some((r) => r.scheduleId === saved.scheduleId)) {
      result.push(saved);
    }
  }

  return sortMonthSchedule(result);
}

export function sortMonthSchedule(entries) {
  return [...entries].sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    const sortA = Number(a.sortOrder ?? a.dayOrder ?? 0);
    const sortB = Number(b.sortOrder ?? b.dayOrder ?? 0);
    if (sortA !== sortB) return sortA - sortB;
    const wdA = WEEKDAY_ORDER.indexOf(a.dayOfWeek);
    const wdB = WEEKDAY_ORDER.indexOf(b.dayOfWeek);
    if (wdA !== wdB) return wdA - wdB;
    return (a.dayOrder || 0) - (b.dayOrder || 0);
  });
}

function parseSlotRangeMinutes(timeSlotStr) {
  const m = String(timeSlotStr || '').match(/(\d{1,2}):(\d{2})\s*[-〜～]\s*(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const start = Number(m[1]) * 60 + Number(m[2]);
  const end = Number(m[3]) * 60 + Number(m[4]);
  if (Number.isNaN(start) || Number.isNaN(end) || end <= start) return null;
  return { start, end };
}

function slotsConflictWithBuffer(slotA, slotB, padMin = 0) {
  if (!slotA || !slotB) return String(slotA || '') === String(slotB || '');
  const ra = parseSlotRangeMinutes(slotA);
  const rb = parseSlotRangeMinutes(slotB);
  if (!ra || !rb) return String(slotA) === String(slotB);
  const pad = Math.max(0, Number(padMin) || 0);
  return ra.start < rb.end + pad && rb.start < ra.end + pad;
}

export function buildAvailableTeacherOptions(allTeachers, monthSchedules, { date, branch, timeSlot, lessonMode = 'in_person', options = {} }) {
  const busyTeachers = new Set();
  for (const row of monthSchedules) {
    if (row.status === 'cancelled' || row.status === 'absent' || row.status === 'vacant' || row.isVacant) {
      continue;
    }
    if (date && row.date !== date) continue;
    const pad = getRequiredTravelBufferMinutes(row.branch, branch, row.lessonMode, lessonMode, options);
    if (timeSlot && row.timeSlot && !slotsConflictWithBuffer(timeSlot, row.timeSlot, pad)) {
      continue;
    }
    if (row.teacherName) busyTeachers.add(row.teacherName.trim());
  }

  return allTeachers
    .filter((t) => {
      if (t.status && t.status !== '在職中') return false;
      const branchOk =
        !branch ||
        !Array.isArray(t.branches) ||
        t.branches.length === 0 ||
        t.branches.includes(branch) ||
        (lessonMode === 'online' && t.allowOnline);
      return branchOk && !busyTeachers.has(t.name.trim());
    })
    .map((t) => ({
      value: t.name,
      label: `${t.name}（${date || '対象日'} ${timeSlot || '全コマ'} 空き）`,
    }));
}

export function validateScheduleConflicts(entries, options = {}) {
  const conflicts = [];
  const activeEntries = (entries || []).filter(
    (e) => e && e.status !== 'cancelled' && e.status !== 'absent' && e.status !== 'vacant' && !e.isVacant
  );

  for (let i = 0; i < activeEntries.length; i++) {
    const a = activeEntries[i];
    const tchA = String(a.teacherName || '').trim();
    const stuA = String(a.studentName || '').trim();

    for (let j = i + 1; j < activeEntries.length; j++) {
      const b = activeEntries[j];
      if (!a.date || a.date !== b.date) continue;

      const pad = getRequiredTravelBufferMinutes(a.branch, b.branch, a.lessonMode, b.lessonMode, options);
      const overlaps = slotsConflictWithBuffer(a.timeSlot, b.timeSlot, pad);
      if (!overlaps) continue;

      const tchB = String(b.teacherName || '').trim();
      if (tchA && tchB && tchA === tchB) {
        conflicts.push({
          type: 'TEACHER_CONFLICT',
          date: a.date,
          timeSlotA: a.timeSlot,
          timeSlotB: b.timeSlot,
          branchA: a.branch,
          branchB: b.branch,
          requiredBufferMin: pad,
          teacherName: tchA,
          scheduleIdA: a.scheduleId,
          scheduleIdB: b.scheduleId,
          message: `${a.date} ${tchA}先生の授業が重複または移動時間（${pad}分）不足です（${a.branch || ''} ${a.timeSlot} と ${b.branch || ''} ${b.timeSlot}）`,
        });
      }

      const stuB = String(b.studentName || '').trim();
      if (stuA && stuB && stuA !== '空き' && stuB !== '空き' && stuA === stuB) {
        conflicts.push({
          type: 'STUDENT_CONFLICT',
          date: a.date,
          timeSlotA: a.timeSlot,
          timeSlotB: b.timeSlot,
          studentName: stuA,
          scheduleIdA: a.scheduleId,
          scheduleIdB: b.scheduleId,
          message: `${a.date} ${stuA}さんの授業が同一時間帯に重複しています`,
        });
      }
    }
  }
  return conflicts;
}

export function buildAbsentStudentOptions(absenceRequests, studentsMaster = [], yearMonth = '') {
  const byStudent = new Map();
  const seenAbsenceIds = new Set();

  for (const req of absenceRequests || []) {
    if (!req || req.status === 'rejected' || req.status === 'cancelled') continue;
    const absKey = String(req.absenceId || req.id || '').trim();
    if (absKey) {
      if (seenAbsenceIds.has(absKey)) continue;
      seenAbsenceIds.add(absKey);
    }
    if (yearMonth && req.date && String(req.date).slice(0, 7) !== String(yearMonth)) {
      const targetYm = String(req.rescheduleTargetMonth || req.yearMonth || '').slice(0, 7);
      if (targetYm !== String(yearMonth)) continue;
    }

    const stuId = String(req.studentId || '').trim();
    const stuName = String(req.studentName || '').trim();
    if (!stuName || stuName === '空き') continue;
    const mapKey = stuId ? `id:${stuId}` : `name:${stuName}`;

    const cur = byStudent.get(mapKey) || {
      studentId: stuId,
      studentName: stuName,
      branch: req.branch || '',
      subject: req.subject || '',
      absentCount: 0,
      rescheduledCount: 0,
      pendingRequests: [],
    };
    cur.absentCount += 1;
    if (req.status === 'rescheduled' || req.rescheduledScheduleId) {
      cur.rescheduledCount += 1;
    } else {
      cur.pendingRequests.push(req);
    }
    byStudent.set(mapKey, cur);
  }

  return Array.from(byStudent.values())
    .map((item) => {
      const remainingDays = Math.max(0, item.absentCount - item.rescheduledCount);
      const stuMeta = studentsMaster.find(
        (s) =>
          (item.studentId && String(s.studentId || s.id || '').trim() === item.studentId) ||
          s.name === item.studentName
      );
      const quota = stuMeta ? getEffectiveMonthlyQuota(stuMeta, yearMonth) : 4;
      const resolvedId = item.studentId || String(stuMeta?.studentId || stuMeta?.id || '').trim();
      return {
        ...item,
        studentId: resolvedId,
        remainingDays,
        monthlyQuota: quota,
        value: resolvedId || item.studentName,
        label: `${item.studentName}（${item.branch || '未定'} / ${item.subject || '科目未定'}）— 振替残 ${remainingDays}日（月設定:${quota}コマ）`,
      };
    })
    .filter((o) => o.remainingDays > 0);
}

export function validateTeacherAvailability(teacher, entry, monthSchedules = [], options = {}) {
  const issues = [];
  if (!teacher || !entry) return issues;
  if (teacher.status && teacher.status !== '在職中') {
    issues.push({
      code: 'TEACHER_INACTIVE',
      message: `${teacher.name}先生は現在在職中ではありません（状態: ${teacher.status}）`,
    });
  }
  const slot = parseSlotRangeMinutes(entry.timeSlot);
  if (entry.timeSlot && !slot) {
    issues.push({
      code: 'INVALID_TIME_SLOT',
      message: `時間帯の形式が不正です（${entry.timeSlot}）`,
    });
    return issues;
  }
  const isOnline = entry.lessonMode === 'online' || entry.branch === 'オンライン';
  if (entry.branch && Array.isArray(teacher.branches) && teacher.branches.length > 0) {
    const allowedBranch = teacher.branches.includes(entry.branch) || (isOnline && teacher.allowOnline);
    if (!allowedBranch) {
      issues.push({
        code: 'BRANCH_NOT_ALLOWED',
        message: `${teacher.name}先生は${entry.branch}支部の勤務許可がありません`,
      });
    }
  }
  if (Array.isArray(teacher.unavailableDates) && entry.date && teacher.unavailableDates.includes(entry.date)) {
    issues.push({
      code: 'TEACHER_ON_LEAVE',
      message: `${teacher.name}先生は${entry.date}が休暇・欠勤予定日に登録されています`,
    });
  }
  if (Array.isArray(teacher.availableDays) && teacher.availableDays.length > 0 && entry.dayOfWeek) {
    if (!teacher.availableDays.includes(entry.dayOfWeek)) {
      issues.push({
        code: 'DAY_NOT_AVAILABLE',
        message: `${teacher.name}先生は${entry.dayOfWeek}の勤務設定がありません`,
      });
    }
  }
  if (slot && teacher.workStart && teacher.workEnd) {
    const startParts = String(teacher.workStart).split(':');
    const endParts = String(teacher.workEnd).split(':');
    const startMin = Number(startParts[0]) * 60 + Number(startParts[1] || 0);
    const endMin = Number(endParts[0]) * 60 + Number(endParts[1] || 0);
    if (Number.isFinite(startMin) && Number.isFinite(endMin) && (slot.start < startMin || slot.end > endMin)) {
      issues.push({
        code: 'OUTSIDE_WORK_HOURS',
        message: `${teacher.name}先生の勤務時間外（${teacher.workStart}〜${teacher.workEnd}）です`,
      });
    }
  }
  if (slot && teacher.breakStart && teacher.breakEnd) {
    const bStartParts = String(teacher.breakStart).split(':');
    const bEndParts = String(teacher.breakEnd).split(':');
    const bStart = Number(bStartParts[0]) * 60 + Number(bStartParts[1] || 0);
    const bEnd = Number(bEndParts[0]) * 60 + Number(bEndParts[1] || 0);
    if (Number.isFinite(bStart) && Number.isFinite(bEnd) && slot.start < bEnd && slot.end > bStart) {
      issues.push({
        code: 'OVERLAPS_BREAK_TIME',
        message: `${teacher.name}先生の休憩時間（${teacher.breakStart}〜${teacher.breakEnd}）と重複しています`,
      });
    }
  }
  if (teacher.maxLessonsPerDay && entry.date) {
    const sameDayCount = (monthSchedules || []).filter(
      (r) =>
        r &&
        r.scheduleId !== entry.scheduleId &&
        r.date === entry.date &&
        r.status !== 'cancelled' &&
        r.status !== 'absent' &&
        r.status !== 'vacant' &&
        !r.isVacant &&
        ((entry.teacherId && r.teacherId && String(entry.teacherId) === String(r.teacherId)) ||
          String(r.teacherName || '').trim() === String(entry.teacherName || '').trim())
    ).length;
    if (sameDayCount + 1 > Number(teacher.maxLessonsPerDay)) {
      issues.push({
        code: 'MAX_DAILY_LESSONS_EXCEEDED',
        message: `${teacher.name}先生の1日あたり最大コマ数（${teacher.maxLessonsPerDay}コマ）を超過します`,
      });
    }
  }
  for (const row of monthSchedules || []) {
    if (!row || row.scheduleId === entry.scheduleId) continue;
    if (row.status === 'cancelled' || row.status === 'absent' || row.status === 'vacant' || row.isVacant) continue;
    if (row.date !== entry.date) continue;
    const sameTeacher =
      (entry.teacherId && row.teacherId && String(entry.teacherId) === String(row.teacherId)) ||
      String(row.teacherName || '').trim() === String(entry.teacherName || '').trim();
    if (!sameTeacher) continue;
    const pad = getRequiredTravelBufferMinutes(row.branch, entry.branch, row.lessonMode, entry.lessonMode, options);
    if (slotsConflictWithBuffer(entry.timeSlot, row.timeSlot, pad)) {
      issues.push({
        code: 'TEACHER_SLOT_CONFLICT',
        message: `${entry.date} ${entry.teacherName}先生の授業枠（${row.timeSlot}）と重複または移動時間（${pad}分）不足です`,
      });
    }
  }
  return issues;
}

export function getEffectiveMonthlyQuota(student, yearMonth) {
  if (
    student?.overridesByMonth &&
    yearMonth &&
    student.overridesByMonth[yearMonth] !== undefined &&
    student.overridesByMonth[yearMonth] !== null &&
    student.overridesByMonth[yearMonth] !== ''
  ) {
    return Number(student.overridesByMonth[yearMonth]);
  }
  return Number(student?.defaultMonthlyQuota ?? 4);
}
