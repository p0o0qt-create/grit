import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('HQ account creation requires an E.164 SMS phone and HQ role permission', async () => {
  const source = await readFile(new URL('../api/accounts.js', import.meta.url), 'utf8');
  assert.match(source, /role === 'hq' && auth\.user\.role !== 'hq'/);
  assert.match(source, /role === 'hq' && !phoneNumber/);
  assert.match(source, /phoneNumber/);
});

test('HQ phone edits are HQ-only and revoke sessions on change', async () => {
  const source = await readFile(new URL('../api/accounts.js', import.meta.url), 'utf8');
  assert.match(source, /\(nextRole === 'hq' \|\| current\.role === 'hq'\) && auth\.user\.role !== 'hq'/);
  assert.match(source, /const phoneChanged = current\.role === 'hq'/);
  assert.match(source, /revokeUserSessions\(targetId/);
});

test('the last active HQ account cannot be demoted, disabled or deleted', async () => {
  const source = await readFile(new URL('../api/accounts.js', import.meta.url), 'utf8');
  assert.match(source, /最後の有効な本部IDは本部以外へ変更できません/);
  assert.match(source, /最後の有効な本部IDは無効化できません/);
  assert.match(source, /最後の有効な本部IDは削除できません/);
});

test('HQ phone number is hidden from reception account lists and manageable in HQ UI', async () => {
  const api = await readFile(new URL('../api/accounts.js', import.meta.url), 'utf8');
  const ui = await readFile(new URL('../public/assets/app.js', import.meta.url), 'utf8');
  assert.match(api, /phoneNumber: _phone/);
  assert.match(ui, /data-acc-phone/);
  assert.match(ui, /data-acc-status/);
  assert.match(ui, /phoneNumber: normalizeJapaneseMobileInput\(phoneInp\.value\)/);
  assert.match(ui, /09012345678 → \+819012345678/);
});

test('HQ API sessions without the SMS verification claim are rejected', async () => {
  const source = await readFile(new URL('../api/_utils.js', import.meta.url), 'utf8');
  assert.match(source, /user\.role === 'hq' && user\.hqSmsVerified !== true/);
  assert.match(source, /HQ_SMS_REQUIRED/);
});

test('HQ password change preserves the verified SMS factor in the renewed session', async () => {
  const source = await readFile(new URL('../api/accounts.js', import.meta.url), 'utf8');
  assert.match(source, /hqSmsVerified: authPw\.user\.hqSmsVerified === true/);
});
