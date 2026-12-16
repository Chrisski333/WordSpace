// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// The text editor: an editable HTML element that holds the document. The document is kept as
// a small, well-defined subset of HTML (see sanitize.js):
//   paragraphs   <p>, <h1>..<h6> with inline styles (alignment, spacing, indents) and
//                data-style (paragraph style)
//   lists        <ul>/<ol> with <li>; class "ml-..." for multilevel numbering schemes
//   tables       <table> with <tr>/<td> (colspan, rowspan, styles), <thead> for header rows
//   pictures     <img> with a data: URI, width/height, data-wrap (inline/left/right)
//   runs         <span style="..."> for character formats, <a href>, <b>/<i>/<u>/<s>/<sub>/<sup>
//   page breaks  <hr class="ws-page-break">
//   notes etc.   <sup class="ws-note" data-kind data-id> (kept from TextPAD files)
//
// Undo and redo use snapshots of the document (history.js) so that every command, including
// those that change the DOM directly, can be undone the same way.

import { History } from './history.js';
import { sanitizeFragment, cleanForSave } from './sanitize.js';
import { definitionOf, definitionToString, demoteItem, fragmentItems, insertItems, isList, levelOf, MAX_LEVELS, promoteItem,
  listsNeedRepair, removeNumber, renumberLists, repairLists, shiftDefinition, topList } from './lists.js';

export const BLOCK_TAGS = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'PRE', 'BLOCKQUOTE', 'DIV']);
const INLINE_MARKER = 'ws-marker-font';

export class Editor extends EventTarget {
  constructor(root) {
    super();
    this.root = root;
    this.history = new History(this);
    this.readOnly = false;
    this.autoList = true;
    // Further editable areas outside the text (notes, headers and footers): the formatting
    // commands work there too. A change in an area is reported as an 'areachange' event.
    this.areas = new Set();
    root.contentEditable = 'true';
    root.spellcheck = true;
    document.execCommand('defaultParagraphSeparator', false, 'p');
    document.execCommand('styleWithCSS', false, false);

    root.addEventListener('beforeinput', (e) => this.onBeforeInput(e));
    root.addEventListener('input', () => this.changed('input'));
    root.addEventListener('keydown', (e) => this.onKeyDown(e));
    root.addEventListener('paste', (e) => this.onPaste(e));
    root.addEventListener('copy', (e) => this.onCopy(e, false));
    root.addEventListener('cut', (e) => this.onCopy(e, true));
    root.addEventListener('drop', (e) => this.onDrop(e));
    root.addEventListener('click', (e) => this.onClick(e));
    document.addEventListener('selectionchange', () => {
      // a dialog or menu with the focus keeps the last selection of the text (to be formatted)
      if (this.hasFocusInside() && this.focusInArea()) {
        this.lastRange = this.range()?.cloneRange() || this.lastRange;
        this.dispatchEvent(new Event('selection'));
      } else if (this.currentArea()) {
        this.dispatchEvent(new Event('selection'));
      }
    });
  }

  // ---------------------------------------------------------------------------
  // Content
  // ---------------------------------------------------------------------------

  setHtml(html) {
    this.root.innerHTML = '';
    this.root.append(sanitizeFragment(html));
    repairLists(this.root);
    this.ensureParagraph();
    this.renumber();
    this.history.reset();
    this.dispatchEvent(new Event('content'));
  }

  // The document as clean HTML (without the page layout helpers).
  html() {
    return cleanForSave(this.root).innerHTML;
  }

  ensureParagraph() {
    if (!this.root.firstElementChild) {
      this.root.append(document.createElement('p'));
      this.root.firstElementChild.append(document.createElement('br'));
    }
  }

  changed(reason) {
    this.ensureParagraph();
    if (reason !== 'input' && listsNeedRepair(this.root)) this.keepSelection(() => repairLists(this.root));
    this.renumber();
    this.dispatchEvent(new CustomEvent('change', { detail: reason }));
  }

