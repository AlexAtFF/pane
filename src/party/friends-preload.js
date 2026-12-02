'use strict';
// Bridge for the hidden friends-list network page (friends.html): commands in, events out.

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('friendsNet', {
  emit: (event) => ipcRenderer.send('pane:friends-net', event),
  onCommand: (fn) => ipcRenderer.on('pane:friends-cmd', (_e, cmd) => fn(cmd)),
});
