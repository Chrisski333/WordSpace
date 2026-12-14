// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// The page view: the editable text lies on top of a column of paper sheets. After each change
// the text is distributed over the pages:
//   - a paragraph (or list item, table) that does not fit on the rest of a page moves to the next
//     page (its top margin is enlarged; the original value is kept in data-pm),
//   - a paragraph that is too long for the rest of the page is split between two lines: an
//     invisible spacer (<span class="ws-push">) moves the following lines to the next page,
//   - a page break (<hr class="ws-page-break">) and "page break before" start a new page.
// The helpers never reach a saved file: cleanForSave() removes them (sanitize.js).
// Headers and footers are drawn into the margins of every sheet, with {PAGE} and {PAGES}
// replaced by the page number and the number of pages.

import { isSection, styleSections } from './columns.js';
import { el } from './ui.js';
import { formatNumber } from './numbering.js';
import { defaultNoteFormats, kindOf, noteLabels, noteMarks } from './notes.js';
import { sanitizeNoteHtml } from './sanitize.js';

const NOTE_SEPARATOR = 14;  // space above the footnotes of a page (with the short rule)
const ENDNOTE_GAP = 24;     // space between the text and the endnotes

export const MM = 96 / 25.4;  // CSS pixels per millimetre
export const PAGE_GAP = 24;   // pixels between two sheets

export const PAPER_SIZES = {
  A4: [210, 297], A3: [297, 420], A5: [148, 210], Letter: [215.9, 279.4], Legal: [215.9, 355.6],
};

export function defaultPage() {
  return { size: 'A4', width: 210, height: 297, orientation: 'portrait', margins: { left: 25, top: 25, right: 25, bottom: 20 } };
}

export function defaultHeaderFooter() {
  return {
    differentFirstPage: false, differentOddEven: false, numberFormat: 'arabic', firstNumber: 1,
    header: { primary: '', first: '', even: '' }, footer: { primary: '', first: '', even: '' },
  };
}

// Page size in millimetres, turned for landscape.
export function pageSizeMm(page) {
  let [w, h] = page.size === 'Custom' || !PAPER_SIZES[page.size] ? [page.width, page.height] : PAPER_SIZES[page.size];
  if (page.orientation === 'landscape' ? w < h : w > h) [w, h] = [h, w];
  return [w, h];
}

export class PageView extends EventTarget {
  constructor(scroller, editor) {
    super();
    this.scroller = scroller;
    this.editor = editor;
    this.page = defaultPage();
    this.hf = defaultHeaderFooter();
    this.noteFormats = defaultNoteFormats();
    this.zoom = 1;
    this.mode = 'print';  // print | web | read | outline
    this.pageCount = 1;
    this.pageTops = [];   // top of every unit's page, for the page number at the cursor
    this.zoomer = el('div', { id: 'zoomer' });
    this.canvas = el('div', { id: 'canvas' });
    this.sheets = el('div', { id: 'sheets' });
    // the footnotes and endnotes, edited where they stand
    this.noteLayer = el('div', { id: 'notes-layer', class: 'ws-doc' });
    this.noteItems = new Map();  // mark -> item element
    this.notePlacement = { items: [], areas: [] };
    this.canvas.append(this.sheets, editor.root, this.noteLayer);
    this.setupNotes();
    this.zoomer.append(this.canvas);
    scroller.append(this.zoomer);
    this.scheduled = 0;
    this.hfEditing = null;
    scroller.addEventListener('scroll', () => this.dispatchEvent(new Event('scroll')));
    new ResizeObserver(() => this.updateSize()).observe(scroller);
    // Pictures change their size when they are loaded; the layout follows.
    editor.root.addEventListener('load', () => this.schedule(), true);
  }

  get printLayout() {
    return this.mode === 'print' || this.mode === 'outline';
  }

  geometry() {
    const [wMm, hMm] = pageSizeMm(this.page);
    const m = this.page.margins;
    const W = wMm * MM;
    const H = hMm * MM;
    return {
      W, H, ml: m.left * MM, mr: m.right * MM, mt: m.top * MM, mb: m.bottom * MM,
      contentW: W - (m.left + m.right) * MM, contentH: H - (m.top + m.bottom) * MM,
    };
  }