  // Runs fn (which moves nodes) and puts the selection back on the same text positions.
  keepSelection(fn) {
    const sel = window.getSelection();
    const r = sel.rangeCount ? sel.getRangeAt(0) : null;
    const points = r ? [[r.startContainer, r.startOffset], [r.endContainer, r.endOffset]] : null;
    const result = fn();
    if (points && points.every(([n]) => n.isConnected)) {
      try {
        const nr = document.createRange();
        nr.setStart(...points[0]);
        nr.setEnd(...points[1]);
        sel.removeAllRanges();
        sel.addRange(nr);
      } catch {
        // the positions do not exist any more
      }
    }
    return result;
  }

  // The numbers of the lists in the text and the areas.
  renumber() {
    renumberLists(this.root);
    for (const area of this.areas) if (area.isConnected && area.querySelector('li')) renumberLists(area);
  }

  hasFocusInside() {
    const sel = window.getSelection();
    return sel.rangeCount > 0 && this.root.contains(sel.anchorNode);
  }

  // The editable element that contains a node: the text or one of the areas.
  areaOf(node) {
    if (!node) return null;
    if (this.root.contains(node)) return this.root;
    for (const area of this.areas) if (area.isConnected && area.contains(node)) return area;
    return null;
  }

  // The area with the selection (null if the selection is elsewhere).
  currentArea() {
    const sel = window.getSelection();
    return sel.rangeCount ? this.areaOf(sel.anchorNode) : null;
  }

  range() {
    const sel = window.getSelection();
    if (!sel.rangeCount) return null;
    const r = sel.getRangeAt(0);
    const area = this.areaOf(r.commonAncestorContainer);
    return area ? r : null;
  }

  // True if the keyboard focus is in the text or one of the areas (not in a dialog or field).
  focusInArea() {
    const active = document.activeElement;
    if (!active || active === document.body) return true;
    return !!this.areaOf(active);
  }

  // Puts the focus back into the text, at the last known position.
  focus() {
    if (this.currentArea()) return;
    this.root.focus({ preventScroll: true });
    if (this.lastRange && this.root.contains(this.lastRange.startContainer)) {
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(this.lastRange);
    }
  }

  // ---------------------------------------------------------------------------
  // Selection as character offsets (survives DOM changes such as page layout and undo)
  // ---------------------------------------------------------------------------

  // Counts the positions before a point. Characters, pictures and breaks count one each, and
  // so does the end of every paragraph; the spacers of the page layout count nothing.
  offsetOf(node, offset) {
    let count = 0;
    let found = null;
    const visit = (n) => {
      if (n.nodeType === Node.TEXT_NODE) {
        if (n === node) found = count + Math.min(offset, n.length);
        else if (!inSpacer(n)) count += n.length;
        return;
      }
      if (n.nodeType !== Node.ELEMENT_NODE) return;
      if (n !== this.root && isAtomic(n)) {
        if (n === node) found = count;
        else if (!n.classList.contains('ws-push')) count += 1;
        return;
      }
      const kids = n.childNodes;
      for (let i = 0; i < kids.length; i++) {
        if (n === node && i === offset) {
          found = count;
          return;
        }
        visit(kids[i]);
        if (found !== null) return;
      }
      if (n === node) {
        found = count;
        return;
      }
      if (isBlockElement(n)) count += 1;
    };
    visit(this.root);
    return found ?? count;
  }

  // The DOM point of an offset from offsetOf().
  pointAt(target) {
    let count = 0;
    let result = null;
    const visit = (n) => {
      if (n.nodeType === Node.TEXT_NODE) {
        if (inSpacer(n)) return;
        if (count + n.length >= target) result = { node: n, offset: target - count };
        else count += n.length;
        return;
      }
      if (n.nodeType !== Node.ELEMENT_NODE) return;
      if (n !== this.root && isAtomic(n)) {
        if (n.classList.contains('ws-push')) return;
        if (count >= target) result = { node: n.parentNode, offset: [...n.parentNode.childNodes].indexOf(n) };
        else count += 1;
        return;
      }
      for (const kid of n.childNodes) {
        visit(kid);
        if (result) return;
      }
      if (n !== this.root && count >= target) {
        result = { node: n, offset: n.childNodes.length };
        return;
      }
      if (isBlockElement(n)) count += 1;
    };
    visit(this.root);
    return result ?? { node: this.root, offset: this.root.childNodes.length };
  }

