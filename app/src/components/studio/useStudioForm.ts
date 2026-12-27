import { useCallback, useEffect, useRef, useState } from 'react';
import { prepareRealtimeReferenceImage } from '@/lib/reference-image';
import { readMedia, studioRequest, StudioResponseError, type MediaChoice, type StudioJob } from '@/lib/studio-client';

export interface PhotoChoice { file: File; url: string }

/** Photo, media, progress and error state shared by both offline video screens. */
export function useStudioForm(mediaKind: 'video' | 'audio', onStarted: (job: StudioJob) => void) {
  const [photo, setPhoto] = useState<PhotoChoice | null>(null);
  const [media, setMedia] = useState<MediaChoice | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const requestId = useRef(crypto.randomUUID());

  useEffect(() => () => { if (photo) URL.revokeObjectURL(photo.url); }, [photo]);
  useEffect(() => () => { if (media) URL.revokeObjectURL(media.url); }, [media]);

  const attempt = useCallback(async (work: () => Promise<void>) => {
    setError('');
    try { await work(); } catch (failure) { setError(failure instanceof Error ? failure.message : 'Something went wrong. Please try again.'); }
  }, []);
  const choosePhoto = (file: File) => attempt(async () => {
    const prepared = await prepareRealtimeReferenceImage(file);
    requestId.current = crypto.randomUUID();
    setPhoto({ file: prepared, url: URL.createObjectURL(prepared) });
  });
  const chooseMedia = (file: File) => attempt(async () => {
    const choice = await readMedia(file, mediaKind);
    requestId.current = crypto.randomUUID();
    setMedia(choice);
  });
  const start = (prepare: () => Promise<Record<string, unknown>>) => attempt(async () => {
    setBusy('Starting…');
    try {
      const body = await prepare();
      setBusy('Starting…');
      const { job } = await studioRequest<{ job: StudioJob }>('/studio-start', { ...body, requestId: requestId.current });
      requestId.current = crypto.randomUUID();
      onStarted(job);
    } catch (failure) {
      // After a lost connection the same ID is reused, so a retry cannot be charged twice.
      if (failure instanceof StudioResponseError) requestId.current = crypto.randomUUID();
      throw failure;
    } finally { setBusy(''); }
  });
  const changed = () => { requestId.current = crypto.randomUUID(); };
  return { photo, media, busy, error, choosePhoto, chooseMedia, clearMedia: () => setMedia(null), start, setBusy, changed, attempt };
}
