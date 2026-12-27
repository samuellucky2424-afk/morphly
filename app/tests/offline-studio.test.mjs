import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { Writable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { createMemoryFirestore } from './helpers/memory-firestore.mjs';
import { createFirebaseStudioBilling } from '../server/firebase-studio-billing.js';
import { FirebaseQuery } from '../server/firebase-store.js';
import { createViduStudio, publicStudioJob, refreshStudioJob, sweepStudioJobs } from '../server/offline-studio.js';
import { createStudioHandler, studioJobId } from '../server/api/studio.ts';
import { STUDIO_EDIT_ENABLED, STUDIO_VOICES, estimateSpeechSeconds, studioActionsError, studioCredits, studioHoldSeconds } from '../shared/offline-studio.js';
import { registerStudioHandlers, saveStudioVideo, uploadStudioFile } from '../electron/studio-files.js';

const IMAGE = 'data:image/png;base64,AAAA';
const VOICE = STUDIO_VOICES[0].id;

async function setup({ credits = 100, uid = randomUUID() } = {}) {
  const db = createMemoryFirestore();
  // The adapter updates rows in batches, which the in-memory database lacks.
  db.batch ??= () => { const work = []; return { update: (ref, data) => work.push(() => ref.update(data)), delete: ref => work.push(() => ref.delete()), commit: async () => { for (const run of work) await run(); } }; };
  await db.collection('users').doc(uid).set({ id: uid, account_status: 'active' });
  await db.collection('wallets').doc('w').set({ id: 'w', user_id: uid, credits });
  const billing = createFirebaseStudioBilling(db);
  const balance = async () => (await db.collection('wallets').doc('w').get()).data().credits + ((await db.collection('realtime_credit_carry').doc(uid).get()).data()?.half_credit || 0) / 2;
  const supabase = {
    from: table => new FirebaseQuery(db, table),
    rpc: async (name, args) => {
      try {
        if (name === 'realtime_wallet_balance') return { data: await balance(), error: null };
        return { data: await billing[{ reserve_studio_job: 'reserve', settle_studio_job: 'settle' }[name]](args), error: null };
      } catch (error) { return { data: null, error: { message: error.message } }; }
    },
  };
  const row = async (table, id) => (await db.collection(table).doc(id).get()).data();
  return { db, uid, billing, balance, supabase, row };
}
function response() {
  return { headers: {}, statusCode: 200, setHeader(name, value) { this.headers[name] = value; }, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
}
async function call(action, context, vidu, body, method = action === 'jobs' ? 'GET' : 'POST') {
  const res = response();
  await createStudioHandler(action, { auth: async () => ({ user: { id: context.uid } }), admin: () => context.supabase, getVidu: () => vidu })({ method, headers: {}, body }, res);
  return res;
}
const avatar = extra => ({ kind: 'avatar', image: IMAGE, text: 'Hello there, welcome to Morphly.', voice: VOICE, requestId: randomUUID(), ...extra });

test('a video is charged up front once, then settled to its real length', async () => {
  const { billing, balance, uid, db } = await setup();
  const request = { p_user: uid, p_job: 'job', p_kind: 'avatar', p_seconds: 11 };
  assert.equal((await billing.reserve(request)).accepted, true);
  assert.equal((await billing.reserve(request)).duplicate, true);
  assert.equal(await balance(), 72.5);
  await billing.settle({ p_user: uid, p_job: 'job', p_success: true, p_seconds: 7.2, p_result: { url: 'https://cdn.test/a.mp4' } });
  await billing.settle({ p_user: uid, p_job: 'job', p_success: false });
  assert.equal(await balance(), 80);
  const ledger = await db.collection('wallet_ledger').where('user_id', '==', uid).get();
  assert.deepEqual(ledger.docs.map(doc => [doc.data().delta, doc.data().balance_after]), [[-20, 80]]);
});

test('a failed video returns every credit exactly once', async () => {
  const { billing, balance, uid } = await setup({ credits: 30 });
  await billing.reserve({ p_user: uid, p_job: 'job', p_kind: 'edit', p_seconds: 11 });
  for (let i = 0; i < 3; i += 1) await billing.settle({ p_user: uid, p_job: 'job', p_success: false, p_result: { error: 'No' } });
  assert.equal(await balance(), 30);
});

test('parallel starts never overspend, and only two videos run at once', async () => {
  const poor = await setup({ credits: 30 });
  const results = await Promise.all(['a', 'b'].map(id => poor.billing.reserve({ p_user: poor.uid, p_job: id, p_kind: 'edit', p_seconds: 10 })));
  assert.deepEqual(results.map(item => item.accepted).sort(), [false, true]);
  assert.equal(await poor.balance(), 5);
  const rich = await setup({ credits: 1000 });
  for (const id of ['a', 'b']) await rich.billing.reserve({ p_user: rich.uid, p_job: id, p_kind: 'edit', p_seconds: 10 });
  assert.equal((await rich.billing.reserve({ p_user: rich.uid, p_job: 'c', p_kind: 'edit', p_seconds: 10 })).reason, 'busy');
});

test('a video longer than was paid for stays locked until the rest is paid', async () => {
  const { billing, balance, uid, db, row } = await setup({ credits: 30 });
  await billing.reserve({ p_user: uid, p_job: 'job', p_kind: 'edit', p_seconds: 10 });
  const result = { p_user: uid, p_job: 'job', p_success: true, p_seconds: 20, p_result: { url: 'https://cdn.test/a.mp4', expiresAt: new Date(Date.now() + 1000000).toISOString() } };
  const locked = publicStudioJob((await billing.settle(result)).job);
  assert.deepEqual([locked.status, locked.resultUrl, locked.creditsDue], ['payment_due', null, 25]);
  assert.equal(await balance(), 5);
  assert.equal((await billing.reserve({ p_user: uid, p_job: 'next', p_kind: 'edit', p_seconds: 1 })).reason, 'payment_due');
  await db.collection('wallets').doc('w').update({ credits: 40 });
  await billing.settle(result);
  assert.equal(await balance(), 15);
  assert.equal(publicStudioJob(await row('studio_jobs', 'job')).resultUrl, 'https://cdn.test/a.mp4');
});

test('suspended accounts and other customers cannot use a video', async () => {
  const { billing, uid, db } = await setup();
  await billing.reserve({ p_user: uid, p_job: 'job', p_kind: 'edit', p_seconds: 1 });
  await assert.rejects(billing.settle({ p_user: 'other', p_job: 'job', p_success: false }));
  await db.collection('users').doc(uid).update({ account_status: 'suspended' });
  await assert.rejects(billing.reserve({ p_user: uid, p_job: 'new', p_kind: 'edit', p_seconds: 1 }), /unavailable/);
});

test('starting an avatar sends the script to Vidu once and shows no provider details', async () => {
  const context = await setup();
  const calls = [];
  const vidu = { createTask: async (...args) => { calls.push(args); return 'task-1'; } };
  const body = avatar();
  const first = await call('start', context, vidu, body);
  const retry = await call('start', context, vidu, body);
  assert.equal(first.statusCode, 200);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], ['avatar', { image: IMAGE, text: body.text, voice: VOICE }, studioJobId(context.uid, body.requestId)]);
  assert.equal(retry.body.job.id, first.body.job.id);
  assert.equal(await context.balance(), 100 - studioCredits(studioHoldSeconds({ text: body.text })));
  assert.doesNotMatch(JSON.stringify(first.body), /vidu|task-1/i);
});

