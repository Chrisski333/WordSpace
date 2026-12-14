// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// Main process of WordSpace: creates the window, gives the renderer access to files through a
// small IPC interface (preload.js), exports PDF files and prints with Chromium's print engine,
// and keeps the settings and the list of recent files.
//
// Security: the renderer runs sandboxed with context isolation and without Node. It can only
// read files that the user chose (dialog, command line, recent list, "open with") and write
// files that the user chose in a save dialog or opened before.

'use strict';

const { app, BrowserWindow, Menu, dialog, ipcMain, nativeTheme, shell, session } = require('electron');
const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');

const MAX_FILE_SIZE = 64 * 1024 * 1024;  // same limit as before: 64 MiB
const MAX_RECENT = 10;

app.setName('WordSpace');
if (process.platform === 'win32') app.setAppUserModelId('org.padoffice.WordSpace');

// ---------------------------------------------------------------------------
// Settings (a JSON file in the user data folder)
// ---------------------------------------------------------------------------

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
let settings = {};

function loadSettings() {
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
    settings = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    settings = {};
  }
  if (!Array.isArray(settings.recent)) settings.recent = [];
  settings.recent = settings.recent.filter((p) => typeof p === 'string').slice(0, MAX_RECENT);
}

function saveSettings() {
  try {
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
    const tmp = settingsFile() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(settings, null, 2));
    fs.renameSync(tmp, settingsFile());
  } catch (err) {
    console.error('Cannot save settings:', err.message);
  }
}

function applyTheme() {
  const theme = settings.theme;
  nativeTheme.themeSource = theme === 'light' || theme === 'dark' ? theme : 'system';
}

// ---------------------------------------------------------------------------
// Files the renderer may access
// ---------------------------------------------------------------------------

// Paths that the user chose. Reading or writing anything else is refused.
const allowedRead = new Set();
const allowedWrite = new Set();

function allowRead(p) {
  const full = path.resolve(p);
  allowedRead.add(full);
  return full;
}

function allowWrite(p) {
  const full = path.resolve(p);
  allowedWrite.add(full);
  allowedRead.add(full);
  return full;
}

function addRecent(p) {
  settings.recent = [p, ...settings.recent.filter((r) => r !== p)].slice(0, MAX_RECENT);
  saveSettings();
  if (process.platform !== 'linux') app.addRecentDocument(p);
}

async function readAllowed(p) {
  const full = path.resolve(p);
  if (!allowedRead.has(full) && !settings.recent.includes(full)) {
    throw new Error('Access denied');
  }
  const stat = await fsp.stat(full);
  if (!stat.isFile()) throw new Error('Not a file');
  if (stat.size > MAX_FILE_SIZE) throw new Error('TOO_LARGE');
  const data = await fsp.readFile(full);
  allowWrite(full);  // the user opened it, so "Save" may write it back
  addRecent(full);
  return { path: full, name: path.basename(full), data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) };
}

// Writes atomically: to a temporary file next to the target, then renames it.
async function writeAtomic(full, bytes) {
  const tmp = path.join(path.dirname(full), `.${path.basename(full)}.${process.pid}.tmp`);
  await fsp.writeFile(tmp, bytes);
  try {
    await fsp.rename(tmp, full);
  } catch (err) {
    await fsp.rm(tmp, { force: true });
    throw err;
  }
}

function toBuffer(data) {
  if (typeof data === 'string') return Buffer.from(data, 'utf8');
  if (data instanceof Uint8Array) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  throw new Error('Invalid data');
}

// ---------------------------------------------------------------------------
// Window
// ---------------------------------------------------------------------------

let mainWindow = null;
let pendingPaths = [];  // files to open once the renderer is ready
let rendererReady = false;
let closeConfirmed = false;

