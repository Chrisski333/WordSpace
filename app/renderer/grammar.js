// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// Simple grammar rules (ported from TextPAD's proofreader): repeated words, several spaces,
// a space before or missing after punctuation, a small letter at the start of a sentence and
// brackets without their partner. The issues are marked with the CSS Custom Highlight API
// (::highlight(ws-grammar)), so the document itself is not changed.

import { BLOCK_TAGS } from './editor.js';

// Marks the messages for translation (tools/make-locales.js); the caller translates them.
const t = (text) => text;

// Abbreviations after which a full stop does not end the sentence.
const ABBREVIATIONS = new Set([
  'z', 'b', 'bzw', 'etc', 'ca', 'vgl', 'usw', 'evtl', 'ggf', 'inkl', 'zzgl', 'e', 'g', 'i', 'vs', 'cf',
  'p', 'pp', 's', 'ff', 'nr', 'no', 'dr', 'mr', 'mrs', 'prof', 'hr', 'fr', 'st', 'abs', 'art', 'bd',
  'jh', 'mio', 'mrd', 'sog', 'ex', 'ed', 'vol', 'ibid',
]);

function looksLikeAbbreviation(word) {
  const lower = word.toLowerCase();
  return lower.length <= 1 || ABBREVIATIONS.has(lower) || /^\d/.test(lower);
}

// An address or link around a position (no rules apply inside it).
function inLink(text, at) {
  let start = at;
  while (start > 0 && !/\s/.test(text[start - 1])) start -= 1;
  let end = at;
  while (end < text.length && !/\s/.test(text[end])) end += 1;
  const token = text.slice(start, end);
  return token.includes('@') || token.includes('://') || token.startsWith('www.');
}

