function escapeHtml(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeJapaneseMobileInput(value) {
  const raw = String(value || '').trim()
    .replace(/[０-９]/g, (digit) => String.fromCharCode(digit.charCodeAt(0) - 0xFEE0));
  const compact = raw.replace(/[\s().-]/g, '');
  if (/^\+[1-9]\d{7,14}$/.test(compact)) return compact;
  if (/^0[789]0\d{8}$/.test(compact)) return `+81${compact.slice(1)}`;
  return raw;
}

// Convert domestic Japanese mobile numbers when the user leaves either HQ phone field.
document.addEventListener('focusout', (event) => {
  const input = event.target;
  if (input?.matches?.('[data-acc-phone], #newAccPhoneNumber')) {
    input.value = normalizeJapaneseMobileInput(input.value);
  }
});

    let authToken = '';
    let currentUser = null;
    let lineLiff = null;
    let lineAuthReady = false;
    let pendingHqSmsChallenge = '';

    async function getFreshLineIdToken() {
      if (!lineAuthReady || !lineLiff || !lineLiff.isLoggedIn()) throw new Error('LINE認証の準備ができていません。LINEからアクセスし直してください。');
      const token = lineLiff.getIDToken();
      if (!token) throw new Error('LINE認証トークンを取得できません。LINEログインをやり直してください。');
      return token;
    }

    async function initializeLineAuth() {
      const status = document.getElementById('lineAuthStatus');
      try {
        if (!window.liff) throw new Error('LINE LIFF SDKを読み込めませんでした。通信環境を確認してください。');
        const cfgRes = await fetch('/api/line-auth');
        const cfg = await cfgRes.json();
        if (!cfgRes.ok || !cfg.liffId) throw new Error(cfg.error || 'LINE LIFF設定がありません。管理者へお問い合わせください。');
        lineLiff = window.liff;
        await lineLiff.init({ liffId: cfg.liffId });
        if (!lineLiff.isLoggedIn()) {
          if (status) status.textContent = 'LINEログインへ移動します…';
          lineLiff.login({ redirectUri: window.location.href });
          return;
        }
        const token = lineLiff.getIDToken();
        if (!token) throw new Error('LINE IDトークンを取得できません。LINEログインをやり直してください。');
        lineAuthReady = true;
        if (status) { status.style.color = '#2f855a'; status.textContent = 'LINEログイン済み（送信時にサーバー側で本人確認します）'; }
      } catch (err) {
        lineAuthReady = false;
        if (status) { status.style.color = '#c53030'; status.textContent = err?.message || 'LINE認証に失敗しました。'; }
      }
    }
    initializeLineAuth();
    let state = {
      yearMonth: '2026-12',
      templates: [],
      students: [],
      teachers: [],
      schedules: [],
      absences: [],
      unpaidList: [],
      reports: [],
      unsubmittedReports: [],
      accounts: [],
    };

    const apiFetch = async (url, options = {}) => {
      try {
        const res = await fetch(url, {
          ...options,
          headers: {
            'Content-Type': 'application/json',
            ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
            ...(options.headers || {}),
          },
        });
        const text = await res.text();
        let data = {};
        try {
          data = text ? JSON.parse(text) : {};
        } catch {
          return {
            ok: false,
            status: res.status,
            error: `サーバー応答の解析に失敗しました（HTTP ${res.status}）`,
          };
        }
        if (res.status === 401 && authToken && !url.includes('/api/login')) {
          handleSessionExpired(data.error || 'セッションの有効期限が切れました。再度ログインしてください。');
          return { ...data, ok: false, status: 401, error: data.error || '再ログインが必要です' };
        }
        if (res.status === 403 && data.code === 'PASSWORD_CHANGE_REQUIRED' && authToken) {
          openPasswordChangeScreen(true);
          return { ...data, ok: false, status: 403 };
        }
        if (!res.ok && data.ok === undefined) {
          return { ...data, ok: false, status: res.status, error: data.error || `HTTP ${res.status} エラー` };
        }
        return data;
      } catch (err) {
        return {
          ok: false,
          error: err?.message || 'ネットワーク通信エラーが発生しました',
        };
      }
    };

    // Tabs
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
        document.querySelectorAll('.tab-panel').forEach((p) => {
          p.classList.remove('active');
          p.style.display = 'none';
        });
        btn.classList.add('active');
        const targetPanel = document.getElementById(btn.dataset.tab);
        if (targetPanel) {
          targetPanel.classList.add('active');
          targetPanel.style.display = 'block';
        }
        if (btn.dataset.tab === 'tab-roles') {
          await loadAccounts();
          syncDeleteAccountFormOptions();
        }
        if (btn.dataset.tab === 'tab-reports') {
          renderReportsWorkspace();
        }
      });
    });

    const SESSION_STORAGE_KEY = 'grit_session_v1';
    let lastLoginPasswordCache = '';

    function saveSessionToStorage(token, account, storageType = '') {
      try {
        sessionStorage.setItem(
          SESSION_STORAGE_KEY,
          JSON.stringify({ token, account, storage: storageType, savedAt: Date.now() })
        );
      } catch {
        // ignore storage quota/private mode errors
      }
    }

    function clearSessionFromStorage() {
      try {
        sessionStorage.removeItem(SESSION_STORAGE_KEY);
      } catch {
        // ignore
      }
    }

    function resetToLoggedOutView(noticeMessage = '') {
      authToken = '';
      currentUser = null;
      lastLoginPasswordCache = '';
      pendingHqSmsChallenge = '';
      document.getElementById('hqSmsPanel')?.classList.add('hidden');
      clearSessionFromStorage();

      document.getElementById('userBadge').textContent = '未ログイン';
      document.getElementById('logoutBtn')?.classList.add('hidden');
      document.getElementById('headerChangePwBtn')?.classList.add('hidden');
      document.getElementById('workspaceSection')?.classList.add('hidden');
      document.getElementById('rolePortalSection')?.classList.add('hidden');
      document.getElementById('forcePasswordChangeSection')?.classList.add('hidden');
      document.getElementById('loginSection')?.classList.remove('hidden');
      document.getElementById('firstTimeRegistrationSection')?.classList.remove('hidden');

      const pwInp = document.getElementById('passwordInput');
      if (pwInp) pwInp.value = '';
      const msgEl = document.getElementById('loginMsg');
      if (msgEl) {
        msgEl.style.color = '#c53030';
        msgEl.textContent = noticeMessage;
      }
    }

    function handleSessionExpired(message) {
      resetToLoggedOutView(message || 'セッションが無効になりました。再度ログインしてください。');
    }

    function openPasswordChangeScreen(forced = false) {
      document.getElementById('loginSection')?.classList.add('hidden');
      document.getElementById('firstTimeRegistrationSection')?.classList.add('hidden');
      document.getElementById('workspaceSection')?.classList.add('hidden');
      document.getElementById('rolePortalSection')?.classList.add('hidden');
      document.getElementById('forcePasswordChangeSection')?.classList.remove('hidden');

      const titleEl = document.getElementById('pwChangeTitle');
      const descEl = document.getElementById('pwChangeDesc');
      const cancelBtn = document.getElementById('cancelChangePwBtn');
      const curPwEl = document.getElementById('currentPwInput');
      const msgEl = document.getElementById('pwChangeMsg');

      if (msgEl) msgEl.textContent = '';
      if (curPwEl && lastLoginPasswordCache && !curPwEl.value) {
        curPwEl.value = lastLoginPasswordCache;
      }
      if (forced) {
        if (titleEl) titleEl.textContent = '【初回・セキュリティ必須】新しいパスワードの設定';
        if (descEl) {
          descEl.textContent =
            '初回ログインまたは管理者によるパスワードリセット後のため、新しいパスワード（10文字以上・英字と数字を含む）を設定するまで業務画面へ進めません。';
        }
        cancelBtn?.classList.add('hidden');
      } else {
        if (titleEl) titleEl.textContent = 'パスワードの変更';
        if (descEl) {
          descEl.textContent =
            '新しいパスワード（10文字以上・英字と数字を含む）を入力してください。変更後は他の端末のセッションが無効化されます。';
        }
        cancelBtn?.classList.remove('hidden');
      }
    }

    async function activateAuthenticatedWorkspace(account, storageType = '') {
      if (storageType) {
        document.getElementById('storageBadge').textContent = `DB: ${storageType}`;
      }
      document.getElementById('userBadge').textContent = `${account.name} (${account.role})`;
      document.getElementById('logoutBtn')?.classList.remove('hidden');
      document.getElementById('headerChangePwBtn')?.classList.remove('hidden');
      document.getElementById('loginSection')?.classList.add('hidden');
      document.getElementById('firstTimeRegistrationSection')?.classList.add('hidden');

      if (account.mustChangePassword) {
        openPasswordChangeScreen(true);
        return;
      }

      document.getElementById('forcePasswordChangeSection')?.classList.add('hidden');
      const role = account.role || 'hq';
      if (['student', 'parent', 'teacher'].includes(role)) {
        document.getElementById('workspaceSection')?.classList.add('hidden');
        document.getElementById('rolePortalSection')?.classList.remove('hidden');
        await loadRolePortalData();
      } else {
        document.getElementById('rolePortalSection')?.classList.add('hidden');
        document.getElementById('workspaceSection')?.classList.remove('hidden');
        await loadAllData();
      }
    }

    document.getElementById('toggleLoginPwShow')?.addEventListener('change', (e) => {
      const pwInp = document.getElementById('passwordInput');
      if (pwInp) pwInp.type = e.target.checked ? 'text' : 'password';
    });

    document.getElementById('logoutBtn')?.addEventListener('click', () => {
      resetToLoggedOutView('ログアウトしました。');
      const msgEl = document.getElementById('loginMsg');
      if (msgEl) msgEl.style.color = '#2f855a';
    });

    document.getElementById('headerChangePwBtn')?.addEventListener('click', () => {
      openPasswordChangeScreen(Boolean(currentUser?.mustChangePassword));
    });

    document.getElementById('cancelChangePwBtn')?.addEventListener('click', async () => {
      if (currentUser && !currentUser.mustChangePassword) {
        await activateAuthenticatedWorkspace(currentUser);
      }
    });

    document.getElementById('changePasswordForm')?.addEventListener('submit', async () => {
      const currentPassword = document.getElementById('currentPwInput')?.value || '';
      const newPassword = document.getElementById('newPwInput')?.value || '';
      const confirmPw = document.getElementById('confirmNewPwInput')?.value || '';
      const msgEl = document.getElementById('pwChangeMsg');

      if (!currentPassword || !newPassword) {
        if (msgEl) msgEl.textContent = '現在のパスワードと新しいパスワードを入力してください。';
        return;
      }
      if (newPassword !== confirmPw) {
        if (msgEl) msgEl.textContent = '新しいパスワード（確認）が一致しません。';
        return;
      }

      const submitBtn = document.getElementById('submitChangePwBtn');
      if (submitBtn) submitBtn.disabled = true;
      try {
        const res = await apiFetch('/api/accounts', {
          method: 'POST',
          body: JSON.stringify({
            action: 'CHANGE_PASSWORD',
            payload: { currentPassword, newPassword },
          }),
        });
        if (!res.ok) {
          if (msgEl) msgEl.textContent = res.error || 'パスワード変更に失敗しました';
          return;
        }
        authToken = res.token;
        currentUser = { ...res.account, mustChangePassword: false };
        lastLoginPasswordCache = '';
        document.getElementById('currentPwInput').value = '';
        document.getElementById('newPwInput').value = '';
        document.getElementById('confirmNewPwInput').value = '';
        saveSessionToStorage(authToken, currentUser);
        alert('パスワードを変更しました。');
        await activateAuthenticatedWorkspace(currentUser);
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });

    // Login
    document.getElementById('loginForm')?.addEventListener('submit', async () => {
      const loginId = document.getElementById('loginIdInput').value.trim();
      const password = document.getElementById('passwordInput').value;
      const msgEl = document.getElementById('loginMsg');
      if (!loginId || !password) {
        if (msgEl) {
          msgEl.style.color = '#c53030';
          msgEl.textContent = 'ログインIDとパスワードを入力してください';
        }
        return;
      }
      const loginBtn = document.getElementById('loginBtn');
      if (loginBtn) loginBtn.disabled = true;
      if (msgEl) msgEl.textContent = '';

      try {
        const lineIdToken = await getFreshLineIdToken();
        const data = await apiFetch('/api/login', {
          method: 'POST',
          body: JSON.stringify({ loginId, password, lineIdToken }),
        });
        if (!data.ok) {
          if (msgEl) {
            msgEl.style.color = '#c53030';
            msgEl.textContent = data.error || 'ログイン失敗';
          }
          return;
        }
        if (data.requiresSmsVerification) {
          pendingHqSmsChallenge = data.challengeToken;
          const panel = document.getElementById('hqSmsPanel');
          panel?.classList.remove('hidden');
          document.getElementById('hqSmsHint').textContent = `本部IDの追加確認です。${data.maskedPhone || ''} 宛てのSMS確認コードを入力してください。コードの有効期限は5分です。`;
          document.getElementById('hqSmsCodeInput').value = '';
          document.getElementById('hqSmsMsg').textContent = '';
          if (msgEl) { msgEl.style.color = '#2f855a'; msgEl.textContent = 'パスワード確認済み。SMS認証を完了してください。'; }
          return;
        }
        authToken = data.token;
        currentUser = { ...data.account, mustChangePassword: Boolean(data.mustChangePassword) };
        lastLoginPasswordCache = data.mustChangePassword ? password : '';
        document.getElementById('passwordInput').value = '';
        saveSessionToStorage(authToken, currentUser, data.storage || '');
        await activateAuthenticatedWorkspace(currentUser, data.storage || '');
      } catch (err) {
        if (msgEl) { msgEl.style.color = '#c53030'; msgEl.textContent = err?.message || 'LINE認証またはログインに失敗しました'; }
      } finally {
        if (loginBtn) loginBtn.disabled = false;
      }
    });

    document.getElementById('verifyHqSmsBtn')?.addEventListener('click', async () => {
      const code = document.getElementById('hqSmsCodeInput')?.value.trim() || '';
      const msg = document.getElementById('hqSmsMsg');
      const btn = document.getElementById('verifyHqSmsBtn');
      if (!pendingHqSmsChallenge || !code) { if (msg) msg.textContent = 'SMS確認コードを入力してください。'; return; }
      if (btn) btn.disabled = true;
      try {
        const lineIdToken = await getFreshLineIdToken();
        const data = await apiFetch('/api/hq-sms', { method: 'POST', body: JSON.stringify({ challengeToken: pendingHqSmsChallenge, code, lineIdToken }) });
        if (!data.ok) { if (msg) msg.textContent = data.error || 'SMS認証に失敗しました。'; return; }
        pendingHqSmsChallenge = '';
        authToken = data.token;
        currentUser = { ...data.account, mustChangePassword: Boolean(data.mustChangePassword) };
        lastLoginPasswordCache = '';
        document.getElementById('passwordInput').value = '';
        document.getElementById('hqSmsPanel')?.classList.add('hidden');
        saveSessionToStorage(authToken, currentUser);
        await activateAuthenticatedWorkspace(currentUser);
      } catch (err) { if (msg) msg.textContent = err?.message || 'SMS認証に失敗しました。'; }
      finally { if (btn) btn.disabled = false; }
    });
    document.getElementById('cancelHqSmsBtn')?.addEventListener('click', () => {
      pendingHqSmsChallenge = '';
      document.getElementById('hqSmsPanel')?.classList.add('hidden');
      document.getElementById('hqSmsCodeInput').value = '';
      document.getElementById('loginMsg').textContent = 'ログインIDとパスワードから再度ログインしてください。';
    });

    // Restore active tab session if available
    (async () => {
      try {
        const raw = sessionStorage.getItem(SESSION_STORAGE_KEY);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (parsed?.token && parsed?.account) {
          authToken = parsed.token;
          currentUser = parsed.account;
          await activateAuthenticatedWorkspace(currentUser, parsed.storage || '');
        }
      } catch {
        clearSessionFromStorage();
      }
    })();

    async function loadAllData() {
      const ym = document.getElementById('targetYearMonth').value || '2026-11';
      state.yearMonth = ym;
      document.getElementById('quotaMonthLabel').textContent = ym;

      const [data, accRes] = await Promise.all([
        apiFetch(`/api/schedules?yearMonth=${encodeURIComponent(ym)}`),
        apiFetch('/api/accounts'),
      ]);
      if (!data.ok) {
        alert(data.error || 'データ読込失敗');
        return;
      }
      state = { ...state, ...data };
      if (accRes && accRes.ok && Array.isArray(accRes.accounts)) {
        state.accounts = accRes.accounts;
      }
      populateFilters();
      renderMonthlyTable();
      renderRescheduleControls();
      renderQuotaTable();
      renderDefaultTable();
      renderUnpaidTable(state.unpaidList);
      renderReportsWorkspace();
      populateMasterDataLists();
      renderAccountsTable();
      syncDeleteAccountFormOptions();
    }

    const WEEKDAY_SHORT = {
      '月曜日': '月',
      '火曜日': '火',
      '水曜日': '水',
      '木曜日': '木',
      '金曜日': '金',
      '土曜日': '土',
      '日曜日': '日',
    };

    const WEEKDAY_CLASS = {
      '月曜日': 'wd-mon',
      '火曜日': 'wd-tue',
      '水曜日': 'wd-wed',
      '木曜日': 'wd-thu',
      '金曜日': 'wd-fri',
      '土曜日': 'wd-sat',
      '日曜日': 'wd-sun',
    };

    const BRANCH_BG = {
      '亀岡': '#d9ead3',
      '長岡京': '#d9ead3',
      '桂': '#d9ead3',
      '太秦': '#d9ead3',
      '向日': '#d9ead3',
      '伏見': '#d9ead3',
      '家庭教師': '#c9daf8',
      '高槻': '#c9daf8',
    };

    function formatDayOnly(dateStr) {
      if (!dateStr) return '';
      const parts = String(dateStr).split('-');
      return parts.length === 3 ? String(Number(parts[2])) : String(dateStr);
    }

    function formatShortWeekday(wd) {
      const clean = String(wd || '').trim();
      if (WEEKDAY_SHORT[clean]) return WEEKDAY_SHORT[clean];
      if (['月', '火', '水', '木', '金', '土', '日'].includes(clean)) return clean;
      return clean.replace('曜日', '');
    }

    function getAllTeacherNames() {
      const set = new Set();
      (state.teachers || []).forEach((t) => {
        if (t?.name && String(t.name).trim()) set.add(String(t.name).trim());
      });
      (state.templates || []).forEach((t) => {
        if (t?.teacherName && String(t.teacherName).trim()) set.add(String(t.teacherName).trim());
      });
      (state.schedules || []).forEach((s) => {
        if (s?.teacherName && String(s.teacherName).trim()) set.add(String(s.teacherName).trim());
        if (s?.defaultTeacherName && String(s.defaultTeacherName).trim()) set.add(String(s.defaultTeacherName).trim());
      });
      return Array.from(set).sort((a, b) => a.localeCompare(b, 'ja'));
    }

    function isRowVacant(row) {
      if (row?.isVacant === true || row?.status === 'vacant') return true;
      const stu = String(row?.studentName || '').trim();
      const sub = String(row?.subject || '').trim();
      return stu === '' || stu === '空き' || sub === '空き' || sub === '空き枠';
    }

    function populateFilters() {
      const branches = [...new Set([
        ...(state.templates || []).map((t) => t.branch).filter(Boolean),
        ...(state.schedules || []).map((s) => s.branch).filter(Boolean),
      ])].sort((a, b) => a.localeCompare(b, 'ja'));

      const branchSel = document.getElementById('filterBranch');
      const resBranchSel = document.getElementById('rescheduleBranchSelect');
      const prevBranch = branchSel.value;
      branchSel.innerHTML = '<option value="">全支部</option>' + branches.map((b) => `<option value="${escapeHtml(b)}">${escapeHtml(b)}</option>`).join('');
      if (prevBranch && branches.includes(prevBranch)) branchSel.value = prevBranch;
      resBranchSel.innerHTML = branches.map((b) => `<option value="${escapeHtml(b)}">${escapeHtml(b)}</option>`).join('');

      const teacherSel = document.getElementById('filterTeacher');
      const prevTeacher = teacherSel.value;
      const allTeachers = getAllTeacherNames();
      teacherSel.innerHTML =
        '<option value="">全講師</option>' +
        '<option value="__UNASSIGNED__">（未割当）</option>' +
        allTeachers.map((n) => `<option value="${n}">${n}</option>`).join('');
      if (prevTeacher) teacherSel.value = prevTeacher;
    }

    function getNthWeekdayOfMonth(year, month1to12, targetDow0to6, nth) {
      const firstDow = new Date(year, month1to12 - 1, 1).getDay();
      const offset = (targetDow0to6 - firstDow + 7) % 7;
      return 1 + offset + (nth - 1) * 7;
    }

    function getVernalEquinoxDay(year) {
      return Math.floor(20.8431 + 0.242194 * (year - 1980) - Math.floor((year - 1980) / 4));
    }

    function getAutumnalEquinoxDay(year) {
      return Math.floor(23.2488 + 0.242194 * (year - 1980) - Math.floor((year - 1980) / 4));
    }

    function getJapaneseHolidayName(dateStr) {
      if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return '';
      const [yStr, mStr, dStr] = dateStr.split('-');
      const year = Number(yStr);
      const month = Number(mStr);
      const day = Number(dStr);
      const key = `${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

      const holidays = new Map();
      const addH = (m, d, name) => {
        holidays.set(`${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`, name);
      };

      addH(1, 1, '元日');
      addH(1, getNthWeekdayOfMonth(year, 1, 1, 2), '成人の日');
      addH(2, 11, '建国記念の日');
      addH(2, 23, '天皇誕生日');
      addH(3, getVernalEquinoxDay(year), '春分の日');
      addH(4, 29, '昭和の日');
      addH(5, 3, '憲法記念日');
      addH(5, 4, 'みどりの日');
      addH(5, 5, 'こどもの日');
      addH(7, getNthWeekdayOfMonth(year, 7, 1, 3), '海の日');
      addH(8, 11, '山の日');
      addH(9, getNthWeekdayOfMonth(year, 9, 1, 3), '敬老の日');
      addH(9, getAutumnalEquinoxDay(year), '秋分の日');
      addH(10, getNthWeekdayOfMonth(year, 10, 1, 2), 'スポーツの日');
      addH(11, 3, '文化の日');
      addH(11, 23, '勤労感謝の日');

      if (holidays.has(key)) return holidays.get(key);

      const dt = new Date(year, month - 1, day);
      if (dt.getDay() !== 0) {
        const prev = new Date(year, month - 1, day - 1);
        const prevKey = `${String(prev.getMonth() + 1).padStart(2, '0')}-${String(prev.getDate()).padStart(2, '0')}`;
        if (prev.getDay() === 0 && holidays.has(prevKey)) {
          return '振替休日';
        }
        if (month === 5 && day === 6) {
          for (const dCheck of [3, 4, 5]) {
            const cDt = new Date(year, 4, dCheck);
            if (cDt.getDay() === 0) return '振替休日';
          }
        }
      }
      return '';
    }

    function renderMonthlyTable() {
      const branch = document.getElementById('filterBranch').value;
      const weekday = document.getElementById('filterWeekday').value;
      const teacherFilter = document.getElementById('filterTeacher').value;
      const slotType = document.getElementById('filterSlotType').value;
      const keyword = String(document.getElementById('filterKeyword').value || '').trim().toLowerCase();

      const filtered = (state.schedules || []).filter((s) => {
        const vacant = isRowVacant(s);
        const tName = String(s.teacherName || '').trim();
        if (branch && s.branch !== branch) return false;
        if (weekday && s.dayOfWeek !== weekday) return false;
        if (teacherFilter === '__UNASSIGNED__' && tName !== '') return false;
        if (teacherFilter && teacherFilter !== '__UNASSIGNED__' && tName !== teacherFilter) return false;
        if (slotType === 'vacant' && !vacant) return false;
        if (slotType === 'occupied' && vacant) return false;
        if (keyword) {
          const hay = [
            s.date, formatDayOnly(s.date), s.dayOfWeek, formatShortWeekday(s.dayOfWeek),
            s.branch, s.timeSlot, tName, s.studentName, s.grade, s.school, s.subject,
            s.hqInstruction, s.note, vacant ? '空き' : ''
          ].join(' ').toLowerCase();
          if (!hay.includes(keyword)) return false;
        }
        return true;
      });

      const vacantCount = filtered.filter(isRowVacant).length;
      document.getElementById('monthSummaryText').textContent =
        `${state.yearMonth} 表示件数: ${filtered.length}件（うち空き枠 ${vacantCount}件）/ 全${state.schedules.length}件`;

      const allTeachers = getAllTeacherNames();
      const teacherOptionsHtml = (selected) => {
        const selTrim = String(selected || '').trim();
        const list = [...allTeachers];
        if (selTrim && !list.includes(selTrim)) {
          list.unshift(selTrim);
        }
        return [
          '<option value="">（未割当）</option>',
          ...list.map((n) => `<option value="${n}" ${n === selTrim ? 'selected' : ''}>${n}</option>`),
        ].join('');
      };

      const tbody = document.getElementById('monthlyTableBody');
      tbody.innerHTML = filtered.slice(0, 500).map((row) => {
        const vacant = isRowVacant(row);
        const wdShort = formatShortWeekday(row.dayOfWeek);
        const wdCls = WEEKDAY_CLASS[row.dayOfWeek] || '';
        const brBg = BRANCH_BG[row.branch] || '#ffffff';
        const hqVal = String(row.hqInstruction ?? row.note ?? '').replace(/"/g, '&quot;');
        const holidayName = getJapaneseHolidayName(row.date);
        const stuDisplay = vacant
          ? `<span class="vacant-pill">空き</span>`
          : `${row.studentName}`;
        const statusCode = vacant ? 'vacant' : (row.status || 'scheduled');
        const statusLabel = vacant ? '空き' : (row.status || 'scheduled');

        return `
          <tr class="${vacant ? 'row-vacant' : ''}">
            <td style="text-align:center;font-weight:700;${holidayName ? 'background:#fff5f5;' : ''}">
              <div>${formatDayOnly(row.date)}</div>
              ${holidayName ? `<span class="holiday-badge">${holidayName}</span>` : ''}
            </td>
            <td style="text-align:center;"><span class="wd-badge ${wdCls}">${wdShort}</span></td>
            <td style="background:${brBg};font-weight:600;">${row.branch || ''}</td>
            <td>${row.timeSlot || ''}</td>
            <td>
              <select class="teacher-select" data-sched-teacher="${row.scheduleId}">
                ${teacherOptionsHtml(row.teacherName)}
              </select>
            </td>
            <td>${stuDisplay}</td>
            <td>${[row.grade, row.school].filter(Boolean).join(' ')}</td>
            <td>${row.subject || ''}</td>
            <td>
              <input type="text" class="hq-note-input" data-sched-hq="${row.scheduleId}" value="${hqVal}" placeholder="本部指示を入力" />
            </td>
            <td><span class="status-pill st-${statusCode}">${statusLabel}</span></td>
            <td>
              <button class="secondary" data-save-row="${row.scheduleId}">保存</button>
            </td>
          </tr>
        `;
      }).join('');

      tbody.querySelectorAll('[data-save-row]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = btn.dataset.saveRow;
          const sel = tbody.querySelector(`[data-sched-teacher="${id}"]`);
          const hqInp = tbody.querySelector(`[data-sched-hq="${id}"]`);
          const target = state.schedules.find((s) => s.scheduleId === id);
          if (!target) return;
          if (sel) target.teacherName = sel.value;
          if (hqInp) {
            target.hqInstruction = hqInp.value;
            target.note = hqInp.value;
          }
          target.isCustomized = true;
          const res = await apiFetch('/api/schedules', {
            method: 'POST',
            body: JSON.stringify({ action: 'UPDATE_SCHEDULE_ENTRY', payload: { entry: target } }),
          });
          if (res.ok) {
            alert('個別変更・本部指示を保存しました');
            renderMonthlyTable();
          } else {
            alert(res.error || '保存に失敗しました');
          }
        });
      });
    }

    function renderRescheduleControls() {
      const targetSel = document.getElementById('absenceTargetScheduleSelect');
      targetSel.innerHTML = state.schedules
        .filter((s) => s.status === 'scheduled' && !s.isVacant && s.studentName !== '空き')
        .slice(0, 250)
        .map((s) => `<option value="${s.scheduleId}">${s.date} (${s.dayOfWeek}) ${s.timeSlot} | ${s.branch} | ${s.studentName} [講師:${s.teacherName}]</option>`)
        .join('');

      // Absent students with remaining days
      const stats = new Map();
      for (const req of state.absences) {
        if (req.status === 'rejected') continue;
        const cur = stats.get(req.studentName) || {
          studentName: req.studentName,
          branch: req.branch || '',
          subject: req.subject || '',
          absent: 0,
          rescheduled: 0,
          latestId: req.absenceId,
        };
        cur.absent += 1;
        if (req.status === 'rescheduled') cur.rescheduled += 1;
        else cur.latestId = req.absenceId;
        stats.set(req.studentName, cur);
      }

      const absentSel = document.getElementById('absentStudentDropdown');
      const opts = Array.from(stats.values())
        .map((x) => ({ ...x, rem: Math.max(0, x.absent - x.rescheduled) }))
        .filter((x) => x.rem > 0);

      absentSel.innerHTML = opts.length
        ? opts.map((o) => `<option value="${o.studentName}" data-absence-id="${o.latestId}" data-branch="${o.branch}" data-subject="${o.subject}">${o.studentName}（${o.branch} / ${o.subject}）— 振替残 ${o.rem}日</option>`).join('')
        : '<option value="">振替残日数が残っている欠席生徒はありません</option>';

      populateLineFriendTargetDropdowns();
      refreshAvailableTeachers();
    }

    function populateLineFriendTargetDropdowns() {
      const friendAccounts = (state.accounts || []).filter(
        (a) => a.status !== '無効' && (a.lineFriendRegistered !== false || Boolean(a.lineUserId))
      );
      const buildOptions = (autoLabel) => {
        const opts = [`<option value="AUTO_LINKED">${autoLabel}</option>`];
        friendAccounts.forEach((acc) => {
          const aid = String(acc.id || acc.loginId || '');
          const rLabel = ROLE_LABELS[acc.role] || acc.role;
          const linkInfo = [
            acc.linkedStudentName && `生徒:${acc.linkedStudentName}`,
            acc.linkedTeacherName && `講師:${acc.linkedTeacherName}`,
          ].filter(Boolean).join(' / ');
          const badge = acc.lineUserId ? 'LINE本人確認済' : 'LINE未連携';
          opts.push(
            `<option value="${aid}">${acc.name || aid}（${rLabel}${acc.branch ? '・' + acc.branch : ''}${linkInfo ? '｜' + linkInfo : ''}）[${badge}]</option>`
          );
        });
        return opts.join('');
      };

      const absFriendSel = document.getElementById('absenceNotifyFriendSelect');
      if (absFriendSel) {
        const prev = absFriendSel.value;
        absFriendSel.innerHTML = buildOptions('自動選択（該当生徒・保護者・担当講師・受付・本部のLINE友だち登録先）');
        if (prev) absFriendSel.value = prev;
      }

      const reschedFriendSel = document.getElementById('targetLineFriendSelect');
      if (reschedFriendSel) {
        const prev = reschedFriendSel.value;
        reschedFriendSel.innerHTML = buildOptions('自動選択（該当生徒・保護者・担当講師のLINE友だち登録先）');
        if (prev) reschedFriendSel.value = prev;
      }
    }

    function refreshAvailableTeachers() {
      const date = document.getElementById('rescheduleDateInput').value;
      const branch = document.getElementById('rescheduleBranchSelect').value;
      const slot = document.getElementById('rescheduleSlotSelect').value;

      const busy = new Set(
        state.schedules
          .filter((s) => s.status !== 'cancelled' && s.status !== 'absent' && s.date === date && s.timeSlot === slot)
          .map((s) => s.teacherName)
      );

      const freeTeachers = state.teachers.filter(
        (t) => t.status === '在職中' && (!branch || !t.branches?.length || t.branches.includes(branch)) && !busy.has(t.name)
      );

      const sel = document.getElementById('availableTeacherDropdown');
      sel.innerHTML = freeTeachers.length
        ? freeTeachers.map((t) => `<option value="${t.name}">${t.name}（${date} ${slot} 空き）</option>`).join('')
        : '<option value="">該当枠に空き講師がありません</option>';
    }

    function normalizeQuotaStudentKey(rawName) {
      return String(rawName || '')
        .replace(/（.*?）|\(.*?\)/g, '')
        .replace(/[\s　]+/g, '')
        .trim()
        .toLowerCase();
    }

    function getQuotaStudentsList() {
      const base = Array.isArray(state.students) ? state.students.map((s) => ({ ...s })) : [];
      const byNormKey = new Map();
      base.forEach((s) => {
        const k = normalizeQuotaStudentKey(s?.name);
        if (k) byNormKey.set(k, s);
      });

      const extraMap = new Map();
      const registerCandidate = (rawName, info = {}) => {
        const cleanName = String(rawName || '').trim();
        if (!cleanName || cleanName === '空き') return;
        const k = normalizeQuotaStudentKey(cleanName);
        if (!k) return;
        if (byNormKey.has(k)) {
          const existing = byNormKey.get(k);
          if (!existing.branch && info.branch) existing.branch = info.branch;
          if (!existing.grade && info.grade) existing.grade = info.grade;
          return;
        }
        const prev = extraMap.get(k) || { name: cleanName, branch: '', grade: '' };
        if (!prev.branch && info.branch) prev.branch = info.branch;
        if (!prev.grade && info.grade) prev.grade = info.grade;
        extraMap.set(k, prev);
      };

      (state.templates || []).forEach((t) => {
        registerCandidate(t?.studentName, { branch: String(t?.branch || '').trim(), grade: String(t?.grade || '').trim() });
      });
      (state.schedules || []).forEach((r) => {
        registerCandidate(r?.studentName, { branch: String(r?.branch || '').trim(), grade: String(r?.grade || '').trim() });
      });
      (state.accounts || []).forEach((acc) => {
        if (acc?.role === 'student' && (acc?.status === '有効' || !acc?.status)) {
          registerCandidate(acc?.linkedStudentName || acc?.kanjiName || acc?.name, {
            branch: String(acc?.branch || '').trim(),
          });
        }
      });

      let seq = base.length + 1;
      extraMap.forEach((info, k) => {
        const safeSlug = k.replace(/[^a-z0-9_-]/g, '') || `idx_${seq++}`;
        base.push({
          studentId: `stu_tpl_${safeSlug}_${seq++}`,
          status: '在籍中',
          name: info.name,
          grade: info.grade || '',
          branch: info.branch || '',
          defaultMonthlyQuota: 4,
          overridesByMonth: {},
        });
      });
      return base;
    }

    function syncQuotaInputFromSelected() {
      const stuSel = document.getElementById('quotaStudentSelect');
      const valInp = document.getElementById('quotaValueInput');
      const onlyMonth = document.getElementById('quotaOnlyThisMonth')?.checked ?? true;
      if (!stuSel || !valInp) return;
      const allStus = getQuotaStudentsList();
      const stu = allStus.find((s) => s.studentId === stuSel.value);
      if (!stu) return;
      const effective = onlyMonth
        ? (stu.overridesByMonth?.[state.yearMonth] ?? stu.defaultMonthlyQuota ?? 4)
        : (stu.defaultMonthlyQuota ?? 4);
      valInp.value = Number(effective);
    }

    function renderQuotaTable() {
      const allStus = getQuotaStudentsList();
      const branches = [...new Set([
        '亀岡', '長岡京', '桂', '太秦', '向日', '伏見', '家庭教師', '高槻',
        ...allStus.map((s) => s.branch).filter(Boolean),
      ])];

      const brFilterEl = document.getElementById('quotaFilterBranch');
      if (brFilterEl) {
        const prevBr = brFilterEl.value;
        brFilterEl.innerHTML = '<option value="">全支部</option>' + branches.map((b) => `<option value="${escapeHtml(b)}">${escapeHtml(b)}</option>`).join('');
        if (prevBr && branches.includes(prevBr)) brFilterEl.value = prevBr;
      }

      const fBranch = document.getElementById('quotaFilterBranch')?.value || '';
      const fStatus = document.getElementById('quotaFilterStatus')?.value || '在籍中';
      const fKw = String(document.getElementById('quotaFilterKeyword')?.value || '').trim().toLowerCase();

      const filtered = allStus
        .filter((s) => {
          if (fStatus !== 'ALL' && (s.status || '在籍中') !== fStatus) return false;
          if (fBranch && s.branch !== fBranch) return false;
          if (fKw) {
            const hay = [s.name, s.branch, s.grade].join(' ').toLowerCase();
            if (!hay.includes(fKw)) return false;
          }
          return true;
        })
        .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ja'));

      const stuSel = document.getElementById('quotaStudentSelect');
      const prevSelected = stuSel.value;
      stuSel.innerHTML = filtered.length
        ? filtered.map((s) => `<option value="${s.studentId}">${s.name}（${s.branch || '支部未定'}・${s.status || '在籍中'}）</option>`).join('')
        : '<option value="">該当する生徒がいません</option>';

      if (prevSelected && filtered.some((s) => s.studentId === prevSelected)) {
        stuSel.value = prevSelected;
      } else if (filtered.length > 0) {
        stuSel.value = filtered[0].studentId;
      }
      syncQuotaInputFromSelected();

      const sumEl = document.getElementById('quotaSummaryText');
      if (sumEl) {
        sumEl.textContent = `表示生徒数: ${filtered.length}名 / 全${allStus.length}名（対象月: ${state.yearMonth}）`;
      }

      const tbody = document.getElementById('quotaTableBody');
      tbody.innerHTML = filtered.map((s) => {
        const baseQuota = Number(s.defaultMonthlyQuota ?? 4);
        const effective = Number(s.overridesByMonth?.[state.yearMonth] ?? baseQuota);
        const assigned = (state.schedules || []).filter(
          (r) => String(r.studentName || '').trim() === String(s.name || '').trim()
            && r.status !== 'cancelled'
            && !r.isVacant
        ).length;
        const rem = effective - assigned;
        const brBg = BRANCH_BG[s.branch] || '#ffffff';

        return `
          <tr>
            <td style="background:${brBg};font-weight:600;">${s.branch || ''}</td>
            <td>${s.name}</td>
            <td>${s.grade || ''}</td>
            <td>${s.status || '在籍中'}</td>
            <td>${baseQuota}コマ</td>
            <td><strong>${effective}コマ</strong></td>
            <td>${assigned}コマ</td>
            <td style="color:${rem < 0 ? '#c53030' : '#2f855a'};font-weight:700;">${rem}コマ</td>
            <td style="white-space:nowrap;">
              <input type="number" min="0" max="60" value="${effective}" data-row-quota="${s.studentId}" style="width:68px;" />
              <button class="secondary" data-save-row-quota="${s.studentId}">保存</button>
              <button class="danger" data-del-row-quota="${s.studentId}" style="margin-left:4px;">削除</button>
            </td>
          </tr>
        `;
      }).join('');

      tbody.querySelectorAll('[data-save-row-quota]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const sid = btn.dataset.saveRowQuota;
          const inp = tbody.querySelector(`[data-row-quota="${sid}"]`);
          const val = Math.max(0, Number(inp?.value ?? 0));
          const onlyMonth = document.getElementById('quotaOnlyThisMonth')?.checked ?? true;
          const allList = getQuotaStudentsList();
          const stu = allList.find((x) => x.studentId === sid);
          if (!stu) return;

          const updated = {
            ...stu,
            defaultMonthlyQuota: onlyMonth ? Number(stu.defaultMonthlyQuota ?? 4) : val,
            overridesByMonth: onlyMonth
              ? { ...(stu.overridesByMonth || {}), [state.yearMonth]: val }
              : { ...(stu.overridesByMonth || {}) },
          };

          const res = await apiFetch('/api/schedules', {
            method: 'POST',
            body: JSON.stringify({ action: 'UPDATE_STUDENT_QUOTA', payload: { student: updated } }),
          });
          if (res.ok) {
            const idx = state.students.findIndex((x) => x.studentId === sid);
            if (idx >= 0) state.students[idx] = res.student || updated;
            else state.students.push(res.student || updated);
            alert(`${stu.name} のコマ数（${val}コマ）を保存しました`);
            renderQuotaTable();
          } else {
            alert(res.error || 'コマ数保存に失敗しました');
          }
        });
      });

      tbody.querySelectorAll('[data-del-row-quota]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const sid = btn.dataset.delRowQuota;
          const allList = getQuotaStudentsList();
          const target = allList.find((x) => x.studentId === sid);
          if (!target) return;
          if (!confirm(`月間コマ数設定リストから「${target.name}（${target.branch || '支部未定'}）」を削除しますか？`)) {
            return;
          }
          const res = await apiFetch('/api/schedules', {
            method: 'POST',
            body: JSON.stringify({
              action: 'DELETE_STUDENT_QUOTA',
              payload: {
                studentId: target.studentId,
                studentName: target.name,
                branch: target.branch || '',
              },
            }),
          });
          if (!res.ok) {
            alert(res.error || '月間コマ数設定の削除に失敗しました');
            return;
          }
          const normTarget = normalizeQuotaStudentKey(target.name);
          state.students = (state.students || []).filter(
            (x) => x.studentId !== sid && normalizeQuotaStudentKey(x.name) !== normTarget
          );
          state.templates = (state.templates || []).filter(
            (t) => normalizeQuotaStudentKey(t.studentName) !== normTarget
          );
          renderQuotaTable();
        });
      });
    }

    function getAllStudentNames() {
      const set = new Set();
      (state.students || []).forEach((s) => {
        if (s?.name && String(s.name).trim()) set.add(String(s.name).trim());
      });
      (state.templates || []).forEach((t) => {
        const name = String(t?.studentName || '').trim();
        if (name && name !== '空き') set.add(name);
      });
      (state.schedules || []).forEach((r) => {
        const name = String(r?.studentName || '').trim();
        if (name && name !== '空き') set.add(name);
      });
      return Array.from(set).sort((a, b) => a.localeCompare(b, 'ja'));
    }

    function populateDefaultControls() {
      const branches = [...new Set([
        '亀岡', '長岡京', '桂', '太秦', '向日', '伏見', '家庭教師', '高槻',
        ...(state.templates || []).map((t) => t.branch).filter(Boolean),
        ...(state.schedules || []).map((s) => s.branch).filter(Boolean),
      ])];
      const teachers = getAllTeacherNames();
      const students = getAllStudentNames();

      const newBr = document.getElementById('newDefBranch');
      if (newBr) {
        const prev = newBr.value;
        newBr.innerHTML = branches.map((b) => `<option value="${escapeHtml(b)}">${escapeHtml(b)}</option>`).join('');
        if (prev && branches.includes(prev)) newBr.value = prev;
      }

      const newTch = document.getElementById('newDefTeacher');
      if (newTch) {
        const prev = newTch.value;
        newTch.innerHTML = ['<option value="">（未割当）</option>', ...teachers.map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`)].join('');
        if (prev) newTch.value = prev;
      }

      const newStu = document.getElementById('newDefStudent');
      if (newStu) {
        const prev = newStu.value;
        newStu.innerHTML = ['<option value="空き">空き</option>', ...students.map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`)].join('');
        if (prev) newStu.value = prev;
      }

      const fBr = document.getElementById('defFilterBranch');
      if (fBr) {
        const prev = fBr.value;
        fBr.innerHTML = '<option value="">全支部</option>' + branches.map((b) => `<option value="${escapeHtml(b)}">${escapeHtml(b)}</option>`).join('');
        if (prev) fBr.value = prev;
      }

      const fTch = document.getElementById('defFilterTeacher');
      if (fTch) {
        const prev = fTch.value;
        fTch.innerHTML = '<option value="">全講師</option><option value="__UNASSIGNED__">（未割当）</option>' + teachers.map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join('');
        if (prev) fTch.value = prev;
      }

      const fStu = document.getElementById('defFilterStudent');
      if (fStu) {
        const prev = fStu.value;
        fStu.innerHTML = '<option value="">全生徒・空き</option><option value="空き">空き枠のみ</option>' + students.map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join('');
        if (prev) fStu.value = prev;
      }
    }

    function renderDefaultTable() {
      populateDefaultControls();
      const tbody = document.getElementById('defaultTableBody');
      const fWd = document.getElementById('defFilterWeekday')?.value || '';
      const fBr = document.getElementById('defFilterBranch')?.value || '';
      const fTch = document.getElementById('defFilterTeacher')?.value || '';
      const fStu = document.getElementById('defFilterStudent')?.value || '';
      const fKw = String(document.getElementById('defFilterKeyword')?.value || '').trim().toLowerCase();

      const sortedTemplates = [...(state.templates || [])].sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));
      const filtered = sortedTemplates.filter((t) => {
        const vacant = isRowVacant(t);
        const stuName = vacant ? '空き' : String(t.studentName || '').trim();
        const tchName = String(t.teacherName || '').trim();
        if (fWd && t.dayOfWeek !== fWd) return false;
        if (fBr && t.branch !== fBr) return false;
        if (fTch === '__UNASSIGNED__' && tchName !== '') return false;
        if (fTch && fTch !== '__UNASSIGNED__' && tchName !== fTch) return false;
        if (fStu && stuName !== fStu) return false;
        if (fKw) {
          const hay = [t.dayOfWeek, t.branch, t.timeSlot, tchName, stuName, t.grade, t.school, t.subject].join(' ').toLowerCase();
          if (!hay.includes(fKw)) return false;
        }
        return true;
      });

      const sumEl = document.getElementById('defaultSummaryText');
      if (sumEl) {
        sumEl.textContent = `原本表示件数: ${filtered.length}件 / 全${sortedTemplates.length}件`;
      }

      const allTeachers = getAllTeacherNames();
      const allStudents = getAllStudentNames();
      const allBranches = [...new Set([
        '亀岡', '長岡京', '桂', '太秦', '向日', '伏見', '家庭教師', '高槻',
        ...sortedTemplates.map((x) => x.branch).filter(Boolean),
      ])];
      const allSlots = [...new Set([
        '14:30-15:50', '15:00-16:20', '16:40-18:00', '16:50-18:10', '17:10-18:30',
        '17:30-18:50', '18:00-19:20', '18:30-19:50', '18:45-20:05', '19:00-20:20',
        '19:30-20:50', '20:00-21:20', '20:30-21:50',
        ...sortedTemplates.map((x) => x.timeSlot).filter(Boolean),
      ])];

      const teacherOptionsHtml = (selected) => {
        const selTrim = String(selected || '').trim();
        const list = [...allTeachers];
        if (selTrim && !list.includes(selTrim)) list.unshift(selTrim);
        return [
          '<option value="">（未割当）</option>',
          ...list.map((n) => `<option value="${n}" ${n === selTrim ? 'selected' : ''}>${n}</option>`),
        ].join('');
      };

      const studentOptionsHtml = (selected, isVacantRow) => {
        const selTrim = isVacantRow ? '空き' : String(selected || '').trim();
        const list = [...allStudents];
        if (selTrim && selTrim !== '空き' && !list.includes(selTrim)) list.unshift(selTrim);
        return [
          `<option value="空き" ${selTrim === '空き' ? 'selected' : ''}>空き</option>`,
          ...list.map((n) => `<option value="${n}" ${n === selTrim ? 'selected' : ''}>${n}</option>`),
        ].join('');
      };

      tbody.innerHTML = filtered.map((t, idx) => {
        const vacant = isRowVacant(t);
        const wdCls = WEEKDAY_CLASS[t.dayOfWeek] || '';
        const brBg = BRANCH_BG[t.branch] || '#ffffff';
        const slotList = [...allSlots];
        if (t.timeSlot && !slotList.includes(t.timeSlot)) slotList.unshift(t.timeSlot);
        const brList = [...allBranches];
        if (t.branch && !brList.includes(t.branch)) brList.unshift(t.branch);

        return `
          <tr class="${vacant ? 'row-vacant' : ''}">
            <td style="text-align:center;">${t.sortOrder ?? idx + 1}</td>
            <td style="text-align:center;">
              <select data-def-wd="${t.assignmentId}" class="${wdCls}" style="font-weight:700;">
                ${['月曜日','火曜日','水曜日','木曜日','金曜日','土曜日','日曜日'].map((w) => `<option value="${w}" ${w === t.dayOfWeek ? 'selected' : ''}>${formatShortWeekday(w)}</option>`).join('')}
              </select>
            </td>
            <td style="background:${brBg};">
              <select data-def-br="${t.assignmentId}" style="background:${brBg};font-weight:600;">
                ${brList.map((b) => `<option value="${b}" ${b === t.branch ? 'selected' : ''}>${b}</option>`).join('')}
              </select>
            </td>
            <td>
              <select data-def-slot="${t.assignmentId}">
                ${slotList.map((s) => `<option value="${s}" ${s === t.timeSlot ? 'selected' : ''}>${s}</option>`).join('')}
              </select>
            </td>
            <td>
              <select class="teacher-select" data-def-teacher="${t.assignmentId}">
                ${teacherOptionsHtml(t.teacherName)}
              </select>
            </td>
            <td>
              <select class="teacher-select" data-def-student="${t.assignmentId}">
                ${studentOptionsHtml(t.studentName, vacant)}
              </select>
            </td>
            <td>
              <input type="text" value="${(t.grade || '').replace(/"/g, '&quot;')}" data-def-grade="${t.assignmentId}" style="width:58px;" placeholder="学年" />
              <input type="text" value="${(t.school || '').replace(/"/g, '&quot;')}" data-def-school="${t.assignmentId}" style="width:92px;" placeholder="学校" />
            </td>
            <td>
              <input type="text" value="${(t.subject || '').replace(/"/g, '&quot;')}" data-def-subject="${t.assignmentId}" style="width:130px;" />
            </td>
            <td style="white-space:nowrap;">
              <button class="secondary" data-save-def="${t.assignmentId}">更新</button>
              <button class="danger" data-del-def="${t.assignmentId}">削除</button>
            </td>
          </tr>
        `;
      }).join('');

      tbody.querySelectorAll('[data-save-def]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = btn.dataset.saveDef;
          const target = state.templates.find((x) => x.assignmentId === id);
          if (!target) return;
          const wdEl = tbody.querySelector(`[data-def-wd="${id}"]`);
          const brEl = tbody.querySelector(`[data-def-br="${id}"]`);
          const slotEl = tbody.querySelector(`[data-def-slot="${id}"]`);
          const tchEl = tbody.querySelector(`[data-def-teacher="${id}"]`);
          const stuEl = tbody.querySelector(`[data-def-student="${id}"]`);
          const grdEl = tbody.querySelector(`[data-def-grade="${id}"]`);
          const schEl = tbody.querySelector(`[data-def-school="${id}"]`);
          const subEl = tbody.querySelector(`[data-def-subject="${id}"]`);

          const nextStu = stuEl ? stuEl.value : target.studentName;
          const vacant = nextStu === '空き' || !String(nextStu || '').trim();
          const nextSub = subEl ? subEl.value.trim() : target.subject;

          target.dayOfWeek = wdEl ? wdEl.value : target.dayOfWeek;
          target.branch = brEl ? brEl.value : target.branch;
          target.timeSlot = slotEl ? slotEl.value : target.timeSlot;
          target.teacherName = tchEl ? tchEl.value.trim() : target.teacherName;
          target.defaultTeacherName = target.teacherName;
          target.studentName = vacant ? '空き' : String(nextStu).trim();
          target.grade = grdEl ? grdEl.value.trim() : (target.grade || '');
          target.school = schEl ? schEl.value.trim() : (target.school || '');
          target.subject = vacant ? (nextSub || '空き枠') : nextSub;
          target.isVacant = vacant;

          const res = await apiFetch('/api/schedules', {
            method: 'POST',
            body: JSON.stringify({ action: 'UPDATE_DEFAULT_ASSIGNMENT', payload: { assignment: target } }),
          });
          if (res.ok) {
            alert('デフォルト原本を更新しました');
            renderDefaultTable();
          } else {
            alert(res.error || '更新に失敗しました');
          }
        });
      });

      tbody.querySelectorAll('[data-del-def]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = btn.dataset.delDef;
          const target = state.templates.find((x) => x.assignmentId === id);
          if (!confirm(`このデフォルト原本（${target?.dayOfWeek || ''} ${target?.branch || ''} ${target?.studentName || ''}）を削除しますか？`)) {
            return;
          }
          const res = await apiFetch('/api/schedules', {
            method: 'POST',
            body: JSON.stringify({ action: 'DELETE_DEFAULT_ASSIGNMENT', payload: { assignmentId: id } }),
          });
          if (res.ok) {
            state.templates = state.templates.filter((x) => x.assignmentId !== id);
            alert('デフォルト原本を削除しました');
            renderDefaultTable();
          } else {
            alert(res.error || '削除に失敗しました');
          }
        });
      });
    }

    function findLinkedParentsForStudent(studentName) {
      const target = String(studentName || '').trim();
      if (!target) return [];
      return (state.accounts || []).filter((acc) => {
        if (acc?.role !== 'parent') return false;
        const linked = String(acc?.linkedStudentName || '').trim();
        return linked && (linked === target || linked.includes(target) || target.includes(linked));
      });
    }

    function renderStudentParentRoster() {
      const tbody = document.getElementById('studentParentRosterBody');
      if (!tbody) return;
      const rows = (state.accounts || []).filter((a) => a.role === 'student' || a.role === 'parent');
      tbody.innerHTML = rows.length
        ? rows.map((acc) => {
            const isStudent = acc.role === 'student';
            let linkedText = '-';
            if (isStudent) {
              const sName = String(acc.linkedStudentName || acc.name || '').trim();
              const parents = (state.accounts || []).filter((p) => {
                if (p.role !== 'parent') return false;
                const pl = String(p.linkedStudentName || '').trim();
                return pl && sName && (pl === sName || pl.includes(sName) || sName.includes(pl));
              });
              linkedText = parents.length
                ? `保護者: ${parents.map((p) => `${p.name} (${p.loginId || p.id})`).join(', ')}`
                : '保護者未紐づけ';
            } else {
              linkedText = acc.linkedStudentName ? `生徒: ${acc.linkedStudentName}` : '生徒未紐づけ';
            }
            return `
              <tr>
                <td>${ROLE_LABELS[acc.role] || acc.role}</td>
                <td><strong>${acc.loginId || acc.id}</strong></td>
                <td>${acc.name || ''}</td>
                <td>${acc.branch || ''}</td>
                <td>${linkedText}</td>
                <td>${acc.lineUserId ? '連携済' : '未連携'}</td>
                <td>${acc.status || '有効'}</td>
              </tr>
            `;
          }).join('')
        : '<tr><td colspan="7">生徒・保護者アカウントはまだ登録されていません</td></tr>';
    }

    function renderUnpaidTable(list = []) {
      const total = list.reduce((s, x) => s + (Number(x.unpaidAmount) || 0), 0);
      document.getElementById('unpaidSummary').textContent =
        `未入金件数: ${list.length}件 / 未入金合計: ¥${total.toLocaleString()}`;
      const tbody = document.getElementById('unpaidTableBody');
      tbody.innerHTML = list.length
        ? list.map((u, idx) => {
            const linkedParents = findLinkedParentsForStudent(u.studentName);
            const parentLabel = linkedParents.length
              ? linkedParents.map((p) => `${p.name} (${p.loginId || p.id})`).join(' / ')
              : '未紐づけ';
            const uid = String(u.id || u.billingId || '').trim();
            return `
              <tr>
                <td>${escapeHtml(u.yearMonth || '')}</td>
                <td>${escapeHtml(u.branch || '')}</td>
                <td>${escapeHtml(u.studentName || '')}</td>
                <td>${escapeHtml(parentLabel)}</td>
                <td>¥${Number(u.billedAmount || 0).toLocaleString()}</td>
                <td>¥${Number(u.paidAmount || 0).toLocaleString()}</td>
                <td style="color:#c53030;font-weight:700;">¥${Number(u.unpaidAmount || 0).toLocaleString()}</td>
                <td>${escapeHtml(u.paymentStatus || '')}</td>
                <td>${escapeHtml(u.csvStatus || '')}</td>
                <td><button class="danger" data-del-unpaid-idx="${idx}" data-del-unpaid-id="${escapeHtml(uid)}">削除</button></td>
              </tr>
            `;
          }).join('')
        : '<tr><td colspan="10">現在、未入金データはありません</td></tr>';

      tbody.querySelectorAll('[data-del-unpaid-idx]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const idx = Number(btn.dataset.delUnpaidIdx);
          const target = list[idx];
          if (!target) return;
          const unpaidId = String(target.id || target.billingId || btn.dataset.delUnpaidId || '').trim();
          if (!confirm(`「${target.studentName}（${target.yearMonth}・¥${Number(target.unpaidAmount || 0).toLocaleString()}）」を未入金リストから削除しますか？`)) {
            return;
          }
          if (unpaidId) {
            const res = await apiFetch('/api/schedules', {
              method: 'POST',
              body: JSON.stringify({
                action: 'DELETE_UNPAID_ENTRY',
                payload: {
                  unpaidId,
                  billingId: target.billingId || '',
                  studentName: target.studentName || '',
                  yearMonth: target.yearMonth || '',
                  branch: target.branch || '',
                },
              }),
            });
            if (!res.ok) {
              alert(res.error || '未入金リストの削除に失敗しました');
              return;
            }
          }
          state.unpaidList = (state.unpaidList || []).filter((item, i) =>
            unpaidId ? String(item.id || item.billingId || '').trim() !== unpaidId : i !== idx
          );
          renderUnpaidTable(state.unpaidList);
          syncDeleteAccountFormOptions();
        });
      });
    }

    // Event bindings
    document.getElementById('reloadMonthBtn').addEventListener('click', loadAllData);
    document.getElementById('filterBranch').addEventListener('change', renderMonthlyTable);
    document.getElementById('filterWeekday').addEventListener('change', renderMonthlyTable);
    document.getElementById('filterTeacher').addEventListener('change', renderMonthlyTable);
    document.getElementById('filterSlotType').addEventListener('change', renderMonthlyTable);
    document.getElementById('filterKeyword').addEventListener('input', renderMonthlyTable);
    document.getElementById('resetFiltersBtn').addEventListener('click', () => {
      document.getElementById('filterBranch').value = '';
      document.getElementById('filterWeekday').value = '';
      document.getElementById('filterTeacher').value = '';
      document.getElementById('filterSlotType').value = '';
      document.getElementById('filterKeyword').value = '';
      renderMonthlyTable();
    });
    document.getElementById('rescheduleDateInput').addEventListener('change', refreshAvailableTeachers);
    document.getElementById('rescheduleBranchSelect').addEventListener('change', refreshAvailableTeachers);
    document.getElementById('rescheduleSlotSelect').addEventListener('change', refreshAvailableTeachers);

    document.getElementById('targetYearMonth')?.addEventListener('change', () => {
      loadAllData();
    });

    document.getElementById('saveAllSchedulesBtn').addEventListener('click', async () => {
      const res = await apiFetch('/api/schedules', {
        method: 'POST',
        body: JSON.stringify({
          action: 'SAVE_MONTH_SCHEDULES',
          payload: { yearMonth: state.yearMonth, schedules: state.schedules },
        }),
      });
      if (!res.ok) {
        alert(res.error || '保存に失敗しました');
        return;
      }
      if (res.quotaFallback) {
        alert(`${res.count}件の月次スケジュールを展開しました。\n${res.warning}`);
      } else {
        alert(`${res.count}件の月次スケジュールを確認・保存しました（DB差分書き込み: ${res.persistedDiffCount ?? res.count}件）`);
      }
    });

    document.getElementById('submitAbsenceBtn').addEventListener('click', async () => {
      const schedId = document.getElementById('absenceTargetScheduleSelect').value;
      const reason = document.getElementById('absenceReasonInput').value.trim();
      const notifyAccountId = document.getElementById('absenceNotifyFriendSelect')?.value || 'AUTO_LINKED';
      const target = state.schedules.find((s) => s.scheduleId === schedId);
      if (!target) return;

      const res = await apiFetch('/api/schedules', {
        method: 'POST',
        body: JSON.stringify({
          action: 'CREATE_ABSENCE_REQUEST',
          payload: {
            request: {
              scheduleId: target.scheduleId,
              studentName: target.studentName,
              teacherName: target.teacherName,
              dayOfWeek: target.dayOfWeek,
              branch: target.branch,
              subject: target.subject,
              date: target.date,
              timeSlot: target.timeSlot,
              reason,
              notifyAccountId,
            },
          },
        }),
      });
      if (!res.ok) {
        alert(res.error || '欠席申請の登録に失敗しました');
        return;
      }
      const deliveries = Array.isArray(res.lineDeliveries) ? res.lineDeliveries : [];
      const names = deliveries.map((d) => d.name).filter(Boolean).join('、');
      alert(
        `欠席申請を登録しました。振替対象リストに反映されています。\n` +
        `LINE友だち登録先への通知処理: 対象${deliveries.length}件${names ? '（' + names + '）' : ''}`
      );
      await loadAllData();
    });

    document.getElementById('confirmRescheduleBtn').addEventListener('click', async () => {
      const stuSel = document.getElementById('absentStudentDropdown');
      const selectedOpt = stuSel.selectedOptions[0];
      const studentName = stuSel.value;
      const teacherName = document.getElementById('availableTeacherDropdown').value;
      const date = document.getElementById('rescheduleDateInput').value;
      const branch = document.getElementById('rescheduleBranchSelect').value;
      const timeSlot = document.getElementById('rescheduleSlotSelect').value;
      const notifyAccountId = document.getElementById('targetLineFriendSelect')?.value || 'AUTO_LINKED';

      if (!studentName || !teacherName) {
        alert('欠席生徒と空き講師を選択してください');
        return;
      }

      const absenceId = selectedOpt?.dataset?.absenceId || '';
      const subject = selectedOpt?.dataset?.subject || '';
      const newScheduleId = `${date}_resched_${Date.now()}`;

      const res = await apiFetch('/api/schedules', {
        method: 'POST',
        body: JSON.stringify({
          action: 'CONFIRM_RESCHEDULE',
          payload: {
            absenceId,
            notifyAccountId,
            rescheduledEntry: {
              scheduleId: newScheduleId,
              yearMonth: date.slice(0, 7),
              date,
              dayOfWeek: ['日曜日','月曜日','火曜日','水曜日','木曜日','金曜日','土曜日'][new Date(date).getDay()],
              branch,
              timeSlot,
              teacherName,
              defaultTeacherName: teacherName,
              studentName,
              subject,
              status: 'rescheduled',
            },
          },
        }),
      });

      if (!res.ok) {
        alert(res.error || '振替確定に失敗しました');
        return;
      }

      const deliveries = Array.isArray(res.lineDeliveries) ? res.lineDeliveries : [];
      const names = deliveries.map((d) => d.name).filter(Boolean).join('、');
      alert(`振替枠を確定し、LINE友だち登録先（${deliveries.length}件${names ? '：' + names : ''}）へ通知処理を実行しました`);
      await loadAllData();
    });

    ['quotaFilterBranch', 'quotaFilterStatus'].forEach((id) => {
      document.getElementById(id).addEventListener('change', renderQuotaTable);
    });
    document.getElementById('quotaFilterKeyword').addEventListener('input', renderQuotaTable);
    document.getElementById('quotaStudentSelect').addEventListener('change', syncQuotaInputFromSelected);
    document.getElementById('quotaOnlyThisMonth').addEventListener('change', syncQuotaInputFromSelected);

    document.getElementById('saveStudentQuotaBtn').addEventListener('click', async () => {
      const studentId = document.getElementById('quotaStudentSelect').value;
      const val = Math.max(0, Number(document.getElementById('quotaValueInput').value) || 0);
      const onlyMonth = document.getElementById('quotaOnlyThisMonth').checked;
      const allList = getQuotaStudentsList();
      const stu = allList.find((s) => s.studentId === studentId);
      if (!stu) {
        alert('対象の生徒を選択してください');
        return;
      }

      const updated = {
        ...stu,
        defaultMonthlyQuota: onlyMonth ? Number(stu.defaultMonthlyQuota ?? 4) : val,
        overridesByMonth: onlyMonth
          ? { ...(stu.overridesByMonth || {}), [state.yearMonth]: val }
          : { ...(stu.overridesByMonth || {}) },
      };

      const res = await apiFetch('/api/schedules', {
        method: 'POST',
        body: JSON.stringify({ action: 'UPDATE_STUDENT_QUOTA', payload: { student: updated } }),
      });
      if (!res.ok) {
        alert(res.error || '生徒の月間コマ数保存に失敗しました');
        return;
      }
      const idx = state.students.findIndex((s) => s.studentId === studentId);
      if (idx >= 0) state.students[idx] = res.student || updated;
      else state.students.push(res.student || updated);
      alert(`${stu.name} の月間コマ数（${val}コマ）を保存しました`);
      renderQuotaTable();
    });

    document.getElementById('importCsvBtn').addEventListener('click', async () => {
      const file = document.getElementById('bankCsvInput').files?.[0];
      if (!file) {
        alert('CSVファイルを選択してください');
        return;
      }
      const csvText = await file.text();
      const res = await apiFetch('/api/import-bank-csv', {
        method: 'POST',
        body: JSON.stringify({ csvText, yearMonth: state.yearMonth }),
      });
      if (!res.ok) {
        alert(res.error || 'CSVインポート失敗');
        return;
      }
      state.unpaidList = res.unpaidList || [];
      renderUnpaidTable(state.unpaidList);
      alert(`CSV ${res.importedRows}行を取り込み、未入金 ${res.unpaidCount}件を反映しました`);
    });

    document.getElementById('addDefaultAssignmentBtn').addEventListener('click', async () => {
      const dayOfWeek = document.getElementById('newDefWeekday').value;
      const branch = document.getElementById('newDefBranch').value;
      const timeSlot = document.getElementById('newDefSlot').value;
      const teacherName = document.getElementById('newDefTeacher').value.trim();
      const rawStu = document.getElementById('newDefStudent').value.trim();
      const grade = document.getElementById('newDefGrade').value.trim();
      const school = document.getElementById('newDefSchool').value.trim();
      const rawSub = document.getElementById('newDefSubject').value.trim();

      const vacant = rawStu === '空き' || !rawStu;
      const res = await apiFetch('/api/schedules', {
        method: 'POST',
        body: JSON.stringify({
          action: 'CREATE_DEFAULT_ASSIGNMENT',
          payload: {
            assignment: {
              dayOfWeek,
              branch,
              timeSlot,
              teacherName,
              defaultTeacherName: teacherName,
              studentName: vacant ? '空き' : rawStu,
              grade,
              school,
              subject: vacant ? (rawSub || '空き枠') : rawSub,
              isVacant: vacant,
            },
          },
        }),
      });
      if (!res.ok) {
        alert(res.error || '追加に失敗しました');
        return;
      }
      if (res.assignment) {
        state.templates.push(res.assignment);
      }
      document.getElementById('newDefGrade').value = '';
      document.getElementById('newDefSchool').value = '';
      document.getElementById('newDefSubject').value = '';
      alert('デフォルト原本に追加しました');
      renderDefaultTable();
    });

    ['defFilterWeekday', 'defFilterBranch', 'defFilterTeacher', 'defFilterStudent'].forEach((elId) => {
      document.getElementById(elId).addEventListener('change', renderDefaultTable);
    });
    document.getElementById('defFilterKeyword').addEventListener('input', renderDefaultTable);
    document.getElementById('resetDefFiltersBtn').addEventListener('click', () => {
      document.getElementById('defFilterWeekday').value = '';
      document.getElementById('defFilterBranch').value = '';
      document.getElementById('defFilterTeacher').value = '';
      document.getElementById('defFilterStudent').value = '';
      document.getElementById('defFilterKeyword').value = '';
      renderDefaultTable();
    });

    document.getElementById('importDefaultJsonBtn').addEventListener('click', async () => {
      const file = document.getElementById('defaultJsonInput').files?.[0];
      if (!file) {
        alert('JSONファイルを選択してください');
        return;
      }
      try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        const list = Array.isArray(parsed) ? parsed : parsed.assignments || [];
        if (!list.length) {
          alert('有効な配列データが見つかりません');
          return;
        }
        const res = await apiFetch('/api/schedules', {
          method: 'POST',
          body: JSON.stringify({
            action: 'IMPORT_DEFAULT_ASSIGNMENTS',
            payload: { assignments: list },
          }),
        });
        if (!res.ok) {
          alert(res.error || 'デフォルト原本の取込に失敗しました');
          return;
        }
        alert(`${res.count}件のデフォルト原本を保存しました`);
        await loadAllData();
      } catch (err) {
        console.error(err);
        alert('JSONファイルの読み込みまたは保存に失敗しました');
      }
    });

    const ROLE_LABELS = {
      hq: '本部（hq）',
      reception: '受付担当スタッフ（reception）',
      teacher: '講師（teacher）',
      student: '生徒（student）',
      parent: '保護者（parent）',
    };

    async function loadAccounts() {
      const res = await apiFetch('/api/accounts');
      if (res.ok && Array.isArray(res.accounts)) {
        state.accounts = res.accounts;
        renderAccountsTable();
        populateLineFriendTargetDropdowns();
      }
      syncDeleteAccountFormOptions();
    }

    function syncRoleSelectHqRestriction() {
      const isHq = currentUser?.role === 'hq';
      const newRoleSel = document.getElementById('newAccRole');
      if (newRoleSel) {
        Array.from(newRoleSel.options).forEach((opt) => {
          if (opt.value === 'hq') {
            opt.disabled = !isHq;
            opt.hidden = !isHq;
          }
        });
        if (!isHq && newRoleSel.value === 'hq') {
          newRoleSel.value = 'student';
        }
      }
    }

    function renderAccountsTable() {
      syncRoleSelectHqRestriction();
      const tbody = document.getElementById('accountsTableBody');
      if (!tbody) return;
      const roleFilter = document.getElementById('accFilterRole')?.value || '';
      const list = (state.accounts || []).filter((a) => !roleFilter || a.role === roleFilter);

      tbody.innerHTML = list.length
        ? list.map((acc) => {
            const accId = acc.id || acc.loginId;
            return `
              <tr>
                <td><strong>${acc.loginId || accId}</strong></td>
                <td>${acc.name || ''}</td>
                <td>
                  <select data-acc-role="${accId}">
                    ${Object.entries(ROLE_LABELS).map(([k, lbl]) => `<option value="${k}" ${acc.role === k ? 'selected' : ''}>${lbl}</option>`).join('')}
                  </select>
                </td>
                <td><input type="text" value="${(acc.branch || '').replace(/"/g, '&quot;')}" data-acc-branch="${accId}" style="width:110px;" /></td>
                <td>${currentUser?.role === 'hq' ? `<input type="tel" value="${(acc.phoneNumber || '').replace(/"/g, '&quot;')}" data-acc-phone="${accId}" placeholder="09012345678 → +819012345678" style="width:145px;" />` : '—'}</td>
                <td>
                  <input type="text" list="masterTeacherNamesList" value="${(acc.linkedTeacherName || '').replace(/"/g, '&quot;')}" data-acc-linked-teacher="${accId}" placeholder="紐づけ講師氏名" style="width:145px;" />
                  <input type="text" list="masterStudentNamesList" value="${(acc.linkedStudentName || '').replace(/"/g, '&quot;')}" data-acc-linked-student="${accId}" placeholder="紐づけ生徒氏名" style="width:145px; margin-top:4px;" />
                </td>
                <td>${acc.lineUserId ? '連携済' : '未連携'}</td>
                <td>${acc.role === 'hq' && currentUser?.role === 'hq' ? `<select data-acc-status="${accId}"><option value="有効" ${acc.status !== '無効' ? 'selected' : ''}>有効</option><option value="無効" ${acc.status === '無効' ? 'selected' : ''}>無効</option></select>` : (acc.status || '有効')}</td>
                <td style="white-space:nowrap;">
                  ${acc.status === '承認待ち' ? `<button class="success" data-approve-acc="${accId}">相互確認・承認</button>` : ''}
                  <button class="secondary" data-save-acc="${accId}">更新</button>
                  ${accId !== 'admin' ? `<button class="danger" data-del-acc="${accId}">削除</button>` : ''}
                </td>
              </tr>
            `;
          }).join('')
        : '<tr><td colspan="9">登録済みアカウントがありません</td></tr>';

      tbody.querySelectorAll('[data-approve-acc]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const accId = btn.dataset.approveAcc;
          const roleSel = tbody.querySelector(`[data-acc-role="${accId}"]`);
          const brInp = tbody.querySelector(`[data-acc-branch="${accId}"]`);
          const tchInp = tbody.querySelector(`[data-acc-linked-teacher="${accId}"]`);
          const stuInp = tbody.querySelector(`[data-acc-linked-student="${accId}"]`);
          const linkedTeacherName = tchInp ? tchInp.value.trim() : '';
          const linkedStudentName = stuInp ? stuInp.value.trim() : '';
          if ((roleSel?.value === 'teacher') && !linkedTeacherName) {
            alert('講師アカウントの承認時には紐づけ講師氏名を入力してください');
            return;
          }
          const res = await apiFetch('/api/accounts', {
            method: 'POST',
            body: JSON.stringify({
              action: 'UPDATE_ACCOUNT',
              payload: {
                account: {
                  id: accId,
                  role: roleSel ? roleSel.value : undefined,
                  branch: brInp ? brInp.value.trim() : undefined,
                  linkedTeacherName,
                  linkedStudentName,
                  status: '有効',
                },
              },
            }),
          });
          if (res.ok) {
            alert(`アカウント「${accId}」の相互確認を完了し、有効化しました`);
            await loadAccounts();
          } else {
            alert(res.error || '承認処理に失敗しました');
          }
        });
      });

      tbody.querySelectorAll('[data-save-acc]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const accId = btn.dataset.saveAcc;
          const roleSel = tbody.querySelector(`[data-acc-role="${accId}"]`);
          const brInp = tbody.querySelector(`[data-acc-branch="${accId}"]`);
          const tchInp = tbody.querySelector(`[data-acc-linked-teacher="${accId}"]`);
          const stuInp = tbody.querySelector(`[data-acc-linked-student="${accId}"]`);
          const phoneInp = tbody.querySelector(`[data-acc-phone="${accId}"]`);
          const statusSel = tbody.querySelector(`[data-acc-status="${accId}"]`);
          const res = await apiFetch('/api/accounts', {
            method: 'POST',
            body: JSON.stringify({
              action: 'UPDATE_ACCOUNT',
              payload: {
                account: {
                  id: accId,
                  role: roleSel ? roleSel.value : undefined,
                  branch: brInp ? brInp.value.trim() : undefined,
                  linkedTeacherName: tchInp ? tchInp.value.trim() : undefined,
                  linkedStudentName: stuInp ? stuInp.value.trim() : undefined,
                  ...(phoneInp && roleSel?.value === 'hq' ? { phoneNumber: normalizeJapaneseMobileInput(phoneInp.value) } : {}),
                  ...(statusSel ? { status: statusSel.value } : {}),
                },
              },
            }),
          });
          if (res.ok) {
            alert('役職・所属情報を更新しました');
            await loadAccounts();
          } else {
            alert(res.error || '更新に失敗しました');
          }
        });
      });

      renderStudentParentRoster();
      renderUnpaidTable(state.unpaidList || []);

      syncDeleteAccountFormOptions();

      tbody.querySelectorAll('[data-del-acc]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const accId = btn.dataset.delAcc;
          await executeAccountDeletion(accId, '');
        });
      });
    }

    function getMatchedUnpaidForAccount(accObj) {
      const needles = [accObj?.linkedStudentName, accObj?.kanjiName, accObj?.name, accObj?.loginId, accObj?.id]
        .map((v) => String(v || '').trim())
        .filter(Boolean);
      if (!needles.length) return [];
      return (state.unpaidList || []).filter((u) => {
        const uName = String(u?.studentName || '').trim();
        if (!uName) return false;
        return needles.some((n) => uName === n || uName.includes(n) || n.includes(uName));
      });
    }

    function syncDeleteAccountFormOptions() {
      const sel = document.getElementById('deleteTargetAccountSelect');
      const noticeEl = document.getElementById('deleteAccountUnpaidNotice');
      if (!sel) return;
      const prev = sel.value;
      const deletable = (state.accounts || []).filter((a) => {
        const aid = String(a?.id || a?.loginId || '').trim();
        if (!aid || aid === 'admin' || aid === currentUser?.id) return false;
        if (a?.role === 'hq' && currentUser?.role !== 'hq') return false;
        return true;
      });
      const defaultOpt = deletable.length
        ? '<option value="">対象アカウントを選択してください</option>'
        : '<option value="">削除可能なアカウントがありません（「アカウント一覧を更新」で確認）</option>';
      sel.innerHTML = defaultOpt + deletable.map((a) => {
        const aid = String(a.id || a.loginId);
        const rLabel = ROLE_LABELS[a.role] || a.role;
        return `<option value="${aid}">${aid}｜${a.name || ''}（${rLabel}・${a.branch || ''}）</option>`;
      }).join('');
      if (prev && deletable.some((a) => String(a.id || a.loginId) === prev)) {
        sel.value = prev;
      }
      if (noticeEl) {
        const selectedAcc = deletable.find((a) => String(a.id || a.loginId) === sel.value);
        const unpaidMatches = getMatchedUnpaidForAccount(selectedAcc);
        if (unpaidMatches.length > 0) {
          const sum = unpaidMatches.reduce((s, x) => s + (Number(x.unpaidAmount) || 0), 0);
          noticeEl.textContent = `【警告】選択対象に未入金リスト ${unpaidMatches.length}件（合計 ¥${sum.toLocaleString()}）が含まれています。`;
        } else {
          noticeEl.textContent = '';
        }
      }
    }

    async function executeAccountDeletion(accId, reason = '') {
      if (!accId) {
        alert('削除対象アカウントを選択してください');
        return false;
      }
      const accObj = (state.accounts || []).find((a) => String(a.id || a.loginId) === String(accId));
      const needles = [accObj?.linkedStudentName, accObj?.kanjiName, accObj?.name, accObj?.loginId, accObj?.id]
        .map((v) => String(v || '').trim())
        .filter(Boolean);
      const matchedUnpaid = getMatchedUnpaidForAccount(accObj);

      let msg = `アカウント「${accId}」を削除してデータへ反映しますか？`;
      if (matchedUnpaid.length > 0) {
        const sumUnpaid = matchedUnpaid.reduce((s, x) => s + (Number(x.unpaidAmount) || 0), 0);
        const lines = matchedUnpaid
          .map((x) => `・${x.yearMonth || ''} ${x.studentName || ''}：未入金 ¥${Number(x.unpaidAmount || 0).toLocaleString()}`)
          .join('\n');
        msg =
          `【警告】退会・削除対象に未入金リストのデータが含まれています！\n` +
          `該当件数: ${matchedUnpaid.length}件 ／ 未入金合計: ¥${sumUnpaid.toLocaleString()}\n` +
          `${lines}\n\n` +
          `未入金が残っていますが、アカウント「${accId}」を削除（退会処理）しますか？`;
      }

      if (!confirm(msg)) return false;

      const res = await apiFetch('/api/accounts', {
        method: 'POST',
        body: JSON.stringify({ action: 'DELETE_ACCOUNT', payload: { accountId: accId, reason } }),
      });
      if (!res.ok) {
        alert(res.error || '削除に失敗しました');
        return false;
      }

      const deletedSet = new Set([String(accId), ...(res.deletedIds || []).map(String)]);
      state.accounts = (state.accounts || []).filter(
        (a) => !deletedSet.has(String(a.id || '').trim()) && !deletedSet.has(String(a.loginId || '').trim())
      );
      if (accObj?.role === 'student') {
        const stuNames = new Set(needles);
        const expectedStuId = `stu_acc_${String(accObj.loginId || accId).replace(/[^a-zA-Z0-9_-]/g, '_')}`;
        state.students = (state.students || []).filter((s) => {
          const sId = String(s?.studentId || s?.id || '').trim();
          const sName = String(s?.name || '').trim();
          return sId !== expectedStuId && !stuNames.has(sName);
        });
      }

      renderAccountsTable();
      renderStudentParentRoster();
      renderQuotaTable();
      populateMasterDataLists();
      syncDeleteAccountFormOptions();
      await loadAccounts();
      return true;
    }

    document.getElementById('createAccountBtn')?.addEventListener('click', async () => {
      const role = document.getElementById('newAccRole').value;
      const loginId = document.getElementById('newAccLoginId').value.trim();
      const name = document.getElementById('newAccName').value.trim();
      const branch = document.getElementById('newAccBranch').value.trim();
      const linkedStudentName = document.getElementById('newAccLinkedStudent')?.value.trim() || '';
      const linkedTeacherName = document.getElementById('newAccLinkedTeacher')?.value.trim() || '';
      const password = document.getElementById('newAccPassword').value;
      const phoneInput = document.getElementById('newAccPhoneNumber');
      const phoneNumber = normalizeJapaneseMobileInput(phoneInput?.value || '');
      if (phoneInput) phoneInput.value = phoneNumber;

      const res = await apiFetch('/api/accounts', {
        method: 'POST',
        body: JSON.stringify({
          action: 'CREATE_ACCOUNT',
          payload: {
            account: { role, loginId, name, branch, linkedStudentName, linkedTeacherName, password, ...(role === 'hq' ? { phoneNumber } : {}) },
          },
        }),
      });

      if (!res.ok) {
        alert(res.error || '新規役職アカウントの登録に失敗しました');
        return;
      }

      document.getElementById('newAccLoginId').value = '';
      document.getElementById('newAccName').value = '';
      document.getElementById('newAccPassword').value = '';
      document.getElementById('newAccPhoneNumber').value = '';
      alert(`${ROLE_LABELS[role] || role} アカウント「${loginId}」を登録しました`);
      await loadAccounts();
    });

    document.getElementById('accFilterRole')?.addEventListener('change', renderAccountsTable);
    document.getElementById('reloadAccountsBtn')?.addEventListener('click', loadAccounts);

  
    function populateMasterDataLists() {
      const stuListEl = document.getElementById('masterStudentNamesList');
      if (stuListEl) {
        const names = getAllStudentNames();
        stuListEl.innerHTML = names.map((n) => `<option value="${escapeHtml(n.replace(/"/g, '&quot;'))}"></option>`).join('');
      }
      const tchListEl = document.getElementById('masterTeacherNamesList');
      if (tchListEl) {
        const tNames = getAllTeacherNames();
        tchListEl.innerHTML = tNames.map((n) => `<option value="${escapeHtml(n.replace(/"/g, '&quot;'))}"></option>`).join('');
      }
    }

    function matchesLinkedStudent(rowStudentName, user) {
      const sName = String(rowStudentName || '').trim();
      if (!sName || sName === '空き') return false;
      const targets = [user?.linkedStudentName, user?.name, user?.loginId]
        .map((v) => String(v || '').trim())
        .filter(Boolean);
      return targets.some((t) => sName === t || sName.includes(t) || t.includes(sName));
    }

    function matchesLinkedTeacher(rowTeacherName, user) {
      const tName = String(rowTeacherName || '').trim();
      if (!tName) return false;
      const targets = [user?.linkedTeacherName, user?.name, user?.loginId]
        .map((v) => String(v || '').trim())
        .filter(Boolean);
      return targets.some((t) => tName === t || tName.includes(t) || t.includes(tName));
    }

    async function loadRolePortalData() {
      if (!currentUser) return;
      const ymInp = document.getElementById('portalYearMonth');
      const ym = ymInp?.value || state.yearMonth || '2026-12';
      state.yearMonth = ym;

      const data = await apiFetch(`/api/schedules?yearMonth=${encodeURIComponent(ym)}`);
      if (!data.ok) {
        alert(data.error || 'ポータルデータの読込に失敗しました');
        return;
      }
      state = { ...state, ...data };
      renderRolePortal();
    }

    function renderRolePortal() {
      if (!currentUser) return;
      const role = currentUser.role;
      const titleEl = document.getElementById('portalTitle');
      const subEl = document.getElementById('portalSubtitle');
      const absCard = document.getElementById('portalAbsenceCard');
      const billCard = document.getElementById('portalBillingCard');
      const tchRepCard = document.getElementById('portalTeacherReportCard');
      const repHistCard = document.getElementById('portalReportHistoryCard');

      let mySchedules = [];
      if (role === 'student') {
        titleEl.textContent = '生徒専用ポータル（スケジュール確認・欠席申請・指導報告書履歴）';
        subEl.textContent = `${currentUser.name} 様 ／ 紐づけ生徒: ${currentUser.linkedStudentName || currentUser.name} ／ 対象月: ${state.yearMonth}`;
        absCard.classList.remove('hidden');
        billCard.classList.add('hidden');
        tchRepCard?.classList.add('hidden');
        repHistCard?.classList.remove('hidden');
        mySchedules = (state.schedules || []).filter((r) => matchesLinkedStudent(r.studentName, currentUser));
      } else if (role === 'parent') {
        titleEl.textContent = '保護者専用ポータル（スケジュール・欠席申請・指導報告書履歴・入金状態）';
        subEl.textContent = `${currentUser.name} 様 ／ 対象生徒: ${currentUser.linkedStudentName || currentUser.name} ／ 対象月: ${state.yearMonth}`;
        absCard.classList.remove('hidden');
        billCard.classList.remove('hidden');
        tchRepCard?.classList.add('hidden');
        repHistCard?.classList.remove('hidden');
        mySchedules = (state.schedules || []).filter((r) => matchesLinkedStudent(r.studentName, currentUser));
      } else if (role === 'teacher') {
        titleEl.textContent = '講師専用ポータル（担当スケジュール・指導報告書提出）';
        subEl.textContent = `${currentUser.name} 先生 ／ 紐づけ講師名: ${currentUser.linkedTeacherName || currentUser.name} ／ 対象月: ${state.yearMonth}`;
        absCard.classList.add('hidden');
        billCard.classList.add('hidden');
        tchRepCard?.classList.remove('hidden');
        repHistCard?.classList.remove('hidden');
        mySchedules = (state.schedules || []).filter((r) => matchesLinkedTeacher(r.teacherName, currentUser));
      }

      const sumEl = document.getElementById('portalScheduleSummary');
      if (sumEl) {
        sumEl.textContent = `表示コマ数: ${mySchedules.length}コマ（${state.yearMonth}）`;
      }

      const tbody = document.getElementById('portalScheduleBody');
      if (tbody) {
        tbody.innerHTML = mySchedules.length
          ? mySchedules.map((r) => {
              const wdShort = WEEKDAY_SHORT[r.dayOfWeek] || r.dayOfWeek || '';
              const wdCls = WEEKDAY_CLASS[r.dayOfWeek] || '';
              const stClass = r.status === 'absent' ? 'st-absent' : r.status === 'rescheduled' ? 'st-rescheduled' : 'st-scheduled';
              const stLabel = r.status === 'absent' ? '欠席申請済' : r.status === 'rescheduled' ? '振替済' : '予定';
              return `
                <tr>
                  <td>${r.date}</td>
                  <td><span class="wd-badge ${wdCls}">${wdShort}</span></td>
                  <td>${r.branch || ''}</td>
                  <td>${r.timeSlot || ''}</td>
                  <td>${r.teacherName || '未割当'}</td>
                  <td>${r.studentName || ''}</td>
                  <td>${r.subject || ''}</td>
                  <td><span class="status-pill ${stClass}">${stLabel}</span></td>
                </tr>
              `;
            }).join('')
          : '<tr><td colspan="8">紐づいているスケジュールがありません（ログインIDまたは紐づけ氏名をご確認ください）</td></tr>';
      }

      if (role === 'student' || role === 'parent') {
        const sel = document.getElementById('portalAbsenceTargetSelect');
        const schedOptions = mySchedules.filter((r) => r.status === 'scheduled');
        if (sel) {
          sel.innerHTML = schedOptions.length
            ? schedOptions.map((r) => `<option value="${r.scheduleId}">${r.date} (${WEEKDAY_SHORT[r.dayOfWeek] || ''}) ${r.timeSlot} | ${r.branch} | ${r.studentName} | ${r.subject}</option>`).join('')
            : '<option value="">欠席申請可能な予定コマがありません</option>';
        }

        const histBody = document.getElementById('portalAbsenceHistoryBody');
        const myAbsences = (state.absences || []).filter((a) => matchesLinkedStudent(a.studentName, currentUser));
        if (histBody) {
          histBody.innerHTML = myAbsences.length
            ? myAbsences.map((a) => `
                <tr>
                  <td>${(a.createdAt || '').slice(0, 16).replace('T', ' ')}</td>
                  <td>${a.date || ''} ${a.timeSlot || ''}</td>
                  <td>${a.studentName || ''}</td>
                  <td>${a.reason || ''}</td>
                  <td>${a.status === 'rescheduled' ? '振替済' : '申請中（振替待ち）'}</td>
                </tr>
              `).join('')
            : '<tr><td colspan="5">欠席申請履歴はありません</td></tr>';
        }
      }

      if (role === 'teacher') {
        renderTeacherPortalReportSection(mySchedules);
      }

      if (role === 'student' || role === 'parent' || role === 'teacher') {
        renderPortalReportHistory(role);
      }

      if (role === 'parent') {
        const myBilling = (state.unpaidList || []).filter((u) => matchesLinkedStudent(u.studentName, currentUser));
        const totalUnpaid = myBilling.reduce((acc, u) => acc + Number(u.unpaidAmount || 0), 0);
        const bSum = document.getElementById('portalBillingSummary');
        if (bSum) {
          bSum.textContent = myBilling.length
            ? `未入金件数: ${myBilling.length}件 ／ 未入金合計: ¥${totalUnpaid.toLocaleString()}`
            : '現在、未入金データはありません（入金済・請求対象外）';
        }
        const bBody = document.getElementById('portalBillingBody');
        if (bBody) {
          bBody.innerHTML = myBilling.length
            ? myBilling.map((u) => `
                <tr>
                  <td>${u.yearMonth || state.yearMonth}</td>
                  <td>${u.branch || ''}</td>
                  <td>${u.studentName || ''}</td>
                  <td>¥${Number(u.billedAmount || 0).toLocaleString()}</td>
                  <td>¥${Number(u.paidAmount || 0).toLocaleString()}</td>
                  <td style="color:#c53030;font-weight:700;">¥${Number(u.unpaidAmount || 0).toLocaleString()}</td>
                  <td><span class="status-pill st-absent">未入金</span></td>
                  <td>${u.note || ''}</td>
                </tr>
              `).join('')
            : '<tr><td colspan="8">対象となる未入金明細はありません</td></tr>';
        }
      }
    }

    document.getElementById('portalReloadBtn')?.addEventListener('click', loadRolePortalData);
    document.getElementById('portalYearMonth')?.addEventListener('change', loadRolePortalData);

    document.getElementById('portalSubmitAbsenceBtn')?.addEventListener('click', async () => {
      const schedId = document.getElementById('portalAbsenceTargetSelect')?.value;
      const reason = document.getElementById('portalAbsenceReasonInput')?.value.trim() || '欠席申請';
      const target = (state.schedules || []).find((s) => s.scheduleId === schedId);
      if (!target) {
        alert('欠席する授業コマを選択してください');
        return;
      }

      const absencePayload = {
        absenceId: `abs_${Date.now()}`,
        scheduleId: target.scheduleId,
        yearMonth: state.yearMonth,
        date: target.date,
        dayOfWeek: target.dayOfWeek,
        branch: target.branch,
        timeSlot: target.timeSlot,
        teacherName: target.teacherName,
        studentName: target.studentName,
        subject: target.subject,
        reason,
        requestedBy: currentUser?.loginId || currentUser?.name || '',
        status: 'pending',
        createdAt: new Date().toISOString(),
      };

      const res = await apiFetch('/api/schedules', {
        method: 'POST',
        body: JSON.stringify({ action: 'CREATE_ABSENCE_REQUEST', payload: { request: absencePayload } }),
      });

      if (!res.ok) {
        alert(res.error || '欠席申請の送信に失敗しました');
        return;
      }

      document.getElementById('portalAbsenceReasonInput').value = '';
      const deliveries = Array.isArray(res.lineDeliveries) ? res.lineDeliveries : [];
      const sentCount = deliveries.filter((d) => d.status === 'sent' || d.status === 'simulated_no_token').length;
      const skippedCount = deliveries.filter((d) => d.status === 'skipped_no_line_id').length;
      alert(
        `${target.date} ${target.timeSlot}（${target.studentName}）の欠席申請を受け付けました\n` +
        `紐づき役職へのLINE配信処理: 対象${deliveries.length}件（送信/ログ記録${sentCount}件・LINE未連携${skippedCount}件）`
      );
      await loadRolePortalData();
    });

  
    document.getElementById('selfRegisterBtn')?.addEventListener('click', async () => {
      const msgEl = document.getElementById('selfRegMsg');
      const role = document.getElementById('selfRegRole').value;
      const loginId = document.getElementById('selfRegLoginId').value.trim();
      const name = document.getElementById('selfRegName').value.trim();
      const kanjiName = document.getElementById('selfRegKanjiName').value.trim();
      const branch = document.getElementById('selfRegBranch').value.trim();
      const linkedStudentName = document.getElementById('selfRegLinkedStudent').value.trim();
      const password = document.getElementById('selfRegPassword').value;
      const agreed = document.getElementById('selfRegAgreeCheck').checked;

      let lineIdToken;
      try { lineIdToken = await getFreshLineIdToken(); }
      catch (err) { if (msgEl) { msgEl.style.color = '#c53030'; msgEl.textContent = err.message; } return; }
      const res = await apiFetch('/api/accounts', {
        method: 'POST',
        body: JSON.stringify({
          action: 'SELF_REGISTER',
          lineIdToken,
          payload: {
            account: {
              role,
              loginId,
              name,
              kanjiName,
              branch,
              linkedStudentName,
              password,
              agreed,
            },
          },
        }),
      });

      if (!res.ok) {
        if (msgEl) {
          msgEl.style.color = '#c53030';
          msgEl.textContent = res.error || '新規登録申請に失敗しました';
        }
        return;
      }

      if (msgEl) {
        msgEl.style.color = '#2f855a';
        msgEl.textContent = `申請完了：ログインID「${loginId}」（漢字氏名: ${kanjiName || name}／LINE本人認証済み）を「承認待ち」で登録しました。本部との相互確認・承認完了後、同じLINEアカウントでログインしてください。`;
      }
      document.getElementById('selfRegLoginId').value = '';
      document.getElementById('selfRegName').value = '';
      document.getElementById('selfRegKanjiName').value = '';
      document.getElementById('selfRegLinkedStudent').value = '';
      document.getElementById('selfRegPassword').value = '';
      document.getElementById('selfRegAgreeCheck').checked = false;
    });

  
    document.getElementById('deleteTargetAccountSelect')?.addEventListener('change', () => {
      syncDeleteAccountFormOptions();
    });

    document.getElementById('submitDeleteAccountBtn')?.addEventListener('click', async () => {
      const sel = document.getElementById('deleteTargetAccountSelect');
      const reasonInp = document.getElementById('deleteAccountReason');
      const agreeCb = document.getElementById('deleteAccountConfirmCheck');
      const msgEl = document.getElementById('deleteAccountFormMsg');
      const accId = sel?.value?.trim() || '';
      const reason = reasonInp?.value?.trim() || '';

      if (!accId) {
        if (msgEl) {
          msgEl.style.color = '#c53030';
          msgEl.textContent = '削除対象アカウントを選択してください。';
        }
        return;
      }
      if (!agreeCb?.checked) {
        if (msgEl) {
          msgEl.style.color = '#c53030';
          msgEl.textContent = '削除・反映への同意チェックボックスにチェックを入れてください。';
        }
        return;
      }

      const ok = await executeAccountDeletion(accId, reason);
      if (ok) {
        if (reasonInp) reasonInp.value = '';
        if (agreeCb) agreeCb.checked = false;
        if (msgEl) {
          msgEl.style.color = '#2f855a';
          msgEl.textContent = `アカウント「${accId}」を削除し、アカウント一覧・生徒/保護者一覧・コマ数設定へ反映しました。`;
        }
      }
    });

  
    const REPORT_TIME_SLOTS = [
      '①9:00-10:20',
      '②10:30-11:50',
      '③13:00-14:20',
      '④14:30-15:50',
      '⑤16:00-17:20',
      '⑥17:30-18:50',
      '⑦19:00-20:20',
      '⑧20:30-21:50',
      'a.18:30-19:50',
      'b.20:00-21:20',
    ];

    const slotLookupCache = new Map();

    function buildReportFormHtml(prefix) {
      const slotOpts = REPORT_TIME_SLOTS.map((s) => `<option value="${s}">${s}</option>`).join('');
      const colBoxes = [1, 2, 3].map((colNum) => {
        const copyAbove = colNum > 1
          ? `<label style="display:inline-flex; align-items:center; gap:4px; font-weight:600; font-size:0.75rem; margin:0; cursor:pointer;"><input type="checkbox" data-rep-copy-cl1="${prefix}_${colNum}" />左記と同様</label>`
          : '';
        const copyCl2 = colNum > 1
          ? `<label style="display:inline-flex; align-items:center; gap:4px; font-weight:600; font-size:0.75rem; margin:0; cursor:pointer;"><input type="checkbox" data-rep-copy-cl2="${prefix}_${colNum}" />左記と同様</label>`
          : '';
        const copyHw = colNum > 1
          ? `<label style="display:inline-flex; align-items:center; gap:4px; font-weight:600; font-size:0.75rem; margin:0; cursor:pointer;"><input type="checkbox" data-rep-copy-hw="${prefix}_${colNum}" />左記と同様</label>`
          : '';
        const copyMemo = colNum > 1
          ? `<label style="display:inline-flex; align-items:center; gap:4px; font-weight:600; font-size:0.75rem; margin:0; cursor:pointer;"><input type="checkbox" data-rep-copy-memo="${prefix}_${colNum}" />左記と同様</label>`
          : '';
        return `
          <div class="report-col-box">
            <div class="report-col-cell" style="background:#edf2f7;">
              <label>生徒氏名（${colNum}人目）<span>さん</span></label>
              <select id="${prefix}_stuSelect_${colNum}" style="width:100%; margin-bottom:4px; display:none;"></select>
              <input type="text" id="${prefix}_stu_${colNum}" list="masterStudentNamesList" placeholder="月次スケジュールから読込・選択" style="width:100%;" />
              <input type="hidden" id="${prefix}_schedId_${colNum}" />
            </div>
            <div class="report-col-cell">
              <label><span>CL内容①</span>${copyAbove}</label>
              <textarea id="${prefix}_cl1_${colNum}" placeholder="指導単元・内容①"></textarea>
              <div style="margin-top:4px; display:flex; align-items:center; gap:6px;">
                <span style="font-size:0.78rem; font-weight:700;">評価：</span>
                <input type="text" id="${prefix}_eval1_${colNum}" placeholder="例: ◎ / ○ / 理解良好" style="flex:1;" />
              </div>
            </div>
            <div class="report-col-cell">
              <label><span>CL内容②</span>${copyCl2}</label>
              <textarea id="${prefix}_cl2_${colNum}" placeholder="指導単元・内容②"></textarea>
              <div style="margin-top:4px; display:flex; align-items:center; gap:6px;">
                <span style="font-size:0.78rem; font-weight:700;">評価：</span>
                <input type="text" id="${prefix}_eval2_${colNum}" placeholder="例: ◎ / ○ / 演習完了" style="flex:1;" />
              </div>
            </div>
            <div class="report-col-cell">
              <label><span>宿題</span>${copyHw}</label>
              <label style="display:inline-flex; align-items:center; gap:4px; font-weight:500; font-size:0.76rem; margin:0 0 4px 0; cursor:pointer;">
                <input type="checkbox" id="${prefix}_hwNext_${colNum}" />次コマ分に記載
              </label>
              <textarea id="${prefix}_hw_${colNum}" placeholder="宿題内容・ページ"></textarea>
              <div style="margin-top:6px; display:flex; align-items:center; gap:6px; flex-wrap:wrap; font-size:0.8rem;">
                <span>未：</span>
                <input type="text" id="${prefix}_hwUnfinished_${colNum}" placeholder="未完了箇所" style="width:110px; padding:4px 6px;" />
                <label style="display:inline-flex; align-items:center; gap:4px; font-weight:700; margin:0; cursor:pointer;">
                  <input type="checkbox" id="${prefix}_hwDone_${colNum}" />済
                </label>
              </div>
            </div>
            <div class="report-col-cell">
              <label><span>メモ・コメント</span>${copyMemo}</label>
              <textarea id="${prefix}_memo_${colNum}" placeholder="学習の様子・保護者様への連絡事項"></textarea>
            </div>
            <div class="report-col-cell" style="background:#f8fafc; display:flex; gap:14px; align-items:center;">
              <label style="display:inline-flex; align-items:center; gap:5px; font-weight:700; font-size:0.82rem; margin:0; cursor:pointer;">
                <input type="checkbox" id="${prefix}_chkReport_${colNum}" checked />指報
              </label>
              <label style="display:inline-flex; align-items:center; gap:5px; font-weight:700; font-size:0.82rem; margin:0; cursor:pointer;">
                <input type="checkbox" id="${prefix}_chkSub_${colNum}" data-rep-sub-chk="${prefix}_${colNum}" />代行引継
              </label>
            </div>
          </div>
        `;
      }).join('');

      return `
        <div class="report-sheet">
          <div class="report-sheet-header">
            <label style="font-weight:700;">授業日
              <input type="date" id="${prefix}_date" value="2026-12-01" />
            </label>
            <div style="display:flex; gap:10px; align-items:center; padding-top:16px;">
              <label style="flex-direction:row; align-items:center; gap:4px; cursor:pointer; font-weight:700;">
                <input type="radio" name="${prefix}_classType" value="通常CL" checked />通常CL
              </label>
              <label style="flex-direction:row; align-items:center; gap:4px; cursor:pointer; font-weight:700;">
                <input type="radio" name="${prefix}_classType" value="季節CL" />季節CL
              </label>
              <label style="flex-direction:row; align-items:center; gap:4px; cursor:pointer; font-weight:700;">
                <input type="radio" name="${prefix}_classType" value="代行" />代行
              </label>
            </div>
            <label style="font-weight:700;">コマ（時間帯）
              <select id="${prefix}_timeSlot">${slotOpts}</select>
            </label>
            <label style="font-weight:700;">支部
              <input type="text" id="${prefix}_branch" placeholder="例: 亀岡" style="width:110px;" />
            </label>
            <label style="font-weight:700;">担当講師（月次スケジュール読込・選択）
              <select id="${prefix}_teacherSelect" style="width:185px; margin-bottom:3px; display:none;"></select>
              <input type="text" id="${prefix}_teacher" list="masterTeacherNamesList" placeholder="講師氏名" style="width:185px;" />
            </label>
            <span id="${prefix}_slotMatchInfo" style="font-size:0.8rem; color:#2b6cb0; font-weight:600; padding-top:14px;"></span>
          </div>

          <div id="${prefix}_handoverTransferBar" style="display:none; background:#fffaf0; border:1px solid #f6ad55; border-radius:6px; padding:8px 12px; margin-bottom:10px; font-size:0.84rem;">
            <strong>代行引継設定：</strong>本部へ履歴として保存され、提出後または履歴一覧から指定講師へ転送できます。
            <label style="display:inline-flex; flex-direction:row; align-items:center; gap:6px; margin-left:10px; font-weight:600;">
              転送先講師（任意・提出時同時転送）
              <input type="text" id="${prefix}_transferTeacher" list="masterTeacherNamesList" placeholder="転送先講師名" style="width:170px;" />
            </label>
          </div>

          <div class="report-cols-grid">
            ${colBoxes}
          </div>

          <div class="report-slot-legend">
            ①9:00-10:20　②10:30-11:50　③13:00-14:20　④14:30-15:50　⑤16:00-17:20　⑥17:30-18:50　⑦19:00-20:20　⑧20:30-21:50　a.18:30-19:50　b.20:00-21:20
          </div>

          <div style="margin-top:12px; display:flex; flex-wrap:wrap; gap:10px; align-items:center;">
            <button class="primary" id="${prefix}_submitBtn">指導報告書を提出（生徒・保護者・本部へ通知）</button>
            <span id="${prefix}_msg" style="font-size:0.86rem; font-weight:600;"></span>
          </div>
        </div>
      `;
    }

    async function getSchedulesForDate(dateStr) {
      if (!dateStr) return [];
      const ym = dateStr.slice(0, 7);
      let pool = [];
      if (state.yearMonth === ym && Array.isArray(state.schedules) && state.schedules.length > 0) {
        pool = state.schedules;
      } else if (slotLookupCache.has(ym)) {
        pool = slotLookupCache.get(ym);
      } else {
        const res = await apiFetch(`/api/schedules?yearMonth=${encodeURIComponent(ym)}`);
        if (res.ok && Array.isArray(res.schedules)) {
          slotLookupCache.set(ym, res.schedules);
          pool = res.schedules;
        }
      }
      return pool.filter((s) => !s.isVacant && s.date === dateStr && String(s.studentName || '').trim());
    }

    async function syncReportFromScheduleSlot(prefix, preferredTeacher = '') {
      const dateStr = document.getElementById(`${prefix}_date`)?.value || '';
      const timeSlot = document.getElementById(`${prefix}_timeSlot`)?.value || '';
      const tchInput = document.getElementById(`${prefix}_teacher`);
      const tchSelect = document.getElementById(`${prefix}_teacherSelect`);
      const brInput = document.getElementById(`${prefix}_branch`);
      const infoEl = document.getElementById(`${prefix}_slotMatchInfo`);

      if (!dateStr || !timeSlot) return;

      const dayRows = await getSchedulesForDate(dateStr);
      const slotRows = dayRows.filter((s) => String(s.timeSlot || '').trim() === timeSlot.trim());

      if (currentUser?.role === 'teacher') {
        const myName = currentUser.linkedTeacherName || currentUser.name || '';
        const myRows = slotRows.filter((s) => matchesLinkedTeacher(s.teacherName, currentUser));
        if (myRows.length > 0 && tchInput) {
          tchInput.value = myRows[0].teacherName || myName;
        }
      }

      const teachersFound = Array.from(
        new Set(slotRows.map((s) => String(s.teacherName || '').trim()).filter(Boolean))
      );

      if (tchSelect) {
        if (teachersFound.length > 1) {
          const currentVal = preferredTeacher || tchInput?.value.trim() || '';
          tchSelect.style.display = 'block';
          tchSelect.innerHTML =
            '<option value="">-- 複数講師あり：選択してください --</option>' +
            teachersFound.map((t) => `<option value="${t.replace(/"/g, '&quot;')}" ${t === currentVal ? 'selected' : ''}>${t}</option>`).join('');
          if (!currentVal && tchInput) {
            tchInput.value = teachersFound[0];
            tchSelect.value = teachersFound[0];
          }
        } else {
          tchSelect.style.display = 'none';
          tchSelect.innerHTML = '';
          if (teachersFound.length === 1 && tchInput && (!tchInput.value.trim() || preferredTeacher)) {
            tchInput.value = teachersFound[0];
          }
        }
      }

      const activeTeacher = (tchSelect && tchSelect.style.display !== 'none' && tchSelect.value)
        ? tchSelect.value.trim()
        : (tchInput?.value.trim() || '');

      const filteredStudentRows = activeTeacher
        ? slotRows.filter((s) => String(s.teacherName || '').trim() === activeTeacher)
        : slotRows;

      const candidateRows = filteredStudentRows.length > 0 ? filteredStudentRows : slotRows;
      const uniqueStudents = [];
      const seenStu = new Set();
      for (const r of candidateRows) {
        const sn = String(r.studentName || '').trim();
        if (!sn || seenStu.has(sn)) continue;
        seenStu.add(sn);
        uniqueStudents.push(r);
      }

      if (brInput && candidateRows[0]?.branch && !brInput.value.trim()) {
        brInput.value = candidateRows[0].branch;
      }

      [1, 2, 3].forEach((colNum, idx) => {
        const stuInp = document.getElementById(`${prefix}_stu_${colNum}`);
        const stuSel = document.getElementById(`${prefix}_stuSelect_${colNum}`);
        const sidInp = document.getElementById(`${prefix}_schedId_${colNum}`);

        if (stuSel) {
          if (uniqueStudents.length > 1) {
            stuSel.style.display = 'block';
            const optsHtml = ['<option value="">-- 生徒を選択 --</option>']
              .concat(
                uniqueStudents.map((u) => {
                  const label = `${u.studentName}${u.subject ? '（' + u.subject + '）' : ''}`;
                  return `<option value="${String(u.studentName).replace(/"/g, '&quot;')}" data-sid="${String(u.scheduleId || '').replace(/"/g, '&quot;')}">${label}</option>`;
                })
              )
              .join('');
            stuSel.innerHTML = optsHtml;
            const defaultRow = uniqueStudents[idx];
            if (defaultRow) {
              stuSel.value = defaultRow.studentName;
              if (stuInp) stuInp.value = defaultRow.studentName;
              if (sidInp) sidInp.value = defaultRow.scheduleId || '';
            } else {
              stuSel.value = '';
              if (stuInp) stuInp.value = '';
              if (sidInp) sidInp.value = '';
            }
          } else {
            stuSel.style.display = 'none';
            stuSel.innerHTML = '';
            const row = uniqueStudents[idx];
            if (stuInp) stuInp.value = row ? row.studentName : '';
            if (sidInp) sidInp.value = row ? (row.scheduleId || '') : '';
          }
        }
      });

      if (infoEl) {
        if (slotRows.length === 0) {
          infoEl.textContent = '※該当する月次スケジュールなし（手入力可）';
        } else {
          infoEl.textContent = `月次スケジュール読込：講師${teachersFound.length}名／生徒${uniqueStudents.length}名`;
        }
      }
    }

    function updateHandoverTransferBar(prefix) {
      const container = document.getElementById(`${prefix}ReportFormContainer`);
      const bar = document.getElementById(`${prefix}_handoverTransferBar`);
      if (!container || !bar) return;
      const anySub = [1, 2, 3].some((c) => document.getElementById(`${prefix}_chkSub_${c}`)?.checked);
      bar.style.display = anySub ? 'block' : 'none';
    }

    function bindReportFormEvents(prefix) {
      const container = document.getElementById(`${prefix}ReportFormContainer`);
      if (!container) return;
      if (!container.dataset.initialized) {
        container.innerHTML = buildReportFormHtml(prefix);
        container.dataset.initialized = '1';

        document.getElementById(`${prefix}_date`)?.addEventListener('change', () => {
          syncReportFromScheduleSlot(prefix);
        });
        document.getElementById(`${prefix}_timeSlot`)?.addEventListener('change', () => {
          syncReportFromScheduleSlot(prefix);
        });
        document.getElementById(`${prefix}_teacherSelect`)?.addEventListener('change', (e) => {
          const val = e.target.value;
          const tchInp = document.getElementById(`${prefix}_teacher`);
          if (tchInp && val) tchInp.value = val;
          syncReportFromScheduleSlot(prefix, val);
        });
        [1, 2, 3].forEach((colNum) => {
          document.getElementById(`${prefix}_stuSelect_${colNum}`)?.addEventListener('change', (e) => {
            const opt = e.target.selectedOptions?.[0];
            const stuInp = document.getElementById(`${prefix}_stu_${colNum}`);
            const sidInp = document.getElementById(`${prefix}_schedId_${colNum}`);
            if (stuInp) stuInp.value = e.target.value;
            if (sidInp && opt?.dataset?.sid) sidInp.value = opt.dataset.sid;
          });
          document.getElementById(`${prefix}_chkSub_${colNum}`)?.addEventListener('change', () => {
            updateHandoverTransferBar(prefix);
          });
        });
      }

      if (currentUser?.role === 'teacher') {
        const tchInp = document.getElementById(`${prefix}_teacher`);
        if (tchInp && !tchInp.value) {
          tchInp.value = currentUser.linkedTeacherName || currentUser.name || '';
        }
        const brInp = document.getElementById(`${prefix}_branch`);
        if (brInp && !brInp.value && currentUser.branch) {
          brInp.value = currentUser.branch;
        }
      }

      [2, 3].forEach((colNum) => {
        container.querySelector(`[data-rep-copy-cl1="${prefix}_${colNum}"]`)?.addEventListener('change', (e) => {
          if (e.target.checked) {
            document.getElementById(`${prefix}_cl1_${colNum}`).value = document.getElementById(`${prefix}_cl1_1`).value;
            document.getElementById(`${prefix}_eval1_${colNum}`).value = document.getElementById(`${prefix}_eval1_1`).value;
          }
        });
        container.querySelector(`[data-rep-copy-cl2="${prefix}_${colNum}"]`)?.addEventListener('change', (e) => {
          if (e.target.checked) {
            document.getElementById(`${prefix}_cl2_${colNum}`).value = document.getElementById(`${prefix}_cl2_1`).value;
            document.getElementById(`${prefix}_eval2_${colNum}`).value = document.getElementById(`${prefix}_eval2_1`).value;
          }
        });
        container.querySelector(`[data-rep-copy-hw="${prefix}_${colNum}"]`)?.addEventListener('change', (e) => {
          if (e.target.checked) {
            document.getElementById(`${prefix}_hw_${colNum}`).value = document.getElementById(`${prefix}_hw_1`).value;
            document.getElementById(`${prefix}_hwNext_${colNum}`).checked = document.getElementById(`${prefix}_hwNext_1`).checked;
          }
        });
        container.querySelector(`[data-rep-copy-memo="${prefix}_${colNum}"]`)?.addEventListener('change', (e) => {
          if (e.target.checked) {
            document.getElementById(`${prefix}_memo_${colNum}`).value = document.getElementById(`${prefix}_memo_1`).value;
          }
        });
      });

      const subBtn = document.getElementById(`${prefix}_submitBtn`);
      if (subBtn && !subBtn.dataset.bound) {
        subBtn.dataset.bound = '1';
        subBtn.addEventListener('click', async () => {
          const msgEl = document.getElementById(`${prefix}_msg`);
          const date = document.getElementById(`${prefix}_date`)?.value || '';
          const classType = container.querySelector(`input[name="${prefix}_classType"]:checked`)?.value || '通常CL';
          const timeSlot = document.getElementById(`${prefix}_timeSlot`)?.value || '';
          const branch = document.getElementById(`${prefix}_branch`)?.value.trim() || '';
          const teacherName = document.getElementById(`${prefix}_teacher`)?.value.trim() || '';
          const targetTransferTeacher = document.getElementById(`${prefix}_transferTeacher`)?.value.trim() || '';

          const columns = [1, 2, 3].map((colNum) => {
            const stuName = document.getElementById(`${prefix}_stu_${colNum}`)?.value.trim() || '';
            const hwDone = document.getElementById(`${prefix}_hwDone_${colNum}`)?.checked;
            const subChk = Boolean(document.getElementById(`${prefix}_chkSub_${colNum}`)?.checked);
            return {
              scheduleId: document.getElementById(`${prefix}_schedId_${colNum}`)?.value || '',
              studentName: stuName,
              cl1Content: document.getElementById(`${prefix}_cl1_${colNum}`)?.value.trim() || '',
              cl1Eval: document.getElementById(`${prefix}_eval1_${colNum}`)?.value.trim() || '',
              cl2Content: document.getElementById(`${prefix}_cl2_${colNum}`)?.value.trim() || '',
              cl2Eval: document.getElementById(`${prefix}_eval2_${colNum}`)?.value.trim() || '',
              homework: document.getElementById(`${prefix}_hw_${colNum}`)?.value.trim() || '',
              homeworkNextSlotNote: Boolean(document.getElementById(`${prefix}_hwNext_${colNum}`)?.checked),
              homeworkStatus: hwDone ? '済' : '未',
              homeworkUnfinishedDetail: document.getElementById(`${prefix}_hwUnfinished_${colNum}`)?.value.trim() || '',
              memoComment: document.getElementById(`${prefix}_memo_${colNum}`)?.value.trim() || '',
              reportCheck: Boolean(document.getElementById(`${prefix}_chkReport_${colNum}`)?.checked),
              substituteHandoverCheck: subChk,
              targetTransferTeacher: subChk ? targetTransferTeacher : '',
            };
          }).filter((c) => c.studentName);

          if (!date || !timeSlot || columns.length === 0) {
            if (msgEl) {
              msgEl.style.color = '#c53030';
              msgEl.textContent = '授業日・コマ・生徒氏名（1名以上）を入力してください。';
            }
            return;
          }

          const res = await apiFetch('/api/schedules', {
            method: 'POST',
            body: JSON.stringify({
              action: 'SUBMIT_LESSON_REPORT',
              payload: {
                report: { date, classType, timeSlot, branch, teacherName, targetTransferTeacher, columns },
              },
            }),
          });

          if (!res.ok) {
            if (msgEl) {
              msgEl.style.color = '#c53030';
              msgEl.textContent = res.error || '指導報告書の提出に失敗しました';
            }
            return;
          }

          // If targetTransferTeacher was specified on handover reports, transfer them immediately too
          const savedList = Array.isArray(res.reports) ? res.reports : [];
          if (targetTransferTeacher) {
            for (const rep of savedList) {
              if (rep.substituteHandoverCheck) {
                await apiFetch('/api/schedules', {
                  method: 'POST',
                  body: JSON.stringify({
                    action: 'TRANSFER_HANDOVER_TO_TEACHER',
                    payload: {
                      reportId: rep.reportId,
                      targetTeacherName: targetTransferTeacher,
                    },
                  }),
                });
              }
            }
          }

          const deliveries = Array.isArray(res.lineDeliveries) ? res.lineDeliveries : [];
          if (msgEl) {
            msgEl.style.color = '#2f855a';
            msgEl.textContent = `指導報告書（${columns.length}名分）を提出し、該当生徒・保護者・本部（通知対象${deliveries.length}件）へ配信・履歴保存しました。`;
          }
          [1, 2, 3].forEach((colNum) => {
            document.getElementById(`${prefix}_stu_${colNum}`).value = '';
            document.getElementById(`${prefix}_schedId_${colNum}`).value = '';
            document.getElementById(`${prefix}_cl1_${colNum}`).value = '';
            document.getElementById(`${prefix}_eval1_${colNum}`).value = '';
            document.getElementById(`${prefix}_cl2_${colNum}`).value = '';
            document.getElementById(`${prefix}_eval2_${colNum}`).value = '';
            document.getElementById(`${prefix}_hw_${colNum}`).value = '';
            document.getElementById(`${prefix}_hwUnfinished_${colNum}`).value = '';
            document.getElementById(`${prefix}_hwDone_${colNum}`).checked = false;
            document.getElementById(`${prefix}_memo_${colNum}`).value = '';
            document.getElementById(`${prefix}_chkSub_${colNum}`).checked = false;
          });
          updateHandoverTransferBar(prefix);

          if (currentUser?.role === 'teacher') {
            await loadRolePortalData();
          } else {
            await loadAllData();
          }
        });
      }
    }

    async function fillReportFormFromUnsubmitted(prefix, item) {
      bindReportFormEvents(prefix);
      const dateEl = document.getElementById(`${prefix}_date`);
      const slotEl = document.getElementById(`${prefix}_timeSlot`);
      const brEl = document.getElementById(`${prefix}_branch`);
      const tchEl = document.getElementById(`${prefix}_teacher`);
      if (dateEl && item.date) dateEl.value = item.date;
      if (slotEl && item.timeSlot) slotEl.value = item.timeSlot;
      if (brEl && item.branch) brEl.value = item.branch;
      if (tchEl && item.teacherName) tchEl.value = item.teacherName;

      await syncReportFromScheduleSlot(prefix, item.teacherName || '');
      document.getElementById(`${prefix}ReportFormContainer`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    function renderReportsWorkspace() {
      bindReportFormEvents('hq');
      syncReportFromScheduleSlot('hq');

      const unsub = state.unsubmittedReports || [];
      const sumEl = document.getElementById('hqUnsubmittedSummary');
      if (sumEl) {
        sumEl.textContent = unsub.length
          ? `未提出件数: ${unsub.length}件（授業終了後24時間超過）`
          : '現在、24時間超過の未提出指導報告書はありません';
      }

      const unsubBody = document.getElementById('hqUnsubmittedReportsBody');
      if (unsubBody) {
        unsubBody.innerHTML = unsub.length
          ? unsub.map((u, idx) => `
              <tr>
                <td>${u.date}</td>
                <td>${u.dayOfWeek || ''}</td>
                <td>${u.timeSlot}</td>
                <td>${u.branch || ''}</td>
                <td><strong>${u.teacherName}</strong></td>
                <td><strong>${u.studentName}</strong></td>
                <td>${u.subject || ''}</td>
                <td>${(u.deadlineAt || '').slice(0, 16).replace('T', ' ')}</td>
                <td style="color:#c53030; font-weight:700;">+${u.overdueHours}時間</td>
                <td style="white-space:nowrap;">
                  <button class="primary" data-hq-fill-unsub="${idx}">報告書を作成</button>
                  <button class="danger" data-hq-del-unsub="${idx}" style="margin-left:4px;">削除</button>
                </td>
              </tr>
            `).join('')
          : '<tr><td colspan="10">24時間超過の未提出データはありません</td></tr>';

        unsubBody.querySelectorAll('[data-hq-fill-unsub]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const item = unsub[Number(btn.dataset.hqFillUnsub)];
            if (item) await fillReportFormFromUnsubmitted('hq', item);
          });
        });

        unsubBody.querySelectorAll('[data-hq-del-unsub]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const item = unsub[Number(btn.dataset.hqDelUnsub)];
            if (!item) return;
            if (!confirm(`${item.date} ${item.timeSlot}「${item.studentName}（担当: ${item.teacherName}）」を指導報告書未提出リストから削除（除外）しますか？`)) {
              return;
            }
            const res = await apiFetch('/api/schedules', {
              method: 'POST',
              body: JSON.stringify({
                action: 'DISMISS_UNSUBMITTED_REPORT',
                payload: { item },
              }),
            });
            if (!res.ok) {
              alert(res.error || '未提出リストの削除に失敗しました');
              return;
            }
            state.unsubmittedReports = (state.unsubmittedReports || []).filter(
              (x) => !(x.scheduleId === item.scheduleId && x.date === item.date && x.timeSlot === item.timeSlot && x.studentName === item.studentName)
            );
            renderReportsWorkspace();
          });
        });

        const bulkDelBtn = document.getElementById('hqBulkDeleteUnsubBtn');
        if (bulkDelBtn) {
          bulkDelBtn.disabled = unsub.length === 0;
          bulkDelBtn.onclick = async () => {
            if (!unsub.length) return;
            if (!confirm(`現在表示中の未提出指導報告書 ${unsub.length}件 を一括削除（除外）しますか？`)) {
              return;
            }
            const res = await apiFetch('/api/schedules', {
              method: 'POST',
              body: JSON.stringify({
                action: 'BULK_DISMISS_UNSUBMITTED_REPORTS',
                payload: { items: unsub },
              }),
            });
            if (!res.ok) {
              alert(res.error || '未提出リストの一括削除に失敗しました');
              return;
            }
            const removeSet = new Set(
              unsub.map((x) => `${x.scheduleId || ''}::${x.date || ''}::${x.timeSlot || ''}::${x.studentName || ''}`)
            );
            state.unsubmittedReports = (state.unsubmittedReports || []).filter(
              (x) => !removeSet.has(`${x.scheduleId || ''}::${x.date || ''}::${x.timeSlot || ''}::${x.studentName || ''}`)
            );
            renderReportsWorkspace();
          };
        }
      }

      // Render HQ Handover History & Transfer Table
      const handoverList = (state.reports || [])
        .filter((r) => Boolean(r.substituteHandoverCheck))
        .sort((a, b) => String(b.submittedAt || '').localeCompare(String(a.submittedAt || '')));

      const hoSum = document.getElementById('hqHandoverSummary');
      if (hoSum) {
        hoSum.textContent = `代行引継 履歴件数: ${handoverList.length}件`;
      }

      const teacherNames = getAllTeacherNames();
      const hoBody = document.getElementById('hqHandoverHistoryBody');
      if (hoBody) {
        hoBody.innerHTML = handoverList.length
          ? handoverList.map((r, idx) => {
              const repId = r.reportId || r.id || '';
              const defaultTarget = r.transferredToTeacher || r.targetTransferTeacher || '';
              const opts = ['<option value="">転送先講師を選択</option>']
                .concat(teacherNames.map((tn) => `<option value="${tn.replace(/"/g, '&quot;')}" ${tn === defaultTarget ? 'selected' : ''}>${tn}</option>`))
                .join('');
              const statusBadge = r.transferredToTeacher
                ? `<span class="status-pill st-rescheduled">転送済 → ${r.transferredToTeacher}</span><br><small>${(r.transferredAt || '').slice(0, 16).replace('T', ' ')}</small>`
                : `<span class="status-pill st-absent">本部履歴保管中</span>`;
              return `
                <tr>
                  <td>${r.date}<br><small>${r.timeSlot}</small></td>
                  <td>${r.branch || ''}</td>
                  <td>${r.teacherName || ''}</td>
                  <td><strong>${r.studentName || ''}</strong></td>
                  <td>
                    <div>CL①: ${r.cl1Content || '-'} / CL②: ${r.cl2Content || '-'}</div>
                    <div>宿題: ${r.homework || '-'} (${r.homeworkStatus || '未'})</div>
                    <div>メモ: ${r.memoComment || '-'}</div>
                  </td>
                  <td>
                    <select data-ho-teacher-select="${idx}">${opts}</select>
                    <input type="text" data-ho-teacher-input="${idx}" list="masterTeacherNamesList" value="${defaultTarget.replace(/"/g, '&quot;')}" placeholder="講師名手入力可" style="width:140px; margin-top:4px;" />
                  </td>
                  <td>${statusBadge}</td>
                  <td><button class="primary" data-ho-transfer-btn="${repId}" data-ho-idx="${idx}">講師へ転送</button></td>
                </tr>
              `;
            }).join('')
          : '<tr><td colspan="8">「代行引継」チェック付きの指導報告書履歴はありません</td></tr>';

        hoBody.querySelectorAll('[data-ho-teacher-select]').forEach((sel) => {
          sel.addEventListener('change', () => {
            const idx = sel.dataset.hoTeacherSelect;
            const inp = hoBody.querySelector(`[data-ho-teacher-input="${idx}"]`);
            if (inp && sel.value) inp.value = sel.value;
          });
        });

        hoBody.querySelectorAll('[data-ho-transfer-btn]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const repId = btn.dataset.hoTransferBtn;
            const idx = btn.dataset.hoIdx;
            const inp = hoBody.querySelector(`[data-ho-teacher-input="${idx}"]`);
            const sel = hoBody.querySelector(`[data-ho-teacher-select="${idx}"]`);
            const targetTeacherName = (inp?.value.trim() || sel?.value.trim() || '');
            if (!targetTeacherName) {
              alert('転送先の講師名を選択または入力してください');
              return;
            }
            const res = await apiFetch('/api/schedules', {
              method: 'POST',
              body: JSON.stringify({
                action: 'TRANSFER_HANDOVER_TO_TEACHER',
                payload: { reportId: repId, targetTeacherName },
              }),
            });
            if (!res.ok) {
              alert(res.error || '講師への転送に失敗しました');
              return;
            }
            alert(`代行引継レポートを「${targetTeacherName}」先生へ転送し、本部履歴に記録しました`);
            await loadAllData();
          });
        });
      }

      const kw = (document.getElementById('hqReportHistoryFilter')?.value || '').trim().toLowerCase();
      const histList = (state.reports || [])
        .filter((r) => {
          if (!kw) return true;
          const hay = `${r.date} ${r.branch} ${r.teacherName} ${r.studentName} ${r.cl1Content} ${r.memoComment}`.toLowerCase();
          return hay.includes(kw);
        })
        .sort((a, b) => String(b.submittedAt || '').localeCompare(String(a.submittedAt || '')));

      const histBody = document.getElementById('hqReportHistoryBody');
      if (histBody) {
        histBody.innerHTML = histList.length
          ? histList.map((r) => `
              <tr>
                <td>${r.date}<br><small>${r.timeSlot}</small></td>
                <td>${r.classType || '通常CL'}<br><small>${r.branch || ''}</small></td>
                <td>${r.teacherName || ''}</td>
                <td><strong>${r.studentName || ''}</strong></td>
                <td>${r.cl1Content || '-'}<br><small>評価: ${r.cl1Eval || '-'}</small></td>
                <td>${r.cl2Content || '-'}<br><small>評価: ${r.cl2Eval || '-'}</small></td>
                <td>${r.homework || '-'}<br><small>状態: ${r.homeworkStatus || '未'} ${r.homeworkUnfinishedDetail || ''}</small></td>
                <td>${r.memoComment || '-'}</td>
                <td>
                  ${r.reportCheck ? '☑指報 ' : ''}${r.substituteHandoverCheck ? '☑代行引継' : ''}
                  ${r.transferredToTeacher ? `<br><small>転送先: ${r.transferredToTeacher}</small>` : ''}
                  <br><small>${(r.submittedAt || '').slice(0, 16).replace('T', ' ')}</small>
                  ${r.isLate ? '<br><span style="color:#c53030;font-weight:700;">24h超過提出</span>' : ''}
                </td>
              </tr>
            `).join('')
          : '<tr><td colspan="9">提出済みの指導報告書履歴はありません</td></tr>';
      }
    }

    document.getElementById('hqReportHistoryFilter')?.addEventListener('input', renderReportsWorkspace);

    function renderTeacherPortalReportSection() {
      bindReportFormEvents('portal');
      syncReportFromScheduleSlot('portal');
      const myUnsub = (state.unsubmittedReports || []).filter((u) => matchesLinkedTeacher(u.teacherName, currentUser));
      const sumEl = document.getElementById('portalUnsubmittedSummary');
      if (sumEl) {
        sumEl.textContent = myUnsub.length
          ? `未提出が ${myUnsub.length}件 あります（授業終了後24時間超過）`
          : '現在、24時間超過の未提出授業はありません';
      }
      const tbody = document.getElementById('portalUnsubmittedBody');
      if (tbody) {
        tbody.innerHTML = myUnsub.length
          ? myUnsub.map((u, idx) => `
              <tr>
                <td>${u.date}</td>
                <td>${u.timeSlot}</td>
                <td>${u.branch || ''}</td>
                <td><strong>${u.studentName}</strong></td>
                <td>${u.subject || ''}</td>
                <td>${(u.deadlineAt || '').slice(0, 16).replace('T', ' ')}</td>
                <td><button class="primary" data-portal-fill-unsub="${idx}">この授業を記入</button></td>
              </tr>
            `).join('')
          : '<tr><td colspan="7">未提出の授業はありません</td></tr>';

        tbody.querySelectorAll('[data-portal-fill-unsub]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const item = myUnsub[Number(btn.dataset.portalFillUnsub)];
            if (item) await fillReportFormFromUnsubmitted('portal', item);
          });
        });
      }
    }

    function renderPortalReportHistory(role) {
      const list = (state.reports || [])
        .filter((r) => {
          if (role === 'teacher') {
            return matchesLinkedTeacher(r.teacherName, currentUser) ||
                   matchesLinkedTeacher(r.transferredToTeacher, currentUser) ||
                   matchesLinkedTeacher(r.targetTransferTeacher, currentUser);
          }
          return matchesLinkedStudent(r.studentName, currentUser);
        })
        .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || String(b.submittedAt || '').localeCompare(String(a.submittedAt || '')));

      const sumEl = document.getElementById('portalReportHistorySummary');
      if (sumEl) {
        sumEl.textContent = `閲覧可能な指導報告書履歴: ${list.length}件`;
      }
      const tbody = document.getElementById('portalReportHistoryBody');
      if (tbody) {
        tbody.innerHTML = list.length
          ? list.map((r) => {
              const isTransferredToMe = role === 'teacher' && !matchesLinkedTeacher(r.teacherName, currentUser);
              return `
                <tr>
                  <td>${r.date}<br><small>${r.timeSlot}</small></td>
                  <td>${r.classType || '通常CL'}${isTransferredToMe ? '<br><span class="status-pill st-rescheduled">代行引継転送</span>' : ''}<br><small>${r.branch || ''}</small></td>
                  <td>${r.teacherName || ''}</td>
                  <td><strong>${r.studentName || ''}</strong></td>
                  <td>${r.cl1Content || '-'}<br><small>評価: ${r.cl1Eval || '-'}</small></td>
                  <td>${r.cl2Content || '-'}<br><small>評価: ${r.cl2Eval || '-'}</small></td>
                  <td>${r.homework || '-'}<br><small>確認: ${r.homeworkStatus || '未'} ${r.homeworkUnfinishedDetail || ''}</small></td>
                  <td>${r.memoComment || '-'}</td>
                </tr>
              `;
            }).join('')
          : '<tr><td colspan="8">表示できる指導報告書履歴はまだありません</td></tr>';
      }
    }
