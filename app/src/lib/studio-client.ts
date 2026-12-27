import { apiFetchWithAuth } from '@/lib/api-client';
import { STUDIO_INLINE_MAX_CHARS, STUDIO_MAX_SECONDS } from '../../shared/offline-studio.js';

export type StudioKind = 'avatar' | 'edit';
export interface StudioJob {
  id: string;
  kind: StudioKind;
  title: string;
  createdAt: string;
  progress: number;
  status: 'processing' | 'success' | 'failed' | 'payment_due' | 'expired';
  credits: number;
  heldCredits: number;
  creditsDue: number;
  error: string | null;
  resultUrl: string | null;
  coverUrl: string | null;
  expiresAt: string | null;
}
export interface MediaChoice { file: File; url: string; seconds: number; width?: number; height?: number }

/** The server answered, so the same request must not be sent again as a retry. */
export class StudioResponseError extends Error {}

export async function studioRequest<T>(path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await apiFetchWithAuth(path, body === undefined ? undefined : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
  } catch (error) {
    if (error instanceof Error && error.message === 'AUTH_SESSION_REQUIRED') throw new Error('Please sign in again.');
    throw new Error('Morphly could not be reached. Check your internet connection and try again.');
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new StudioResponseError(data?.error || 'Something went wrong. Please try again.');
  return data as T;
}

export function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('The file could not be read. Choose it again.'));
    reader.readAsDataURL(file);
  });
}

export function readMedia(file: File, kind: 'video' | 'audio'): Promise<MediaChoice> {
  return new Promise((resolve, reject) => {
    const element = document.createElement(kind);
    const url = URL.createObjectURL(file);
    const fail = (message: string) => { URL.revokeObjectURL(url); reject(new Error(message)); };
    element.preload = 'metadata';
    element.onerror = () => fail(kind === 'video' ? 'Morphly could not read this video. Use a standard MP4 (H.264) file.' : 'Morphly could not read this audio. Use an MP3, WAV or M4A file.');
    element.onloadedmetadata = () => {
      const seconds = element.duration;
      if (!Number.isFinite(seconds) || seconds <= 0) return fail('Morphly could not read the length of this file. Try another file.');
      if (seconds > STUDIO_MAX_SECONDS) return fail(`Use a file up to ${STUDIO_MAX_SECONDS / 60} minutes long.`);
      if (element instanceof HTMLVideoElement) {
        if (!element.videoWidth) return fail('Morphly could not read this video. Use a standard MP4 (H.264) file.');
        return resolve({ file, url, seconds, width: element.videoWidth, height: element.videoHeight });
      }
      resolve({ file, url, seconds });
    };
    element.src = url;
  });
}

export async function uploadMedia(media: MediaChoice, kind: 'video' | 'audio', onProgress: (percent: number) => void): Promise<string> {
  const upload = window.electron?.uploadStudioFile;
  if (!upload) throw new Error('Update the Morphly desktop app to upload this file.');
  const { uploadId, putUrl, headers } = await studioRequest<{ uploadId: string; putUrl: string; headers: Record<string, string> }>('/studio-upload', {
    kind, contentType: media.file.type, size: media.file.size, seconds: media.seconds, width: media.width, height: media.height,
  });
  const stopListening = window.electron!.on('studio:upload-progress', onProgress);
  try {
    const result = await upload(media.file, { url: putUrl, headers });
    if (!result.success || !result.etag) throw new Error(result.error || 'The upload did not finish. Please try again.');
    await studioRequest('/studio-upload-finish', { uploadId, etag: result.etag });
    return uploadId;
  } finally { stopListening(); }
}

/** The photo and the audio share one request, so both must fit in it. */
export const fitsInline = (photo: Blob, audio: Blob) => (photo.size + audio.size) * 4 / 3 + 500 < STUDIO_INLINE_MAX_CHARS;

/** Turns a microphone recording into a 16 kHz mono WAV, a format the video service accepts. */
export async function recordingToWav(recording: Blob): Promise<File> {
  const rate = 16000;
  const context = new AudioContext();
  let decoded: AudioBuffer;
  try { decoded = await context.decodeAudioData(await recording.arrayBuffer()); } finally { void context.close(); }
  const offline = new OfflineAudioContext(1, Math.ceil(decoded.duration * rate), rate);
  const source = offline.createBufferSource();
  source.buffer = decoded;
  source.connect(offline.destination);
  source.start();
  const samples = (await offline.startRendering()).getChannelData(0);
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const text = (offset: number, value: string) => [...value].forEach((letter, index) => view.setUint8(offset + index, letter.charCodeAt(0)));
  text(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, 'data'); view.setUint32(40, samples.length * 2, true);
  samples.forEach((sample, index) => view.setInt16(44 + index * 2, Math.max(-1, Math.min(1, sample)) * 32767, true));
  return new File([view.buffer], 'recording.wav', { type: 'audio/wav' });
}
