import crypto from 'node:crypto';
import {
  getDocById,
  listDocs,
  saveDoc,
  deleteDocById,
  hashPassword,
  validatePasswordStrength,
  signSessionToken,
  requireAuth,
  revokeUserSessions,
  isFirestoreEnabled,
  sendJson,
  writeAuditLog,
  getClientIp,
  namesMatch,
  claimLineIdentity,
  releaseLineIdentity,
} from './_utils.js';
import { verifyLineIdToken } from '../lib/line-auth.js';

const VALID_ROLES = ['hq', 'reception', 'teacher', 'student', 'parent'];
const SELF_REGISTER_ROLES = ['teacher', 'student', 'parent'];

function sanitizeAccountForClient(acc, viewerRole) {
  const { password: _p, passwordHash: _ph, ...safe } = acc;
  if (viewerRole === 'hq') {
    return {
      ...safe,
      id: safe.id || safe.loginId,
      loginId: safe.loginId || safe.id,
      role: safe.role || 'student',
      branch: safe.branch || '',
      name: safe.name || safe.loginId || safe.id,
    };
  }
  // Reception sees operational roster without sensitive raw lineUserId/credentials
  const { lineUserId: _l, ...receptionSafe } = safe;
  return {
    ...receptionSafe,
    id: receptionSafe.id || receptionSafe.loginId,
    loginId: receptionSafe.loginId || receptionSafe.id,
    role: receptionSafe.role || 'student',
    branch: receptionSafe.branch || '',
    name: receptionSafe.name || receptionSafe.loginId || receptionSafe.id,
  };
}