test('a refused start refunds and explains the reason', async () => {
  const context = await setup();
  const vidu = { createTask: async () => { throw Object.assign(new Error('x'), { status: 400, code: 'MultiFaceDetected' }); } };
  const res = await call('start', context, vidu, avatar());
  assert.equal(res.statusCode, 502);
  assert.match(res.body.error, /more than one person.*credits were returned/);
  assert.equal(await context.balance(), 100);
});

test('invalid starts are rejected before any charge', async () => {
  const context = await setup({ credits: 5 });
  const vidu = { createTask: async () => assert.fail('must not start') };
  const statuses = [];
  for (const body of [avatar({ image: 'https://example.test/a.png' }), avatar({ voice: 'unknown' }), avatar({ text: ' ' }), avatar({ kind: 'edit', videoUploadId: randomUUID() }), avatar({ audio: 'data:text/html;base64,AAAA', audioSeconds: 3 }), avatar({ text: 'word '.repeat(200) })]) {
    statuses.push((await call('start', { ...context, uid: context.uid }, vidu, body)).statusCode);
  }
  assert.deepEqual(statuses, [400, 400, 400, 400, 400, 402]);
  assert.equal(await context.balance(), 5);
});

test('an edit uses only the owner’s finished upload', async () => {
  const context = await setup();
  const calls = [];
  const vidu = {
    createUpload: async () => ({ id: '9007199254740993', putUrl: 'https://store.test/put', headers: { 'Content-Type': 'video/mp4' } }),
    finishUpload: async (id, etag) => { calls.push([id, etag]); return `ssupload:?id=${id}`; },
    createTask: async (kind, input) => { calls.push([kind, input]); return 't'; },
  };
  const upload = await call('upload', context, vidu, { kind: 'video', contentType: 'video/mp4', size: 1000, seconds: 9.4, width: 1280, height: 720 });
  const id = upload.body.uploadId;
  const start = { kind: 'edit', image: IMAGE, videoUploadId: id, title: 'clip.mp4', requestId: randomUUID() };
  assert.equal((await call('start', context, vidu, start)).statusCode, 400);
  assert.equal((await call('upload-finish', { ...context, uid: randomUUID() }, vidu, { uploadId: id, etag: 'x' })).statusCode, 400);
  assert.equal((await call('upload-finish', context, vidu, { uploadId: id, etag: '"e"' })).statusCode, 200);
  assert.equal((await call('start', context, vidu, start)).statusCode, 200);
  assert.deepEqual(calls, [['9007199254740993', '"e"'], ['edit', { image: IMAGE, video: 'ssupload:?id=9007199254740993' }]]);
  assert.equal(await context.balance(), 75);
});

