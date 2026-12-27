import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createViduProSession, createViduTemporaryKey, shouldUseViduS3, VIDU_S3_EDITING_PROMPT } from '../server/api/start-session.ts';

const created = (live = {}) => Response.json({ client_secret: 'session-secret', live: { id: 'live-1', ...live }, render_uid: 'render-1',
  rtc: { user_id: 'user-1', token: 'rtc-auth' } });
const start = extra => createViduTemporaryKey({ apiKey: 'vda_test', maxSeconds: 60, imageUrl: 'data:image/png;base64,AAAA', ...extra });

test('Pro uses S3 for every client that supports it, unless it is switched off', () => {
  const body = { provider: 'vidu', supportsViduS3: true };
  assert.equal(shouldUseViduS3({ body, environment: {} }), true);
  assert.equal(shouldUseViduS3({ body, environment: { VIDU_PRO_MODEL: '' } }), true);
  assert.equal(shouldUseViduS3({ body, environment: { VIDU_PRO_MODEL: ' S2 ' } }), false, 'off switch');
  assert.equal(shouldUseViduS3({ body: { provider: 'vidu' }, environment: {} }), false, 'released desktop builds stay on S2');
  assert.equal(shouldUseViduS3({ body: { ...body, supportsViduS3: 'true' }, environment: {} }), false);
  assert.equal(shouldUseViduS3({ body: { ...body, provider: 'xmax' }, environment: {} }), false);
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

test('S3 is never reported when Vidu grants another model, and S2 stays the default', async t => {
  t.mock.method(console, 'warn', () => {});
  t.mock.method(globalThis, 'fetch', async () => created({ model: 'vidu-s2' }));
  assert.equal((await start({ model: 's3-editing' })).error.error, 'VIDU_S3_UNAVAILABLE');
  const standard = await start();
  assert.equal(standard.token, 'session-secret');
  assert.equal('editingPrompt' in standard, false);
});

const pro = extra => createViduProSession({ apiKey: 'vda_test', maxSeconds: 60, imageUrl: 'data:image/png;base64,AAAA', model: 's3-editing', ...extra });
const requestsFor = async (t, s3Response) => {
  const bodies = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const body = JSON.parse(options.body); bodies.push(body);
    return body.model === 'vidu-s3' ? s3Response() : created({ model: 'vidu-s2' });
  });
  return { result: await pro(), bodies };
};

test('Pro starts S2 with the same photo when Vidu will not provide S3', async t => {
  t.mock.method(console, 'warn', () => {});
  for (const refuse of [() => created({ model: 'vidu-s2' }), () => Response.json({ message: 'unsupported model' }, { status: 400 }),
    () => Response.json({}, { status: 403 }), () => Response.json({}, { status: 503 })]) {
    const { result, bodies } = await requestsFor(t, refuse);
    assert.equal(result.token, 'session-secret');
    assert.equal(result.model, 's2-editing');
    assert.equal('editingPrompt' in result, false, 'the client must not send S3 messages to S2');
    assert.deepEqual(bodies[1], { image_url: 'data:image/png;base64,AAAA', editing_type: 'subject_replacement' });
    assert.equal(bodies.length, 2);
  }
});

test('Pro never retries a rejected photo, a bad key or a working S3 session on S2', async t => {
  t.mock.method(console, 'warn', () => {});
  const rejected = await requestsFor(t, () => Response.json({ code: 'PhotoAuditNotPass' }, { status: 400 }));
  assert.equal(rejected.result.error.error, 'REFERENCE_IMAGE_REJECTED');
  assert.equal(rejected.bodies.length, 1);
  const badKey = await requestsFor(t, () => Response.json({}, { status: 401 }));
  assert.equal(badKey.result.error.error, 'AI_SESSION_CREATION_FAILED');
  assert.equal(badKey.bodies.length, 1);
  const working = await requestsFor(t, () => created({ model: 'vidu-s3' }));
  assert.equal(working.result.model, 's3-editing');
  assert.equal(working.result.editingPrompt, VIDU_S3_EDITING_PROMPT);
  assert.equal(working.bodies.length, 1);
});

test('the start handler records and returns the model that actually started', () => {
  const source = readFileSync(new URL('../server/api/start-session.ts', import.meta.url), 'utf8');
  const handler = source.slice(source.indexOf('export default async function handler'));
  assert.ok(handler.indexOf('shouldUseViduS3({ body: req.body })') > handler.indexOf('authenticateRequestUser('));
  assert.match(source, /return createViduProSession\(\{/);
  const change = handler.indexOf('providerModel = providerSession.model');
  assert.ok(change > 0 && change < handler.indexOf('provider_key_id: providerSecret'));
  assert.match(handler, /modelChanged \? \{ provider_model: providerModel \}/);
});
