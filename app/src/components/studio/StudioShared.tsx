import { useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, CircleAlert, Coins, Download, LoaderCircle, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { formatCreditBalance, useApp } from '@/context/AppContext';
import { ROUTES } from '@/lib/routes';
import type { StudioJob } from '@/lib/studio-client';

export function StudioPage({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  const navigate = useNavigate();
  const { credits, creditsReady } = useApp();
  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-3">
        <Button variant="outline" size="sm" onClick={() => navigate(ROUTES.PROTECTED.DASHBOARD)}><ArrowLeft aria-hidden="true" />Dashboard</Button>
        <div className="flex items-center gap-3">
          <span className="flex items-center gap-1.5 text-sm font-semibold tabular-nums"><Coins aria-hidden="true" className="size-4 text-primary" />{formatCreditBalance(credits, creditsReady)} credits</span>
          <Button size="sm" onClick={() => navigate(ROUTES.PROTECTED.SUBSCRIPTION)}>Buy credits</Button>
        </div>
      </header>
      <main className="mx-auto w-full max-w-5xl px-5 py-5">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{description}</p>
        {children}
      </main>
    </div>
  );
}

export function StepCard({ step, title, children }: { step: number; title: string; children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-3 rounded-lg border border-border p-4">
      <h2 className="flex items-center gap-2 text-sm font-semibold">
        <span aria-hidden="true" className="flex size-5 items-center justify-center rounded-full bg-accent text-xs text-primary">{step}</span>{title}
      </h2>
      {children}
    </section>
  );
}

export function FilePicker({ accept, label, hint, disabled, onFile, preview }: {
  accept: string; label: string; hint: string; disabled: boolean; onFile: (file: File) => void; preview?: ReactNode;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return (
    <div
      onDragOver={event => { event.preventDefault(); if (!disabled) setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={event => { event.preventDefault(); setOver(false); const file = event.dataTransfer.files[0]; if (file && !disabled) onFile(file); }}
      className={`flex flex-1 flex-col items-center justify-center gap-3 rounded-md border border-dashed p-4 text-center ${over ? 'border-primary bg-accent' : 'border-input'}`}
    >
      {preview}
      <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => input.current?.click()}><Upload aria-hidden="true" />{preview ? 'Change' : label}</Button>
      <p className="text-xs text-muted-foreground">{hint}</p>
      <input ref={input} type="file" accept={accept} className="hidden" aria-label={label}
        onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) onFile(file); }} />
    </div>
  );
}

export function StartBar({ cost, busy, ready, label, error, onStart }: {
  cost: ReactNode; busy: string; ready: boolean; label: string; error: string; onStart: () => void;
}) {
  return (
    <div className="mt-4 rounded-lg border border-border p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-sm"><p className="font-medium">{cost}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">Only use photos, voices and videos you have permission to use. Failed videos are refunded.</p></div>
        <Button size="lg" disabled={!ready || Boolean(busy)} onClick={onStart}>{busy ? <><LoaderCircle aria-hidden="true" className="animate-spin" />{busy}</> : label}</Button>
      </div>
      {error && <p role="alert" className="mt-3 flex items-start gap-2 text-sm text-destructive"><CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />{error}</p>}
    </div>
  );
}

function JobCard({ job, onRefresh }: { job: StudioJob; onRefresh: () => Promise<void> }) {
  const navigate = useNavigate();
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const save = async () => {
    setSaving(true); setMessage('');
    try {
      const result = await window.electron?.invoke('studio:save-video', { url: job.resultUrl, name: `Morphly ${job.kind} ${job.createdAt.slice(0, 10)}` });
      if (result?.success) setMessage('Saved.');
      else if (!result?.cancelled) setMessage(result?.error || 'The video could not be saved. Please try again.');
    } catch { setMessage('The video could not be saved. Please try again.'); }
    setSaving(false);
  };
  return (
    <li className="flex min-w-0 flex-col gap-2 rounded-lg border border-border p-3">
      {job.status === 'success' && job.resultUrl
        ? <video controls preload="metadata" src={job.resultUrl} poster={job.coverUrl || undefined} className="aspect-video w-full rounded-md bg-muted" />
        : <div className="flex aspect-video w-full flex-col items-center justify-center gap-3 rounded-md bg-muted p-4 text-center text-sm">
          {job.status === 'processing' && <><p>Making your video… {job.progress > 0 ? `${job.progress}%` : ''}</p><Progress value={job.progress} aria-label="Video progress" className="w-3/4" /><p className="text-xs text-muted-foreground">You can leave this page. It keeps going.</p></>}
          {job.status === 'failed' && <p className="text-destructive">{job.error}</p>}
          {job.status === 'expired' && <p className="text-muted-foreground">This video is no longer available. Videos are kept for 24 hours.</p>}
          {job.status === 'payment_due' && <><p>Your video is ready, but it was longer than expected. Add {job.creditsDue} credits to unlock it.</p>
            <div className="flex gap-2"><Button size="sm" onClick={() => navigate(ROUTES.PROTECTED.SUBSCRIPTION)}>Buy credits</Button><Button size="sm" variant="outline" onClick={() => void onRefresh()}>Unlock</Button></div></>}
        </div>}
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0"><p className="truncate text-sm font-medium" title={job.title}>{job.title || 'Video'}</p>
          <p className="text-xs text-muted-foreground">{new Date(job.createdAt).toLocaleString()} · {job.status === 'processing' ? `${job.heldCredits} credits held` : `${job.credits} credits`}</p></div>
        {job.resultUrl && <Button size="sm" variant="outline" disabled={saving} onClick={() => void save()}><Download aria-hidden="true" />{saving ? 'Saving…' : 'Save'}</Button>}
      </div>
      {job.expiresAt && <p className="text-xs text-muted-foreground">Save it before {new Date(job.expiresAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}. After that it is deleted.</p>}
      {message && <p role="status" className="text-xs">{message}</p>}
    </li>
  );
}

export function JobList({ jobs, error, onRefresh }: { jobs: StudioJob[] | null; error: string; onRefresh: () => Promise<void> }) {
  return (
    <section className="mt-8">
      <h2 className="text-base font-semibold">Your videos</h2>
      {error && <p role="alert" className="mt-2 text-sm text-destructive">{error} <button type="button" className="underline" onClick={() => void onRefresh()}>Try again</button></p>}
      {!jobs && !error && <p className="mt-2 text-sm text-muted-foreground">Loading…</p>}
      {jobs?.length === 0 && <p className="mt-2 text-sm text-muted-foreground">Videos you make appear here.</p>}
      {jobs && jobs.length > 0 && <ul className="mt-3 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{jobs.map(job => <JobCard key={job.id} job={job} onRefresh={onRefresh} />)}</ul>}
    </section>
  );
}
