// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// Printing and PDF export. The document is written as a stand-alone HTML page with the page
// size and margins (@page); the main process lets Chromium lay it out into pages and print it
// or write a PDF file (with text, links, tags and the outline of the headings).
// Headers and footers become the header and footer templates of Chromium, where {PAGE} and
// {PAGES} are the page number and the number of pages.

import { CONTENT_CSS, PRINT_CSS } from './content-css.js';
import { pageSizeMm } from './pages.js';
import { escapeHtml } from './ui.js';
import { sanitizeFragment } from './sanitize.js';

export function printHtml(doc, title) {
  const [w, h] = pageSizeMm(doc.page);
  const m = doc.page.margins;
  return `<!DOCTYPE html>
<html lang="${escapeHtml(doc.lang || 'en')}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:">
<title>${escapeHtml(title || '')}</title>
<style>
@page { size: ${w}mm ${h}mm; margin: ${m.top}mm ${m.right}mm ${m.bottom}mm ${m.left}mm; }
${headerFooterCss(doc.hf)}
${CONTENT_CSS}
${PRINT_CSS}
${doc.styles.css('.ws-doc')}
</style>
</head>
<body><div class="ws-doc">${doc.html}</div>${footnotesHtml(doc)}</body>
</html>`;
}

// Notes of TextPAD files are kept, not edited; for printing their text is put at the end.
function footnotesHtml(doc) {
  const notes = (doc.extras || []).find((x) => x.startsWith('<notes'));
  if (!notes) return '';
  const xml = new DOMParser().parseFromString(notes, 'application/xml');
  const items = [...xml.documentElement.children].filter((n) => n.nodeName === 'footnote' || n.nodeName === 'endnote');
  if (!items.length) return '';
  const lines = items.map((n, i) => `<p style="font-size:9pt;margin:0 0 2pt">${i + 1}. ${escapeHtml(n.textContent.trim())}</p>`);
  return `<div class="ws-doc" style="border-top:1px solid #999;margin-top:12pt;padding-top:4pt">${lines.join('')}</div>`;
}

// Headers and footers as page margin boxes (@top-left ... @bottom-right). The text of the
// header (or footer) goes into the box of its alignment; {PAGE} and {PAGES} become the counters
// of Chromium. Different first and even pages use @page :first and :left.
const COUNTER_STYLE = { arabic: 'decimal', roman: 'upper-roman', lowerRoman: 'lower-roman', lower: 'lower-alpha', upper: 'upper-alpha' };

function marginBoxContent(html, format) {
  const holder = document.createElement('div');
  holder.append(sanitizeFragment(html || ''));
  const blocks = [...holder.children].filter((b) => b.textContent.trim());
  if (!blocks.length) return null;
  const align = blocks[0].style.textAlign === 'center' ? 'center' : blocks[0].style.textAlign === 'right' ? 'right' : 'left';
  const text = blocks.map((b) => b.textContent.replace(/\s+/g, ' ').trim()).join('\n');
  const style = COUNTER_STYLE[format] || 'decimal';
  const parts = text.split(/(\{PAGE\}|\{PAGES\})/).filter(Boolean).map((part) => {
    if (part === '{PAGE}') return `counter(page, ${style})`;
    if (part === '{PAGES}') return `counter(pages, ${style})`;
    return `"${part.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\A ')}"`;
  });
  const first = blocks[0].querySelector('[style*="font-size"]');
  return { align, content: parts.join(' '), size: first ? first.style.fontSize : '10pt' };
}

function marginBoxes(hf, kind) {
  const rules = [];
  for (const part of ['header', 'footer']) {
    const box = marginBoxContent(hf[part][kind], hf.numberFormat);
    const edge = part === 'header' ? 'top' : 'bottom';
    for (const align of ['left', 'center', 'right']) {
      const name = `@${edge}-${align}`;
      if (box && box.align === align) {
        rules.push(`${name} { content: ${box.content}; font-family: Calibri, Carlito, Arial, sans-serif; ` +
          `font-size: ${box.size}; color: #000; white-space: pre-wrap; vertical-align: ${edge === 'top' ? 'bottom' : 'top'}; ` +
          `padding-${edge === 'top' ? 'bottom' : 'top'}: 4mm; }`);
      } else {
        rules.push(`${name} { content: none; }`);
      }
    }
  }
  return rules.join('\n');
}

export function headerFooterCss(hf) {
  const css = [`@page { ${marginBoxes(hf, 'primary')} }`];
  if (hf.differentOddEven) css.push(`@page :left { ${marginBoxes(hf, 'even')} }`);
  if (hf.differentFirstPage) css.push(`@page :first { ${marginBoxes(hf, 'first')} }`);
  return css.join('\n');
}