  setMode(mode) {
    this.mode = mode;
    document.body.dataset.view = mode;
    this.editor.readOnly = mode === 'read';
    this.editor.root.contentEditable = mode === 'read' ? 'false' : 'true';
    this.layoutNow();
  }

  setZoom(zoom) {
    this.zoom = Math.min(5, Math.max(0.1, zoom));
    this.updateSize();
    this.dispatchEvent(new Event('zoom'));
  }

  setPage(page) {
    this.page = page;
    this.layoutNow();
  }

  // Re-layout soon (after typing) or now (after a command).
  schedule() {
    if (this.scheduled) return;
    this.scheduled = requestAnimationFrame(() => {
      this.scheduled = 0;
      this.layoutNow();
    });
  }

  layoutNow() {
    if (this.scheduled) {
      cancelAnimationFrame(this.scheduled);
      this.scheduled = 0;
    }
    const g = this.geometry();
    const root = this.editor.root;
    this.editor.contentWidth = g.contentW;
    if (this.printLayout) {
      root.style.width = g.contentW + 'px';
      root.style.left = g.ml + 'px';
      root.style.top = g.mt + 'px';
      this.canvas.style.width = g.W + 'px';
      // Every page of a section with columns is one row of its columns.
      styleSections(root);
      root.style.setProperty('--ws-col-height', `${g.contentH}px`);
      root.style.setProperty('--ws-col-row-gap', `${g.H + PAGE_GAP - g.contentH}px`);
      this.paginate(g);
    } else {
      this.clearHelpers();
      styleSections(root);
      root.style.width = '';
      root.style.left = '';
      root.style.top = '';
      this.canvas.style.width = '';
      this.pageCount = 1;
      this.sheets.replaceChildren();
      this.renderNoteItems(noteMarks(root), g);
      this.clearNotePositions();
    }
    this.updateSize();
    this.dispatchEvent(new Event('layout'));
  }

  updateSize() {
    const z = this.zoom;
    if (this.printLayout) {
      const g = this.geometry();
      const height = this.pageCount * (g.H + PAGE_GAP) - PAGE_GAP;
      this.canvas.style.transform = `scale(${z})`;
      this.canvas.style.height = height + 'px';
      this.zoomer.style.width = g.W * z + 'px';
      this.zoomer.style.height = height * z + 'px';
      this.editor.root.style.fontSize = '';
    } else {
      this.canvas.style.transform = '';
      this.canvas.style.height = '';
      this.zoomer.style.width = '';
      this.zoomer.style.height = '';
      // web and read view: the zoom changes the text size, the lines fill the window
      this.editor.root.style.zoom = String(z);
    }
    if (this.printLayout) this.editor.root.style.zoom = '';
  }

  // Removes spacers and pushed margins.
  clearHelpers() {
    const root = this.editor.root;
    for (const spacer of root.querySelectorAll('.ws-push')) {
      const prev = spacer.previousSibling;
      const next = spacer.nextSibling;
      spacer.remove();
      if (prev && next && prev.nodeType === Node.TEXT_NODE && next.nodeType === Node.TEXT_NODE) {
        const sel = window.getSelection();
        const inNext = sel.rangeCount && sel.anchorNode === next ? sel.anchorOffset : -1;
        const length = prev.length;
        prev.appendData(next.data);
        next.remove();
        if (inNext >= 0) {
          const r = document.createRange();
          r.setStart(prev, length + inNext);
          r.collapse(true);
          sel.removeAllRanges();
          sel.addRange(r);
        }
      }
    }
    for (const pushed of root.querySelectorAll('[data-pm]')) {
      const original = pushed.getAttribute('data-pm');
      if (original) pushed.style.marginTop = original;
      else pushed.style.removeProperty('margin-top');
      pushed.removeAttribute('data-pm');
      if (!pushed.getAttribute('style')) pushed.removeAttribute('style');
    }
  }

  // The units that move between pages: top-level paragraphs, tables, pictures; the items of lists.
  units() {
    const out = [];
    const add = (container) => {
      for (const child of container.children) {
        if (child.classList.contains('ws-push')) continue;
        if (child.nodeName === 'UL' || child.nodeName === 'OL') add(child);
        else out.push(child);
      }
    };
    add(this.editor.root);
    return out;
  }

