import { marked } from '../vendor/marked.esm.js';
import DOMPurify from '../vendor/purify.es.mjs';

marked.use({
  gfm: true,
  breaks: true,
  pedantic: false,
});

const SANITIZE_OPTIONS = {
  USE_PROFILES: { html: true },
  ADD_TAGS: [
    'details',
    'summary',
    'figure',
    'figcaption',
    'mark',
    'kbd',
    's',
    'del',
    'ins',
    'input',
    'abbr',
  ],
  ADD_ATTR: [
    'target',
    'rel',
    'align',
    'disabled',
    'checked',
    'type',
    'start',
    'colspan',
    'rowspan',
    'lang',
    'title',
  ],
  FORBID_TAGS: [
    'style',
    'script',
    'iframe',
    'object',
    'embed',
    'form',
    'textarea',
    'select',
    'button',
    'link',
    'meta',
    'base',
    'applet',
    'frame',
    'frameset',
    'video',
    'audio',
    'source',
  ],
  FORBID_ATTR: ['style', 'srcset', 'formaction', 'ping', 'tabindex', 'contenteditable', 'autofocus'],
  ALLOW_DATA_ATTR: false,
};

const LANGUAGE_LABELS = {
  bash: 'Bash',
  c: 'C',
  cpp: 'C++',
  csharp: 'C#',
  css: 'CSS',
  diff: 'Diff',
  dockerfile: 'Dockerfile',
  go: 'Go',
  graphql: 'GraphQL',
  html: 'HTML',
  ini: 'INI',
  java: 'Java',
  javascript: 'JavaScript',
  js: 'JavaScript',
  json: 'JSON',
  jsx: 'JSX',
  kotlin: 'Kotlin',
  less: 'Less',
  lua: 'Lua',
  markdown: 'Markdown',
  md: 'Markdown',
  objectivec: 'Objective-C',
  perl: 'Perl',
  php: 'PHP',
  plaintext: 'Plain text',
  powershell: 'PowerShell',
  python: 'Python',
  py: 'Python',
  ruby: 'Ruby',
  rust: 'Rust',
  scss: 'SCSS',
  shell: 'Shell',
  sql: 'SQL',
  swift: 'Swift',
  text: 'Plain text',
  ts: 'TypeScript',
  tsx: 'TSX',
  typescript: 'TypeScript',
  xml: 'XML',
  yaml: 'YAML',
  yml: 'YAML',
};

/* --------------------------------------------------------------------------
   Source outline extraction
   -------------------------------------------------------------------------- */

