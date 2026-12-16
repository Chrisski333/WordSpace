// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// WordSpace's own file format (.wsd) and the format of TextPAD (.txtp). Both are the same XML
// format; the root element is <wordspace> or <textpad>:
//
//   <wordspace formatVersion="1" appVersion="...">
//     <page size="A4" width height orientation marginLeft marginTop marginRight marginBottom/>
//     <styles><style id name heading next font size bold italic underline color align before
//             after lineHeight indent firstLine/></styles>
//     <body> <p ...><r ...>text</r><img>base64 PNG</img><note kind id/></p> <table>...</table> </body>
//     <headerfooter differentFirstPage differentOddEven numberFormat firstNumber>
//       <header kind="primary|first|even"><p>...</p></header> <footer kind>...</footer>
//     </headerfooter>
//     <notes footnoteFormat endnoteFormat><footnote id><p>...</p></footnote><endnote id>...</endnote></notes>
//     <comments>, <library>, <media>
//   </wordspace>
//
// Lengths of paragraphs are CSS pixels (96 per inch), font sizes points, page sizes millimetres.

import { libraryFromElement, libraryToXml } from '../bibliography.js';
import { MediaStore } from '../media.js';
import { flattenSections, groupSections } from '../columns.js';
import { definitionOf, definitionToString } from '../lists.js';
import { defaultHeaderFooter, defaultPage } from '../pages.js';
import { SINGLE_LINE, StyleSet, blankStyle, builtInStyles, isBuiltIn, isElementStyle } from '../styles.js';
import { sanitizeFragment, sanitizeNoteHtml } from '../sanitize.js';
import { NOTE_FORMATS, defaultNoteFormats, kindOf } from '../notes.js';
import { t } from '../i18n.js';
import { cssToFeatures, featuresToCss, joinFeatures, parseFeatures } from '../typography.js';

export const FORMAT_VERSION = 1;
const MAX_DEPTH = 20;

// Qt's list styles (QTextListFormat::Style) and their CSS names.
const LIST_STYLES = {
  '-1': 'disc', '-2': 'circle', '-3': 'square', '-4': 'decimal', '-5': 'lower-alpha', '-6': 'upper-alpha',
  '-7': 'lower-roman', '-8': 'upper-roman',
};
const LIST_STYLE_IDS = Object.fromEntries(Object.entries(LIST_STYLES).map(([k, v]) => [v, k]));
const ML_SCHEMES = { 1: 'ml-legal', 2: 'ml-outline', 3: 'ml-classic', 4: 'ml-bullets', 5: 'ml-legal', 6: 'ml-legal' };
const ML_SCHEME_IDS = { 'ml-legal': 1, 'ml-outline': 2, 'ml-classic': 3, 'ml-bullets': 4 };
const UNDERLINE_STYLES = { 2: 'dashed', 3: 'dotted', 4: 'dashed', 5: 'dotted', 6: 'wavy', 7: 'wavy' };
const UNDERLINE_IDS = { dashed: 2, dotted: 3, wavy: 6, double: 1 };

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

