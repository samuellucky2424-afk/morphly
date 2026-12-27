// Opens a built Mac app and checks that it starts. Usage: node scripts/smoke-mac-app.mjs <path to .app> <screenshot.png>
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const [appPath, screenshot] = process.argv.slice(2);
const binaries = path.join(appPath, 'Contents', 'MacOS');
const port = 9333;
const child = spawn(path.join(binaries, readdirSync(binaries)[0]), [
  `--remote-debugging-port=${port}`, `--user-data-dir=${mkdtempSync(path.join(tmpdir(), 'morphly-smoke-'))}`,
], { stdio: ['ignore', 'inherit', 'inherit'] });
let exited = null;
child.on('exit', (code, signal) => { exited = { code, signal }; });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function until(check, label, attempts = 90) {
  for (let i = 0; i < attempts; i += 1) {
    if (exited) throw new Error(`The app closed on its own: ${JSON.stringify(exited)}`);
    const value = await check().catch(() => null);
    if (value) return value;
    await sleep(500);
  }
  throw new Error(`Timed out: ${label}`);
}

try {
  const page = await until(async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json())
    .find(target => target.type === 'page' && target.url.startsWith('file:')), 'app window');
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let id = 0;
  const waiting = new Map();
  socket.onmessage = ({ data }) => { const message = JSON.parse(data); waiting.get(message.id)?.(message); waiting.delete(message.id); };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const callId = ++id;
    waiting.set(callId, message => (message.error ? reject(new Error(message.error.message)) : resolve(message.result)));
    socket.send(JSON.stringify({ id: callId, method, params }));
  });
  const run = async expression => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  };

  await until(() => run(`document.getElementById('root')?.innerText.trim().length > 40`), 'first screen');
  await sleep(2000);
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(screenshot, Buffer.from(data, 'base64'));
  console.log('::notice::Screen text:', (await run('document.body.innerText')).replace(/\s+/g, ' ').slice(0, 300));

  assert.equal(await run('window.electron.platform'), 'darwin');
  const camera = await run(`window.electron.invoke('virtual-camera:start')`);
  assert.equal(camera.unsupported, true);
  const update = await run(`window.electron.invoke('check-for-updates')`);
  console.log('::notice::Update check:', update.status, update.latestVersion, update.error || '');
  assert.equal(update.updateAvailable, false, 'a Mac must not be offered the Windows installer');
  assert.equal(await run(`(() => { const w = window.open('', 'Morphly cam'); if (!w) return 'blocked'; w.document.title = 'Morphly cam'; w.document.body.textContent = 'ok'; const text = w.document.body.textContent; w.close(); return text; })()`), 'ok');
  assert.equal(exited, null);
  console.log(`::notice::Mac app started correctly on ${process.arch}.`);
  socket.close();
} finally {
  child.kill();
}
process.exit(0);