test('uploads are limited by type, size, length and balance', async () => {
  const context = await setup({ credits: 20 });
  const vidu = { createUpload: async () => assert.fail('must not upload') };
  const good = { kind: 'video', contentType: 'video/mp4', size: 1000, seconds: 5 };
  const codes = [];
  for (const change of [{ contentType: 'text/html' }, { size: 600 * 1024 * 1024 }, { seconds: 601 }, { seconds: 9 }]) codes.push((await call('upload', context, vidu, { ...good, ...change })).statusCode);
  assert.deepEqual(codes, [400, 400, 400, 402]);
});

test('the video list checks progress and settles finished videos', async () => {
  const context = await setup();
  let task = { state: 'processing', progress: 40, seconds: 0 };
  const vidu = { createTask: async () => 't', readTask: async () => task };
  const { body } = await call('start', context, vidu, avatar());
  assert.equal((await call('jobs', context, vidu)).body.jobs[0].progress, 40);
  await context.db.collection('studio_jobs').doc(body.job.id).update({ polled_at: null });
  task = { state: 'success', url: 'https://cdn.test/a.mp4', seconds: 2 };
  const done = (await call('jobs', context, vidu)).body;
  assert.deepEqual([done.jobs[0].status, done.jobs[0].credits, done.credits], ['success', 5, 95]);
  assert.equal((await call('jobs', { ...context, uid: randomUUID() }, vidu)).body.jobs.length, 0);
});

test('a status error keeps the video waiting, and the daily check refunds abandoned ones', async () => {
  const context = await setup();
  const old = new Date(Date.now() - 10 * 60_000).toISOString();
  await context.billing.reserve({ p_user: context.uid, p_job: 'lost', p_kind: 'avatar', p_seconds: 4 });
  await context.billing.reserve({ p_user: context.uid, p_job: 'slow', p_kind: 'avatar', p_seconds: 4 });
  await context.db.collection('studio_jobs').doc('lost').update({ created_at: old });
  await context.db.collection('studio_jobs').doc('slow').update({ created_at: old, status: 'processing', vidu_task_id: 't' });
  const vidu = { readTask: async () => { throw Object.assign(new Error('down'), { status: 503 }); } };
  assert.equal((await refreshStudioJob(context.supabase, vidu, await context.row('studio_jobs', 'slow'))).status, 'processing');
  assert.deepEqual(await sweepStudioJobs(context.supabase, vidu), { settled: 1 });
  assert.equal(await context.balance(), 90);
});

