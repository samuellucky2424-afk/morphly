import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createStreamHealthMonitor, describeStreamHealth } from '../src/lib/stream-health.ts';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');

test('health readings turn library counters into rates for the camera and the renderer only', () => {
  let at = 0; let latest;
  const monitor = createStreamHealthMonitor('renderer', value => { latest = value; }, () => at);
  const local = (framesEncoded, bytesSent) => [{ track: 1, stats: { framesEncoded, bytesSent, frameWidth: 1280, frameHeight: 720, qualityLimitationReason: 'bandwidth' } }];
  const remote = (framesDecoded, packetsReceived, packetsLost) => [
    { uid: 'other', track: 1, stats: { framesDecoded: 9999 } },
    { uid: 'renderer', track: 1, stats: { framesDecoded, packetsReceived, packetsLost, freezeCount: 3, jitterBufferDelay: framesDecoded * 0.2, jitterBufferEmittedCount: framesDecoded } }];
  monitor.local(local(100, 0)); monitor.remote(remote(10, 100, 0));
  assert.equal(latest.sendFps, undefined, 'one reading is not a rate');
  at = 2000;
  monitor.local(local(124, 250000)); monitor.remote(remote(58, 190, 10)); monitor.connection({ currentRoundTripTime: 0.312 });
  assert.deepEqual(latest, { sendFps: 12, sendSize: '1280×720', sendKbps: 1000, sendLimit: 'bandwidth', receiveFps: 24,
    averageReceiveFps: 24, lossPercent: 10, freezes: 3, bufferMs: 200, pingMs: 312 });
  assert.deepEqual(describeStreamHealth(latest), ['Sending 12 fps · 1280×720 · 1000 kbps · limited by upload speed',
    'Receiving 24 fps · average 24 · 3 freezes · 10% lost', 'Ping 312 ms · buffer 200 ms']);
});

test('a reset counter or missing data never produces a wrong rate', () => {
  let at = 0; let latest = null; let updates = 0;
  const monitor = createStreamHealthMonitor('renderer', value => { latest = value; updates++; }, () => at);
  for (const bad of [undefined, null, [], [{}], [{ track: 2, stats: { framesEncoded: 5 } }]]) { monitor.local(bad); monitor.remote(bad); }
  monitor.connection(undefined);
  assert.equal(updates, 0);
  monitor.remote([{ uid: 'renderer', track: 1, stats: { framesDecoded: 500 } }]); at = 2000;
  monitor.remote([{ uid: 'renderer', track: 1, stats: { framesDecoded: 4 } }]);
  assert.equal(latest.receiveFps, undefined);
  assert.equal(latest.averageReceiveFps, undefined);
  assert.deepEqual(describeStreamHealth(null), []);
});

test('only the S3 test measures and shows stream health', () => {
  assert.match(read('../src/lib/vidu-realtime.ts'), /if \(isS3 && options\.onHealth\)/);
  const dashboard = read('../src/pages/Dashboard.tsx');
  assert.match(dashboard, /\{isViduS3Test && \(isStreaming \|\| isLoading\) && \([\s\S]{0,700}describeStreamHealth\(streamHealth\)/);
});