  saveSelection() {
    const r = this.range() || (this.lastRange && this.root.contains(this.lastRange.startContainer) ? this.lastRange : null);
    if (!r) return null;
    return {
      start: this.offsetOf(r.startContainer, r.startOffset),
      end: this.offsetOf(r.endContainer, r.endOffset),
    };
  }

  restoreSelection(saved) {
    if (!saved) return;
    const a = this.pointAt(saved.start);
    const b = saved.end === saved.start ? a : this.pointAt(saved.end);
    const r = document.createRange();
    try {
      r.setStart(a.node, a.offset);
      r.setEnd(b.node, b.offset);
    } catch {
      return;
    }
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
    this.lastRange = r.cloneRange();
  }

  // ---------------------------------------------------------------------------
  // Commands
  // ---------------------------------------------------------------------------

  // Runs a change as one undo step.
  edit(fn) {
    if (this.readOnly) return undefined;
    this.focus();
    this.history.record();
    const area = this.currentArea();
    const result = fn();
    if (area && area !== this.root) this.dispatchEvent(new CustomEvent('areachange', { detail: area }));
    this.changed('command');
    this.history.record(true);
    return result;
  }

  exec(command, value = null) {
    return this.edit(() => document.execCommand(command, false, value));
  }

  queryState(command) {
    try {
      return document.queryCommandState(command);
    } catch {
      return false;
    }
  }

  // Applies one CSS property to the selected text (font family, size, letter spacing, ...).
  // Without a selection, the format applies to the word at the cursor.
  setInlineStyle(property, value) {
    this.formatInline((span) => {
      span.style.setProperty(property, value);
      if (!span.style.length) span.removeAttribute('style');
    }, (inner) => {
      inner.style.removeProperty(property);
      if (!inner.getAttribute('style')) inner.removeAttribute('style');
    }, (span) => {
      span.style.setProperty(property, value);
    }, (parent, span) => {
      parent.style.removeProperty(property);
      for (const p of span.style) parent.style.setProperty(p, span.style.getPropertyValue(p));
    });
  }

  // Applies a character style (span data-style); an empty id removes the character styles.
  applyCharacterStyle(id) {
    this.formatInline((span) => {
      if (id) span.dataset.style = id;
    }, (inner) => {
      if (inner.nodeName === 'SPAN') delete inner.dataset.style;
    }, (span) => {
      if (id) span.dataset.style = id;
    }, (parent, span) => {
      if (span.dataset.style) parent.dataset.style = span.dataset.style;
      else delete parent.dataset.style;
      for (const p of span.style) parent.style.setProperty(p, span.style.getPropertyValue(p));
    });
  }

  // Formats the selection (or the word at the cursor) with spans: apply(span) formats a new
  // span, clear(inner) removes the format from formatted text inside it, empty(span) formats the
  // empty span at a collapsed cursor, merge(parent, span) moves the format into a parent span.
  formatInline(apply, clear, empty, merge) {
    this.edit(() => {
      const r = this.range();
      if (!r) return;
      if (r.collapsed) this.selectWordAtCursor();
      const current = this.range();
      if (!current || current.collapsed) {
        // Nothing to format: insert an empty run with the format so that typing uses it.
        const span = document.createElement('span');
        empty(span);
        span.append(document.createTextNode('\u200b'));
        current?.insertNode(span);
        const sel = window.getSelection();
        const nr = document.createRange();
        nr.setStart(span.firstChild, 1);
        nr.collapse(true);
        sel.removeAllRanges();
        sel.addRange(nr);
        return;
      }
      // The browser wraps the selection in <font face="marker">; those become formatted spans.
      document.execCommand('styleWithCSS', false, false);
      document.execCommand('fontName', false, INLINE_MARKER);
      const fonts = [...(this.currentArea() || this.root).querySelectorAll(`font[face="${INLINE_MARKER}"], span[style*="${INLINE_MARKER}"]`)];
      let first = null;
      let last = null;
      for (const font of fonts) {
        const span = document.createElement('span');
        if (font.nodeName === 'SPAN') {
          span.setAttribute('style', font.getAttribute('style'));
          span.style.removeProperty('font-family');
          if (font.dataset.style) span.dataset.style = font.dataset.style;
        }
        apply(span);
        while (font.firstChild) span.append(font.firstChild);
        for (const inner of span.querySelectorAll('[style], span[data-style]')) clear(inner);
        font.replaceWith(span);
        first = first || span;
        last = span;
        // A span directly inside another span with only this child: merge them.
        const parent = span.parentElement;
        if (parent && parent.nodeName === 'SPAN' && parent.childNodes.length === 1 && !parent.classList.length) {
          merge(parent, span);
          if (!parent.getAttribute('style')) parent.removeAttribute('style');
          while (span.firstChild) parent.insertBefore(span.firstChild, span);
          span.remove();
          if (first === span) first = parent;
          if (last === span) last = parent;
        }
      }
      if (first && last) {
        const sel = window.getSelection();
        const nr = document.createRange();
        nr.setStartBefore(first);
        nr.setEndAfter(last);
        sel.removeAllRanges();
        sel.addRange(nr);
      }
    });
  }

