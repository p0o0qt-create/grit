import { normalizeNameKey } from './name-utils.js';

export { normalizeNameKey };

export function parseBankCsv(csvText, { maxRows = 2000 } = {}) {
  const cleaned = String(csvText || '').replace(/^\uFEFF/, '');
  if (!cleaned.trim()) return [];

  // Parse records rather than splitting on newlines so quoted cells may contain commas/newlines.
  const records = [];
  let row = [];
  let cell = '';
  let inQuotes = false;
  let afterQuote = false;
  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') { cell += '"'; i++; }
        else { inQuotes = false; afterQuote = true; }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      if (cell.trim() !== '' || afterQuote) throw new Error(`CSVの${records.length + 1}行目に不正な引用符があります`);
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell.trim()); cell = ''; afterQuote = false;
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && cleaned[i + 1] === '\n') i++;
      row.push(cell.trim());
      if (row.some((v) => v !== '')) records.push(row);
      row = []; cell = ''; afterQuote = false;
      if (records.length > maxRows + 1) throw new Error(`CSVの行数が上限（${maxRows}行）を超えています`);
    } else {
      if (afterQuote && !/\s/.test(ch)) throw new Error(`CSVの${records.length + 1}行目に不正な引用符の後続文字があります`);
      if (!afterQuote) cell += ch;
    }
  }
  if (inQuotes) throw new Error('CSVの引用符が閉じられていません');
  row.push(cell.trim());
  if (row.some((v) => v !== '')) records.push(row);
  if (records.length < 2) return [];
  if (records.length - 1 > maxRows) throw new Error(`CSVの行数が上限（${maxRows}行）を超えています`);

  const headers = records[0].map((h) => h.trim());
  if (headers.some((h) => !h)) throw new Error('CSVのヘッダーに空の列名があります');
  if (new Set(headers).size !== headers.length) throw new Error('CSVのヘッダーに重複した列名があります');
  return records.slice(1).map((cols, idx) => {
    const record = { rowIndex: idx + 2 };
    headers.forEach((h, i) => { record[h] = cols[i] ?? ''; });
    return record;
  });
}

