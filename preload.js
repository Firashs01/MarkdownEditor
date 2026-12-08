'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

function subscribe(channel, callback) {
  if (typeof callback !== 'function') return () => {};
  const listener = (_event, ...args) => callback(...args);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('markdownStudio', {
  platform: process.platform,

  files: {
    openFile: () => ipcRenderer.invoke('app:open-file'),
    openFolder: () => ipcRenderer.invoke('app:open-folder'),
    openPath: (targetPath) => ipcRenderer.invoke('app:open-path', targetPath),
    save: (payload) => ipcRenderer.invoke('file:save', payload),
    refreshFolder: () => ipcRenderer.invoke('folder:refresh'),
    exportHtml: (payload) => ipcRenderer.invoke('export:html', payload),
    exportPdf: (payload) => ipcRenderer.invoke('export:pdf', payload),
    getPathForFile: (file) => {
      try {
        return webUtils.getPathForFile(file);
      } catch {
        return '';
      }
    },
  },

  shell: {
    openExternal: (url) => ipcRenderer.invoke('shell:open-external', url),
  },

  clipboard: {
    writeText: (text) => ipcRenderer.invoke('clipboard:write', text),
  },

  window: {
    minimize: () => ipcRenderer.invoke('window:minimize'),
    toggleMaximize: () => ipcRenderer.invoke('window:toggle-maximize'),
    close: () => ipcRenderer.invoke('window:close'),
    confirmClose: () => ipcRenderer.invoke('window:confirm-close'),
    isMaximized: () => ipcRenderer.invoke('window:is-maximized'),
    onMaximizedChange: (callback) => subscribe('window:maximized-changed', callback),
    onCloseRequested: (callback) => subscribe('window:close-requested', callback),
  },
});
