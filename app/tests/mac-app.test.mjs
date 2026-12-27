import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { createPackage } = require('@electron/asar');
const afterPack = require('../build/afterPack.cjs');
const pkg = require('../package.json');
const read = file => readFile(new URL(`../${file}`, import.meta.url), 'utf8');

test('the Mac package skips the Windows camera drivers and allows framework links', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'morphly-mac-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const resources = path.join(root, 'out', 'Morphly Desktop.app', 'Contents', 'Resources');
  await mkdir(path.join(root, 'source'), { recursive: true });
  await mkdir(resources, { recursive: true });
  await writeFile(path.join(root, 'source', 'main.js'), 'fixture');
  await createPackage(path.join(root, 'source'), path.join(resources, 'app.asar'));
  await symlink(resources, path.join(root, 'out', 'Current'), 'junction');
  const context = { electronPlatformName: 'darwin', appOutDir: path.join(root, 'out'), packager: { appInfo: { productFilename: 'Morphly Desktop' } } };
  await afterPack(context);
  await writeFile(path.join(resources, '.env.production'), 'secret');
  await assert.rejects(afterPack(context), /Unexpected file/);
});

test('the Mac build asks for the camera and microphone and keeps its own file name', async () => {
  const { mac, win, nsis } = pkg.build;
  assert.match(mac.extendInfo.NSCameraUsageDescription, /camera/);
  assert.match(mac.extendInfo.NSMicrophoneUsageDescription, /microphone/);
  assert.equal(mac.hardenedRuntime, true);
  assert.equal(mac.artifactName, 'Morphly-${version}-mac-${arch}.${ext}');
  const entitlements = await read(mac.entitlements);
  for (const name of ['device.camera', 'device.audio-input', 'cs.allow-jit']) assert.match(entitlements, new RegExp(`com\\.apple\\.security\\.${name}`));
  assert.deepEqual(win.target, ['nsis']);
  assert.equal(nsis.artifactName, 'Morphly-Setup-${version}.${ext}');
});

test('a Mac is never offered the Windows installer', async () => {
  const updater = await read('electron/updater.js');
  const source = updater.match(/export (function isUpdateForPlatform[\s\S]*?\n})/)[1];
  const isUpdateForPlatform = new Function(`return ${source}`)();
  const windows = { assetName: 'Morphly-Setup-2.6.0.exe', downloadUrl: 'https://github.com/a/b/releases/download/v2.6.0/Morphly-Setup-2.6.0.exe' };
  const mac = { assetName: 'Morphly-2.6.0-mac-arm64.dmg', downloadUrl: 'https://github.com/a/b/releases/download/v2.6.0/Morphly-2.6.0-mac-arm64.dmg' };
  assert.equal(isUpdateForPlatform(windows, 'win32'), true);
  assert.equal(isUpdateForPlatform(windows, 'darwin'), false);
  assert.equal(isUpdateForPlatform({ ...windows, assetName: null }, 'darwin'), false);
  assert.equal(isUpdateForPlatform(mac, 'darwin'), true);
  assert.equal(updater.match(/isUpdateForPlatform\(manifest, platform\)/g).length, 3);
});

test('VB-CABLE is recognised by its Windows and Mac names', async () => {
  const source = (await read('src/lib/voice-changer.ts')).match(/const MAC_VIRTUAL_MICROPHONE[\s\S]*?(?=export async function listAudioDevices)/)[0];
  const { isVirtualMicrophonePlaybackDevice, isVirtualMicrophoneRecordingDevice } = new Function(
    `${stripTypeScriptTypes(source).replaceAll('export ', '')}; return { isVirtualMicrophonePlaybackDevice, isVirtualMicrophoneRecordingDevice };`)();
  for (const name of ['VB-Cable', 'VB-Cable (Virtual)', 'Default - VB-Cable']) {
    assert.ok(isVirtualMicrophonePlaybackDevice(name) && isVirtualMicrophoneRecordingDevice(name), name);
  }
  assert.ok(isVirtualMicrophonePlaybackDevice('CABLE Input (VB-Audio Virtual Cable)'));
  assert.ok(!isVirtualMicrophoneRecordingDevice('CABLE Input (VB-Audio Virtual Cable)'));
  for (const name of ['MacBook Pro Microphone', 'MacBook Pro Speakers', 'USB-C Cable Audio']) assert.ok(!isVirtualMicrophonePlaybackDevice(name) && !isVirtualMicrophoneRecordingDevice(name), name);
});

test('the Mac app has copy and paste, no camera error and a call window', async () => {
  const main = await read('electron/main.js');
  assert.match(main, /darwin'\s*\? Menu\.buildFromTemplate\(\[\{ role: 'appMenu' \}, \{ role: 'editMenu' \}/);
  assert.match(main, /'virtual-camera:start', async \(\) => \{\s*if \(process\.platform !== 'win32'\) \{\s*return \{ success: false, unsupported: true/);
  const dashboard = await read('src/pages/Dashboard.tsx');
  assert.match(dashboard, /virtualCameraStartResult\?\.unsupported/);
  assert.match(dashboard, /isMacDesktop\(\) && <CallWindowButton/);
});
