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
    assignmentId: String(item?.assignmentId || `def_${String(idx + 1).padStart(3, '0')}`),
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
  const existingMap = new Map(existingEntries.map((item) => [item.scheduleId, item]));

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
        const mergedTeacher = String(saved.teacherName || def.teacherName || '').trim();
        const vacant = isVacantSlot({ ...def, ...saved });
        result.push({
          ...def,
          ...saved,
          dayOrder: idxInDay + 1,
          sortOrder: def.sortOrder ?? saved.sortOrder ?? idxInDay + 1,
          teacherId: String(saved.teacherId || def.teacherId || '').trim(),
          teacherName: mergedTeacher,
          defaultTeacherName: String(saved.defaultTeacherName || def.defaultTeacherName || mergedTeacher).trim(),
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
          hqInstruction: '',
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

export function sortMonthSchedule(entries, options = {}) {
  const dir = options.direction === 'desc' ? -1 : 1;
  return [...entries].sort((a, b) => {
    const dateCmp = String(a.date || '').localeCompare(String(b.date || ''));
    if (dateCmp !== 0) return dateCmp * dir;

    const wdA = WEEKDAY_ORDER.indexOf(a.dayOfWeek);
    const wdB = WEEKDAY_ORDER.indexOf(b.dayOfWeek);
    if (wdA !== wdB) return ((wdA === -1 ? 99 : wdA) - (wdB === -1 ? 99 : wdB)) * dir;

    const brCmp = String(a.branch || '').localeCompare(String(b.branch || ''), 'ja');
    if (brCmp !== 0) return brCmp * dir;

    const slotCmp = String(a.timeSlot || '').localeCompare(String(b.timeSlot || ''), 'ja');
    if (slotCmp !== 0) return slotCmp * dir;

    const tchCmp = String(a.teacherName || '').localeCompare(String(b.teacherName || ''), 'ja');
    if (tchCmp !== 0) return tchCmp * dir;

    return String(a.scheduleId || '').localeCompare(String(b.scheduleId || ''));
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
      if (!slotsConflictWithBuffer(a.timeSlot, b.timeSlot, pad)) continue;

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