  paginate(g) {
    this.clearHelpers();
    const root = this.editor.root;
    const z = this.zoom;
    const base = root.getBoundingClientRect();
    const step = g.H + PAGE_GAP;
    const C = g.contentH;
    const units = this.units();

    // Phase 1: measure everything in the clean layout, and the notes.
    const unitIndex = new Map(units.map((u, i) => [u, i]));
    const measured = units.map((u) => {
      const r = u.getBoundingClientRect();
      return { el: u, top: (r.top - base.top) / z, bottom: (r.bottom - base.top) / z, marks: [] };
    });
    const marks = noteMarks(root);
    for (const mark of marks) {
      let n = mark;
      while (n && n !== root && !unitIndex.has(n)) n = n.parentElement;
      if (!n || n === root) continue;
      const r = mark.getBoundingClientRect();
      measured[unitIndex.get(n)].marks.push({ mark, top: (r.top - base.top) / z });
    }
    const heights = this.renderNoteItems(marks, g);

    // Phase 2: decide where pages begin, with room for the footnotes of every page. The room
    // depends on the pages of the marks, so this is repeated until it does not change.
    let reserve = [];
    let plan = null;
    for (let pass = 0; pass < 6; pass++) {
      plan = this.plan(measured, g, reserve);
      const next = [];
      for (const [mark, page] of plan.notePages) {
        if (kindOf(mark) !== 'foot') continue;
        next[page] = (next[page] || NOTE_SEPARATOR) + heights.get(mark);
      }
      for (let i = 0; i < next.length; i++) if (next[i]) next[i] = Math.min(next[i], C * 0.75);
      const same = next.length === reserve.length && next.every((v, i) => (v || 0) === (reserve[i] || 0));
      reserve = next;
      if (same) break;
      if (pass === 5) plan = this.plan(measured, g, reserve);
    }

    // Phase 3: write. Spacers first (they do not change the measured points of other units).
    // in reverse order: a split text node keeps the offsets of the earlier points valid
    for (const sp of [...plan.spacers].reverse()) {
      const spacer = document.createElement('span');
      spacer.className = 'ws-push';
      spacer.contentEditable = 'false';
      spacer.style.height = sp.height + 'px';
      insertAt(sp.point, spacer);
    }
    for (const p of plan.pushes) {
      const el2 = p.el;
      el2.setAttribute('data-pm', el2.style.marginTop || '');
      // The gap to the previous unit already contains the collapsed margins.
      el2.style.marginTop = Math.max(0, p.gap) + p.add + 'px';
    }

    // The footnotes at the bottom of their pages, the endnotes after the text.
    const pageEnd = (page) => page * step + C - (reserve[page] || 0);
    const items = [];
    const areas = [];
    const used = [];
    for (const mark of marks) {
      if (kindOf(mark) !== 'foot' || !plan.notePages.has(mark)) continue;
      const page = plan.notePages.get(mark);
      if (!areas[page]) areas[page] = { page, top: pageEnd(page) + NOTE_SEPARATOR, height: reserve[page] };
      used[page] = used[page] || 0;
      items.push({ mark, page, top: areas[page].top + used[page] });
      used[page] += heights.get(mark);
    }
    let end = plan.last;
    const endnotes = marks.filter((m) => kindOf(m) === 'end');
    let endArea = null;
    if (endnotes.length) {
      let y = plan.last + ENDNOTE_GAP;
      let page = Math.floor(y / step);
      if (y > pageEnd(page) - 20) {
        page++;
        y = page * step;
      }
      endArea = { page, top: y };
      y += NOTE_SEPARATOR;
      for (const mark of endnotes) {
        const h = heights.get(mark);
        page = Math.floor(y / step);
        if (y + h > pageEnd(page) + 0.5 && y > page * step + 0.5) {
          page++;
          y = page * step;
        }
        items.push({ mark, page, top: y });
        y += h;
      }
      end = Math.max(end, y);
    }
    this.notePlacement = { items, areas: areas.filter(Boolean), endArea };

    this.pageCount = Math.max(1, Math.floor(Math.max(0, end - 1) / step) + 1);
    this.headingPages = plan.headings;
    this.measured = measured;
    this.renderSheets(g);
    this.placeNoteItems(g);
  }

