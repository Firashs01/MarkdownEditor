import { renderMarkdown, buildExportDocument } from './preview.js';
import { createEditor, createScrollSync } from './editor.js';
import { createSidebar } from './sidebar.js';

/* ==========================================================================
   Welcome document
   ========================================================================== */

const WELCOME_MARKDOWN = `# A quieter place to write.

Markdown Studio is a local-first desk for plain text. Open a folder, follow the outline, and keep your words in Markdown — no accounts, no sync, no noise.

> Good tools disappear. What remains is the work.

## Everything in one calm workspace

Write on the left and read on the right. Switch to **Read** when it is time to sit back, or **Write** when only the next sentence matters.

### Three ways to see your work

| Mode | Shortcut | Best for |
| --- | --- | --- |
| Split view | <kbd>Ctrl</kbd> + <kbd>&#92;</kbd> | Drafting beside the rendered page |
| Editor only | <kbd>Ctrl</kbd> + <kbd>1</kbd> | Uninterrupted writing |
| Reader only | <kbd>Ctrl</kbd> + <kbd>2</kbd> | A book-like reading view |

The preview is built with [CommonMark](https://commonmark.org) and GitHub-flavored Markdown — tables, task lists, footnotes of code, and fenced blocks all feel at home.

### A little code, beautifully set

\`\`\`js
const draft = {
  title: 'A quieter place to write',
  status: 'in progress',
  revise: (line) => line.trim(),
};

console.log(draft.revise('  one more sentence  '));
\`\`\`

Inline code like \`gfm: true\` sits quietly inside a paragraph, while longer blocks get their own language label and copy button.

### Small details that stay out of the way

- [x] Open a folder of notes with <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>O</kbd>
- [x] Drag a Markdown file anywhere into the window
- [ ] Save a thought with <kbd>Ctrl</kbd> + <kbd>S</kbd>
- [ ] Export a finished page as HTML or PDF

The explorer remembers where you are. The outline follows your scroll. The status bar keeps count without asking for attention.

> Write in plain text. Keep the file. The interface is temporary.

### Make it yours

Press the theme button in the status bar to move between **obsidian** and **alabaster**. Your choice is remembered between sessions.

Press <kbd>Ctrl</kbd> + <kbd>/</kbd> to see every shortcut. Then close this note, open your own folder, and begin.

Happy writing.
`;

const STORAGE_KEYS = {
  theme: 'ms:theme',
  view: 'ms:view',
  sidebar: 'ms:sidebar',
  sync: 'ms:sync',
  split: 'ms:split',
};

const VIEW_MODES = new Set(['split', 'editor', 'reader']);
const WORDS_PER_MINUTE = 220;
const RENDER_DEBOUNCE = 110;
const CJK_PATTERN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
const WORD_PATTERN =
  /[A-Za-z0-9À-ÖØ-öø-ÿ]+(?:['’\-][A-Za-z0-9À-ÖØ-öø-ÿ]+)*/g;

const numberFormatter = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const api = window.markdownStudio;

/* ==========================================================================
   Small utilities
   ========================================================================== */

function byId(id) {
  return document.getElementById(id);
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function readStorage(key, fallback) {
  try {
    const value = window.localStorage.getItem(key);
    return value === null ? fallback : value;
  } catch {
    return fallback;
  }
}

function writeStorage(key, value) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* Persistence is a convenience, never a requirement. */
  }
}

function normalizedPath(value) {
  return String(value || '').replace(/\\/g, '/');
}

function isPathInside(childPath, parentPath) {
  if (!childPath || !parentPath) return false;
  const child = normalizedPath(childPath);
  const parent = normalizedPath(parentPath).replace(/\/+$/, '');
  if (api?.platform === 'win32') {
    const lowerChild = child.toLowerCase();
    const lowerParent = parent.toLowerCase();
    return lowerChild === lowerParent || lowerChild.startsWith(`${lowerParent}/`);
  }
  return child === parent || child.startsWith(`${parent}/`);
}

function folderNameFromDirectory(directory) {
  const parts = normalizedPath(directory).split('/').filter(Boolean);
  return parts[parts.length - 1] || 'Local file';
}

function baseDocumentName(name) {
  return String(name || 'Untitled')
    .replace(/\.(md|markdown)$/i, '')
    .trim() || 'Untitled';
}

function countWords(text) {
  if (!text) return 0;
  const cjkCount = (text.match(CJK_PATTERN) || []).length;
  const withoutCjk = text.replace(CJK_PATTERN, ' ');
  const latinCount = (withoutCjk.match(WORD_PATTERN) || []).length;
  return cjkCount + latinCount;
}

function friendlyError(error, fallback) {
  const message = String(error?.message || fallback || 'Something went wrong.');
  return message
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^Error:\s*/i, '')
    .split('\n')[0]
    .trim();
}

function prefersReducedMotion() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/* ==========================================================================
   DOM & application state
   ========================================================================== */

