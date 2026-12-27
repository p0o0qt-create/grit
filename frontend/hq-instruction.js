// 状態管理・プレビュー・送信ロジック（Firebase Auth ID Token付与前提）
const state = {
  teachers: [], // { uid, name, lineLinkStatus, employmentStatus, receiveHqInstructionPush }
  currentVersion: 0,
};

const els = {
  form: document.getElementById('hq-instruction-form'),
  month: document.getElementById('inst-month'),
  category: document.getElementById('inst-category'),
  priority: document.getElementById('inst-priority'),
  deadline: document.getElementById('inst-deadline'),
  ackRequired: document.getElementById('inst-ack-required'),
  text: document.getElementById('inst-text'),
  charCount: document.getElementById('inst-text-count'),
  preview: document.getElementById('line-message-preview'),
  teacherBox: document.getElementById('teacher-selector-box'),
  teacherList: document.getElementById('teacher-list'),
  selectAllBtn: document.getElementById('btn-select-all-linked'),
  saveBtn: document.getElementById('btn-save-instruction'),
  resultArea: document.getElementById('inst-result-area'),
  versionBadge: document.getElementById('instruction-version-badge'),
};

const CATEGORY_LABELS = {
  general: '一般連絡',
  schedule_change: '日程・コマ変更',
  exam_prep: '定期テスト・受験対策',
  report_reminder: '指導報告書リマインド',
};

function isSendableTeacher(t) {
  return (
    t.employmentStatus !== 'leave' &&
    t.employmentStatus !== 'retired' &&
    t.lineLinkStatus === 'linked' &&
    t.receiveHqInstructionPush !== false
  );
}

function buildLinePreview() {
  const month = els.month.value || 'YYYY-MM';
  const category = CATEGORY_LABELS[els.category.value] || '連絡';
  const urgentPrefix = els.priority.value === 'urgent' ? '【至急】' : '';
  const deadlineLine = els.deadline.value ? `\n対応期限：${els.deadline.value}` : '';
  const body = els.text.value.trim() || '（本文を入力してください）';
  const footer = els.ackRequired.checked
    ? '※内容を確認のうえ、管理画面または返信にてご対応をお願いします。'
    : '※管理画面から最新スケジュールをご確認ください。';

  return `${urgentPrefix}【GRIT指導学院】${month} 月次スケジュール本部指示（${category}）${deadlineLine}\n\n${body}\n\n${footer}`;
}

function updatePreview() {
  els.charCount.textContent = String(els.text.value.length);
  els.preview.textContent = buildLinePreview();
}

export function renderTeacherList() {
  els.teacherList.innerHTML = '';
  state.teachers.forEach((t) => {
    const sendable = isSendableTeacher(t);
    const label = document.createElement('label');
    label.className = `teacher-item ${sendable ? '' : 'disabled'}`;

    const badge = sendable
      ? '<span class="tag-ok">連携済</span>'
      : t.lineLinkStatus !== 'linked'
        ? '<span class="tag-warn">LINE未連携</span>'
        : '<span class="tag-off">送信対象外</span>';

    label.innerHTML = `
      <input type="checkbox" name="teacherUid" value="${t.uid}" ${sendable ? 'checked' : 'disabled'} />
      <span>${t.name}</span>
      ${badge}
    `;
    els.teacherList.appendChild(label);
  });
}

function getSelectedTeacherUids() {
  const scope = document.querySelector('input[name="targetScope"]:checked').value;
  if (scope === 'all_assigned') {
    return state.teachers.filter(isSendableTeacher).map((t) => t.uid);
  }
  return [...document.querySelectorAll('input[name="teacherUid"]:checked')].map((el) => el.value);
}

async function getIdToken() {
  if (!window.currentUser) throw new Error('ログインが必要です');
  return window.currentUser.getIdToken();
}

async function saveInstructionOnly() {
  const payload = {
    action: 'save_hq_instruction',
    monthId: els.month.value,
    category: els.category.value,
    priority: els.priority.value,
    deadlineAt: els.deadline.value || null,
    acknowledgementRequired: els.ackRequired.checked,
    targetScope: document.querySelector('input[name="targetScope"]:checked').value,
    text: els.text.value.trim(),
  };

  if (!payload.monthId || !payload.text) {
    throw new Error('対象月と本部指示本文は必須です');
  }

  const token = await getIdToken();
  const res = await fetch('/api/schedules', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || '指示の保存に失敗しました');

  state.currentVersion = data.version;
  els.versionBadge.textContent = `v${data.version}（保存済）`;
  return data;
}

['input', 'change'].forEach((ev) => {
  [els.month, els.category, els.priority, els.deadline, els.ackRequired, els.text].forEach((el) => {
    el.addEventListener(ev, updatePreview);
  });
});

document.querySelectorAll('input[name="targetScope"]').forEach((radio) => {
  radio.addEventListener('change', (e) => {
    els.teacherBox.hidden = e.target.value !== 'selected_teachers';
  });
});

els.selectAllBtn.addEventListener('click', () => {
  els.teacherList.querySelectorAll('input[type="checkbox"]:not(:disabled)').forEach((cb) => {
    cb.checked = true;
  });
});

els.saveBtn.addEventListener('click', async () => {
  try {
    await saveInstructionOnly();
    els.resultArea.hidden = false;
    els.resultArea.textContent = '本部指示を保存しました（LINE未送信）。';
  } catch (err) {
    alert(err.message);
  }
});

els.form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const teacherUids = getSelectedTeacherUids();
  if (teacherUids.length === 0) {
    alert('送信可能な講師が選択されていません。');
    return;
  }
  if (!confirm(`${teacherUids.length}名の担当講師へLINEを送信します。よろしいですか？`)) {
    return;
  }

  try {
    const saved = await saveInstructionOnly();
    const token = await getIdToken();
    const res = await fetch('/api/line-push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        type: 'schedule_hq_instruction',
        monthId: els.month.value,
        version: saved.version,
        teacherUids,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'LINE送信に失敗しました');

    const sent = data.results.filter((r) => r.status === 'sent').length;
    const alreadySent = data.results.filter((r) => r.status === 'already_sent').length;
    const skipped = data.results.filter((r) => r.status === 'skipped_unlinked').length;
    const failed = data.results.filter((r) => r.status === 'failed').length;

    els.resultArea.hidden = false;
    els.resultArea.textContent = `送信完了（v${saved.version}）：送信成功 ${sent}名 / 既送 ${alreadySent}名 / 未連携スキップ ${skipped}名 / 失敗 ${failed}名`;
  } catch (err) {
    alert(err.message);
  }
});

updatePreview();
