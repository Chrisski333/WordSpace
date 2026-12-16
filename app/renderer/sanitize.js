// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// Everything that enters the document (opened files, pasted HTML, undo snapshots of foreign
// origin) passes through sanitizeFragment(): only a fixed list of elements, attributes and CSS
// properties is kept. Scripts, event handlers, frames, forms and references to the network are
// dropped, so a document cannot run code or load anything from the internet.

import { definitionToString, parseDefinition, stripListRendering } from './lists.js';

const KEEP = new Set([
  'P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI', 'TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'TD', 'TH',
  'COLGROUP', 'COL', 'CAPTION', 'IMG', 'A', 'SPAN', 'B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE', 'DEL', 'INS',
  'SUB', 'SUP', 'BR', 'HR', 'BLOCKQUOTE', 'PRE', 'CODE', 'MARK', 'SMALL', 'BIG', 'FONT', 'DIV', 'SECTION', 'ARTICLE',
  'HEADER', 'FOOTER', 'MAIN', 'NAV', 'ASIDE', 'FIGURE', 'FIGCAPTION', 'DL', 'DT', 'DD', 'ABBR', 'CITE', 'Q', 'KBD',
  'SAMP', 'VAR', 'TT', 'CENTER', 'AUDIO', 'VIDEO',
]);
// Dropped together with their content.
const DROP = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'NOSCRIPT', 'TEMPLATE', 'FORM', 'INPUT',
  'BUTTON', 'SELECT', 'TEXTAREA', 'SVG', 'MATH', 'CANVAS', 'LINK', 'META', 'TITLE', 'HEAD', 'BASE', 'FRAME',
  'FRAMESET', 'APPLET', 'XML', 'O:P']);
// Container elements of web pages that become paragraphs or disappear.
const AS_PARAGRAPH = new Set(['DIV', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'MAIN', 'NAV', 'ASIDE', 'FIGURE',
  'FIGCAPTION', 'CENTER', 'DT', 'DD', 'DL']);
const INLINE_RENAME = { FONT: 'SPAN', MARK: 'SPAN', SMALL: 'SPAN', BIG: 'SPAN', ABBR: 'SPAN', CITE: 'I', Q: 'SPAN',
  KBD: 'CODE', SAMP: 'CODE', VAR: 'I', TT: 'CODE', STRIKE: 'S', DEL: 'S', INS: 'U' };

const CSS_KEEP = new Set([
  'font-family', 'font-size', 'font-weight', 'font-style', 'font-variant', 'font-variant-caps', 'font-variant-numeric',
  'font-variant-ligatures', 'font-feature-settings', 'font-kerning', 'font-stretch', 'text-decoration',
  'text-decoration-line', 'text-decoration-style', 'text-decoration-color', 'text-transform', 'color',
  'background-color', 'text-align', 'text-align-last', 'line-height', 'margin-left', 'margin-right', 'margin-top',
  'margin-bottom', 'text-indent', 'letter-spacing', 'word-spacing', 'vertical-align', 'width', 'height',
  'min-height', 'padding', 'padding-left', 'padding-right', 'padding-top', 'padding-bottom', 'border',
  'border-top', 'border-right', 'border-bottom', 'border-left', 'border-color', 'border-width', 'border-style',
  'border-collapse', 'border-spacing', 'list-style-type', 'white-space', '-webkit-text-stroke', 'text-shadow',
  'overline', 'break-before', 'break-after', 'page-break-before', 'page-break-after', 'top', 'left',
]);
const CLASS_KEEP = /^(ws-[a-z-]+|ml-[a-z0-9-]+|dash|checked)$/;
const DATA_KEEP = new Set(['data-style', 'data-wrap', 'data-kind', 'data-id', 'data-comment', 'data-cite',
  'data-media', 'data-level', 'data-toc', 'data-bibliography', 'data-columns', 'data-offset-x', 'data-offset-y',
  'data-marker', 'data-bullet']);

let noteDepth = 0;  // > 0 while the text of a note is sanitized

// The text of a note as clean HTML (at most 4 MB, no notes inside).
export function sanitizeNoteHtml(html) {
  if (typeof html !== 'string' || !html || html.length > 4 * 1024 * 1024) return '';
  noteDepth++;
  try {
    const holder = document.createElement('div');
    holder.append(sanitizeFragment(html));
    for (const mark of holder.querySelectorAll('sup.ws-note')) mark.remove();
    return holder.innerHTML;
  } finally {
    noteDepth--;
  }
}

// Parses HTML (or takes a node) and returns a clean DocumentFragment.
export function sanitizeFragment(input) {
  let source;
  if (typeof input === 'string') {
    // DOMParser creates an inert document: nothing loads or runs while it is parsed.
    const doc = new DOMParser().parseFromString(input, 'text/html');
    source = doc.body;
  } else {
    source = input;
  }
  const out = document.createDocumentFragment();
  for (const child of [...source.childNodes]) copyNode(child, out, 0);
  wrapLooseInline(out);
  return out;
}

