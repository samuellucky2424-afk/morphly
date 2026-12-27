import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createViduTemporaryKey, isViduS3TestSession, VIDU_S3_EDITING_PROMPT } from '../server/api/start-session.ts';

const created = (live = {}) => Response.json({ client_secret: 'session-secret', live: { id: 'live-1', ...live }, render_uid: 'render-1',
  rtc: { user_id: 'user-1', token: 'rtc-auth' } });
const start = extra => createViduTemporaryKey({ apiKey: 'vda_test', maxSeconds: 60, imageUrl: 'data:image/png;base64,AAAA', ...extra });

test('S3 is granted only to listed accounts whose client supports it', () => {
  const user = { id: 'User-1', email: 'Tester@Example.com' };
  const body = { provider: 'vidu', supportsViduS3: true };
  const environment = { VIDU_S3_TEST_USERS: ' other@example.com, tester@example.com ' };
  assert.equal(isViduS3TestSession({ user, body, environment }), true);
  assert.equal(isViduS3TestSession({ user, body, environment: { VIDU_S3_TEST_USERS: 'user-1' } }), true);
  for (const list of [undefined, '', ' , ', 'example.com', 'someone@example.com']) {
    assert.equal(isViduS3TestSession({ user, body, environment: { VIDU_S3_TEST_USERS: list } }), false);
  }
  assert.equal(isViduS3TestSession({ user, body: { provider: 'vidu' }, environment }), false, 'released desktop builds stay on S2');
  assert.equal(isViduS3TestSession({ user, body: { ...body, provider: 'xmax' }, environment }), false);
  assert.equal(isViduS3TestSession({ user: { id: 'x', email: null }, body, environment }), false);
});

test('S3 creation requests 720p with the prompt and photo, and none of the S2 fields', async t => {
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://api.vidu.com/live/s_editing/realtime');
    assert.deepEqual(JSON.parse(options.body), { model: 'vidu-s3', prompt: VIDU_S3_EDITING_PROMPT,
      images: ['data:image/png;base64,AAAA'], enhance: true, resolution: '720p' });
    return created({ model: 'vidu-s3', resolution: '720p' });
  });
  const result = await start({ model: 's3-editing' });
  assert.equal(result.token, 'session-secret');
  assert.equal(result.editingPrompt, VIDU_S3_EDITING_PROMPT);
  assert.ok(Buffer.byteLength(VIDU_S3_EDITING_PROMPT) <= 8192);
});

test('S3 fails clearly when Vidu grants another model, and S2 stays the default', async t => {
  t.mock.method(console, 'warn', () => {});
  t.mock.method(globalThis, 'fetch', async () => created({ model: 'vidu-s2' }));
  assert.equal((await start({ model: 's3-editing' })).error.error, 'VIDU_S3_UNAVAILABLE');
  const standard = await start();
  assert.equal(standard.token, 'session-secret');
  assert.equal('editingPrompt' in standard, false);
});

test('the start handler chooses S3 only after authentication and records it on the session', () => {
  const source = readFileSync(new URL('../server/api/start-session.ts', import.meta.url), 'utf8');
  const handler = source.slice(source.indexOf('export default async function handler'));
  const gate = handler.indexOf('isViduS3TestSession({ user: authResult.user');
  assert.ok(gate > handler.indexOf('authenticateRequestUser('));
  assert.ok(gate < handler.indexOf('provider_model: providerModel'));
  assert.match(handler, /model: providerModel,\s+\}\);\s+const providerCredentialMs/);
});
