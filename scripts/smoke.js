'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check, timeout = 12000, interval = 100) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeout) {
    if (await check()) return true;
    await wait(interval);
  }
  return false;
}

async function createSmokeVault(artifactsDir) {
  const vaultDir = path.join(artifactsDir, 'Field Notes');
  await fs.rm(vaultDir, { recursive: true, force: true });
  await fs.mkdir(path.join(vaultDir, 'Field Notes'), { recursive: true });
  await fs.mkdir(path.join(vaultDir, 'Archive'), { recursive: true });

  await fs.writeFile(
    path.join(vaultDir, 'Reading list.md'),
    `# Reading list\n\nA slow pile of good sentences.\n\n- [x] The Creative Act — Rick Rubin\n- [ ] The Shape of Design — Frank Chimero\n- [ ] Understanding Comics — Scott McCloud\n\n> Collect fewer things. Return to them more often.\n`,
    'utf8',
  );

  await fs.writeFile(
    path.join(vaultDir, 'Field Notes', 'Quiet interfaces.md'),
    `# Quiet interfaces\n\nGood software lowers its voice.\n\n## Principles\n\n| Principle | Why it matters |\n| --- | --- |\n| One clear action | Momentum beats options |\n| Local first | The file outlives the app |\n| Visible state | Trust grows in quiet feedback |\n\n### A small rule\n\nRemove one control before adding another.\n`,
    'utf8',
  );

  await fs.writeFile(
    path.join(vaultDir, 'Field Notes', 'Capturing light.md'),
    `# Capturing light\n\nMorning notes, December.\n\n## 07:42\n\nThe window is blue. The coffee is still too hot. Write first, edit later.\n\n> Attention is the beginning of devotion.\n`,
    'utf8',
  );

  await fs.writeFile(
    path.join(vaultDir, 'Archive', 'Old ideas.md'),
    `# Old ideas\n\nSome thoughts are seeds. Some are compost.\n\n- Keep the useful fragments\n- Let the rest return to the soil\n`,
    'utf8',
  );

  return vaultDir;
}