  selectWordAtCursor() {
    const sel = window.getSelection();
    if (!sel.rangeCount || !sel.isCollapsed) return;
    const node = sel.anchorNode;
    if (!node || node.nodeType !== Node.TEXT_NODE) return;
    const text = node.data;
    let a = sel.anchorOffset;
    let b = a;
    const word = /[\p{L}\p{N}_'-]/u;
    while (a > 0 && word.test(text[a - 1])) a--;
    while (b < text.length && word.test(text[b])) b++;
    if (a === b) return;
    const r = document.createRange();
    r.setStart(node, a);
    r.setEnd(node, b);
    sel.removeAllRanges();
    sel.addRange(r);
  }

  // The computed style at the cursor (for the ribbon).
  styleAtCursor() {
    const r = this.range() || this.lastRange;
    if (!r) return null;
    let node = r.startContainer;
    if (node.nodeType !== Node.ELEMENT_NODE) node = node.parentElement;
    else if (node.childNodes[r.startOffset]?.nodeType === Node.ELEMENT_NODE && r.collapsed) {
      // inside an element, before a child: use the element itself
    }
    if (!node || !this.areaOf(node)) return null;
    return { element: node, style: getComputedStyle(node), block: this.blockOf(node) };
  }

  // The paragraph (or list item, heading, cell paragraph) that contains a node.
  blockOf(node) {
    let n = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
    while (n && n !== this.root && !this.areas.has(n)) {
      if (BLOCK_TAGS.has(n.nodeName)) return n;
      if (n.nodeName === 'TD' || n.nodeName === 'TH') return n;
      n = n.parentElement;
    }
    return null;
  }

  // The paragraphs touched by the selection.
  selectedBlocks() {
    const r = this.range() || this.lastRange;
    if (!r) return [];
    const start = this.blockOf(r.startContainer);
    const end = this.blockOf(r.endContainer);
    if (!start) return [];
    if (start === end) return [start];
    const blocks = [];
    const walker = document.createTreeWalker(this.areaOf(start) || this.root, NodeFilter.SHOW_ELEMENT, {
      acceptNode: (n) => (BLOCK_TAGS.has(n.nodeName) && !hasBlockChild(n) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP),
    });
    walker.currentNode = start;
    let n = start;
    while (n) {
      blocks.push(n);
      if (n === end || n.contains(end)) break;
      n = walker.nextNode();
    }
    return blocks;
  }

  // Sets CSS properties on the selected paragraphs.
  setBlockStyle(properties) {
    this.edit(() => {
      for (const block of this.selectedBlocks()) {
        for (const [p, v] of Object.entries(properties)) {
          if (v === null || v === '') block.style.removeProperty(p);
          else block.style.setProperty(p, v);
        }
        if (!block.getAttribute('style')) block.removeAttribute('style');
      }
    });
  }

  // Changes the left indent of the paragraphs (lists change their level instead).
  indent(delta) {
    const blocks = this.selectedBlocks();
    if (blocks.length && blocks.every((b) => b.closest('li'))) {
      this.changeListLevel(delta);
      return;
    }
    this.edit(() => {
      for (const block of blocks) {
        const current = parseFloat(block.style.marginLeft) || 0;
        const next = Math.max(0, current + delta * 48);
        if (next) block.style.marginLeft = next + 'px';
        else block.style.removeProperty('margin-left');
      }
    });
  }

  // Applies a paragraph style: heading levels become <h1>..<h6>, the others <p data-style>.
  applyParagraphStyle(style) {
    this.edit(() => {
      const tag = style.headingLevel ? `H${style.headingLevel}` : 'P';
      for (const block of this.selectedBlocks()) {
        let target = block;
        if (block.nodeName === 'LI' || block.nodeName === 'TD' || block.nodeName === 'TH') {
          // list items and cells keep their element; the style is a data attribute only
          if (style.id === 'normal') delete target.dataset.style;
          else target.dataset.style = style.id;
          continue;
        }
        if (block.nodeName !== tag) target = renameElement(block, tag);
        if (style.id === 'normal' || /^heading[1-6]$/.test(style.id)) delete target.dataset.style;
        else target.dataset.style = style.id;
      }
    });
  }

  // Inserts HTML at the cursor (sanitized first).
  insertHtml(html) {
    this.edit(() => {
      const fragment = sanitizeFragment(html);
      const holder = document.createElement('div');
      holder.append(fragment);
      repairLists(holder);
      const r = this.range();
      const startNode = r && (r.startContainer.nodeType === 1 ? r.startContainer : r.startContainer.parentElement);
      const li = startNode?.closest('li');
      const area = r && this.areaOf(r.startContainer);
      const hasBlocks = [...holder.childNodes].some((n) => n.nodeType === 1 && (BLOCK_TAGS.has(n.nodeName) || isList(n) || n.nodeName === 'TABLE'));
      if (li && area && area.contains(li) && hasBlocks) {
        // in a list: every pasted paragraph or item becomes an item of this list (as in Word)
        const caret = insertItems(r, fragmentItems(holder));
        repairLists(topList(li, area)?.parentElement || area);
        const nr = document.createRange();
        nr.setStartBefore(caret);
        nr.collapse(true);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(nr);
        caret.remove();
        return;
      }
      document.execCommand('insertHTML', false, holder.innerHTML);
      if (area) repairLists(area);
    });
  }

  // The list items of the selection (those with text of their own).
  selectedItems() {
    const items = [];
    for (const block of this.selectedBlocks()) {
      const li = block.closest('li');
      if (li && !items.includes(li)) items.push(li);
    }
    return items;
  }

  // Tab and Shift+Tab in lists, the buttons for the indent: the level of the items.
  changeListLevel(delta) {
    this.edit(() => {
      const area = this.currentArea() || this.root;
      let items = this.selectedItems();
      // the outermost selected items only (their sub-items move with them)
      items = items.filter((li) => !items.some((o) => o !== li && o.contains(li)));
      this.keepSelection(() => {
        if (delta > 0) {
          for (const li of items) if (levelOf(li, area) < MAX_LEVELS - 1) demoteItem(li, area);
        } else {
          for (const li of items.reverse()) promoteItem(li, area);
        }
      });
    });
  }

  // Inserts an element (table, picture, page break) as a block after the current paragraph.
  insertBlock(element, { after = true } = {}) {
    this.edit(() => {
      const r = this.range() || this.lastRange;
      let block = r ? this.blockOf(r.startContainer) : null;
      while (block && block.parentElement !== this.root && !['TD', 'TH'].includes(block.parentElement?.nodeName) &&
             !block.parentElement.classList.contains('ws-columns')) {
        block = block.parentElement;
      }
      if (!block) {
        this.root.append(element);
      } else if (after && !isEmptyBlock(block)) {
        block.after(element);
      } else {
        block.before(element);
        if (isEmptyBlock(block) && block.parentElement === this.root && element.nextElementSibling === block) {
          // keep the empty paragraph after a table so that one can type below it
        }
      }
      if (!element.nextElementSibling) {
        const p = document.createElement('p');
        p.append(document.createElement('br'));
        element.after(p);
      }
      const next = element.nextElementSibling;
      if (next) placeCaret(next, true);
    });
  }

  insertPageBreak() {
    const hr = document.createElement('hr');
    hr.className = 'ws-page-break';
    this.insertBlock(hr);
  }

  // data: data attributes of the picture (e.g. {media: '3'}).
  insertImage(src, width, height, data = {}) {
    this.edit(() => {
      const img = document.createElement('img');
      img.src = src;
      Object.assign(img.dataset, data);
      if (width) img.width = Math.round(width);
      if (height) img.height = Math.round(height);
      const r = this.range() || this.lastRange;
      if (r) {
        r.deleteContents();
        r.insertNode(img);
        r.setStartAfter(img);
        r.collapse(true);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
      } else {
        this.root.lastElementChild.append(img);
      }
    });
  }

  // ---------------------------------------------------------------------------
  // Events
  // ---------------------------------------------------------------------------

  onBeforeInput(e) {
    if (this.readOnly) {
      e.preventDefault();
      return;
    }
    if (e.inputType === 'historyUndo') {
      e.preventDefault();
      this.undo();
      return;
    }
    if (e.inputType === 'historyRedo') {
      e.preventDefault();
      this.redo();
      return;
    }
    this.history.typing(e.inputType);
  }

  onKeyDown(e) {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.altKey && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) this.redo();
      else this.undo();
      return;
    }
    if (mod && !e.altKey && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      this.redo();
      return;
    }
    if (this.readOnly) return;
    if (e.key === 'Tab' && !mod && !e.altKey) {
      const r = this.range();
      const cell = r && r.startContainer.parentElement?.closest('td, th');
      const li = r && this.blockOf(r.startContainer)?.closest('li');
      // in a list: at the start of an item or with a selection the level changes (as in Word)
      if (li && (!r.collapsed || atItemStart(li, r) || e.shiftKey)) {
        e.preventDefault();
        this.changeListLevel(e.shiftKey ? -1 : 1);
        return;
      }
      if (cell && this.root.contains(cell)) {
        e.preventDefault();
        moveToCell(cell, e.shiftKey ? -1 : 1, this);
        return;
      }
      e.preventDefault();
      this.edit(() => document.execCommand('insertText', false, '\t'));
      return;
    }
    if ((e.key === 'Enter' || e.key === 'Backspace') && !mod && !e.shiftKey && !e.altKey && this.listKey(e.key)) {
      e.preventDefault();
      return;
    }
    if (e.key === 'Enter' && mod && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      this.insertPageBreak();
      return;
    }
    // The page layout puts invisible spacers into paragraphs that continue on the next page.
    // Backspace and Delete must not stop at them.
    if (e.key === 'Backspace' || e.key === 'Delete') skipPushSpacer(e.key === 'Backspace');
    if (e.key === ' ' && this.autoList) {
      if (this.tryAutoList()) e.preventDefault();
    }
  }

  // Enter in an empty item ends the list (or goes one level up); Backspace at the start of an
  // item removes its number. True if the key was handled.
  listKey(key) {
    const r = this.range();
    if (!r || !r.collapsed) return false;
    const block = this.blockOf(r.startContainer);
    const li = block?.nodeName === 'LI' ? block : null;
    const area = this.areaOf(r.startContainer);
    if (!li || !area || !atItemStart(li, r)) return false;
    const empty = !ownText(li);
    if (key === 'Enter' && !empty) return false;
    this.edit(() => {
      let target;
      if (key === 'Enter') target = promoteItem(li, area);
      else target = removeNumber(li, area);
      if (target) placeCaret(target, true);
    });
    return true;
  }

  // "1. ", "a) ", "- ", "* " at the start of a paragraph start a list (when the setting is on).
  tryAutoList() {
    const r = this.range();
    if (!r || !r.collapsed) return false;
    const block = this.blockOf(r.startContainer);
    if (!block || block.nodeName !== 'P' || block.closest('li, td, th')) return false;
    const before = document.createRange();
    before.selectNodeContents(block);
    before.setEnd(r.startContainer, r.startOffset);
    const text = before.toString();
    let kind = null;
    let start = 1;
    let type = null;
    let m;
    if (/^[*•\-]$/.test(text)) kind = 'ul';
    else if ((m = /^(\d{1,4})[.)]$/.exec(text))) {
      kind = 'ol';
      start = Number(m[1]);
    } else if ((m = /^([a-z])[.)]$/.exec(text))) {
      kind = 'ol';
      type = 'a';
      start = m[1].charCodeAt(0) - 96;
    } else if ((m = /^([A-Z])[.)]$/.exec(text))) {
      kind = 'ol';
      type = 'A';
      start = m[1].charCodeAt(0) - 64;
    }
    if (!kind) return false;
    this.edit(() => {
      before.deleteContents();
      if (!block.textContent && !block.querySelector('img, br')) block.append(document.createElement('br'));
      placeCaret(block, false);
      document.execCommand(kind === 'ul' ? 'insertUnorderedList' : 'insertOrderedList');
      const list = this.range()?.startContainer && (this.range().startContainer.nodeType === 1 ? this.range().startContainer : this.range().startContainer.parentElement).closest('ol, ul');
      if (list && kind === 'ol') {
        if (start !== 1) list.start = start;
        if (type) list.type = type;
      }
      if (list && kind === 'ul' && text === '-') list.classList.add('dash');
    });
    this.dispatchEvent(new CustomEvent('autolist'));
    return true;
  }

  onPaste(e) {
    if (this.readOnly) return;
    e.preventDefault();
    const data = e.clipboardData;
    const files = [...data.files].filter((f) => f.type.startsWith('image/'));
    if (files.length) {
      for (const file of files) this.insertImageFile(file);
      return;
    }
    const html = data.getData('text/html');
    if (html) {
      this.insertHtml(html);
    } else {
      const text = data.getData('text/plain');
      this.edit(() => document.execCommand('insertText', false, text));
    }
  }

  onCopy(e, cut) {
    const r = this.range();
    if (!r || r.collapsed) return;
    e.preventDefault();
    const holder = document.createElement('div');
    holder.append(r.cloneContents());
    // items of one list: in a list with its definition, so that they stay a list elsewhere
    const common = r.commonAncestorContainer;
    if (common.nodeType === 1 && isList(common) && holder.querySelector(':scope > li')) {
      const area = this.areaOf(common) || this.root;
      const level = levelOf(common, area);
      const levels = definitionOf(topList(common, area) || common);
      const wrap = document.createElement(common.nodeName.toLowerCase());
      wrap.dataset.list = definitionToString(shiftDefinition(levels, level));
      wrap.append(...holder.childNodes);
      holder.append(wrap);
    }
    const clean = cleanForSave(holder);
    e.clipboardData.setData('text/html', clean.innerHTML);
    e.clipboardData.setData('text/plain', clean.innerText ?? clean.textContent);
    if (cut && !this.readOnly) this.edit(() => r.deleteContents());
  }

  onDrop(e) {
    const files = [...(e.dataTransfer?.files || [])].filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    e.preventDefault();
    const pos = document.caretRangeFromPoint(e.clientX, e.clientY);
    if (pos) {
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(pos);
    }
    for (const file of files) this.insertImageFile(file);
  }

  onClick(e) {
    const link = e.target.closest('a[href]');
    if (link && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      window.ws.openExternal(link.href);
    }
    if (e.target.nodeName === 'IMG') {
      const r = document.createRange();
      r.selectNode(e.target);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
      this.selectedImage = e.target;
      this.dispatchEvent(new Event('selection'));
    }
  }

  insertImageFile(file) {
    if (file.size > 100 * 1024 * 1024) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxWidth = this.contentWidth ? this.contentWidth : 600;
        const scale = img.naturalWidth > maxWidth ? maxWidth / img.naturalWidth : 1;
        this.insertImage(reader.result, img.naturalWidth * scale, img.naturalHeight * scale);
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  undo() {
    this.history.undo();
  }

  redo() {
    this.history.redo();
  }

  // The picture at the cursor or selected.
  currentImage() {
    const r = this.range() || this.lastRange;
    if (!r) return null;
    if (this.selectedImage && this.root.contains(this.selectedImage)) {
      const sel = window.getSelection();
      if (sel.rangeCount && sel.getRangeAt(0).intersectsNode(this.selectedImage)) return this.selectedImage;
    }
    const node = r.startContainer.childNodes?.[r.startOffset];
    if (node && node.nodeName === 'IMG') return node;
    const before = r.startContainer.childNodes?.[r.startOffset - 1];
    if (before && before.nodeName === 'IMG') return before;
    return null;
  }

  currentCell() {
    const r = this.range() || this.lastRange;
    if (!r) return null;
    const n = r.startContainer.nodeType === 1 ? r.startContainer : r.startContainer.parentElement;
    const cell = n?.closest('td, th');
    return cell && this.root.contains(cell) ? cell : null;
  }

  // Text of the document for counting words.
  // The text of the document with a line break after every block (innerText does not work on
  // the detached copy, which is not rendered).
  plainText() {
    const copy = cleanForSave(this.root);
    for (const e of copy.querySelectorAll('p, h1, h2, h3, h4, h5, h6, pre, blockquote, li, td, th, tr, br, hr, div')) {
      e.after(e.nodeName === 'TD' || e.nodeName === 'TH' ? '\t' : '\n');
    }
    return copy.textContent || '';
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function isAtomic(node) {
  return node.nodeType === Node.ELEMENT_NODE &&
    (node.nodeName === 'IMG' || node.nodeName === 'BR' || node.nodeName === 'HR' ||
     node.classList.contains('ws-push') || node.contentEditable === 'false');
}

export function isBlockElement(n) {
  return BLOCK_TAGS.has(n.nodeName) || n.nodeName === 'UL' || n.nodeName === 'OL' || n.nodeName === 'TABLE' ||
    n.nodeName === 'TR' || n.nodeName === 'TD' || n.nodeName === 'TH';
}

function inSpacer(textNode) {
  return !!textNode.parentElement?.closest('.ws-push');
}

function hasBlockChild(n) {
  for (const c of n.children) if (BLOCK_TAGS.has(c.nodeName) || c.nodeName === 'UL' || c.nodeName === 'OL' || c.nodeName === 'TABLE') return true;
  return false;
}

function isEmptyBlock(block) {
  return BLOCK_TAGS.has(block.nodeName) && !block.textContent.replace(/\u200b/g, '') && !block.querySelector('img, table, hr');
}

export function renameElement(element, tag) {
  const next = document.createElement(tag);
  for (const attr of element.attributes) next.setAttribute(attr.name, attr.value);
  while (element.firstChild) next.append(element.firstChild);
  element.replaceWith(next);
  return next;
}

// True if the cursor is at the start of the text of a list item.
function atItemStart(li, r) {
  const before = document.createRange();
  before.setStart(li, 0);
  try {
    before.setEnd(r.startContainer, r.startOffset);
  } catch {
    return false;
  }
  const frag = before.cloneContents();
  return !frag.textContent.replace(/\u200b/g, '') && !frag.querySelector('img');
}

// The text of an item without its nested lists.
function ownText(li) {
  let text = '';
  for (const n of li.childNodes) {
    if (n.nodeType === 1 && (n.nodeName === 'OL' || n.nodeName === 'UL')) continue;
    if (n.nodeType === 1 && n.querySelector('img')) return 'img';
    text += n.textContent;
  }
  return text.replace(/\u200b/g, '').trim();
}

export function placeCaret(element, atStart) {
  const r = document.createRange();
  r.selectNodeContents(element);
  r.collapse(atStart);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(r);
}

function moveToCell(cell, delta, editor) {
  const table = cell.closest('table');
  const cells = [...table.querySelectorAll('td, th')].filter((c) => c.closest('table') === table);
  const i = cells.indexOf(cell) + delta;
  if (i >= 0 && i < cells.length) {
    const r = document.createRange();
    r.selectNodeContents(cells[i]);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  } else if (delta > 0) {
    // Tab in the last cell adds a row, as in other word processors.
    editor.dispatchEvent(new CustomEvent('table-command', { detail: 'rowBelow' }));
  }
}

function skipPushSpacer(backward) {
  const sel = window.getSelection();
  if (!sel.rangeCount || !sel.isCollapsed) return;
  const r = sel.getRangeAt(0);
  let node = r.startContainer;
  let offset = r.startOffset;
  let neighbour;
  if (node.nodeType === Node.TEXT_NODE) {
    if (backward && offset > 0) return;
    if (!backward && offset < node.length) return;
    neighbour = backward ? node.previousSibling : node.nextSibling;
  } else {
    neighbour = backward ? node.childNodes[offset - 1] : node.childNodes[offset];
  }
  if (neighbour && neighbour.nodeType === 1 && neighbour.classList.contains('ws-push')) {
    const nr = document.createRange();
    if (backward) nr.setStartBefore(neighbour);
    else nr.setStartAfter(neighbour);
    nr.collapse(true);
    sel.removeAllRanges();
    sel.addRange(nr);
  }
}