function copyNode(node, parent, depth) {
  if (depth > 60) return;
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.data.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
    if (text) parent.append(document.createTextNode(text));
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  let tag = node.nodeName.toUpperCase();
  if (DROP.has(tag) || tag.includes(':')) return;
  if (!KEEP.has(tag)) {
    // Unknown elements: keep their content.
    for (const child of [...node.childNodes]) copyNode(child, parent, depth + 1);
    return;
  }
  if (tag === 'AUDIO' || tag === 'VIDEO') return;  // media come only from WordSpace's own format
  const classes = node.getAttribute('class') || '';
  if (/\bws-notes-list\b/.test(classes)) return;  // the list of notes of an exported HTML file
  // A section with text columns (columns.js) stays a container, at the top level only.
  const section = tag === 'DIV' && depth === 0 && /\bws-columns\b/.test(classes) && noteDepth === 0;
  if (section) {
    const element = document.createElement('div');
    copyAttributes(node, element, tag, noteDepth);
    element.className = 'ws-columns';
    const inner = document.createDocumentFragment();
    for (const child of [...node.childNodes]) copyNode(child, inner, depth + 1);
    wrapLooseInline(inner);
    element.append(inner);
    if (element.firstChild) parent.append(element);
    return;
  }
  if (AS_PARAGRAPH.has(tag)) tag = hasBlockContent(node) ? null : 'P';
  else if (INLINE_RENAME[tag]) tag = INLINE_RENAME[tag];
  if (tag === null) {
    for (const child of [...node.childNodes]) copyNode(child, parent, depth + 1);
    return;
  }
  if (tag === 'IMG' && !safeImage(node.getAttribute('src'))) return;
  const element = document.createElement(tag);
  copyAttributes(node, element, tag, noteDepth);
  if (node.nodeName === 'FONT') fontAttributes(node, element);
  if (node.nodeName === 'MARK' && !element.style.backgroundColor) element.style.backgroundColor = '#ffff00';
  if (node.nodeName === 'CENTER') element.style.textAlign = 'center';
  // a note mark has no content of its own (the label is drawn by CSS)
  if (!(tag === 'SUP' && /\bws-note\b/.test(classes))) {
    for (const child of [...node.childNodes]) copyNode(child, element, depth + 1);
  }
  parent.append(element);
}

