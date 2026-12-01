const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('vm', {
    getSettings: () => ipcRenderer.invoke('settings:get'),
    saveSettings: (s) => ipcRenderer.invoke('settings:save', s),
    loadLibrary: () => ipcRenderer.invoke('library:load'),
    listening: (paths) => ipcRenderer.invoke('music:listening', paths),
    recordPlay: (p) => ipcRenderer.invoke('music:record-play', p),
    recordSkip: (p) => ipcRenderer.invoke('music:record-skip', p),
    songInfo: (p) => ipcRenderer.invoke('music:info', p),
    showInFolder: (p) => ipcRenderer.invoke('shell:show', p),
    pickImage: () => ipcRenderer.invoke('dialog:image'),
    addHistory: (event) => ipcRenderer.invoke('history:add', event),
    playerState: (state) => ipcRenderer.send('player:state', state),
    onPlayerCommand: (fn) => ipcRenderer.on('player:command', (_e, cmd) => fn(cmd)),
});