const dom = {
  appShell: byId('appShell'),
  titlebar: byId('titlebar'),
  sidebar: byId('sidebar'),
  toggleSidebarBtn: byId('toggleSidebarBtn'),
  documentName: byId('documentName'),
  documentMeta: byId('documentMeta'),
  dirtyDot: byId('dirtyDot'),
  viewSwitcher: byId('viewSwitcher'),
  workspace: byId('workspace'),
  editorPane: byId('editorPane'),
  editor: byId('editor'),
  formatToolbar: byId('formatToolbar'),
  splitHandle: byId('splitHandle'),
  previewPane: byId('previewPane'),
  previewScroll: byId('previewScroll'),
  preview: byId('preview'),
  previewEmpty: byId('previewEmpty'),
  readingProgress: byId('readingProgress'),
  backToTopBtn: byId('backToTopBtn'),
  saveBtn: byId('saveBtn'),
  exportBtn: byId('exportBtn'),
  exportMenu: byId('exportMenu'),
  moreBtn: byId('moreBtn'),
  moreMenu: byId('moreMenu'),
  maximizeIcon: byId('maximizeIcon'),
  maximizeBtn: document.querySelector('[data-window-action="maximize"]'),
  closeBtn: document.querySelector('[data-window-action="close"]'),
  savedDot: byId('savedDot'),
  fileStatus: byId('fileStatus'),
  wordCount: byId('wordCount'),
  charCount: byId('charCount'),
  readingTime: byId('readingTime'),
  cursorPosition: byId('cursorPosition'),
  syncToggle: byId('syncToggle'),
  themeToggle: byId('themeToggle'),
  themeLabel: byId('themeLabel'),
  unsavedDialog: byId('unsavedDialog'),
  unsavedFileName: byId('unsavedFileName'),
  unsavedCancelBtn: byId('unsavedCancelBtn'),
  unsavedDiscardBtn: byId('unsavedDiscardBtn'),
  unsavedSaveBtn: byId('unsavedSaveBtn'),
  shortcutsDialog: byId('shortcutsDialog'),
  closeShortcutsBtn: byId('closeShortcutsBtn'),
  toastStack: byId('toastStack'),
  dropOverlay: byId('dropOverlay'),
};

const storedView = readStorage(STORAGE_KEYS.view, 'split');
const storedRatio = Number.parseFloat(readStorage(STORAGE_KEYS.split, '50'));

const state = {
  theme: document.documentElement.dataset.theme === 'light' ? 'light' : 'dark',
  view: VIEW_MODES.has(storedView) ? storedView : 'split',
  sidebarOpen: readStorage(STORAGE_KEYS.sidebar, '1') !== '0',
  syncScroll: readStorage(STORAGE_KEYS.sync, '1') !== '0',
  splitRatio: Number.isFinite(storedRatio) ? clamp(storedRatio, 30, 70) : 50,
  currentFile: null,
  docName: 'Welcome.md',
  savedContent: WELCOME_MARKDOWN,
  dirty: false,
  cursorLine: 1,
  outline: [],
  renderTimer: 0,
  previewFrame: 0,
  dragDepth: 0,
  saving: false,
  exporting: false,
  closing: false,
  unsavedResolver: null,
  lastRenderError: null,
};

/* ==========================================================================
   Editor, scroll sync, sidebar
   ========================================================================== */

const editor = createEditor({
  textarea: dom.editor,
  onInput: handleEditorInput,
  onSelectionChange: handleSelectionChange,
});

const scrollSync = createScrollSync({
  editor: dom.editor,
  preview: dom.previewScroll,
  isEnabled: () => state.syncScroll && state.view === 'split',
});

const sidebar = createSidebar({
  onOpenFolder: () => openFolder(),
  onRefresh: () => refreshFolder({ silent: false }),
  onFileSelect: (node) => openFileFromTree(node),
  onOutlineSelect: (heading) => jumpToHeading(heading),
});

/* ==========================================================================
   Rendering & document status
   ========================================================================== */

function handleEditorInput() {
  syncDirtyState();
  updateWordStats();
  scheduleRender();
}

function scheduleRender() {
  window.clearTimeout(state.renderTimer);
  state.renderTimer = window.setTimeout(renderNow, RENDER_DEBOUNCE);
}

function renderNow() {
  window.clearTimeout(state.renderTimer);
  state.renderTimer = 0;

  const content = editor.getValue();

  try {
    const result = renderMarkdown(content);
    const isEmpty = content.trim().length === 0;

    dom.preview.innerHTML = result.html;
    dom.preview.hidden = isEmpty;
    dom.previewEmpty.hidden = !isEmpty;
    dom.backToTopBtn.hidden = true;
    state.outline = result.outline;
    state.lastRenderError = null;

    sidebar.setOutline(result.outline);

    window.requestAnimationFrame(() => {
      updatePreviewChrome();
      scrollSync.refresh();
      if (!isEmpty && state.view === 'split') scrollSync.syncFromEditor();
      if (state.view === 'editor') updateOutlineFromEditor(state.cursorLine);
    });
  } catch (error) {
    console.error('[renderer] Markdown render failed:', error);
    const message = friendlyError(error, 'This document could not be rendered.');
    if (message !== state.lastRenderError) {
      state.lastRenderError = message;
      showToast(message, 'error');
    }
  }
}

function syncDirtyState() {
  const dirty = editor.getValue() !== state.savedContent;
  const changed = dirty !== state.dirty;
  state.dirty = dirty;

  dom.dirtyDot.classList.toggle('is-visible', dirty);
  dom.savedDot.classList.toggle('is-dirty', dirty);
  dom.savedDot.classList.toggle('is-scratch', !state.currentFile && !dirty);

  if (changed) updateWindowTitle();
}

function updateWindowTitle() {
  const marker = state.dirty ? '● ' : '';
  document.title = `${marker}${state.docName} — Markdown Studio`;
}

function updateDocumentChrome() {
  dom.documentName.textContent = state.docName;
  dom.documentName.title = state.currentFile?.path || state.docName;

  if (state.currentFile) {
    const location = folderNameFromDirectory(state.currentFile.dir);
    dom.documentMeta.textContent = location;
    dom.documentMeta.title = state.currentFile.path;
    dom.fileStatus.textContent = state.docName;
    dom.fileStatus.title = state.currentFile.path;
  } else {
    const isWelcome = state.docName === 'Welcome.md';
    dom.documentMeta.textContent = isWelcome ? 'Scratchpad' : 'Unsaved';
    dom.documentMeta.title = isWelcome
      ? 'A welcome note — not saved to disk'
      : 'This document has not been saved yet';
    dom.fileStatus.textContent = isWelcome ? 'Scratchpad' : 'Unsaved';
    dom.fileStatus.title = 'Not saved to disk yet';
  }

  updateWindowTitle();
}