// The issues of one paragraph text. Each issue is {start, length, message, replacements}:
// message is an English source text (translated by the caller); replacements are the
// corrections ('' removes the marked text) or empty when there is no automatic correction.
export function checkText(text, lang = '') {
  const issues = [];
  const add = (start, length, message, replacements = []) => issues.push({ start, length, message, replacements });
  const french = lang.toLowerCase().startsWith('fr');

  // The same word twice in a row, only white space between ("the the").
  const words = [...text.matchAll(/[\p{L}\p{M}\p{N}'’]+/gu)];
  for (let i = 1; i < words.length; i += 1) {
    const a = words[i - 1];
    const b = words[i];
    const between = text.slice(a.index + a[0].length, b.index);
    if (!/^\s+$/.test(between)) continue;
    if (/\p{N}/u.test(b[0]) || !/\p{L}/u.test(b[0])) continue;
    if (a[0].toLowerCase() !== b[0].toLowerCase()) continue;
    if (inLink(text, b.index)) continue;
    const from = a.index + a[0].length;
    add(from, b.index + b[0].length - from, t('The word is repeated.'), ['']);
  }

  // Several spaces between words.
  for (const m of text.matchAll(/(?<=\S) {2,}(?=\S)/g)) add(m.index, m[0].length, t('There are several spaces here.'), [' ']);

  // A space before punctuation (French puts one before ; : ! ?).
  for (const m of text.matchAll(/(?<=\p{L}) +(?=[,.;:!?](\s|$))/gu)) {
    const mark = text[m.index + m[0].length];
    if (french && ';:!?'.includes(mark)) continue;
    add(m.index, m[0].length, t('There should be no space before this punctuation mark.'), ['']);
  }

  // No space after a comma, semicolon, ! or ? before a word, or after the full stop of a word
  // before a capitalized word ("end.New").
  for (const m of text.matchAll(/(?<=\p{L})([,;!?])(?=\p{L})|(?<=\p{Ll}{2})(\.)(?=\p{Lu}\p{Ll})/gu)) {
    if (inLink(text, m.index)) continue;
    add(m.index, 1, t('A space is missing after this punctuation mark.'), [m[0] + ' ']);
  }

  // A sentence that starts with a small letter (not after abbreviations or numbers).
  for (const m of text.matchAll(/([\p{L}\d]+)([.!?])(\s+)(\p{Ll}[\p{L}'’]*)/gu)) {
    if (m[2] === '.' && looksLikeAbbreviation(m[1])) continue;
    if (inLink(text, m.index)) continue;
    const word = m[4];
    const start = m.index + m[1].length + m[2].length + m[3].length;
    add(start, word.length, t('A sentence starts with a capital letter.'), [word[0].toUpperCase() + word.slice(1)]);
  }

  // Brackets without their partner.
  const open = [];
  for (let i = 0; i < text.length; i += 1) {
    const opening = '([{'.indexOf(text[i]);
    const closing = ')]}'.indexOf(text[i]);
    if (opening >= 0) {
      open.push({ ch: text[i], at: i });
    } else if (closing >= 0) {
      if (open.length && open[open.length - 1].ch === '([{'[closing]) {
        open.pop();
      } else {
        // Enumerations like "a)" or "1)" have no opening bracket.
        const enumeration = closing === 0 && i > 0 && /[\p{L}\p{N}]/u.test(text[i - 1]) &&
          (i + 1 >= text.length || /\s/.test(text[i + 1])) && (i < 3 || /\s/.test(text[i - 2]) || i === 1);
        if (!enumeration) add(i, 1, t('This bracket has no opening partner.'));
      }
    }
  }
  for (const u of open) add(u.at, 1, t('This bracket is not closed.'));
  return issues.sort((x, y) => x.start - y.start);
}

// The text of a block (without nested blocks) and the text nodes with their offsets.
function blockText(block) {
  const nodes = [];
  let text = '';
  const walk = (node) => {
    for (let n = node.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === Node.TEXT_NODE) {
        nodes.push({ node: n, start: text.length });
        text += n.data;
      } else if (n.nodeType === Node.ELEMENT_NODE) {
        if (BLOCK_TAGS.has(n.tagName) || n.tagName === 'TABLE' || n.tagName === 'UL' || n.tagName === 'OL') continue;
        if (n.matches('.ws-note, .ws-push, [contenteditable="false"]')) {
          text += '￼';
          continue;
        }
        if (n.tagName === 'BR') {
          text += '\n';
          continue;
        }
        walk(n);
      }
    }
  };
  walk(block);
  return { text, nodes };
}

function positionIn(nodes, offset, end) {
  for (let i = 0; i < nodes.length; i += 1) {
    const { node, start } = nodes[i];
    const stop = start + node.data.length;
    if (offset < stop || (offset === stop && (end || i === nodes.length - 1))) return { node, offset: offset - start };
  }
  return null;
}

const HIGHLIGHT = 'ws-grammar';

// Checks the paragraphs of an editable element while the user types.
export class GrammarChecker {
  // options: language(block) → language code; enabled() → whether to check.
  constructor(root, options = {}) {
    this.root = root;
    this.options = options;
    this.issues = [];   // {range, message, replacements, key}
    this.ignored = new Set();
    this.timer = 0;
    this.supported = typeof CSS !== 'undefined' && CSS.highlights && typeof Highlight !== 'undefined';
  }

  schedule(delay = 400) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.check(), delay);
  }

  clear() {
    this.issues = [];
    if (this.supported) CSS.highlights.delete(HIGHLIGHT);
  }

  check() {
    clearTimeout(this.timer);
    if (!this.supported) return;
    if (this.options.enabled && !this.options.enabled()) {
      this.clear();
      return;
    }
    const issues = [];
    for (const block of this.root.querySelectorAll([...BLOCK_TAGS].join(','))) {
      if (block.closest('[spellcheck="false"], [lang="zxx"]')) continue;
      const { text, nodes } = blockText(block);
      if (!text.trim()) continue;
      const lang = this.options.language ? this.options.language(block) : '';
      for (const issue of checkText(text, lang)) {
        const key = issue.message + '\u0000' + text.substr(issue.start, issue.length);
        if (this.ignored.has(key)) continue;
        const a = positionIn(nodes, issue.start, false);
        const b = positionIn(nodes, issue.start + issue.length, true);
        if (!a || !b) continue;
        const range = document.createRange();
        try {
          range.setStart(a.node, a.offset);
          range.setEnd(b.node, b.offset);
        } catch {
          continue;
        }
        issues.push({ range, message: issue.message, replacements: issue.replacements, key });
      }
    }
    this.issues = issues;
    CSS.highlights.set(HIGHLIGHT, new Highlight(...issues.map((i) => i.range)));
  }

  // The issue at a point of the window (for the context menu).
  issueAtPoint(x, y) {
    const pos = document.caretPositionFromPoint ? document.caretPositionFromPoint(x, y) : null;
    const range = pos ? null : document.caretRangeFromPoint?.(x, y);
    const node = pos ? pos.offsetNode : range?.startContainer;
    const offset = pos ? pos.offset : range?.startOffset;
    if (!node) return null;
    for (const issue of this.issues) {
      try {
        if (issue.range.comparePoint(node, offset) === 0) {
          // A click exactly at the end of an issue belongs to it only when it is on its last letter.
          for (const rect of issue.range.getClientRects()) {
            if (x >= rect.left - 1 && x <= rect.right + 1 && y >= rect.top - 1 && y <= rect.bottom + 1) return issue;
          }
        }
      } catch {
        // the range belongs to another document part
      }
    }
    return null;
  }

  ignore(issue) {
    this.ignored.add(issue.key);
    this.check();
  }
}
