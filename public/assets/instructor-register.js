const regForm = document.getElementById('instructor-register-form');
const regResult = document.getElementById('inst-register-result');

regForm.addEventListener('submit', async (e) => {
  e.preventDefault();

  const defaultSubjects = [
    ...document.querySelectorAll('#inst-subjects input[type="checkbox"]:checked'),
  ].map((cb) => cb.value);

  const lineLinkStatus = document.getElementById('inst-line-status').value;
  const lineUserId = document.getElementById('inst-line-user-id').value.trim() || null;

  if (lineLinkStatus === 'linked' && !lineUserId) {
    alert('「連携済」にする場合は LINE User ID を入力してください。');
    return;
  }

  const payload = {
    action: 'create_instructor',
    role: 'instructor',
    name: document.getElementById('inst-name').value.trim(),
    email: document.getElementById('inst-email').value.trim().toLowerCase(),
    employmentStatus: document.getElementById('inst-employment-status').value,
    approvalStatus: document.getElementById('inst-approval-status').value,
    defaultSubjects,
    lineLinkStatus,
    lineUserId,
    receiveHqInstructionPush: document.getElementById('inst-receive-hq-push').checked,
    contactFallbackNote: document.getElementById('inst-fallback-note').value.trim() || null,
    registrationSource: 'admin_invite',
  };

  try {
    const token = await window.currentUser.getIdToken();
    const res = await fetch('/api/accounts', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '講師登録に失敗しました');

    regResult.hidden = false;
    regResult.textContent = `講師を登録しました：${payload.name}（uid: ${data.uid}）`;
    regForm.reset();
    document.getElementById('inst-receive-hq-push').checked = true;
  } catch (err) {
    alert(err.message);
  }
});
