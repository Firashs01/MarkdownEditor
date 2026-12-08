/* ==========================================================================
   Markdown Studio — editor behaviors
   A focused textarea with Markdown-aware editing, undo-friendly mutations,
   formatting helpers, and two-way scroll coordination.
   ========================================================================== */

const LIST_PATTERN = /^([ \t]*)(?:([-*+])[ \t]+|(\d{1,9})([.)])[ \t]+)(?:(\[[ xX]\])[ \t]+)?(.*)$/;
const OPENING_PAIRS = new Map([
  ['(', ')'],
  ['[', ']'],
  ['{', '}'],
  ['`', '`'],
  ['"', '"'],
  ["'", "'"],
]);
const CLOSING_CHARACTERS = new Set([')', ']', '}', '`', '"', "'"]);
const LIST_PREFIX_PATTERN = /^([ \t]*)(?:([-*+])[ \t]+(?:\[[ xX]\][ \t]+)?|(\d{1,9})([.)])[ \t]+)/;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function getLineStart(value, offset) {
  return value.lastIndexOf('\n', Math.max(0, offset - 1)) + 1;
}

function getLineEnd(value, offset) {
  const nextBreak = value.indexOf('\n', offset);
  return nextBreak === -1 ? value.length : nextBreak;
}

export function createEditor({ textarea, onInput, onSelectionChange }) {
  if (!textarea) throw new Error('An editor textarea is required.');

  let lastSelection = { start: -1, end: -1 };
  let internalMutation = false;

  function notifyInput() {
    onInput?.(textarea.value);
    emitSelection(true);
  }

  function handleNativeInput() {
    if (internalMutation) return;
    notifyInput();
  }

  function emitSelection(force = false) {
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    if (!force && start === lastSelection.start && end === lastSelection.end) return;

    lastSelection = { start, end };
    const before = textarea.value.slice(0, start);
    const lines = before.split('\n');
    onSelectionChange?.({
      line: lines.length,
      column: (lines[lines.length - 1]?.length || 0) + 1,
      selectionStart: start,
      selectionEnd: end,
      collapsed: start === end,
    });
  }

  function getSelectedText() {
    return textarea.value.slice(textarea.selectionStart, textarea.selectionEnd);
  }

  /**
   * Replaces a range while keeping the native undo stack intact where possible.
   */
  function replaceRange(start, end, text, nextSelectionStart, nextSelectionEnd) {
    const safeStart = clamp(start, 0, textarea.value.length);
    const safeEnd = clamp(end, safeStart, textarea.value.length);
    const selectionStart = nextSelectionStart ?? safeStart + text.length;
    const selectionEnd = nextSelectionEnd ?? selectionStart;

    textarea.focus({ preventScroll: true });
    textarea.setSelectionRange(safeStart, safeEnd);

    internalMutation = true;
    let inserted = false;
    try {
      inserted = document.execCommand('insertText', false, text);
    } catch {
      inserted = false;
    }

    if (!inserted) {
      textarea.setRangeText(text, safeStart, safeEnd, 'end');
      textarea.dispatchEvent(
        new InputEvent('input', {
          bubbles: true,
          inputType: 'insertText',
          data: text,
        }),
      );
    }
    internalMutation = false;

    textarea.setSelectionRange(selectionStart, selectionEnd);
    notifyInput();
    scrollCaretIntoView();
  }

  function scrollCaretIntoView() {
    const lineHeight = Number.parseFloat(window.getComputedStyle(textarea).lineHeight) || 24;
    const cursorTop = textarea.value.slice(0, textarea.selectionStart).split('\n').length;
    const maxScroll = textarea.scrollHeight - textarea.clientHeight;

    if (maxScroll <= 0) return;

    const estimated = (cursorTop - 1) * lineHeight;
    if (estimated < textarea.scrollTop + lineHeight) {
      textarea.scrollTop = Math.max(0, estimated - lineHeight * 2);
    } else if (estimated > textarea.scrollTop + textarea.clientHeight - lineHeight * 3) {
      textarea.scrollTop = Math.min(maxScroll, estimated - textarea.clientHeight + lineHeight * 3);
    }
  }

  function insertAtCursor(text, selectionStart, selectionEnd) {
    replaceRange(
      textarea.selectionStart,
      textarea.selectionEnd,
      text,
      selectionStart,
      selectionEnd,
    );
  }

  function wrapSelection(prefix, suffix, placeholder) {
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const selected = textarea.value.slice(start, end);
    const inner = selected || placeholder;
    const outerStart = start - prefix.length;
    const outerEnd = end + suffix.length;
    const value = textarea.value;

    if (
      outerStart >= 0 &&
      value.slice(outerStart, start) === prefix &&
      value.slice(end, outerEnd) === suffix
    ) {
      replaceRange(outerStart, outerEnd, inner, start - prefix.length, start - prefix.length + inner.length);
      return;
    }

    if (
      selected.length >= prefix.length + suffix.length &&
      selected.startsWith(prefix) &&
      selected.endsWith(suffix)
    ) {
      const unwrapped = selected.slice(prefix.length, selected.length - suffix.length);
      replaceRange(start, end, unwrapped, start, start + unwrapped.length);
      return;
    }

    replaceRange(start, end, `${prefix}${inner}${suffix}`, start + prefix.length, start + prefix.length + inner.length);
  }

  function applyHeading(level) {
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const blockStart = getLineStart(textarea.value, start);
    const blockEnd = getLineEnd(textarea.value, end > start ? end - 1 : end);
    const block = textarea.value.slice(blockStart, blockEnd);
    const lines = block.split('\n');

    const changed = lines.map((line) => {
      const match = line.match(/^([ \t]*)(#{1,6})[ \t]+(.*)$/);
      if (match && match[2].length === level) {
        return `${match[1]}${match[3]}`;
      }
      if (match) {
        return `${match[1]}${'#'.repeat(level)} ${match[3]}`;
      }
      return `${'#'.repeat(level)} ${line.replace(/^[ \t]+/, '')}`;
    });

    const replacement = changed.join('\n');
    replaceRange(blockStart, blockEnd, replacement);

    if (start === end) {
      const position = blockStart + replacement.length;
      textarea.setSelectionRange(position, position);
      emitSelection(true);
    } else {
      textarea.setSelectionRange(blockStart, blockStart + replacement.length);
      emitSelection(true);
    }
  }

  function toggleLinePrefix(kind) {
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const blockStart = getLineStart(textarea.value, start);
    const blockEnd = getLineEnd(textarea.value, end > start ? end - 1 : end);
    const lines = textarea.value.slice(blockStart, blockEnd).split('\n');
    const meaningful = lines.filter((line) => line.trim().length > 0);

    if (meaningful.length === 0) {
      const prefix = kind === 'task-list' ? '- [ ] ' : kind === 'bullet-list' ? '- ' : '> ';
      replaceRange(blockStart, blockEnd, prefix, blockStart + prefix.length);
      return;
    }

    if (kind === 'quote') {
      const allQuoted = meaningful.every((line) => /^[ \t]*>[ \t]?/.test(line));
      const next = lines.map((line) => {
        if (!line.trim()) return line;
        if (allQuoted) return line.replace(/^([ \t]*)>[ \t]?/, '$1');
        return line.replace(/^([ \t]*)/, '$1> ');
      });
      const replacement = next.join('\n');
      replaceRange(blockStart, blockEnd, replacement);
      return;
    }

    const allMatch = meaningful.every((line) => {
      if (kind === 'task-list') return /^[ \t]*(?:[-*+])[ \t]+\[[ xX]\][ \t]+/.test(line);
      return /^[ \t]*(?:[-*+])[ \t]+(?!\[[ xX]\][ \t]+)/.test(line);
    });

    const next = lines.map((line) => {
      if (!line.trim()) return line;

      if (allMatch) {
        return line.replace(
          kind === 'task-list'
            ? /^([ \t]*)(?:[-*+])[ \t]+\[[ xX]\][ \t]+/
            : /^([ \t]*)(?:[-*+])[ \t]+/,
          '$1',
        );
      }

      const withoutExistingMarker = line.replace(LIST_PREFIX_PATTERN, '$1');
      const indent = withoutExistingMarker.match(/^[ \t]*/)?.[0] || '';
      const content = withoutExistingMarker.slice(indent.length);
      return `${indent}${kind === 'task-list' ? '- [ ] ' : '- '}${content}`;
    });

    const replacement = next.join('\n');
    replaceRange(blockStart, blockEnd, replacement);
    if (start !== end) {
      textarea.setSelectionRange(blockStart, blockStart + replacement.length);
      emitSelection(true);
    }
  }

  function indentSelection(outdent) {
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const value = textarea.value;
    const blockStart = getLineStart(value, start);
    const blockEnd = getLineEnd(value, end > start ? end - 1 : end);
    const block = value.slice(blockStart, blockEnd);
    const lines = block.split('\n');

    if (!outdent && start === end) {
      insertAtCursor('  ', start + 2, start + 2);
      return;
    }

    if (outdent && start === end) {
      const lineStart = getLineStart(value, start);
      const leading = value.slice(lineStart).match(/^ +/)?.[0] || '';
      if (!leading) return;
      const removeCount = Math.min(2, leading.length);
      const nextCaret = Math.max(lineStart, start - removeCount);
      replaceRange(lineStart, lineStart + removeCount, '', nextCaret, nextCaret);
      return;
    }

    const next = lines.map((line) => {
      if (outdent) return line.replace(/^ {1,2}/, '');
      return line.length > 0 ? `  ${line}` : line;
    });

    const replacement = next.join('\n');
    replaceRange(blockStart, blockEnd, replacement);

    if (start !== end) {
      textarea.setSelectionRange(blockStart, blockStart + replacement.length);
      emitSelection(true);
    }
  }

  function continueList(event) {
    if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false;
    if (textarea.selectionStart !== textarea.selectionEnd) return false;

    const cursor = textarea.selectionStart;
    const lineStart = getLineStart(textarea.value, cursor);
    const lineEnd = getLineEnd(textarea.value, cursor);
    const line = textarea.value.slice(lineStart, lineEnd);
    const beforeCursor = textarea.value.slice(lineStart, cursor);
    const match = beforeCursor.match(LIST_PATTERN);
    if (!match) return false;

    const [, indent, bullet, number, delimiter, checkbox, rest] = match;
    const remainder = rest.trim();
    const afterCursor = line.slice(cursor - lineStart);

    if (!remainder && !afterCursor.trim()) {
      event.preventDefault();
      replaceRange(lineStart, cursor, '\n');
      return true;
    }

    let marker;
    if (bullet) {
      marker = `${bullet} `;
    } else {
      marker = `${Number(number) + 1}${delimiter} `;
    }

    if (checkbox) marker += '[ ] ';
    event.preventDefault();
    insertAtCursor(`\n${indent}${marker}`);
    return true;
  }

  function handlePairing(event) {
    if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return false;
    if ([...event.key].length !== 1) return false;

    const key = event.key;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const value = textarea.value;
    const selected = value.slice(start, end);

    if (OPENING_PAIRS.has(key)) {
      if (key === '`') {
        const lineStart = getLineStart(value, start);
        if (!value.slice(lineStart, start).trim()) return false;
      }

      if (selected) {
        event.preventDefault();
        const closing = OPENING_PAIRS.get(key);
        replaceRange(start, end, `${key}${selected}${closing}`, start + 1, start + 1 + selected.length);
        return true;
      }

      if (key === '"' || key === "'") {
        const previous = value[start - 1] || '';
        const next = value[start] || '';
        const canPair =
          (!previous || /[\s([{>]/.test(previous)) &&
          (!next || /[\s)\]},.!?;:]/.test(next));
        if (!canPair) return false;
      }

      event.preventDefault();
      const closing = OPENING_PAIRS.get(key);
      insertAtCursor(`${key}${closing}`, start + 1, start + 1);
      return true;
    }

    if (CLOSING_CHARACTERS.has(key) && start === end && value[start] === key) {
      event.preventDefault();
      textarea.setSelectionRange(start + 1, start + 1);
      emitSelection(true);
      return true;
    }

    return false;
  }

  function handleKeyDown(event) {
    if (event.isComposing || event.defaultPrevented) return;

    if (event.key === 'Tab') {
      event.preventDefault();
      if (textarea.selectionStart === textarea.selectionEnd && !event.shiftKey) {
        insertAtCursor('  ', textarea.selectionStart + 2, textarea.selectionStart + 2);
      } else {
        indentSelection(event.shiftKey);
      }
      return;
    }

    if (event.key === 'Enter') {
      if (continueList(event)) return;
      return;
    }

    handlePairing(event);
  }

  function handleBeforeInput(event) {
    // Nothing to override yet. This hook keeps browser-native IME composition
    // untouched while leaving room for smarter input handling.
    if (event.inputType === 'insertParagraph') {
      // Enter is handled through keydown for list continuation.
    }
  }

  function format(type) {
    switch (type) {
      case 'bold':
        wrapSelection('**', '**', 'bold text');
        break;
      case 'italic':
        wrapSelection('*', '*', 'italic text');
        break;
      case 'strike':
        wrapSelection('~~', '~~', 'strikethrough');
        break;
      case 'h1':
        applyHeading(1);
        break;
      case 'h2':
        applyHeading(2);
        break;
      case 'h3':
        applyHeading(3);
        break;
      case 'link': {
        const selected = getSelectedText();
        const label = selected || 'Link text';
        const start = textarea.selectionStart;
        const insertion = `[${label}](https://)`;
        const urlStart = start + insertion.indexOf('https://');
        replaceRange(textarea.selectionStart, textarea.selectionEnd, insertion, urlStart, urlStart + 8);
        break;
      }
      case 'inline-code':
        wrapSelection('`', '`', 'code');
        break;
      case 'code-block': {
        const selected = getSelectedText();
        const start = textarea.selectionStart;
        const end = textarea.selectionEnd;
        const fence = '`'.repeat(Math.max(3, (selected.match(/`+/g) || []).reduce((max, run) => Math.max(max, run.length), 0) + 1));
        const needsLeading = start > 0 && textarea.value[start - 1] !== '\n';
        const needsTrailing = end < textarea.value.length && textarea.value[end] !== '\n';
        const prefix = `${needsLeading ? '\n' : ''}${fence}\n`;
        const insertion = `${prefix}${selected}\n${fence}${needsTrailing ? '\n' : ''}`;
        const contentStart = start + prefix.length;
        const contentEnd = contentStart + selected.length;
        replaceRange(start, end, insertion, contentStart, contentEnd);
        break;
      }
      case 'quote':
        toggleLinePrefix('quote');
        break;
      case 'table': {
        const start = textarea.selectionStart;
        const end = textarea.selectionEnd;
        const needsLeading = start > 0 && textarea.value[start - 1] !== '\n';
        const needsTrailing = end >= textarea.value.length || textarea.value[end] !== '\n';
        const table = [
          '| Column 1 | Column 2 | Column 3 |',
          '| --- | --- | --- |',
          '| Cell | Cell | Cell |',
          '| Cell | Cell | Cell |',
        ].join('\n');
        const insertion = `${needsLeading ? '\n' : ''}${table}${needsTrailing ? '\n' : ''}`;
        const firstColumnStart = start + (needsLeading ? 1 : 0) + 2;
        replaceRange(
          start,
          end,
          insertion,
          firstColumnStart,
          firstColumnStart + 'Column 1'.length,
        );
        break;
      }
      case 'bullet-list':
        toggleLinePrefix('bullet-list');
        break;
      case 'task-list':
        toggleLinePrefix('task-list');
        break;
      default:
        break;
    }
  }

  function setValue(value) {
    textarea.value = value;
    textarea.scrollTop = 0;
    textarea.setSelectionRange(0, 0);
    lastSelection = { start: -1, end: -1 };
    emitSelection(true);
  }

  function getCursorPosition() {
    const before = textarea.value.slice(0, textarea.selectionStart);
    const lines = before.split('\n');
    return {
      line: lines.length,
      column: (lines[lines.length - 1]?.length || 0) + 1,
    };
  }

  function scrollToLine(lineNumber) {
    const lineHeight = Number.parseFloat(window.getComputedStyle(textarea).lineHeight) || 24;
    const paddingTop = Number.parseFloat(window.getComputedStyle(textarea).paddingTop) || 0;
    const target = Math.max(0, paddingTop + (Math.max(1, lineNumber) - 1) * lineHeight - 24);
    const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
    textarea.scrollTo({ top: target, behavior });
  }

  textarea.addEventListener('input', handleNativeInput);
  textarea.addEventListener('keydown', handleKeyDown);
  textarea.addEventListener('beforeinput', handleBeforeInput);
  textarea.addEventListener('click', () => emitSelection());
  textarea.addEventListener('keyup', () => emitSelection());
  textarea.addEventListener('select', () => emitSelection());
  textarea.addEventListener('focus', () => emitSelection());

  document.addEventListener('selectionchange', () => {
    if (document.activeElement === textarea) emitSelection();
  });

  emitSelection(true);

  return {
    element: textarea,
    getValue: () => textarea.value,
    setValue,
    focus: (options) => textarea.focus(options),
    format,
    getCursorPosition,
    scrollToLine,
    getLineStart: (lineNumber) => {
      const lines = textarea.value.split('\n');
      let offset = 0;
      for (let index = 0; index < lineNumber - 1 && index < lines.length; index += 1) {
        offset += lines[index].length + 1;
      }
      return offset;
    },
    emitSelection,
  };
}

/**
 * Two-way proportional scroll sync with a short lock window to prevent
 * feedback loops between the editor and preview scrollers.
 */
export function createScrollSync({ editor, preview, isEnabled }) {
  let enabled = Boolean(isEnabled?.());
  let frame = 0;
  let pendingSource = null;
  let lockedTarget = null;
  let lockedUntil = 0;

  function apply(source, target) {
    if (!enabled || document.querySelector('dialog[open]')) return;
    if (performance.now() < lockedUntil && lockedTarget === source) return;

    const sourceMax = source.scrollHeight - source.clientHeight;
    const targetMax = target.scrollHeight - target.clientHeight;
    if (sourceMax <= 0 || targetMax <= 0) return;

    const ratio = clamp(source.scrollTop / sourceMax, 0, 1);
    const targetTop = ratio * targetMax;
    if (Math.abs(target.scrollTop - targetTop) < 1) return;

    lockedTarget = target;
    lockedUntil = performance.now() + 100;
    target.scrollTop = targetTop;
  }

  function schedule(source, target) {
    pendingSource = pendingSource || {};
    pendingSource[source === editor ? 'editor' : 'preview'] = target;
    if (frame) return;

    frame = window.requestAnimationFrame(() => {
      frame = 0;
      if (!enabled) return;

      const current = pendingSource;
      pendingSource = null;

      if (current.editor) apply(editor, current.editor);
      else if (current.preview) apply(preview, current.preview);
    });
  }

  function onEditorScroll() {
    schedule(editor, preview);
  }

  function onPreviewScroll() {
    schedule(preview, editor);
  }

  editor.addEventListener('scroll', onEditorScroll, { passive: true });
  preview.addEventListener('scroll', onPreviewScroll, { passive: true });

  return {
    setEnabled(value) {
      enabled = Boolean(value);
      lockedTarget = null;
      lockedUntil = 0;
    },
    syncFromEditor() {
      if (!enabled) return;
      apply(editor, preview);
    },
    refresh: () => {
      if (!enabled) return;
      lockedTarget = null;
      lockedUntil = 0;
    },
  };
}
