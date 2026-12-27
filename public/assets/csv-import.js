let parsedRows = [];
let currentBatchId = null;

const csvTypeEl = document.getElementById('csv-import-type');
const csvFileEl = document.getElementById('csv-file-input');
const previewBtn = document.getElementById('btn-csv-preview');
const commitBtn = document.getElementById('btn-csv-commit');
const summaryEl = document.getElementById('csv-import-summary');
const errorsEl = document.getElementById('csv-import-errors');

function splitCsvLine(line) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function parseCsvText(rawText) {
  const normalized = rawText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n').filter((l) => l.trim() !== '');
  if (lines.length < 2) return [];
  const headers = splitCsvLine(lines[0]);
  return lines.slice(1).map((line, idx) => {
    const cols = splitCsvLine(line);
    const row = { _rowNumber: idx + 2 };
    headers.forEach((h, i) => {
      row[h] = cols[i] ?? '';
    });
    return row;
  });
}

async function readCsvFile(file) {
  const buf = await file.arrayBuffer();
  const utf8Text = new TextDecoder('utf-8', { fatal: false }).decode(buf);
  if (utf8Text.includes('\uFFFD')) {
    return new TextDecoder('shift-jis').decode(buf);
  }
  return utf8Text;
}

async function callImportApi(dryRun) {
  const token = await window.currentUser.getIdToken();
  const res = await fetch('/api/import-csv', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      importType: csvTypeEl.value,
      batchId: currentBatchId,
      dryRun,
      rows: parsedRows,
    }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'CSV処理に失敗しました');
  return data;
}

previewBtn.addEventListener('click', async () => {
  const file = csvFileEl.files?.[0];
  if (!file) {
    alert('CSVファイルを選択してください。');
    return;
  }
  try {
    const text = await readCsvFile(file);
    parsedRows = parseCsvText(text);
    currentBatchId = `${csvTypeEl.value}_${Date.now()}`;

    const data = await callImportApi(true);
    summaryEl.hidden = false;
    summaryEl.textContent = `検証結果：全${data.total}件 / 有効${data.validCount}件 / エラー${data.errors.length}件`;

    if (data.errors.length > 0) {
      errorsEl.hidden = false;
      errorsEl.textContent = data.errors.map((e) => `${e.row}行目: ${e.message}`).join('\n');
      commitBtn.disabled = true;
    } else {
      errorsEl.hidden = true;
      commitBtn.disabled = data.validCount === 0;
    }
  } catch (err) {
    alert(err.message);
  }
});

commitBtn.addEventListener('click', async () => {
  if (!parsedRows.length || !currentBatchId) return;
  if (!confirm(`${parsedRows.length}件のCSVデータを確定取込します。よろしいですか？`)) return;
  try {
    const data = await callImportApi(false);
    summaryEl.hidden = false;
    summaryEl.textContent = `取込完了（batch: ${currentBatchId}）：反映${data.importedCount}件 / スキップ${data.skippedCount ?? 0}件`;
    commitBtn.disabled = true;
  } catch (err) {
    alert(err.message);
  }
});
