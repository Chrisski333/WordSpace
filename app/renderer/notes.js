// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// Footnotes and endnotes. A note is marked in the text by a small element
//   <sup class="ws-note" data-kind="foot|end" data-note="<p>text of the note</p>" contenteditable="false">
// The text of the note travels with its mark: undo, copy and paste, and deleting the mark
// need no extra bookkeeping. The marks are numbered in the order of the text (CSS counters in
// the editor, formatNumber() on the pages). Footnotes stand at the bottom of the page of their
// mark, endnotes after the end of the text (pages.js); both are edited there.

import { formatNumber } from './numbering.js';

export const NOTE_FORMATS = ['arabic', 'roman', 'lower', 'upper', 'symbols'];

export function defaultNoteFormats() {
  return { foot: 'arabic', end: 'roman' };
}

const COUNTER_STYLES = { arabic: 'decimal', roman: 'upper-roman', lower: 'lower-alpha', upper: 'upper-alpha', symbols: 'ws-symbols' };

// CSS of the marks for the given numbering formats.
export function noteCss(scope, formats) {
  const foot = COUNTER_STYLES[formats.foot] || 'decimal';
  const end = COUNTER_STYLES[formats.end] || 'upper-roman';
  return `@counter-style ws-symbols { system: symbolic; symbols: "*" "\\2020" "\\2021" "\\A7" "\\2016" "\\B6"; suffix: ""; }
${scope} sup.ws-note::after { content: counter(ws-foot, ${foot}); }
${scope} sup.ws-note[data-kind="end"]::after { content: counter(ws-end, ${end}); }`;
}

export function noteMarks(root, kind = null) {
  const marks = [...root.querySelectorAll('sup.ws-note')];
  return kind ? marks.filter((m) => kindOf(m) === kind) : marks;
}

export function kindOf(mark) {
  return mark.dataset.kind === 'end' ? 'end' : 'foot';
}

// The labels of all marks, in the order of the text.
export function noteLabels(root, formats) {
  const labels = new Map();
  const count = { foot: 0, end: 0 };
  for (const mark of noteMarks(root)) {
    const kind = kindOf(mark);
    labels.set(mark, formatNumber(++count[kind], formats[kind]));
  }
  return labels;
}

export function createMark(kind, html = '') {
  const mark = document.createElement('sup');
  mark.className = 'ws-note';
  mark.contentEditable = 'false';
  mark.dataset.kind = kind === 'end' ? 'end' : 'foot';
  mark.dataset.note = html;
  return mark;
}

export function noteHtml(mark) {
  return mark.dataset.note || '';
}