function stripHeadingMarkup(value) {
  return value
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/<[^>]*>/g, '')
    .replace(/[*_~]{1,3}/g, '')
    .replace(/\\([\\`*_[\]{}()#+\-.!>])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeHeadingText(value) {
  return value
    .toLocaleLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[.:;,]+$/g, '')
    .trim();
}

export function slugifyHeading(value) {
  const normalized = String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .trim()
    .replace(/[\s_]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');

  return normalized || 'section';
}

export function extractOutline(markdown) {
  if (typeof markdown !== 'string' || !markdown.trim()) return [];

  const lines = markdown.split(/\r?\n/);
  const outline = [];
  let openFence = null;

  lines.forEach((line, index) => {
    const fenceMatch = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (openFence) {
      if (
        fenceMatch &&
        fenceMatch[1][0] === openFence.character &&
        fenceMatch[1].length >= openFence.length
      ) {
        openFence = null;
      }
      return;
    }

    if (fenceMatch) {
      openFence = { character: fenceMatch[1][0], length: fenceMatch[1].length };
      return;
    }

    const headingMatch = line.match(/^\s{0,3}(#{1,3})(?:[ \t]+|$)(.*)$/);
    if (!headingMatch) return;

    let rawText = headingMatch[2].trim();
    rawText = rawText.replace(/[ \t]+#+[ \t]*$/, '').trim();

    const text = stripHeadingMarkup(rawText);
    if (!text) return;

    outline.push({
      level: headingMatch[1].length,
      text,
      line: index + 1,
      id: slugifyHeading(text),
    });
  });

  return outline;
}

/* --------------------------------------------------------------------------
   Rendering
   -------------------------------------------------------------------------- */

function attributeId(element, id) {
  element.setAttribute('id', id);
}

function cleanRenderedHeading(text) {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .replace(/\u00a0/g, ' ')
    .trim();
}

function secureLinks(container) {
  container.querySelectorAll('a[href]').forEach((link) => {
    const href = link.getAttribute('href') || '';

    if (href.startsWith('#')) {
      link.classList.add('anchor-link');
      return;
    }

    if (/^(https?:|mailto:)/i.test(href)) {
      try {
        const parsed = new URL(href);
        if (['http:', 'https:', 'mailto:'].includes(parsed.protocol)) {
          link.setAttribute('target', '_blank');
          link.setAttribute('rel', 'noopener noreferrer nofollow');
          return;
        }
      } catch {
        /* Fall through and disable the unusable link. */
      }
    }

    link.removeAttribute('href');
    link.removeAttribute('target');
    link.setAttribute('title', 'This link type is not supported');
  });
}

function secureImages(container) {
  container.querySelectorAll('img').forEach((image) => {
    const src = image.getAttribute('src') || '';
    if (!/^(https:|data:image\/)/i.test(src)) {
      image.remove();
      return;
    }
    image.setAttribute('loading', 'lazy');
    image.setAttribute('decoding', 'async');
    image.setAttribute('referrerpolicy', 'no-referrer');
  });
}

function hardenMarkup(container) {
  // Marked emits bare task-list inputs. Promote them to semantic classes before
  // filtering so the editorial stylesheet can render them as checklists.
  container.querySelectorAll('input').forEach((input) => {
    const type = (input.getAttribute('type') || '').toLowerCase();
    const listItem = input.closest('li');
    if (type !== 'checkbox' || !listItem) {
      input.remove();
      return;
    }

    input.removeAttribute('tabindex');
    listItem.classList.add('task-list-item');
    const list = listItem.parentElement;
    if (list && (list.tagName === 'UL' || list.tagName === 'OL')) {
      list.classList.add('contains-task-list');
    }
  });

  // IDs are assigned only to rendered headings, preventing raw Markdown from
  // colliding with application IDs. Classes are limited to the few generated
  // by Marked and highlight.js so raw HTML cannot opt into application chrome.
  container.querySelectorAll('[id]').forEach((node) => node.removeAttribute('id'));

  container.querySelectorAll('[class]').forEach((node) => {
    const allowed = [...node.classList].filter(
      (className) =>
        className === 'task-list-item' ||
        className === 'contains-task-list' ||
        className.startsWith('language-') ||
        className.startsWith('lang-'),
    );
    if (allowed.length > 0) node.className = allowed.join(' ');
    else node.removeAttribute('class');
  });

  container.querySelectorAll('[contenteditable], [tabindex], [autofocus]').forEach((node) => {
    node.removeAttribute('contenteditable');
    node.removeAttribute('tabindex');
    node.removeAttribute('autofocus');
  });
}

function inferLanguage(codeElement) {
  const classes = [...codeElement.classList];
  const languageClass = classes.find((name) => name.startsWith('language-'));
  if (languageClass) return languageClass.slice('language-'.length).toLowerCase().trim();

  const highlightLanguage = classes.find((name) => name.startsWith('lang-'));
  if (highlightLanguage) return highlightLanguage.slice('lang-'.length).toLowerCase().trim();

  return '';
}

function highlightCode(codeElement, language) {
  const hljs = window.hljs;
  if (!hljs || !language || !hljs.getLanguage(language)) return;

  try {
    const result = hljs.highlight(codeElement.textContent || '', {
      language,
      ignoreIllegals: true,
    });
    codeElement.innerHTML = result.value;
    codeElement.classList.add('hljs');
  } catch {
    /* Keep the escaped source if a language definition fails. */
  }
}

function createCopyButton() {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'code-block__copy';
  button.setAttribute('aria-label', 'Copy code');
  button.textContent = 'Copy';
  return button;
}

function enhanceCodeBlocks(container) {
  container.querySelectorAll('pre').forEach((pre) => {
    const code = pre.querySelector('code');
    if (!code) return;

    const language = inferLanguage(code);
    highlightCode(code, language);

    const wrapper = document.createElement('div');
    wrapper.className = 'code-block';

    const header = document.createElement('div');
    header.className = 'code-block__header';

    const label = document.createElement('span');
    label.className = 'code-block__lang';
    label.textContent = language
      ? LANGUAGE_LABELS[language] || language.charAt(0).toUpperCase() + language.slice(1)
      : 'Plain text';

    header.append(label, createCopyButton());

    pre.parentNode.insertBefore(wrapper, pre);
    wrapper.append(header, pre);
  });
}

function wrapTables(container) {
  container.querySelectorAll('table').forEach((table) => {
    if (table.parentElement?.classList.contains('table-wrap')) return;
    const wrapper = document.createElement('div');
    wrapper.className = 'table-wrap';
    table.parentNode.insertBefore(wrapper, table);
    wrapper.appendChild(table);
  });
}

function disableTaskCheckboxes(container) {
  container.querySelectorAll('input[type="checkbox"]').forEach((checkbox) => {
    checkbox.disabled = true;
    checkbox.setAttribute('disabled', '');
    checkbox.setAttribute('tabindex', '-1');
  });
}

/**
 * Renders Markdown into sanitized HTML and returns a source-aware outline.
 * @param {string} markdown
 * @returns {{ html: string, outline: Array<{level:number,text:string,line:number|null,id:string}> }}
 */
export function renderMarkdown(markdown) {
  const source = typeof markdown === 'string' ? markdown : '';
  if (!source.trim()) return { html: '', outline: [] };

  const sourceOutline = extractOutline(source);
  const rawHtml = marked.parse(source, { async: false });
  const cleanHtml = DOMPurify.sanitize(rawHtml, SANITIZE_OPTIONS);

  const container = document.createElement('div');
  container.innerHTML = cleanHtml;
  hardenMarkup(container);

  const renderedHeadings = [...container.querySelectorAll('h1, h2, h3')];
  const sourcePool = sourceOutline.map((heading, index) => ({
    ...heading,
    index,
    normalizedText: normalizeHeadingText(heading.text),
    used: false,
  }));

  const usedIds = new Set();
  const outline = [];

  renderedHeadings.forEach((heading) => {
    const level = Number(heading.tagName.slice(1));
    const text = cleanRenderedHeading(heading.textContent);
    if (!text) return;

    const normalized = normalizeHeadingText(text);
    const sourceMatch = sourcePool.find(
      (candidate) =>
        !candidate.used && candidate.level === level && candidate.normalizedText === normalized,
    );

    if (sourceMatch) sourceMatch.used = true;

    const baseId = sourceMatch?.id || slugifyHeading(text);
    let id = baseId;
    let suffix = 2;
    while (usedIds.has(id)) {
      id = `${baseId}-${suffix}`;
      suffix += 1;
    }
    usedIds.add(id);

    attributeId(heading, id);
    outline.push({
      level,
      text,
      line: sourceMatch?.line ?? null,
      id,
    });
  });

  enhanceCodeBlocks(container);
  wrapTables(container);
  disableTaskCheckboxes(container);
  secureLinks(container);
  secureImages(container);

  return {
    html: container.innerHTML,
    outline,
  };
}

/* --------------------------------------------------------------------------
   Standalone export document
   -------------------------------------------------------------------------- */

const FONT_FACES = [
  {
    family: 'Inter Variable',
    file: '../assets/fonts/inter.woff2',
    weight: '100 900',
    style: 'normal',
  },
  {
    family: 'Inter Variable',
    file: '../assets/fonts/inter-italic.woff2',
    weight: '100 900',
    style: 'italic',
  },
  {
    family: 'JetBrains Mono Variable',
    file: '../assets/fonts/jetbrains.woff2',
    weight: '100 800',
    style: 'normal',
  },
];

let exportAssetsPromise = null;

function bufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';

  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }

  return btoa(binary);
}

async function loadExportAssets() {
  if (!exportAssetsPromise) {
    exportAssetsPromise = (async () => {
      const themeUrl = new URL('../styles/theme.css', import.meta.url);
      const markdownUrl = new URL('../styles/markdown.css', import.meta.url);

      const [themeResponse, markdownResponse, ...fontResponses] = await Promise.all([
        fetch(themeUrl),
        fetch(markdownUrl),
        ...FONT_FACES.map((font) => fetch(new URL(font.file, import.meta.url))),
      ]);

      if (!themeResponse.ok || !markdownResponse.ok) {
        throw new Error('Could not prepare export styles.');
      }

      let themeCss = await themeResponse.text();
      const markdownCss = await markdownResponse.text();

      // Remove the app-relative font declarations. The exported file gets
      // self-contained faces so it can travel without the application assets.
      themeCss = themeCss.replace(/@font-face\s*\{[^}]*\}/g, '');

      const fontCss = await Promise.all(
        FONT_FACES.map(async (font, index) => {
          const response = fontResponses[index];
          if (!response.ok) return '';
          const buffer = await response.arrayBuffer();
          const base64 = bufferToBase64(buffer);
          return `@font-face{font-family:'${font.family}';src:url(data:font/woff2;base64,${base64}) format('woff2');font-weight:${font.weight};font-style:${font.style};font-display:swap;}`;
        }),
      );

      return [fontCss.filter(Boolean).join('\n'), themeCss, markdownCss].join('\n');
    })().catch((error) => {
      exportAssetsPromise = null;
      throw error;
    });
  }

  return exportAssetsPromise;
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const EXPORT_CSS = `
html, body {
  height: auto;
  min-height: 100%;
  overflow: visible;
  background: var(--bg-app);
}
body {
  margin: 0;
  color: var(--text-1);
  font-family: var(--font-reading);
  -webkit-font-smoothing: antialiased;
}
.export-document {
  width: min(72ch, calc(100% - 48px));
  margin: 0 auto;
  padding: 56px 0 40px;
}
.markdown-body {
  width: 100%;
  max-width: none;
  margin: 0;
  padding: 0;
}
.export-footer {
  width: min(72ch, calc(100% - 48px));
  margin: 0 auto;
  padding: 16px 0 48px;
  border-top: 1px solid var(--rule);
  color: var(--text-3);
  font-family: var(--font-ui);
  font-size: 11px;
  letter-spacing: 0.01em;
}
.export-footer strong {
  color: var(--text-2);
  font-weight: 550;
}
.markdown-body .code-block__copy {
  display: none;
}
@media print {
  @page {
    size: A4;
    margin: 0;
  }
  html, body {
    background: #ffffff;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .export-document {
    width: 100%;
    max-width: none;
    padding: 0;
  }
  .export-footer {
    display: none;
  }
  .markdown-body {
    max-width: none;
    padding: 0;
    color: #18181b;
    font-size: 10.5pt;
    line-height: 1.65;
  }
  .markdown-body h1 {
    font-size: 26pt;
  }
  .markdown-body h2 {
    margin-top: 26pt;
    font-size: 16pt;
  }
  .markdown-body h3 {
    margin-top: 20pt;
    font-size: 12.5pt;
  }
  .markdown-body h1,
  .markdown-body h2,
  .markdown-body h3,
  .markdown-body h4 {
    break-after: avoid;
  }
  .markdown-body .code-block,
  .markdown-body pre,
  .markdown-body blockquote,
  .markdown-body table,
  .markdown-body .table-wrap,
  .markdown-body figure,
  .markdown-body img,
  .markdown-body li {
    break-inside: avoid;
  }
  .markdown-body p,
  .markdown-body li {
    orphans: 3;
    widows: 3;
  }
  .markdown-body .code-block pre code {
    font-size: 8.5pt;
  }
  .markdown-body a {
    color: #18181b;
    text-decoration-color: #c4c7ce;
  }
}
`;

/**
 * Builds a fully standalone HTML document from the live preview DOM.
 * Fonts and styles are inlined so the file works without the app.
 */
export async function buildExportDocument({ title, contentElement }) {
  if (!contentElement) throw new Error('There is no rendered document to export.');

  const css = await loadExportAssets();

  const clone = contentElement.cloneNode(true);
  clone.querySelectorAll('.code-block__copy').forEach((element) => element.remove());
  clone.querySelectorAll('img').forEach((image) => {
    image.removeAttribute('loading');
    image.setAttribute('decoding', 'async');
  });
  clone.querySelectorAll('input[type="checkbox"]').forEach((checkbox) => {
    checkbox.setAttribute('disabled', '');
  });

  const safeTitle = escapeHtml(title || 'Markdown document');
  const exportedOn = escapeHtml(
    new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date()),
  );

  return `<!doctype html>
<html lang="en" data-theme="light">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="generator" content="Markdown Studio">
  <title>${safeTitle}</title>
  <style>${css}\n${EXPORT_CSS}</style>
</head>
<body>
  <main class="export-document">
    <article class="markdown-body">${clone.innerHTML}</article>
    <footer class="export-footer">Exported from <strong>Markdown Studio</strong> · ${exportedOn}</footer>
  </main>
</body>
</html>`;
}
