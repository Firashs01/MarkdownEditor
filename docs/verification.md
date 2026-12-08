# Verification

**Run date:** 2026-12-07  
**Runtime:** Electron 45.6.1, Node.js 24.22.2, Linux (X11)  
**Command:** `npm run smoke`

## Result

- **94 / 94 assertions passed**
- No unexpected renderer console errors
- Renderer process stayed alive across the full run
- Screenshots rendered at 1440 × 900 and responsive sizes down to the 880 × 580 minimum

## Covered

- Welcome document render and source-derived outline
- DOMPurify handling of injected `<script>`, inline event handlers, and unsafe markup
- Task-list promotion, code-block highlighting, and code copy control
- Bold formatting, bracket pairing, two-space Tab, and Markdown list continuation
- Split / editor / reader modes, theme switching, persisted theme choice, and token colors
- Folder open, recursive file tree, file filtering, active-file state, and file loading
- IPC Markdown save round-trip
- Standalone HTML export with embedded fonts
- Native PDF export: PDF signature, page count, tagged output, A4 page size, footer page numbers
- Keyboard shortcuts, including the contextual `Ctrl+B` behavior and sidebar toggle
- Unsaved-changes guard (open + cancel)
- Layout geometry at 1440×900, 900×620, and 880×580:
  - titlebar regions do not overlap
  - no document, titlebar, sidebar, status-bar, or preview horizontal overflow
  - expected 48 px titlebar, 30 px status bar, 44 px toolbar, 276 px sidebar
  - split panes remain visible at the supported minimum size
- WCAG AA contrast for muted interface text (lowest sampled ratio: 5.08:1)

## Visual evidence

- [`screenshots/studio-dark-files.png`](screenshots/studio-dark-files.png)
- [`screenshots/studio-dark-outline.png`](screenshots/studio-dark-outline.png)
- [`screenshots/studio-light-reader.png`](screenshots/studio-light-reader.png)
- [`screenshots/studio-dark-writer.png`](screenshots/studio-dark-writer.png)
- [`exports/markdown-studio-sample.pdf`](exports/markdown-studio-sample.pdf)
- [`exports/markdown-studio-sample.html`](exports/markdown-studio-sample.html)

## Reproduce

```bash
npm install
npm run check
xvfb-run -a npm run smoke   # omit xvfb-run on a desktop session
```

The smoke run writes its report and raw artifacts to `artifacts/`.

## Manual notes

- A normal non-smoke boot was also exercised against a writable profile; the custom `app://studio/` shell loaded without errors.
- `pdfinfo` confirms the exported sample is a two-page A4 PDF with tagged content, document metadata, and no JavaScript or encryption.
