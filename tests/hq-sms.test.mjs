import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeE164Phone, maskPhone, sendHqSmsCode, verifyHqSmsCode,
  createHqSmsChallenge, verifyHqSmsChallenge,
} from '../lib/hq-sms.js';

const env = {
  TWILIO_ACCOUNT_SID: 'AC12345678901234567890123456789012',
  TWILIO_AUTH_TOKEN: 'test-auth-token',
  TWILIO_VERIFY_SERVICE_SID: 'VA12345678901234567890123456789012',
  SESSION_SECRET: 'test-session-secret-at-least-16',
};

function twilioResponse(data, ok = true) {
  return { ok, json: async () => data };
}

test('E.164 phone validation and masking', () => {
  assert.equal(normalizeE164Phone('+819012345678'), '+819012345678');
  assert.equal(normalizeE164Phone('090-1234-5678'), '+819012345678');
  assert.equal(normalizeE164Phone('09012345678'), '+819012345678');
  assert.equal(normalizeE164Phone('08012345678'), '+818012345678');
  assert.equal(normalizeE164Phone('０９０１２３４５６７８'), '+819012345678');
  assert.equal(normalizeE164Phone('+81 90 1234 5678'), '+819012345678');
  assert.equal(maskPhone('+819012345678'), '+819******678');
});

test('SMS send uses Twilio Verify with SMS channel', async () => {
  let request;
  const result = await sendHqSmsCode('+819012345678', {
    env,
    fetchImpl: async (url, options) => { request = { url, options }; return twilioResponse({ status: 'pending' }); },
  });
  assert.equal(result.ok, true);
  assert.match(request.url, /\/Verifications$/);
  assert.equal(new URLSearchParams(request.options.body).get('To'), '+819012345678');
  assert.equal(new URLSearchParams(request.options.body).get('Channel'), 'sms');
});

test('SMS verification accepts only approved Twilio Verify status', async () => {
  const approved = await verifyHqSmsCode('+819012345678', '123456', {
    env, fetchImpl: async () => twilioResponse({ status: 'approved' }),
  });
  const pending = await verifyHqSmsCode('+819012345678', '123456', {
    env, fetchImpl: async () => twilioResponse({ status: 'pending' }),
  });
  assert.equal(approved.ok, true);
  assert.equal(pending.code, 'SMS_CODE_NOT_APPROVED');
});

test('SMS provider configuration and phone/code validation fail closed', async () => {
  assert.equal((await sendHqSmsCode('+819012345678', { env: {} })).code, 'SMS_NOT_CONFIGURED');
  assert.equal((await sendHqSmsCode('09012345678', { env, fetchImpl: async () => twilioResponse({ status: 'pending' }) })).ok, true);
  assert.equal((await verifyHqSmsCode('+819012345678', 'abc123', { env })).code, 'SMS_CODE_INVALID');
});

test('HQ SMS challenge is signed, purpose-bound and expires', () => {
  const created = createHqSmsChallenge({ accountId: 'hq01', phone: '+819012345678', lineUserId: 'U123' }, { env, now: () => 1_900_000_000_000 });
  const valid = verifyHqSmsChallenge(created.token, { env, now: () => 1_900_000_001_000 });
  assert.equal(valid.accountId, 'hq01');
  assert.equal(valid.lineUserId, 'U123');
  assert.equal(verifyHqSmsChallenge(`${created.token}x`, { env, now: () => 1_900_000_001_000 }), null);
  assert.equal(verifyHqSmsChallenge(created.token, { env, now: () => 1_900_000_400_000 }), null);
  assert.equal(verifyHqSmsChallenge(created.token, { env: { ...env, SESSION_SECRET: 'different-session-secret-123' }, now: () => 1_900_000_001_000 }), null);
});

test('HQ login sends SMS before issuing any session token', async () => {
  const source = await (await import('node:fs/promises')).readFile(new URL('../api/login.js', import.meta.url), 'utf8');
  const hqBlock = source.slice(source.indexOf("if (account.role === 'hq')"), source.indexOf('const lineClaim'));
  assert.match(hqBlock, /sendHqSmsCode\(phone\)/);
  assert.match(hqBlock, /requiresSmsVerification: true/);
  assert.doesNotMatch(hqBlock, /signSessionToken\(/);
});

test('HQ SMS endpoint re-verifies LINE identity and issues the HQ session only after SMS approval', async () => {
  const source = await (await import('node:fs/promises')).readFile(new URL('../api/hq-sms.js', import.meta.url), 'utf8');
  assert.match(source, /verifyHqSmsCode\(phone, code\)/);
  assert.match(source, /lineIdentity\.lineUserId !== challenge\.lineUserId/);
  assert.match(source, /runFirestoreTransaction/);
  assert.match(source, /signSessionToken\(/);
});
