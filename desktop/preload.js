const { contextBridge, ipcRenderer } = require('electron');

const deviceId = ipcRenderer.sendSync('device:id');          // names this install to the server (its Apple Music import)

contextBridge.exposeInMainWorld('vm', {
    deviceId: () => deviceId,
    readAppleLibrary: () => ipcRenderer.invoke('apple:read'),
    getSettings: () => ipcRenderer.invoke('settings:get'),
    saveSettings: (s) => ipcRenderer.invoke('settings:save', s),
    loadLibrary: () => ipcRenderer.invoke('library:load'),
    listening: (paths) => ipcRenderer.invoke('music:listening', paths),
    recordPlay: (p) => ipcRenderer.invoke('music:record-play', p),
    recordSkip: (p) => ipcRenderer.invoke('music:record-skip', p),
    songInfo: (p) => ipcRenderer.invoke('music:info', p),
    setPlayback: (p, playback) => ipcRenderer.invoke('music:set-playback', p, playback),
    showInFolder: (p) => ipcRenderer.invoke('shell:show', p),
    pickImage: () => ipcRenderer.invoke('dialog:image'),
    pickImageData: () => ipcRenderer.invoke('dialog:image-data'),
    readImageData: (p) => ipcRenderer.invoke('file:image-data', p),
    addHistory: (event) => ipcRenderer.invoke('history:add', event),
    playerState: (state) => ipcRenderer.send('player:state', state),
    windowMinimize: () => ipcRenderer.send('window:minimize'),
    windowToggleMaximize: () => ipcRenderer.send('window:toggle-maximize'),
    windowClose: () => ipcRenderer.send('window:close'),
    onWindowMaximized: (fn) => ipcRenderer.on('window:maximized', (_e, v) => fn(v)),
    onTopbarHover: (fn) => ipcRenderer.on('topbar:hover', (_e, v) => fn(v)),
    onPlayerCommand: (fn) => ipcRenderer.on('player:command', (_e, cmd) => fn(cmd)),
});