  // Where pages begin, for the given room of the footnotes per page (pure computation on the
  // measured clean layout). Returns the pushes, the spacers and the page of every note mark.
  plan(measured, g, reserve) {
    const step = g.H + PAGE_GAP;
    const C = g.contentH;
    const base = this.editor.root.getBoundingClientRect();
    const z = this.zoom;
    const pageEnd = (page) => page * step + C - (reserve[page] || 0);
    const pushes = [];   // {el, add} enlarges the top margin
    const spacers = [];  // {point, height}
    const notePages = new Map();
    const headings = [];
    let S = 0;           // the shift of everything after the last push
    let forceNext = false;
    for (let i = 0; i < measured.length; i++) {
      const m = measured[i];
      const u = m.el;
      const top = m.top + S;
      const bottom = m.bottom + S;
      const page = Math.floor(top / step);
      // A section with columns starts on a new page, and so does the text after it.
      const breakBefore = i > 0 && (forceNext || isSection(u) || u.style.breakBefore === 'page' || u.style.pageBreakBefore === 'always');
      forceNext = false;
      let d = 0;       // added to the top margin of the unit
      let extra = 0;   // added inside the unit (spacers)
      const local = []; // spacers of this unit: {cleanTop, height}
      if (breakBefore) {
        // A new page after the page of the previous unit.
        const previousPage = Math.floor((measured[i - 1].finalBottom - 1) / step);
        d = Math.max(0, (previousPage + 1) * step - top);
      } else if (top > pageEnd(page) - 0.5) {
        d = (page + 1) * step - top;  // the unit would start in the bottom margin or the gap
      } else if (bottom > pageEnd(page) + 0.5) {
        if (!splittable(u)) {
          if (top > page * step + 0.5) d = (page + 1) * step - top;
        } else {
          // Split between lines; the lines that do not fit go to the next page.
          if (!m.lines) m.lines = lineBoxes(u, base, z);
          const lines = m.lines;
          let current = page;
          for (let k = 0; k < lines.length; k++) {
            const lt = lines[k].top + S + d + extra;
            const lb = lines[k].bottom + S + d + extra;
            const limit = pageEnd(current);
            const atPageTop = lt <= current * step + 0.5;
            if (lt > limit - 0.5 || (lb > limit + 0.5 && !atPageTop)) {
              const h = (current + 1) * step - lt;
              if (k === 0) {
                d += h;
              } else {
                if (!lines[k].point) lines[k].point = lineStart(u, lines[k], base, z) || 'none';
                if (lines[k].point === 'none') break;
                spacers.push({ point: lines[k].point, height: h });
                local.push({ cleanTop: lines[k].top, height: h });
                extra += h;
              }
              current++;
            } else if (lb > limit + 0.5) {
              // a line taller than the page: it stays, the next line begins a new page
              current = Math.floor(lb / step);
            }
          }
        }
      }
      if (d) pushes.push({ el: u, add: d, gap: m.top - (i === 0 ? 0 : measured[i - 1].bottom) });
      S += d;
      m.finalTop = m.top + S;
      for (const { mark, top: markTop } of m.marks) {
        let y = markTop + S;
        for (const sp of local) if (sp.cleanTop <= markTop + 1) y += sp.height;
        notePages.set(mark, Math.max(0, Math.floor((y + 3) / step)));
      }
      S += extra;
      m.finalBottom = m.bottom + S;
      if (u.nodeName === 'HR' && u.classList.contains('ws-page-break')) forceNext = true;
      if (u.style.breakAfter === 'page' || u.style.pageBreakAfter === 'always') forceNext = true;
      if (/^H[1-6]$/.test(u.nodeName)) headings.push({ el: u, page: Math.floor(m.finalTop / step) });
      if (isSection(u)) {
        forceNext = true;
        for (const h of u.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
          const top = (h.getBoundingClientRect().top - base.top) / z + S;
          headings.push({ el: h, page: Math.max(0, Math.floor((top + 3) / step)) });
        }
      }
    }
    const last = measured.length ? measured[measured.length - 1].finalBottom : 0;
    return { pushes, spacers, notePages, headings, last };
  }

