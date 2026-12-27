/**
 * デフォルト昇降順: 日付 → 支部 → コマ → 担当講師
 */
export function sortMonthlySchedules(rows) {
  return [...rows].sort((a, b) => {
    // 1. 日付 (YYYY-MM-DD 昇順)
    const dateA = String(a.date || '');
    const dateB = String(b.date || '');
    if (dateA !== dateB) return dateA.localeCompare(dateB, 'ja');

    // 2. 支部 (昇順)
    const branchA = String(a.branch || '');
    const branchB = String(b.branch || '');
    if (branchA !== branchB) return branchA.localeCompare(branchB, 'ja');

    // 3. コマ (数値・時刻が混在しても自然順で比較)
    const slotA = String(a.slot || '');
    const slotB = String(b.slot || '');
    const slotDiff = slotA.localeCompare(slotB, 'ja', { numeric: true });
    if (slotDiff !== 0) return slotDiff;

    // 4. 担当講師 (昇順)
    const teacherA = String(a.teacherName || a.teacherUid || '');
    const teacherB = String(b.teacherName || b.teacherUid || '');
    return teacherA.localeCompare(teacherB, 'ja');
  });
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * 色分けなしで描画し、日付単位で背景色を交互に付与
 */
export function renderMonthlyScheduleTable(tbody, rawRows) {
  const rows = sortMonthlySchedules(rawRows);
  tbody.innerHTML = '';

  let prevDate = null;
  let isOddDate = false;

  rows.forEach((row) => {
    const currentDate = String(row.date || '');
    const isNewDate = currentDate !== prevDate;

    if (isNewDate) {
      if (prevDate !== null) {
        isOddDate = !isOddDate;
      }
      prevDate = currentDate;
    }

    const tr = document.createElement('tr');
    tr.className = isOddDate ? 'date-band-odd' : 'date-band-even';
    if (isNewDate && rows[0] !== row) {
      tr.classList.add('date-group-start');
    }

    tr.innerHTML = `
      <td>${escapeHtml(row.date || '')}</td>
      <td>${escapeHtml(row.branch || '')}</td>
      <td>${escapeHtml(row.slot || '')}</td>
      <td>${escapeHtml(row.teacherName || '')}</td>
      <td>${escapeHtml(row.studentName || '')}</td>
      <td>${escapeHtml(row.subject || '')}</td>
    `;
    tbody.appendChild(tr);
  });
}
