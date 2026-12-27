import { FieldValue } from 'firebase-admin/firestore';

const ALLOWED_ADMIN_ROLES = new Set(['hq', '本部', 'reception']);
const ALLOWED_EMPLOYMENT = new Set(['active', 'leave', 'retired']);
const ALLOWED_APPROVAL = new Set(['pending', 'approved', 'rejected', 'suspended']);
const ALLOWED_LINE_STATUS = new Set(['unlinked', 'pending', 'linked', 'blocked']);
const LINE_USER_ID_REGEX = /^U[0-9a-fA-F]{32}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function createHttpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

export function validateInstructorPayload(body) {
  if (!body || typeof body !== 'object') {
    throw createHttpError(400, 'リクエストボディが不正です');
  }

  const name = String(body.name || '').trim();
  if (!name || name.length > 80) {
    throw createHttpError(400, '氏名は1〜80文字で入力してください');
  }

  const email = String(body.email || '').trim().toLowerCase();
  if (!EMAIL_REGEX.test(email)) {
    throw createHttpError(400, '有効なメールアドレスを入力してください');
  }

  const employmentStatus = String(body.employmentStatus || 'active').trim();
  if (!ALLOWED_EMPLOYMENT.has(employmentStatus)) {
    throw createHttpError(400, '不正な在籍・稼働状態です');
  }

  const approvalStatus = String(body.approvalStatus || 'pending').trim();
  if (!ALLOWED_APPROVAL.has(approvalStatus)) {
    throw createHttpError(400, '不正な承認状態です');
  }

  const lineLinkStatus = String(body.lineLinkStatus || 'unlinked').trim();
  if (!ALLOWED_LINE_STATUS.has(lineLinkStatus)) {
    throw createHttpError(400, '不正なLINE連携状態です');
  }

  let lineUserId = null;
  if (body.lineUserId !== undefined && body.lineUserId !== null && body.lineUserId !== '') {
    lineUserId = String(body.lineUserId).trim();
    if (!LINE_USER_ID_REGEX.test(lineUserId)) {
      throw createHttpError(400, 'LINE User ID の形式が不正です（U + 32桁英数字）');
    }
  }
  if (lineLinkStatus === 'linked' && !lineUserId) {
    throw createHttpError(400, '連携済みの場合は lineUserId が必須です');
  }

  const defaultSubjects = Array.isArray(body.defaultSubjects)
    ? [...new Set(body.defaultSubjects.map((s) => String(s || '').trim()).filter(Boolean))].slice(0, 20)
    : [];

  const contactFallbackNote =
    body.contactFallbackNote ? String(body.contactFallbackNote).trim().slice(0, 200) : null;

  return {
    name,
    email,
    employmentStatus,
    approvalStatus,
    lineLinkStatus,
    lineUserId,
    defaultSubjects,
    receiveHqInstructionPush: body.receiveHqInstructionPush !== false,
    contactFallbackNote,
    registrationSource: body.registrationSource === 'line_mini_app' ? 'line_mini_app' : 'admin_invite',
  };
}

export async function handleCreateInstructor(req, res, { auth, db, actor }) {
  if (!actor?.uid || !ALLOWED_ADMIN_ROLES.has(actor.role)) {
    return res.status(403).json({ error: '講師を登録する権限がありません' });
  }

  try {
    const input = validateInstructorPayload(req.body);

    let userRecord;
    try {
      userRecord = await auth.getUserByEmail(input.email);
      return res.status(409).json({ error: '同じメールアドレスのアカウントが既に存在します' });
    } catch (e) {
      if (e?.code !== 'auth/user-not-found') throw e;
    }

    userRecord = await auth.createUser({
      email: input.email,
      displayName: input.name,
      disabled: input.employmentStatus === 'retired' || input.approvalStatus === 'suspended',
    });

    await auth.setCustomUserClaims(userRecord.uid, {
      role: 'instructor',
      approvalStatus: input.approvalStatus,
    });

    const docData = {
      uid: userRecord.uid,
      role: 'instructor',
      name: input.name,
      email: input.email,
      employmentStatus: input.employmentStatus,
      approvalStatus: input.approvalStatus,
      approvedBy: input.approvalStatus === 'approved' ? actor.uid : null,
      approvedAt: input.approvalStatus === 'approved' ? FieldValue.serverTimestamp() : null,
      defaultSubjects: input.defaultSubjects,
      lineLinkStatus: input.lineUserId ? input.lineLinkStatus : 'unlinked',
      lineUserId: input.lineUserId,
      lineLinkedAt: input.lineUserId && input.lineLinkStatus === 'linked'
        ? FieldValue.serverTimestamp()
        : null,
      receiveHqInstructionPush: input.receiveHqInstructionPush,
      contactFallbackNote: input.contactFallbackNote,
      registrationSource: input.registrationSource,
      createdBy: actor.uid,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    };

    await db.collection('accounts').doc(userRecord.uid).set(docData, { merge: true });

    return res.status(201).json({
      ok: true,
      uid: userRecord.uid,
      role: 'instructor',
      approvalStatus: input.approvalStatus,
    });
  } catch (err) {
    const status = err.status || 500;
    return res.status(status).json({ error: err.message || '講師登録に失敗しました' });
  }
}
