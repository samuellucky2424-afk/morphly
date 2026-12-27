import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { setUserStatus } from '../../shared/admin-service.js';
import { createFirebaseOperations } from '../server/firebase-operations.js';
import { revokeProviderSession } from '../server/provider-revocation.js';
import { createMemoryFirestore } from './helpers/memory-firestore.mjs';

async function setup() {
  const db = createMemoryFirestore();
  await db.collection('users').doc('admin').set({ id: 'admin', account_status: 'active' });
  await db.collection('admin_users').doc('admin').set({ user_id: 'admin', is_active: true, role: 'admin' });
  await db.collection('users').doc('user').set({ id: 'user', account_status: 'active' });
  const expires = new Date(Date.now() + 1800000).toISOString();
  const row = { user_id: 'user', provider: 'xmax', credential_expires_at: expires };
  await db.collection('sessions').doc('live').set({ ...row, id: 'live', status: 'active', provider_key_id: 'tk-live' });
  await db.collection('sessions').doc('old').set({ ...row, id: 'old', status: 'ended', end_reason: 'client_ended', provider_key_id: 'tk-old' });
  const operations = createFirebaseOperations(db, {}, {});
  const admin = { rpc: async (name, args) => ({ data: await operations.rpc(name, args), error: null }) };
  const change = (status, revokeSession) => setUserStatus(admin,
    { adminUserId: 'admin', userId: 'user', status, reason: 'policy violation' }, { revokeSession });
  return { db, change };
}

test('suspending an account revokes its live stream key and never returns the key', async () => {
  const { db, change } = await setup();
  const revoked = [];
  const result = await change('suspended', async session => { revoked.push(session.provider_key_id); return true; });
  assert.deepEqual(revoked, ['tk-live']);
  assert.equal(result.account_status, 'suspended');
  assert.equal(result.streamsRevoked, 1);
  assert.equal(JSON.stringify(result).includes('tk-'), false);
  assert.equal((await db.collection('sessions').doc('live').get()).data().status, 'ended');
});

test('a failed revocation is reported and retried by the next suspension', async () => {
  const { change } = await setup();
  assert.equal((await change('suspended', async () => { throw new Error('offline'); })).streamsNotRevoked, 1);
  const revoked = [];
  const record = async session => { revoked.push(session.id); return true; };
  await change('active', record);
  assert.deepEqual(revoked, [], 'reactivation revokes nothing');
  await change('suspended', record);
  assert.deepEqual(revoked, ['live']);
});

test('provider revocation reports whether Xmax accepted it', async t => {
  let status = 200;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.match(String(url), /temporary-api-key\/tk-live\/inactive$/);
    assert.equal(options.method, 'PUT');
    return new Response('{}', { status });
  });
  const session = { id: 'live', provider: 'xmax', provider_key_id: 'tk-live' };
  assert.equal(await revokeProviderSession(session, { XMAX_API_KEY: 'server-key' }), true);
  status = 500;
  assert.equal(await revokeProviderSession(session, { XMAX_API_KEY: 'server-key' }), false);
});

test('a session ended while its key was being issued is revoked before the key is returned', async () => {
  const source = await readFile(new URL('../server/api/start-session.ts', import.meta.url), 'utf8');
  const check = source.indexOf("current.data?.status !== 'active'");
  assert.ok(check > source.indexOf('provider_key_id: providerSecret,'));
  assert.ok(check < source.indexOf('token: providerSession.token,', check));
});
