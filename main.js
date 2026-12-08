'use strict';

const {
  app,
  BrowserWindow,
  Menu,
  clipboard,
  dialog,
  ipcMain,
  protocol,
  session,
  shell,
} = require('electron');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const RENDERER_ROOT = path.join(__dirname, 'renderer');
const APP_DIR = __dirname;
// Smoke-test artefacts must never be written inside app.asar: it is read-only once packaged.
const ARTIFACTS_DIR = app.isPackaged ? path.join(os.tmpdir(), 'markdown-studio-smoke') : path.join(APP_DIR, 'artifacts');
const APP_URL = 'app://studio/index.html';
const MARKDOWN_EXTENSIONS = new Set(['.md', '.markdown']);
const MAX_FILE_BYTES = 12 * 1024 * 1024;
const MAX_FILES = 1500;
const MAX_FOLDER_DEPTH = 9;
const SKIP_FOLDERS = new Set([
  'node_modules',
  'dist',
  'build',
  'out',
  'coverage',
  '.git',
  '.hg',
  '.svn',
  '.next',
  '.nuxt',
  '.cache',
]);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

const isSmoke = process.argv.includes('--smoke-test');

let mainWindow = null;
let allowWindowClose = false;
let lastDirectory = null;
let currentFolderRoot = null;
let isMaximized = false;

if (isSmoke) {
  // Tests often run in a read-only home directory. Keep every Chromium
  // artefact inside the workspace and avoid a stale singleton lock.
  const smokeProfile = path.join(ARTIFACTS_DIR, '.electron-profile');
  fsSync.mkdirSync(smokeProfile, { recursive: true });
  app.setPath('userData', smokeProfile);
  app.setPath('sessionData', smokeProfile);
  app.commandLine.appendSwitch('disk-cache-dir', path.join(smokeProfile, 'Cache'));
  app.commandLine.appendSwitch('disable-gpu');
  app.disableHardwareAcceleration();
}

const singleInstanceLock = isSmoke ? true : app.requestSingleInstanceLock();
if (!singleInstanceLock) {
  app.quit();
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

app.setName('Markdown Studio');

function getMainWindow() {
  return mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
}

function getAppIcon() {
  return path.join(RENDERER_ROOT, 'assets', 'icon.png');
}

function createWindow() {
  const window = new BrowserWindow({
    width: 1380,
    height: 880,
    minWidth: 880,
    minHeight: 580,
    show: false,
    frame: false,
    title: 'Markdown Studio',
    backgroundColor: '#0f1117',
    icon: getAppIcon(),
    roundedCorners: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: true,
      devTools: process.argv.includes('--dev') || process.argv.includes('--smoke-test'),
      backgroundThrottling: false,
    },
  });

  mainWindow = window;

  window.loadURL(isSmoke ? `${APP_URL}?smoke-test=1` : APP_URL).catch((error) => {
    console.error('[main] Unable to load the app shell:', error);
  });

  window.once('ready-to-show', () => {
    window.show();
    window.focus();
  });

  window.on('maximize', () => {
    isMaximized = true;
    sendWindowState();
  });

  window.on('unmaximize', () => {
    isMaximized = false;
    sendWindowState();
  });

  window.on('restore', () => {
    isMaximized = false;
    sendWindowState();
  });

  window.on('close', (event) => {
    if (allowWindowClose || process.argv.includes('--smoke-test')) return;
    if (window.webContents.isDestroyed()) return;
    event.preventDefault();
    window.webContents.send('window:close-requested');
  });

  window.on('closed', () => {
    mainWindow = null;
  });

  window.webContents.setWindowOpenHandler(({ url }) => {
    openExternalUrl(url);
    return { action: 'deny' };
  });

  window.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('app://studio/')) {
      event.preventDefault();
      openExternalUrl(url);
    }
  });

  window.webContents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });

  window.webContents.on('render-process-gone', (_event, details) => {
    console.error('[main] Renderer process ended:', details.reason);
  });

  if (process.argv.includes('--dev')) {
    window.webContents.openDevTools({ mode: 'detach' });
  }

  if (isSmoke) {
    window.webContents.once('did-finish-load', () => {
      const { runSmokeTest } = require('./scripts/smoke');
      runSmokeTest(window, { appDir: APP_DIR, artifactsDir: ARTIFACTS_DIR })
        .then((report) => {
          console.log(JSON.stringify(report, null, 2));
          app.exit(report.failed > 0 ? 1 : 0);
        })
        .catch((error) => {
          console.error('[smoke] Test run failed:', error);
          app.exit(1);
        });
    });
  }

  return window;
}

function sendWindowState() {
  const window = getMainWindow();
  if (!window) return;
  window.webContents.send('window:maximized-changed', isMaximized);
}

function openExternalUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);
    if (!['http:', 'https:', 'mailto:'].includes(url.protocol)) return false;
    shell.openExternal(url.toString()).catch((error) => {
      console.error('[main] Could not open external URL:', error);
    });
    return true;
  } catch {
    return false;
  }
}

async function serveRendererFile(request) {
  try {
    const url = new URL(request.url);
    if (url.host !== 'studio') {
      return new Response('Not found', { status: 404 });
    }

    let pathname = decodeURIComponent(url.pathname);
    if (!pathname || pathname === '/') pathname = '/index.html';

    const filePath = path.resolve(RENDERER_ROOT, `.${pathname}`);
    if (filePath !== RENDERER_ROOT && !filePath.startsWith(`${RENDERER_ROOT}${path.sep}`)) {
      return new Response('Forbidden', { status: 403 });
    }

    const data = await fs.readFile(filePath);
    return new Response(new Uint8Array(data), {
      status: 200,
      headers: {
        'content-type': MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
    });
  } catch (error) {
    if (error && error.code !== 'ENOENT') {
      console.error('[main] Protocol error:', error);
    }
    return new Response('Not found', { status: 404 });
  }
}

function isMarkdownFile(filePath) {
  return MARKDOWN_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

function assertMarkdownPath(filePath) {
  if (typeof filePath !== 'string' || !filePath.trim()) {
    throw new Error('No file path was provided.');
  }
  const resolved = path.resolve(filePath);
  if (!isMarkdownFile(resolved)) {
    throw new Error('Only Markdown files (.md or .markdown) can be opened.');
  }
  return resolved;
}

async function readMarkdownFile(filePath) {
  const resolved = assertMarkdownPath(filePath);
  const stat = await fs.stat(resolved);

  if (!stat.isFile()) throw new Error('That path is not a file.');
  if (stat.size > MAX_FILE_BYTES) {
    throw new Error('This file is too large to open (12 MB maximum).');
  }

  let content = await fs.readFile(resolved, 'utf8');
  if (content.charCodeAt(0) === 0xfeff) content = content.slice(1);

  lastDirectory = path.dirname(resolved);

  return {
    path: resolved,
    name: path.basename(resolved),
    dir: path.dirname(resolved),
    content,
    size: stat.size,
    modifiedAt: stat.mtime.toISOString(),
  };
}

function buildFolderTree(folderPath) {
  let fileCount = 0;

  async function walk(directory, depth) {
    if (depth > MAX_FOLDER_DEPTH || fileCount >= MAX_FILES) return [];

    let entries;
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch {
      return [];
    }

    entries.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    });

    const nodes = [];

    for (const entry of entries) {
      if (fileCount >= MAX_FILES) break;
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;

      const entryPath = path.join(directory, entry.name);

      if (entry.isDirectory()) {
        if (SKIP_FOLDERS.has(entry.name)) continue;
        const children = await walk(entryPath, depth + 1);
        if (children.length > 0) {
          nodes.push({
            type: 'folder',
            name: entry.name,
            path: entryPath,
            children,
          });
        }
      } else if (entry.isFile() && isMarkdownFile(entryPath)) {
        fileCount += 1;
        nodes.push({
          type: 'file',
          name: entry.name,
          path: entryPath,
        });
      }
    }

    return nodes;
  }

  return walk(folderPath, 0).then((children) => ({
    name: path.basename(folderPath) || folderPath,
    path: folderPath,
    children,
    fileCount,
  }));
}

function showOpenDialog(options) {
  const window = getMainWindow();
  return window ? dialog.showOpenDialog(window, options) : dialog.showOpenDialog(options);
}

function showSaveDialog(options) {
  const window = getMainWindow();
  return window ? dialog.showSaveDialog(window, options) : dialog.showSaveDialog(options);
}

async function openFolderFromDialog() {
  const result = await showOpenDialog({
    title: 'Open Markdown Folder',
    buttonLabel: 'Open Folder',
    properties: ['openDirectory'],
    defaultPath: lastDirectory || app.getPath('documents'),
  });

  if (result.canceled || result.filePaths.length === 0) {
    return { canceled: true };
  }

  const folderPath = result.filePaths[0];
  const folder = await buildFolderTree(folderPath);
  currentFolderRoot = folderPath;
  lastDirectory = folderPath;
  return { canceled: false, folder };
}

function validPayload(payload) {
  return payload && typeof payload === 'object' ? payload : {};
}

function sanitizeFileName(name, fallback = 'Untitled.md') {
  let cleaned = path
    .basename(String(name || ''))
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .trim();

  if (!cleaned) cleaned = fallback;
  if (!isMarkdownFile(cleaned)) cleaned = `${cleaned}.md`;
  return cleaned;
}

