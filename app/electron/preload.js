const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('electron', {
  invoke: (channel, ...args) => {
    const validChannels = [
      'virtual-camera:start',
      'virtual-camera:stop',
      'virtual-camera:status',
      'virtual-camera:repair',
      'camera:validate-selection',
      'get-update-state',
      'check-for-updates',
      'download-update',
      'install-update',
      'open-release-page',
      'window:get-full-screen',
      'window:toggle-full-screen',
      'clipboard:write-text',
      'virtual-microphone:open-setup',
      'virtual-microphone:install',
      'virtual-microphone:detect',
      'developer-tools:set-enabled',
      'developer-tools:get-state',
      'payment:open-flutterwave-checkout',
      'studio:save-video'
    ];
    if (validChannels.includes(channel)) {
      return ipcRenderer.invoke(channel, ...args);
    }
    return Promise.reject(new Error(`Invalid channel: `));
  },
  on: (channel, listener) => {
    const validChannels = [
      'desktop-updater:state',
      'virtual-camera:receiver-state',
      'window:full-screen-changed',
      'developer-tools:state',
      'studio:upload-progress'
    ];
    if (!validChannels.includes(channel) || typeof listener !== 'function') {
      return () => {};
    }

    const wrappedListener = (_event, ...args) => listener(...args);
    ipcRenderer.on(channel, wrappedListener);

    return () => {
      ipcRenderer.removeListener(channel, wrappedListener);
    };
  },
  isElectron: true,
  platform: process.platform,
  // Only a file the person picked has a path here; the page never supplies one.
  // A microphone recording has no path, so its bytes are sent instead.
  uploadStudioFile: async (file, { url, headers }) => {
    const filePath = webUtils.getPathForFile(file);
    return ipcRenderer.invoke('studio:upload', { url, headers, ...(filePath ? { filePath } : { bytes: await file.arrayBuffer() }) });
  },
  sendVirtualCameraFrame: (frame) => {
    ipcRenderer.send('virtual-camera:push-frame', frame);
  }
});

