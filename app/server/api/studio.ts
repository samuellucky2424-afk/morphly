// @ts-nocheck
import { createHash, randomUUID } from 'node:crypto';
import { supabaseAdmin, supabaseAdminConfigError } from '../supabase-admin.js';
import { authenticateRequestUser } from '../../../shared/admin-auth.js';
import { logErrorEvent, logRequestEvent } from '../../../shared/backend-logger.js';
import { rateLimit } from '../request-rate-limit.js';
import { realtimeWalletBalance } from '../realtime-billing.js';
import { getViduApiBaseUrl } from '../vidu-config.js';
import { createViduStudio, describeStudioError, publicStudioJob, refreshStudioJob } from '../offline-studio.js';
import {
  STUDIO_AUDIO_MAX_BYTES, STUDIO_AUDIO_TYPES, STUDIO_IMAGE_MAX_CHARS, STUDIO_MAX_SECONDS, STUDIO_SCRIPT_MAX,
  STUDIO_VIDEO_MAX_BYTES, STUDIO_VIDEO_TYPES, STUDIO_VOICES, studioActionsError, studioCredits, studioHoldSeconds,
} from '../../shared/offline-studio.js';

const METHODS = { upload: 'POST', 'upload-finish': 'POST', start: 'POST', jobs: 'GET' };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IMAGE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/;
const AUDIO = /^data:(audio\/[\w.-]+);base64,[A-Za-z0-9+/]+=*$/;
const validSeconds = value => Number.isFinite(value) && value > 0 && value <= STUDIO_MAX_SECONDS;
const LENGTH_MESSAGE = `Use a file up to ${STUDIO_MAX_SECONDS / 60} minutes long.`;