test('Vidu requests name S3, turn the watermark off and keep large IDs exact', async () => {
  const requests = [];
  const replies = ['{"task_id":9007199254740993123}', '{"task_id":"b"}', '{"id":9007199254740993123,"put_url":"https://store.test/x"}', '{"uri":"ssupload:?id=5"}', '{"state":"success","credits":45,"duration":4,"creations":[{"id":"1","url":"https://cdn.test/a.mp4"}]}'];
  const vidu = createViduStudio({ apiKey: 'key', baseUrl: 'https://api.vidu.com', fetchImpl: async (url, init) => { requests.push({ url, ...init, body: init.body && JSON.parse(init.body) }); return new Response(replies[requests.length - 1]); } });
  assert.equal(await vidu.createTask('avatar', { image: IMAGE, text: 'Hi', voice: VOICE }, 'job'), '9007199254740993123');
  await vidu.createTask('edit', { image: IMAGE, video: 'ssupload:?id=5' }, 'job');
  assert.equal((await vidu.createUpload({ contentType: 'video/mp4', seconds: 3 })).id, '9007199254740993123');
  assert.equal(await vidu.finishUpload('5', 'tag'), 'ssupload:?id=5');
  assert.deepEqual(await vidu.readTask('b'), { state: 'success', code: undefined, progress: 0, seconds: 4, url: 'https://cdn.test/a.mp4', coverUrl: null });
  assert.deepEqual(requests.map(item => new URL(item.url).pathname), ['/ent/s_avatar/offline', '/ent/s_editing/offline', '/tools/v2/files/uploads', '/tools/v2/files/uploads/5/finish', '/ent/v2/tasks/b/creations']);
  for (const item of requests.slice(0, 2)) assert.deepEqual([item.body.model, item.body.watermark, item.headers.Authorization], ['vidu-s3', false, 'Token key']);
  assert.equal(requests[1].headers['X-Request-ID'], 'job');
  assert.match(requests[1].body.actions[0].prompt, /<Image1>/);
});

test('actions are checked, sent as a Vidu timeline and use the model that supports them', async () => {
  const context = await setup({ credits: 500 });
  const text = 'word '.repeat(40), inputs = [];
  const vidu = { createTask: async (_kind, input) => { inputs.push(input); return 't'; } };
  const total = studioHoldSeconds({ text });
  for (const actions of ['smile', [{ text: ' ', start: 0, end: 2 }], [{ text: 'a', start: 3, end: 3 }], [{ text: 'a', start: 0.5, end: 3 }],
    [{ text: 'a', start: -1, end: 3 }], [{ text: 'a', start: 0, end: 5 }, { text: 'b', start: 4, end: 6 }], [{ text: 'a', start: 0, end: total + 1 }],
    [{ text: 'a'.repeat(501), start: 0, end: 3 }], [null]]) {
    assert.match(studioActionsError(actions, total) || 'accepted', /^A(dd|ction)/, JSON.stringify(actions).slice(0, 60));
  }
  assert.equal((await call('start', context, vidu, avatar({ text, actions: [{ text: 'a', start: 0, end: total + 1 }] }))).statusCode, 400);
  assert.equal(await context.balance(), 500);
  const actions = [{ text: ' Smile and make a heart ', start: 0, end: 5 }, { text: 'Wave', start: 6, end: 9 }];
  assert.equal((await call('start', context, vidu, avatar({ text, actions }))).statusCode, 200);
  assert.deepEqual(inputs[0].actions, [{ text: 'Smile and make a heart', start: 0, end: 5 }, { text: 'Wave', start: 6, end: 9 }]);

  const bodies = [];
  const real = createViduStudio({ apiKey: 'key', baseUrl: 'https://api.vidu.com', fetchImpl: async (_url, init) => { bodies.push(JSON.parse(init.body)); return new Response('{"task_id":"1"}'); } });
  await real.createTask('avatar', inputs[0], 'job');
  await real.createTask('avatar', { image: IMAGE, audio: 'ssupload:?id=5' }, 'job');
  await real.createTask('avatar', { image: IMAGE, audio: 'data:audio/wav;base64,AAAA', actions: [] }, 'job');
  assert.deepEqual(bodies.map(body => [body.model, body.resolution]), [['vidu-s2', '720p'], ['vidu-s2', '720p'], ['vidu-s3', '720p']]);
  assert.equal(bodies[0].timeline, '{"actions":[{"text":"Smile and make a heart","time_range":[0,5]},{"text":"Wave","time_range":[6,9]}]}');
  assert.ok(!('timeline' in bodies[2]));
});

test('script length estimates grow with the text and leave spare room', () => {
  assert.equal(estimateSpeechSeconds(''), 0);
  assert.ok(estimateSpeechSeconds('a'.repeat(700)) > 45);
  assert.ok(estimateSpeechSeconds('你'.repeat(40)) > estimateSpeechSeconds('a'.repeat(40)));
  assert.ok(studioHoldSeconds({ text: 'a'.repeat(700) }) > estimateSpeechSeconds('a'.repeat(700)));
  assert.equal(studioHoldSeconds({ seconds: 9.1 }), 10);
});

