import { normalizeNameKey } from '../api/_utils.js';

export { normalizeNameKey };

export function parseBankCsv(csvText, { maxRows = 2000 } = {}) {
  const cleaned = String(csvText || '').replace(/^\uFEFF/, '').trim();
  if (!cleaned) return [];

  const lines = cleaned.split(/\r?\n/).filter((line) => line.trim() !== '');
  if (lines.length < 2) return [];
  if (lines.length - 1 > maxRows) {
    throw new Error(`CSVの行数が上限（${maxRows}行）を超えています`);
  }

  const splitCsvLine = (line) => {
    const result = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        result.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    result.push(cur.trim());
    return result;
  };

  const headers = splitCsvLine(lines[0]);
  return lines.slice(1).map((line, idx) => {
    const cols = splitCsvLine(line);
    const record = { rowIndex: idx + 2 };
    headers.forEach((h, i) => {
      record[h] = cols[i] ?? '';
    });
    return record;
  });
}

function getRowPaidAmount(row) {
  const rawPaid = String(
    row['入金額'] ?? row['引落額'] ?? row['振込額'] ?? row['paidAmount'] ?? '0'
  ).replace(/[,円\s]/g, '');
  const statusText = String(row['結果'] || row['ステータス'] || row['状態'] || '').trim();
  const isFailed = /残高不足|不能|未払|失敗|エラー|ng/i.test(statusText);
  const num = Number(rawPaid);
  if (!Number.isFinite(num) || num < 0) {
    throw new Error(`CSV行${row.rowIndex || ''}の入金額が不正です: ${rawPaid}`);
  }
  return {
    paidAmount: isFailed ? 0 : num,
    statusText,
    date: String(row['引落日'] || row['入金日'] || row['date'] || '').trim(),
  };
}

export function computePaymentEntryId(row, yearMonth = '') {
  const explicitTxId = String(
    row['取引番号'] || row['取引ID'] || row['明細番号'] || row['transactionId'] || row['txId'] || ''
  ).trim();
  if (explicitTxId) {
    return `tx_${yearMonth}_${explicitTxId}`;
  }
  const basis = [
    yearMonth,
    String(row['引落日'] || row['入金日'] || row['date'] || '').trim(),
    String(row['請求ID'] || row['billingId'] || '').trim(),
    String(row['生徒ID'] || row['studentId'] || '').trim(),
    normalizeNameKey(row['口座名義'] || row['生徒名'] || row['顧客名'] || row['名義'] || row['studentName'] || ''),
    String(row['入金額'] ?? row['引落額'] ?? row['振込額'] ?? row['paidAmount'] ?? '0').replace(/[,円\s]/g, ''),
    String(row['結果'] || row['ステータス'] || row['状態'] || '').trim(),
  ].join('|');
  return `row_${basis}`;
}

