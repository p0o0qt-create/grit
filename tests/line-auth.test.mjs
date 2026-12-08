import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyLineIdToken } from '../lib/line-auth.js';

const validClaims = {
  aud: '1234567890',
  iss: 'https://access.line.me',
  sub: 'U0123456789abcdef',
  exp: 2000000000,
  iat: 1900000000,
  name: 'テストユーザー',
};

function response(claims, ok = true) {
  return { ok, json: async () => claims };
}

test('LINE ID token verification sends token and configured channel ID to LINE', async () => {
  let request;
  const result = await verifyLineIdToken('signed-id-token', {
    env: { LINE_LOGIN_CHANNEL_ID: '1234567890' },
    now: () => 1950000000,
    fetchImpl: async (url, options) => {
      request = { url, options };
      return response(validClaims);
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.lineUserId, validClaims.sub);
  assert.equal(request.url, 'https://api.line.me/oauth2/v2.1/verify');
  assert.equal(new URLSearchParams(request.options.body).get('client_id'), '1234567890');
  assert.equal(new URLSearchParams(request.options.body).get('id_token'), 'signed-id-token');
});

test('LINE verification rejects missing configuration and missing token', async () => {
  assert.equal((await verifyLineIdToken('', { env: {} })).code, 'LINE_NOT_CONFIGURED');
  assert.equal((await verifyLineIdToken('', { env: { LINE_LOGIN_CHANNEL_ID: '1234567890' } })).code, 'LINE_TOKEN_REQUIRED');
});

test('LINE verification rejects expired, wrong-audience, wrong-issuer and missing-sub claims', async () => {
  const run = (claims) => verifyLineIdToken('token', {
    env: { LINE_LOGIN_CHANNEL_ID: '1234567890' },
    now: () => 1950000000,
    fetchImpl: async () => response(claims),
  });
  assert.equal((await run({ ...validClaims, exp: 1949999999 })).code, 'LINE_CLAIMS_INVALID');
  assert.equal((await run({ ...validClaims, aud: 'wrong' })).code, 'LINE_CLAIMS_INVALID');
  assert.equal((await run({ ...validClaims, iss: 'https://evil.example' })).code, 'LINE_CLAIMS_INVALID');
  assert.equal((await run({ ...validClaims, sub: '' })).code, 'LINE_CLAIMS_INVALID');
});

test('LINE verification rejects LINE API errors and network failures', async () => {
  const opts = { env: { LINE_LOGIN_CHANNEL_ID: '1234567890' } };
  assert.equal((await verifyLineIdToken('token', { ...opts, fetchImpl: async () => response({}, false) })).code, 'LINE_TOKEN_INVALID');
  assert.equal((await verifyLineIdToken('token', { ...opts, fetchImpl: async () => { throw new Error('offline'); } })).code, 'LINE_VERIFY_UNAVAILABLE');
});


