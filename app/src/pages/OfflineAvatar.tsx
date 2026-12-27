import { useEffect, useRef, useState } from 'react';
import { Mic, Square } from 'lucide-react';
import { isMacDesktop } from '@/lib/platform';
import { ActionTimeline } from '@/components/studio/ActionTimeline';
import { FilePicker, JobList, StartBar, StepCard, StudioPage } from '@/components/studio/StudioShared';
import { useStudioJobs } from '@/components/studio/useStudioJobs';
import { useStudioForm } from '@/components/studio/useStudioForm';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { fitsInline, readAsDataUrl, recordingToWav, uploadMedia, type StudioJob } from '@/lib/studio-client';
import {
  STUDIO_AUDIO_MAX_BYTES, STUDIO_CREDITS_PER_SECOND, STUDIO_SCRIPT_MAX, STUDIO_VOICES, estimateSpeechSeconds, studioActionsError, studioCredits, studioHoldSeconds,
  type StudioAction,
} from '../../shared/offline-studio.js';

type Voiceover = 'script' | 'upload' | 'record';
const TABS: { id: Voiceover; label: string }[] = [{ id: 'script', label: 'Write a script' }, { id: 'upload', label: 'Upload audio' }, { id: 'record', label: 'Record audio' }];
const LANGUAGES = [...new Set(STUDIO_VOICES.map(voice => voice.language))];
const MAX_RECORDING_SECONDS = 180;

