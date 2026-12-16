// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// HTML files: reading (sanitized; pictures only when they are embedded as data URIs, nothing is
// loaded from the network or the disk) and writing as a complete page with the styles.

import { CONTENT_CSS } from '../content-css.js';
import { sanitizeFragment } from '../sanitize.js';
import { escapeHtml } from '../ui.js';
import { defaultNoteFormats, kindOf, noteLabels, noteMarks } from '../notes.js';
import { t } from '../i18n.js';

export function parseHtml(text) {
  const doc = new DOMParser().parseFromString(text, 'text/html');
  const holder = document.createElement('div');
  holder.append(sanitizeFragment(doc.body));
  return { html: holder.innerHTML, title: doc.title || '' };
}

// Notes: the mark keeps its text (data-note) so that WordSpace reads it back as a note; for
// browsers, the label links to a list of the notes after the text (dropped when read back).
export function notesHtml(html, formats) {
  const holder = document.createElement('div');
  holder.innerHTML = html;
  const marks = noteMarks(holder);
  if (!marks.length) return { body: html, lists: '' };
  const labels = noteLabels(holder, formats);
  const lists = { foot: [], end: [] };
  marks.forEach((mark, i) => {
    const label = labels.get(mark);
    mark.removeAttribute('contenteditable');
    mark.innerHTML = `<a href="#ws-note-${i + 1}" id="ws-ref-${i + 1}">${escapeHtml(label)}</a>`;
    lists[kindOf(mark)].push(`<div class="ws-note-item" data-kind="${kindOf(mark)}" id="ws-note-${i + 1}"><a class="ws-note-label" href="#ws-ref-${i + 1}">${escapeHtml(label)}</a>` +
      `<div class="ws-note-text">${mark.dataset.note || ''}</div></div>`);
  });
  let out = '';
  if (lists.foot.length) out += `<section class="ws-notes-list"><hr><h2>${escapeHtml(t('Footnotes'))}</h2>${lists.foot.join('')}</section>`;
  if (lists.end.length) out += `<section class="ws-notes-list"><hr><h2>${escapeHtml(t('Endnotes'))}</h2>${lists.end.join('')}</section>`;
  return { body: holder.innerHTML, lists: out };
}

export function writeHtml(doc, title) {
  const notes = notesHtml(doc.html, doc.noteFormats || defaultNoteFormats());
  return `<!DOCTYPE html>
<html lang="${escapeHtml(doc.lang || 'en')}">
<head>
<meta charset="utf-8">
<meta name="generator" content="WordSpace">
<title>${escapeHtml(title || '')}</title>
<style>
body { max-width: 800px; margin: 2em auto; padding: 0 1em; background: #fff; }
${CONTENT_CSS}
${doc.styles.css('.ws-doc', { notes: '.ws-doc .ws-notes-list' })}
.ws-doc sup.ws-note::after { content: none; }
.ws-doc sup.ws-note a, .ws-doc a.ws-note-label { text-decoration: none; }
.ws-doc .ws-notes-list h2 { font-size: 11pt; }
.ws-doc hr.ws-page-break { border: 0; border-top: 1px dashed #bbb; margin: 2em 0; }
</style>
</head>
<body>
<div class="ws-doc">
${notes.body}
${notes.lists}
</div>
</body>
</html>
`;
}