function updateWordStats() {
  const content = editor.getValue();
  const words = countWords(content);
  const characters = content.length;
  const minutes = words === 0 ? 0 : Math.max(1, Math.ceil(words / WORDS_PER_MINUTE));

  dom.wordCount.textContent = `${numberFormatter.format(words)} ${words === 1 ? 'word' : 'words'}`;
  dom.charCount.textContent = `${numberFormatter.format(characters)} ${
    characters === 1 ? 'character' : 'characters'
  }`;
  dom.readingTime.textContent = `${minutes} min read`;
}

function handleSelectionChange(selection) {
  state.cursorLine = selection.line;
  dom.cursorPosition.textContent = `Ln ${selection.line}, Col ${selection.column}`;
  if (state.view === 'editor') updateOutlineFromEditor(selection.line);
}

function updateOutlineFromEditor(line) {
  const withLines = state.outline.filter((heading) => Number.isFinite(heading.line));
  if (withLines.length === 0) return;

  let active = withLines[0];
  for (const heading of withLines) {
    if (heading.line <= line) active = heading;
    else break;
  }

  sidebar.setActiveOutline(active?.id || null);
}

function updatePreviewChrome() {
  if (!dom.previewScroll) return;

  const max = dom.previewScroll.scrollHeight - dom.previewScroll.clientHeight;
  const ratio = max > 0 ? clamp(dom.previewScroll.scrollTop / max, 0, 1) : 0;
  dom.readingProgress.style.transform = `scaleX(${ratio})`;
  dom.backToTopBtn.hidden = dom.previewScroll.scrollTop < 360 || max <= 0;

  updateActiveHeadingFromScroll();
}

function updateActiveHeadingFromScroll() {
  if (state.view === 'editor') return;

  const headings = [...dom.preview.querySelectorAll('h1, h2, h3')];
  if (headings.length === 0) return;

  const max = dom.previewScroll.scrollHeight - dom.previewScroll.clientHeight;
  const atBottom = max > 0 && dom.previewScroll.scrollTop >= max - 2;
  let active = headings[0];

  if (atBottom) {
    active = headings[headings.length - 1];
  } else {
    const viewportTop = dom.previewScroll.getBoundingClientRect().top + 96;
    for (const heading of headings) {
      if (heading.getBoundingClientRect().top <= viewportTop) active = heading;
      else break;
    }
  }

  if (active?.id) sidebar.setActiveOutline(active.id);
}

function handlePreviewScroll() {
  if (state.previewFrame) return;
  state.previewFrame = window.requestAnimationFrame(() => {
    state.previewFrame = 0;
    updatePreviewChrome();
  });
}

function jumpToHeading(heading) {
  if (!heading) return;

  if (state.view === 'editor') {
    if (Number.isFinite(heading.line)) {
      editor.scrollToLine(heading.line);
      sidebar.setActiveOutline(heading.id);
      return;
    }
    setView('split');
    window.requestAnimationFrame(() => jumpToHeading(heading));
    return;
  }

  const target = dom.preview.querySelector(`#${CSS.escape(heading.id)}`);
  if (!target) return;

  const scrollTop =
    target.getBoundingClientRect().top -
    dom.previewScroll.getBoundingClientRect().top +
    dom.previewScroll.scrollTop -
    32;

  dom.previewScroll.scrollTo({
    top: Math.max(0, scrollTop),
    behavior: prefersReducedMotion() ? 'auto' : 'smooth',
  });
  sidebar.setActiveOutline(heading.id);
}

/* ==========================================================================
   Theme, view modes, sidebar, split pane
   ========================================================================== */

function setTheme(theme, { persist = true } = {}) {
  const next = theme === 'light' ? 'light' : 'dark';
  state.theme = next;

  document.documentElement.dataset.theme = next;
  document.documentElement.style.colorScheme = next;

  const isLight = next === 'light';
  dom.themeToggle.setAttribute('aria-pressed', String(isLight));
  dom.themeToggle.setAttribute('aria-label', isLight ? 'Switch to dark theme' : 'Switch to light theme');
  dom.themeLabel.textContent = isLight ? 'Light' : 'Dark';

  const moon = dom.themeToggle.querySelector('.theme-icon--moon');
  const sun = dom.themeToggle.querySelector('.theme-icon--sun');
  if (moon) moon.hidden = isLight;
  if (sun) sun.hidden = !isLight;

  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute('content', isLight ? '#f3f4f6' : '#161922');

  if (persist) writeStorage(STORAGE_KEYS.theme, next);
}

function setView(view, { persist = true, focus = false } = {}) {
  if (!VIEW_MODES.has(view)) return;
  state.view = view;
  dom.workspace.dataset.view = view;

  dom.viewSwitcher.querySelectorAll('[data-view]').forEach((button) => {
    button.setAttribute('aria-pressed', String(button.dataset.view === view));
  });

  closeMenus();

  if (persist) writeStorage(STORAGE_KEYS.view, view);
  scrollSync.setEnabled(state.syncScroll && view === 'split');

  window.requestAnimationFrame(() => {
    updatePreviewChrome();
    scrollSync.refresh();
    if (view === 'split' && state.syncScroll) scrollSync.syncFromEditor();
    if (view === 'editor') updateOutlineFromEditor(state.cursorLine);
    if (focus && view !== 'reader') editor.focus({ preventScroll: true });
    if (focus && view === 'reader') dom.previewScroll.focus({ preventScroll: true });
  });
}

function setSidebarOpen(open, { persist = true } = {}) {
  state.sidebarOpen = Boolean(open);
  dom.appShell.classList.toggle('is-sidebar-collapsed', !state.sidebarOpen);
  dom.toggleSidebarBtn.setAttribute('aria-pressed', String(state.sidebarOpen));
  dom.toggleSidebarBtn.setAttribute('aria-label', state.sidebarOpen ? 'Hide sidebar' : 'Show sidebar');
  dom.sidebar.setAttribute('aria-hidden', String(!state.sidebarOpen));

  if (state.sidebarOpen) {
    dom.sidebar.removeAttribute('inert');
  } else {
    if (dom.sidebar.contains(document.activeElement)) {
      editor.focus({ preventScroll: true });
    }
    dom.sidebar.setAttribute('inert', '');
  }

  if (persist) writeStorage(STORAGE_KEYS.sidebar, state.sidebarOpen ? '1' : '0');
}

