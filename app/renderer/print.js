// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// Printing and PDF export. The pages are written exactly as the page view shows them: every
// page is a block of the paper size with the paragraphs (or the parts of paragraphs) of that
// page, its header and footer, its footnotes and the endnotes that stand on it. A paragraph
// that the page view splits between two lines is split at the same place. The main process
// prints the result or writes a PDF file (with text, links, tags and the outline of the headings).

import { CONTENT_CSS } from './content-css.js';
import { PAGE_GAP, pageSizeMm } from './pages.js';
import { escapeHtml } from './ui.js';
import { kindOf, noteLabels } from './notes.js';
import { isSection } from './columns.js';

const HF_FONT = 'Calibri, Carlito, "Segoe UI", Arial, sans-serif';

// view: the PageView in print layout, after a layout. doc: {styles, lang}.
export function printHtml(view, doc, title) {
  const g = view.geometry();
  const step = g.H + PAGE_GAP;
  const [wMm, hMm] = pageSizeMm(view.page);
  const root = view.editor.root;
  const labels = noteLabels(root, view.noteFormats);
  const pages = Array.from({ length: view.pageCount }, () => ({ body: [], notes: [], rules: [] }));
  const clampPage = (p) => Math.max(0, Math.min(pages.length - 1, p));

  for (const m of view.measured || []) {
    const unit = m.el;
    // a few pixels of tolerance: margins are rounded by the layout
    const page = clampPage(Math.floor((m.finalTop + 3) / step));
    if (isSection(unit)) {
      // One row of the columns per page: the whole section, moved up and cut to the row.
      const rows = Math.max(1, Math.ceil((m.finalBottom - m.finalTop - 1) / step));
      for (let r = 0; r < rows; r++) {
        const section = labelledClone(unit, labels);
        section.style.columnHeight = `${g.contentH}px`;
        section.style.columnWrap = 'wrap';
        section.style.rowGap = `${step - g.contentH}px`;
        section.style.marginTop = `${-r * step}px`;
        cleanPart(section, false);
        section.style.marginTop = `${-r * step}px`;
        const part = document.createElement('div');
        part.style.height = `${g.contentH}px`;
        part.style.overflow = 'hidden';
        part.append(section);
        pages[clampPage(page + r)].body.push({ part, unit, continued: r > 0 });
      }
      continue;
    }
    const labelled = labelledClone(unit, labels);
    const parts = splitAtSpacers(labelled);
    parts.forEach((part, k) => {
      cleanPart(part, k > 0);
      pages[clampPage(page + k)].body.push({ part, unit, continued: k > 0 });
    });
  }

  for (const { mark, page, top } of view.notePlacement.items) {
    const item = view.noteItems.get(mark);
    if (!item || !pages[page]) continue;
    pages[page].notes.push(`<div class="ws-note-item" data-kind="${kindOf(mark)}" style="position:absolute;left:${g.ml}px;top:${g.mt + top - page * step}px;width:${g.contentW}px">` +
      `<span class="ws-note-label">${escapeHtml(labels.get(mark) || '')}</span><div class="ws-note-text">${item.querySelector('.ws-note-text').innerHTML}</div></div>`);
  }
  const rule = (top, page) => {
    if (pages[page]) pages[page].rules.push(`<div class="ws-note-rule" style="left:${g.ml}px;top:${g.mt + top - page * step - 7}px"></div>`);
  };
  for (const area of view.notePlacement.areas) rule(area.top, area.page);
  if (view.notePlacement.endArea) rule(view.notePlacement.endArea.top + 14, view.notePlacement.endArea.page);

  const sheets = pages.map((page, i) => {
    const header = view.fillFields(view.partHtml('header', i).html, i);
    const footer = view.fillFields(view.partHtml('footer', i).html, i);
    return `<div class="ws-page">
<div class="ws-hf ws-hf-header" style="left:${g.ml}px;right:${g.mr}px;bottom:${g.H - g.mt + 8}px">${header}</div>
<div class="ws-doc ws-body" style="left:${g.ml}px;top:${g.mt}px;width:${g.contentW}px">${bodyHtml(page.body, root)}</div>
<div class="ws-doc">${page.rules.join('')}${page.notes.join('')}</div>
<div class="ws-hf ws-hf-footer" style="left:${g.ml}px;right:${g.mr}px;top:${g.H - g.mb + 8}px">${footer}</div>
</div>`;
  });

  const normal = doc.styles.get('normal');
  return `<!DOCTYPE html>
<html lang="${escapeHtml(doc.lang || 'en')}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:">
<title>${escapeHtml(title || '')}</title>
<style>
@page { size: ${wMm}mm ${hMm}mm; margin: 0; }
html, body { margin: 0; padding: 0; background: #fff; }
.ws-page { position: relative; width: ${wMm}mm; height: ${hMm}mm; overflow: hidden; break-after: page; }
.ws-page:last-child { break-after: auto; }
.ws-body { position: absolute; display: flow-root; }
.ws-hf { position: absolute; color: #000; font-family: ${HF_FONT}; font-size: 10pt; }
.ws-hf p { margin: 0; }
${CONTENT_CSS}
${doc.styles.css('.ws-body', { notes: '.ws-page > .ws-doc', header: '.ws-page > .ws-hf-header', footer: '.ws-page > .ws-hf-footer' })}
.ws-body sup.ws-note::after { content: attr(data-label); }
.ws-body .ws-cont { counter-increment: list-item 0 ws-ml 0; list-style-type: none; }
.ws-body .ws-cont::before { content: none !important; }
.ws-doc .ws-note-item { font-family: ${normal.family ? `"${normal.family.replace(/["\\<>;{}]/g, '')}", ` : ''}${HF_FONT}; }
</style>
</head>
<body>${sheets.join('\n')}</body>
</html>`;
}

// A copy of a unit whose note marks carry their labels (the counters of the editor do not
// continue from page to page in the printout).
function labelledClone(unit, labels) {
  const copy = unit.cloneNode(true);
  const live = unit.querySelectorAll('sup.ws-note');
  copy.querySelectorAll('sup.ws-note').forEach((mark, i) => {
    mark.setAttribute('data-label', labels.get(live[i]) || '');
    mark.removeAttribute('data-note');
  });
  return copy;
}

// The parts of a unit between its spacers (one part per page).
function splitAtSpacers(unit) {
  const count = unit.querySelectorAll('.ws-push').length;
  if (!count) return [unit];
  const parts = [];
  for (let k = 0; k <= count; k++) {
    const part = unit.cloneNode(true);
    const spacers = part.querySelectorAll('.ws-push');
    const r = document.createRange();
    if (k < count) {
      r.setStartBefore(spacers[k]);
      r.setEnd(part, part.childNodes.length);
      r.deleteContents();
    }
    if (k > 0) {
      r.setStart(part, 0);
      r.setEndAfter(spacers[k - 1]);
      r.deleteContents();
    }
    parts.push(part);
  }
  return parts;
}

// Removes the helpers of the editor from a part.
function cleanPart(part, continued) {
  for (const spacer of part.querySelectorAll('.ws-push')) spacer.remove();
  for (const node of [part, ...part.querySelectorAll('[data-pm]')]) {
    if (!node.hasAttribute('data-pm')) continue;
    const original = node.getAttribute('data-pm');
    if (original) node.style.marginTop = original;
    else node.style.removeProperty('margin-top');
    node.removeAttribute('data-pm');
  }
  for (const node of [part, ...part.querySelectorAll('[contenteditable]')]) node.removeAttribute('contenteditable');
  for (const node of part.querySelectorAll('.ws-cell-selected')) node.classList.remove('ws-cell-selected');
  if (continued) {
    part.style.textIndent = '0';
    if (part.nodeName === 'LI') part.classList.add('ws-cont');
  }
}

// The parts of one page as HTML. List items are put into a copy of their list that continues
// the numbering; the first part of a page has no space above it.
function bodyHtml(entries, root) {
  const holder = document.createElement('div');
  let list = null;
  let listSource = null;
  entries.forEach(({ part, unit, continued }, i) => {
    if (i === 0) part.style.marginTop = '0';
    const parent = unit.parentElement;
    if (parent && parent !== root && (parent.nodeName === 'UL' || parent.nodeName === 'OL')) {
      if (listSource !== parent) {
        list = parent.cloneNode(false);
        list.removeAttribute('data-pm');
        listSource = parent;
        const items = [...parent.children].filter((c) => c.nodeName === 'LI');
        const index = items.indexOf(unit) + (continued ? 1 : 0);
        if (parent.nodeName === 'OL' && index > 0) {
          const start = (parent.hasAttribute('start') ? parent.start : 1) + index;
          list.setAttribute('start', String(start));
          if (parent.classList.contains('ml-legal')) list.style.counterReset = `ws-ml ${start - 1}`;
        }
        if (i === 0) list.style.marginTop = '0';
        holder.append(list);
      }
      list.append(part);
    } else {
      list = null;
      listSource = null;
      holder.append(part);
    }
  });
  return holder.innerHTML;
}