  // ---------------------------------------------------------------------------
  // Footnotes and endnotes
  // ---------------------------------------------------------------------------

  setupNotes() {
    const layer = this.noteLayer;
    const itemOf = (node) => node?.closest?.('.ws-note-item');
    layer.addEventListener('beforeinput', (e) => {
      if (itemOf(e.target)) this.editor.history.typing(e.inputType || 'insertText');
    });
    layer.addEventListener('input', (e) => {
      const item = itemOf(e.target);
      if (item) this.syncNote(item);
    });
    this.editor.addEventListener('areachange', (e) => {
      const item = itemOf(e.detail);
      if (item) this.syncNote(item);
    });
    layer.addEventListener('paste', (e) => {
      if (!itemOf(e.target)) return;
      e.preventDefault();
      const html = e.clipboardData.getData('text/html');
      if (html) document.execCommand('insertHTML', false, sanitizeNoteHtml(html));
      else document.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
    });
    layer.addEventListener('keydown', (e) => {
      const item = itemOf(e.target);
      if (item && e.key === 'Escape') {
        e.preventDefault();
        this.returnToMark(item.noteMark);
      }
    });
    // a click on the label goes back to the mark in the text
    layer.addEventListener('mousedown', (e) => {
      const label = e.target.closest('.ws-note-label');
      if (label) {
        e.preventDefault();
        this.returnToMark(itemOf(label).noteMark);
      }
    });
    // a click on a mark in the text opens its note
    this.editor.root.addEventListener('click', (e) => {
      const mark = e.target.closest?.('sup.ws-note');
      if (mark && this.editor.root.contains(mark)) this.focusNote(mark);
    });
  }

  // Copies the text of an edited note into its mark.
  syncNote(item) {
    const mark = item.noteMark;
    if (!mark?.isConnected) return;
    const text = item.querySelector('.ws-note-text');
    const html = text.textContent.trim() || text.querySelector('img') ? text.innerHTML : '';
    if (mark.dataset.note === html) return;
    mark.dataset.note = html;
    this.editor.changed('note');
  }

  // The note items for all marks: existing ones are kept (with the cursor in them).
  renderNoteItems(marks, g) {
    const labels = noteLabels(this.editor.root, this.noteFormats);
    const next = new Map();
    const active = document.activeElement;
    for (const area of [...this.editor.areas]) {
      if (area.classList.contains('ws-note-text')) this.editor.areas.delete(area);
    }
    for (const mark of marks) {
      let item = this.noteItems.get(mark);
      if (!item) {
        item = el('div', { class: 'ws-note-item' },
          el('span', { class: 'ws-note-label', title: '' }),
          el('div', { class: 'ws-note-text', contenteditable: this.mode === 'read' ? 'false' : 'true', spellcheck: 'true' }));
        item.noteMark = mark;
      }
      item.dataset.kind = kindOf(mark);
      item.firstChild.textContent = labels.get(mark);
      const text = item.lastChild;
      text.contentEditable = this.mode === 'read' ? 'false' : 'true';
      const html = mark.dataset.note || '<p><br></p>';
      if (!text.contains(active) && text.innerHTML !== html) text.innerHTML = html;
      if (this.printLayout) item.style.width = g.contentW + 'px';
      else item.style.width = '';
      this.editor.areas.add(text);
      next.set(mark, item);
    }
    for (const [mark, item] of this.noteItems) if (!next.has(mark)) item.remove();
    this.noteItems = next;
    // in document order
    const ordered = [...next.values()];
    const existing = [...this.noteLayer.querySelectorAll(':scope > .ws-note-item')];
    if (ordered.length !== existing.length || ordered.some((item, i) => existing[i] !== item)) {
      const focused = ordered.find((item) => item.contains(active));
      for (const item of ordered) if (item !== focused) this.noteLayer.append(item);
      if (focused) {
        // keep the focused item in place (moving it would lose the cursor), the others around it
        const index = ordered.indexOf(focused);
        for (let i = index + 1; i < ordered.length; i++) this.noteLayer.append(ordered[i]);
      }
    }
    for (const rule of this.noteLayer.querySelectorAll(':scope > .ws-note-rule')) rule.remove();
    const heights = new Map();
    if (this.printLayout) {
      for (const [mark, item] of next) {
        item.style.position = 'absolute';
        item.style.left = g.ml + 'px';
        heights.set(mark, item.offsetHeight);
      }
    }
    return heights;
  }