function num(el, name, fallback, min, max) {
  const value = parseFloat(el.getAttribute(name));
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function flag(el, name) {
  return el.getAttribute(name) === '1';
}

function color(value) {
  return /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(value || '') ? value : null;
}

export class FormatError extends Error {}

// Parses the text of a file. Returns {html, page, hf, styles, extras}.
export function parseTxtp(text) {
  const xml = new DOMParser().parseFromString(text, 'application/xml');
  const root = xml.documentElement;
  if (!root || xml.querySelector('parsererror') || !['textpad', 'wordspace'].includes(root.nodeName)) {
    throw new FormatError(t('The file is not a valid WordSpace document.'));
  }
  const version = num(root, 'formatVersion', 0, 0, 1000);
  if (version < 1 || version > FORMAT_VERSION) {
    throw new FormatError(t('This document uses a format version that this program does not understand.'));
  }
  const result = {
    html: '', page: defaultPage(), hf: defaultHeaderFooter(), styles: new StyleSet(), extras: [],
    noteFormats: defaultNoteFormats(),
  };
  let notes = null;
  for (const child of root.children) {
    switch (child.nodeName) {
      case 'page': result.page = parsePage(child); break;
      case 'styles': parseStyles(child, result.styles); break;
      case 'body': {
        // TextPAD marks the first paragraph of a section with columns; WordSpace wraps the section.
        const body = document.createElement('div');
        body.innerHTML = containerHtml(child, 0);
        groupSections(body);
        result.html = body.innerHTML;
        break;
      }
      case 'headerfooter': result.hf = parseHeaderFooter(child); break;
      case 'notes': notes = parseNotes(child, result.noteFormats); break;
      case 'comments':
        result.comments = [...child.children].filter((c) => c.nodeName === 'comment').map((c) => ({
          id: c.getAttribute('id'), author: c.getAttribute('author') || '', date: c.getAttribute('date') || '',
          done: c.getAttribute('done') === '1', parent: c.getAttribute('parent') || 0, text: c.textContent,
        }));
        break;
      case 'library': result.library = libraryFromElement(child); break;
      case 'media': result.media = MediaStore.fromElement(child); break;
      default: break;
    }
  }
  // The text of every note goes into its mark.
  if (notes && result.html.includes('ws-note')) {
    const holder = document.createElement('div');
    holder.innerHTML = result.html;
    for (const mark of holder.querySelectorAll('sup.ws-note')) {
      const html = notes[kindOf(mark)].get(mark.dataset.id);
      if (html) mark.dataset.note = html;
      delete mark.dataset.id;
    }
    result.html = holder.innerHTML;
  }
  return result;
}

function parseNotes(el, formats) {
  const foot = el.getAttribute('footnoteFormat');
  const end = el.getAttribute('endnoteFormat');
  if (NOTE_FORMATS.includes(foot)) formats.foot = foot;
  if (NOTE_FORMATS.includes(end)) formats.end = end;
  const notes = { foot: new Map(), end: new Map() };
  for (const n of el.children) {
    if (n.nodeName !== 'footnote' && n.nodeName !== 'endnote') continue;
    const id = String(Math.round(num(n, 'id', 0, 0, 1e6)));
    notes[n.nodeName === 'endnote' ? 'end' : 'foot'].set(id, sanitizeNoteHtml(containerHtml(n, 1)));
  }
  return notes;
}

function parsePage(el) {
  const page = defaultPage();
  const size = el.getAttribute('size');
  page.size = ['A4', 'A3', 'A5', 'Letter', 'Legal'].includes(size) ? size : 'Custom';
  page.width = num(el, 'width', 210, 20, 2000);
  page.height = num(el, 'height', 297, 20, 2000);
  page.orientation = el.getAttribute('orientation') === 'landscape' ? 'landscape' : 'portrait';
  page.margins = {
    left: num(el, 'marginLeft', 25, 0, 200), top: num(el, 'marginTop', 25, 0, 200),
    right: num(el, 'marginRight', 25, 0, 200), bottom: num(el, 'marginBottom', 20, 0, 200),
  };
  return page;
}

function parseStyles(el, set) {
  let count = 0;
  for (const s of el.children) {
    if (s.nodeName !== 'style' || ++count > 500) continue;
    const id = (s.getAttribute('id') || '').slice(0, 64);
    if (!id) continue;
    const base = builtInStyles().find((b) => b.id === id) || blankStyle();
    const has = (name) => s.hasAttribute(name);
    const type = isBuiltIn(id) ? base.type : s.getAttribute('type') === 'character' ? 'character' : 'paragraph';
    const style = {
      ...base,
      id,
      type,
      name: isBuiltIn(id) ? '' : (s.getAttribute('name') || id).slice(0, 64),
      headingLevel: isBuiltIn(id) ? base.headingLevel : num(s, 'heading', 0, 0, 6),
      next: (s.getAttribute('next') || 'normal').slice(0, 64),
      family: (s.getAttribute('font') || '').slice(0, 128),
      size: num(s, 'size', type === 'character' ? 0 : 11, type === 'character' ? 0 : 1, 400),
      bold: flag(s, 'bold'), italic: flag(s, 'italic'), underline: flag(s, 'underline'),
      color: color(s.getAttribute('color')) || '',
      align: ['left', 'center', 'right', 'justify'].includes(s.getAttribute('align')) ? s.getAttribute('align') : 'left',
      before: num(s, 'before', 0, 0, 500), after: num(s, 'after', 0, 0, 500),
      lineHeight: num(s, 'lineHeight', 100, 50, 500), indent: num(s, 'indent', 0, 0, 500),
      firstLine: num(s, 'firstLine', 0, -500, 500),
      quick: has('quick') ? flag(s, 'quick') : base.quick,
      right: num(s, 'rightIndent', base.right, 0, 500),
      spacing: num(s, 'spacing', base.spacing, -50, 200),
      smallCaps: has('smallCaps') ? flag(s, 'smallCaps') : base.smallCaps,
      allCaps: has('allCaps') ? flag(s, 'allCaps') : base.allCaps,
      border: has('border') ? (['bottom', 'top-bottom', 'box'].includes(s.getAttribute('border')) ? s.getAttribute('border') : '') : base.border,
      borderColor: has('borderColor') ? color(s.getAttribute('borderColor')) || '' : base.borderColor,
      shading: has('shading') ? color(s.getAttribute('shading')) || '' : base.shading,
      contextual: has('contextual') ? flag(s, 'contextual') : base.contextual,
      vertAlign: has('vertAlign') ? (['super', 'sub'].includes(s.getAttribute('vertAlign')) ? s.getAttribute('vertAlign') : '') : base.vertAlign,
    };
    set.set(style);
  }
}

function parseHeaderFooter(el) {
  const hf = defaultHeaderFooter();
  hf.differentFirstPage = flag(el, 'differentFirstPage');
  hf.differentOddEven = flag(el, 'differentOddEven');
  const format = el.getAttribute('numberFormat');
  hf.numberFormat = ['arabic', 'roman', 'lower', 'upper', 'lowerRoman'].includes(format) ? format : 'arabic';
  hf.firstNumber = Math.round(num(el, 'firstNumber', 1, -1000000, 1000000));
  for (const part of el.children) {
    if (part.nodeName !== 'header' && part.nodeName !== 'footer') continue;
    const kind = part.getAttribute('kind');
    if (!['primary', 'first', 'even'].includes(kind)) continue;
    hf[part.nodeName][kind] = containerHtml(part, 0);
  }
  return hf;
}

// The paragraphs and tables of a container (body, cell, header) as HTML.
function containerHtml(container, depth) {
  const out = document.createElement('div');
  const lists = [];  // open lists: [{indent, element}]
  const closeLists = () => {
    lists.length = 0;
  };
  for (const node of container.children) {
    if (node.nodeName === 'p') {
      const block = paragraph(node, depth);
      const listStyle = node.getAttribute('listStyle');
      if (listStyle && LIST_STYLES[listStyle]) {
        const indent = Math.round(num(node, 'listIndent', 1, 1, 9));
        while (lists.length && lists[lists.length - 1].indent > indent) lists.pop();
        // a list definition (WordSpace) starts a new list
        const listDef = node.getAttribute('listDef');
        if (listDef && indent === 1) lists.length = 0;
        let top = lists[lists.length - 1];
        const cssStyle = LIST_STYLES[listStyle];
        const ordered = !['disc', 'circle', 'square'].includes(cssStyle);
        if (!top || top.indent < indent || top.style !== cssStyle) {
          if (top && top.indent === indent) lists.pop();
          const list = document.createElement(ordered ? 'ol' : 'ul');
          list.style.listStyleType = cssStyle;
          const start = node.getAttribute('listStart');
          if (ordered && start && Number.isFinite(Number(start)) && Number(start) !== 1) list.start = Number(start);
          const scheme = ML_SCHEMES[node.getAttribute('mlScheme')];
          if (scheme && !lists.length) list.classList.add(scheme);
          const bullet = node.getAttribute('listBullet');
          if (bullet) list.dataset.bullet = bullet.slice(0, 8);
          if (node.getAttribute('listPrefix') || node.getAttribute('listSuffix')) {
            list.dataset.marker = `${node.getAttribute('listPrefix') || ''}|${node.getAttribute('listSuffix') ?? '.'}`;
          }
          if (listDef && !lists.length) {
            list.dataset.list = listDef.slice(0, 2000000);
            if (node.getAttribute('listContinue') === '1') list.setAttribute('data-continue', '');
          }
          const parentLi = lists.length ? lists[lists.length - 1].element.lastElementChild : null;
          if (parentLi && lists[lists.length - 1].indent < indent) parentLi.append(list);
          else out.append(list);
          lists.push({ indent, element: list, style: cssStyle });
          top = lists[lists.length - 1];
        }
        const li = document.createElement('li');
        for (const attr of block.attributes) li.setAttribute(attr.name, attr.value);
        const value = node.getAttribute('listValue');
        if (value && /^\d{1,5}$/.test(value)) li.setAttribute('value', value);
        while (block.firstChild) li.append(block.firstChild);
        top.element.append(li);
      } else {
        closeLists();
        out.append(block);
      }
    } else if (node.nodeName === 'table') {
      closeLists();
      const table = parseTable(node, depth);
      if (table) out.append(table);
    }
  }
  return out.innerHTML;
}

function paragraph(node, depth) {
  const level = Math.round(num(node, 'heading', 0, 0, 6));
  const block = document.createElement(level ? `h${level}` : 'p');
  const align = node.getAttribute('align');
  if (['center', 'right', 'justify'].includes(align)) block.style.textAlign = align;
  const type = Math.round(num(node, 'lineHeightType', 0, 0, 4));
  const lh = num(node, 'lineHeight', 0, 0, 10000);
  if (type === 1 && lh > 0 && lh !== 100) block.style.lineHeight = String(Math.round(lh * SINGLE_LINE) / 100);
  else if (type === 2 && lh > 0) block.style.lineHeight = `${lh}px`;
  else if (type === 3 && lh > 0) block.style.minHeight = `${lh}px`;
  for (const [attr, css] of [['leftMargin', 'margin-left'], ['rightMargin', 'margin-right'],
    ['topMargin', 'margin-top'], ['bottomMargin', 'margin-bottom'], ['textIndent', 'text-indent']]) {
    const value = num(node, attr, 0, -5000, 5000);
    if (value) block.style.setProperty(css, `${value}px`);
  }
  const style = node.getAttribute('style');
  if (style && !isElementStyle(style)) block.dataset.style = style.slice(0, 64);
  if (flag(node, 'pageBreakBefore')) block.style.breakBefore = 'page';
  if (flag(node, 'pageBreakAfter')) block.style.breakAfter = 'page';
  if (flag(node, 'bibliography')) block.dataset.bibliography = '1';
  if (flag(node, 'toc')) block.dataset.toc = '1';
  if (node.getAttribute('columns')) block.dataset.columns = node.getAttribute('columns').slice(0, 200);
  for (const child of node.children) {
    if (child.nodeName === 'r') block.append(run(child));
    else if (child.nodeName === 'img') {
      const img = image(child);
      if (img) block.append(img);
    } else if (child.nodeName === 'note') {
      const note = document.createElement('sup');
      note.className = 'ws-note';
      note.contentEditable = 'false';
      note.dataset.kind = child.getAttribute('kind') === 'end' ? 'end' : 'foot';
      note.dataset.id = String(Math.round(num(child, 'id', 0, 0, 1e9)));
      block.append(note);
    }
  }
  if (!block.firstChild) block.append(document.createElement('br'));
  return block;
}

function run(node) {
  const span = document.createElement('span');
  const s = span.style;
  const family = node.getAttribute('font');
  if (family) s.fontFamily = `"${family.replace(/["\\<>;{}]/g, '')}"`;
  const size = num(node, 'size', 0, 0, 2000);
  if (size > 0) s.fontSize = `${size}pt`;
  if (flag(node, 'bold')) s.fontWeight = 'bold';
  if (flag(node, 'italic')) s.fontStyle = 'italic';
  const decorations = [];
  if (flag(node, 'underline')) decorations.push('underline');
  if (flag(node, 'strike')) decorations.push('line-through');
  if (flag(node, 'overline')) decorations.push('overline');
  if (decorations.length) s.textDecorationLine = decorations.join(' ');
  const ul = UNDERLINE_STYLES[node.getAttribute('ulStyle')];
  if (ul) s.textDecorationStyle = ul;
  const ulColor = color(node.getAttribute('ulColor'));
  if (ulColor) s.textDecorationColor = ulColor;
  const fg = color(node.getAttribute('color'));
  if (fg) s.color = fg;
  const bg = color(node.getAttribute('background'));
  if (bg) s.backgroundColor = bg;
  if (flag(node, 'smallCaps')) s.fontVariant = 'small-caps';
  const caps = node.getAttribute('caps');
  if (caps === '1') s.textTransform = 'uppercase';
  else if (caps === '2') s.textTransform = 'lowercase';
  else if (caps === '4') s.textTransform = 'capitalize';
  const valign = node.getAttribute('valign');
  if (valign === 'super' || valign === 'sub') {
    s.verticalAlign = valign;
    if (!size) s.fontSize = 'smaller';
  }
  if (node.getAttribute('kerning') === '0') s.fontKerning = 'none';
  const features = featuresToCss(parseFeatures(node.getAttribute('features')));
  if (features) s.fontFeatureSettings = features;
  const spacing = num(node, 'spacing', 100, 1, 1000);
  if (spacing !== 100) s.letterSpacing = `${Math.round(spacing - 100) / 100}em`;
  const outline = color(node.getAttribute('outline'));
  if (outline) {
    s.webkitTextStroke = `1px ${outline}`;
    s.color = 'transparent';
  }
  const stretch = num(node, 'stretch', 100, 1, 4000);
  if (stretch !== 100) s.fontStretch = `${stretch}%`;
  const wordSpacing = num(node, 'wordSpacing', 0, -1000, 1000);
  if (wordSpacing) s.wordSpacing = `${wordSpacing}px`;
  const baseline = num(node, 'baseline', 0, -100, 100);
  if (baseline) s.verticalAlign = `${baseline / 100}em`;
  const lang = node.getAttribute('lang');
  if (lang && /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/.test(lang)) span.lang = lang;
  const comment = node.getAttribute('comment');
  if (comment && /^\d+$/.test(comment)) span.dataset.comment = comment;
  const charStyle = node.getAttribute('charStyle');
  if (charStyle) span.dataset.style = charStyle.slice(0, 64);
  const cite = node.getAttribute('cite');
  if (cite) span.dataset.cite = cite.slice(0, 2000);
  appendText(span, node.textContent);
  const href = node.getAttribute('href');
  if (href) {
    const a = document.createElement('a');
    a.setAttribute('href', href);
    // Unsafe link targets are removed by the sanitizer later.
    a.append(span);
    return unwrapPlain(a);
  }
  return unwrapPlain(span);
}

// Text with line separators (U+2028, Shift+Enter) becomes text and <br>.
function appendText(parent, text) {
  text.split('\u2028').forEach((part, i) => {
    if (i > 0) parent.append(document.createElement('br'));
    if (part) parent.append(document.createTextNode(part));
  });
}

// A span without any format is just its text.
function unwrapPlain(node) {
  if (node.nodeName === 'SPAN' && !node.attributes.length) {
    if (node.childNodes.length === 1) return node.firstChild;
    const fragment = document.createDocumentFragment();
    while (node.firstChild) fragment.append(node.firstChild);
    return fragment;
  }
  if (node.nodeName === 'A' && node.firstChild?.nodeName === 'SPAN' && !node.firstChild.attributes.length) {
    node.firstChild.replaceWith(document.createTextNode(node.textContent));
  }
  return node;
}

function image(node) {
  const data = node.textContent.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/=]+$/.test(data)) return null;
  const img = document.createElement('img');
  img.src = `data:image/png;base64,${data}`;
  const w = num(node, 'width', 0, 0, 20000);
  const h = num(node, 'height', 0, 0, 20000);
  if (w) img.width = Math.round(w);
  if (h) img.height = Math.round(h);
  const float = node.getAttribute('float');
  if (['left', 'right', 'behind', 'front'].includes(float)) img.dataset.wrap = float;
  if (node.getAttribute('offsetX')) img.dataset.offsetX = String(num(node, 'offsetX', 0, -100000, 100000));
  if (node.getAttribute('offsetY')) img.dataset.offsetY = String(num(node, 'offsetY', 0, -100000, 100000));
  if (node.getAttribute('media')) img.dataset.media = String(Math.round(num(node, 'media', 0, 0, 1e9)));
  return img;
}

