import { useEffect, useRef, type RefObject } from 'react';
import { AppWindow } from 'lucide-react';

/**
 * Opens a window that shows only the live video, so OBS can capture it.
 * Used on the Mac, where Morphly has no virtual camera of its own yet.
 */
export function CallWindowButton({ videoRef }: { videoRef: RefObject<HTMLVideoElement | null> }) {
  const callWindow = useRef<Window | null>(null);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => {
    window.clearInterval(timer.current);
    callWindow.current?.close();
  }, []);

  const open = () => {
    if (callWindow.current && !callWindow.current.closed) return callWindow.current.focus();
    // The desktop app recognises this window by its name.
    const popup = window.open('', 'Morphly cam');
    if (!popup) return;
    callWindow.current = popup;
    popup.document.title = 'Morphly cam';
    popup.document.body.style.cssText = 'margin:0;background:black;overflow:hidden';
    const video = popup.document.createElement('video');
    video.autoplay = true;
    video.muted = true;
    video.playsInline = true;
    video.style.cssText = 'display:block;width:100vw;height:100vh;object-fit:contain';
    popup.document.body.replaceChildren(video);

    // The live stream is replaced when a session starts, reconnects or stops.
    const sync = () => {
      if (popup.closed) return window.clearInterval(timer.current);
      const stream = videoRef.current?.srcObject ?? null;
      if (video.srcObject !== stream) video.srcObject = stream;
      if (stream && video.paused) void video.play().catch(() => {});
    };
    window.clearInterval(timer.current);
    timer.current = window.setInterval(sync, 500);
    sync();
  };

  return (
    <button
      type="button"
      onClick={open}
      title="Open a video-only window that OBS can capture for calls"
      className="flex h-10 shrink-0 items-center gap-2 rounded-md border border-border bg-background px-3 text-[11px] font-medium text-foreground transition-colors duration-200 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
    >
      <AppWindow aria-hidden="true" className="size-3.5 text-muted-foreground" />
      Call window
    </button>
  );
}