async function saveMarkdownFile(payload) {
  const { filePath, content, saveAs = false, suggestedName } = validPayload(payload);

  if (typeof content !== 'string') {
    throw new Error('The document content is invalid.');
  }

  let targetPath = typeof filePath === 'string' && filePath ? path.resolve(filePath) : null;

  if (!targetPath || saveAs) {
    const result = await showSaveDialog({
      title: saveAs ? 'Save Markdown As' : 'Save Markdown',
      buttonLabel: 'Save',
      defaultPath: path.join(
        lastDirectory || app.getPath('documents'),
        sanitizeFileName(suggestedName || (targetPath ? path.basename(targetPath) : 'Untitled.md')),
      ),
      filters: [
        { name: 'Markdown', extensions: ['md', 'markdown'] },
        { name: 'All Files', extensions: ['*'] },
      ],
      properties: ['showOverwriteConfirmation', 'createDirectory'],
    });

    if (result.canceled || !result.filePath) return { canceled: true };
    targetPath = result.filePath;
  }

  if (!isMarkdownFile(targetPath)) {
    targetPath = `${targetPath}.md`;
  }

  await fs.writeFile(targetPath, content, 'utf8');
  lastDirectory = path.dirname(targetPath);

  return {
    canceled: false,
    file: {
      path: targetPath,
      name: path.basename(targetPath),
      dir: path.dirname(targetPath),
      size: Buffer.byteLength(content, 'utf8'),
    },
  };
}

async function exportHtml(payload) {
  const { html, suggestedName, title, targetPath: directTarget } = validPayload(payload);

  if (typeof html !== 'string' || !html.trim()) {
    throw new Error('There is nothing to export yet.');
  }

  const baseName = sanitizeExportName(suggestedName || title || 'Untitled', '.html');
  let chosenPath = isSmoke && typeof directTarget === 'string' ? directTarget : null;

  if (!chosenPath) {
    const result = await showSaveDialog({
      title: 'Export Markdown as HTML',
      buttonLabel: 'Export',
      defaultPath: path.join(lastDirectory || app.getPath('documents'), baseName),
      filters: [
        { name: 'HTML Document', extensions: ['html'] },
        { name: 'All Files', extensions: ['*'] },
      ],
      properties: ['showOverwriteConfirmation', 'createDirectory'],
    });

    if (result.canceled || !result.filePath) return { canceled: true };
    chosenPath = result.filePath;
  }

  const targetPath = chosenPath.toLowerCase().endsWith('.html')
    ? chosenPath
    : `${chosenPath}.html`;

  await fs.writeFile(targetPath, html, 'utf8');
  lastDirectory = path.dirname(targetPath);
  return { canceled: false, filePath: targetPath, name: path.basename(targetPath) };
}

async function exportPdf(payload) {
  const { html, suggestedName, title, targetPath: directTarget } = validPayload(payload);

  if (typeof html !== 'string' || !html.trim()) {
    throw new Error('There is nothing to export yet.');
  }

  const baseName = sanitizeExportName(suggestedName || title || 'Untitled', '.pdf');
  let chosenPath = isSmoke && typeof directTarget === 'string' ? directTarget : null;

  if (!chosenPath) {
    const result = await showSaveDialog({
      title: 'Export Markdown as PDF',
      buttonLabel: 'Export PDF',
      defaultPath: path.join(lastDirectory || app.getPath('documents'), baseName),
      filters: [
        { name: 'PDF Document', extensions: ['pdf'] },
        { name: 'All Files', extensions: ['*'] },
      ],
      properties: ['showOverwriteConfirmation', 'createDirectory'],
    });

    if (result.canceled || !result.filePath) return { canceled: true };
    chosenPath = result.filePath;
  }

  const targetPath = chosenPath.toLowerCase().endsWith('.pdf')
    ? chosenPath
    : `${chosenPath}.pdf`;

  const tempPath = path.join(
    os.tmpdir(),
    `markdown-studio-${process.pid}-${Date.now()}.html`,
  );

  let printWindow = null;

  try {
    await fs.writeFile(tempPath, html, 'utf8');

    printWindow = new BrowserWindow({
      show: false,
      width: 960,
      height: 1200,
      backgroundColor: '#ffffff',
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        backgroundThrottling: false,
      },
    });

    await printWindow.loadFile(tempPath);

    await printWindow.webContents.executeJavaScript(
      `(async () => {
        try { await document.fonts.ready; } catch {}
        const images = Array.from(document.images || []);
        await Promise.all(images.map((image) => new Promise((resolve) => {
          if (image.complete) return resolve();
          const done = () => resolve();
          image.addEventListener('load', done, { once: true });
          image.addEventListener('error', done, { once: true });
          setTimeout(done, 4000);
        })));
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return true;
      })()`,
      true,
    );

    const pdfData = await printWindow.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      landscape: false,
      margins: {
        top: 0.62,
        bottom: 0.62,
        left: 0.7,
        right: 0.7,
      },
      preferCSSPageSize: false,
      displayHeaderFooter: true,
      headerTemplate: '<div></div>',
      footerTemplate: `<div style="width:100%; padding:0 0.12in; color:#71717a; font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif; font-size:8px; display:flex; align-items:center; justify-content:space-between;">
        <span>${escapeHtml(title || 'Markdown Studio')}</span>
        <span><span class="pageNumber"></span> / <span class="totalPages"></span></span>
      </div>`,
      generateDocumentOutline: true,
      generateTaggedPDF: true,
    });

    await fs.writeFile(targetPath, pdfData);
    lastDirectory = path.dirname(targetPath);
    return { canceled: false, filePath: targetPath, name: path.basename(targetPath) };
  } finally {
    if (printWindow && !printWindow.isDestroyed()) {
      printWindow.destroy();
    }
    fs.unlink(tempPath).catch(() => {});
  }
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeExportName(name, extension) {
  let base = path
    .basename(String(name || 'Untitled'))
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .replace(/\.(md|markdown|html|pdf)$/i, '')
    .trim();
  if (!base) base = 'Untitled';
  return `${base}${extension}`;
}

