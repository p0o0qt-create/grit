import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MIN_PASSWORD_LENGTH,
  validatePasswordStrength,
  hashPassword,
  verifyPassword,
} from '../lib/password-security.js';

test('password policy rejects values below the configured minimum', () => {
  assert.equal(MIN_PASSWORD_LENGTH, 10);
  assert.equal(validatePasswordStrength('short').ok, false);
  assert.equal(validatePasswordStrength('1234567890').ok, true);
});

test('password hashes verify only the original password', () => {
  const encoded = hashPassword('correct horse battery staple', 'test-salt');
  assert.equal(verifyPassword('correct horse battery staple', encoded), true);
  assert.equal(verifyPassword('incorrect password', encoded), false);
  assert.equal(verifyPassword('anything', 'plaintext-password'), false);
  assert.equal(verifyPassword('anything', ''), false);
});

test('password hashing rejects an empty password', () => {
  assert.throws(() => hashPassword(''), /パスワードが指定されていません/);
});
