/** Live speed readings for the Pro S3 test: shows which side of the stream is slow. */
export interface StreamHealth {
  sendFps?: number;
  sendSize?: string;
  sendKbps?: number;
  sendLimit?: string;
  receiveFps?: number;
  averageReceiveFps?: number;
  lossPercent?: number;
  freezes?: number;
  bufferMs?: number;
  pingMs?: number;
}

type RawStats = Record<string, unknown>;
type StatsEntry = { uid?: unknown; track?: unknown; stats?: RawStats };
const CAMERA_TRACK = 1;

const numeric = (stats: RawStats | undefined, key: string) => {
  const value = stats?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
};

/** Counters only grow, so a rate needs two readings. A reset counter gives no rate. */
function change(current: RawStats, previous: RawStats | undefined, key: string) {
  const now = numeric(current, key);
  const before = numeric(previous, key);
  return now === undefined || before === undefined || now < before ? undefined : now - before;
}

const cameraStats = (entries: unknown, uid?: string) => (Array.isArray(entries) ? entries as StatsEntry[] : [])
  .find(entry => entry?.track === CAMERA_TRACK && entry.stats && (uid === undefined || String(entry.uid) === uid))?.stats;

export function createStreamHealthMonitor(rendererUid: string, onUpdate: (health: StreamHealth) => void, now = () => Date.now()) {
  let health: StreamHealth = {};
  let sent: { at: number; stats: RawStats } | undefined;
  let received: { at: number; stats: RawStats } | undefined;
  let first: { at: number; frames: number } | undefined;
  const publish = (next: StreamHealth) => { health = { ...health, ...next }; onUpdate(health); };
  const perSecond = (amount: number | undefined, elapsedMs: number) => amount === undefined || elapsedMs <= 0
    ? undefined : Math.round(amount * 1000 / elapsedMs);
  return {
    local(entries: unknown) {
      const stats = cameraStats(entries);
      if (!stats) return;
      const at = now();
      const elapsed = sent ? at - sent.at : 0;
      const width = numeric(stats, 'frameWidth');
      const height = numeric(stats, 'frameHeight');
      const bytes = change(stats, sent?.stats, 'bytesSent');
      const limit = stats.qualityLimitationReason;
      publish({
        sendFps: perSecond(change(stats, sent?.stats, 'framesEncoded'), elapsed) ?? numeric(stats, 'framesPerSecond'),
        sendSize: width && height ? `${width}×${height}` : undefined,
        sendKbps: perSecond(bytes === undefined ? undefined : bytes * 8 / 1000, elapsed),
        sendLimit: limit === 'bandwidth' || limit === 'cpu' ? limit : undefined,
      });
      sent = { at, stats: { ...stats } };
    },
    remote(entries: unknown) {
      const stats = cameraStats(entries, rendererUid);
      if (!stats) return;
      const at = now();
      const elapsed = received ? at - received.at : 0;
      const frames = numeric(stats, 'framesDecoded');
      if (!first && frames !== undefined) first = { at, frames };
      const lost = change(stats, received?.stats, 'packetsLost');
      const arrived = change(stats, received?.stats, 'packetsReceived');
      const delay = change(stats, received?.stats, 'jitterBufferDelay');
      const emitted = change(stats, received?.stats, 'jitterBufferEmittedCount');
      publish({
        receiveFps: perSecond(change(stats, received?.stats, 'framesDecoded'), elapsed) ?? numeric(stats, 'framesPerSecond'),
        averageReceiveFps: first && frames !== undefined && frames >= first.frames
          ? perSecond(frames - first.frames, at - first.at) : undefined,
        lossPercent: lost === undefined || arrived === undefined || lost + arrived === 0
          ? undefined : Math.round(lost * 1000 / (lost + arrived)) / 10,
        freezes: numeric(stats, 'freezeCount'),
        bufferMs: delay === undefined || !emitted ? undefined : Math.round(delay * 1000 / emitted),
      });
      received = { at, stats: { ...stats } };
    },
    connection(candidate: unknown) {
      const seconds = numeric(candidate as RawStats | undefined, 'currentRoundTripTime');
      if (seconds !== undefined) publish({ pingMs: Math.round(seconds * 1000) });
    },
  };
}

export function describeStreamHealth(health: StreamHealth | null): string[] {
  if (!health) return [];
  const line = (parts: Array<string | false | undefined>) => parts.filter(Boolean).join(' · ');
  return [
    line([health.sendFps !== undefined && `Sending ${health.sendFps} fps`, health.sendSize,
      health.sendKbps !== undefined && `${health.sendKbps} kbps`,
      health.sendLimit && `limited by ${health.sendLimit === 'cpu' ? 'this computer' : 'upload speed'}`]),
    line([health.receiveFps !== undefined && `Receiving ${health.receiveFps} fps`,
      health.averageReceiveFps !== undefined && `average ${health.averageReceiveFps}`,
      health.freezes !== undefined && `${health.freezes} freezes`,
      health.lossPercent !== undefined && `${health.lossPercent}% lost`]),
    line([health.pingMs !== undefined && `Ping ${health.pingMs} ms`,
      health.bufferMs !== undefined && `buffer ${health.bufferMs} ms`]),
  ].filter(Boolean);
}