function lengthCss(text) {
  const m = /^([fp])(\d+(\.\d+)?)$/.exec(text || '');
  if (!m) return null;
  return m[1] === 'f' ? `${Math.min(20000, Number(m[2]))}px` : `${Math.min(100, Number(m[2]))}%`;
}

function parseTable(node, depth) {
  if (depth > MAX_DEPTH) return null;
  const rows = Math.round(num(node, 'rows', 0, 0, 10000));
  const columns = Math.round(num(node, 'columns', 0, 0, 1000));
  if (!rows || !columns || rows * columns > 100000) return null;
  const table = document.createElement('table');
  const border = num(node, 'border', 1, 0, 50);
  const borderColor = color(node.getAttribute('borderColor')) || '#808080';
  const padding = num(node, 'cellPadding', 4, 0, 200);
  table.style.borderCollapse = 'collapse';
  const width = lengthCss(node.getAttribute('width'));
  if (width) table.style.width = width;
  const headerRows = Math.round(num(node, 'headerRows', 0, 0, rows));
  const float = node.getAttribute('float');
  if (float === 'left' || float === 'right') table.dataset.wrap = float;
  const widths = (node.getAttribute('columnWidths') || '').split(',').map(lengthCss);
  if (widths.some(Boolean)) {
    const colgroup = document.createElement('colgroup');
    for (let c = 0; c < columns; c++) {
      const col = document.createElement('col');
      if (widths[c]) col.style.width = widths[c];
      colgroup.append(col);
    }
    table.append(colgroup);
  }
  const head = headerRows ? document.createElement('thead') : null;
  const body = document.createElement('tbody');
  if (head) table.append(head);
  table.append(body);
  const trs = [];
  for (let r = 0; r < rows; r++) {
    const tr = document.createElement('tr');
    (r < headerRows ? head : body).append(tr);
    trs.push(tr);
  }
  for (const cell of node.children) {
    if (cell.nodeName !== 'cell') continue;
    const r = Math.round(num(cell, 'row', -1, -1, rows - 1));
    if (r < 0) continue;
    const td = document.createElement('td');
    const rowSpan = Math.round(num(cell, 'rowSpan', 1, 1, rows));
    const colSpan = Math.round(num(cell, 'columnSpan', 1, 1, columns));
    if (rowSpan > 1) td.rowSpan = rowSpan;
    if (colSpan > 1) td.colSpan = colSpan;
    td.dataset.column = String(Math.round(num(cell, 'column', 0, 0, columns - 1)));
    const bg = color(cell.getAttribute('background'));
    if (bg) td.style.backgroundColor = bg;
    const cellBorder = color(cell.getAttribute('borderColor')) || borderColor;
    const sides = ['Top', 'Right', 'Bottom', 'Left'];
    for (const side of sides) {
      const value = cell.hasAttribute(`border${side}`) ? num(cell, `border${side}`, border, 0, 50) : border;
      td.style[`border${side}`] = value ? `${value}px solid ${cellBorder}` : 'none';
    }
    td.style.padding = `${padding}px`;
    if (cell.hasAttribute('paddingTop')) td.style.paddingTop = `${num(cell, 'paddingTop', padding, 0, 1000)}px`;
    if (cell.hasAttribute('paddingBottom')) td.style.paddingBottom = `${num(cell, 'paddingBottom', padding, 0, 1000)}px`;
    const valign = cell.getAttribute('vAlign');
    if (valign === 'middle' || valign === 'bottom') td.style.verticalAlign = valign;
    else td.style.verticalAlign = 'top';
    td.innerHTML = containerHtml(cell, depth + 1);
    trs[r].append(td);
  }
  // Cells are stored by position; keep them in column order.
  for (const tr of trs) {
    const cells = [...tr.children].sort((a, b) => Number(a.dataset.column) - Number(b.dataset.column));
    for (const c of cells) {
      delete c.dataset.column;
      tr.append(c);
    }
  }
  return table;
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

function esc(text) {
  return String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '');
}