function filesFromArgv(argv) {
  const args = argv.slice(1);
  return args.filter((a) => {
    if (a.startsWith('-')) return false;
    try {
      return fs.statSync(a).isFile();  // the program folder (development) is not a document
    } catch {
      return false;
    }
  });
}

function openPaths(paths) {
  for (const p of paths) allowRead(p);
  if (rendererReady && mainWindow) {
    for (const p of paths) mainWindow.webContents.send('open-path', path.resolve(p));
  } else {
    pendingPaths.push(...paths.map((p) => path.resolve(p)));
  }
}

function createWindow() {
  const bounds = settings.window || {};
  mainWindow = new BrowserWindow({
    width: Number.isInteger(bounds.width) ? bounds.width : 1280,
    height: Number.isInteger(bounds.height) ? bounds.height : 860,
    x: Number.isInteger(bounds.x) ? bounds.x : undefined,
    y: Number.isInteger(bounds.y) ? bounds.y : undefined,
    minWidth: 640,
    minHeight: 480,
    title: 'WordSpace',
    icon: path.join(__dirname, '..', '..', 'build', 'icon.png'),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1f1f1f' : '#f3f3f3',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });
  if (bounds.maximized) mainWindow.maximize();
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  // Links in the document open in the browser, never inside WordSpace.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault());

  mainWindow.webContents.on('context-menu', (_event, params) => showContextMenu(params));

  mainWindow.on('close', (event) => {
    const b = mainWindow.getNormalBounds();
    settings.window = { x: b.x, y: b.y, width: b.width, height: b.height, maximized: mainWindow.isMaximized() };
    saveSettings();
    if (!closeConfirmed && rendererReady) {
      event.preventDefault();
      mainWindow.webContents.send('close-requested');
    }
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
    rendererReady = false;
  });
}

function openExternal(url) {
  try {
    const u = new URL(url);
    if (['http:', 'https:', 'mailto:'].includes(u.protocol)) shell.openExternal(u.toString());
  } catch {
    // not a URL: ignore
  }
}

// Labels of the context menu, in the language of the interface (sent by the renderer).
let menuLabels = {
  cut: 'Cut', copy: 'Copy', paste: 'Paste', selectAll: 'Select all',
  addToDictionary: 'Add to dictionary', noSuggestions: 'No suggestions',
};

function showContextMenu(params) {
  const template = [];
  if (params.misspelledWord) {
    const suggestions = params.dictionarySuggestions.slice(0, 6);
    for (const s of suggestions) {
      template.push({ label: s, click: () => mainWindow.webContents.replaceMisspelling(s) });
    }
    if (!suggestions.length) template.push({ label: menuLabels.noSuggestions, enabled: false });
    template.push({
      label: menuLabels.addToDictionary,
      click: () => mainWindow.webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord),
    });
    template.push({ type: 'separator' });
  }
  if (params.isEditable || params.selectionText) {
    template.push(
      { label: menuLabels.cut, role: 'cut', enabled: params.isEditable && params.editFlags.canCut },
      { label: menuLabels.copy, role: 'copy', enabled: params.editFlags.canCopy },
      { label: menuLabels.paste, role: 'paste', enabled: params.isEditable && params.editFlags.canPaste },
      { type: 'separator' },
      { label: menuLabels.selectAll, role: 'selectAll' },
    );
  }
  // The renderer adds its own entries (tables, lists, comments) through 'context-extra'.
  if (contextExtra.length) {
    template.push({ type: 'separator' });
    for (const item of contextExtra) {
      template.push({
        label: item.label,
        enabled: item.enabled !== false,
        click: () => mainWindow.webContents.send('context-command', item.id),
      });
    }
  }
  if (template.length) Menu.buildFromTemplate(template).popup({ window: mainWindow });
}

let contextExtra = [];

// macOS needs an application menu for the usual shortcuts (copy, paste, quit). Windows and Linux
// use the ribbon only.
function buildAppMenu() {
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null);
    return;
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu' },
    {
      role: 'editMenu',
      submenu: [
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
      ],
    },
    { role: 'windowMenu' },
  ]));
}

