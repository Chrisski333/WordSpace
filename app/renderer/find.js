// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// Finding and replacing text in the document. Matches may run across formatting (several text
// nodes) but not across paragraphs.

import { BLOCK_TAGS } from './editor.js';

// The text of every paragraph with the text nodes it is made of.
function paragraphs(root) {
  const out = [];
  let current = null;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let lastBlock = null;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType === Node.ELEMENT_NODE) {
      if (n.classList.contains('ws-push')) continue;
      continue;
    }
    if (n.parentElement?.closest('.ws-push')) continue;
    let block = n.parentElement;
    while (block && block !== root && !BLOCK_TAGS.has(block.nodeName) && block.nodeName !== 'TD' && block.nodeName !== 'TH') {
      block = block.parentElement;
    }
    if (block !== lastBlock || !current) {
      current = { text: '', nodes: [] };
      out.push(current);
      lastBlock = block;
    }
    current.nodes.push({ node: n, start: current.text.length });
    current.text += n.data;
  }
  return out;
}

function pointIn(para, index) {
  for (let i = para.nodes.length - 1; i >= 0; i--) {
    const entry = para.nodes[i];
    if (index >= entry.start) return { node: entry.node, offset: Math.min(entry.node.length, index - entry.start) };
  }
  return { node: para.nodes[0].node, offset: 0 };
}

function makeRegex(query, { caseSensitive, wholeWord }) {
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = wholeWord ? `(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])` : escaped;
  return new RegExp(pattern, caseSensitive ? 'gu' : 'giu');
}

// All matches as ranges, in document order.
export function findAll(root, query, options = {}) {
  if (!query) return [];
  const re = makeRegex(query, options);
  const ranges = [];
  for (const para of paragraphs(root)) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(para.text)) && ranges.length < 10000) {
      if (!m[0].length) {
        re.lastIndex++;
        continue;
      }
      const a = pointIn(para, m.index);
      const b = pointIn(para, m.index + m[0].length);
      const r = document.createRange();
      r.setStart(a.node, a.offset);
      r.setEnd(b.node, b.offset);
      ranges.push(r);
    }
  }
  return ranges;
}

// The next match after (or before) the current selection; wraps around.
export function findNext(root, query, options, backward) {
  const ranges = findAll(root, query, options);
  if (!ranges.length) return null;
  const sel = window.getSelection();
  const current = sel.rangeCount && root.contains(sel.anchorNode) ? sel.getRangeAt(0) : null;
  if (!current) return backward ? ranges[ranges.length - 1] : ranges[0];
  if (backward) {
    for (let i = ranges.length - 1; i >= 0; i--) {
      if (ranges[i].compareBoundaryPoints(Range.START_TO_START, current) < 0) return ranges[i];
    }
    return ranges[ranges.length - 1];
  }
  for (const r of ranges) {
    if (r.compareBoundaryPoints(Range.START_TO_START, current) > 0 ||
        (current.collapsed && r.compareBoundaryPoints(Range.START_TO_START, current) === 0)) return r;
  }
  return ranges[0];
}

export function selectRange(range) {
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  const node = range.startContainer.nodeType === Node.TEXT_NODE ? range.startContainer.parentElement : range.startContainer;
  node?.scrollIntoView({ block: 'center', inline: 'nearest' });
}

// Replaces the text of a range; the format of its first character is kept.
export function replaceRange(range, text) {
  const start = range.startContainer;
  if (start.nodeType === Node.TEXT_NODE && range.endContainer === start) {
    start.replaceData(range.startOffset, range.endOffset - range.startOffset, text);
    return;
  }
  range.deleteContents();
  range.insertNode(document.createTextNode(text));
}
