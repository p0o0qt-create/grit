import {
  listDocs,
  batchSaveDocs,
  requireAuth,
  sendJson,
  writeAuditLog,
  getClientIp,
} from './_utils.js';
import { parseBankCsv, buildUnpaidListFromCsv } from '../lib/billing-csv.js';

const MAX_CSV_BYTES = 2 * 1024 * 1024; // 2MB

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
  }

  const auth = await requireAuth(req, ['hq', 'reception']);
  if (!auth.ok) {
    return sendJson(res, auth.status, { ok: false, error: auth.error, code: auth.code });
  }

  try {
    const { csvText, yearMonth = '2026-12', reason = '銀行CSV入金取込' } = req.body || {};
    if (!csvText || typeof csvText !== 'string') {
      return sendJson(res, 400, { ok: false, error: 'CSVテキストが空です' });
    }
    if (Buffer.byteLength(csvText, 'utf8') > MAX_CSV_BYTES) {
      return sendJson(res, 400, { ok: false, error: 'CSVファイルサイズが上限（2MB）を超えています' });
    }
    if (!/^\d{4}-\d{2}$/.test(String(yearMonth))) {
      return sendJson(res, 400, { ok: false, error: 'yearMonthはYYYY-MM形式で指定してください' });
    }

    const csvRows = parseBankCsv(csvText, { maxRows: 2000 });
    const existingBills = await listDocs('billing_records', { yearMonth }, { cacheTtlMs: 0 });
    let targetBills = existingBills;
    if (targetBills.length === 0) {
      const students = await listDocs('student_quotas', {}, { cacheTtlMs: 0 });
      targetBills = students
        .filter((s) => s.status === '在籍中')
        .map((s) => {
          const quota = s.overridesByMonth?.[yearMonth] ?? s.defaultMonthlyQuota ?? 4;
          return {
            billingId: `${yearMonth}_${s.studentId}`,
            yearMonth,
            studentId: s.studentId,
            studentName: s.name,
            branch: s.branch || '',
            billedAmount: Math.max(0, Number(quota) || 0) * 4000,
            paidAmount: 0,
            lineUserId: s.lineUserId || '',
            changeHistory: [],
          };
        });
    }
+    if (auth.user.role === 'reception') {
+      const recBr = String(auth.user.branch || '').trim();
+      const hasAllBr = Boolean(auth.user.allBranchesAccess) || recBr === '全支部' || recBr === '本部';
+      if (!hasAllBr) {
+        if (!recBr) {
+          return sendJson(res, 403, { ok: false, error: '担当支部が未設定のため銀行CSV取込を実行できません' });
+        }
+        targetBills = targetBills.filter((b) => String(b.branch || '').trim() === recBr);
+      }
    }

    const processedDocs = await listDocs('imported_payment_entries', { yearMonth }, { cacheTtlMs: 0 });
    const processedIds = new Set(processedDocs.map((d) => String(d.paymentId || d.id || '')));

    const { unpaidList, reconciledBilling, unmatchedRows, appliedPaymentIds, duplicateRows } = buildUnpaidListFromCsv(
      csvRows,
      targetBills,
      {
        processedPaymentIds: processedIds,
        yearMonth,
        actorId: auth.user.id,
        reason: String(reason || '銀行CSV入金取込').trim(),
      }
    );

    if (appliedPaymentIds.length > 0) {
      await batchSaveDocs(
        'imported_payment_entries',
        appliedPaymentIds.map((pid) => ({
          id: pid,
          paymentId: pid,
          yearMonth,
          importedBy: auth.user.id,
          importedAt: new Date().toISOString(),
        })),
        'paymentId'
      );
    }
    await batchSaveDocs('billing_records', reconciledBilling, 'billingId');
    await batchSaveDocs('unpaid_list', unpaidList, 'id');

    await writeAuditLog({
      action: 'BANK_CSV_IMPORTED',
      actorId: auth.user.id,
      actorRole: auth.user.role,
      yearMonth,
      importedRows: csvRows.length,
      unpaidCount: unpaidList.length,
      unmatchedCount: unmatchedRows.length,
      ip: getClientIp(req),
    });

    return sendJson(res, 200, {
      ok: true,
      importedRows: csvRows.length,
      unpaidCount: unpaidList.length,
      totalUnpaidAmount: unpaidList.reduce((acc, item) => acc + item.unpaidAmount, 0),
      unpaidList,
      reconciledBilling,
      unmatchedRows,
      duplicateCount: duplicateRows.length,
      duplicateRows,
    });
  } catch (err) {
    console.error('Import CSV error:', err);
    return sendJson(res, 400, { ok: false, error: err.message || 'CSVインポート処理に失敗しました' });
  }
}