function fakeRequest(statuses, seen) {
  return (url, options, onResponse) => {
    const chunks = [];
    const outgoing = new Writable({ write(chunk, _encoding, next) { chunks.push(chunk); next(); }, final(next) {
      seen.push({ url: url.href, headers: options.headers, body: Buffer.concat(chunks).toString() });
      const reply = new EventEmitter();
      Object.assign(reply, { statusCode: statuses.shift(), headers: { etag: '"tag"' }, resume() {} });
      onResponse(reply); reply.emit('end'); next();
    } });
    outgoing.setTimeout = () => {};
    return outgoing;
  };
}
test('the desktop app streams a chosen file, retries a server error and refuses other files', async t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'morphly-studio-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const filePath = path.join(folder, 'clip.mp4'), secret = path.join(folder, 'secret.txt');
  fs.writeFileSync(filePath, 'video'); fs.writeFileSync(secret, 'private');
  const seen = [], progress = [];
  const request = fakeRequest([503, 200, 200], seen);
  const result = await uploadStudioFile({ filePath, url: 'https://store.test/put', headers: { 'Content-Type': 'video/mp4', Host: 'evil' } }, { request, onProgress: value => progress.push(value) });
  assert.deepEqual(result, { success: true, etag: '"tag"' });
  assert.deepEqual(seen.map(item => item.body), ['video', 'video']);
  assert.deepEqual(seen[1].headers, { 'Content-Type': 'video/mp4', 'Content-Length': 5 });
  assert.equal(progress.at(-1), 100);
  assert.equal((await uploadStudioFile({ bytes: new Uint8Array([97, 98]).buffer, url: 'https://store.test/put' }, { request })).success, true);
  assert.equal(seen[2].body, 'ab');
  for (const input of [{ filePath: secret, url: 'https://store.test/put' }, { filePath, url: 'http://store.test/put' }, { filePath: 'clip.mp4', url: 'https://store.test/put' }]) {
    assert.equal((await uploadStudioFile(input, { request })).success, false);
  }
  assert.equal(seen.length, 3);
});

test('saving opens a save window for the finished video only, from the main window only', async () => {
  const session = new EventEmitter();
  let options;
  const item = Object.assign(new EventEmitter(), { getURLChain: () => ['https://cdn.test/a.mp4'], setSaveDialogOptions: value => { options = value; } });
  const webContents = { id: 1, session, mainFrame: {}, downloadURL: () => { session.emit('will-download', {}, item); item.emit('done', {}, 'completed'); } };
  const window = { webContents, isDestroyed: () => false };
  assert.deepEqual(await saveStudioVideo(window, { url: 'https://cdn.test/a.mp4', name: '../bad:name' }, 'C:/Downloads'), { success: true });
  assert.equal(path.basename(options.defaultPath), 'badname.mp4');
  assert.equal(session.listenerCount('will-download'), 0);
  assert.equal((await saveStudioVideo(window, { url: 'file:///c:/x' }, 'C:/')).success, false);
  const handlers = {};
  registerStudioHandlers({ ipcMain: { handle: (name, fn) => { handlers[name] = fn; } }, getMainWindow: () => window, downloadsPath: 'C:/' });
  await assert.rejects(handlers['studio:upload']({ sender: { id: 2 }, senderFrame: {} }, {}), /main Morphly window/);
});

test('the desktop dashboard shows Offline Avatar after the camera selector and hides Offline Edit for now', () => {
  const dashboard = fs.readFileSync(new URL('../src/pages/Dashboard.tsx', import.meta.url), 'utf8');
  const camera = dashboard.indexOf('id="physical-camera-selector"'), tools = dashboard.indexOf('window.electron?.isElectron && ([');
  assert.ok(camera > 0 && tools > camera && tools < dashboard.indexOf('data-tour="buy-credits"'));
  assert.match(dashboard, /label: 'Offline Avatar'[\s\S]*STUDIO_EDIT_ENABLED \? \[\{ label: 'Offline Edit'/);
  assert.match(fs.readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8'), /STUDIO_EDIT_ENABLED \? <OfflineEdit \/>/);
  assert.equal(STUDIO_EDIT_ENABLED, false);
});
