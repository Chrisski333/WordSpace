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

import { el } from './ui.js';
import { formatNumber } from './numbering.js';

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
    this.zoom = 1;
    this.mode = 'print';  // print | web | read | outline
    this.pageCount = 1;
    this.pageTops = [];   // top of every unit's page, for the page number at the cursor
    this.zoomer = el('div', { id: 'zoomer' });
    this.canvas = el('div', { id: 'canvas' });
    this.sheets = el('div', { id: 'sheets' });
    this.canvas.append(this.sheets, editor.root);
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
      this.paginate(g);
    } else {
      this.clearHelpers();
      root.style.width = '';
      root.style.left = '';
      root.style.top = '';
      this.canvas.style.width = '';
      this.pageCount = 1;
      this.sheets.replaceChildren();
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

    // Phase 1: measure everything in the clean layout.
    const measured = units.map((u) => {
      const r = u.getBoundingClientRect();
      return { el: u, top: (r.top - base.top) / z, bottom: (r.bottom - base.top) / z };
    });

    // Phase 2: decide where pages begin. S is the shift of everything after the last push.
    const pushes = [];   // {el, add} enlarges the top margin
    const spacers = [];  // {el, point, height}
    let S = 0;
    let forceNext = false;
    const headings = [];
    for (let i = 0; i < measured.length; i++) {
      const m = measured[i];
      const u = m.el;
      const top = m.top + S;
      const bottom = m.bottom + S;
      const page = Math.floor(top / step);
      const pageEnd = page * step + C;
      const breakBefore = i > 0 && (forceNext || u.style.breakBefore === 'page' || u.style.pageBreakBefore === 'always');
      forceNext = false;
      let d = 0;       // added to the top margin of the unit
      let extra = 0;   // added inside the unit (spacers)
      if (breakBefore) {
        // A new page after the page of the previous unit.
        const previousPage = Math.floor((measured[i - 1].finalBottom - 1) / step);
        d = Math.max(0, (previousPage + 1) * step - top);
      } else if (top > pageEnd - 0.5) {
        d = (page + 1) * step - top;  // the unit would start in the bottom margin or the gap
      } else if (bottom > pageEnd + 0.5) {
        if (!splittable(u)) {
          if (top > page * step + 0.5) d = (page + 1) * step - top;
        } else {
          // Split between lines; the lines that do not fit go to the next page.
          const lines = lineBoxes(u, base, z);
          let current = page;
          for (let k = 0; k < lines.length; k++) {
            const lt = lines[k].top + S + d + extra;
            const lb = lines[k].bottom + S + d + extra;
            const end = current * step + C;
            const atPageTop = lt <= current * step + 0.5;
            if (lt > end - 0.5 || (lb > end + 0.5 && !atPageTop)) {
              const h = (current + 1) * step - lt;
              if (k === 0) {
                d += h;
              } else {
                const point = lineStart(u, lines[k], base, z);
                if (!point) break;
                spacers.push({ point, height: h });
                extra += h;
              }
              current++;
            } else if (lb > end + 0.5) {
              // a line taller than the page: it stays, the next line begins a new page
              current = Math.floor(lb / step);
            }
          }
        }
      }
      if (d) pushes.push({ el: u, add: d, gap: m.top - (i === 0 ? 0 : measured[i - 1].bottom) });
      S += d;
      m.finalTop = m.top + S;
      S += extra;
      m.finalBottom = m.bottom + S;
      if (u.nodeName === 'HR' && u.classList.contains('ws-page-break')) forceNext = true;
      if (u.style.breakAfter === 'page' || u.style.pageBreakAfter === 'always') forceNext = true;
      if (/^H[1-6]$/.test(u.nodeName)) headings.push({ el: u, page: Math.floor(m.finalTop / step) });
    }

    // Phase 3: write. Spacers first (they do not change the measured points of other units).
    for (const s of spacers) {
      const spacer = document.createElement('span');
      spacer.className = 'ws-push';
      spacer.contentEditable = 'false';
      spacer.style.height = s.height + 'px';
      insertAt(s.point, spacer);
    }
    for (const p of pushes) {
      const el2 = p.el;
      el2.setAttribute('data-pm', el2.style.marginTop || '');
      // The gap to the previous unit already contains the collapsed margins.
      el2.style.marginTop = Math.max(0, p.gap) + p.add + 'px';
    }

    const last = measured.length ? measured[measured.length - 1].finalBottom : 0;
    this.pageCount = Math.max(1, Math.floor(Math.max(0, last - 1) / step) + 1);
    this.headingPages = headings;
    this.measured = measured;
    this.renderSheets(g);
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
