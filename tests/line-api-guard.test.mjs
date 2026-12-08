import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('login requires a server-verified LINE ID token and does not read a raw user ID', async () => {
  const source = await readFile(new URL('../api/login.js', import.meta.url), 'utf8');
  assert.match(source, /verifyLineIdToken\(lineIdToken\)/);
  assert.match(source, /claimLineIdentity\(account\.id \|\| account\.loginId, lineIdentity\.lineUserId\)/);
  assert.doesNotMatch(source, /req\.body\.lineUserId|\{[^}]*lineUserId[^}]*\}\s*=\s*req\.body/);
});

test('self registration requires a verified LINE ID token and ignores a client-supplied user ID', async () => {
  const source = await readFile(new URL('../api/accounts.js', import.meta.url), 'utf8');
  assert.match(source, /verifyLineIdToken\(lineIdToken\)/);
  assert.match(source, /claimLineIdentity\(loginId, lineIdentity\.lineUserId, \{ accountData: pendingDoc \}\)/);
  assert.doesNotMatch(source, /reg\.lineUserId/);
  assert.doesNotMatch(source, /Boolean\(reg\.lineFriendRegistered/);
});

test('admin account APIs do not allow manually supplied LINE identity changes', async () => {
  const source = await readFile(new URL('../api/accounts.js', import.meta.url), 'utf8');
  assert.match(source, /const lineUserId = ''; \/\/ LINE ID is assigned only by verified LIFF login\/registration/);
  assert.match(source, /lineUserId: current\.lineUserId \|\| ''/);
});
