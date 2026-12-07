import { normalizeNameKey } from './name-utils.js';

function namesMatch(a, b) {
  const ka = normalizeNameKey(a);
  const kb = normalizeNameKey(b);
  if (!ka || !kb) return false;
  return ka === kb || ka.includes(kb) || kb.includes(ka);
}


export function getLessonEndDateTime(dateStr, timeSlotStr) {
  const m = String(timeSlotStr || '').match(/(\d{1,2}):(\d{2})\s*[-〜～]\s*(\d{1,2}):(\d{2})/);
  const endHour = m ? String(m[3]).padStart(2, '0') : '21';
  const endMin = m ? String(m[4]).padStart(2, '0') : '20';
  return new Date(`${dateStr}T${endHour}:${endMin}:00+09:00`);
}

export function buildUnsubmittedReports(schedules, reports, now = new Date(), dismissedList = []) {
  const submittedKeySet = new Set(
    (reports || []).map((r) => `${r.scheduleId || ''}::${String(r.studentName || '').trim()}`)
  );
  const submittedDateSlotStuSet = new Set(
    (reports || []).map((r) => `${r.date || ''}::${r.timeSlot || ''}::${String(r.studentName || '').trim()}`)
  );
  const dismissedKeySet = new Set();
  for (const d of dismissedList || []) {
    const stu = String(d.studentName || '').trim();
    if (d.scheduleId && stu) dismissedKeySet.add(`${d.scheduleId}::${stu}`);
    if (d.date && d.timeSlot && stu) dismissedKeySet.add(`${d.date}::${d.timeSlot}::${stu}`);
    if (d.dismissKey) dismissedKeySet.add(String(d.dismissKey));
  }
  const unsubmitted = [];

  for (const s of schedules || []) {
    if (s.isVacant || !s.studentName || s.status === 'absent') continue;
    const stuTrim = String(s.studentName).trim();
    const key1 = `${s.scheduleId}::${stuTrim}`;
    const key2 = `${s.date || ''}::${s.timeSlot || ''}::${stuTrim}`;
    if (
      submittedKeySet.has(key1) ||
      submittedDateSlotStuSet.has(key2) ||
      dismissedKeySet.has(key1) ||
      dismissedKeySet.has(key2)
    ) continue;

    const endDt = getLessonEndDateTime(s.date, s.timeSlot);
    if (Number.isNaN(endDt.getTime())) continue;
    const deadlineDt = new Date(endDt.getTime() + 24 * 60 * 60 * 1000);

    if (now.getTime() > deadlineDt.getTime()) {
      const overdueHours = Math.floor((now.getTime() - deadlineDt.getTime()) / (60 * 60 * 1000));
      unsubmitted.push({
        scheduleId: s.scheduleId,
        date: s.date,
        dayOfWeek: s.dayOfWeek || '',
        timeSlot: s.timeSlot || '',
        branch: s.branch || '',
        teacherName: s.teacherName || '未割当',
        studentName: stuTrim,
        subject: s.subject || '',
        lessonEndAt: endDt.toISOString(),
        deadlineAt: deadlineDt.toISOString(),
        overdueHours,
      });
    }
  }
  return unsubmitted.sort((a, b) => a.date.localeCompare(b.date) || a.timeSlot.localeCompare(b.timeSlot));
}

export function isAllBranchReception(user) {
   if (!user || user.role !== 'reception') return false;
 if (user.allBranchesAccess === true) return true;
   const br = String(user.branch || '').trim();
 return br === '全支部' || br === '本部';
}

export function getStudentCandidateIds(user) {
 const ids = new Set();
 if (!user) return ids;
 for (const v of [user.studentId, user.linkedStudentId]) {
   if (v) ids.add(String(v).trim());
 }
 if (Array.isArray(user.linkedStudentIds)) {
   for (const v of user.linkedStudentIds) {
     if (v) ids.add(String(v).trim());
   }
 }
 return ids;
}

export function getTeacherCandidateIds(user) {
 const ids = new Set();
 if (!user) return ids;
 for (const v of [user.teacherId, user.linkedTeacherId]) {
   if (v) ids.add(String(v).trim());
 }
 return ids;
 }

export function isBranchScoped(user, recordBranch) {
  if (!user) return false;
  if (user.role === 'hq') return true;
  if (user.role === 'reception') {
    if (isAllBranchReception(user)) return true;
    return String(recordBranch || '').trim() === String(user.branch).trim();
  }
  if (user.role === 'teacher') {
    const userBranch = String(user.branch || '').trim();
    const targetBranch = String(recordBranch || '').trim();
    if (!userBranch || !targetBranch) return false;
    return userBranch === targetBranch;
  }
  return false;
}

export function isAssignedTeacher(user, lesson) {
  if (!user || !lesson) return false;
  if (user.role === 'hq') return true;
  if (user.role === 'reception') {
    return isBranchScoped(user, lesson.branch);
  }
  if (user.role !== 'teacher') return false;
  if (!isBranchScoped(user, lesson.branch)) return false;

 const candidateIds = getTeacherCandidateIds(user);
 const lessonTeacherId = String(lesson.teacherId || lesson.defaultTeacherId || '').trim();
 if (candidateIds.size > 0 && lessonTeacherId) {
   return candidateIds.has(lessonTeacherId);
   }

  const candidateNames = [user.linkedTeacherName, user.kanjiName, user.name]
    .map((v) => String(v || '').trim())
    .filter(Boolean);
  const lessonTeacherName = String(lesson.teacherName || '').trim();
  const defaultTeacherName = String(lesson.defaultTeacherName || '').trim();
  return candidateNames.some(
    (n) => (lessonTeacherName && namesMatch(n, lessonTeacherName)) || (defaultTeacherName && namesMatch(n, defaultTeacherName))
  );
}

export async function resolveParentStudentNames(user, allStudents) {
  const names = new Set();
  if (user.linkedStudentName) names.add(String(user.linkedStudentName).trim());
  try {
    const { listDocs } = await import('../api/_utils.js');
    const links = await listDocs('parent_student_links', { parentAccountId: user.id });
    for (const l of links) {
      if (l.studentName) names.add(String(l.studentName).trim());
      if (l.studentId) {
        const found = allStudents.find((s) => String(s.studentId) === String(l.studentId));
        if (found?.name) names.add(String(found.name).trim());
      }
    }
  } catch {
    // optional collection
  }
  return Array.from(names);
}