export function buildUnpaidListFromCsv(csvRows, billingRecords, options = {}) {
  const processedPaymentIds = options.processedPaymentIds instanceof Set ? options.processedPaymentIds : new Set();
  const yearMonth = String(options.yearMonth || billingRecords?.[0]?.yearMonth || '');
  const appliedPaymentIds = [];
  const duplicateRows = [];
  // Group bills by normalized name so duplicate names are never silently merged
  const billsByNameKey = new Map();
  for (const bill of billingRecords) {
    const k = normalizeNameKey(bill.studentName);
    if (!billsByNameKey.has(k)) billsByNameKey.set(k, []);
    billsByNameKey.get(k).push(bill);
  }

  const paidByBillingId = new Map();
  const unmatchedRows = [];

  for (const row of csvRows) {
    const paymentKey = computePaymentEntryId(row, yearMonth);
    if (processedPaymentIds.has(paymentKey)) {
      duplicateRows.push({
        rowIndex: row.rowIndex,
        paymentKey,
        reason: '既に取込済みの入金明細のため二重計上をスキップしました',
      });
      continue;
    }
    const explicitBillingId = String(row['請求ID'] || row['billingId'] || '').trim();
    const explicitStudentId = String(row['生徒ID'] || row['studentId'] || '').trim();
    const rawName =
      row['口座名義'] ||
      row['生徒名'] ||
      row['顧客名'] ||
      row['名義'] ||
      row['studentName'] ||
      '';
    const { paidAmount, statusText, date } = getRowPaidAmount(row);

    let matchedBills = [];
    if (explicitBillingId) {
      matchedBills = billingRecords.filter((b) => String(b.billingId || b.id) === explicitBillingId);
    } else if (explicitStudentId) {
      matchedBills = billingRecords.filter((b) => String(b.studentId || '') === explicitStudentId);
    } else if (rawName) {
      const nKey = normalizeNameKey(rawName);
      const candidates = billsByNameKey.get(nKey) || [];
      if (candidates.length === 1) {
        matchedBills = candidates;
      } else if (candidates.length > 1) {
        // Ambiguous duplicate name without studentId/billingId -> flag for manual review
        unmatchedRows.push({
          rowIndex: row.rowIndex,
          rawName,
          paidAmount,
          date,
          reason: '同姓同名または複数請求が一致するため自動確定せず確認対象としました',
        });
        continue;
      }
    }

    if (matchedBills.length === 0) {
      if (rawName || explicitBillingId || explicitStudentId || paidAmount > 0) {
        unmatchedRows.push({
          rowIndex: row.rowIndex,
          rawName: rawName || explicitBillingId || explicitStudentId,
          paidAmount,
          date,
          reason: '請求データに一致する対象が見つかりません',
        });
      }
      continue;
    }

    // Apply payment once to the matched billing record (or allocate sequentially if multiple)
    let remainingPayment = paidAmount;
    for (const targetBill of matchedBills) {
      const bId = String(targetBill.billingId || targetBill.id || `${targetBill.yearMonth}_${targetBill.studentId || normalizeNameKey(targetBill.studentName)}`);
      const billedAmount = Math.max(0, Number(targetBill.billedAmount) || 0);
      const prev = paidByBillingId.get(bId) || {
        paidAmount: 0,
        lastPaymentDate: '',
        rawStatus: statusText,
      };
      const alloc = matchedBills.length === 1 ? paidAmount : Math.min(remainingPayment, Math.max(0, billedAmount - prev.paidAmount));
      remainingPayment = Math.max(0, remainingPayment - alloc);

      paidByBillingId.set(bId, {
        paidAmount: prev.paidAmount + alloc,
        lastPaymentDate: date || prev.lastPaymentDate,
        rawStatus: statusText || prev.rawStatus,
      });
      if (alloc > 0 && !appliedPaymentIds.includes(paymentKey)) {
        appliedPaymentIds.push(paymentKey);
      }
    }
  }

  const unpaidList = [];
  const reconciledBilling = [];

  for (const bill of billingRecords) {
    const bId = String(bill.billingId || bill.id || `${bill.yearMonth}_${bill.studentId || normalizeNameKey(bill.studentName)}`);
    const billedAmount = Math.max(0, Number(bill.billedAmount) || 0);
    const matchInfo = paidByBillingId.get(bId) || {
      paidAmount: 0,
      lastPaymentDate: '',
      rawStatus: 'CSV未記載',
    };

    const unpaidAmount = Math.max(0, billedAmount - matchInfo.paidAmount);
    const paymentStatus =
      unpaidAmount === 0 && billedAmount > 0
        ? 'paid'
        : matchInfo.paidAmount > 0
          ? 'partial'
          : 'unpaid';

    const prevPaid = Math.max(0, Number(bill.paidAmount) || 0);
    const totalPaid = prevPaid + matchInfo.paidAmount;
    const finalUnpaidAmount = Math.max(0, billedAmount - totalPaid);
    const finalPaymentStatus =
      finalUnpaidAmount === 0 && billedAmount > 0
        ? 'paid'
        : totalPaid > 0
          ? 'partial'
          : 'unpaid';
    const prevHistory = Array.isArray(bill.changeHistory) ? bill.changeHistory : [];
    const nextHistory =
      matchInfo.paidAmount > 0
        ? [
            ...prevHistory,
            {
              changedAt: new Date().toISOString(),
              changedBy: options.actorId || 'system',
              reason: options.reason || '銀行CSV入金取込',
              previousPaidAmount: prevPaid,
              newPaidAmount: totalPaid,
              deltaAmount: matchInfo.paidAmount,
              previousUnpaidAmount: Math.max(0, billedAmount - prevPaid),
              newUnpaidAmount: finalUnpaidAmount,
            },
          ]
        : prevHistory;

    const updatedBill = {
      ...bill,
      billingId: bId,
      paidAmount: totalPaid,
      unpaidAmount: finalUnpaidAmount,
      paymentStatus: finalPaymentStatus,
      lastPaymentDate: matchInfo.lastPaymentDate || bill.lastPaymentDate || '',
      csvStatus: matchInfo.rawStatus,
      changeHistory: nextHistory,
    };

    reconciledBilling.push(updatedBill);

    if (finalUnpaidAmount > 0) {
      unpaidList.push({
        id: bId,
        billingId: bId,
        yearMonth: bill.yearMonth,
        studentId: bill.studentId || '',
        studentName: bill.studentName,
        branch: bill.branch || '',
        lineUserId: bill.lineUserId || '',
        billedAmount,
        paidAmount: totalPaid,
        unpaidAmount: finalUnpaidAmount,
        paymentStatus: finalPaymentStatus,
        csvStatus: matchInfo.rawStatus,
        lastPaymentDate: matchInfo.lastPaymentDate || bill.lastPaymentDate || '',
      });
    }
  }

  return { unpaidList, reconciledBilling, unmatchedRows, appliedPaymentIds, duplicateRows };
}
