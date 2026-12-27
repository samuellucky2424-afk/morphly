import { useEffect, useState } from 'react';
import {
  X,
  Tv,
  FilePlus2,
  MousePointerSquareDashed,
  Scaling,
  PlayCircle,
  AppWindow,
  Video,
  CheckCircle2,
  Lightbulb,
  Zap,
  AlertTriangle,
  MonitorPlay,
} from 'lucide-react';

import { isMacDesktop } from '@/lib/platform';

// On a Mac, OBS supplies the virtual camera.
const MAC_STEPS: Record<number, { title?: string; desc: string }> = {
  1: { desc: 'Begin your Morphly session, then click "Call window" at the bottom of the dashboard.' },
  2: { title: 'Open OBS', desc: 'Launch OBS Studio on your Mac.' },
  3: { desc: 'Add a macOS Screen Capture source and choose Window Capture. Allow screen recording if your Mac asks.' },
  4: { desc: 'Choose the window named "Morphly cam" from the list.' },
  6: { desc: 'Click "Start Virtual Camera" in OBS.' },
  8: { title: 'Pick OBS', desc: 'Select OBS Virtual Camera as the video source.' },
};

interface StreamGuideModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function StreamGuideModal({ isOpen, onClose }: StreamGuideModalProps) {
  const [dontShowAgain, setDontShowAgain] = useState(false);

  useEffect(() => {
    const saved = localStorage.getItem('hide_obs_guide');
    if (saved === 'true') {
      setDontShowAgain(true);
    }
  }, [isOpen]);

