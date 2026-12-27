import { useCallback, useEffect, useState } from 'react';
import { useApp } from '@/context/AppContext';
import { studioRequest, type StudioJob, type StudioKind } from '@/lib/studio-client';

const POLL_MS = 5000;

/** Loads this tool's videos and keeps checking while any of them is still being made. */
export function useStudioJobs(kind: StudioKind) {
  const { setCredits } = useApp();
  const [jobs, setJobs] = useState<StudioJob[] | null>(null);
  const [error, setError] = useState('');
  const refresh = useCallback(async () => {
    try {
      const data = await studioRequest<{ jobs: StudioJob[]; credits: number }>('/studio-jobs');
      setJobs(data.jobs.filter(job => job.kind === kind));
      setCredits(data.credits);
      setError('');
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Your videos could not be loaded.'); }
  }, [kind, setCredits]);

  const waiting = jobs === null || jobs.some(job => job.status === 'processing');
  useEffect(() => {
    const timer = window.setTimeout(() => void refresh(), 0);
    return () => window.clearTimeout(timer);
  }, [refresh]);
  useEffect(() => {
    if (!waiting) return;
    let timer: number, stopped = false;
    const tick = () => { timer = window.setTimeout(async () => { await refresh(); if (!stopped) tick(); }, POLL_MS); };
    tick();
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [waiting, refresh]);
  const addJob = useCallback((job: StudioJob) => setJobs(list => [job, ...(list || []).filter(item => item.id !== job.id)]), []);
  return { jobs, error, refresh, addJob };
}
