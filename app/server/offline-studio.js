// @ts-nocheck

const REQUEST_TIMEOUT_MS = 20_000;
const START_TIMEOUT_MS = 60_000; // The photo and short audio travel inside this request.
const SWEEP_BUDGET_MS = 40_000;
const RESULT_LIFETIME_MS = 23.5 * 3600_000; // Vidu links stop working after 24 hours.
const START_LIMIT_MS = 5 * 60_000;
const JOB_LIMIT_MS = 48 * 3600_000;
const POLL_INTERVAL_MS = 3000;
export const STUDIO_EDIT_PROMPT = 'Replace the main person in the video with the person in <Image1>. Match the face, hair, skin tone and clothing of <Image1>. Keep the original movement, facial expressions, lip movement, pose, camera framing, lighting and background.';

const ERROR_MESSAGES = [
  [/Audit|PolicyViolation/i, 'This was rejected by the safety check. Use different files or a different script: no celebrities or public figures, no nudity or violence, and no minors.'],
  [/MultiFace/i, 'The photo shows more than one person. Use a photo of one person.'],
  [/Face|BodyJoints|ObjectsUndetected/i, 'No clear person was found in the photo. Use a clear, front-facing photo with nothing covering the face.'],
  [/Image(Download|Format|Size)/i, 'The photo could not be used. Choose another JPG or PNG photo.'],
  [/CreditInsufficient|QuotaExceeded|TooManyRequests/i, 'The video service is busy right now. Please try again later.'],
  [/FieldInvalid|FieldLacking|BadRequest/i, 'One of the files could not be used. Try an MP4 video, an MP3 audio file or a different photo.'],
];
export function describeStudioError(code) {
  const text = ERROR_MESSAGES.find(([pattern]) => pattern.test(String(code || '')))?.[1] || 'The video could not be made. Please try again.';
  return `${text} Your credits were returned.`;
}

export class ViduStudioError extends Error {
  constructor(status, code) { super(`Vidu request failed (${status} ${code || 'unknown'})`); this.status = status; this.code = code; }
}
// Task and upload IDs can exceed JavaScript's safe integers, so keep them as text.
const parseIds = text => JSON.parse(text.replace(/"(id|task_id)"\s*:\s*(\d+)/g, '"$1":"$2"'));

// Only S2 accepts an action timeline or an uploaded audio file. S3 looks better for the rest.
const avatarModel = input => input.actions?.length || input.audio?.startsWith('ssupload:') ? 'vidu-s2' : 'vidu-s3';

// Customers pay per second of video. Vidu's own charge is only a stand-in or an upper limit.
const billableSeconds = data => {
  const values = [Number(data.duration), Number(data.credits)].filter(value => Number.isFinite(value) && value > 0);
  return values.length ? Math.min(...values) : 0;
};