function hasBlockContent(node) {
  for (const c of node.children) {
    const tag = c.nodeName.toUpperCase();
    if (['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'TABLE', 'BLOCKQUOTE', 'PRE', 'HR'].includes(tag) ||
        AS_PARAGRAPH.has(tag)) return true;
  }
  return false;
}

function safeImage(src) {
  return typeof src === 'string' && /^data:image\/(png|jpe?g|gif|webp|bmp|svg\+xml);/i.test(src.trim());
}

function safeHref(href) {
  if (typeof href !== 'string') return null;
  const h = href.trim();
  if (/^#[\w.:-]*$/.test(h)) return h;
  try {
    const url = new URL(h);
    return ['http:', 'https:', 'mailto:'].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

function copyAttributes(from, to, tag, depth = 0) {
  for (const attr of from.attributes) {
    const name = attr.name.toLowerCase();
    const value = attr.value;
    if (name === 'style') {
      copyStyle(from, to);
    } else if (name === 'href' && tag === 'A') {
      const href = safeHref(value);
      if (href) to.setAttribute('href', href);
    } else if (name === 'src' && tag === 'IMG') {
      to.setAttribute('src', value.trim());
    } else if ((name === 'width' || name === 'height') && ['IMG', 'TD', 'TH', 'COL', 'TABLE'].includes(tag)) {
      const n = parseFloat(value);
      if (Number.isFinite(n) && n > 0 && n < 20000) to.setAttribute(name, value.endsWith('%') ? `${n}%` : String(Math.round(n)));
    } else if ((name === 'colspan' || name === 'rowspan') && (tag === 'TD' || tag === 'TH')) {
      const n = parseInt(value, 10);
      if (n > 1 && n <= 1000) to.setAttribute(name, String(n));
    } else if (name === 'start' && tag === 'OL') {
      const n = parseInt(value, 10);
      if (Number.isFinite(n) && Math.abs(n) < 100000) to.setAttribute('start', String(n));
    } else if (name === 'data-list' && (tag === 'OL' || tag === 'UL')) {
      const levels = parseDefinition(value);
      if (levels) to.setAttribute('data-list', definitionToString(levels));
    } else if (name === 'data-continue' && (tag === 'OL' || tag === 'UL')) {
      to.setAttribute('data-continue', '');
    } else if (name === 'value' && tag === 'LI') {
      const n = parseInt(value, 10);
      if (Number.isFinite(n) && n >= 0 && n < 100000) to.setAttribute('value', String(n));
    } else if (name === 'type' && tag === 'OL' && /^[1aAiI]$/.test(value)) {
      to.setAttribute('type', value);
    } else if (name === 'class') {
      const classes = value.split(/\s+/).filter((c) => CLASS_KEEP.test(c));
      if (classes.length) to.className = classes.join(' ');
    } else if (name === 'data-note' && tag === 'SUP' && depth === 0) {
      // the text of a footnote or endnote: sanitized like the document, without nested notes
      to.setAttribute('data-note', sanitizeNoteHtml(value));
    } else if (DATA_KEEP.has(name)) {
      to.setAttribute(name, value.slice(0, 2000));
    } else if (name === 'lang' && /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/.test(value)) {
      to.setAttribute('lang', value);
    } else if (name === 'alt' && tag === 'IMG') {
      to.setAttribute('alt', value.slice(0, 2000));
    } else if (name === 'align' && /^(left|right|center|justify)$/i.test(value)) {
      if (tag === 'IMG') to.dataset.wrap = value.toLowerCase() === 'right' ? 'right' : value.toLowerCase() === 'left' ? 'left' : 'inline';
      else to.style.textAlign = value.toLowerCase();
    } else if (name === 'bgcolor' && /^#?[0-9a-f]{3,8}$|^[a-z]+$/i.test(value)) {
      to.style.backgroundColor = value;
    } else if (name === 'contenteditable' && value === 'false' && /\bws-/.test(from.getAttribute('class') || '')) {
      to.setAttribute('contenteditable', 'false');
    }
  }
}

function copyStyle(from, to) {
  const style = from.style;
  if (!style) return;
  for (let i = 0; i < style.length; i++) {
    const prop = style[i];
    if (!CSS_KEEP.has(prop) && !/^border-(top|right|bottom|left)-(width|style|color)$/.test(prop) &&
        !/^padding-(top|right|bottom|left)$/.test(prop)) continue;
    const value = style.getPropertyValue(prop);
    if (/url\s*\(|expression|javascript:|@import|\\/i.test(value)) continue;
    if (prop === 'font-size' && /^(\d+(\.\d+)?)px$/.test(value)) {
      // keep sizes in points, as the rest of the program shows them
      to.style.setProperty(prop, `${Math.round(parseFloat(value) * 0.75 * 2) / 2}pt`);
      continue;
    }
    to.style.setProperty(prop, value);
  }
}

function fontAttributes(font, span) {
  const face = font.getAttribute('face');
  if (face && !/[<>"]/.test(face)) span.style.fontFamily = face;
  const color = font.getAttribute('color');
  if (color && /^#?[0-9a-f]{3,8}$|^[a-z]+$/i.test(color)) span.style.color = color;
  const size = parseInt(font.getAttribute('size'), 10);
  const sizes = [0, 7.5, 10, 12, 13.5, 18, 24, 36];
  if (size >= 1 && size <= 7) span.style.fontSize = `${sizes[size]}pt`;
}

// Text and inline elements directly at the top level are put into paragraphs.
function wrapLooseInline(fragment) {
  let paragraph = null;
  for (const node of [...fragment.childNodes]) {
    const block = node.nodeType === Node.ELEMENT_NODE &&
      ['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'TABLE', 'BLOCKQUOTE', 'PRE', 'HR', 'DIV'].includes(node.nodeName);
    if (block) {
      paragraph = null;
      continue;
    }
    if (node.nodeType === Node.TEXT_NODE && !node.data.trim() && !paragraph) {
      node.remove();
      continue;
    }
    if (node.nodeName === 'BR' && paragraph) {
      paragraph = null;
      node.remove();
      continue;
    }
    if (!paragraph) {
      paragraph = document.createElement('p');
      fragment.insertBefore(paragraph, node);
    }
    paragraph.append(node);
  }
}

// A copy of the document without the helpers of the page layout (spacers, pushed margins).
export function cleanForSave(root) {
  const clone = root.cloneNode(true);
  clone.removeAttribute?.('contenteditable');
  for (const spacer of clone.querySelectorAll('.ws-push')) spacer.remove();
  for (const pushed of clone.querySelectorAll('[data-pm]')) {
    const original = pushed.getAttribute('data-pm');
    if (original) pushed.style.marginTop = original;
    else pushed.style.removeProperty('margin-top');
    pushed.removeAttribute('data-pm');
    if (!pushed.getAttribute('style')) pushed.removeAttribute('style');
  }
  stripListRendering(clone);
  for (const node of clone.querySelectorAll('.ws-cell-selected')) {
    node.classList.remove('ws-cell-selected');
    if (!node.className) node.removeAttribute('class');
  }
  const walker = document.createTreeWalker(clone, NodeFilter.SHOW_TEXT);
  const empty = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.data.includes('\u200b')) {
      n.data = n.data.replace(/\u200b/g, '');
      if (!n.data) empty.push(n);
    }
  }
  for (const n of empty) n.remove();
  // Adjacent text nodes that a removed spacer separated are joined again.
  clone.normalize();
  return clone;
}
