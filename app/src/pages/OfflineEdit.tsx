import { useRef } from 'react';
import { FilePicker, JobList, StartBar, StepCard, StudioPage } from '@/components/studio/StudioShared';
import { useStudioJobs } from '@/components/studio/useStudioJobs';
import { useStudioForm } from '@/components/studio/useStudioForm';
import { readAsDataUrl, uploadMedia, type StudioJob } from '@/lib/studio-client';
import { STUDIO_CREDITS_PER_SECOND, STUDIO_VIDEO_MAX_BYTES, studioCredits } from '../../shared/offline-studio.js';

export default function OfflineEdit() {
  const { jobs, error: listError, refresh, addJob } = useStudioJobs('edit');
  const uploaded = useRef<{ file: File; id: string } | null>(null);
  const form = useStudioForm('video', (job: StudioJob) => { addJob(job); void refresh(); });
  const { photo, media, busy } = form;

  const chooseVideo = (file: File) => form.attempt(async () => {
    if (file.size > STUDIO_VIDEO_MAX_BYTES) throw new Error(`The video must be ${STUDIO_VIDEO_MAX_BYTES / 1024 / 1024} MB or smaller.`);
    if (!['video/mp4', 'video/quicktime'].includes(file.type)) throw new Error('Use an MP4 or MOV video.');
    await form.chooseMedia(file);
  });
  const start = () => form.start(async () => {
    if (!photo || !media) throw new Error('Add a video and a photo first.');
    // A video that already uploaded is reused when only the start step failed.
    if (uploaded.current?.file !== media.file) {
      form.setBusy('Uploading 0%');
      const id = await uploadMedia(media, 'video', percent => form.setBusy(`Uploading ${percent}%`));
      uploaded.current = { file: media.file, id };
    }
    return { kind: 'edit', image: await readAsDataUrl(photo.file), videoUploadId: uploaded.current.id, title: media.file.name };
  });

  return (
    <StudioPage title="Offline Edit" description="Upload a video and a photo. Morphly replaces the person in the video with the person in the photo.">
      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <StepCard step={1} title="Video">
          <FilePicker accept="video/mp4,video/quicktime" label="Upload video" hint="MP4 or MOV · up to 10 minutes · up to 500 MB" disabled={Boolean(busy)} onFile={file => void chooseVideo(file)}
            preview={media && <video controls src={media.url} className="max-h-36 w-full rounded-md bg-muted" />} />
        </StepCard>
        <StepCard step={2} title="New character">
          <FilePicker accept="image/png,image/jpeg,image/webp" label="Upload photo" hint="JPG, PNG or WEBP · one person, face clearly visible" disabled={Boolean(busy)} onFile={file => void form.choosePhoto(file)}
            preview={photo && <img src={photo.url} alt="Selected character" className="max-h-36 rounded-md object-contain" />} />
        </StepCard>
      </div>
      <StartBar label="Make video" busy={busy} ready={Boolean(photo && media)} error={form.error} onStart={() => void start()}
        cost={media ? `${studioCredits(media.seconds)} credits for ${Math.ceil(media.seconds)} seconds` : `${STUDIO_CREDITS_PER_SECOND} credits per second of video`} />
      <JobList jobs={jobs} error={listError} onRefresh={refresh} />
    </StudioPage>
  );
}
