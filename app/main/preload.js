// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// The bridge between the sandboxed renderer and the main process. Only these functions are
// available to the page (window.ws); there is no general access to Node or to the file system.

'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function on(channel, callback) {
  const listener = (_event, ...args) => callback(...args);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('ws', {
  info: () => ipcRenderer.invoke('app:info'),
  ready: () => ipcRenderer.invoke('app:ready'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  recent: () => ipcRenderer.invoke('recent:list'),
  clearRecent: () => ipcRenderer.invoke('recent:clear'),
  openDialog: (filters) => ipcRenderer.invoke('file:open-dialog', filters),
  pickFile: (filters) => ipcRenderer.invoke('file:pick', filters),
  readFile: (path) => ipcRenderer.invoke('file:read', path),
  saveDialog: (defaultPath, filters) => ipcRenderer.invoke('file:save-dialog', defaultPath, filters),
  writeFile: (path, data, remember) => ipcRenderer.invoke('file:write', path, data, remember),
  exportPdf: (html, path, options) => ipcRenderer.invoke('pdf:export', html, path, options),
  renderPdf: (html, options) => ipcRenderer.invoke('pdf:render', html, options),
  print: (html, options) => ipcRenderer.invoke('print', html, options),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  setMenuLabels: (labels) => ipcRenderer.invoke('menu-labels', labels),
  setContextExtra: (items) => ipcRenderer.invoke('context-extra', items),
  spellLanguages: () => ipcRenderer.invoke('spell:languages'),
  setTitle: (title, modified) => ipcRenderer.invoke('window:title', title, modified),
  confirmClose: () => ipcRenderer.invoke('window:close-confirmed'),
  messageBox: (options) => ipcRenderer.invoke('confirm', options),
  onOpenPath: (callback) => on('open-path', callback),
  onCloseRequested: (callback) => on('close-requested', callback),
  onContextCommand: (callback) => on('context-command', callback),
});