  placeNoteItems(g) {
    for (const { mark, top } of this.notePlacement.items) {
      const item = this.noteItems.get(mark);
      if (item) item.style.top = g.mt + top + 'px';
    }
    const rule = (top, kind) => {
      const line = el('div', { class: 'ws-note-rule' });
      line.dataset.kind = kind;
      Object.assign(line.style, { left: g.ml + 'px', top: g.mt + top - NOTE_SEPARATOR / 2 + 'px' });
      this.noteLayer.append(line);
    };
    for (const area of this.notePlacement.areas) rule(area.top, 'foot');
    if (this.notePlacement.endArea) rule(this.notePlacement.endArea.top + NOTE_SEPARATOR, 'end');
  }

  // Web and reading view: the notes follow the text.
  clearNotePositions() {
    this.notePlacement = { items: [], areas: [], endArea: null };
    for (const item of this.noteItems.values()) {
      item.style.position = '';
      item.style.top = '';
      item.style.left = '';
      item.style.width = '';
    }
    for (const rule of this.noteLayer.querySelectorAll('.ws-note-rule')) rule.remove();
  }

  focusNote(mark) {
    if (!this.noteItems.has(mark)) this.layoutNow();
    const item = this.noteItems.get(mark);
    if (!item) return;
    const text = item.querySelector('.ws-note-text');
    text.focus({ preventScroll: true });
    const sel = window.getSelection();
    const r = document.createRange();
    r.selectNodeContents(text);
    r.collapse(false);
    sel.removeAllRanges();
    sel.addRange(r);
    item.scrollIntoView({ block: 'nearest' });
  }

  returnToMark(mark) {
    if (!mark?.isConnected) return;
    this.editor.root.focus({ preventScroll: true });
    const r = document.createRange();
    r.setStartAfter(mark);
    r.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
    mark.scrollIntoView({ block: 'nearest' });
  }

  // The page of a node (0-based), from its position.
  pageOf(node) {
    if (!this.printLayout || !node) return 0;
    const el2 = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    if (!el2) return 0;
    const base = this.editor.root.getBoundingClientRect();
    const r = el2.getBoundingClientRect();
    const g = this.geometry();
    const y = (r.top - base.top) / this.zoom + g.mt;
    return Math.max(0, Math.min(this.pageCount - 1, Math.floor(y / (g.H + PAGE_GAP))));
  }

  // The page in the middle of the window.
  visiblePage() {
    if (!this.printLayout) return 0;
    const g = this.geometry();
    const y = (this.scroller.scrollTop + this.scroller.clientHeight / 3) / this.zoom;
    return Math.max(0, Math.min(this.pageCount - 1, Math.floor(y / (g.H + PAGE_GAP))));
  }

  scrollToPage(page) {
    const g = this.geometry();
    this.scroller.scrollTop = page * (g.H + PAGE_GAP) * this.zoom;
  }

  // ---------------------------------------------------------------------------
  // Sheets with headers and footers
  // ---------------------------------------------------------------------------

  partHtml(part, pageIndex) {
    const hf = this.hf;
    const number = pageIndex + 1;
    const kinds = hf[part];
    if (hf.differentFirstPage && pageIndex === 0) return { kind: 'first', html: kinds.first };
    if (hf.differentOddEven && number % 2 === 0) return { kind: 'even', html: kinds.even };
    return { kind: 'primary', html: kinds.primary };
  }