function toggleSidebar() {
  setSidebarOpen(!state.sidebarOpen);
}

function applySplitRatio(percent, { persist = false } = {}) {
  const ratio = clamp(Number(percent) || 50, 30, 70);
  state.splitRatio = ratio;
  dom.workspace.style.setProperty('--editor-width', `${ratio}%`);
  dom.splitHandle.setAttribute('aria-valuenow', String(Math.round(ratio)));
  if (persist) writeStorage(STORAGE_KEYS.split, String(ratio));
}

function startSplitDrag(event) {
  if (event.button !== 0 || state.view !== 'split') return;
  event.preventDefault();

  closeMenus();
  dom.splitHandle.setPointerCapture?.(event.pointerId);
  dom.splitHandle.classList.add('is-active');
  document.body.classList.add('is-resizing');

  const workspaceRect = dom.workspace.getBoundingClientRect();

  function onPointerMove(moveEvent) {
    const width = workspaceRect.width;
    if (!width) return;
    const x = clamp(moveEvent.clientX - workspaceRect.left, 0, width);
    const minEditor = Math.min(320, Math.max(200, width * 0.32));
    const minPreview = Math.min(320, Math.max(200, width * 0.32));
    const minRatio = Math.min(0.45, (minEditor / width) * 100);
    const maxRatio = Math.max(0.55, (1 - minPreview / width) * 100);
    const percent = clamp((x / width) * 100, minRatio, maxRatio);
    applySplitRatio(percent);
    updatePreviewChrome();
  }

  function finishDrag() {
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', finishDrag);
    window.removeEventListener('pointercancel', finishDrag);
    document.body.classList.remove('is-resizing');
    dom.splitHandle.classList.remove('is-active');
    try {
      dom.splitHandle.releasePointerCapture?.(event.pointerId);
    } catch {
      /* The pointer may already have been released. */
    }
    writeStorage(STORAGE_KEYS.split, String(state.splitRatio));
    scrollSync.refresh();
    updatePreviewChrome();
  }

  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', finishDrag, { once: true });
  window.addEventListener('pointercancel', finishDrag, { once: true });
}

function handleSplitKeyDown(event) {
  const directions = {
    ArrowLeft: -1,
    ArrowRight: 1,
  };

  if (event.key === 'Home') {
    event.preventDefault();
    applySplitRatio(30, { persist: true });
  } else if (event.key === 'End') {
    event.preventDefault();
    applySplitRatio(70, { persist: true });
  } else if (directions[event.key]) {
    event.preventDefault();
    const step = event.shiftKey ? 5 : 2;
    applySplitRatio(state.splitRatio + directions[event.key] * step, { persist: true });
  }
  scrollSync.refresh();
  updatePreviewChrome();
}

function setSyncScroll(enabled, { persist = true, notify = false } = {}) {
  state.syncScroll = Boolean(enabled);
  dom.syncToggle.setAttribute('aria-pressed', String(state.syncScroll));
  dom.syncToggle.setAttribute(
    'aria-label',
    state.syncScroll ? 'Synchronize scrolling off' : 'Synchronize scrolling on',
  );
  scrollSync.setEnabled(state.syncScroll && state.view === 'split');
  if (state.syncScroll) scrollSync.syncFromEditor();
  if (persist) writeStorage(STORAGE_KEYS.sync, state.syncScroll ? '1' : '0');
  if (notify) {
    showToast(state.syncScroll ? 'Scroll sync on' : 'Scroll sync off');
  }
}

/* ==========================================================================
   Files & folders
   ========================================================================== */

function loadOpenedFile(file, { focus = true } = {}) {
  if (!file) return;

  state.currentFile = {
    path: file.path,
    name: file.name,
    dir: file.dir,
  };
  state.docName = file.name;
  state.savedContent = file.content;

  editor.setValue(file.content);
  state.dirty = false;
  dom.previewScroll.scrollTop = 0;

  updateDocumentChrome();
  syncDirtyState();
  updateWordStats();
  renderNow();

  const openFolder = sidebar.getFolder();
  if (openFolder && isPathInside(file.path, openFolder.path)) {
    sidebar.setActiveFile(file.path);
  } else {
    sidebar.setActiveFile(null);
  }

  if (focus && state.view !== 'reader') {
    editor.focus({ preventScroll: true });
  }

  updatePreviewChrome();
}

function resetToNewDocument() {
  state.currentFile = null;
  state.docName = 'Untitled.md';
  state.savedContent = '';

  editor.setValue('');
  state.dirty = false;
  dom.previewScroll.scrollTop = 0;
  sidebar.setActiveFile(null);

  updateDocumentChrome();
  syncDirtyState();
  updateWordStats();
  renderNow();

  if (state.view === 'reader') setView('editor');
  editor.focus({ preventScroll: true });
}

async function saveDocument({ saveAs = false, silent = false } = {}) {
  if (!api) return false;
  if (state.saving) return false;

  const contentSnapshot = editor.getValue();
  state.saving = true;

  try {
    const result = await api.files.save({
      filePath: state.currentFile?.path || null,
      content: contentSnapshot,
      saveAs,
      suggestedName: state.currentFile?.name || state.docName,
    });

    if (result.canceled || !result.file) return false;

    state.currentFile = {
      path: result.file.path,
      name: result.file.name,
      dir: result.file.dir,
    };
    state.docName = result.file.name;
    state.savedContent = contentSnapshot;

    updateDocumentChrome();
    syncDirtyState();
    updateWordStats();

    const openFolder = sidebar.getFolder();
    if (openFolder && isPathInside(result.file.path, openFolder.path)) {
      sidebar.setActiveFile(result.file.path);
      refreshFolder({ silent: true });
    } else if (openFolder) {
      sidebar.setActiveFile(null);
    }

    if (!silent) showToast(`Saved ${result.file.name}`, 'success');
    return true;
  } catch (error) {
    showToast(friendlyError(error, 'The document could not be saved.'), 'error');
    return false;
  } finally {
    state.saving = false;
  }
}

