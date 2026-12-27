import { CircleAlert, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { STUDIO_ACTIONS_MAX, STUDIO_ACTION_TEXT_MAX, type StudioAction } from '../../../shared/offline-studio.js';

const NEW_ACTION_SECONDS = 5;

/** Optional list of what the person does, and when. */
export function ActionTimeline({ actions, totalSeconds, estimated, disabled, error, onChange }: {
  actions: StudioAction[]; totalSeconds: number; estimated: boolean; disabled: boolean; error: string | null; onChange: (actions: StudioAction[]) => void;
}) {
  const nextStart = actions.at(-1)?.end ?? 0;
  const canAdd = nextStart < totalSeconds && actions.length < STUDIO_ACTIONS_MAX;
  const blank = actions.some(action => !action.text.trim());
  const update = (index: number, change: Partial<StudioAction>) => onChange(actions.map((action, position) => position === index ? { ...action, ...change } : action));
  const seconds = (value: string) => Math.max(0, Math.floor(Number(value) || 0));
  return (
    <section className="mt-4 rounded-lg border border-border p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <span aria-hidden="true" className="flex size-5 items-center justify-center rounded-full bg-accent text-xs text-primary">3</span>Actions
            <span className="font-normal text-muted-foreground">(optional)</span>
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            {totalSeconds ? `Say what the person does and when. The video is ${estimated ? 'about ' : ''}${totalSeconds} seconds long.` : 'Say what the person does and when. Add your script or audio first.'}
          </p>
        </div>
        <Button type="button" variant="outline" size="sm" disabled={disabled || !canAdd}
          onClick={() => onChange([...actions, { text: '', start: nextStart, end: Math.min(nextStart + NEW_ACTION_SECONDS, totalSeconds) }])}><Plus aria-hidden="true" />Add action</Button>
      </div>
      {actions.length > 0 && <ol className="mt-3 flex flex-col gap-3">
        {actions.map((action, index) => (
          <li key={index} className="flex flex-wrap items-start gap-3 rounded-md border border-border p-3">
            <div className="flex items-end gap-2">
              {(['start', 'end'] as const).map(field => (
                <label key={field} className="flex flex-col gap-1 text-xs font-medium">{field === 'start' ? 'Start (s)' : 'End (s)'}
                  <Input type="number" inputMode="numeric" min={0} max={totalSeconds || undefined} step={1} value={action[field]} disabled={disabled}
                    aria-label={`Action ${index + 1} ${field} in seconds`} onChange={event => update(index, { [field]: seconds(event.target.value) })} className="w-20 tabular-nums" />
                </label>
              ))}
            </div>
            <label className="flex min-w-52 flex-1 flex-col gap-1 text-xs font-medium">What happens
              <Textarea value={action.text} maxLength={STUDIO_ACTION_TEXT_MAX} disabled={disabled} placeholder="Smile and make a heart with both hands" aria-label={`Action ${index + 1} description`}
                onChange={event => update(index, { text: event.target.value })} className="min-h-9 resize-none text-sm font-normal" />
            </label>
            <Button type="button" variant="ghost" size="icon" disabled={disabled} aria-label={`Remove action ${index + 1}`} title="Remove" className="mt-5"
              onClick={() => onChange(actions.filter((_, position) => position !== index))}><Trash2 aria-hidden="true" /></Button>
          </li>
        ))}
      </ol>}
      {actions.length > 0 && <p className="mt-2 text-xs text-muted-foreground">Works best with a photo that shows the hands and upper body, and about 5 seconds for each action.</p>}
      {error && blank && <p className="mt-2 text-sm text-muted-foreground">{error}</p>}
      {error && !blank && <p role="alert" className="mt-2 flex items-center gap-2 text-sm text-destructive"><CircleAlert aria-hidden="true" className="size-4 shrink-0" />{error}</p>}
    </section>
  );
}