class XmlWriter {
  constructor() {
    this.parts = ['<?xml version="1.0" encoding="UTF-8"?>\n'];
    this.depth = 0;
  }

  open(name, attrs = {}, empty = false) {
    let s = `${'  '.repeat(this.depth)}<${name}`;
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === '') continue;
      s += ` ${k}="${esc(v)}"`;
    }
    this.parts.push(s + (empty ? '/>\n' : '>\n'));
    if (!empty) this.depth++;
  }

  close(name) {
    this.depth--;
    this.parts.push(`${'  '.repeat(this.depth)}</${name}>\n`);
  }

  element(name, attrs, text) {
    let s = `${'  '.repeat(this.depth)}<${name}`;
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === '') continue;
      s += ` ${k}="${esc(v)}"`;
    }
    this.parts.push(`${s}>${esc(text)}</${name}>\n`);
  }

  raw(text) {
    this.parts.push(text + '\n');
  }

  toString() {
    return this.parts.join('');
  }
}

// doc: {html, page, hf, styles, extras}; root: 'wordspace' or 'textpad'.
export async function writeTxtp(doc, rootName, appVersion) {
  const w = new XmlWriter();
  w.open(rootName, { formatVersion: FORMAT_VERSION, appVersion });
  const p = doc.page;
  w.open('page', {
    size: p.size === 'Legal' ? 'Custom' : p.size, width: p.width, height: p.height, orientation: p.orientation,
    marginLeft: p.margins.left, marginTop: p.margins.top, marginRight: p.margins.right, marginBottom: p.margins.bottom,
  }, true);
  if (!doc.styles.isDefault()) {
    w.open('styles');
    for (const s of doc.styles.styles) {
      w.open('style', {
        id: s.id, name: s.name || undefined, type: s.type === 'character' ? 'character' : undefined, heading: s.headingLevel, next: s.next,
        font: s.family || undefined, size: s.size, bold: s.bold ? 1 : 0, italic: s.italic ? 1 : 0, underline: s.underline ? 1 : 0,
        color: s.color || undefined, align: s.align, before: s.before, after: s.after, lineHeight: s.lineHeight,
        indent: s.indent, firstLine: s.firstLine, quick: s.quick ? 1 : 0, rightIndent: s.right || undefined,
        spacing: s.spacing || undefined, smallCaps: s.smallCaps ? 1 : undefined, allCaps: s.allCaps ? 1 : undefined,
        border: s.border || undefined, borderColor: s.borderColor || undefined, shading: s.shading || undefined,
        contextual: s.contextual ? 1 : 0, vertAlign: s.vertAlign || undefined,
      }, true);
    }
    w.close('styles');
  }
  // the library and media belong before the body, the others after it
  if (doc.library && (!doc.library.isEmpty || doc.library.style !== 'author-year')) w.raw(libraryToXml(doc.library));
  else for (const extra of doc.extras || []) if (/^<library\b/.test(extra)) w.raw(extra);
  if (doc.media && !doc.media.isEmpty) {
    const ids = new Set([...String(doc.html).matchAll(/data-media="(\d+)"/g)].map((m) => Number(m[1])));
    if (ids.size) w.raw(doc.media.toXml(ids));
  }
  const holder = document.createElement('div');
  holder.append(sanitizeFragment(doc.html));
  flattenSections(holder);
  // The notes are numbered in the order of the text; the marks refer to them by number.
  const noteList = { foot: [], end: [] };
  for (const mark of holder.querySelectorAll('sup.ws-note')) {
    const kind = kindOf(mark);
    noteList[kind].push(mark.dataset.note || '');
    mark.dataset.id = String(noteList[kind].length);
  }
  w.open('body');
  await writeContainer(w, holder, 0);
  w.close('body');
  const hf = doc.hf;
  const hasHf = ['header', 'footer'].some((part) => ['primary', 'first', 'even'].some((k) => hf[part][k]));
  if (hasHf || hf.differentFirstPage || hf.differentOddEven || hf.numberFormat !== 'arabic' || hf.firstNumber !== 1) {
    w.open('headerfooter', {
      differentFirstPage: hf.differentFirstPage ? 1 : undefined, differentOddEven: hf.differentOddEven ? 1 : undefined,
      numberFormat: hf.numberFormat, firstNumber: hf.firstNumber !== 1 ? hf.firstNumber : undefined,
    });
    for (const part of ['header', 'footer']) {
      for (const kind of ['primary', 'first', 'even']) {
        if (!hf[part][kind]) continue;
        const partHolder = document.createElement('div');
        partHolder.append(sanitizeFragment(hf[part][kind]));
        w.open(part, { kind });
        await writeContainer(w, partHolder, 0);
        w.close(part);
      }
    }
    w.close('headerfooter');
  }
  const formats = doc.noteFormats || defaultNoteFormats();
  const defaults = defaultNoteFormats();
  if (noteList.foot.length || noteList.end.length || formats.foot !== defaults.foot || formats.end !== defaults.end) {
    w.open('notes', { footnoteFormat: formats.foot, endnoteFormat: formats.end });
    for (const [kind, element] of [['foot', 'footnote'], ['end', 'endnote']]) {
      for (const [i, html] of noteList[kind].entries()) {
        const noteHolder = document.createElement('div');
        noteHolder.append(sanitizeFragment(html || '<p></p>'));
        w.open(element, { id: i + 1 });
        await writeContainer(w, noteHolder, 1);
        w.close(element);
      }
    }
    w.close('notes');
  }
  if (doc.comments?.length) {
    w.open('comments');
    for (const c of doc.comments) {
      w.element('comment', { id: c.id, author: c.author, date: c.date || undefined, done: c.done ? 1 : undefined,
        parent: c.parent || undefined }, c.text);
    }
    w.close('comments');
  }
  for (const extra of doc.extras || []) if (!/^<(library|media|notes|comments)\b/.test(extra)) w.raw(extra);
  w.close(rootName);
  return w.toString();
}

