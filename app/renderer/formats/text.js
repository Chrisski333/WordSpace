// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// Plain text: every line becomes a paragraph; when writing, every paragraph becomes a line.
// The line endings of an opened file are kept (LF or CRLF).

import { escapeHtml } from '../ui.js';
import { sanitizeFragment } from '../sanitize.js';
import { defaultNoteFormats, kindOf, noteLabels, noteMarks } from '../notes.js';

export function decodeText(bytes) {
  // UTF-8 with or without byte order mark; UTF-16 with byte order mark.
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(bytes.subarray(2)), ok: true };
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return { text: new TextDecoder('utf-16be').decode(bytes.subarray(2)), ok: true };
  try {
    return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes), ok: true };
  } catch {
    return { text: new TextDecoder('windows-1252').decode(bytes), ok: false };
  }
}

export function parseText(text) {
  const lineEnding = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  const html = lines.map((line) => (line ? `<p>${escapeHtml(line).replace(/\t/g, '&#9;')}</p>` : '<p><br></p>')).join('');
  return { html, lineEnding };
}

// The text of the document: paragraphs, list items and table rows become lines.
export function htmlToText(html, lineEnding = '\n', noteFormats = defaultNoteFormats()) {
  const holder = document.createElement('div');
  holder.append(sanitizeFragment(html));
  // Notes: the mark becomes [label], the text of the notes follows the document.
  const notes = { foot: [], end: [] };
  const labels = noteLabels(holder, noteFormats);
  for (const mark of noteMarks(holder)) {
    const label = labels.get(mark);
    const text = document.createElement('div');
    text.append(sanitizeFragment(mark.dataset.note || ''));
    notes[kindOf(mark)].push(`[${label}] ${[...text.children].map(inlineText).join(' ').trim() || inlineText(text)}`);
    mark.replaceWith(`[${label}]`);
  }
  const lines = [];
  const visit = (node, prefix) => {
    for (const child of node.children) {
      const tag = child.nodeName;
      if (tag === 'UL' || tag === 'OL') {
        let n = tag === 'OL' ? child.start || 1 : 0;
        for (const li of child.children) {
          const marker = tag === 'OL' ? `${n++}. ` : '• ';
          lines.push(prefix + marker + inlineText(li));
          for (const nested of li.children) {
            if (nested.nodeName === 'UL' || nested.nodeName === 'OL') {
              const wrapper = document.createElement('div');
              wrapper.append(nested.cloneNode(true));
              visit(wrapper, prefix + '  ');
            }
          }
        }
      } else if (tag === 'TABLE') {
        for (const row of child.rows) lines.push(prefix + [...row.cells].map((c) => inlineText(c).replace(/\n/g, ' ')).join('\t'));
      } else if (tag === 'HR') {
        lines.push('\f');
      } else if (tag === 'DIV' && child.classList.contains('ws-columns')) {
        visit(child, prefix);  // a section with text columns
      } else {
        lines.push(prefix + inlineText(child));
      }
    }
  };
  visit(holder, '');
  for (const kind of ['foot', 'end']) {
    if (!notes[kind].length) continue;
    lines.push('', '____________', ...notes[kind]);
  }
  return lines.join(lineEnding) + lineEnding;
}

function inlineText(node) {
  let out = '';
  for (const child of node.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) out += child.data.replace(/\u200b/g, '');
    else if (child.nodeName === 'BR') out += child.nextSibling ? '\n' : '';
    else if (child.nodeName === 'UL' || child.nodeName === 'OL') continue;
    else if (child.nodeName === 'IMG') out += '';
    else if (child.nodeName === 'P' || /^H[1-6]$/.test(child.nodeName)) out += (out ? '\n' : '') + inlineText(child);
    else out += inlineText(child);
  }
  return out;
}

// True if the document has formatting that plain text cannot keep.
export function hasFormatting(html) {
  const holder = document.createElement('div');
  holder.append(sanitizeFragment(html));
  return !!holder.querySelector('[style], b, i, u, s, strong, em, sub, sup, a, img, table, h1, h2, h3, h4, h5, h6, ul, ol, [data-style]');
}