function getRowPaidAmount(row) {
  const rawPaid = String(
    row['入金額'] ?? row['引落額'] ?? row['振込額'] ?? row['paidAmount'] ?? '0'
  ).replace(/[,円\s]/g, '');
  const statusText = String(row['結果'] || row['ステータス'] || row['状態'] || '').trim();
  const isRefundOrCancel = /返金|取消|キャンセル|戻し|refund|cancel/i.test(statusText);
  const isFailed = !isRefundOrCancel && /残高不足|不能|未払|失敗|エラー|ng/i.test(statusText);
  const num = Number(rawPaid);
  if (!Number.isFinite(num)) {
    throw new Error(`CSV行${row.rowIndex || ''}の入金額が不正です: ${rawPaid}`);
  }
  const signedAmount = isFailed ? 0 : isRefundOrCancel ? -Math.abs(num) : num;
  return {
    paidAmount: signedAmount,
    isRefundOrCancel,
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
    `row:${row.rowIndex ?? ''}`,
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
  const processedPaymentIds = new Set(options.processedPaymentIds instanceof Set ? options.processedPaymentIds : []);
  const yearMonth = String(options.yearMonth || billingRecords?.[0]?.yearMonth || '');
  const appliedPaymentIds = [];
  const duplicateRows = [];
  const warnings = [];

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

    // Also reserve IDs within this CSV so repeated rows cannot be applied twice.
    processedPaymentIds.add(paymentKey);

    const explicitBillingId = String(row['請求ID'] || row['billingId'] || '').trim();
    const explicitStudentId = String(row['生徒ID'] || row['studentId'] || '').trim();
    const rawName =
      row['口座名義'] ||
      row['生徒名'] ||
      row['顧客名'] ||
      row['名義'] ||
      row['studentName'] ||
      '';
    const { paidAmount, isRefundOrCancel, statusText, date } = getRowPaidAmount(row);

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
      if (rawName || explicitBillingId || explicitStudentId || paidAmount !== 0) {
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

    let remainingPayment = paidAmount;
    for (const targetBill of matchedBills) {
      const bId = String(
        targetBill.billingId ||
          targetBill.id ||
          `${targetBill.yearMonth}_${targetBill.studentId || normalizeNameKey(targetBill.studentName)}`
      );
      const billedAmount = Math.max(0, Number(targetBill.billedAmount) || 0);
      const prev = paidByBillingId.get(bId) || {
        paidAmount: 0,
        lastPaymentDate: '',
        rawStatus: statusText,
        hasRefund: false,
      };
      const alloc = matchedBills.length === 1 ? paidAmount : remainingPayment;
      remainingPayment -= alloc;

      paidByBillingId.set(bId, {
        paidAmount: prev.paidAmount + alloc,
        lastPaymentDate: date || prev.lastPaymentDate,
        rawStatus: statusText || prev.rawStatus,
        hasRefund: prev.hasRefund || isRefundOrCancel,
      });
      if (alloc !== 0 && !appliedPaymentIds.includes(paymentKey)) {
        appliedPaymentIds.push(paymentKey);
      }
    }
  }

  const unpaidList = [];
  const reconciledBilling = [];
  const overpaymentList = [];

  for (const bill of billingRecords) {
    const bId = String(
      bill.billingId ||
        bill.id ||
        `${bill.yearMonth}_${bill.studentId || normalizeNameKey(bill.studentName)}`
    );
    const billedAmount = Math.max(0, Number(bill.billedAmount) || 0);
    const matchInfo = paidByBillingId.get(bId) || {
      paidAmount: 0,
      lastPaymentDate: '',
      rawStatus: 'CSV未記載',
      hasRefund: false,
    };

    const prevPaid = Math.max(0, Number(bill.paidAmount) || 0);
    const totalPaid = Math.max(0, prevPaid + matchInfo.paidAmount);
    const rawBalance = billedAmount - totalPaid;
    const finalUnpaidAmount = Math.max(0, rawBalance);
    const overpaymentAmount = Math.max(0, totalPaid - billedAmount);

    let finalPaymentStatus = 'unpaid';
    if (overpaymentAmount > 0) {
      finalPaymentStatus = 'overpaid';
      warnings.push({
        billingId: bId,
        studentName: bill.studentName,
        billedAmount,
        paidAmount: totalPaid,
        overpaymentAmount,
        message: `${bill.studentName}さんの入金額（¥${totalPaid.toLocaleString()}）が請求額（¥${billedAmount.toLocaleString()}）を ¥${overpaymentAmount.toLocaleString()} 超過しています`,
      });
      overpaymentList.push({
        billingId: bId,
        studentId: bill.studentId || '',
        studentName: bill.studentName,
        branch: bill.branch || '',
        billedAmount,
        paidAmount: totalPaid,
        overpaymentAmount,
      });
    } else if (finalUnpaidAmount === 0 && billedAmount > 0) {
      finalPaymentStatus = 'paid';
    } else if (matchInfo.hasRefund && totalPaid === 0 && billedAmount > 0) {
      finalPaymentStatus = 'refunded';
    } else if (totalPaid > 0) {
      finalPaymentStatus = 'partial';
    }

    const prevHistory = Array.isArray(bill.changeHistory) ? bill.changeHistory : [];
    const nextHistory =
      matchInfo.paidAmount !== 0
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
              overpaymentAmount,
            },
          ]
        : prevHistory;

    const updatedBill = {
      ...bill,
      billingId: bId,
      paidAmount: totalPaid,
      unpaidAmount: finalUnpaidAmount,
      overpaymentAmount,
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
        overpaymentAmount: 0,
        paymentStatus: finalPaymentStatus,
        csvStatus: matchInfo.rawStatus,
        lastPaymentDate: matchInfo.lastPaymentDate || bill.lastPaymentDate || '',
      });
    }
  }

  return {
    unpaidList,
    reconciledBilling,
    unmatchedRows,
    appliedPaymentIds,
    duplicateRows,
    overpaymentList,
    warnings,
  };
}