async function writeContainer(w, container, depth, listInfo = null) {
  for (const node of container.children) {
    const tag = node.nodeName;
    if (tag === 'UL' || tag === 'OL') {
      const indent = listInfo ? listInfo.indent + 1 : 1;
      // the levels of the list (lists.js); TextPAD reads the style of each level
      const levels = listInfo?.levels || definitionOf(node);
      const level = levels[Math.min(indent - 1, 8)];
      const cssStyle = level.format === 'bullet' ? ({ o: 'circle', '▪': 'square', '■': 'square' }[level.text] || 'disc')
        : level.format === 'decimal-leading-zero' || level.format === 'none' ? 'decimal' : level.format;
      const info = {
        indent,
        levels,
        style: LIST_STYLE_IDS[cssStyle] || (tag === 'OL' ? '-4' : '-1'),
        start: tag === 'OL' && node.hasAttribute('start') && node.start !== 1 ? node.start : undefined,
        scheme: listInfo?.scheme ?? [...node.classList].map((c) => ML_SCHEME_IDS[c]).find(Boolean),
        bullet: level.format === 'bullet' && !['•', 'o', '▪'].includes(level.text) ? level.text : node.dataset.bullet,
        def: listInfo ? null : definitionToString(levels),
        cont: !listInfo && node.hasAttribute('data-continue'),
      };
      for (const li of node.children) {
        if (li.nodeName !== 'LI') continue;
        await writeParagraph(w, li, info);
        info.def = null;
        // nested lists of the item
        for (const nested of li.children) {
          if (nested.nodeName === 'UL' || nested.nodeName === 'OL') {
            const sub = document.createElement('div');
            sub.append(nested.cloneNode(true));
            await writeContainer(w, sub, depth, info);
          }
        }
      }
    } else if (tag === 'TABLE') {
      await writeTable(w, node, depth);
    } else if (tag === 'HR') {
      if (node.classList.contains('ws-page-break')) {
        // TextPAD stores a page break as a paragraph that starts a new page; the next paragraph
        // gets the flag instead when there is one.
        const next = node.nextElementSibling;
        if (next && /^(P|H[1-6])$/.test(next.nodeName)) next.style.breakBefore = 'page';
        else w.open('p', { pageBreakBefore: 1 }, true);
      }
    } else if (/^(P|H[1-6]|PRE|BLOCKQUOTE|DIV)$/.test(tag)) {
      await writeParagraph(w, node, null);
    }
  }
}