export default function OfflineAvatar() {
  const { jobs, error: listError, refresh, addJob } = useStudioJobs('avatar');
  const form = useStudioForm('audio', (job: StudioJob) => { addJob(job); void refresh(); });
  const [mode, setMode] = useState<Voiceover>('script');
  const [script, setScript] = useState('');
  const [voice, setVoice] = useState(STUDIO_VOICES[0].id);
  const [actions, setActions] = useState<StudioAction[]>([]);
  const [recordedSeconds, setRecordedSeconds] = useState<number | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const alive = useRef(true);
  const { photo, media, busy } = form;
  const recording = recordedSeconds !== null;

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; if (recorder.current?.state === 'recording') recorder.current.stop(); };
  }, []);
  useEffect(() => {
    if (!recording) return;
    const timer = window.setInterval(() => setRecordedSeconds(value => value === null ? null : value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [recording]);
  useEffect(() => { if ((recordedSeconds ?? 0) >= MAX_RECORDING_SECONDS) recorder.current?.stop(); }, [recordedSeconds]);

  const chooseAudio = (file: File) => form.attempt(async () => {
    if (file.size > STUDIO_AUDIO_MAX_BYTES) throw new Error(`The audio must be ${STUDIO_AUDIO_MAX_BYTES / 1024 / 1024} MB or smaller.`);
    await form.chooseMedia(file);
  });
  const record = () => form.attempt(async () => {
    let stream: MediaStream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { throw new Error(`Morphly could not use the microphone. Check that it is connected and allowed in ${isMacDesktop() ? 'System Settings > Privacy & Security' : 'Windows settings'}.`); }
    if (!alive.current) return stream.getTracks().forEach(track => track.stop());
    form.clearMedia();
    const chunks: Blob[] = [];
    const active = new MediaRecorder(stream);
    active.ondataavailable = event => chunks.push(event.data);
    active.onstop = () => {
      stream.getTracks().forEach(track => track.stop());
      if (!alive.current) return;
      setRecordedSeconds(null);
      void form.attempt(async () => {
        let file: File;
        try { file = await recordingToWav(new Blob(chunks, { type: active.mimeType })); } catch { throw new Error('The recording was empty. Record it again.'); }
        await form.chooseMedia(file);
      });
    };
    recorder.current = active;
    active.start();
    setRecordedSeconds(0);
  });
  const changeMode = (next: Voiceover) => { if (next !== mode) { setMode(next); form.clearMedia(); form.changed(); } };

  const text = script.trim();
  const totalSeconds = mode === 'script' ? estimateSpeechSeconds(text) : Math.ceil(media?.seconds || 0);
  const actionsError = totalSeconds ? studioActionsError(actions, totalSeconds) : null;

  const start = () => form.start(async () => {
    if (!photo) throw new Error('Add a photo first.');
    const image = await readAsDataUrl(photo.file);
    if (mode === 'script') return { kind: 'avatar', image, text, voice, actions };
    if (!media) throw new Error('Add your audio first.');
    const audio = { kind: 'avatar', image, actions, title: mode === 'record' ? 'Recorded audio' : media.file.name };
    if (fitsInline(photo.file, media.file)) return { ...audio, audio: await readAsDataUrl(media.file), audioSeconds: media.seconds };
    form.setBusy('Uploading 0%');
    return { ...audio, audioUploadId: await uploadMedia(media, 'audio', percent => form.setBusy(`Uploading ${percent}%`)) };
  });

  const cost = mode === 'script'
    ? text ? `About ${studioCredits(totalSeconds)} credits. ${studioCredits(studioHoldSeconds({ text }))} are held and the unused part is returned.` : null
    : media ? `${studioCredits(media.seconds)} credits for ${Math.ceil(media.seconds)} seconds` : null;

  return (
    <StudioPage title="Offline Avatar" description="Upload a photo, then add a script or your own audio. Morphly makes a video of that person speaking.">
      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <StepCard step={1} title="Photo">
          <FilePicker accept="image/png,image/jpeg,image/webp" label="Upload photo" hint="JPG, PNG or WEBP · one person, face clearly visible" disabled={Boolean(busy)} onFile={file => void form.choosePhoto(file)}
            preview={photo && <img src={photo.url} alt="Selected avatar" className="max-h-44 rounded-md object-contain" />} />
        </StepCard>
        <StepCard step={2} title="Voiceover">
          <div role="group" aria-label="Voiceover type" className="grid grid-cols-3 gap-1 rounded-md bg-muted p-1">
            {TABS.map(tab => (
              <button key={tab.id} type="button" aria-pressed={mode === tab.id} disabled={Boolean(busy) || recording} onClick={() => changeMode(tab.id)}
                className={`rounded px-2 py-1.5 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-60 ${mode === tab.id ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'}`}>{tab.label}</button>
            ))}
          </div>
          {mode === 'script' && <>
            <Textarea aria-label="Script" placeholder="Type what the avatar should say…" value={script} maxLength={STUDIO_SCRIPT_MAX} disabled={Boolean(busy)}
              onChange={event => { setScript(event.target.value); form.changed(); }} className="min-h-28 flex-1 resize-none" />
            <p className="flex justify-between gap-2 text-xs text-muted-foreground"><span>Every word you type is spoken out loud. Add gestures under Actions.</span><span className="tabular-nums">{script.length} / {STUDIO_SCRIPT_MAX}</span></p>
            <label className="flex flex-col gap-1 text-xs font-medium">Voice
              <select value={voice} disabled={Boolean(busy)} onChange={event => { setVoice(event.target.value); form.changed(); }} className="h-9 rounded-md border border-input bg-background px-2 text-sm font-normal">
                {LANGUAGES.map(language => <optgroup key={language} label={language}>{STUDIO_VOICES.filter(item => item.language === language).map(item => <option key={item.id} value={item.id}>{item.name} ({item.language})</option>)}</optgroup>)}
              </select>
            </label>
          </>}
          {mode === 'upload' && <FilePicker accept="audio/mpeg,audio/wav,audio/mp4,audio/x-m4a,audio/aac,.mp3,.wav,.m4a,.aac" label="Upload audio" hint="MP3, WAV or M4A · up to 10 minutes · up to 20 MB" disabled={Boolean(busy)} onFile={file => void chooseAudio(file)}
            preview={media && <div className="w-full"><p className="mb-2 truncate text-sm">{media.file.name}</p><audio controls src={media.url} className="w-full" /></div>} />}
          {mode === 'record' && <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-md border border-dashed border-input p-4">
            {media && <audio controls src={media.url} className="w-full" />}
            <Button type="button" variant={recording ? 'default' : 'outline'} size="sm" disabled={Boolean(busy)} onClick={() => recording ? recorder.current?.stop() : void record()}>
              {recording ? <><Square aria-hidden="true" />Stop ({recordedSeconds}s)</> : <><Mic aria-hidden="true" />{media ? 'Record again' : 'Record'}</>}</Button>
            <p className="text-xs text-muted-foreground">Up to {MAX_RECORDING_SECONDS / 60} minutes</p>
          </div>}
        </StepCard>
      </div>
      <ActionTimeline actions={actions} totalSeconds={totalSeconds} estimated={mode === 'script'} disabled={Boolean(busy)} error={actionsError}
        onChange={next => { setActions(next); form.changed(); }} />
      <StartBar label="Make video" busy={busy} ready={Boolean(photo) && !recording && !actionsError && (mode === 'script' ? Boolean(text) : Boolean(media))} error={form.error} onStart={() => void start()}
        cost={cost || `${STUDIO_CREDITS_PER_SECOND} credits per second of video`} />
      <JobList jobs={jobs} error={listError} onRefresh={refresh} />
    </StudioPage>
  );
}