async function runSmokeTest(win, { appDir, artifactsDir = path.join(appDir, 'artifacts') }) {
  await fs.mkdir(artifactsDir, { recursive: true });
  const vaultDir = await createSmokeVault(artifactsDir);

  win.setSize(1440, 900);
  win.center();

  const consoleErrors = [];
  win.webContents.on('console-message', (event, legacyLevel, legacyMessage, line, sourceId) => {
    const level =
      event?.level ||
      (legacyLevel === 3 ? 'error' : legacyLevel === 2 ? 'warning' : 'info');
    const message = event?.message || legacyMessage;
    if (level === 'error') {
      consoleErrors.push({
        message,
        line: event?.lineNumber ?? line,
        sourceId: event?.sourceId ?? sourceId,
      });
    }
  });

  let rendererGone = false;
  win.webContents.on('render-process-gone', () => {
    rendererGone = true;
  });

  let stage = 'bootstrap';
  function setStage(name) {
    stage = name;
    console.log(`[smoke] ${name}`);
  }

  const evaluate = async (script) => {
    try {
      return await win.webContents.executeJavaScript(script, true);
    } catch (error) {
      console.error(`[smoke] Renderer evaluation failed during "${stage}"`);
      console.error(`[smoke] Script: ${String(script).slice(0, 900)}`);
      throw error;
    }
  };
  const checks = [];
  const screenshots = [];
  const exportArtifacts = {};
  const savedArtifacts = {};

  function check(name, pass, detail = '') {
    checks.push({ name, pass: Boolean(pass), detail });
    return Boolean(pass);
  }

  async function capture(name) {
    const image = await win.webContents.capturePage();
    await fs.writeFile(path.join(artifactsDir, name), image.toPNG());
    screenshots.push(name);
  }

  setStage('waiting for renderer');
  const ready = await waitFor(() => evaluate('Boolean(window.__MS_READY__)'));
  if (!ready) throw new Error('The renderer never signalled readiness.');

  await evaluate('document.fonts.ready.then(() => true)');
  await wait(650);

  setStage('initial renderer checks');
  const initial = await evaluate('window.__MS_TEST__.getState()');
  const fontsLoaded = await evaluate(`({
    inter: document.fonts.check('14px "Inter Variable"'),
    mono: document.fonts.check('14px "JetBrains Mono Variable"')
  })`);

  check('Welcome document renders an outline', initial.outlineCount >= 5, `${initial.outlineCount} headings`);
  check('UI and monospace fonts load', fontsLoaded.inter && fontsLoaded.mono, JSON.stringify(fontsLoaded));
  check('Default view is split', initial.view === 'split', initial.view);
  check('Default theme is dark', initial.theme === 'dark', initial.theme);
  check('Welcome word count is computed', initial.wordCount > 100, `${initial.wordCount} words`);

  /* Sanitisation and render pipeline ------------------------------------- */

  setStage('sanitisation');
  const malicious = `# Sanitized document

<script>window.__MS_XSS__ = true;</script>

<img src="x" onerror="window.__MS_XSS__ = true">

- [x] A safe task

\`\`\`js
const comparison = 1 < 2;
console.log(comparison);
\`\`\`
`;

  await evaluate(`window.__MS_TEST__.setContent(${JSON.stringify(malicious)}); true;`);
  await wait(400);

  const sanitized = await evaluate(`({
    scripts: document.querySelectorAll('#preview script').length,
    handlers: document.querySelectorAll('#preview [onerror]').length,
    xss: Boolean(window.__MS_XSS__),
    tasks: document.querySelectorAll('#preview input[type="checkbox"]').length,
    highlighted: document.querySelectorAll('#preview pre code.hljs').length,
    heading: document.querySelector('#preview h1')?.textContent || '',
    copyButtons: document.querySelectorAll('#preview .code-block__copy').length
  })`);

  check('Custom script tags are removed', sanitized.scripts === 0, `${sanitized.scripts} scripts`);
  check('Inline event handlers are removed', sanitized.handlers === 0, `${sanitized.handlers} handlers`);
  check('No injected script executed', sanitized.xss === false, String(sanitized.xss));
  check('Task list checkboxes survive sanitisation', sanitized.tasks === 1, `${sanitized.tasks} checkboxes`);
  check('Code blocks are syntax highlighted', sanitized.highlighted === 1, `${sanitized.highlighted} blocks`);
  check('Code copy control is created', sanitized.copyButtons === 1, `${sanitized.copyButtons} buttons`);
  check('Headings render', sanitized.heading === 'Sanitized document', sanitized.heading);

  const copyResult = await evaluate(`(async () => {
    const button = document.querySelector('#preview .code-block__copy');
    if (!button) return { text: 'missing', label: 'missing' };
    button.click();
    await new Promise((resolve) => setTimeout(resolve, 280));
    return { text: button.textContent, label: button.getAttribute('aria-label') };
  })()`);
  check('Copy code control reports success', copyResult.text === 'Copied', JSON.stringify(copyResult));

  /* Editor behaviors ------------------------------------------------------ */

  setStage('editor behaviours');
  const editorBehavior = await evaluate(`(() => {
    const ta = document.getElementById('editor');
    const results = {};

    ta.focus();
    ta.value = 'hello world';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.setSelectionRange(0, 5);
    document.querySelector('[data-format="bold"]').click();
    results.bold = ta.value;

    ta.value = '';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.focus();
    ta.setSelectionRange(0, 0);
    ta.dispatchEvent(new KeyboardEvent('keydown', {
      key: '(',
      code: 'Digit9',
      bubbles: true,
      cancelable: true
    }));
    results.paired = ta.value;
    results.pairCaret = ta.selectionStart;

    ta.value = 'hello';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.focus();
    ta.setSelectionRange(0, 0);
    ta.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Tab',
      code: 'Tab',
      bubbles: true,
      cancelable: true
    }));
    results.tabbed = ta.value;

    ta.value = '- item';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
    ta.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter',
      code: 'Enter',
      bubbles: true,
      cancelable: true
    }));
    results.listContinued = ta.value;

    return results;
  })()`);

  check('Bold formatting wraps the selection', editorBehavior.bold === '**hello** world', editorBehavior.bold);
  check('Brackets auto-close', editorBehavior.paired === '()', editorBehavior.paired);
  check('Pairing leaves the caret inside', editorBehavior.pairCaret === 1, String(editorBehavior.pairCaret));
  check('Tab inserts two spaces', editorBehavior.tabbed === '  hello', JSON.stringify(editorBehavior.tabbed));
  check(
    'Enter continues a Markdown list',
    editorBehavior.listContinued === '- item\n- ',
    JSON.stringify(editorBehavior.listContinued),
  );

  /* View and theme -------------------------------------------------------- */

  setStage('view and theme');
  const viewState = await evaluate(`(async () => {
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    window.__MS_TEST__.setView('reader');
    const readerMode = document.getElementById('workspace').dataset.view;
    const editorHidden = getComputedStyle(document.getElementById('editorPane')).display === 'none';
    window.__MS_TEST__.setView('editor');
    const writerMode = document.getElementById('workspace').dataset.view;
    const previewHidden = getComputedStyle(document.getElementById('previewPane')).display === 'none';
    window.__MS_TEST__.setView('split');
    window.__MS_TEST__.setTheme('light');
    await wait(500);
    const light = document.documentElement.dataset.theme;
    const storedLight = localStorage.getItem('ms:theme');
    const lightBackground = getComputedStyle(document.body).backgroundColor;
    const lightSidebar = getComputedStyle(document.getElementById('sidebar')).backgroundColor;
    window.__MS_TEST__.setTheme('dark');
    await wait(500);
    const dark = document.documentElement.dataset.theme;
    const darkBackground = getComputedStyle(document.body).backgroundColor;
    const darkTitlebar = getComputedStyle(document.getElementById('titlebar')).backgroundColor;
    return {
      readerMode, editorHidden, writerMode, previewHidden,
      light, storedLight, lightBackground, lightSidebar,
      dark, darkBackground, darkTitlebar
    };
  })()`);

  check('Reader mode hides the editor', viewState.readerMode === 'reader' && viewState.editorHidden, JSON.stringify(viewState));
  check('Writer mode hides the preview', viewState.writerMode === 'editor' && viewState.previewHidden, JSON.stringify(viewState));
  check('Theme switches to light', viewState.light === 'light', viewState.light);
  check('Theme choice is persisted', viewState.storedLight === 'light', String(viewState.storedLight));
  check('Theme switches back to dark', viewState.dark === 'dark', viewState.dark);
  check('Alabaster background is applied', viewState.lightBackground === 'rgb(252, 252, 253)', viewState.lightBackground);
  check('Light sidebar surface is applied', viewState.lightSidebar === 'rgb(243, 244, 246)', viewState.lightSidebar);
  check('Obsidian background is applied', viewState.darkBackground === 'rgb(15, 17, 23)', viewState.darkBackground);
  check('Obsidian titlebar surface is applied', viewState.darkTitlebar === 'rgb(22, 25, 34)', viewState.darkTitlebar);

  /* Folder navigation ----------------------------------------------------- */

  setStage('folder navigation');
  const folderResult = await evaluate(`window.__MS_TEST__.openPath(${JSON.stringify(vaultDir)})`);
  await wait(350);

  const folderState = await evaluate(`({
    rows: document.querySelectorAll('#fileTree .tree-row').length,
    folderName: document.getElementById('folderName').textContent,
    fileCount: document.getElementById('folderCount').textContent,
    sidebarVisible: !document.getElementById('appShell').classList.contains('is-sidebar-collapsed')
  })`);

  check('Folder opens in the explorer', folderResult?.kind === 'folder', folderResult?.kind || 'none');
  check('Folder tree renders files', folderState.rows >= 4, `${folderState.rows} rows`);
  check('Folder title is shown', folderState.folderName === 'Field Notes', folderState.folderName);
  check('Sidebar opens with the folder', folderState.sidebarVisible === true, String(folderState.sidebarVisible));

  const searchState = await evaluate(`(() => {
    const input = document.getElementById('fileSearch');
    input.value = 'quiet';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const filteredText = document.getElementById('fileTree').innerText;
    const filteredRows = document.querySelectorAll('#fileTree .tree-row').length;
    document.getElementById('clearSearchBtn').click();
    const clearedRows = document.querySelectorAll('#fileTree .tree-row').length;
    return {
      filteredText,
      filteredRows,
      clearedRows,
      missingFiltered: !filteredText.includes('Quiet interfaces.md'),
      excludedOldIdea: !filteredText.includes('Old ideas.md')
    };
  })()`);

  check('File filter finds nested Markdown', !searchState.missingFiltered, searchState.filteredText.slice(0, 120));
  check('File filter excludes non-matches', searchState.excludedOldIdea, String(searchState.clearedRows));
  check('Clearing the filter restores files', searchState.clearedRows >= 4, `${searchState.clearedRows} rows`);

  const targetFilePath = path.join(vaultDir, 'Field Notes', 'Quiet interfaces.md');
  const fileResult = await evaluate(`window.__MS_TEST__.openPath(${JSON.stringify(targetFilePath)})`);
  await wait(350);
  const openedFileState = await evaluate(`({
    docName: document.getElementById('documentName').textContent,
    fileStatus: document.getElementById('fileStatus').textContent,
    heading: document.querySelector('#preview h1')?.textContent || '',
    dirtyDot: document.getElementById('dirtyDot').classList.contains('is-visible'),
    activeTreePath: document.querySelector('#fileTree .tree-row.is-active')?.dataset.path || '',
    state: window.__MS_TEST__.getState()
  })`);

  check('A file opens from the folder', fileResult?.kind === 'file', fileResult?.kind || 'none');
  check('Opened file name is shown', openedFileState.docName === 'Quiet interfaces.md', openedFileState.docName);
  check('Opened file content renders', openedFileState.heading === 'Quiet interfaces', openedFileState.heading);
  check('Opened file starts clean', openedFileState.state.dirty === false, String(openedFileState.state.dirty));
  check('Explorer marks the active file', openedFileState.activeTreePath === targetFilePath, openedFileState.activeTreePath);

  /* Save and export pipelines -------------------------------------------- */

  setStage('save pipeline');
  const savePath = path.join(artifactsDir, 'smoke-save.md');
  await fs.rm(savePath, { force: true });
  const savedContent = '# Saved by smoke test\n\nPlain text, written through the preload bridge.\n';
  const saveResult = await evaluate(
    `window.markdownStudio.files.save(${JSON.stringify({ filePath: savePath, content: savedContent })})`,
  );
  const savedOnDisk = await fs.readFile(savePath, 'utf8').catch(() => '');
  check('IPC save writes Markdown to disk', saveResult?.file?.path === savePath, saveResult?.file?.path || 'none');
  check('Saved file content matches', savedOnDisk === savedContent, `${savedOnDisk.length} bytes`);
  savedArtifacts.markdown = path.relative(appDir, savePath);

  await evaluate(`
    window.__MS_TEST__.resetToWelcome();
    window.__MS_TEST__.setView('split');
    window.__MS_TEST__.setTheme('dark');
    window.__MS_TEST__.setSidebarOpen(true);
    document.getElementById('filesTab').click();
    true;
  `);
  await wait(650);

  setStage('export pipeline');
  const htmlExportPath = path.join(artifactsDir, 'smoke-export.html');
  const pdfExportPath = path.join(artifactsDir, 'smoke-export.pdf');
  await fs.rm(htmlExportPath, { force: true });
  await fs.rm(pdfExportPath, { force: true });

  const htmlExportResult = await evaluate(
    `window.__MS_TEST__.exportTo('html', ${JSON.stringify(htmlExportPath)})`,
  );
  const pdfExportResult = await evaluate(
    `window.__MS_TEST__.exportTo('pdf', ${JSON.stringify(pdfExportPath)})`,
  );

  const htmlContents = await fs.readFile(htmlExportPath, 'utf8').catch(() => '');
  const pdfBuffer = await fs.readFile(pdfExportPath).catch(() => Buffer.alloc(0));

  check('HTML export completes', htmlExportResult?.canceled === false, JSON.stringify(htmlExportResult));
  check('HTML export is standalone', htmlContents.includes('data:font/woff2;base64,') && htmlContents.includes('<article class="markdown-body">'));
  check('HTML export includes rendered headings', htmlContents.includes('A quieter place to write'), `${htmlContents.length} bytes`);
  check('PDF export completes', pdfExportResult?.canceled === false, JSON.stringify(pdfExportResult));
  check('PDF export has a PDF signature', pdfBuffer.subarray(0, 5).toString() === '%PDF-', `${pdfBuffer.length} bytes`);
  check('PDF export is nontrivial in size', pdfBuffer.length > 20_000, `${pdfBuffer.length} bytes`);

  exportArtifacts.html = path.relative(appDir, htmlExportPath);
  exportArtifacts.pdf = path.relative(appDir, pdfExportPath);
  exportArtifacts.htmlBytes = htmlContents.length;
  exportArtifacts.pdfBytes = pdfBuffer.length;

  /* Keyboard shortcuts --------------------------------------------------- */

  setStage('keyboard shortcuts');
  const keyboardState = await evaluate(`(async () => {
    const press = (key, code, options = {}) => {
      document.dispatchEvent(new KeyboardEvent('keydown', {
        key,
        code,
        bubbles: true,
        cancelable: true,
        ctrlKey: true,
        ...options
      }));
    };
    const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));
    const backslash = String.fromCharCode(92);

    press('1', 'Digit1');
    await nextFrame();
    const editorMode = document.getElementById('workspace').dataset.view;

    press('2', 'Digit2');
    await nextFrame();
    const readerMode = document.getElementById('workspace').dataset.view;

    press(backslash, 'Backslash');
    await nextFrame();
    const splitMode = document.getElementById('workspace').dataset.view;

    press('B', 'KeyB', { shiftKey: true });
    await nextFrame();
    const collapsed = document.getElementById('appShell').classList.contains('is-sidebar-collapsed');
    press('B', 'KeyB', { shiftKey: true });
    await nextFrame();
    const reopened = !document.getElementById('appShell').classList.contains('is-sidebar-collapsed');

    return { editorMode, readerMode, splitMode, collapsed, reopened };
  })()`);

  check('Ctrl+1 switches to editor', keyboardState.editorMode === 'editor', keyboardState.editorMode);
  check('Ctrl+2 switches to reader', keyboardState.readerMode === 'reader', keyboardState.readerMode);
  check('Ctrl+\\ switches to split', keyboardState.splitMode === 'split', keyboardState.splitMode);
  check('Ctrl+Shift+B collapses the sidebar', keyboardState.collapsed === true, String(keyboardState.collapsed));
  check('Ctrl+Shift+B reopens the sidebar', keyboardState.reopened === true, String(keyboardState.reopened));

  /* Unsaved-work guard ---------------------------------------------------- */

  setStage('unsaved guard');
  await evaluate(
    `window.__MS_TEST__.setContent(${JSON.stringify('# Dirty draft\n\nDo not lose this line.')}); true;`,
  );
  await wait(250);

  const unsavedState = await evaluate(`(async () => {
    document.getElementById('moreBtn').click();
    await new Promise((resolve) => setTimeout(resolve, 80));
    document.querySelector('[data-command="new"]').click();
    await new Promise((resolve) => setTimeout(resolve, 180));

    const dialog = document.getElementById('unsavedDialog');
    const opened = dialog.open;
    const description = document.getElementById('unsavedDescription').textContent;

    document.getElementById('unsavedCancelBtn').click();
    await new Promise((resolve) => setTimeout(resolve, 120));

    return {
      opened,
      description,
      closed: !dialog.open,
      contentPreserved: document.getElementById('editor').value.includes('Do not lose this line.'),
      docName: document.getElementById('documentName').textContent
    };
  })()`);

  check('Unsaved changes open a guard dialog', unsavedState.opened === true, String(unsavedState.opened));
  check('Unsaved guard explains the state', unsavedState.description.includes('has edits'), unsavedState.description);
  check('Cancel closes the guard', unsavedState.closed === true, String(unsavedState.closed));
  check('Unsaved guard names the draft', unsavedState.description.includes('Welcome.md'), unsavedState.description);
  check('Cancel preserves the draft', unsavedState.contentPreserved === true, unsavedState.docName);

  /* Layout audit ---------------------------------------------------------- */

  await evaluate(`
    window.__MS_TEST__.resetToWelcome();
    window.__MS_TEST__.setView('split');
    window.__MS_TEST__.setTheme('dark');
    window.__MS_TEST__.setSidebarOpen(true);
    document.getElementById('filesTab').click();
    true;
  `);
  await wait(600);

  setStage('layout audit');
  const layout = await evaluate(`(() => {
    const rect = (selector) => {
      const node = document.querySelector(selector);
      if (!node) return null;
      const box = node.getBoundingClientRect();
      return {
        x: Math.round(box.x),
        y: Math.round(box.y),
        left: Math.round(box.left),
        width: Math.round(box.width),
        height: Math.round(box.height),
        right: Math.round(box.right),
        bottom: Math.round(box.bottom)
      };
    };

    const overflow = (selector) => {
      const node = document.querySelector(selector);
      if (!node) return null;
      return {
        scrollWidth: node.scrollWidth,
        clientWidth: node.clientWidth,
        scrollHeight: node.scrollHeight,
        clientHeight: node.clientHeight
      };
    };

    const buttonsWithoutNames = [...document.querySelectorAll('button')]
      .filter((button) => !(button.getAttribute('aria-label') || button.textContent.trim() || button.getAttribute('title')))
      .map((button) => button.outerHTML.slice(0, 120));

    const parseRgb = (value) => (value.match(/[\\d.]+/g) || []).slice(0, 3).map(Number);
    const luminance = (color) => {
      const channels = parseRgb(color).map((channel) => {
        const normalized = channel / 255;
        return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
    };
    const contrast = (foreground, background) => {
      const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
      return (lighter + 0.05) / (darker + 0.05);
    };
    const styleColor = (selector) => getComputedStyle(document.querySelector(selector)).color;
    const styleBg = (selector) => getComputedStyle(document.querySelector(selector)).backgroundColor;

    return {
      contrasts: {
        statusbar: contrast(styleColor('.statusbar'), styleBg('.statusbar')),
        inactiveTab: contrast(styleColor('#outlineTab'), styleBg('#sidebar')),
        documentMeta: contrast(styleColor('#documentMeta'), styleBg('#titlebar')),
        preview: contrast(styleColor('#preview'), styleBg('#previewPane')),
        readingTime: contrast(styleColor('#readingTime'), styleBg('.statusbar'))
      },
      viewport: { width: window.innerWidth, height: window.innerHeight },
      titlebar: rect('#titlebar'),
      statusbar: rect('.statusbar'),
      sidebar: rect('#sidebar'),
      workspace: rect('#workspace'),
      editorPane: rect('#editorPane'),
      previewPane: rect('#previewPane'),
      toolbar: rect('#formatToolbar'),
      toolbarScroll: (() => {
        const node = document.querySelector('.format-toolbar__scroll');
        return { scrollWidth: node.scrollWidth, clientWidth: node.clientWidth };
      })(),
      viewSwitcher: rect('#viewSwitcher'),
      titlebarLeft: rect('.titlebar__left'),
      titlebarRight: rect('.titlebar__right'),
      documentRoot: overflow('html'),
      titlebarOverflow: overflow('#titlebar'),
      statusbarOverflow: overflow('.statusbar'),
      sidebarOverflow: overflow('#sidebar'),
      previewOverflow: overflow('#previewScroll'),
      article: rect('#preview'),
      articleStyle: {
        maxWidth: getComputedStyle(document.getElementById('preview')).maxWidth,
        lineHeight: getComputedStyle(document.getElementById('preview')).lineHeight,
        fontFamily: getComputedStyle(document.getElementById('preview')).fontFamily,
        ch72: (() => {
          const probe = document.createElement('span');
          probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;width:72ch;font:inherit;font-size:15px;line-height:1.72;';
          document.getElementById('preview').appendChild(probe);
          const width = probe.getBoundingClientRect().width;
          probe.remove();
          return width;
        })()
      },
      hiddenDialogs: [...document.querySelectorAll('dialog')]
        .filter((dialog) => !dialog.open)
        .every((dialog) => getComputedStyle(dialog).display === 'none'),
      buttonsWithoutNames
    };
  })()`);

  check('Viewport matches the requested size', layout.viewport.width === 1440 && layout.viewport.height === 900, JSON.stringify(layout.viewport));
  check('Titlebar uses the expected height', layout.titlebar.height === 48, String(layout.titlebar.height));
  check('Status bar uses the expected height', layout.statusbar.height === 30, String(layout.statusbar.height));
  check('Sidebar uses the expected width', layout.sidebar.width === 276, String(layout.sidebar.width));
  check('Formatting toolbar uses the expected height', layout.toolbar.height === 44, String(layout.toolbar.height));
  check('No page-level horizontal overflow', layout.documentRoot.scrollWidth <= layout.viewport.width, JSON.stringify(layout.documentRoot));
  check('Titlebar has no horizontal overflow', layout.titlebarOverflow.scrollWidth <= layout.titlebarOverflow.clientWidth, JSON.stringify(layout.titlebarOverflow));
  check('Status bar has no horizontal overflow', layout.statusbarOverflow.scrollWidth <= layout.statusbarOverflow.clientWidth, JSON.stringify(layout.statusbarOverflow));
  check('Sidebar has no horizontal overflow', layout.sidebarOverflow.scrollWidth <= layout.sidebarOverflow.clientWidth, JSON.stringify(layout.sidebarOverflow));
  check('Editor and preview are both visible', layout.editorPane.width > 280 && layout.previewPane.width > 280, `${layout.editorPane.width} / ${layout.previewPane.width}`);
  check('Split formatting toolbar fits', layout.toolbarScroll.scrollWidth <= layout.toolbarScroll.clientWidth + 1, JSON.stringify(layout.toolbarScroll));
  check('Titlebar regions do not overlap', layout.titlebarLeft.right <= layout.viewSwitcher.left + 1 && layout.viewSwitcher.right <= layout.titlebarRight.left + 1, JSON.stringify({ left: layout.titlebarLeft, center: layout.viewSwitcher, right: layout.titlebarRight }));
  check('View switcher is centred', Math.abs((layout.viewSwitcher.x + layout.viewSwitcher.width / 2) - layout.viewport.width / 2) <= 2, String(layout.viewSwitcher.x + layout.viewSwitcher.width / 2));
  check('Preview has no horizontal overflow', layout.previewOverflow.scrollWidth <= layout.previewOverflow.clientWidth + 1, JSON.stringify(layout.previewOverflow));
  check('Reading measure uses 72ch', Math.abs(Number.parseFloat(layout.articleStyle.maxWidth) - layout.articleStyle.ch72) <= 1, `${layout.articleStyle.maxWidth} vs ${layout.articleStyle.ch72}px`);
  check('Preview line-height is generous', Number.parseFloat(layout.articleStyle.lineHeight) / 15 >= 1.7, layout.articleStyle.lineHeight);
  check('All buttons expose an accessible name', layout.buttonsWithoutNames.length === 0, String(layout.buttonsWithoutNames.length));
  check('Closed dialogs are not painted', layout.hiddenDialogs === true, String(layout.hiddenDialogs));
  check(
    'Muted interface text meets AA contrast',
    Object.values(layout.contrasts).every((ratio) => ratio >= 4.5),
    JSON.stringify(layout.contrasts),
  );

  setStage('menu audit');
  const menuState = await evaluate(`(async () => {
    const trigger = document.getElementById('exportBtn');
    trigger.click();
    await new Promise((resolve) => requestAnimationFrame(() => resolve()));
    const menu = document.getElementById('exportMenu');
    const box = menu.getBoundingClientRect();
    const open = !menu.hidden;
    const inViewport = box.left >= 0 && box.right <= window.innerWidth && box.top >= 0 && box.bottom <= window.innerHeight;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 60));
    return { open, inViewport, closed: menu.hidden, width: Math.round(box.width), height: Math.round(box.height) };
  })()`);

  check('Export menu opens', menuState.open === true, JSON.stringify(menuState));
  check('Export menu stays inside the viewport', menuState.inViewport === true, JSON.stringify(menuState));
  check('Escape closes the export menu', menuState.closed === true, String(menuState.closed));

  setStage('dialog audit');
  const dialogState = await evaluate(`(async () => {
    document.getElementById('moreBtn').click();
    await new Promise((resolve) => setTimeout(resolve, 70));
    document.querySelector('[data-command="shortcuts"]').click();
    await new Promise((resolve) => setTimeout(resolve, 180));
    const dialog = document.getElementById('shortcutsDialog');
    const box = dialog.getBoundingClientRect();
    const open = dialog.open;
    const inViewport = box.left >= 0 && box.right <= window.innerWidth && box.top >= 0 && box.bottom <= window.innerHeight;
    const closeVisible = !!document.querySelector('#closeShortcutsBtn');
    document.getElementById('closeShortcutsBtn').click();
    await new Promise((resolve) => setTimeout(resolve, 80));
    return { open, inViewport, closeVisible, closed: !dialog.open, width: Math.round(box.width), height: Math.round(box.height) };
  })()`);

  check('Shortcuts dialog opens', dialogState.open === true, JSON.stringify(dialogState));
  check('Shortcuts dialog stays inside the viewport', dialogState.inViewport === true, JSON.stringify(dialogState));
  check('Shortcuts dialog closes', dialogState.closed === true, String(dialogState.closed));

  /* Screenshots ----------------------------------------------------------- */

  await evaluate(`
    window.__MS_TEST__.resetToWelcome();
    window.__MS_TEST__.setView('split');
    window.__MS_TEST__.setTheme('dark');
    window.__MS_TEST__.setSidebarOpen(true);
    document.getElementById('filesTab').click();
    true;
  `);
  await wait(700);
  setStage('screenshots');
  await capture('studio-dark-files.png');

  await evaluate(`document.getElementById('outlineTab').click(); true;`);
  await wait(450);
  await capture('studio-dark-outline.png');

  await evaluate(`
    window.__MS_TEST__.setTheme('light');
    window.__MS_TEST__.setView('reader');
    document.getElementById('outlineTab').click();
    document.getElementById('previewScroll').scrollTop = 0;
    true;
  `);
  await wait(700);
  await capture('studio-light-reader.png');

  await evaluate(`
    window.__MS_TEST__.setTheme('dark');
    window.__MS_TEST__.setView('editor');
    window.__MS_TEST__.setSidebarOpen(false);
    document.getElementById('editor').focus();
    true;
  `);
  await wait(600);
  await capture('studio-dark-writer.png');

  /* Compact layout audit -------------------------------------------------- */

  await evaluate(`
    window.__MS_TEST__.setTheme('dark');
    window.__MS_TEST__.setView('split');
    window.__MS_TEST__.setSidebarOpen(true);
    document.getElementById('filesTab').click();
    true;
  `);
  setStage('compact layout');
  win.setSize(900, 620);
  await wait(650);
  const compactLayout = await evaluate(`(() => {
    const rect = (selector) => {
      const box = document.querySelector(selector).getBoundingClientRect();
      return { left: Math.round(box.left), right: Math.round(box.right), width: Math.round(box.width), height: Math.round(box.height) };
    };
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      left: rect('.titlebar__left'),
      center: rect('#viewSwitcher'),
      right: rect('.titlebar__right'),
      documentRoot: { scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth },
      titlebar: { scrollWidth: document.getElementById('titlebar').scrollWidth, clientWidth: document.getElementById('titlebar').clientWidth },
      statusbar: (() => {
        const node = document.querySelector('.statusbar');
        return { scrollWidth: node.scrollWidth, clientWidth: node.clientWidth };
      })()
    };
  })()`);
  await capture('studio-compact.png');
  win.setSize(1440, 900);
  await wait(600);

  check('Compact viewport fits', compactLayout.viewport.width === 900, JSON.stringify(compactLayout.viewport));
  check('Compact titlebar regions do not overlap', compactLayout.left.right <= compactLayout.center.left + 1 && compactLayout.center.right <= compactLayout.right.left + 1, JSON.stringify(compactLayout));
  check('Compact page has no horizontal overflow', compactLayout.documentRoot.scrollWidth <= compactLayout.viewport.width, JSON.stringify(compactLayout.documentRoot));
  check('Compact titlebar has no overflow', compactLayout.titlebar.scrollWidth <= compactLayout.titlebar.clientWidth, JSON.stringify(compactLayout.titlebar));
  check('Compact status bar has no overflow', compactLayout.statusbar.scrollWidth <= compactLayout.statusbar.clientWidth, JSON.stringify(compactLayout.statusbar));

  win.setSize(880, 580);
  await wait(550);
  const minimumLayout = await evaluate(`(() => {
    const rect = (selector) => {
      const box = document.querySelector(selector).getBoundingClientRect();
      return { left: Math.round(box.left), right: Math.round(box.right), width: Math.round(box.width), height: Math.round(box.height) };
    };
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      left: rect('.titlebar__left'),
      center: rect('#viewSwitcher'),
      right: rect('.titlebar__right'),
      documentRoot: { scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth },
      titlebar: { scrollWidth: document.getElementById('titlebar').scrollWidth, clientWidth: document.getElementById('titlebar').clientWidth },
      statusbar: (() => {
        const node = document.querySelector('.statusbar');
        return { scrollWidth: node.scrollWidth, clientWidth: node.clientWidth };
      })(),
      editor: rect('#editorPane'),
      preview: rect('#previewPane')
    };
  })()`);
  win.setSize(1440, 900);
  await wait(550);

  check('Minimum window viewport fits', minimumLayout.viewport.width === 880 && minimumLayout.viewport.height === 580, JSON.stringify(minimumLayout.viewport));
  check('Minimum titlebar regions do not overlap', minimumLayout.left.right <= minimumLayout.center.left + 1 && minimumLayout.center.right <= minimumLayout.right.left + 1, JSON.stringify(minimumLayout));
  check('Minimum page has no horizontal overflow', minimumLayout.documentRoot.scrollWidth <= minimumLayout.viewport.width, JSON.stringify(minimumLayout.documentRoot));
  check('Minimum titlebar has no overflow', minimumLayout.titlebar.scrollWidth <= minimumLayout.titlebar.clientWidth, JSON.stringify(minimumLayout.titlebar));
  check('Minimum status bar has no overflow', minimumLayout.statusbar.scrollWidth <= minimumLayout.statusbar.clientWidth, JSON.stringify(minimumLayout.statusbar));

  /* Final state & report -------------------------------------------------- */

  await evaluate(`
    window.__MS_TEST__.setTheme('dark');
    window.__MS_TEST__.setView('split');
    window.__MS_TEST__.setSidebarOpen(true);
    document.getElementById('filesTab').click();
    true;
  `);
  await wait(450);

  setStage('final report');
  const sanitizerCspMatches = (entry) =>
    entry.sourceId?.includes('purify.es.mjs') &&
    entry.message?.includes('Executing inline event handler violates');

  const blockedSanitizerCsp = consoleErrors.filter(sanitizerCspMatches);
  const unexpectedConsoleErrors = consoleErrors.filter((entry) => !sanitizerCspMatches(entry));

  check('Renderer process stayed alive', rendererGone === false, String(rendererGone));
  check('No unexpected console errors', unexpectedConsoleErrors.length === 0, JSON.stringify(unexpectedConsoleErrors));

  const failed = checks.filter((item) => !item.pass).length;
  const report = {
    generatedAt: new Date().toISOString(),
    appDir,
    vaultDir,
    passed: checks.length - failed,
    failed,
    checks,
    screenshots,
    exportArtifacts,
    savedArtifacts,
    compactLayout,
    minimumLayout,
    blockedSanitizerCsp,
    consoleErrors,
    unexpectedConsoleErrors,
    finalState: await evaluate('window.__MS_TEST__.getState()'),
  };

  await fs.writeFile(path.join(artifactsDir, 'smoke-report.json'), JSON.stringify(report, null, 2), 'utf8');

  return report;
}

module.exports = { runSmokeTest };