async function writeParagraph(w, block, list) {
  const s = block.style;
  const m = /^H([1-6])$/.exec(block.nodeName);
  const px = (value) => {
    const n = parseFloat(value);
    if (!Number.isFinite(n)) return undefined;
    if (String(value).endsWith('pt')) return Math.round(n * 96 / 72 * 100) / 100;
    return n;
  };
  const attrs = {
    align: ['center', 'right', 'justify'].includes(s.textAlign) ? s.textAlign : 'left',
    lineHeightType: 0, lineHeight: 0,
    leftMargin: px(s.marginLeft) || 0, rightMargin: px(s.marginRight) || 0,
    topMargin: px(s.marginTop) || 0, bottomMargin: px(s.marginBottom) || 0, textIndent: px(s.textIndent) || 0,
  };
  if (s.lineHeight) {
    if (s.lineHeight.endsWith('px')) {
      attrs.lineHeightType = 2;
      attrs.lineHeight = parseFloat(s.lineHeight);
    } else if (Number.isFinite(Number(s.lineHeight))) {
      attrs.lineHeightType = 1;
      attrs.lineHeight = Math.round(Number(s.lineHeight) / SINGLE_LINE * 100);
    }
  }
  if (m) attrs.heading = m[1];
  if (block.dataset.style) attrs.style = block.dataset.style;
  if (s.breakBefore === 'page') attrs.pageBreakBefore = 1;
  if (s.breakAfter === 'page') attrs.pageBreakAfter = 1;
  if (block.dataset.bibliography) attrs.bibliography = 1;
  if (block.dataset.toc) attrs.toc = 1;
  if (block.dataset.columns) attrs.columns = block.dataset.columns;
  if (list) {
    attrs.listStyle = list.style;
    attrs.listIndent = list.indent;
    if (list.start !== undefined) attrs.listStart = list.start;
    if (list.bullet) attrs.listBullet = list.bullet;
    if (list.def) {
      attrs.listDef = list.def;
      if (list.cont) attrs.listContinue = 1;
    }
    if (block.hasAttribute('value')) attrs.listValue = block.getAttribute('value');
    if (list.scheme) {
      attrs.mlGroup = 1;
      attrs.mlLevel = list.indent - 1;
      attrs.mlScheme = list.scheme;
    }
  }
  w.open('p', attrs);
  await writeRuns(w, block, {}, list !== null);
  w.close('p');
}