  const handleDontShowChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const checked = e.target.checked;
    setDontShowAgain(checked);
    if (checked) {
      localStorage.setItem('hide_obs_guide', 'true');
    } else {
      localStorage.removeItem('hide_obs_guide');
    }
  };

  if (!isOpen) return null;

  const steps = [
    {
      num: 1,
      title: 'Start Morphly',
      desc: 'Begin your Morphly session, then click "Open Capture Window" only when you want to send the feed out.',
      icon: <CheckCircle2 className="w-4 h-4 text-success" />,
    },
    {
      num: 2,
      title: 'Open SplitCam or OBS',
      desc: 'Launch SplitCam or OBS Studio on your computer.',
      icon: <MonitorPlay className="w-4 h-4 text-primary" />,
    },
    {
      num: 3,
      title: 'Add Window Capture',
      desc: 'Create a Window Capture source instead of choosing Morphly as a webcam device.',
      icon: <FilePlus2 className="w-4 h-4 text-success" />,
    },
    {
      num: 4,
      title: 'Select Morphly Cam',
      desc: 'Choose the Morphly capture window from the list of open windows.',
      icon: <MousePointerSquareDashed className="w-4 h-4 text-primary" />,
    },
    {
      num: 5,
      title: 'Fit the Frame',
      desc: 'Resize or crop the capture so only the Morphly video fills the frame.',
      icon: <Scaling className="w-4 h-4 text-primary" />,
    },
    {
      num: 6,
      title: 'Start Virtual Camera',
      desc: 'If another app needs a webcam device, start SplitCam Camera or OBS Virtual Camera.',
      icon: <PlayCircle className="w-4 h-4 text-primary" />,
    },
    {
      num: 7,
      title: 'Open Meeting App',
      desc: 'Open Zoom, WhatsApp, Meet, or any app where you want to use the feed.',
      icon: <AppWindow className="w-4 h-4 text-primary" />,
    },
    {
      num: 8,
      title: 'Pick SplitCam or OBS',
      desc: 'Select SplitCam Camera or OBS Virtual Camera as the final video source.',
      icon: <Video className="w-4 h-4 text-primary" />,
    },
  ].map(step => (isMacDesktop() ? { ...step, ...MAC_STEPS[step.num] } : step));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm animate-in fade-in duration-200">
      <div className="relative flex max-h-[90vh] w-full max-w-2xl flex-col rounded-2xl border border-border bg-background shadow-2xl animate-in zoom-in-95 duration-200">
        <div className="flex flex-shrink-0 items-center justify-between border-b border-border p-6">
          <div>
            <h2 className="flex items-center gap-2 text-xl font-bold text-foreground">
              <Tv className="h-5 w-5 text-primary" />
              How to Stream Morphly
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {isMacDesktop() ? 'Send Morphly into Zoom, WhatsApp and similar apps through OBS' : 'Send Morphly into SplitCam, OBS, Zoom, WhatsApp, and similar apps'}
            </p>
          </div>
          <button
            onClick={onClose}
            aria-label="Close streaming guide"
            className="rounded-full bg-background p-2 text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="custom-scrollbar flex-1 space-y-8 overflow-y-auto p-6">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {steps.map((step) => (
              <div key={step.num} className="flex items-start gap-4 rounded-xl border border-border bg-background p-4">
                <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-background text-xs font-bold text-foreground shadow-inner">
                  {step.num}
                </div>
                <div>
                  <h3 className="mb-1 flex items-center gap-1.5 text-sm font-semibold text-foreground">
                    {step.title}
                    <span className="opacity-80">{step.icon}</span>
                  </h3>
                  <p className="text-xs text-muted-foreground">{step.desc}</p>
                </div>
              </div>
            ))}
          </div>

          <div className="flex items-start gap-3 rounded-xl border border-primary/25 bg-background p-4">
            <Lightbulb className="mt-0.5 h-5 w-5 flex-shrink-0 text-primary" />
            <div>
              <h4 className="text-sm font-semibold text-primary">Pro Tip</h4>
              <p className="mt-1 text-xs leading-relaxed text-primary">
                {isMacDesktop()
                  ? 'Keep the call window open and do not minimize it. It can sit behind other windows.'
                  : 'In WhatsApp, Zoom, OBS, or another Windows app, open its camera settings and select Morphly Virtual Camera. Keep Morphly streaming while the other app is using the camera.'}
              </p>
            </div>
          </div>

          <div className="space-y-3">
            <div className="flex items-start gap-3 rounded-xl border border-warning/25 bg-warning-soft p-4">
              <Zap className="mt-0.5 h-5 w-5 flex-shrink-0 text-warning" />
              <div>
                <h4 className="text-sm font-semibold text-warning">Billing Notice</h4>
                <ul className="mt-1.5 list-inside list-disc space-y-1 text-xs text-warning">
                  <li>Streaming consumes credits in real-time</li>
                  <li>Charges are calculated per second during active sessions</li>
                  <li>Ensure you have enough credits before starting</li>
                </ul>
              </div>
            </div>

            <div className="flex items-start gap-3 rounded-xl border border-destructive/25 bg-danger-soft p-4">
              <AlertTriangle className="mt-0.5 h-5 w-5 flex-shrink-0 text-destructive" />
              <div>
                <h4 className="text-sm font-semibold text-destructive">Important Policy</h4>
                <ul className="mt-1.5 list-inside list-disc space-y-1 text-xs text-destructive">
                  <li>All payments are final and non-refundable</li>
                  <li>Credits purchased cannot be reversed once used</li>
                  <li>By using Morphly, you agree to this policy</li>
                </ul>
              </div>
            </div>
          </div>
        </div>

        <div className="flex flex-shrink-0 flex-col items-center justify-between gap-4 rounded-b-2xl border-t border-border bg-background p-4 sm:flex-row">
          <label className="group flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={dontShowAgain}
              onChange={handleDontShowChange}
              className="h-4 w-4 cursor-pointer rounded border-border bg-background text-primary transition-all focus:ring-ring focus:ring-offset-0"
            />
            <span className="text-sm text-muted-foreground transition-colors group-hover:text-foreground">Don&apos;t show again</span>
          </label>
          <div className="flex w-full items-center gap-3 sm:w-auto">
            <button
              onClick={onClose}
              className="w-full rounded-xl bg-primary px-6 py-2.5 text-sm font-semibold text-primary-foreground transition-all hover:bg-primary-hover hover:shadow-black/5 sm:w-auto"
            >
              I Understand
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