async function ensureSaved() {
  if (!state.dirty) return true;

  const choice = await askUnsaved();
  if (choice === 'cancel') return false;
  if (choice === 'discard') return true;
  if (choice === 'save') return saveDocument();
  return false;
}

async function newDocument() {
  if (!(await ensureSaved())) return;
  resetToNewDocument();
}

async function openFile() {
  if (!api) return;
  if (!(await ensureSaved())) return;

  try {
    const result = await api.files.openFile();
    if (result.canceled || !result.file) return;
    loadOpenedFile(result.file);
  } catch (error) {
    showToast(friendlyError(error, 'The file could not be opened.'), 'error');
  }
}

function applyOpenedFolder(folder, { resetExpanded = false, notify = true } = {}) {
  if (!folder) return;

  sidebar.setFolder(folder, { resetExpanded });
  sidebar.setTab('files');
  setSidebarOpen(true);

  const openFileState = state.currentFile;
  if (openFileState && isPathInside(openFileState.path, folder.path)) {
    sidebar.setActiveFile(openFileState.path);
  } else {
    sidebar.setActiveFile(null);
  }

  if (notify) {
    const count = folder.fileCount || 0;
    showToast(
      count > 0
        ? `${folder.name} · ${numberFormatter.format(count)} Markdown ${count === 1 ? 'file' : 'files'}`
        : `${folder.name} · no Markdown files yet`,
      count > 0 ? 'success' : 'info',
    );
  }
}

async function openFolder() {
  if (!api) return;

  try {
    const result = await api.files.openFolder();
    if (result.canceled || !result.folder) return;
    applyOpenedFolder(result.folder, { resetExpanded: true });
  } catch (error) {
    showToast(friendlyError(error, 'The folder could not be opened.'), 'error');
  }
}

async function refreshFolder({ silent = true } = {}) {
  if (!api || !sidebar.getFolder()) return;

  try {
    const result = await api.files.refreshFolder();
    if (result.canceled || !result.folder) return;
    sidebar.setFolder(result.folder);
    if (state.currentFile) {
      sidebar.setActiveFile(
        isPathInside(state.currentFile.path, result.folder.path) ? state.currentFile.path : null,
      );
    }
    if (!silent) {
      showToast(`Refreshed ${result.folder.name}`, 'success');
    }
  } catch (error) {
    if (!silent) showToast(friendlyError(error, 'The folder could not be refreshed.'), 'error');
  }
}

async function openFileFromTree(node) {
  if (!api || !node?.path) return;
  if (!(await ensureSaved())) return;

  try {
    const result = await api.files.openPath(node.path);
    if (result.canceled) return;

    if (result.kind === 'folder') {
      applyOpenedFolder(result.folder, { resetExpanded: true });
    } else if (result.file) {
      loadOpenedFile(result.file);
    }
  } catch (error) {
    sidebar.setActiveFile(state.currentFile?.path || null);
    showToast(friendlyError(error, 'The file could not be opened.'), 'error');
  }
}

/* ==========================================================================
   Export
   ========================================================================== */

async function exportDocument(kind) {
  if (!api || state.exporting) return;

  if (!editor.getValue().trim()) {
    showToast('Write something before exporting.', 'error');
    return;
  }

  closeMenus();
  renderNow();
  state.exporting = true;
  dom.exportBtn.setAttribute('aria-busy', 'true');

  try {
    const title = baseDocumentName(state.currentFile?.name || state.docName);
    const html = await buildExportDocument({
      title,
      contentElement: dom.preview,
    });

    const payload = {
      html,
      title,
      suggestedName: title,
    };

    const result =
      kind === 'pdf' ? await api.files.exportPdf(payload) : await api.files.exportHtml(payload);

    if (result.canceled) return;

    showToast(
      `Exported ${result.name || title} as ${kind === 'pdf' ? 'PDF' : 'HTML'}`,
      'success',
    );
  } catch (error) {
    showToast(friendlyError(error, 'The export could not be completed.'), 'error');
  } finally {
    state.exporting = false;
    dom.exportBtn.removeAttribute('aria-busy');
  }
}

/* ==========================================================================
   Preview interactions
   ========================================================================== */

async function copyCodeBlock(button) {
  const code = button.closest('.code-block')?.querySelector('code');
  if (!code) return;

  const text = code.textContent || '';
  let copied = false;

  try {
    if (api?.clipboard?.writeText) {
      copied = await api.clipboard.writeText(text);
    } else {
      await navigator.clipboard.writeText(text);
      copied = true;
    }
  } catch {
    try {
      const helper = document.createElement('textarea');
      helper.value = text;
      helper.setAttribute('readonly', '');
      helper.style.position = 'fixed';
      helper.style.top = '-1000px';
      helper.style.opacity = '0';
      document.body.appendChild(helper);
      helper.select();
      copied = document.execCommand('copy');
      helper.remove();
    } catch {
      copied = false;
    }
  }

  if (!copied) {
    showToast('Could not copy this code block.', 'error');
    return;
  }

  button.classList.add('is-copied');
  button.setAttribute('aria-label', 'Code copied');
  button.textContent = 'Copied';

  window.setTimeout(() => {
    if (!button.isConnected) return;
    button.classList.remove('is-copied');
    button.setAttribute('aria-label', 'Copy code');
    button.textContent = 'Copy';
  }, 1500);
}