export function createViduStudio({ apiKey, baseUrl, fetchImpl = (...args) => fetch(...args) }) {
  async function request(method, path, body, headers = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
    const key = apiKey.replace(/^Token\s+/i, '');
    // The offline editing guide shows the key without the "Token" prefix.
    for (const authorization of [`Token ${key}`, key]) {
      const response = await fetchImpl(`${baseUrl}${path}`, { method,
        headers: { 'Content-Type': 'application/json', Authorization: authorization, ...headers },
        ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(timeoutMs) });
      let data = null;
      try { data = parseIds(await response.text()); } catch { /* handled below */ }
      if (response.ok && data) return data;
      if (response.status === 401 && authorization !== key) continue;
      throw new ViduStudioError(response.status, data?.reason || data?.err_code || data?.code);
    }
  }
  return {
    async createUpload({ contentType, seconds, width, height }) {
      const metadata = { duration: String(seconds), ...(width && height ? { 'image-width': String(width), 'image-height': String(height) } : {}) };
      const data = await request('POST', '/tools/v2/files/uploads', { scene: 'vidu', metadata });
      let url;
      try { url = new URL(data.put_url); } catch { /* handled below */ }
      if (!/^[\w-]+$/.test(data.id || '') || url?.protocol !== 'https:') throw new ViduStudioError(502, 'UploadUnavailable');
      const headers = Object.fromEntries(Object.entries(data.headers || {}).filter(([, value]) => typeof value === 'string'));
      if (!Object.keys(headers).some(name => name.toLowerCase() === 'content-type')) headers['Content-Type'] = contentType;
      return { id: data.id, putUrl: url.href, headers };
    },
    async finishUpload(id, etag) {
      const data = await request('PUT', `/tools/v2/files/uploads/${encodeURIComponent(id)}/finish`, { id, etag });
      return /^ssupload:\?id=[\w-]+$/.test(data.uri || '') ? data.uri : `ssupload:?id=${id}`;
    },
    async createTask(kind, input, jobId) {
      const common = { model: 'vidu-s3', resolution: '720p', watermark: false, payload: jobId };
      const data = kind === 'avatar'
        ? await request('POST', '/ent/s_avatar/offline', { ...common, model: avatarModel(input), image: input.image,
          ...(input.actions?.length ? { timeline: JSON.stringify({ actions: input.actions.map(({ text, start, end }) => ({ text, time_range: [start, end] })) }) } : {}),
          ...(input.audio ? { audio: input.audio } : { text: input.text, voice: input.voice }) }, {}, START_TIMEOUT_MS)
        : await request('POST', '/ent/s_editing/offline', { ...common, video: input.video, enhance: true,
          actions: [{ time_s: 0, prompt: STUDIO_EDIT_PROMPT, images: [input.image] }] }, { 'X-Request-ID': jobId }, START_TIMEOUT_MS);
      if (!data.task_id) throw new ViduStudioError(502, 'TaskMissing');
      return String(data.task_id);
    },
    async readTask(taskId) {
      const data = await request('GET', `/ent/v2/tasks/${encodeURIComponent(taskId)}/creations`);
      const item = data.creations?.[0];
      return { state: data.state, code: data.err_code, progress: Math.min(99, Math.max(0, Math.floor(Number(data.progress) || 0))),
        seconds: billableSeconds(data),
        url: [item?.url, item?.watermarked_url].find(value => /^https:\/\//.test(value || '')) || null,
        coverUrl: /^https:\/\//.test(item?.cover_url || '') ? item.cover_url : null };
    },
  };
}

/** Moves one unfinished video forward and settles its credits when Vidu is done. */
export async function refreshStudioJob(supabase, vidu, job, now = Date.now()) {
  const settle = async args => {
    const { data, error } = await supabase.rpc('settle_studio_job', { p_user: job.user_id, p_job: job.id, ...args });
    if (error) throw new Error(error.message);
    return data.job;
  };
  const age = now - Date.parse(job.created_at);
  if (job.status === 'payment_due') {
    return settle({ p_success: true, p_seconds: job.billed_seconds, p_result: { url: job.result_url, coverUrl: job.cover_url, expiresAt: job.result_expires_at } });
  }
  if (job.status === 'starting') return age > START_LIMIT_MS ? settle({ p_success: false, p_result: { error: describeStudioError() } }) : job;
  if (job.status !== 'processing' || now - Date.parse(job.polled_at || 0) < POLL_INTERVAL_MS) return job;
  let task;
  try { task = await vidu.readTask(job.vidu_task_id); } catch (error) {
    if (age > JOB_LIMIT_MS || (error.status === 404 && age > START_LIMIT_MS)) return settle({ p_success: false, p_result: { error: describeStudioError() } });
    return job; // A failed status check says nothing about the video itself.
  }
  if (task.state === 'success' && task.url) {
    return settle({ p_success: true, p_seconds: task.seconds, p_result: { url: task.url, coverUrl: task.coverUrl, expiresAt: new Date(now + RESULT_LIFETIME_MS).toISOString() } });
  }
  if (['success', 'failed'].includes(task.state) || age > JOB_LIMIT_MS) {
    console.warn('[Vidu] offline video did not finish', { jobId: job.id, kind: job.kind, state: task.state, code: task.code || null });
    return settle({ p_success: false, p_result: { error: describeStudioError(task.code) } });
  }
  const change = { progress: Math.max(task.progress, Number(job.progress) || 0), polled_at: new Date(now).toISOString() };
  await supabase.from('studio_jobs').update(change).eq('id', job.id);
  return { ...job, ...change };
}

/** Daily safety net, so credits are settled even if the customer never comes back. */
export async function sweepStudioJobs(supabase, vidu, limit = 40) {
  let settled = 0;
  const deadline = Date.now() + SWEEP_BUDGET_MS;
  for (const status of ['starting', 'processing']) {
    const { data } = await supabase.from('studio_jobs').select('*').eq('status', status).limit(limit);
    for (const job of data || []) {
      if (Date.now() > deadline) return { settled };
      try { if ((await refreshStudioJob(supabase, vidu, job)).status !== status) settled += 1; } catch { /* retried on the next run */ }
    }
  }
  return { settled };
}

export function publicStudioJob(job, now = Date.now()) {
  const expired = job.status === 'success' && !(Date.parse(job.result_expires_at || '') > now);
  const open = job.status === 'success' && !expired;
  return { id: job.id, kind: job.kind, title: job.title, createdAt: job.created_at, progress: Number(job.progress) || 0,
    status: expired ? 'expired' : job.status === 'starting' ? 'processing' : job.status,
    credits: Number(job.cost_half || 0) / 2, heldCredits: Number(job.held_half || 0) / 2, creditsDue: Number(job.due_half || 0) / 2,
    error: job.error || null, resultUrl: open ? job.result_url : null, coverUrl: open ? job.cover_url : null, expiresAt: open ? job.result_expires_at : null };
}
