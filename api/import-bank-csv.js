import {
  listDocs,
  batchSaveDocs,
  getFirestoreDb,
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
    const currentDate = new Date();
    const defaultYearMonth = `${currentDate.getFullYear()}-${String(currentDate.getMonth() + 1).padStart(2, '0')}`;
    const { csvText, yearMonth = defaultYearMonth, reason = '銀行CSV入金取込', previewOnly = false } = req.body || {};
    if (!csvText || typeof csvText !== 'string') {
      return sendJson(res, 400, { ok: false, error: 'CSVテキストが空です' });
    }
    if (Buffer.byteLength(csvText, 'utf8') > MAX_CSV_BYTES) {
      return sendJson(res, 400, { ok: false, error: 'CSVファイルサイズが上限（2MB）を超えています' });
    }
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(yearMonth))) {
      return sendJson(res, 400, { ok: false, error: 'yearMonthはYYYY-MM形式で指定してください' });
    }

    const recBr = String(auth.user.branch || '').trim();
    const hasAllBr = Boolean(auth.user.allBranchesAccess) || recBr === '全支部';
    if (auth.user.role === 'reception' && !hasAllBr && !recBr) {
      return sendJson(res, 403, { ok: false, error: '担当支部が未設定のため銀行CSV取込を実行できません' });
    }

    const csvRows = parseBankCsv(csvText, { maxRows: 2000 });
    const existingBills = await listDocs('billing_records', { yearMonth }, { cacheTtlMs: 0 });
    const students = existingBills.length === 0 ? await listDocs('student_quotas', {}, { cacheTtlMs: 0 }) : [];
    const processedDocs = await listDocs('imported_payment_entries', { yearMonth }, { cacheTtlMs: 0 });

    const computeReconciliation = (billsSource, processedSource) => {
      let targetBills = billsSource;
      if (targetBills.length === 0) {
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
      if (auth.user.role === 'reception' && !hasAllBr) {
        targetBills = targetBills.filter((b) => String(b.branch || '').trim() === recBr);
      }
      const processedIds = new Set(processedSource.map((d) => String(d.paymentId || d.id || '')));
      return buildUnpaidListFromCsv(csvRows, targetBills, {
        processedPaymentIds: processedIds,
        yearMonth,
        actorId: auth.user.id,
        reason: String(reason || '銀行CSV入金取込').trim(),
      });
    };

    const initialResult = computeReconciliation(existingBills, processedDocs);
    if (previewOnly) {
      return sendJson(res, 200, {
        ok: true,
        preview: true,
        importedRows: csvRows.length,
        unpaidCount: initialResult.unpaidList.length,
        totalUnpaidAmount: initialResult.unpaidList.reduce((acc, item) => acc + item.unpaidAmount, 0),
        unpaidList: initialResult.unpaidList,
        unmatchedRows: initialResult.unmatchedRows,
        duplicateCount: initialResult.duplicateRows.length,
        duplicateRows: initialResult.duplicateRows,
        overpaymentList: initialResult.overpaymentList || [],
        warnings: initialResult.warnings || [],
      });
    }

    let finalResult = initialResult;
    const db = getFirestoreDb();
    if (db) {
      finalResult = await db.runTransaction(async (tx) => {
        const billSnap = await tx.get(db.collection('billing_records').where('yearMonth', '==', yearMonth));
        const txBills = billSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
        const procSnap = await tx.get(db.collection('imported_payment_entries').where('yearMonth', '==', yearMonth));
        const txProcessed = procSnap.docs.map((d) => ({ id: d.id, ...d.data() }));

        const computed = computeReconciliation(txBills.length > 0 ? txBills : existingBills, txProcessed);
        const nowIso = new Date().toISOString();

        for (const pid of computed.appliedPaymentIds) {
          tx.set(
            db.collection('imported_payment_entries').doc(pid),
            {
              id: pid,
              paymentId: pid,
              yearMonth,
              importedBy: auth.user.id,
              importedAt: nowIso,
            },
            { merge: true }
          );
        }
        for (const b of computed.reconciledBilling) {
          const bid = String(b.billingId || b.id);
          tx.set(db.collection('billing_records').doc(bid), { ...b, id: bid, updatedAt: nowIso }, { merge: true });
        }
        for (const u of computed.unpaidList) {
          const uid = String(u.id || u.billingId);
          tx.set(db.collection('unpaid_list').doc(uid), { ...u, id: uid, updatedAt: nowIso }, { merge: true });
        }
        return computed;
      });
    } else {
      if (finalResult.appliedPaymentIds.length > 0) {
        await batchSaveDocs(
          'imported_payment_entries',
          finalResult.appliedPaymentIds.map((pid) => ({
            id: pid,
            paymentId: pid,
            yearMonth,
            importedBy: auth.user.id,
            importedAt: new Date().toISOString(),
          })),
          'paymentId'
        );
      }
      await batchSaveDocs('billing_records', finalResult.reconciledBilling, 'billingId');
      await batchSaveDocs('unpaid_list', finalResult.unpaidList, 'id');
    }

    await writeAuditLog({
      action: 'BANK_CSV_IMPORTED',
      actorId: auth.user.id,
      actorRole: auth.user.role,
      yearMonth,
      importedRows: csvRows.length,
      unpaidCount: finalResult.unpaidList.length,
      overpaymentCount: (finalResult.overpaymentList || []).length,
      unmatchedCount: finalResult.unmatchedRows.length,
      ip: getClientIp(req),
    });

    return sendJson(res, 200, {
      ok: true,
      importedRows: csvRows.length,
      unpaidCount: finalResult.unpaidList.length,
      totalUnpaidAmount: finalResult.unpaidList.reduce((acc, item) => acc + item.unpaidAmount, 0),
      unpaidList: finalResult.unpaidList,
      reconciledBilling: finalResult.reconciledBilling,
      unmatchedRows: finalResult.unmatchedRows,
      duplicateCount: finalResult.duplicateRows.length,
      duplicateRows: finalResult.duplicateRows,
      overpaymentList: finalResult.overpaymentList || [],
      warnings: finalResult.warnings || [],
    });
  } catch (err) {
    console.error('Import CSV error:', err);
    return sendJson(res, 400, { ok: false, error: err.message || 'CSVインポート処理に失敗しました' });
  }
}