export default async function handler(req, res) {
  if (req.method === 'POST' && req.body?.action === 'SELF_REGISTER') {
    try {
      const reg = req.body?.payload?.account || req.body || {};
      const role = String(reg.role || '').trim();
      const loginId = String(reg.loginId || '').trim();
      const name = String(reg.name || '').trim();
      const kanjiName = String(reg.kanjiName || '').trim();
      const branch = String(reg.branch || '').trim();
      const lineFriendRegistered = false;
      const lineIdToken = String(req.body?.lineIdToken || req.body?.payload?.lineIdToken || '').trim();
      const lineIdentity = await verifyLineIdToken(lineIdToken);
      if (!lineIdentity.ok) {
        return sendJson(res, lineIdentity.code === 'LINE_NOT_CONFIGURED' ? 503 : 401, { ok: false, error: lineIdentity.error, code: lineIdentity.code });
      }
      const linkedStudentName = String(reg.linkedStudentName || '').trim();
      const linkedTeacherName = String(reg.linkedTeacherName || '').trim();
      const password = String(reg.password || '').trim();
      const agreed = Boolean(reg.agreed);

      if (!agreed) {
        return sendJson(res, 400, { ok: false, error: '必要事項および注意喚起への同意にチェックを入れてください' });
      }
      if (!SELF_REGISTER_ROLES.includes(role)) {
        return sendJson(res, 400, { ok: false, error: '新規申請可能な役職は 講師・生徒・保護者 です' });
      }
      if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(loginId)) {
        return sendJson(res, 400, { ok: false, error: 'ログインIDは半角英数字・._- の3〜32文字で入力してください' });
      }
      if (!name && !kanjiName) {
        return sendJson(res, 400, { ok: false, error: '氏名（または漢字氏名）を入力してください' });
      }
      const pwCheck = validatePasswordStrength(password);
      if (!pwCheck.ok) {
        return sendJson(res, 400, { ok: false, error: pwCheck.error });
      }


      const combinedName =
        kanjiName && name && !name.includes(kanjiName)
          ? `${name}（${kanjiName}）`
          : kanjiName || name;

      const pendingDoc = {
        id: loginId,
        loginId,
        name: combinedName,
        kanjiName,
        role,
        branch,
        lineFriendRegistered,
        lineFriendStatus: 'unknown',
        lineNotificationMode: 'line_identity',
        linkedStudentName,
        linkedTeacherName,
        passwordHash: hashPassword(password),
        mustChangePassword: false,
        status: '承認待ち',
        selfRegisteredAt: new Date().toISOString(),
        approvedBy: null,
        approvedAt: null,
      };

      const claim = await claimLineIdentity(loginId, lineIdentity.lineUserId, { accountData: pendingDoc });
      if (!claim.ok) {
        const message = claim.reason === 'account_exists' ? `ログインID「${loginId}」は既に登録または申請中です` : claim.reason === 'line_already_linked' ? 'このLINEアカウントは既に別のGRITアカウントに連携されています' : 'LINE連携を完了できませんでした';
        return sendJson(res, 409, { ok: false, error: message });
      }
      const saved = claim.account;
      await writeAuditLog({
        action: 'SELF_REGISTER_SUBMITTED',
        targetAccountId: loginId,
        role,
        branch,
        ip: getClientIp(req),
      });

      const { password: _p, passwordHash: _ph, ...safeAccount } = saved;
      return sendJson(res, 200, {
        ok: true,
        account: safeAccount,
        message: '新規登録申請を受け付けました。本部との相互確認完了後にログイン可能となります。',
      });
    } catch (err) {
      console.error('Self-register error:', err);
      return sendJson(res, 500, { ok: false, error: err.message || '新規登録申請でエラーが発生しました' });
    }
  }

  // Allow password change even when mustChangePassword=true
  if (req.method === 'POST' && req.body?.action === 'CHANGE_PASSWORD') {
    const authPw = await requireAuth(req, [], { allowPasswordChangeOnly: true });
    if (!authPw.ok) {
      return sendJson(res, authPw.status, { ok: false, error: authPw.error });
    }
    try {
      const { currentPassword, newPassword } = req.body?.payload || req.body || {};
      const pwCheck = validatePasswordStrength(newPassword);
      if (!pwCheck.ok) {
        return sendJson(res, 400, { ok: false, error: pwCheck.error });
      }
      if (!currentPassword) {
        return sendJson(res, 400, { ok: false, error: '現在のパスワードを入力してください' });
      }
      if (String(currentPassword) === String(newPassword)) {
        return sendJson(res, 400, { ok: false, error: '現在のパスワードとは異なる新しいパスワードを設定してください' });
      }

      const acc = await getDocById('accounts', authPw.user.id);
      if (!acc) {
        return sendJson(res, 404, { ok: false, error: 'アカウントが見つかりません' });
      }
      const { verifyPassword } = await import('./_utils.js');
      if (!verifyPassword(String(currentPassword), acc.passwordHash)) {
        return sendJson(res, 401, { ok: false, error: '現在のパスワードが正しくありません' });
      }

      const updated = await saveDoc('accounts', acc.id, {
        passwordHash: hashPassword(String(newPassword)),
        mustChangePassword: false,
        passwordChangedAt: new Date().toISOString(),
      });
      await revokeUserSessions(acc.id, 'password_changed');

      await writeAuditLog({
        action: 'PASSWORD_CHANGED',
        actorId: authPw.user.id,
        role: authPw.user.role,
        ip: getClientIp(req),
      });

      const nextToken = signSessionToken({
        id: updated.id,
        loginId: updated.loginId || updated.id,
        name: updated.name,
        kanjiName: updated.kanjiName || '',
        role: updated.role || 'student',
        branch: updated.branch || '',
        lineFriendRegistered: Boolean(updated.lineFriendRegistered ?? true),
        linkedStudentId:
          updated.linkedStudentId ||
          (Array.isArray(updated.linkedStudentIds) ? updated.linkedStudentIds[0] || '' : ''),
        linkedStudentIds: Array.isArray(updated.linkedStudentIds) ? updated.linkedStudentIds : [],
        linkedTeacherId: updated.linkedTeacherId || '',
        linkedStudentName: updated.linkedStudentName || '',
        linkedTeacherName: updated.linkedTeacherName || '',
        mustChangePassword: false,
      });

      const { password: _p, passwordHash: _ph, ...safeAccount } = updated;
      return sendJson(res, 200, {
        ok: true,
        token: nextToken,
        mustChangePassword: false,
        account: { ...safeAccount, mustChangePassword: false },
        message: 'パスワードを変更しました',
      });
    } catch (err) {
      console.error('Change password error:', err);
      return sendJson(res, 500, { ok: false, error: err.message || 'パスワード変更に失敗しました' });
    }
  }

  const auth = await requireAuth(req);
  if (!auth.ok) {
    return sendJson(res, auth.status, { ok: false, error: auth.error, code: auth.code });
  }

  try {
    if (req.method === 'GET') {
      // Strictly restrict account directory access to HQ and Reception
      if (!['hq', 'reception'].includes(auth.user.role)) {
        await writeAuditLog({
          action: 'UNAUTHORIZED_ACCOUNTS_GET',
          actorId: auth.user.id,
          role: auth.user.role,
          ip: getClientIp(req),
        });
        return sendJson(res, 403, { ok: false, error: 'アカウント一覧を取得する権限がありません' });
      }

      const docs = await listDocs('accounts');
      const recBranch = String(auth.user.branch || '').trim();
      const hasAllBranchScope = Boolean(auth.user.allBranchesAccess) || recBranch === '全支部';
      if (auth.user.role === 'reception' && !hasAllBranchScope && !recBranch) {
        return sendJson(res, 403, { ok: false, error: '担当支部が未設定の受付アカウントはアカウント一覧を参照できません' });
      }

      const filteredDocs =
        auth.user.role === 'hq' || hasAllBranchScope
          ? docs
          : docs.filter((acc) => String(acc.branch || '').trim() === recBranch);

      const safeList = filteredDocs.map((acc) => sanitizeAccountForClient(acc, auth.user.role));
      return sendJson(res, 200, {
        ok: true,
        storage: isFirestoreEnabled() ? 'firestore' : 'memory',
        accounts: safeList,
      });
    }

    if (req.method === 'POST') {
      const roleCheck = await requireAuth(req, ['hq', 'reception']);
      if (!roleCheck.ok) {
        return sendJson(res, roleCheck.status, { ok: false, error: '役職アカウント管理の権限がありません' });
      }

      const { action, payload } = req.body || {};

      if (action === 'CREATE_ACCOUNT' || !action) {
        const acc = payload?.account || req.body || {};
        const loginId = String(acc.loginId || acc.id || '').trim();
        const name = String(acc.name || '').trim();
        const kanjiName = String(acc.kanjiName || '').trim();
        const role = String(acc.role || '').trim();
        const branch = String(acc.branch || '').trim();
        const password = String(acc.password || '').trim();
        const lineUserId = ''; // LINE ID is assigned only by verified LIFF login/registration
        const lineFriendRegistered = false;
       const linkedStudentId = String(acc.linkedStudentId || '').trim();
      const linkedStudentIds = Array.isArray(acc.linkedStudentIds)
         ? acc.linkedStudentIds.map((v) => String(v || '').trim()).filter(Boolean)
         : linkedStudentId
           ? [linkedStudentId]
           : [];
      const linkedTeacherId = String(acc.linkedTeacherId || '').trim(); 
        const linkedStudentName = String(acc.linkedStudentName || '').trim();
        const linkedTeacherName = String(acc.linkedTeacherName || '').trim();

        if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(loginId)) {
          return sendJson(res, 400, { ok: false, error: 'ログインIDは半角英数字・._- の3〜32文字で入力してください' });
        }
        if (!name && !kanjiName) {
          return sendJson(res, 400, { ok: false, error: '氏名・表示名（または漢字氏名）を入力してください' });
        }
        if (!VALID_ROLES.includes(role)) {
          return sendJson(res, 400, { ok: false, error: '有効な役職を選択してください（hq / reception / teacher / student / parent）' });
        }
        if (role === 'hq' && auth.user.role !== 'hq') {
          return sendJson(res, 403, { ok: false, error: '最上役職「本部（hq）」のアカウント作成は本部権限のみ可能です' });
        }
        if (auth.user.role === 'reception') {
         const recBr = String(auth.user.branch || '').trim();
         const hasAllBr = Boolean(auth.user.allBranchesAccess) || recBr === '全支部';
         if (!hasAllBr && (!recBr || !branch || branch !== recBr)) {
           return sendJson(res, 403, { ok: false, error: '自担当支部以外のアカウント作成権限がありません' });
         }
         }

        const effectivePassword =
          password ||
          (acc.generateTempPassword ? crypto.randomBytes(9).toString('base64url') : '');
        const pwCheck = validatePasswordStrength(effectivePassword);
        if (!pwCheck.ok) {
          return sendJson(res, 400, { ok: false, error: pwCheck.error });
        }

        const existing = await getDocById('accounts', loginId);
        if (existing) {
          return sendJson(res, 409, { ok: false, error: `ログインID「${loginId}」は既に登録されています` });
        }

        const combinedCreateName =
          kanjiName && name && !name.includes(kanjiName)
            ? `${name}（${kanjiName}）`
            : kanjiName || name;

        const docData = {
          id: loginId,
          loginId,
          name: combinedCreateName,
          kanjiName,
          role,
          branch,
          lineUserId,
          lineFriendRegistered,
          lineFriendStatus: 'unknown',
          lineNotificationMode: 'line_identity',
          linkedStudentId: linkedStudentId || linkedStudentIds[0] || '',
          linkedStudentIds,
          linkedTeacherId,
          linkedStudentName,
          linkedTeacherName,
          passwordHash: hashPassword(effectivePassword),
          mustChangePassword: acc.mustChangePassword !== false,
          status: acc.status || '有効',
          createdBy: auth.user.id,
        };

        const saved = await saveDoc('accounts', loginId, docData);
        await writeAuditLog({
          action: 'ACCOUNT_CREATED',
          actorId: auth.user.id,
          actorRole: auth.user.role,
          targetAccountId: loginId,
          targetRole: role,
          branch,
          ip: getClientIp(req),
        });

        const { password: _p, passwordHash: _ph, ...safeAccount } = saved;
        return sendJson(res, 200, {
          ok: true,
          account: safeAccount,
          ...(acc.generateTempPassword ? { generatedPassword: effectivePassword } : {}),
        });
      }

      if (action === 'UPDATE_ACCOUNT') {
        const acc = payload?.account || {};
        const targetId = String(acc.id || acc.loginId || '').trim();
        if (!targetId) {
          return sendJson(res, 400, { ok: false, error: '対象アカウントIDが必要です' });
        }
        const current = await getDocById('accounts', targetId);
        if (!current) {
          return sendJson(res, 404, { ok: false, error: '対象アカウントが見つかりません' });
        }

        const nextRole = acc.role && VALID_ROLES.includes(acc.role) ? acc.role : (current.role || 'student');
        if ((nextRole === 'hq' || current.role === 'hq') && auth.user.role !== 'hq') {
          return sendJson(res, 403, { ok: false, error: '最上役職「本部（hq）」の付与・変更は本部権限のみ可能です' });
        }

        const currentBranch = String(current.branch || '').trim();
        const nextBranch = String(acc.branch !== undefined ? acc.branch : current.branch || '').trim();

        if (auth.user.role === 'reception') {
          const recBranch = String(auth.user.branch || '').trim();
          const hasAllBranchScope = Boolean(auth.user.allBranchesAccess) || recBranch === '全支部';
          if (!hasAllBranchScope && (currentBranch !== recBranch || nextBranch !== recBranch)) {
            return sendJson(res, 403, { ok: false, error: '自担当支部以外のアカウント更新や支部変更はできません' });
          }
          if (acc.role && acc.role !== current.role) {
            return sendJson(res, 403, { ok: false, error: '受付権限ではアカウントの役職を変更できません' });
          }
        }

        const patch = {
          name: acc.name !== undefined ? String(acc.name).trim() : current.name,
          kanjiName: acc.kanjiName !== undefined ? String(acc.kanjiName).trim() : (current.kanjiName || ''),
          role: nextRole,
          branch: acc.branch !== undefined ? String(acc.branch).trim() : current.branch,
          lineUserId: current.lineUserId || '',
          lineFriendRegistered: current.lineFriendRegistered ?? false,
          linkedStudentId:
            acc.linkedStudentId !== undefined ? String(acc.linkedStudentId).trim() : (current.linkedStudentId || ''),
          linkedStudentIds: Array.isArray(acc.linkedStudentIds)
            ? acc.linkedStudentIds.map((v) => String(v || '').trim()).filter(Boolean)
            : (Array.isArray(current.linkedStudentIds) ? current.linkedStudentIds : []),
          linkedTeacherId:
            acc.linkedTeacherId !== undefined ? String(acc.linkedTeacherId).trim() : (current.linkedTeacherId || ''),
          linkedStudentName:
            acc.linkedStudentName !== undefined ? String(acc.linkedStudentName).trim() : (current.linkedStudentName || ''),
          linkedTeacherName:
            acc.linkedTeacherName !== undefined ? String(acc.linkedTeacherName).trim() : (current.linkedTeacherName || ''),
          status: acc.status !== undefined ? String(acc.status).trim() : (current.status || '有効'),
          ...(acc.status === '有効' && current.status === '承認待ち'
            ? { approvedBy: auth.user.id, approvedAt: new Date().toISOString() }
            : {}),
        };

        if (acc.password && String(acc.password).trim()) {
          const pwCheck = validatePasswordStrength(String(acc.password).trim());
          if (!pwCheck.ok) {
            return sendJson(res, 400, { ok: false, error: pwCheck.error });
          }
          patch.passwordHash = hashPassword(String(acc.password).trim());
          patch.mustChangePassword = acc.mustChangePassword !== undefined ? Boolean(acc.mustChangePassword) : true;
        }

        const saved = await saveDoc('accounts', targetId, patch);
        if (patch.status === '無効' || patch.passwordHash) {
          await revokeUserSessions(targetId, patch.status === '無効' ? 'account_disabled' : 'password_reset');
        }
        await writeAuditLog({
          action: 'ACCOUNT_UPDATED',
          actorId: auth.user.id,
          actorRole: auth.user.role,
          targetAccountId: targetId,
          status: patch.status,
          ip: getClientIp(req),
        });

        if (saved.role === 'student' && (saved.status === '有効' || !saved.status)) {
          const stuDisplayName = String(saved.linkedStudentName || saved.kanjiName || saved.name || '').trim();
          if (stuDisplayName) {
            const existingQuotas = await listDocs('student_quotas');
            const alreadyExists = existingQuotas.some((s) => namesMatch(s?.name, stuDisplayName));
            if (!alreadyExists) {
              const studentId = `stu_acc_${String(saved.loginId || saved.id).replace(/[^a-zA-Z0-9_-]/g, '_')}`;
              await saveDoc('student_quotas', studentId, {
                studentId,
                status: '在籍中',
                name: stuDisplayName,
                grade: '',
                branch: saved.branch || '',
                defaultMonthlyQuota: 4,
                overridesByMonth: {},
              });
            }
          }
        }

        const { password: _p, passwordHash: _ph, ...safeAccount } = saved;
        return sendJson(res, 200, { ok: true, account: safeAccount });
      }

      if (action === 'DELETE_ACCOUNT') {
        const targetId = String(payload?.accountId || payload?.loginId || '').trim();
        const reason = String(payload?.reason || '').trim();
        if (!targetId) {
          return sendJson(res, 400, { ok: false, error: '削除するアカウントIDが必要です' });
        }
        if (targetId === 'admin' || targetId === auth.user.id) {
          return sendJson(res, 400, { ok: false, error: '初期管理者（admin）または現在ログイン中のアカウントは削除できません' });
        }

        const allAccounts = await listDocs('accounts');
        const matchedDocs = allAccounts.filter(
          (a) => String(a?.id || '').trim() === targetId || String(a?.loginId || '').trim() === targetId
        );
        const targetAcc = matchedDocs[0] || (await getDocById('accounts', targetId));

        if (targetAcc?.role === 'hq' && auth.user.role !== 'hq') {
          return sendJson(res, 403, { ok: false, error: '本部アカウントの削除は本部権限のみ可能です' });
        }
        if (auth.user.role === 'reception') {
          const receptionBranch = String(auth.user.branch || '').trim();
          const hasAllBranchScope = Boolean(auth.user.allBranchesAccess) || receptionBranch === '全支部';
          const targetBranch = String(targetAcc?.branch || '').trim();
          if (!hasAllBranchScope && (!receptionBranch || !targetAcc || targetBranch !== receptionBranch)) {
            return sendJson(res, 403, { ok: false, error: '自担当支部以外のアカウントは削除できません' });
          }
          if (targetAcc?.role === 'reception') {
            return sendJson(res, 403, { ok: false, error: '受付アカウントの削除は本部権限のみ可能です' });
          }
        }

        const docIdsToDelete = new Set([targetId]);
        for (const m of matchedDocs) {
          if (m?.id) docIdsToDelete.add(String(m.id));
          if (m?.loginId) docIdsToDelete.add(String(m.loginId));
        }

        // Persist revocation before deleting account documents; if this fails, deletion is aborted.
        for (const did of docIdsToDelete) {
          if (did && did !== 'admin' && did !== auth.user.id) {
            await revokeUserSessions(did, 'account_deleted');
          }
        }

        if (targetAcc?.lineUserId) {
          await releaseLineIdentity(targetAcc.id || targetAcc.loginId || targetId, targetAcc.lineUserId);
        }

        const deletedIds = [];
        for (const did of docIdsToDelete) {
          if (did && did !== 'admin' && did !== auth.user.id) {
            await deleteDocById('accounts', did);
            deletedIds.push(did);
          }
        }

        if (targetAcc && targetAcc.role === 'student') {
          const candidateNames = [targetAcc.linkedStudentName, targetAcc.kanjiName, targetAcc.name]
            .map((v) => String(v || '').trim())
            .filter(Boolean);
          const quotas = await listDocs('student_quotas');
          for (const q of quotas) {
            const qId = String(q?.studentId || q?.id || '').trim();
            const expectedStuId = `stu_acc_${String(targetAcc.loginId || targetId).replace(/[^a-zA-Z0-9_-]/g, '_')}`;
            if (qId === expectedStuId || candidateNames.some((cn) => namesMatch(q?.name, cn))) {
              await deleteDocById('student_quotas', qId);
            }
          }
        }

        await writeAuditLog({
          action: 'ACCOUNT_DELETED',
          actorId: auth.user.id,
          actorRole: auth.user.role,
          targetAccountId: targetId,
          deletedIds,
          reason,
          ip: getClientIp(req),
        });

        const safeDeletedAccount = targetAcc
          ? {
              id: targetAcc.id || targetAcc.loginId || targetId,
              loginId: targetAcc.loginId || targetAcc.id || targetId,
              name: targetAcc.name || '',
              kanjiName: targetAcc.kanjiName || '',
              role: targetAcc.role || '',
              branch: targetAcc.branch || '',
              status: targetAcc.status || '',
            }
          : null;

        return sendJson(res, 200, {
          ok: true,
          deletedId: targetId,
          deletedIds,
          reason,
          deletedAccount: safeDeletedAccount,
        });
      }

      return sendJson(res, 400, { ok: false, error: '未対応のactionです' });
    }

    return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
  } catch (err) {
    console.error('Accounts API error:', err);
    return sendJson(res, 500, { ok: false, error: err.message || 'アカウント処理でエラーが発生しました' });
  }
}