export function getViduStudio(environment = process.env) {
  const apiKey = environment.VIDU_API_KEY?.trim(), baseUrl = getViduApiBaseUrl(environment);
  return apiKey && baseUrl ? createViduStudio({ apiKey, baseUrl }) : null;
}
// The same click always maps to the same video, so a repeated request cannot be charged twice.
export function studioJobId(userId, requestId) {
  const value = createHash('sha256').update(`${userId}:${requestId.toLowerCase()}`).digest('hex');
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-4${value.slice(13, 16)}-a${value.slice(17, 20)}-${value.slice(20, 32)}`;
}

export function createStudioHandler(action, { auth = authenticateRequestUser, admin = () => supabaseAdmin, getVidu = getViduStudio } = {}) {
  return async function studioHandler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== METHODS[action]) return res.status(405).json({ error: 'Method not allowed' });
    const supabase = admin(), vidu = getVidu();
    if (!supabase) return res.status(503).json({ error: supabaseAdminConfigError || 'Accounts are not configured' });
    if (!vidu) return res.status(503).json({ error: 'Offline videos are not available right now. Please try again later.' });
    const context = await auth(req, supabase);
    if (context.error) return res.status(context.status).json({ error: context.error });
    const userId = context.user.id, body = req.body || {};
    const check = result => { if (result.error) throw new Error(result.error.message); return result.data; };
    const limited = (name, limit) => !rateLimit(`studio-${name}:${userId}`, { limit, windowMs: 60_000 });
    const tooMany = () => res.status(429).json({ error: 'Too many requests. Wait a moment, then try again.' });

    try {
      if (action === 'jobs') {
        if (limited('jobs', 60)) return tooMany();
        const rows = check(await supabase.from('studio_jobs').select('*').eq('user_id', userId).order('created_at', { ascending: false }).limit(20));
        const jobs = await Promise.all(rows.map(job => refreshStudioJob(supabase, vidu, job).catch(() => job)));
        return res.json({ jobs: jobs.map(job => publicStudioJob(job)), credits: await realtimeWalletBalance(supabase, userId) });
      }

      if (action === 'upload') {
        if (limited('upload', 6)) return tooMany();
        const video = body.kind === 'video', seconds = Number(body.seconds), size = Number(body.size);
        const contentType = String(body.contentType || '').toLowerCase();
        if (!video && body.kind !== 'audio') return res.status(400).json({ error: 'Choose a video or audio file.' });
        if (!(video ? STUDIO_VIDEO_TYPES : STUDIO_AUDIO_TYPES).includes(contentType)) return res.status(400).json({ error: video ? 'Use an MP4 or MOV video.' : 'Use an MP3, WAV or M4A audio file.' });
        const maximum = video ? STUDIO_VIDEO_MAX_BYTES : STUDIO_AUDIO_MAX_BYTES;
        if (!Number.isSafeInteger(size) || size < 1 || size > maximum) return res.status(400).json({ error: `The file must be ${maximum / 1024 / 1024} MB or smaller.` });
        if (!validSeconds(seconds)) return res.status(400).json({ error: LENGTH_MESSAGE });
        const needed = studioCredits(seconds);
        if (await realtimeWalletBalance(supabase, userId) < needed) return res.status(402).json({ error: `This video needs about ${needed} credits. Top up and try again.`, code: 'credits' });
        const dimension = value => Number.isSafeInteger(value) && value > 0 && value < 10000 ? value : undefined;
        const upload = await vidu.createUpload({ contentType, seconds, width: dimension(body.width), height: dimension(body.height) });
        const id = randomUUID();
        check(await supabase.from('studio_uploads').insert({ id, user_id: userId, kind: body.kind, vidu_id: upload.id, seconds, status: 'created' }));
        return res.json({ uploadId: id, putUrl: upload.putUrl, headers: upload.headers });
      }

      // Uploads are looked up by owner, so nobody can use another customer's file.
      const ownUpload = async (id, kind) => {
        if (!UUID.test(id || '')) return null;
        const row = check(await supabase.from('studio_uploads').select('*').eq('id', id).maybeSingle());
        return row?.user_id === userId && (!kind || (row.kind === kind && row.status === 'ready')) ? row : null;
      };
      if (action === 'upload-finish') {
        const upload = await ownUpload(body.uploadId), etag = String(body.etag || '');
        if (!upload || !etag || etag.length > 200) return res.status(400).json({ error: 'The upload was not found. Choose the file again.' });
        if (upload.status !== 'ready') {
          const uri = await vidu.finishUpload(upload.vidu_id, etag);
          check(await supabase.from('studio_uploads').update({ status: 'ready', uri }).eq('id', upload.id));
        }
        return res.json({ uploadId: upload.id });
      }

      if (limited('start', 6)) return tooMany();
      const { kind, image, requestId } = body, input = { image };
      if (!['avatar', 'edit'].includes(kind) || !UUID.test(requestId || '')) return res.status(400).json({ error: 'Invalid video request.' });
      if (typeof image !== 'string' || image.length > STUDIO_IMAGE_MAX_CHARS || !IMAGE.test(image)) return res.status(400).json({ error: 'Add a JPG, PNG or WEBP photo of one person.' });
      let holdSeconds;
      if (kind === 'edit') {
        const upload = await ownUpload(body.videoUploadId, 'video');
        if (!upload) return res.status(400).json({ error: 'Upload the video first.' });
        input.video = upload.uri; holdSeconds = studioHoldSeconds({ seconds: upload.seconds });
      } else if (body.audioUploadId) {
        const upload = await ownUpload(body.audioUploadId, 'audio');
        if (!upload) return res.status(400).json({ error: 'Upload the audio first.' });
        input.audio = upload.uri; holdSeconds = studioHoldSeconds({ seconds: upload.seconds });
      } else if (body.audio) {
        const type = typeof body.audio === 'string' ? body.audio.match(AUDIO)?.[1] : null;
        if (!STUDIO_AUDIO_TYPES.includes(type)) return res.status(400).json({ error: 'Use an MP3, WAV or M4A audio file.' });
        if (!validSeconds(Number(body.audioSeconds))) return res.status(400).json({ error: LENGTH_MESSAGE });
        input.audio = body.audio; holdSeconds = studioHoldSeconds({ seconds: Number(body.audioSeconds) });
      } else {
        const text = typeof body.text === 'string' ? body.text.trim() : '';
        if (!text || text.length > STUDIO_SCRIPT_MAX) return res.status(400).json({ error: `Write a script of up to ${STUDIO_SCRIPT_MAX.toLocaleString('en-US')} characters, or add an audio file.` });
        if (!STUDIO_VOICES.some(voice => voice.id === body.voice)) return res.status(400).json({ error: 'Choose a voice.' });
        input.text = text; input.voice = body.voice; holdSeconds = studioHoldSeconds({ text });
      }

      if (kind === 'avatar' && body.actions !== undefined) {
        const problem = studioActionsError(body.actions, holdSeconds);
        if (problem) return res.status(400).json({ error: problem });
        input.actions = body.actions.map(action => ({ text: action.text.trim(), start: action.start, end: action.end }));
      }

      const jobId = studioJobId(userId, requestId);
      const reserved = check(await supabase.rpc('reserve_studio_job', { p_user: userId, p_job: jobId, p_kind: kind, p_seconds: holdSeconds, p_title: input.text || body.title }));
      if (!reserved.accepted) {
        if (reserved.reason === 'credits') return res.status(402).json({ error: `This video needs ${reserved.neededCredits} credits and you have ${Math.floor(reserved.credits)}. Top up and try again.`, code: 'credits' });
        return res.status(409).json({ error: reserved.reason === 'busy' ? 'Two videos are already being made. Wait for one to finish.' : 'An earlier video still needs credits. Top up to unlock it first.', code: reserved.reason });
      }
      if (reserved.duplicate) return res.json({ job: publicStudioJob(reserved.job) });
      let taskId;
      try { taskId = await vidu.createTask(kind, input, jobId); } catch (error) {
        console.warn('[Vidu] offline video request failed', { kind, status: error.status || null, code: error.code || error.name });
        const message = describeStudioError(error.code);
        check(await supabase.rpc('settle_studio_job', { p_user: userId, p_job: jobId, p_success: false, p_result: { error: message } }));
        return res.status(502).json({ error: message });
      }
      const change = { status: 'processing', vidu_task_id: taskId };
      check(await supabase.from('studio_jobs').update(change).eq('id', jobId));
      void logRequestEvent('studio.started', { userId, jobId, kind, holdSeconds, actions: input.actions?.length || 0 });
      return res.json({ job: publicStudioJob({ ...reserved.job, ...change }) });
    } catch (error) {
      await logErrorEvent(`studio-${action}.exception`, error);
      return res.status(error?.status ? 502 : 500).json({ error: action.startsWith('upload') ? 'The upload could not be completed. Please try again.' : 'Something went wrong. Please try again.' });
    }
  };
}
