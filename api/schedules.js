import fs from 'node:fs';
import path from 'node:path';
import {
  getDocById,
  listDocs,
  saveDoc,
  batchSaveDocs,
  deleteDocById,
  runFirestoreTransaction,
  getFirestoreDb,
  requireAuth,
  isFirestoreEnabled,
  isQuotaExceededError,
  sendJson,
  writeAuditLog,
  getClientIp,
  namesMatch,
} from './_utils.js';
import {
  generateMonthFromFirstDay,
  sortMonthSchedule,
  validateScheduleConflicts,
} from '../lib/schedule-engine.js';

function loadJsonSeed(relPath) {
  try {
    const full = path.join(process.cwd(), relPath);
    return JSON.parse(fs.readFileSync(full, 'utf8'));
  } catch {
    return [];
  }
}

function getLessonEndDateTime(dateStr, timeSlotStr) {
  const m = String(timeSlotStr || '').match(/(\d{1,2}):(\d{2})\s*[-〜～]\s*(\d{1,2}):(\d{2})/);
  const endHour = m ? String(m[3]).padStart(2, '0') : '21';
  const endMin = m ? String(m[4]).padStart(2, '0') : '20';
  return new Date(`${dateStr}T${endHour}:${endMin}:00+09:00`);
}

function buildUnsubmittedReports(schedules, reports, now = new Date(), dismissedList = []) {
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

 function isAllBranchReception(user) {
   if (!user || user.role !== 'reception') return false;
 if (user.allBranchesAccess === true) return true;
   const br = String(user.branch || '').trim();
 return br === '全支部' || br === '本部';
}

function getStudentCandidateIds(user) {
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

function getTeacherCandidateIds(user) {
 const ids = new Set();
 if (!user) return ids;
 for (const v of [user.teacherId, user.linkedTeacherId]) {
   if (v) ids.add(String(v).trim());
 }
 return ids;
 }

function isBranchScoped(user, recordBranch) {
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

function isAssignedTeacher(user, lesson) {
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

async function resolveParentStudentNames(user, allStudents) {
  const names = new Set();
  if (user.linkedStudentName) names.add(String(user.linkedStudentName).trim());
  try {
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

export default async function handler(req, res) {
  const auth = await requireAuth(req);
  if (!auth.ok) {
    return sendJson(res, auth.status, { ok: false, error: auth.error, code: auth.code });
  }

  const user = auth.user;

  try {
    if (req.method === 'GET') {
      const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const yearMonth = url.searchParams.get('yearMonth') || '2026-12';
      if (!/^\d{4}-\d{2}$/.test(yearMonth)) {
        return sendJson(res, 400, { ok: false, error: 'yearMonthはYYYY-MM形式で指定してください' });
      }

      let templates = await listDocs('monthly_templates');
      if (templates.length === 0) {
        templates = loadJsonSeed('private_data/default-assignments.json');
      }

      let students = await listDocs('student_quotas');
      if (students.length === 0) {
        students = loadJsonSeed('private_data/students-master.json');
        if (students.length === 0) {
          students = loadJsonSeed('public/private_data/data/students-master.json');
        }
      }

      let teachers = await listDocs('teachers_master');
      if (teachers.length === 0) {
        teachers = loadJsonSeed('private_data/teachers-master.json');
        if (teachers.length === 0) {
          teachers = loadJsonSeed('public/datprivate_data/a/teachers-master.json');
        }
      }

      const savedSchedules = await listDocs('lesson_schedules', { yearMonth });
      const monthSchedules = generateMonthFromFirstDay(yearMonth, templates, savedSchedules);

      const now = new Date();
      const currentYm = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
      let schedulesForUnsubCheck = monthSchedules;
      if (yearMonth !== currentYm) {
        const currentSaved = await listDocs('lesson_schedules', { yearMonth: currentYm });
        const currentMonthSchedules = generateMonthFromFirstDay(currentYm, templates, currentSaved);
        schedulesForUnsubCheck = [...currentMonthSchedules, ...monthSchedules];
      }

      const absences = await listDocs('absence_requests');
      const unpaidList = await listDocs('unpaid_list');
      const reports = await listDocs('lesson_reports');
      const dismissedUnsubmitted = await listDocs('dismissed_unsubmitted_reports');
      const allUnsubmitted = buildUnsubmittedReports(schedulesForUnsubCheck, reports, now, dismissedUnsubmitted);

      // Role-based data filtering (server-side enforcement)
      let scopedTemplates = templates;
      let scopedStudents = students;
      let scopedTeachers = teachers;
      let scopedSchedules = monthSchedules;
      let scopedAbsences = absences;
      let scopedUnpaid = unpaidList;
      let scopedReports = reports;
      let scopedUnsubmitted = allUnsubmitted;

      if (user.role === 'student') {
        const myName = user.linkedStudentName || user.kanjiName || user.name || '';
        scopedTemplates = templates.filter((t) => namesMatch(t.studentName, myName));
        scopedStudents = students.filter((s) => namesMatch(s.name, myName));
        scopedTeachers = [];
        scopedSchedules = monthSchedules.filter((s) => namesMatch(s.studentName, myName));
        scopedAbsences = absences.filter((a) => namesMatch(a.studentName, myName));
        scopedUnpaid = unpaidList.filter((u) => namesMatch(u.studentName, myName));
        scopedReports = reports.filter((r) => namesMatch(r.studentName, myName));
        scopedUnsubmitted = [];
      } else if (user.role === 'parent') {
        const childNames = await resolveParentStudentNames(user, students);
        const matchesAnyChild = (targetName) => childNames.some((cn) => namesMatch(targetName, cn));
        scopedTemplates = templates.filter((t) => matchesAnyChild(t.studentName));
        scopedStudents = students.filter((s) => matchesAnyChild(s.name));
        scopedTeachers = [];
        scopedSchedules = monthSchedules.filter((s) => matchesAnyChild(s.studentName));
        scopedAbsences = absences.filter((a) => matchesAnyChild(a.studentName));
        scopedUnpaid = unpaidList.filter((u) => matchesAnyChild(u.studentName));
        scopedReports = reports.filter((r) => matchesAnyChild(r.studentName));
        scopedUnsubmitted = [];
      } else if (user.role === 'teacher') {
        const myTeacherName = user.linkedTeacherName || user.kanjiName || user.name || '';
        scopedSchedules = monthSchedules.filter(
          (s) => namesMatch(s.teacherName, myTeacherName) || namesMatch(s.defaultTeacherName, myTeacherName)
        );
        const myStudentNames = new Set(scopedSchedules.map((s) => String(s.studentName || '').trim()).filter(Boolean));
        scopedTemplates = templates.filter((t) => namesMatch(t.teacherName, myTeacherName));
        scopedStudents = students.filter((s) => Array.from(myStudentNames).some((mn) => namesMatch(s.name, mn)));
        scopedTeachers = teachers.filter((t) => namesMatch(t.name, myTeacherName));
        scopedAbsences = absences.filter(
          (a) => namesMatch(a.teacherName, myTeacherName) || Array.from(myStudentNames).some((mn) => namesMatch(a.studentName, mn))
        );
        scopedUnpaid = [];
        scopedReports = reports.filter(
          (r) => namesMatch(r.teacherName, myTeacherName) || String(r.submittedBy || '') === String(user.id)
        );
        scopedUnsubmitted = allUnsubmitted.filter((u) => namesMatch(u.teacherName, myTeacherName));
      } else if (user.role === 'reception') {
        if (user.branch && user.branch !== '全支部' && user.branch !== '本部') {
          scopedTemplates = templates.filter((t) => !t.branch || t.branch === user.branch);
          scopedStudents = students.filter((s) => !s.branch || s.branch === user.branch);
          scopedSchedules = monthSchedules.filter((s) => !s.branch || s.branch === user.branch);
          scopedAbsences = absences.filter((a) => !a.branch || a.branch === user.branch);
          scopedUnpaid = unpaidList.filter((u) => !u.branch || u.branch === user.branch);
          scopedReports = reports.filter((r) => !r.branch || r.branch === user.branch);
          scopedUnsubmitted = allUnsubmitted.filter((u) => !u.branch || u.branch === user.branch);
        }
      }

      return sendJson(res, 200, {
        ok: true,
        storage: isFirestoreEnabled() ? 'firestore' : 'memory',
        yearMonth,
        templates: scopedTemplates,
        students: scopedStudents,
        teachers: scopedTeachers,
        schedules: scopedSchedules,
        absences: scopedAbsences,
        unpaidList: scopedUnpaid,
        reports: scopedReports,
        unsubmittedReports: scopedUnsubmitted,
      });
    }

    if (req.method === 'POST') {
      const { action, payload } = req.body || {};

      if (action === 'IMPORT_DEFAULT_ASSIGNMENTS') {
        if (!['hq', 'reception'].includes(user.role)) {
          return sendJson(res, 403, { ok: false, error: '基本授業割当の一括取込権限がありません' });
        }
        const { assignments = [] } = payload || {};
        if (!Array.isArray(assignments) || assignments.length === 0) {
          return sendJson(res, 400, { ok: false, error: '取り込む配列データがありません' });
        }

        const { normalizeAssignment } = await import('../lib/schedule-engine.js');
        const normalized = assignments.map((item, idx) => normalizeAssignment(item, idx));
        if (user.role === 'reception' && user.branch && user.branch !== '全支部' && user.branch !== '本部') {
          const invalidBranch = normalized.some((a) => a.branch && a.branch !== user.branch);
          if (invalidBranch) {
            return sendJson(res, 403, { ok: false, error: '自担当支部以外の割当データは取り込めません' });
          }
        }

        await batchSaveDocs('monthly_templates', normalized, 'assignmentId');
        await writeAuditLog({
          action: 'IMPORT_DEFAULT_ASSIGNMENTS',
          actorId: user.id,
          role: user.role,
          count: normalized.length,
          ip: getClientIp(req),
        });
        return sendJson(res, 200, { ok: true, count: normalized.length });
      }

      if (action === 'SAVE_MONTH_SCHEDULES') {
        if (!['hq', 'reception'].includes(user.role)) {
          return sendJson(res, 403, { ok: false, error: '月間スケジュールの保存権限がありません' });
        }
        const { yearMonth, schedules = [] } = payload || {};
        if (!/^\d{4}-\d{2}$/.test(String(yearMonth))) {
          return sendJson(res, 400, { ok: false, error: 'yearMonthはYYYY-MM形式で指定してください' });
        }
        if (!Array.isArray(schedules)) {
          return sendJson(res, 400, { ok: false, error: 'schedulesは配列で指定してください' });
        }
        if (user.role === 'reception' && !isAllBranchReception(user)) {
          const hasOtherBranch = schedules.some((item) => !isBranchScoped(user, item?.branch));
          if (hasOtherBranch) {
            return sendJson(res, 403, { ok: false, error: '自担当支部以外のスケジュールは一括保存できません' });
          }
        }

        const conflicts = validateScheduleConflicts(schedules, { travelBufferMin: 45 });
        if (conflicts.length > 0) {
          return sendJson(res, 409, {
            ok: false,
            error: `授業の重複・移動時間不足が検出されました（${conflicts[0].message}）`,
            conflicts,
          });
        }

        const sorted = sortMonthSchedule(schedules);

        let templates = await listDocs('monthly_templates');
        if (templates.length === 0) {
          templates = loadJsonSeed('private_data/default-assignments.json');
        }
        const baseline = generateMonthFromFirstDay(yearMonth, templates, []);
        const baseMap = new Map(baseline.map((b) => [b.scheduleId, b]));

        const deltaEntries = sorted.filter((item) => {
          if (item.isCustomized) return true;
          if (item.rescheduleFromId) return true;
          if (item.hqInstruction || item.note) return true;
          const base = baseMap.get(item.scheduleId);
          if (!base) return true;
          return (
            String(item.teacherName || '') !== String(base.teacherName || '') ||
            String(item.studentName || '') !== String(base.studentName || '') ||
            String(item.subject || '') !== String(base.subject || '') ||
            String(item.branch || '') !== String(base.branch || '') ||
            String(item.timeSlot || '') !== String(base.timeSlot || '') ||
            String(item.status || '') !== String(base.status || '')
          );
        });

        try {
          if (deltaEntries.length > 0) {
            await batchSaveDocs('lesson_schedules', deltaEntries, 'scheduleId');
          }
          await writeAuditLog({
            action: 'SAVE_MONTH_SCHEDULES',
            actorId: user.id,
            role: user.role,
            yearMonth,
            persistedDiffCount: deltaEntries.length,
            ip: getClientIp(req),
          });
          return sendJson(res, 200, {
            ok: true,
            count: sorted.length,
            persistedDiffCount: deltaEntries.length,
            yearMonth,
          });
        } catch (saveErr) {
          if (isQuotaExceededError(saveErr)) {
            return sendJson(res, 503, {
              ok: false,
              code: 'FIRESTORE_QUOTA_EXCEEDED',
              error: 'Firestoreの日次書き込み上限に達したため保存を完了できませんでした。時間をおいて再試行してください。',
              yearMonth,
              attemptedDiffCount: deltaEntries.length,
            });
          }
          throw saveErr;
        }
      }

      if (action === 'UPDATE_SCHEDULE_ENTRY') {
        if (!['hq', 'reception', 'teacher'].includes(user.role)) {
          return sendJson(res, 403, { ok: false, error: '授業予定を更新する権限がありません' });
        }
        const { entry } = payload || {};
        if (!entry?.scheduleId) {
          return sendJson(res, 400, { ok: false, error: 'scheduleIdが必要です' });
        }

        const ym = String(entry.yearMonth || entry.date || '').slice(0, 7);
        let existingEntry = await getDocById('lesson_schedules', String(entry.scheduleId));
        let monthRows = null;

        if (/^\d{4}-\d{2}$/.test(ym)) {
          let templates = await listDocs('monthly_templates');
          if (templates.length === 0) templates = loadJsonSeed('private_data/default-assignments.json');
          const savedRows = await listDocs('lesson_schedules', { yearMonth: ym });
          monthRows = generateMonthFromFirstDay(ym, templates, savedRows);
          if (!existingEntry) {
            existingEntry = monthRows.find((r) => String(r.scheduleId) === String(entry.scheduleId)) || null;
          }
        }

        const effectiveCurrent = existingEntry || entry;
        if (!isBranchScoped(user, effectiveCurrent.branch) || !isBranchScoped(user, entry.branch)) {
          return sendJson(res, 403, { ok: false, error: '他支部の授業予定は更新できません' });
        }

        if (user.role === 'teacher') {
          if (!isAssignedTeacher(user, effectiveCurrent)) {
            return sendJson(res, 403, { ok: false, error: '担当外の授業予定は更新できません' });
          }
          if (
            existingEntry?.branch &&
            entry.branch &&
            String(existingEntry.branch).trim() !== String(entry.branch).trim()
          ) {
            return sendJson(res, 403, { ok: false, error: '講師は授業の支部を変更できません' });
          }
          const nextTeacherName = entry.teacherName ?? existingEntry?.teacherName;
          const nextTeacherId = entry.teacherId ?? existingEntry?.teacherId;
          if (!isAssignedTeacher(user, { ...effectiveCurrent, teacherName: nextTeacherName, teacherId: nextTeacherId })) {
            return sendJson(res, 403, { ok: false, error: '担当講師を他の講師へ変更する権限がありません' });
          }
        }

        if (monthRows) {
          const merged = monthRows.map((r) =>
            r.scheduleId === entry.scheduleId ? { ...r, ...entry, isCustomized: true } : r
          );
          const conflicts = validateScheduleConflicts(merged, { travelBufferMin: 45 });
          if (conflicts.length > 0) {
            return sendJson(res, 409, {
              ok: false,
              error: `授業重複または移動時間不足のため保存できません: ${conflicts[0].message}`,
              conflicts,
            });
          }
        }

        const saved = await saveDoc('lesson_schedules', entry.scheduleId, {
          ...entry,
          isCustomized: true,
        });
        return sendJson(res, 200, { ok: true, entry: saved });
      }

      if (action === 'CREATE_DEFAULT_ASSIGNMENT') {
        if (!['hq', 'reception'].includes(user.role)) {
          return sendJson(res, 403, { ok: false, error: '基本授業割当を作成する権限がありません' });
        }
        const { assignment } = payload || {};
        if (!isBranchScoped(user, assignment?.branch)) {
          return sendJson(res, 403, { ok: false, error: '他支部の基本授業割当は作成できません' });
        }
        const { normalizeAssignment } = await import('../lib/schedule-engine.js');
        const existing = await listDocs('monthly_templates');
        const maxOrder = existing.reduce((m, x) => Math.max(m, Number(x.sortOrder || 0)), 0);
        const nextNum = existing.length + 1;
        const assignmentId = assignment?.assignmentId || `def_${String(nextNum).padStart(3, '0')}_${Date.now().toString().slice(-4)}`;
        const normalized = normalizeAssignment({
          ...assignment,
          assignmentId,
          sortOrder: Number(assignment?.sortOrder ?? maxOrder + 1),
          isActive: assignment?.isActive !== false,
        }, maxOrder);
        const saved = await saveDoc('monthly_templates', normalized.assignmentId, normalized);
        return sendJson(res, 200, { ok: true, assignment: saved });
      }

      if (action === 'UPDATE_DEFAULT_ASSIGNMENT') {
        if (!['hq', 'reception'].includes(user.role)) {
          return sendJson(res, 403, { ok: false, error: '基本授業割当を更新する権限がありません' });
        }
        const { assignment } = payload || {};
        if (!assignment?.assignmentId) {
          return sendJson(res, 400, { ok: false, error: 'assignmentIdが必要です' });
        }
        if (!isBranchScoped(user, assignment?.branch)) {
          return sendJson(res, 403, { ok: false, error: '他支部の基本授業割当は更新できません' });
        }
        const { normalizeAssignment } = await import('../lib/schedule-engine.js');
        const normalized = normalizeAssignment(assignment);
        const saved = await saveDoc('monthly_templates', normalized.assignmentId, normalized);
        return sendJson(res, 200, { ok: true, assignment: saved });
      }

      if (action === 'DELETE_DEFAULT_ASSIGNMENT') {
        if (!['hq', 'reception'].includes(user.role)) {
          return sendJson(res, 403, { ok: false, error: '基本授業割当を削除する権限がありません' });
        }
        const { assignmentId } = payload || {};
        if (!assignmentId) {
          return sendJson(res, 400, { ok: false, error: 'assignmentIdが必要です' });
        }
        await deleteDocById('monthly_templates', assignmentId);
        return sendJson(res, 200, { ok: true, deletedId: assignmentId });
      }

      if (action === 'UPDATE_STUDENT_QUOTA') {
        if (!['hq', 'reception'].includes(user.role)) {
          return sendJson(res, 403, { ok: false, error: '月間コマ数を変更する権限がありません' });
        }
        const { student } = payload || {};
        if (!student?.studentId) {
          return sendJson(res, 400, { ok: false, error: 'studentIdが必要です' });
        }
        if (!isBranchScoped(user, student?.branch)) {
          return sendJson(res, 403, { ok: false, error: '他支部の生徒コマ数は変更できません' });
        }
        const saved = await saveDoc('student_quotas', student.studentId, student);
        return sendJson(res, 200, { ok: true, student: saved });
      }

      if (action === 'CREATE_ABSENCE_REQUEST') {
        const { request } = payload || {};
        if (!request?.studentName || !request?.date) {
          return sendJson(res, 400, { ok: false, error: '生徒氏名と欠席日を指定してください' });
        }
        // Student/parent may only submit absence for themselves/linked child
        if (user.role === 'student') {
          const myName = user.linkedStudentName || user.kanjiName || user.name || '';
          if (!namesMatch(request.studentName, myName)) {
            return sendJson(res, 403, { ok: false, error: '他の生徒の欠席申請は作成できません' });
          }
        } else if (user.role === 'parent') {
          const students = await listDocs('student_quotas');
          const childNames = await resolveParentStudentNames(user, students);
          if (!childNames.some((cn) => namesMatch(request.studentName, cn))) {
            return sendJson(res, 403, { ok: false, error: '紐づいていない生徒の欠席申請は作成できません' });
          }
        } else if (!['hq', 'reception', 'teacher'].includes(user.role)) {
          return sendJson(res, 403, { ok: false, error: '欠席申請を作成する権限がありません' });
        }

        const absenceId = request?.absenceId || `abs_${Date.now()}`;
        const nowIso = new Date().toISOString();
        const absenceRecord = {
          ...request,
          absenceId,
          requestedBy: user.id,
          requestedByRole: user.role,
          createdAt: nowIso,
          status: request?.status || 'pending',
        };

        await runFirestoreTransaction(async (tx, db) => {
          if (tx && db) {
            if (request?.scheduleId) {
              const schRef = db.collection('lesson_schedules').doc(String(request.scheduleId));
              const schSnap = await tx.get(schRef);
              if (!schSnap.exists) {
                throw new Error('指定された授業IDが存在しません');
              }
              const schData = schSnap.data() || {};
              const reqStuId = String(request.studentId || '').trim();
              const schStuId = String(schData.studentId || '').trim();
              if (reqStuId && schStuId && reqStuId !== schStuId) {
                throw new Error('指定された授業の生徒と申請内容が一致しません');
              }
              if (schData.studentName && !namesMatch(schData.studentName, request.studentName)) {
                throw new Error('指定された授業の生徒氏名と申請内容が一致しません');
              }
              if (schData.date && String(schData.date) !== String(request.date)) {
                throw new Error('指定された授業の日付と申請日が一致しません');
              }
              if (request.timeSlot && schData.timeSlot && String(schData.timeSlot) !== String(request.timeSlot)) {
                throw new Error('指定された授業の時間帯と申請時間帯が一致しません');
              }
              if (['absent', 'cancelled', 'rescheduled'].includes(String(schData.status || ''))) {
                throw new Error('この授業は既に欠席・取消・振替処理済みです');
              }
              tx.set(
                schRef,
                { scheduleId: String(request.scheduleId), status: 'absent', isCustomized: true, updatedAt: nowIso },
                { merge: true }
              );
            }
            const absRef = db.collection('absence_requests').doc(absenceId);
            tx.set(absRef, { ...absenceRecord, id: absenceId, updatedAt: nowIso }, { merge: true });
          } else {
            if (request?.scheduleId) {
              const existingSch = await getDocById('lesson_schedules', String(request.scheduleId));
              if (!existingSch) {
                throw new Error('指定された授業IDが存在しません');
              }
              if (existingSch.studentName && !namesMatch(existingSch.studentName, request.studentName)) {
                throw new Error('指定された授業の生徒氏名と申請内容が一致しません');
              }
              if (existingSch.date && String(existingSch.date) !== String(request.date)) {
                throw new Error('指定された授業の日付と申請日が一致しません');
              }
              if (['absent', 'cancelled', 'rescheduled'].includes(String(existingSch.status || ''))) {
                throw new Error('この授業は既に欠席・取消・振替処理済みです');
              }
              await saveDoc('lesson_schedules', request.scheduleId, {
                scheduleId: request.scheduleId,
                status: 'absent',
                isCustomized: true,
              });
            }
            await saveDoc('absence_requests', absenceId, absenceRecord);
          }
        });

        const savedReq = absenceRecord;
        const accounts = await listDocs('accounts');
        const stuName = String(request?.studentName || '').trim();
        const tchName = String(request?.teacherName || '').trim();
        const brName = String(request?.branch || '').trim();

        const notifyAccountId = String(request?.notifyAccountId || 'AUTO_LINKED').trim();
        const linkedRecipients = accounts.filter((acc) => {
          if (acc.status === '無効') return false;
          if (notifyAccountId && notifyAccountId !== 'AUTO_LINKED') {
            return String(acc.id || acc.loginId) === notifyAccountId;
          }
          if (acc.lineFriendRegistered === false && !acc.lineUserId) return false;
          if (acc.role === 'hq') return true;
          if (acc.role === 'reception') {
            return !acc.branch || acc.branch === '全支部' || acc.branch === '本部' || acc.branch === brName;
          }
          if (acc.role === 'teacher') {
            return namesMatch(acc.linkedTeacherName || acc.kanjiName || acc.name, tchName);
          }
          if (acc.role === 'student' || acc.role === 'parent') {
            return namesMatch(acc.linkedStudentName || acc.kanjiName || acc.name, stuName);
          }
          return false;
        });

        const msgText = [
          '【GRIT指導学院】欠席申請のお知らせ',
          `生徒様：${request?.studentName || '-'}`,
          `日時：${request?.date || ''} (${request?.dayOfWeek || ''}) ${request?.timeSlot || ''}`,
          `支部・科目：${request?.branch || '-'} / ${request?.subject || '-'}`,
          `担当講師：${request?.teacherName || '未割当'}`,
          `欠席理由：${request?.reason || '記載なし'}`,
        ].join('\n');

        const accessToken = process.env.LINE_CHANNEL_ACCESS_TOKEN;
        const lineDeliveries = [];

        for (const rec of linkedRecipients) {
          const toId = String(rec.lineUserId || '').trim();
          const logId = `line_abs_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
          if (!toId) {
            lineDeliveries.push({
              accountId: rec.id || rec.loginId,
              name: rec.name,
              role: rec.role,
              lineUserId: '',
              status: 'skipped_no_line_id',
            });
            continue;
          }

          if (!accessToken) {
            await saveDoc('notification_logs', logId, {
              to: toId,
              recipientName: rec.name,
              recipientRole: rec.role,
              messages: [{ type: 'text', text: msgText }],
              meta: { type: 'absence_request', absenceId, studentName: stuName, teacherName: tchName },
              sentBy: user.id,
              status: 'simulated_no_token',
            });
            lineDeliveries.push({
              accountId: rec.id || rec.loginId,
              name: rec.name,
              role: rec.role,
              lineUserId: toId,
              status: 'simulated_no_token',
            });
          } else {
            const lineRes = await fetch('https://api.line.me/v2/bot/message/push', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${accessToken}`,
              },
              body: JSON.stringify({
                to: toId,
                messages: [{ type: 'text', text: msgText }],
              }),
            });
            const bodyText = await lineRes.text();
            await saveDoc('notification_logs', logId, {
              to: toId,
              recipientName: rec.name,
              recipientRole: rec.role,
              messages: [{ type: 'text', text: msgText }],
              meta: { type: 'absence_request', absenceId, studentName: stuName, teacherName: tchName },
              sentBy: user.id,
              status: lineRes.ok ? 'sent' : 'failed',
              httpStatus: lineRes.status,
              response: bodyText,
            });
            lineDeliveries.push({
              accountId: rec.id || rec.loginId,
              name: rec.name,
              role: rec.role,
              lineUserId: toId,
              status: lineRes.ok ? 'sent' : 'failed',
            });
          }
        }

        return sendJson(res, 200, {
          ok: true,
          absence: savedReq,
          lineDeliveries,
        });
      }

      if (action === 'SUBMIT_LESSON_REPORT') {
        if (!['teacher', 'hq'].includes(user.role)) {
          return sendJson(res, 403, { ok: false, error: '指導報告書の提出は講師または本部アカウントのみ可能です' });
        }

        const { report } = payload || {};
        const columns = Array.isArray(report?.columns)
          ? report.columns.filter((c) => String(c?.studentName || '').trim())
          : [];
        if (!report?.date || !report?.timeSlot || columns.length === 0) {
          return sendJson(res, 400, { ok: false, error: '日付・コマ・生徒氏名（1名以上）を入力してください' });
        }

        const endDt = getLessonEndDateTime(report.date, report.timeSlot);
        const deadlineDt = new Date(endDt.getTime() + 24 * 60 * 60 * 1000);
        const submittedAt = new Date().toISOString();
        const isLate = new Date(submittedAt).getTime() > deadlineDt.getTime();

        const accounts = await listDocs('accounts');
        const accessToken = process.env.LINE_CHANNEL_ACCESS_TOKEN;
        const savedReports = [];
        const lineDeliveries = [];

        for (let idx = 0; idx < columns.length; idx++) {
          const col = columns[idx];
          const stuName = String(col.studentName || '').trim();
          const reportId = `rep_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`;

          const record = {
            reportId,
            scheduleId: col.scheduleId || report.scheduleId || '',
            date: report.date,
            classType: report.classType || '通常CL',
            timeSlot: report.timeSlot,
            branch: report.branch || '',
            teacherName: report.teacherName || user.linkedTeacherName || user.name || '',
            submittedBy: user.id,
            submittedByRole: user.role,
            submittedAt,
            deadlineAt: deadlineDt.toISOString(),
            isLate,
            columnIndex: idx + 1,
            studentName: stuName,
            cl1Content: col.cl1Content || '',
            cl1Eval: col.cl1Eval || '',
            cl2Content: col.cl2Content || '',
            cl2Eval: col.cl2Eval || '',
            homework: col.homework || '',
            homeworkNextSlotNote: Boolean(col.homeworkNextSlotNote),
            homeworkStatus: col.homeworkStatus || '未',
            homeworkUnfinishedDetail: col.homeworkUnfinishedDetail || '',
            memoComment: col.memoComment || '',
            reportCheck: Boolean(col.reportCheck),
            substituteHandoverCheck: Boolean(col.substituteHandoverCheck),
            handoverStatus: col.substituteHandoverCheck ? 'hq_history' : 'normal',
            targetTransferTeacher: col.targetTransferTeacher || report.targetTransferTeacher || '',
            transferredToTeacher: '',
            transferredAt: '',
            transferredBy: '',
          };

          const saved = await saveDoc('lesson_reports', reportId, record);
          savedReports.push(saved);

          const recipients = accounts.filter((acc) => {
            if (acc.status === '無効') return false;
            if (acc.role === 'hq') return true;
            if (acc.role === 'student' || acc.role === 'parent') {
              return namesMatch(acc.linkedStudentName || acc.kanjiName || acc.name, stuName);
            }
            return false;
          });

          const msgText = [
            '【GRIT指導学院】指導報告書が提出されました',
            `生徒様：${stuName} さん`,
            `授業日・コマ：${record.date} ${record.timeSlot}（${record.classType}／${record.branch}支部）`,
            `担当講師：${record.teacherName}`,
            `CL内容①：${record.cl1Content || '-'}（評価：${record.cl1Eval || '-'}）`,
            `CL内容②：${record.cl2Content || '-'}（評価：${record.cl2Eval || '-'}）`,
            `宿題：${record.homework || '-'}（確認：${record.homeworkStatus}${record.homeworkUnfinishedDetail ? ' ' + record.homeworkUnfinishedDetail : ''}）`,
            `メモ・コメント：${record.memoComment || '-'}`,
          ].join('\n');

          for (const rec of recipients) {
            const toId = String(rec.lineUserId || '').trim();
            const logId = `line_rep_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
            const status = !toId ? 'recorded_in_portal' : accessToken ? 'sent' : 'simulated_no_token';

            let deliveryStatus = !toId ? 'recorded_in_portal' : accessToken ? 'sent' : 'simulated_no_token';
            let httpStatus = null;
            let responseBody = '';
            if (toId && accessToken) {
              const lineResp = await fetch('https://api.line.me/v2/bot/message/push', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: `Bearer ${accessToken}`,
                  'X-Line-Retry-Key': logId,
                },
                body: JSON.stringify({ to: toId, messages: [{ type: 'text', text: msgText }] }),
              });
              httpStatus = lineResp.status;
              responseBody = await lineResp.text();
              deliveryStatus = lineResp.ok ? 'sent' : 'failed';
            }

            await saveDoc('notification_logs', logId, {
              to: toId || rec.loginId,
              recipientName: rec.name,
              recipientRole: rec.role,
              messages: [{ type: 'text', text: msgText }],
              meta: { type: 'lesson_report', reportId, studentName: stuName },
              sentBy: user.id,
              status: deliveryStatus,
              ...(httpStatus !== null ? { httpStatus, response: responseBody } : {}),
            });

            lineDeliveries.push({
              accountId: rec.id || rec.loginId,
              name: rec.name,
              role: rec.role,
              status: deliveryStatus,
              status,
            });
          }
        }

        return sendJson(res, 200, {
          ok: true,
          reports: savedReports,
          lineDeliveries,
        });
      }

      if (action === 'TRANSFER_HANDOVER_TO_TEACHER') {
        if (!['hq', 'reception', 'teacher'].includes(user.role)) {
          return sendJson(res, 403, { ok: false, error: '代行引継の転送権限がありません' });
        }
        const { reportId, targetTeacherName, note = '' } = payload || {};
        const cleanTeacher = String(targetTeacherName || '').trim();
        if (!reportId || !cleanTeacher) {
          return sendJson(res, 400, { ok: false, error: '対象の指導報告書IDと転送先講師名を指定してください' });
        }

        const reports = await listDocs('lesson_reports');
        const targetReport = reports.find((r) => String(r.reportId || r.id) === String(reportId));
        if (!targetReport) {
          return sendJson(res, 404, { ok: false, error: '対象の指導報告書が見つかりません' });
        }

        const transferredAt = new Date().toISOString();
        const updatedReport = await saveDoc('lesson_reports', targetReport.reportId || targetReport.id, {
          ...targetReport,
          substituteHandoverCheck: true,
          handoverStatus: 'transferred',
          targetTransferTeacher: cleanTeacher,
          transferredToTeacher: cleanTeacher,
          transferredAt,
          transferredBy: user.id,
          transferNote: String(note || '').trim(),
        });

        const accounts = await listDocs('accounts');
        const teacherRecipients = accounts.filter(
          (acc) => acc.status !== '無効' && acc.role === 'teacher' && namesMatch(acc.linkedTeacherName || acc.kanjiName || acc.name, cleanTeacher)
        );

        const msgText = [
          '【GRIT指導学院】代行引継（指導報告書）が転送されました',
          `転送先講師：${cleanTeacher} 先生`,
          `生徒様：${updatedReport.studentName || '-'} さん`,
          `授業日・コマ：${updatedReport.date || ''} ${updatedReport.timeSlot || ''}（${updatedReport.branch || ''}支部）`,
          `担当・報告者：${updatedReport.teacherName || '-'}`,
          `CL内容①：${updatedReport.cl1Content || '-'}（評価：${updatedReport.cl1Eval || '-'}）`,
          `CL内容②：${updatedReport.cl2Content || '-'}（評価：${updatedReport.cl2Eval || '-'}）`,
          `宿題：${updatedReport.homework || '-'}（${updatedReport.homeworkStatus || '未'}）`,
          `メモ・コメント：${updatedReport.memoComment || '-'}`,
          note ? `転送補足：${note}` : '',
        ].filter(Boolean).join('\n');

        const accessToken = process.env.LINE_CHANNEL_ACCESS_TOKEN;
        const deliveries = [];
        for (const rec of teacherRecipients) {
          const toId = String(rec.lineUserId || '').trim();
          const logId = `line_ho_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
          const status = !toId ? 'recorded_in_portal' : accessToken ? 'sent' : 'simulated_no_token';
          if (toId && accessToken) {
            await fetch('https://api.line.me/v2/bot/message/push', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${accessToken}`,
              },
              body: JSON.stringify({ to: toId, messages: [{ type: 'text', text: msgText }] }),
            });
          }
          await saveDoc('notification_logs', logId, {
            to: toId || rec.loginId,
            recipientName: rec.name,
            recipientRole: rec.role,
            messages: [{ type: 'text', text: msgText }],
            meta: { type: 'handover_transfer', reportId: updatedReport.reportId, targetTeacherName: cleanTeacher },
            sentBy: user.id,
            status,
          });
          deliveries.push({ accountId: rec.id || rec.loginId, name: rec.name, status });
        }

        return sendJson(res, 200, {
          ok: true,
          report: updatedReport,
          deliveries,
        });
      }

      if (action === 'CONFIRM_RESCHEDULE') {
        if (!['hq', 'reception', 'teacher'].includes(user.role)) {
          return sendJson(res, 403, { ok: false, error: '振替確定を行う権限がありません' });
        }
        const { absenceId, rescheduledEntry, notifyAccountId = 'AUTO_LINKED' } = payload || {};
        if (!rescheduledEntry?.scheduleId || !rescheduledEntry?.date || !rescheduledEntry?.timeSlot) {
          return sendJson(res, 400, { ok: false, error: '振替先のscheduleId・日付・時間帯が必要です' });
        }
        if (!isBranchScoped(user, rescheduledEntry.branch)) {
          return sendJson(res, 403, { ok: false, error: '他支部の振替確定権限がありません' });
        }

        // Prevent duplicate rescheduling of the same absence request atomically
        const nowIso = new Date().toISOString();
        const txResult = await runFirestoreTransaction(async (tx, db) => {
          if (tx && db) {
            if (absenceId) {
              const absRef = db.collection('absence_requests').doc(String(absenceId));
              const absSnap = await tx.get(absRef);
              if (!absSnap.exists) {
                return { conflict: true, error: '対象の欠席申請が見つかりません' };
              }
              const absData = absSnap.data() || {};
              if (absData.status === 'rescheduled') {
                return { conflict: true, error: 'この欠席申請は既に振替確定済みです（二重振替を防止しました）' };
              }
              const absStuId = String(absData.studentId || '').trim();
              const resStuId = String(rescheduledEntry.studentId || '').trim();
              if (absStuId && resStuId && absStuId !== resStuId) {
                return { conflict: true, error: '振替先の生徒IDが元の欠席申請と一致しません' };
              }
              if (absData.studentName && rescheduledEntry.studentName && !namesMatch(absData.studentName, rescheduledEntry.studentName)) {
                return { conflict: true, error: '振替先の生徒氏名が元の欠席申請と一致しません' };
              }
              if (user.role === 'teacher' && !isAssignedTeacher(user, rescheduledEntry)) {
                return { conflict: true, error: '講師は自分が担当可能な授業枠のみ振替確定できます' };
              }
              const targetSchRef = db.collection('lesson_schedules').doc(String(rescheduledEntry.scheduleId));
              const targetSchSnap = await tx.get(targetSchRef);
              if (targetSchSnap.exists) {
                const curTarget = targetSchSnap.data() || {};
                const hasBookedStudent =
                  curTarget.studentName &&
                  String(curTarget.studentName).trim() !== '' &&
                  String(curTarget.studentName).trim() !== '空き' &&
                  curTarget.status !== 'absent' &&
                  curTarget.status !== 'cancelled' &&
                  !curTarget.isVacant;
                if (hasBookedStudent) {
                  return { conflict: true, error: '指定された振替先の授業枠は既に埋まっています' };
                }
              }
              tx.set(
                absRef,
                {
                  status: 'rescheduled',
                  rescheduledScheduleId: rescheduledEntry.scheduleId,
                  rescheduledAt: nowIso,
                  rescheduledBy: user.id,
                  updatedAt: nowIso,
                },
                { merge: true }
              );
            }
            const schRef = db.collection('lesson_schedules').doc(String(rescheduledEntry.scheduleId));
            tx.set(
              schRef,
              {
                ...rescheduledEntry,
                status: 'rescheduled',
                isCustomized: true,
                updatedAt: nowIso,
              },
              { merge: true }
            );
            return { conflict: false };
          }

          if (absenceId) {
            const allAbs = await listDocs('absence_requests', {}, { cacheTtlMs: 0 });
            const curAbs = allAbs.find((a) => String(a.absenceId || a.id) === String(absenceId));
            if (curAbs?.status === 'rescheduled') {
              return { conflict: true, error: 'この欠席申請は既に振替確定済みです（二重振替を防止しました）' };
            }
            await saveDoc('absence_requests', absenceId, {
              absenceId,
              status: 'rescheduled',
              rescheduledScheduleId: rescheduledEntry.scheduleId,
              rescheduledAt: nowIso,
              rescheduledBy: user.id,
            });
          }
          await saveDoc('lesson_schedules', rescheduledEntry.scheduleId, {
            ...rescheduledEntry,
            status: 'rescheduled',
            isCustomized: true,
          });
          return { conflict: false };
        });

        if (txResult?.conflict) {
          return sendJson(res, 409, { ok: false, error: txResult.error });
        }

        const accounts = await listDocs('accounts');
        const stuName = String(rescheduledEntry?.studentName || '').trim();
        const tchName = String(rescheduledEntry?.teacherName || '').trim();

        const recipients = accounts.filter((acc) => {
          if (acc.status === '無効') return false;
          if (notifyAccountId && notifyAccountId !== 'AUTO_LINKED') {
            return String(acc.id || acc.loginId) === String(notifyAccountId);
          }
          if (acc.lineFriendRegistered === false && !acc.lineUserId) return false;
          if (acc.role === 'teacher') {
            return namesMatch(acc.linkedTeacherName || acc.kanjiName || acc.name, tchName);
          }
          if (acc.role === 'student' || acc.role === 'parent') {
            return namesMatch(acc.linkedStudentName || acc.kanjiName || acc.name, stuName);
          }
          return false;
        });

        const msgText = [
          '【GRIT指導学院】振替授業確定のお知らせ',
          `生徒様：${stuName} 様`,
          `振替日時：${rescheduledEntry?.date || ''} ${rescheduledEntry?.timeSlot || ''}`,
          `支部：${rescheduledEntry?.branch || ''}`,
          `担当講師：${tchName} 先生`,
        ].join('\n');

        const accessToken = process.env.LINE_CHANNEL_ACCESS_TOKEN;
        const lineDeliveries = [];
        for (const rec of recipients) {
          const toId = String(rec.lineUserId || '').trim();
          const logId = `line_res_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
          const status = !toId ? 'friend_notified' : accessToken ? 'sent' : 'simulated_no_token';
          let resDeliveryStatus = !toId ? 'friend_notified' : accessToken ? 'sent' : 'simulated_no_token';
          let resHttpStatus = null;
          let resBody = '';
          if (toId && accessToken) {
            const lineResp = await fetch('https://api.line.me/v2/bot/message/push', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${accessToken}`,
                'X-Line-Retry-Key': logId,
              },
              body: JSON.stringify({ to: toId, messages: [{ type: 'text', text: msgText }] }),
            });
            resHttpStatus = lineResp.status;
            resBody = await lineResp.text();
            resDeliveryStatus = lineResp.ok ? 'sent' : 'failed';
          }
          await saveDoc('notification_logs', logId, {
            to: toId || rec.loginId,
            recipientName: rec.name,
            recipientRole: rec.role,
            messages: [{ type: 'text', text: msgText }],
            meta: { type: 'reschedule_confirmed', absenceId, scheduleId: rescheduledEntry?.scheduleId },
            sentBy: user.id,
            status: resDeliveryStatus,
            ...(resHttpStatus !== null ? { httpStatus: resHttpStatus, response: resBody } : {}),
          });
          lineDeliveries.push({ accountId: rec.id || rec.loginId, name: rec.name, role: rec.role, status: resDeliveryStatus });
        }

        await writeAuditLog({
          action: 'CONFIRM_RESCHEDULE',
          actorId: user.id,
          role: user.role,
          absenceId,
          scheduleId: rescheduledEntry.scheduleId,
          ip: getClientIp(req),
        });

        return sendJson(res, 200, { ok: true, lineDeliveries });
      }

      if (action === 'DISMISS_UNSUBMITTED_REPORT') {
        if (!['hq', 'reception'].includes(user.role)) {
          return sendJson(res, 403, { ok: false, error: '未提出リストの削除権限がありません' });
        }
        const { item } = payload || {};
        const studentName = String(item?.studentName || '').trim();
        const scheduleId = String(item?.scheduleId || '').trim();
        const date = String(item?.date || '').trim();
        const timeSlot = String(item?.timeSlot || '').trim();
        const branch = String(item?.branch || '').trim();
        if (!studentName || (!scheduleId && (!date || !timeSlot))) {
          return sendJson(res, 400, { ok: false, error: '削除対象の授業情報（生徒氏名・授業IDまたは日時）が不足しています' });
        }
        if (user.role === 'reception' && !isAllBranchReception(user)) {
          if (!branch || !isBranchScoped(user, branch)) {
            return sendJson(res, 403, { ok: false, error: '自担当支部以外の未提出リストは削除できません' });
          }
        }
        const rawKey = scheduleId ? `${scheduleId}::${studentName}` : `${date}::${timeSlot}::${studentName}`;
        const docId = `dismiss_${Buffer.from(rawKey).toString('base64url').slice(0, 80)}`;
        const saved = await saveDoc('dismissed_unsubmitted_reports', docId, {
          dismissId: docId,
          dismissKey: rawKey,
          scheduleId,
          date,
          timeSlot,
          branch,
          teacherName: String(item?.teacherName || '').trim(),
          studentName,
          subject: String(item?.subject || '').trim(),
          dismissedBy: user.id,
          dismissedRole: user.role,
          dismissedAt: new Date().toISOString(),
        });
        await writeAuditLog({
          action: 'DISMISS_UNSUBMITTED_REPORT',
          actorId: user.id,
          role: user.role,
          dismissId: docId,
          scheduleId,
          studentName,
          branch,
          ip: getClientIp(req),
        });
        return sendJson(res, 200, { ok: true, dismissed: saved });
      }

      if (action === 'DELETE_UNPAID_ENTRY') {
        if (!['hq', 'reception'].includes(user.role)) {
          return sendJson(res, 403, { ok: false, error: '未入金リストの削除権限がありません' });
        }
        const { unpaidId, billingId, studentName = '', yearMonth = '', branch = '' } = payload || {};
        const targetId = String(unpaidId || billingId || '').trim();
        if (!targetId) {
          return sendJson(res, 400, { ok: false, error: '削除対象の未入金IDが必要です' });
        }
        const existingUnpaid = await getDocById('unpaid_list', targetId);
        const targetBranch = String(existingUnpaid?.branch || branch || '').trim();
        if (user.role === 'reception' && !isAllBranchReception(user)) {
          if (!targetBranch || !isBranchScoped(user, targetBranch)) {
            return sendJson(res, 403, { ok: false, error: '自担当支部以外の未入金データは削除できません' });
          }
        }
        await deleteDocById('unpaid_list', targetId);
        await writeAuditLog({
          action: 'DELETE_UNPAID_ENTRY',
          actorId: user.id,
          role: user.role,
          unpaidId: targetId,
          studentName: String(existingUnpaid?.studentName || studentName || '').trim(),
          yearMonth: String(existingUnpaid?.yearMonth || yearMonth || '').trim(),
          branch: targetBranch,
          ip: getClientIp(req),
        });
        return sendJson(res, 200, { ok: true, deletedId: targetId });
      }

      if (action === 'BULK_DISMISS_UNSUBMITTED_REPORTS') {
        if (!['hq', 'reception'].includes(user.role)) {
          return sendJson(res, 403, { ok: false, error: '未提出リストの一括削除権限がありません' });
        }
        const { items = [] } = payload || {};
        if (!Array.isArray(items) || items.length === 0) {
          return sendJson(res, 400, { ok: false, error: '一括削除対象の未提出データがありません' });
        }
        if (user.role === 'reception' && !isAllBranchReception(user)) {
          const unauthorized = items.some((it) => !it?.branch || !isBranchScoped(user, it.branch));
          if (unauthorized) {
            return sendJson(res, 403, { ok: false, error: '自担当支部以外の未提出リストは一括削除できません' });
          }
        }
        const nowIso = new Date().toISOString();
        const docsToSave = [];
        for (const item of items) {
          const studentName = String(item?.studentName || '').trim();
          const scheduleId = String(item?.scheduleId || '').trim();
          const date = String(item?.date || '').trim();
          const timeSlot = String(item?.timeSlot || '').trim();
          const branch = String(item?.branch || '').trim();
          if (!studentName || (!scheduleId && (!date || !timeSlot))) continue;
          const rawKey = scheduleId ? `${scheduleId}::${studentName}` : `${date}::${timeSlot}::${studentName}`;
          const docId = `dismiss_${Buffer.from(rawKey).toString('base64url').slice(0, 80)}`;
          docsToSave.push({
            dismissId: docId,
            dismissKey: rawKey,
            scheduleId,
            date,
            timeSlot,
            branch,
            teacherName: String(item?.teacherName || '').trim(),
            studentName,
            subject: String(item?.subject || '').trim(),
            dismissedBy: user.id,
            dismissedRole: user.role,
            dismissedAt: nowIso,
          });
        }
        if (docsToSave.length > 0) {
          await batchSaveDocs('dismissed_unsubmitted_reports', docsToSave, 'dismissId');
        }
        await writeAuditLog({
          action: 'BULK_DISMISS_UNSUBMITTED_REPORTS',
          actorId: user.id,
          role: user.role,
          count: docsToSave.length,
          ip: getClientIp(req),
        });
        return sendJson(res, 200, { ok: true, count: docsToSave.length });
      }

      if (action === 'DELETE_STUDENT_QUOTA') {
        if (!['hq', 'reception'].includes(user.role)) {
          return sendJson(res, 403, { ok: false, error: '月間コマ数設定の削除権限がありません' });
        }
        const { studentId, studentName = '', branch = '' } = payload || {};
        const targetId = String(studentId || '').trim();
        const cleanName = String(studentName || '').trim();
        if (!targetId && !cleanName) {
          return sendJson(res, 400, { ok: false, error: '削除対象の生徒IDまたは生徒氏名が必要です' });
        }
        const existingStu = targetId ? await getDocById('student_quotas', targetId) : null;
        const targetBranch = String(existingStu?.branch || branch || '').trim();
        if (user.role === 'reception' && !isAllBranchReception(user)) {
          if (targetBranch && !isBranchScoped(user, targetBranch)) {
            return sendJson(res, 403, { ok: false, error: '自担当支部以外の生徒コマ数は削除できません' });
          }
        }
        if (existingStu && targetId) {
          await deleteDocById('student_quotas', targetId);
        }
        const dismissKey = `quota_hidden::${cleanName || targetId}`;
        const dismissDocId = `qdel_${Buffer.from(dismissKey).toString('base64url').slice(0, 80)}`;
        await saveDoc('deleted_quota_students', dismissDocId, {
          dismissId: dismissDocId,
          studentId: targetId,
          studentName: cleanName || String(existingStu?.name || '').trim(),
          branch: targetBranch,
          deletedBy: user.id,
          deletedRole: user.role,
          deletedAt: new Date().toISOString(),
        });
        await writeAuditLog({
          action: 'DELETE_STUDENT_QUOTA',
          actorId: user.id,
          role: user.role,
          studentId: targetId,
          studentName: cleanName || String(existingStu?.name || '').trim(),
          branch: targetBranch,
          ip: getClientIp(req),
        });
        return sendJson(res, 200, { ok: true, deletedId: targetId || dismissDocId });
      }

      return sendJson(res, 400, { ok: false, error: '未対応のactionです' });
    }

    return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
  } catch (err) {
    console.error('Schedules API error:', err);
    return sendJson(res, 500, { ok: false, error: err.message || 'サーバーエラー' });
  }
}
