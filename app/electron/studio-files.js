import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { Readable } from 'node:stream';

const MEDIA_EXTENSIONS = new Set(['.mp4', '.mov', '.mp3', '.wav', '.m4a', '.aac']);
const MAX_BYTES = 500 * 1024 * 1024;
const MAX_RECORDING_BYTES = 20 * 1024 * 1024;
const UPLOAD_ATTEMPTS = 3;
const STALL_TIMEOUT_MS = 60_000;
const DOWNLOAD_START_MS = 30_000;

function secureUrl(value) {
  try {
    const url = new URL(String(value || ''));
    return url.protocol === 'https:' && !url.username && !url.password ? url : null;
  } catch { return null; }
}

function putFile(url, openFile, size, headers, onProgress, request) {
  return new Promise((resolve, reject) => {
    const outgoing = request(url, { method: 'PUT', headers: { ...headers, 'Content-Length': size } }, (response) => {
      response.resume();
      response.on('end', () => resolve({ status: response.statusCode, etag: response.headers.etag }));
      response.on('error', reject);
    });
    const file = openFile();
    let sent = 0, shown = -1;
    file.on('data', (chunk) => {
      sent += chunk.length;
      const percent = Math.floor((sent / size) * 100);
      if (percent !== shown) { shown = percent; onProgress(percent); }
    });
    file.on('error', (error) => outgoing.destroy(error));
    outgoing.on('error', (error) => { file.destroy(); reject(error); });
    outgoing.setTimeout(STALL_TIMEOUT_MS, () => outgoing.destroy(new Error('Upload stalled')));
    file.pipe(outgoing);
  });
}

/** Streams a chosen media file from disk, so a long video never has to fit in memory. */
export async function uploadStudioFile({ filePath, bytes, url, headers = {} }, { onProgress = () => {}, request = https.request } = {}) {
  const target = secureUrl(url);
  if (!target) return { success: false, error: 'The upload could not be started. Please try again.' };
  let size, openFile;
  if (bytes instanceof ArrayBuffer) {
    size = bytes.byteLength;
    if (!size || size > MAX_RECORDING_BYTES) return { success: false, error: 'This recording could not be used. Record it again.' };
    openFile = () => Readable.from([Buffer.from(bytes)]);
  } else {
    if (typeof filePath !== 'string' || !path.isAbsolute(filePath) || !MEDIA_EXTENSIONS.has(path.extname(filePath).toLowerCase())) {
      return { success: false, error: 'Choose an MP4 or MOV video, or an MP3, WAV or M4A audio file.' };
    }
    const info = await fs.promises.stat(filePath).catch(() => null);
    if (!info?.isFile() || !info.size) return { success: false, error: 'The file could not be read. Choose it again.' };
    if (info.size > MAX_BYTES) return { success: false, error: 'The file must be 500 MB or smaller.' };
    size = info.size;
    openFile = () => fs.createReadStream(filePath);
  }
  const safeHeaders = Object.fromEntries(Object.entries(headers || {})
    .filter(([name, value]) => typeof value === 'string' && !/^(host|content-length|connection|transfer-encoding)$/i.test(name)));
  for (let attempt = 1; attempt <= UPLOAD_ATTEMPTS; attempt += 1) {
    try {
      const { status, etag } = await putFile(target, openFile, size, safeHeaders, onProgress, request);
      if (status >= 200 && status < 300 && etag) return { success: true, etag };
      if (status < 500) break;
    } catch (error) { console.warn('Studio upload attempt failed:', error.code || error.message); }
  }
  return { success: false, error: 'The upload did not finish. Check your internet connection and try again.' };
}

export function saveStudioVideo(window, { url, name }, downloadsPath) {
  const target = secureUrl(url);
  if (!target) return Promise.resolve({ success: false, error: 'This video link is not valid.' });
  const fileName = `${String(name || 'Morphly video').replace(/[^\w -]/g, '').trim().slice(0, 60) || 'Morphly video'}.mp4`;
  const { session } = window.webContents;
  return new Promise((resolve) => {
    let timer;
    const onDownload = (_event, item) => {
      if (item.getURLChain()[0] !== target.href) return;
      clearTimeout(timer);
      session.removeListener('will-download', onDownload);
      item.setSaveDialogOptions({ title: 'Save video', defaultPath: path.join(downloadsPath, fileName), filters: [{ name: 'MP4 video', extensions: ['mp4'] }] });
      item.once('done', (_doneEvent, state) => resolve(state === 'completed' ? { success: true }
        : state === 'cancelled' ? { success: false, cancelled: true } : { success: false, error: 'The video could not be saved. Please try again.' }));
    };
    timer = setTimeout(() => {
      session.removeListener('will-download', onDownload);
      resolve({ success: false, error: 'The download did not start. Please try again.' });
    }, DOWNLOAD_START_MS);
    session.on('will-download', onDownload);
    window.webContents.downloadURL(target.href);
  });
}

export function registerStudioHandlers({ ipcMain, getMainWindow, downloadsPath }) {
  const requireMain = (event) => {
    const window = getMainWindow();
    if (!window || window.isDestroyed() || event.sender.id !== window.webContents.id || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('Offline video tools are available only from the main Morphly window.');
    }
    return window;
  };
  ipcMain.handle('studio:upload', async (event, upload) => {
    requireMain(event);
    return uploadStudioFile(upload || {}, {
      onProgress: (percent) => { if (!event.sender.isDestroyed()) event.sender.send('studio:upload-progress', percent); },
    });
  });
  ipcMain.handle('studio:save-video', async (event, request) => saveStudioVideo(requireMain(event), request || {}, downloadsPath));
}