function handlePreviewClick(event) {
  const copyButton = event.target.closest('.code-block__copy');
  if (copyButton) {
    event.preventDefault();
    copyCodeBlock(copyButton);
    return;
  }

  const link = event.target.closest('a[href]');
  if (!link) return;

  const href = link.getAttribute('href') || '';
  if (href.startsWith('#')) {
    event.preventDefault();
    let id = href.slice(1);
    try {
      id = decodeURIComponent(id);
    } catch {
      /* Keep the raw fragment. */
    }
    const target = dom.preview.querySelector(`#${CSS.escape(id)}`);
    if (target) {
      const scrollTop =
        target.getBoundingClientRect().top -
        dom.previewScroll.getBoundingClientRect().top +
        dom.previewScroll.scrollTop -
        32;
      dom.previewScroll.scrollTo({
        top: Math.max(0, scrollTop),
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      });
      sidebar.setActiveOutline(id);
    }
    return;
  }

  event.preventDefault();
  Promise.resolve(api?.shell?.openExternal(href)).catch(() => {
    showToast('This link could not be opened.', 'error');
  });
}

/* ==========================================================================
   Dialogs, menus, toasts, window chrome
   ========================================================================== */

function askUnsaved() {
  if (state.unsavedResolver) return Promise.resolve('cancel');

  closeMenus();
  if (dom.shortcutsDialog.open) dom.shortcutsDialog.close();
  dom.unsavedFileName.textContent = state.currentFile?.name || state.docName;

  return new Promise((resolve) => {
    state.unsavedResolver = resolve;
    if (!dom.unsavedDialog.open) dom.unsavedDialog.showModal();
    window.setTimeout(() => dom.unsavedSaveBtn.focus(), 20);
  });
}

function settleUnsaved(choice) {
  const resolver = state.unsavedResolver;
  state.unsavedResolver = null;
  if (dom.unsavedDialog.open) dom.unsavedDialog.close();
  resolver?.(choice);
}

async function handleCloseRequest() {
  if (state.closing) return;
  state.closing = true;

  try {
    if (!(await ensureSaved())) return;
    await api?.window?.confirmClose();
  } catch (error) {
    showToast(friendlyError(error, 'The window could not be closed.'), 'error');
  } finally {
    state.closing = false;
  }
}

function showShortcuts() {
  closeMenus();
  if (!dom.shortcutsDialog.open) dom.shortcutsDialog.showModal();
  window.setTimeout(() => dom.closeShortcutsBtn.focus(), 20);
}

function showToast(message, tone = 'info') {
  if (!dom.toastStack) return;

  while (dom.toastStack.children.length >= 3) {
    dom.toastStack.firstElementChild?.remove();
  }

  const icons = {
    success: '#i-check-circle',
    error: '#i-alert',
    info: '#i-dot',
  };

  const toast = document.createElement('div');
  toast.className = `toast toast--${tone}`;
  toast.setAttribute('role', tone === 'error' ? 'alert' : 'status');
  toast.innerHTML = `<span class="toast__icon"><svg class="icon"><use href="${
    icons[tone] || icons.info
  }"></use></svg></span><span class="toast__message"></span>`;
  toast.querySelector('.toast__message').textContent = String(message || '');
  dom.toastStack.appendChild(toast);

  window.setTimeout(() => {
    toast.classList.add('is-leaving');
    window.setTimeout(() => toast.remove(), 180);
  }, tone === 'error' ? 4400 : 2800);
}

function updateMaximizeIcon(maximized) {
  if (!dom.maximizeIcon) return;
  const use = dom.maximizeIcon.querySelector('use');
  if (use) use.setAttribute('href', maximized ? '#i-restore' : '#i-square');
  if (dom.maximizeBtn) {
    dom.maximizeBtn.setAttribute('aria-label', maximized ? 'Restore' : 'Maximize');
  }
}

/* --------------------------------------------------------------------------
   Menus
   -------------------------------------------------------------------------- */

const menuControllers = [
  { trigger: dom.exportBtn, menu: dom.exportMenu },
  { trigger: dom.moreBtn, menu: dom.moreMenu },
];

function closeMenus({ restoreFocus = false } = {}) {
  for (const { trigger, menu } of menuControllers) {
    const wasOpen = !menu.hidden;
    menu.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    if (wasOpen && restoreFocus) trigger.focus();
  }
}

function openMenu(trigger, menu) {
  closeMenus();
  menu.hidden = false;
  trigger.setAttribute('aria-expanded', 'true');
  const firstItem = menu.querySelector('.menu__item');
  if (firstItem) {
    window.requestAnimationFrame(() => firstItem.focus());
  }
}

function toggleMenu(trigger, menu) {
  if (menu.hidden) openMenu(trigger, menu);
  else closeMenus();
}

function handleMenuKeyDown(event, trigger, menu) {
  const items = [...menu.querySelectorAll('.menu__item')];
  if (items.length === 0) return;
  const index = items.indexOf(document.activeElement);

  if (event.key === 'ArrowDown') {
    event.preventDefault();
    items[(index + 1 + items.length) % items.length].focus();
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    items[(index - 1 + items.length) % items.length].focus();
  } else if (event.key === 'Home') {
    event.preventDefault();
    items[0].focus();
  } else if (event.key === 'End') {
    event.preventDefault();
    items[items.length - 1].focus();
  } else if (event.key === 'Escape') {
    event.preventDefault();
    closeMenus({ restoreFocus: true });
  } else if (event.key === 'Tab') {
    closeMenus();
  }
}

function handleMoreCommand(command) {
  switch (command) {
    case 'new':
      newDocument();
      break;
    case 'open':
      openFile();
      break;
    case 'open-folder':
      openFolder();
      break;
    case 'save-as':
      saveDocument({ saveAs: true });
      break;
    case 'shortcuts':
      showShortcuts();
      break;
    default:
      break;
  }
}

/* --------------------------------------------------------------------------
   Global keyboard map
   -------------------------------------------------------------------------- */

