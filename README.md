# Markdown Studio

A fast, local-first desktop Markdown reader and editor — **Electron 45 + vanilla HTML/CSS/ES modules**, with no React, Vue, bundler, or runtime internet dependency.

Markdown Studio is built around a simple idea: the file outlives the app. It opens a folder of plain Markdown, keeps an outline beside your work, and provides three quiet ways to read and write.

![Markdown Studio — dark split view with the folder explorer](docs/screenshots/studio-dark-files.png)

## Highlights

- **Three view modes** — split, editor-only, and reader-only, switchable from the titlebar or keyboard.
- **Live rendered preview** — `marked` + `DOMPurify` + `highlight.js`, with GFM tables, task lists, blockquotes, and fenced code.
- **Local folder explorer** — recursive `.md` / `.markdown` tree with filtering, refresh, and active-file state.
- **Document outline** — generated from H1–H3 headings, with smooth section navigation and scroll-following active state.
- **Native file operations** — open, open folder, save, save as, drag-and-drop, and window controls through a context-isolated preload bridge.
- **HTML & PDF export** — fully self-contained HTML with embedded fonts and a print-ready A4 PDF with page numbers and tagged metadata.
- **Editor ergonomics** — smart Tab indentation, auto-closing brackets and backticks, Markdown list continuation, formatting toolbar, and undo-friendly edits.
- **Two themes** — obsidian dark by default and warm alabaster light, persisted in `localStorage`.
- **Live status bar** — word count, character count, reading estimate, cursor line/column, scroll sync, and theme toggle.

### Reader mode

![Markdown Studio — light reader view](docs/screenshots/studio-light-reader.png)

### Distraction-free writing

![Markdown Studio — editor-only writing mode](docs/screenshots/studio-dark-writer.png)

### Document outline

![Markdown Studio — document outline sidebar](docs/screenshots/studio-dark-outline.png)

## Run it

Requirements: **Node.js 22+** and a desktop session.

```bash
npm install
npm start
```

Development mode (opens detached DevTools):

```bash
npm run dev
```

Syntax-check the source:

```bash
npm run check
```

Optional end-to-end smoke suite. It launches the real Electron window, exercises rendering, sanitisation, editing, folder navigation, shortcuts, exports, responsive layout, and writes screenshots + a report to `artifacts/`:

```bash
npm run smoke
```

The suite currently passes **94/94 assertions** on Electron 45.6.1. It requires a graphical session. On a headless Linux box, run it under `xvfb-run`:

```bash
xvfb-run -a npm run smoke
```

## Keyboard shortcuts

| Action | Shortcut |
| --- | --- |
| New file | `Ctrl + N` |
| Open file | `Ctrl + O` |
| Open folder | `Ctrl + Shift + O` |
| Save | `Ctrl + S` |
| Save as | `Ctrl + Shift + S` |
| Split view | `Ctrl + \` |
| Editor only | `Ctrl + 1` |
| Reader only | `Ctrl + 2` |
| Toggle sidebar | `Ctrl + Shift + B` (or `Ctrl + B` outside the editor) |
| Bold | `Ctrl + B` while the editor is focused |
| Italic | `Ctrl + I` |
| Link | `Ctrl + K` |
| Inline code | `Ctrl + E` |
| Code block | `Ctrl + Shift + E` |
| Keyboard shortcut sheet | `Ctrl + /` |
| Indent two spaces | `Tab` |
| Outdent | `Shift + Tab` |
| Continue a list | `Enter` |

**A deliberate resolution to a spec conflict:** both “Bold” and “toggle sidebar” conventionally use `Ctrl + B`. Markdown Studio makes it contextual: while you are writing, `Ctrl + B` is bold; anywhere else it toggles the sidebar. `Ctrl + Shift + B` always toggles the sidebar. The shortcut sheet explains this in-app.

## Design system

The interface is driven by tokens in `renderer/styles/theme.css`:

- **Surfaces** — obsidian (`#0f1117`, `#161922`, `#1e222d`) and alabaster (`#fcfcfd`, `#f3f4f6`, `#ffffff`).
- **Ink** — `#e6e8ef` / `#8b92a5` on dark, `#18181b` / `#646872` on light.
- **Accent** — indigo `#6366f1`, with cyan used sparingly for state.
- **Type** — bundled Inter Variable for chrome and reading; bundled JetBrains Mono with contextual ligatures for Markdown source and code.
- **Reading measure** — preview constrained to `72ch`, `1.72` line-height, balanced headings, editorial blockquotes, GFM tables, and custom task checkboxes.
- **Motion** — 120–320ms easing, `scale(0.97)` press feedback, and a `prefers-reduced-motion` fallback.
- **Depth** — layered ambient shadows and low-opacity outlines instead of heavy borders.

Themes are applied before first paint by `renderer/js/theme-init.js`, avoiding a flash of the wrong theme.

## Project structure