// ---------------------------------------------------------------------------
// PDF export and printing with Chromium
// ---------------------------------------------------------------------------

// Loads a complete HTML document (made by the renderer, without scripts) into a hidden window.
async function loadPrintWindow(html) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'wordspace-'));
  const file = path.join(dir, 'print.html');
  await fsp.writeFile(file, html, 'utf8');
  const win = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, javascript: false, nodeIntegration: false },
  });
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  await win.loadFile(file);  // resolves after 'load', so the data-URI pictures are decoded
  const cleanup = () => {
    if (!win.isDestroyed()) win.destroy();
    fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  };
  return { win, cleanup };
}

function pdfOptions(options) {
  const o = options || {};
  return {
    printBackground: true,
    preferCSSPageSize: true,
    generateTaggedPDF: true,
    generateDocumentOutline: true,
    displayHeaderFooter: false,  // the pages carry their own headers and footers (print.js)
    pageRanges: typeof o.pageRanges === 'string' ? o.pageRanges : '',
  };
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------

function registerIpc() {
  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    platform: process.platform,
    locale: app.getLocale(),
    systemLocale: app.getSystemLocale ? app.getSystemLocale() : app.getLocale(),
    userName: (() => {
      try {
        return os.userInfo().username;
      } catch {
        return '';
      }
    })(),
  }));

  ipcMain.handle('app:ready', () => {
    rendererReady = true;
    const paths = pendingPaths;
    pendingPaths = [];
    return paths;
  });

  ipcMain.handle('settings:get', () => settings);
  ipcMain.handle('settings:set', (_e, patch) => {
    if (!patch || typeof patch !== 'object') return settings;
    for (const [key, value] of Object.entries(patch)) {
      if (key === 'recent' || key === 'window') continue;
      settings[key] = value;
    }
    saveSettings();
    applyTheme();
    if (Array.isArray(settings.spellLanguages)) {
      try {
        session.defaultSession.setSpellCheckerLanguages(settings.spellLanguages);
      } catch {
        // a language without dictionary: keep the previous ones
      }
    }
    return settings;
  });

  ipcMain.handle('recent:list', () => settings.recent);
  ipcMain.handle('recent:clear', () => {
    settings.recent = [];
    saveSettings();
    return [];
  });

  ipcMain.handle('file:open-dialog', async (_e, filters) => {
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile'],
      filters: Array.isArray(filters) ? filters : undefined,
    });
    if (result.canceled || !result.filePaths.length) return null;
    allowRead(result.filePaths[0]);
    return readAllowed(result.filePaths[0]);
  });

  // Picks a file for inserting (pictures, media, sources); the content is returned, not the path.
  ipcMain.handle('file:pick', async (_e, filters) => {
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile'],
      filters: Array.isArray(filters) ? filters : undefined,
    });
    if (result.canceled || !result.filePaths.length) return null;
    const full = result.filePaths[0];
    const stat = await fsp.stat(full);
    if (stat.size > MAX_FILE_SIZE) throw new Error('TOO_LARGE');
    const data = await fsp.readFile(full);
    return { name: path.basename(full), data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) };
  });

  ipcMain.handle('file:read', (_e, p) => readAllowed(String(p)));

  ipcMain.handle('file:save-dialog', async (_e, defaultPath, filters) => {
    const result = await dialog.showSaveDialog(mainWindow, {
      defaultPath: typeof defaultPath === 'string' ? defaultPath : undefined,
      filters: Array.isArray(filters) ? filters : undefined,
    });
    if (result.canceled || !result.filePath) return null;
    return allowWrite(result.filePath);
  });

  ipcMain.handle('file:write', async (_e, p, data, remember) => {
    const full = path.resolve(String(p));
    if (!allowedWrite.has(full)) throw new Error('Access denied');
    const bytes = toBuffer(data);
    if (bytes.length > 4 * MAX_FILE_SIZE) throw new Error('TOO_LARGE');
    await writeAtomic(full, bytes);
    if (remember !== false) addRecent(full);
    return true;
  });

  ipcMain.handle('pdf:export', async (_e, html, target, options) => {
    const full = path.resolve(String(target));
    if (!allowedWrite.has(full)) throw new Error('Access denied');
    const { win, cleanup } = await loadPrintWindow(String(html));
    try {
      const pdf = await win.webContents.printToPDF(pdfOptions(options));
      await writeAtomic(full, pdf);
    } finally {
      cleanup();
    }
    return true;
  });

  ipcMain.handle('pdf:render', async (_e, html, options) => {
    const { win, cleanup } = await loadPrintWindow(String(html));
    try {
      const pdf = await win.webContents.printToPDF(pdfOptions(options));
      return new Uint8Array(pdf.buffer, pdf.byteOffset, pdf.byteLength);
    } finally {
      cleanup();
    }
  });

  ipcMain.handle('print', async (_e, html, options) => {
    const { win, cleanup } = await loadPrintWindow(String(html));
    const o = options || {};
    return new Promise((resolve) => {
      win.webContents.print({ silent: false, printBackground: true, pageSize: o.pageSize || undefined }, (success, reason) => {
        cleanup();
        resolve({ success, reason });
      });
    });
  });

  ipcMain.handle('open-external', (_e, url) => openExternal(String(url)));

  ipcMain.handle('menu-labels', (_e, labels) => {
    if (labels && typeof labels === 'object') menuLabels = { ...menuLabels, ...labels };
  });
  ipcMain.handle('context-extra', (_e, items) => {
    contextExtra = Array.isArray(items) ? items.slice(0, 20) : [];
  });

  ipcMain.handle('spell:languages', () => session.defaultSession.availableSpellCheckerLanguages || []);

  ipcMain.handle('window:title', (_e, title, modified) => {
    if (!mainWindow) return;
    mainWindow.setTitle(String(title));
    mainWindow.setDocumentEdited(!!modified);
  });

  ipcMain.handle('window:close-confirmed', () => {
    closeConfirmed = true;
    if (mainWindow) mainWindow.close();
  });

  ipcMain.handle('confirm', async (_e, opts) => {
    const o = opts || {};
    const result = await dialog.showMessageBox(mainWindow, {
      type: o.type || 'question',
      message: String(o.message || ''),
      detail: o.detail ? String(o.detail) : undefined,
      buttons: Array.isArray(o.buttons) ? o.buttons.map(String) : ['OK'],
      defaultId: Number.isInteger(o.defaultId) ? o.defaultId : 0,
      cancelId: Number.isInteger(o.cancelId) ? o.cancelId : undefined,
      noLink: true,
    });
    return result.response;
  });
}

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    openPaths(filesFromArgv(argv));
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  // macOS: files dropped on the Dock icon or opened from Finder.
  app.on('open-file', (event, p) => {
    event.preventDefault();
    openPaths([p]);
  });

  app.whenReady().then(() => {
    loadSettings();
    applyTheme();
    registerIpc();
    buildAppMenu();
    if (Array.isArray(settings.spellLanguages) && settings.spellLanguages.length) {
      try {
        session.defaultSession.setSpellCheckerLanguages(settings.spellLanguages);
      } catch {
        // ignore unknown languages
      }
    }
    // Nothing from the network: the program works offline and loads no remote content.
    session.defaultSession.setPermissionCheckHandler((_wc, permission) => ['local-fonts', 'clipboard-sanitized-write', 'media'].includes(permission));
    session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
      callback(['media', 'clipboard-sanitized-write', 'local-fonts'].includes(permission));
    });
    pendingPaths.push(...filesFromArgv(process.argv).map((p) => allowRead(p)));
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