function handleGlobalKeyDown(event) {
  if (event.defaultPrevented || event.isComposing) return;
  if (document.querySelector('dialog[open]')) return;

  if (event.key === 'F5') {
    event.preventDefault();
    return;
  }

  const primary = event.ctrlKey || event.metaKey;
  if (!primary || event.altKey) {
    if (event.key === 'Escape') closeMenus({ restoreFocus: true });
    return;
  }

  const key = event.key.toLowerCase();
  const editorFocused = document.activeElement === dom.editor;

  if (event.shiftKey) {
    if (key === 'o') {
      event.preventDefault();
      openFolder();
      return;
    }
    if (key === 's') {
      event.preventDefault();
      saveDocument({ saveAs: true });
      return;
    }
    if (key === 'b') {
      event.preventDefault();
      toggleSidebar();
      return;
    }
    if (key === 'e' && editorFocused) {
      event.preventDefault();
      editor.format('code-block');
      editor.focus({ preventScroll: true });
      return;
    }
  }

  if (event.code === 'Backslash' || event.key === '\\') {
    event.preventDefault();
    setView('split', { focus: true });
    return;
  }

  if (event.code === 'Digit1' || event.key === '1') {
    event.preventDefault();
    setView('editor', { focus: true });
    return;
  }

  if (event.code === 'Digit2' || event.key === '2') {
    event.preventDefault();
    setView('reader', { focus: true });
    return;
  }

  if (key === 'n') {
    event.preventDefault();
    newDocument();
    return;
  }

  if (key === 'o' && !event.shiftKey) {
    event.preventDefault();
    openFile();
    return;
  }

  if (key === 's' && !event.shiftKey) {
    event.preventDefault();
    saveDocument();
    return;
  }

  if (event.code === 'Slash' || event.key === '/') {
    event.preventDefault();
    showShortcuts();
    return;
  }

  if (key === 'b') {
    event.preventDefault();
    if (editorFocused) editor.format('bold');
    else toggleSidebar();
    return;
  }

  if (editorFocused) {
    if (key === 'i') {
      event.preventDefault();
      editor.format('italic');
      return;
    }
    if (key === 'k') {
      event.preventDefault();
      editor.format('link');
      return;
    }
    if (key === 'e') {
      event.preventDefault();
      editor.format('inline-code');
      return;
    }
  }

  if (key === 'r' && !event.shiftKey) {
    // Reloading would discard an unsaved draft. Keep the workspace safe.
    event.preventDefault();
  }
}

/* --------------------------------------------------------------------------
   Drag and drop
   -------------------------------------------------------------------------- */

function dragContainsFiles(event) {
  const types = event.dataTransfer?.types;
  if (!types) return false;
  return [...types].includes('Files');
}

function showDropOverlay() {
  dom.dropOverlay.hidden = false;
  dom.dropOverlay.setAttribute('aria-hidden', 'false');
}

function hideDropOverlay() {
  state.dragDepth = 0;
  dom.dropOverlay.hidden = true;
  dom.dropOverlay.setAttribute('aria-hidden', 'true');
}

function handleDragEnter(event) {
  if (!dragContainsFiles(event)) return;
  event.preventDefault();
  state.dragDepth += 1;
  showDropOverlay();
}

function handleDragOver(event) {
  if (!dragContainsFiles(event)) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  if (dom.dropOverlay.hidden) showDropOverlay();
}

function handleDragLeave(event) {
  if (!dragContainsFiles(event) && state.dragDepth === 0) return;
  state.dragDepth = Math.max(0, state.dragDepth - 1);
  if (state.dragDepth === 0) hideDropOverlay();
}

async function handleDrop(event) {
  if (!dragContainsFiles(event)) return;
  event.preventDefault();
  hideDropOverlay();

  const files = [...(event.dataTransfer?.files || [])];
  if (files.length === 0) return;

  if (files.length > 1) {
    showToast(`Opening the first of ${files.length} dropped items.`);
  }

  const targetPath = api?.files?.getPathForFile(files[0]);
  if (!targetPath) {
    showToast('The dropped file could not be located.', 'error');
    return;
  }

  try {
    const result = await api.files.openPath(targetPath);

    if (result.canceled) return;

    if (result.kind === 'folder') {
      applyOpenedFolder(result.folder, { resetExpanded: true });
      return;
    }

    if (!(await ensureSaved())) return;
    if (result.file) loadOpenedFile(result.file);
  } catch (error) {
    showToast(friendlyError(error, 'The dropped item could not be opened.'), 'error');
  }
}

/* --------------------------------------------------------------------------
   Event wiring
   -------------------------------------------------------------------------- */

