import crypto from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';

const ALLOWED_ROLES = new Set(['hq', '本部', 'reception']);
const ALLOWED_TYPES = new Set(['instructors_csv', 'schedules_csv', 'bank_csv']);
const LINE_USER_ID_REGEX = /^U[0-9a-fA-F]{32}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MONTH_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;

function rowFingerprint(type, row) {
  const clean = { ...row };
  delete clean._rowNumber;
  return crypto.createHash('sha256').update(`${type}:${JSON.stringify(clean)}`).digest('hex').slice(0, 24);
}

function validateRows(importType, rows) {
  const valid = [];
  const errors = [];

  rows.forEach((row, i) => {
    const lineNo = row._rowNumber ?? i + 2;

    if (importType === 'instructors_csv') {
      const name = String(row.name || '').trim();
      const email = String(row.email || '').trim().toLowerCase();
      const employmentStatus = String(row.employmentStatus || 'active').trim();
      const lineLinkStatus = String(row.lineLinkStatus || 'unlinked').trim();
      const lineUserId = String(row.lineUserId || '').trim();

      if (!name) return errors.push({ row: lineNo, message: 'name が必須です' });
      if (!EMAIL_REGEX.test(email)) return errors.push({ row: lineNo, message: 'email が不正です' });
      if (!['active', 'leave', 'retired'].includes(employmentStatus)) {
        return errors.push({ row: lineNo, message: 'employmentStatus が不正です' });
      }
      if (lineUserId && !LINE_USER_ID_REGEX.test(lineUserId)) {
        return errors.push({ row: lineNo, message: 'lineUserId の形式が不正です' });
      }
      if (lineLinkStatus === 'linked' && !lineUserId) {
        return errors.push({ row: lineNo, message: '連携済には lineUserId が必要です' });
      }

      const defaultSubjects = String(row.defaultSubjects || '')
        .split(/[|;／]/)
        .map((s) => s.trim())
        .filter(Boolean);

      valid.push({
        lineNo,
        fingerprint: rowFingerprint(importType, row),
        data: {
          role: 'instructor',
          name,
          email,
          employmentStatus,
          approvalStatus: ['pending', 'approved', 'rejected', 'suspended'].includes(row.approvalStatus)
            ? row.approvalStatus
            : 'approved',
          defaultSubjects,
          lineLinkStatus: lineUserId ? lineLinkStatus : 'unlinked',
          lineUserId: lineUserId || null,
          receiveHqInstructionPush: String(row.receiveHqInstructionPush ?? 'true').toLowerCase() !== 'false',
          contactFallbackNote: String(row.contactFallbackNote || '').trim() || null,
          registrationSource: 'csv_import',
        },
      });
      return;
    }

    if (importType === 'schedules_csv') {
      const monthId = String(row.monthId || '').trim();
      const teacherUid = String(row.teacherUid || '').trim();
      const subject = String(row.subject || '').trim();
      if (!MONTH_REGEX.test(monthId)) return errors.push({ row: lineNo, message: 'monthId は YYYY-MM 必須' });
      if (!teacherUid) return errors.push({ row: lineNo, message: 'teacherUid が必須です' });
      if (!subject) return errors.push({ row: lineNo, message: 'subject が必須です' });

      valid.push({
        lineNo,
        fingerprint: rowFingerprint(importType, row),
        data: {
          monthId,
          teacherUid,
          subject,
          slot: String(row.slot || '').trim(),
          studentName: String(row.studentName || '').trim(),
        },
      });
      return;
    }

    if (importType === 'bank_csv') {
      const txDate = String(row.date || '').trim();
      const amount = Number(String(row.amount || '').replace(/[,円]/g, ''));
      const holderKana = String(row.holderNameKana || '').trim();
      if (!txDate || !Number.isFinite(amount) || amount <= 0) {
        return errors.push({ row: lineNo, message: 'date または amount が不正です' });
      }
      valid.push({
        lineNo,
        fingerprint: rowFingerprint(importType, row),
        data: { txDate, amount, holderNameKana: holderKana },
      });
    }
  });

  return { valid, errors };
}

export async function handleImportCsv(req, res, { db, actor }) {
  if (!actor?.uid || !ALLOWED_ROLES.has(actor.role)) {
    return res.status(403).json({ error: 'CSV取込の権限がありません' });
  }

  const importType = String(req.body?.importType || '');
  const batchId = String(req.body?.batchId || '').trim();
  const dryRun = Boolean(req.body?.dryRun);
  const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];

  if (!ALLOWED_TYPES.has(importType)) {
    return res.status(400).json({ error: '未対応の取込種別です' });
  }
  if (!batchId || rows.length === 0 || rows.length > 1000) {
    return res.status(400).json({ error: 'batchId または rows（1〜1000件）が不正です' });
  }

  const { valid, errors } = validateRows(importType, rows);
  if (dryRun) {
    return res.status(200).json({
      ok: true,
      dryRun: true,
      total: rows.length,
      validCount: valid.length,
      errors,
    });
  }
  if (errors.length > 0) {
    return res.status(400).json({ error: 'エラー行があるため確定取込できません', errors });
  }

  let importedCount = 0;
  let skippedCount = 0;

  for (const item of valid) {
    const dedupRef = db.collection('csvImportRecords').doc(`${importType}_${item.fingerprint}`);
    const existing = await dedupRef.get();
    if (existing.exists) {
      skippedCount += 1;
      continue;
    }

    if (importType === 'instructors_csv') {
      const q = await db.collection('accounts').where('email', '==', item.data.email).limit(1).get();
      const targetRef = q.empty ? db.collection('accounts').doc() : q.docs[0].ref;
      await targetRef.set(
        { ...item.data, updatedBy: actor.uid, updatedAt: FieldValue.serverTimestamp() },
        { merge: true }
      );
    } else if (importType === 'schedules_csv') {
      await db.collection('monthlyScheduleAssignments').add({
        ...item.data,
        batchId,
        importedBy: actor.uid,
        createdAt: FieldValue.serverTimestamp(),
      });
    } else if (importType === 'bank_csv') {
      await db.collection('bankTransactions').add({
        ...item.data,
        reconciled: false,
        batchId,
        importedBy: actor.uid,
        createdAt: FieldValue.serverTimestamp(),
      });
    }

    await dedupRef.set({
      importType,
      batchId,
      importedBy: actor.uid,
      createdAt: FieldValue.serverTimestamp(),
    });
    importedCount += 1;
  }

  return res.status(200).json({
    ok: true,
    dryRun: false,
    batchId,
    importedCount,
    skippedCount,
  });
}