// Writes the text of a paragraph as runs with their formats (inherited down the elements).
async function writeRuns(w, node, format, skipLists) {
  for (const child of node.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) {
      const text = child.data.replace(/\u200b/g, '');
      if (text) w.element('r', runAttributes(format), text);
      continue;
    }
    if (child.nodeType !== Node.ELEMENT_NODE) continue;
    const tag = child.nodeName;
    if (skipLists && (tag === 'UL' || tag === 'OL')) continue;
    if (tag === 'BR') {
      if (!child.nextSibling) continue;  // the placeholder of an empty line
      w.element('r', runAttributes(format), '\u2028');
      continue;
    }
    if (tag === 'IMG') {
      await writeImage(w, child);
      continue;
    }
    if (tag === 'SUP' && child.classList.contains('ws-note')) {
      w.open('note', { kind: child.dataset.kind === 'end' ? 'end' : 'foot', id: child.dataset.id }, true);
      continue;
    }
    if (tag === 'TABLE' || tag === 'P' || /^H[1-6]$/.test(tag)) {
      // nested blocks inside a paragraph (pasted content): their text joins the paragraph
    }
    await writeRuns(w, child, mergeFormat(format, child), skipLists);
  }
}

function mergeFormat(format, el) {
  const f = { ...format };
  const tag = el.nodeName;
  if (tag === 'B' || tag === 'STRONG') f.bold = true;
  if (tag === 'I' || tag === 'EM') f.italic = true;
  if (tag === 'U') f.underline = true;
  if (tag === 'S') f.strike = true;
  if (tag === 'SUB') f.valign = 'sub';
  if (tag === 'SUP') f.valign = 'super';
  if (tag === 'A' && el.getAttribute('href')) f.href = el.getAttribute('href');
  if (el.lang) f.lang = el.lang;
  if (el.nodeName === 'SPAN' && el.dataset.style) f.charStyle = el.dataset.style;
  if (el.dataset?.comment) f.comment = el.dataset.comment;
  if (el.dataset?.cite) f.cite = el.dataset.cite;
  const s = el.style;
  if (!s) return f;
  if (s.fontFamily) f.font = s.fontFamily.split(',')[0].replace(/["']/g, '').trim();
  if (s.fontSize) {
    const n = parseFloat(s.fontSize);
    if (s.fontSize.endsWith('pt')) f.size = n;
    else if (s.fontSize.endsWith('px')) f.size = Math.round(n * 0.75 * 10) / 10;
  }
  if (s.fontWeight) f.bold = s.fontWeight === 'bold' || Number(s.fontWeight) >= 600;
  if (s.fontStyle) f.italic = s.fontStyle === 'italic';
  const line = s.textDecorationLine || s.textDecoration;
  if (line) {
    if (line.includes('underline')) f.underline = true;
    if (line.includes('line-through')) f.strike = true;
    if (line.includes('overline')) f.overline = true;
    if (line === 'none') f.underline = f.strike = f.overline = false;
  }
  if (s.textDecorationStyle && UNDERLINE_IDS[s.textDecorationStyle]) f.ulStyle = UNDERLINE_IDS[s.textDecorationStyle];
  if (s.textDecorationColor) f.ulColor = cssColorToHex(s.textDecorationColor);
  if (s.color && s.color !== 'transparent') f.color = cssColorToHex(s.color);
  if (s.backgroundColor) f.background = cssColorToHex(s.backgroundColor);
  if (s.fontVariant === 'small-caps' || s.fontVariantCaps === 'small-caps') f.smallCaps = true;
  if (s.textTransform) f.caps = { uppercase: 1, lowercase: 2, capitalize: 4 }[s.textTransform];
  if (s.verticalAlign === 'super' || s.verticalAlign === 'sub') f.valign = s.verticalAlign;
  else if (s.verticalAlign && s.verticalAlign.endsWith('em')) f.baseline = Math.round(parseFloat(s.verticalAlign) * 100);
  if (s.fontKerning === 'none') f.kerning = '0';
  if (s.fontFeatureSettings) f.features = joinFeatures(cssToFeatures(s.fontFeatureSettings)) || undefined;
  if (s.letterSpacing && s.letterSpacing.endsWith('em')) f.spacing = Math.round(100 + parseFloat(s.letterSpacing) * 100);
  if (s.webkitTextStroke) f.outline = cssColorToHex(s.webkitTextStroke.replace(/^[\d.]+px\s*/, ''));
  if (s.fontStretch && s.fontStretch.endsWith('%')) f.stretch = parseFloat(s.fontStretch);
  if (s.wordSpacing && s.wordSpacing.endsWith('px')) f.wordSpacing = parseFloat(s.wordSpacing);
  return f;
}

function runAttributes(f) {
  return {
    comment: f.comment, font: f.font, size: f.size, bold: f.bold ? 1 : 0, italic: f.italic ? 1 : 0,
    underline: f.underline ? 1 : 0, strike: f.strike ? 1 : 0, color: f.color, background: f.background,
    href: f.href, cite: f.cite, lang: f.lang, charStyle: f.charStyle, smallCaps: f.smallCaps ? 1 : undefined, valign: f.valign,
    kerning: f.kerning, spacing: f.spacing, caps: f.caps, ulStyle: f.ulStyle, ulColor: f.ulColor,
    overline: f.overline ? 1 : undefined, outline: f.outline, stretch: f.stretch, wordSpacing: f.wordSpacing,
    baseline: f.baseline, features: f.features,
  };
}

export function cssColorToHex(value) {
  if (!value) return undefined;
  if (/^#[0-9a-f]{6}$/i.test(value)) return value.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(value)) return '#' + [...value.slice(1)].map((c) => c + c).join('').toLowerCase();
  const m = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+))?/.exec(value);
  if (m) {
    if (m[4] !== undefined && Number(m[4]) === 0) return undefined;
    return '#' + [m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('');
  }
  // named colours: let the browser convert them
  const probe = document.createElement('span');
  probe.style.color = value;
  if (!probe.style.color) return undefined;
  document.body.append(probe);
  const rgb = getComputedStyle(probe).color;
  probe.remove();
  return /rgb/.test(rgb) ? cssColorToHex(rgb) : undefined;
}

// Pictures are stored as PNG (as TextPAD does).
async function writeImage(w, img) {
  const png = await imageToPngBase64(img.getAttribute('src'));
  if (!png) return;
  const attrs = {
    width: img.getAttribute('width') || undefined, height: img.getAttribute('height') || undefined,
    float: ['left', 'right', 'behind', 'front'].includes(img.dataset.wrap) ? img.dataset.wrap : undefined,
    offsetX: img.dataset.offsetX, offsetY: img.dataset.offsetY, media: img.dataset.media,
  };
  w.element('img', attrs, png);
}

export async function imageToPngBase64(src) {
  if (!src) return null;
  if (src.startsWith('data:image/png;base64,')) return src.slice('data:image/png;base64,'.length);
  try {
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth || 1;
    canvas.height = image.naturalHeight || 1;
    canvas.getContext('2d').drawImage(image, 0, 0);
    return canvas.toDataURL('image/png').slice('data:image/png;base64,'.length);
  } catch {
    return null;
  }
}

async function writeTable(w, table, depth) {
  if (depth > MAX_DEPTH) return;
  const grid = tableGrid(table);
  if (!grid.rows || !grid.columns) return;
  const first = table.querySelector('td, th');
  const border = first ? parseFloat(first.style.borderTopWidth) || (first.style.borderTop === 'none' ? 0 : 1) : 1;
  const padding = first ? parseFloat(first.style.paddingLeft) || 4 : 4;
  const cols = [...table.querySelectorAll(':scope > colgroup > col')];
  const widths = cols.map((c) => {
    const v = c.style.width || (c.getAttribute('width') ? c.getAttribute('width') + 'px' : '');
    if (v.endsWith('%')) return `p${parseFloat(v)}`;
    if (v.endsWith('px')) return `f${parseFloat(v)}`;
    return 'v';
  });
  const tableWidth = table.style.width;
  const tableBorderColor = (first && cssColorToHex(first.style.borderTopColor)) || '#808080';
  w.open('table', {
    rows: grid.rows, columns: grid.columns, border, cellPadding: padding, cellSpacing: 0,
    width: tableWidth ? (tableWidth.endsWith('%') ? `p${parseFloat(tableWidth)}` : `f${parseFloat(tableWidth)}`) : 'v',
    borderColor: tableBorderColor !== '#808080' ? tableBorderColor : undefined,
    columnWidths: widths.length ? widths.join(',') : undefined,
    headerRows: table.tHead ? table.tHead.rows.length : undefined,
    float: table.dataset.wrap === 'left' || table.dataset.wrap === 'right' ? table.dataset.wrap : undefined,
  });
  for (const { cell, row, column } of grid.cells) {
    const s = cell.style;
    const attrs = {
      row, column, rowSpan: cell.rowSpan || 1, columnSpan: cell.colSpan || 1,
      background: cssColorToHex(s.backgroundColor),
      vAlign: s.verticalAlign === 'middle' || s.verticalAlign === 'bottom' ? s.verticalAlign : undefined,
    };
    const sides = ['Top', 'Right', 'Bottom', 'Left'].map((side) => (s[`border${side}Style`] === 'none' ? 0 : parseFloat(s[`border${side}Width`])));
    if (sides.some((v) => Number.isFinite(v) && v !== border)) {
      ['Top', 'Right', 'Bottom', 'Left'].forEach((side, i) => { attrs[`border${side}`] = Number.isFinite(sides[i]) ? sides[i] : border; });
    }
    const bc = cssColorToHex(s.borderTopColor);
    if (bc && bc !== tableBorderColor) attrs.borderColor = bc;
    w.open('cell', attrs);
    const inner = document.createElement('div');
    for (const c of cell.childNodes) inner.append(c.cloneNode(true));
    // text directly in a cell is a paragraph
    if (![...inner.children].some((c) => /^(P|H[1-6]|UL|OL|TABLE|DIV)$/.test(c.nodeName))) {
      const p = document.createElement('p');
      while (inner.firstChild) p.append(inner.firstChild);
      inner.append(p);
    }
    await writeContainer(w, inner, depth + 1);
    w.close('cell');
  }
  w.close('table');
}

// The cells of a table with their row and column, taking spans into account.
export function tableGrid(table) {
  const rows = [...table.rows].filter((r) => r.closest('table') === table);
  const taken = [];
  const cells = [];
  let columns = 0;
  rows.forEach((tr, r) => {
    taken[r] = taken[r] || [];
    let c = 0;
    for (const cell of tr.cells) {
      while (taken[r][c]) c++;
      const rs = Math.max(1, cell.rowSpan || 1);
      const cs = Math.max(1, cell.colSpan || 1);
      for (let i = 0; i < rs; i++) {
        taken[r + i] = taken[r + i] || [];
        for (let j = 0; j < cs; j++) taken[r + i][c + j] = cell;
      }
      cells.push({ cell, row: r, column: c });
      c += cs;
      columns = Math.max(columns, c);
    }
  });
  return { rows: rows.length, columns, cells, taken };
}