function bindEvents() {
  dom.viewSwitcher.addEventListener('click', (event) => {
    const button = event.target.closest('[data-view]');
    if (!button) return;
    setView(button.dataset.view);
  });

  dom.toggleSidebarBtn.addEventListener('click', toggleSidebar);

  dom.themeToggle.addEventListener('click', () => {
    setTheme(state.theme === 'light' ? 'dark' : 'light');
  });

  dom.syncToggle.addEventListener('click', () => {
    setSyncScroll(!state.syncScroll, { notify: true });
  });

  dom.saveBtn.addEventListener('click', (event) => {
    saveDocument({ saveAs: event.shiftKey });
  });

  dom.formatToolbar.querySelectorAll('[data-format]').forEach((button) => {
    if (button.dataset.tooltip && !button.title) button.title = button.dataset.tooltip;
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', () => {
      editor.format(button.dataset.format);
      editor.focus({ preventScroll: true });
    });
  });

  dom.exportBtn.addEventListener('click', () => toggleMenu(dom.exportBtn, dom.exportMenu));
  dom.moreBtn.addEventListener('click', () => toggleMenu(dom.moreBtn, dom.moreMenu));

  dom.exportBtn.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      openMenu(dom.exportBtn, dom.exportMenu);
    }
  });
  dom.moreBtn.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      openMenu(dom.moreBtn, dom.moreMenu);
    }
  });

  dom.exportMenu.addEventListener('keydown', (event) =>
    handleMenuKeyDown(event, dom.exportBtn, dom.exportMenu),
  );
  dom.moreMenu.addEventListener('keydown', (event) =>
    handleMenuKeyDown(event, dom.moreBtn, dom.moreMenu),
  );

  dom.exportMenu.querySelectorAll('[data-export]').forEach((button) => {
    button.addEventListener('click', () => {
      const kind = button.dataset.export;
      closeMenus();
      exportDocument(kind);
    });
  });

  dom.moreMenu.querySelectorAll('[data-command]').forEach((button) => {
    button.addEventListener('click', () => {
      const command = button.dataset.command;
      closeMenus();
      handleMoreCommand(command);
    });
  });

  dom.previewScroll.addEventListener('scroll', handlePreviewScroll, { passive: true });
  dom.preview.addEventListener('click', handlePreviewClick);

  dom.backToTopBtn.addEventListener('click', () => {
    dom.previewScroll.scrollTo({
      top: 0,
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    });
  });

  dom.splitHandle.addEventListener('pointerdown', startSplitDrag);
  dom.splitHandle.addEventListener('keydown', handleSplitKeyDown);
  dom.splitHandle.addEventListener('dblclick', () => {
    applySplitRatio(50, { persist: true });
    updatePreviewChrome();
  });

  document.querySelectorAll('[data-window-action]').forEach((button) => {
    button.addEventListener('click', () => {
      const action = button.dataset.windowAction;
      if (action === 'minimize') api?.window?.minimize();
      if (action === 'maximize') api?.window?.toggleMaximize();
      if (action === 'close') api?.window?.close();
    });
  });

  dom.titlebar.addEventListener('dblclick', (event) => {
    if (event.target.closest('button, a, input, .menu, .menu-wrap, .view-switcher')) return;
    api?.window?.toggleMaximize();
  });

  dom.unsavedCancelBtn.addEventListener('click', () => settleUnsaved('cancel'));
  dom.unsavedDiscardBtn.addEventListener('click', () => settleUnsaved('discard'));
  dom.unsavedSaveBtn.addEventListener('click', () => settleUnsaved('save'));
  dom.unsavedDialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    settleUnsaved('cancel');
  });

  dom.closeShortcutsBtn.addEventListener('click', () => dom.shortcutsDialog.close());
  dom.shortcutsDialog.addEventListener('click', (event) => {
    if (event.target === dom.shortcutsDialog) dom.shortcutsDialog.close();
  });

  document.addEventListener('pointerdown', (event) => {
    if (!event.target.closest('.menu-wrap')) closeMenus();
  });

  document.addEventListener('keydown', handleGlobalKeyDown);

  window.addEventListener('dragenter', handleDragEnter);
  window.addEventListener('dragover', handleDragOver);
  window.addEventListener('dragleave', handleDragLeave);
  window.addEventListener('drop', handleDrop);
  window.addEventListener('blur', hideDropOverlay);

  window.addEventListener('resize', () => {
    updatePreviewChrome();
    scrollSync.refresh();
  });

  api?.window?.onMaximizedChange((maximized) => updateMaximizeIcon(Boolean(maximized)));
  api?.window?.onCloseRequested(() => {
    handleCloseRequest();
  });
}

/* --------------------------------------------------------------------------
   Optional smoke-test bridge (only mounted with ?smoke-test=1)
   -------------------------------------------------------------------------- */

function installSmokeTestBridge() {
  if (!new URLSearchParams(window.location.search).has('smoke-test')) return;

  window.__MS_TEST__ = {
    getState: () => ({
      view: state.view,
      theme: state.theme,
      docName: state.docName,
      dirty: state.dirty,
      outlineCount: state.outline.length,
      currentFile: state.currentFile?.path || null,
      sidebarOpen: state.sidebarOpen,
      wordCount: countWords(editor.getValue()),
    }),
    setContent: (text) => {
      editor.setValue(String(text));
      handleEditorInput();
    },
    setView: (view) => setView(view),
    setTheme: (theme) => setTheme(theme),
    setSidebarOpen: (open) => setSidebarOpen(open),
    flushRender: () => {
      window.clearTimeout(state.renderTimer);
      renderNow();
    },
    async openPath(targetPath) {
      const result = await api.files.openPath(targetPath);

      if (result.kind === 'folder') {
        applyOpenedFolder(result.folder, { resetExpanded: true, notify: false });
      } else if (result.file) {
        loadOpenedFile(result.file, { focus: false });
      }

      return result;
    },
    resetToWelcome: () => {
      state.currentFile = null;
      state.docName = 'Welcome.md';
      state.savedContent = WELCOME_MARKDOWN;
      editor.setValue(WELCOME_MARKDOWN);
      state.dirty = false;
      sidebar.setActiveFile(null);
      updateDocumentChrome();
      syncDirtyState();
      updateWordStats();
      renderNow();
    },
    exportTo: async (kind, targetPath) => {
      renderNow();
      const title = baseDocumentName(state.currentFile?.name || state.docName);
      const html = await buildExportDocument({ title, contentElement: dom.preview });
      const payload = { html, title, suggestedName: title, targetPath };
      return kind === 'pdf' ? api.files.exportPdf(payload) : api.files.exportHtml(payload);
    },
  };
}

/* ==========================================================================
   Bootstrap
   ========================================================================== */

function initialise() {
  bindEvents();

  setTheme(state.theme, { persist: false });
  setSidebarOpen(state.sidebarOpen, { persist: false });
  applySplitRatio(state.splitRatio);
  setSyncScroll(state.syncScroll, { persist: false });
  setView(state.view, { persist: false });

  sidebar.setFolder(null);
  editor.setValue(WELCOME_MARKDOWN);
  state.savedContent = WELCOME_MARKDOWN;
  state.dirty = false;

  updateDocumentChrome();
  syncDirtyState();
  updateWordStats();
  renderNow();

  api?.window
    ?.isMaximized()
    .then((maximized) => updateMaximizeIcon(Boolean(maximized)))
    .catch(() => {});

  installSmokeTestBridge();

  window.__MS_READY__ = true;
  document.documentElement.dataset.ready = 'true';
}

initialise();
