'use strict';
// Bridge for the hidden watch-party network page (net.html): commands in, events out.

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('partyNet', {
  emit: (event) => ipcRenderer.send('pane:party-net', event),
  onCommand: (fn) => ipcRenderer.on('pane:party-cmd', (_e, cmd) => fn(cmd)),
});