function registerIpcHandlers() {
  function handleTrusted(channel, handler) {
    ipcMain.handle(channel, (event, ...args) => {
      const senderUrl = event?.senderFrame?.url || '';
      if (!senderUrl.startsWith('app://studio/')) {
        throw new Error('Request blocked: untrusted sender.');
      }
      return handler(event, ...args);
    });
  }

  handleTrusted('app:open-file', async () => {
    const result = await showOpenDialog({
      title: 'Open Markdown File',
      buttonLabel: 'Open',
      properties: ['openFile'],
      defaultPath: lastDirectory || app.getPath('documents'),
      filters: [
        { name: 'Markdown', extensions: ['md', 'markdown'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });

    if (result.canceled || result.filePaths.length === 0) return { canceled: true };
    const file = await readMarkdownFile(result.filePaths[0]);
    return { canceled: false, file };
  });

  handleTrusted('app:open-folder', () => openFolderFromDialog());

  handleTrusted('app:open-path', async (_event, targetPath) => {
    if (typeof targetPath !== 'string' || !targetPath) {
      throw new Error('No path was provided.');
    }

    const resolved = path.resolve(targetPath);
    const stat = await fs.stat(resolved);

    if (stat.isDirectory()) {
      const folder = await buildFolderTree(resolved);
      currentFolderRoot = resolved;
      lastDirectory = resolved;
      return { canceled: false, kind: 'folder', folder };
    }

    if (stat.isFile()) {
      const file = await readMarkdownFile(resolved);
      return { canceled: false, kind: 'file', file };
    }

    throw new Error('That dropped item is neither a file nor a folder.');
  });

  handleTrusted('file:save', (_event, payload) => saveMarkdownFile(payload));

  handleTrusted('folder:refresh', async () => {
    if (!currentFolderRoot) return { canceled: true };
    const folder = await buildFolderTree(currentFolderRoot);
    return { canceled: false, folder };
  });

  handleTrusted('export:html', (_event, payload) => exportHtml(payload));
  handleTrusted('export:pdf', (_event, payload) => exportPdf(payload));

  handleTrusted('shell:open-external', (_event, url) => {
    return openExternalUrl(String(url || ''));
  });

  handleTrusted('clipboard:write', (_event, text) => {
    if (typeof text !== 'string' || text.length > 5_000_000) {
      throw new Error('The clipboard payload is invalid.');
    }
    clipboard.writeText(text);
    return true;
  });

  handleTrusted('window:minimize', () => {
    getMainWindow()?.minimize();
    return true;
  });

  handleTrusted('window:toggle-maximize', () => {
    const window = getMainWindow();
    if (!window) return false;
    if (window.isMaximized()) window.unmaximize();
    else window.maximize();
    return window.isMaximized();
  });

  handleTrusted('window:close', () => {
    getMainWindow()?.close();
    return true;
  });

  handleTrusted('window:confirm-close', () => {
    allowWindowClose = true;
    getMainWindow()?.close();
    return true;
  });

  handleTrusted('window:is-maximized', () => {
    return getMainWindow()?.isMaximized() || false;
  });
}

app.on('second-instance', () => {
  const window = getMainWindow();
  if (!window) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
});

app.whenReady().then(() => {
  app.setAppUserModelId('com.markdownstudio.app');
  Menu.setApplicationMenu(null);

  protocol.handle('app', serveRendererFile);
  registerIpcHandlers();

  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false);
  });

  session.defaultSession.setPermissionCheckHandler(() => false);

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    } else {
      getMainWindow()?.show();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