```text
markdown-studio/
├── package.json
├── main.js                     # Electron main process, protocol, dialogs, IPC, PDF export
├── preload.js                  # contextBridge API (files, clipboard, window)
├── renderer/
│   ├── index.html              # Semantic app shell + inline SVG icon sprite
│   ├── package.json            # Marks renderer sources as ES modules for tooling
│   ├── assets/
│   │   ├── fonts/              # Inter + JetBrains Mono (OFL licensed)
│   │   └── icon.svg / icon.png
│   ├── styles/
│   │   ├── theme.css           # Tokens, themes, typography, primitives
│   │   ├── layout.css          # Titlebar, sidebar, panes, dialogs, menus
│   │   └── markdown.css        # Editorial preview + highlight.js palette
│   ├── vendor/                 # marked, DOMPurify, highlight.js (browser builds)
│   └── js/
│       ├── app.js              # State, shortcuts, file flows, exports, theme/view
│       ├── editor.js           # Textarea editing, formatting, scroll sync
│       ├── preview.js          # Sanitise/render, outline, standalone export builder
│       ├── sidebar.js          # File tree, filtering, outline navigation
│       └── theme-init.js       # Pre-paint theme restoration
├── scripts/
│   └── smoke.js                # Full Electron smoke suite
├── docs/
│   ├── screenshots/
│   └── exports/                # Example HTML + PDF exports
└── artifacts/                  # Generated by `npm run smoke` (gitignored)
```

## Security model

- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`.
- The renderer has no direct filesystem or Node access. It only sees the narrow API in `preload.js`.
- **Every IPC channel** verifies the sender frame originates from `app://studio/`.
- Markdown is sanitised with DOMPurify before insertion. Raw HTML is restricted further:
  - script/style/iframe/form/embed and other active content is removed;
  - raw IDs and application CSS classes are stripped, preventing UI-redress tricks;
  - only task-list checkboxes survive, and they are disabled;
  - links are limited to `http:`, `https:`, `mailto:`, or in-document anchors;
  - images are limited to HTTPS or inline image data.
- A strict CSP disallows inline script and remote script/connect sources.
- External navigation is denied in-window; only safe protocols are handed to the OS.
- Permission requests are denied by default.
- File reads are capped at 12 MB and restricted to `.md` / `.markdown`.
- Folder traversal ignores symlinks, hidden directories, and heavy build folders, with file/depth caps.

## Exports

Exports always use the alabaster paper theme for predictable sharing and printing, irrespective of the editor theme.

- **HTML** is a single self-contained document with the Marked/preview HTML, embedded WOFF2 fonts, and inlined design tokens. It needs no network to look right.
- **PDF** is generated in a hidden Electron `BrowserWindow` with `webContents.printToPDF()`: A4, print backgrounds, tagged output, a document outline, and a per-page footer with the title and page number.

Examples from the smoke run are available in [`docs/exports/markdown-studio-sample.pdf`](docs/exports/markdown-studio-sample.pdf) and [`docs/exports/markdown-studio-sample.html`](docs/exports/markdown-studio-sample.html).

A concise record of the verification run is in [`docs/verification.md`](docs/verification.md).

## Packaging

Installers are built with [electron-builder](https://www.electron.build/). After `npm install`:

```bash
npm run dist:linux   # dist/Markdown-Studio-1.0.0-x86_64.AppImage and .deb
npm run dist:win     # dist/Markdown-Studio-1.0.0-x64.exe (NSIS)
npm run dist:mac     # dist/Markdown-Studio-1.0.0-<arch>.dmg
npm run dist         # the current host's default target
```

Everything lands in `dist/` (git-ignored). The package contains only `main.js`, `preload.js`,
`renderer/` and the licence files: the fonts and the Markdown/tooling libraries are vendored under
`renderer/`, so the installed app is self-contained and works offline. Icons live in `build/`
(`icon.png` for Linux and macOS, `icon.ico` for Windows). Windows installers can be cross-built on
Linux with Wine; the macOS `.dmg` must be built on macOS.

## Notes & limits

- Repository scanning intentionally ignores hidden folders and symlinks. Very large repositories are capped at 1,500 Markdown files.
- Relative image paths inside Markdown files are not resolved; remote HTTPS and inline data images are supported.
- Installers are produced with electron-builder — see [Packaging](#packaging) below.
- Exports reflect the current rendered preview at the moment of export.

## Third-party

- [Electron](https://www.electronjs.org/) — MIT
- [marked](https://marked.js.org/) — MIT
- [DOMPurify](https://github.com/cure53/DOMPurify) — MPL-2.0 or Apache-2.0
- [highlight.js](https://highlightjs.org/) — BSD-3-Clause
- [Inter](https://rsms.me/inter/) — SIL OFL 1.1
- [JetBrains Mono](https://www.jetbrains.com/lp/mono/) — SIL OFL 1.1

License files live beside the vendored assets and fonts. See [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).

## License

MIT — see [`LICENSE`](LICENSE).