  renderSheets(g) {
    const existing = this.sheets.children;
    while (existing.length > this.pageCount) existing[existing.length - 1].remove();
    for (let i = 0; i < this.pageCount; i++) {
      let sheet = existing[i];
      if (!sheet) {
        sheet = el('div', { class: 'sheet' },
          el('div', { class: 'sheet-header' }), el('div', { class: 'sheet-footer' }));
        sheet.dataset.page = String(i);
        this.sheets.append(sheet);
      }
      Object.assign(sheet.style, { top: i * (g.H + PAGE_GAP) + 'px', width: g.W + 'px', height: g.H + 'px' });
      const header = sheet.firstChild;
      const footer = sheet.lastChild;
      Object.assign(header.style, { left: g.ml + 'px', right: g.mr + 'px', bottom: g.H - g.mt + 8 + 'px' });
      Object.assign(footer.style, { left: g.ml + 'px', right: g.mr + 'px', top: g.H - g.mb + 8 + 'px' });
      for (const [part, node] of [['header', header], ['footer', footer]]) {
        if (this.hfEditing && this.hfEditing.node === node) continue;
        const { kind, html } = this.partHtml(part, i);
        node.dataset.part = part;
        node.dataset.kind = kind;
        node.innerHTML = this.fillFields(html, i);
      }
    }
  }

  fillFields(html, pageIndex) {
    if (!html) return '';
    const n = pageIndex + Number(this.hf.firstNumber || 1);
    const total = this.pageCount + Number(this.hf.firstNumber || 1) - 1;
    return html.replace(/\{PAGE\}/g, formatNumber(n, this.hf.numberFormat))
      .replace(/\{PAGES\}/g, formatNumber(total, this.hf.numberFormat));
  }
}

function splittable(u) {
  return ['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'PRE', 'BLOCKQUOTE'].includes(u.nodeName);
}

// The lines of a paragraph: rectangles of its text, merged per line (top/bottom relative to base).
function lineBoxes(unit, base, z) {
  const range = document.createRange();
  range.selectNodeContents(unit);
  const rects = [...range.getClientRects()].filter((r) => r.height > 0)
    .map((r) => ({ top: (r.top - base.top) / z, bottom: (r.bottom - base.top) / z, left: r.left, right: r.right }))
    .sort((a, b) => a.top - b.top);
  const lines = [];
  for (const r of rects) {
    const line = lines[lines.length - 1];
    if (line && r.top < line.bottom - 2) {
      line.top = Math.min(line.top, r.top);
      line.bottom = Math.max(line.bottom, r.bottom);
    } else {
      lines.push({ ...r });
    }
  }
  return lines;
}

// The DOM point where a line begins: the first character or picture whose box is in the line.
function lineStart(unit, line, base, z) {
  const items = [];
  const walker = document.createTreeWalker(unit, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode: (n) => {
      if (n.nodeType === Node.TEXT_NODE) return n.data.length ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      return n.nodeName === 'IMG' ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
    },
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) items.push(n);
  const r = document.createRange();
  const topOf = (node, offset) => {
    if (node.nodeType !== Node.TEXT_NODE) {
      return (node.getBoundingClientRect().bottom - base.top) / z;
    }
    r.setStart(node, offset);
    r.setEnd(node, offset + 1);
    const rects = r.getClientRects();
    const rect = rects[rects.length - 1] || r.getBoundingClientRect();
    return (rect.bottom - base.top) / z;
  };
  const threshold = line.top + 1;  // bottom of a character in the line is below the line top
  for (const item of items) {
    if (item.nodeType !== Node.TEXT_NODE) {
      if (topOf(item, 0) > threshold) return { node: item, before: true };
      continue;
    }
    if (topOf(item, item.length - 1) <= threshold) continue;
    // binary search for the first character whose box ends below the line top
    let lo = 0;
    let hi = item.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (topOf(item, mid) > threshold) hi = mid;
      else lo = mid + 1;
    }
    // A line that starts with spaces: the break is after them.
    return { node: item, offset: lo };
  }
  return null;
}

function insertAt(point, spacer) {
  if (point.before) {
    point.node.parentNode.insertBefore(spacer, point.node);
    return;
  }
  const node = point.node;
  if (point.offset <= 0) {
    node.parentNode.insertBefore(spacer, node);
  } else if (point.offset >= node.length) {
    node.parentNode.insertBefore(spacer, node.nextSibling);
  } else {
    const rest = node.splitText(point.offset);
    rest.parentNode.insertBefore(spacer, rest);
  }
}
