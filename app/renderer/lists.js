// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// Lists as in Word. A list is an <ol>/<ul> with <li> items; nested lists are the deeper levels.
// Every list has a definition of nine levels (as Word's numbering definitions):
//   format   decimal, decimal-leading-zero (01), decimal-zero3 (001), decimal-zero4 (0001),
//            upper-roman, lower-roman, upper-alpha, lower-alpha, ordinal (1st), cardinal-text (One),
//            ordinal-text (First), decimal-enclosed-circle (①), chicago (*, †, ‡, §), bullet or none
//   text     the number text with placeholders %1 ... %9 for the numbers of the levels
//            ("%1.", "%1.%2.", "(%1)", "Step %1:"), or the bullet character
//   start    the first number
//   align    left, center or right: the alignment of the number at its position
//   pos      the position of the number and indent the position of the text (pt, from the
//            left edge of the list)
//   follow   what follows the number: tab (the text starts at "indent"), space or nothing
//   font, color, bold, italic, size   the format of the number (empty: as the text)
//   legal    the numbers of the higher levels as arabic numbers (1.1.1 with roman level 1)
//   restart  restart the numbering after an item of this level (1-based) or higher; 0: never
//            (Word's lvlRestart; the default is the level above)
//   picture  a picture bullet (data: URL of a small PNG, JPEG or GIF)
// Number words ("One", "First") follow the language of the list (lang attribute) or else the
// language set with setListLanguage().
// A list stores its definition in data-list (JSON); without it, the definition is derived from
// the elements (ol/ul, type, list-style-type, the classes of the multilevel schemes). The numbers
// are computed by renumberLists() and drawn by the style sheet from data-marker; data-continue on
// a list continues the numbering of the previous list with the same definition, and the value
// attribute of an item sets its number. Neither data-marker nor the variables of the drawing are
// saved (cleanForSave removes them).

import { cardinalText, ordinal, ordinalText } from './numwords.js';

export const MAX_LEVELS = 9;
export const LIST_FORMATS = ['decimal', 'decimal-leading-zero', 'decimal-zero3', 'decimal-zero4', 'upper-roman', 'lower-roman',
  'upper-alpha', 'lower-alpha', 'ordinal', 'cardinal-text', 'ordinal-text', 'decimal-enclosed-circle', 'chicago', 'bullet', 'none'];
const PICTURE_RE = /^data:image\/(png|jpeg|gif);base64,[A-Za-z0-9+/]+=*$/;
const MAX_PICTURE = 200000;

let listLanguage = 'en';
export function setListLanguage(lang) {
  listLanguage = String(lang || 'en').slice(0, 2).toLowerCase();
}
const TYPE_FORMATS = { 1: 'decimal', a: 'lower-alpha', A: 'upper-alpha', i: 'lower-roman', I: 'upper-roman' };
const CSS_FORMATS = { decimal: 'decimal', 'decimal-leading-zero': 'decimal-leading-zero', 'lower-alpha': 'lower-alpha', 'lower-latin': 'lower-alpha',
  'upper-alpha': 'upper-alpha', 'upper-latin': 'upper-alpha', 'lower-roman': 'lower-roman', 'upper-roman': 'upper-roman', none: 'none' };
const BULLET_CYCLE = [['•', ''], ['o', 'Courier New'], ['▪', '']];
const RENDER_VARS = ['--wsl-pad', '--wsl-hang', '--wsl-shift', '--wsl-font', '--wsl-color', '--wsl-weight', '--wsl-style', '--wsl-size', '--wsl-pic'];

// The bullets of the bullet library and the formats of the number library (as in Word).
export const BULLET_LIBRARY = [
  { text: '•', font: '' }, { text: 'o', font: 'Courier New' }, { text: '▪', font: '' }, { text: '◆', font: '' },
  { text: '❖', font: '' }, { text: '➢', font: '' }, { text: '✓', font: '' }, { text: '–', font: '' }, { text: '★', font: '' },
  { text: '►', font: '' }, { text: '□', font: '' }, { text: '→', font: '' },
];
export const NUMBER_LIBRARY = [
  { format: 'decimal', text: '%1.' }, { format: 'decimal', text: '%1)' }, { format: 'upper-roman', text: '%1.' },
  { format: 'upper-alpha', text: '%1.' }, { format: 'lower-alpha', text: '%1)' }, { format: 'lower-alpha', text: '%1.' },
  { format: 'lower-roman', text: '%1.' }, { format: 'decimal', text: '(%1)' }, { format: 'decimal-leading-zero', text: '%1.' },
];
// Multilevel schemes: [name, function(level) -> level properties]
export const MULTILEVEL_LIBRARY = {
  'ml-legal': (l) => ({ format: 'decimal', text: Array.from({ length: l + 1 }, (_, i) => `%${i + 1}`).join('.') + '.', pos: 18 * l, indent: 18 * l + 18 + 3.6 * l }),
  'ml-outline': (l) => ({ format: ['decimal', 'lower-alpha', 'lower-roman'][l % 3], text: `%${l + 1}${l % 3 === 0 ? '.' : ')'}` }),
  'ml-classic': (l) => ({ format: ['upper-roman', 'upper-alpha', 'decimal', 'lower-alpha', 'lower-roman'][l % 5], text: `%${l + 1}${l % 5 >= 3 ? ')' : '.'}` }),
  'ml-bullets': (l) => ({ format: 'bullet', text: BULLET_CYCLE[l % 3][0], font: BULLET_CYCLE[l % 3][1] }),
  'ml-headings': (l) => ({ format: 'decimal', text: Array.from({ length: l + 1 }, (_, i) => `%${i + 1}`).join('.'), pos: 0, indent: 21.6 + 7.2 * l }),
};

export function defaultLevel(level, bullet = false) {
  const [char, font] = BULLET_CYCLE[level % 3];
  return {
    format: bullet ? 'bullet' : 'decimal', text: bullet ? char : `%${level + 1}.`, start: 1, align: 'left',
    pos: 18 + 36 * level, indent: 36 + 36 * level, follow: 'tab', font: bullet ? font : '', color: '', bold: false, italic: false, size: 0, legal: false,
    restart: level, picture: '',
  };
}

function clampNumber(v, min, max, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

// A level with checked values.
export function cleanLevel(raw, level, bullet = false) {
  const d = defaultLevel(level, bullet);
  if (!raw || typeof raw !== 'object') return d;
  const format = LIST_FORMATS.includes(raw.format) ? raw.format : d.format;
  return {
    format,
    text: typeof raw.text === 'string' ? raw.text.slice(0, 60) : (format === 'bullet' ? d.text : `%${level + 1}.`),
    start: Math.round(clampNumber(raw.start, 0, 32767, 1)),
    align: ['left', 'center', 'right'].includes(raw.align) ? raw.align : 'left',
    pos: Math.round(clampNumber(raw.pos, -200, 1000, d.pos) * 10) / 10,
    indent: Math.round(clampNumber(raw.indent, -200, 1000, d.indent) * 10) / 10,
    follow: ['tab', 'space', 'nothing'].includes(raw.follow) ? raw.follow : 'tab',
    font: typeof raw.font === 'string' ? raw.font.replace(/["';{}<>\\]/g, '').slice(0, 64) : '',
    color: typeof raw.color === 'string' && /^#[0-9a-f]{6}$/i.test(raw.color) ? raw.color.toLowerCase() : '',
    bold: raw.bold === true,
    italic: raw.italic === true,
    size: Math.round(clampNumber(raw.size, 0, 400, 0) * 2) / 2,
    legal: raw.legal === true,
    restart: Math.round(clampNumber(raw.restart, 0, level, level)),
    picture: format === 'bullet' && typeof raw.picture === 'string' && raw.picture.length <= MAX_PICTURE && PICTURE_RE.test(raw.picture) ? raw.picture : '',
  };
}

// The text of data-list for a definition, and back (null if invalid).
export function definitionToString(levels) {
  return JSON.stringify(levels.map((l, i) => cleanLevel(l, i)));
}

export function parseDefinition(text) {
  if (typeof text !== 'string' || text.length > 2000000) return null;
  try {
    const raw = JSON.parse(text);
    if (!Array.isArray(raw) || !raw.length) return null;
    return Array.from({ length: MAX_LEVELS }, (_, i) => cleanLevel(raw[i] ?? raw[raw.length - 1], i, raw[i] ? false : raw[raw.length - 1]?.format === 'bullet'));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// The definition of a list
// ---------------------------------------------------------------------------

export function isList(node) {
  return !!node && (node.nodeName === 'OL' || node.nodeName === 'UL');
}

// The outermost list of a list or item (within "root" if given).
export function topList(node, root = null) {
  let list = node?.nodeType === 1 ? node.closest('ol, ul') : node?.parentElement?.closest('ol, ul');
  while (list) {
    const outer = list.parentElement?.closest('ol, ul');
    if (!outer || (root && !root.contains(outer))) break;
    // a list inside a table cell inside a list item is a list of its own
    if (list.parentElement.closest('td, th') && outer.contains(list.parentElement.closest('td, th'))) break;
    list = outer;
  }
  return list;
}

// The level of an item or list (0 for the outermost list).
export function levelOf(node, root = null) {
  let level = 0;
  let list = node.nodeName === 'LI' ? node.parentElement : node;
  const top = topList(list, root);
  while (list && list !== top && level < MAX_LEVELS - 1) {
    list = list.parentElement?.closest('ol, ul');
    level++;
  }
  return level;
}

// The lists of each level below a list: [level0, level1-element (the first), ...].
function levelElements(top) {
  const out = [top];
  let current = top;
  for (let l = 1; l < MAX_LEVELS; l++) {
    const next = current.querySelector(':scope > li > ol, :scope > li > ul, :scope > ol, :scope > ul');
    if (!next) break;
    out.push(next);
    current = next;
  }
  return out;
}

function bulletOf(element, level) {
  if (element.dataset.bullet) return [element.dataset.bullet.slice(0, 4), ''];
  if (element.classList.contains('dash')) return ['–', ''];
  const type = element.style.listStyleType;
  if (type === 'circle') return ['o', 'Courier New'];
  if (type === 'square') return ['▪', ''];
  if (type === 'disc') return ['•', ''];
  if (type === 'none') return ['', ''];
  return BULLET_CYCLE[level % 3];
}

function derivedLevel(top, element, level) {
  const scheme = ['ml-legal', 'ml-outline', 'ml-classic', 'ml-bullets', 'ml-headings'].find((c) => top.classList.contains(c));
  if (scheme) return cleanLevel({ ...defaultLevel(level, scheme === 'ml-bullets'), ...MULTILEVEL_LIBRARY[scheme](level) }, level);
  const source = element || top;
  if (source.nodeName === 'UL' || (!element && top.nodeName === 'UL')) {
    const [text, font] = element ? bulletOf(element, level) : BULLET_CYCLE[level % 3];
    return cleanLevel({ ...defaultLevel(level, true), text, font, format: text ? 'bullet' : 'none' }, level);
  }
  let format = CSS_FORMATS[source.style.listStyleType] || TYPE_FORMATS[source.getAttribute('type')] || null;
  // as in Word: 1. / a. / i. for the levels of a numbered list without a format of its own
  if (!format) format = ['decimal', 'lower-alpha', 'lower-roman'][level % 3];
  return cleanLevel({ ...defaultLevel(level), format, text: format === 'none' ? '' : `%${level + 1}.` }, level);
}

// The nine levels of a list (the outermost list of an item).
export function definitionOf(list) {
  const top = topList(list) || list;
  const stored = parseDefinition(top.dataset.list);
  if (stored) return stored;
  const elements = levelElements(top);
  return Array.from({ length: MAX_LEVELS }, (_, l) => derivedLevel(top, elements[l], l));
}

// Stores a definition in a list and makes the nested lists ol or ul to match the levels.
export function setDefinition(top, levels) {
  top.dataset.list = definitionToString(levels);
  top.classList.remove('ml-legal', 'ml-outline', 'ml-classic', 'ml-bullets', 'ml-headings', 'dash');
  if (!top.className) top.removeAttribute('class');
  top.removeAttribute('type');
  delete top.dataset.bullet;
  const fix = (list, level) => {
    const want = levels[Math.min(level, MAX_LEVELS - 1)].format === 'bullet' ? 'UL' : 'OL';
    let current = list;
    if (list.nodeName !== want) {
      current = document.createElement(want);
      for (const a of list.attributes) if (a.name !== 'type' && a.name !== 'start') current.setAttribute(a.name, a.value);
      while (list.firstChild) current.append(list.firstChild);
      list.replaceWith(current);
    }
    current.style.removeProperty('list-style-type');
    if (current !== top || level > 0) {
      current.removeAttribute('type');
      delete current.dataset.bullet;
      current.classList.remove('dash');
      if (!current.className) current.removeAttribute('class');
    }
    if (!current.getAttribute('style')) current.removeAttribute('style');
    for (const child of [...current.children]) {
      if (isList(child)) fix(child, level + 1);
      else if (child.nodeName === 'LI') for (const sub of [...child.children]) if (isList(sub)) fix(sub, level + 1);
    }
    return current;
  };
  return fix(top, 0);
}

// ---------------------------------------------------------------------------
// Numbers
// ---------------------------------------------------------------------------

function roman(n) {
  if (n <= 0 || n >= 4000) return String(n);
  const parts = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];
  let s = '';
  for (const [v, r] of parts) while (n >= v) { s += r; n -= v; }
  return s;
}

function letters(n) {
  if (n <= 0) return String(n);
  // Word: a ... z, aa ... zz, aaa ...
  const ch = String.fromCharCode(97 + ((n - 1) % 26));
  return ch.repeat(Math.floor((n - 1) / 26) + 1);
}

const CIRCLED = '⓪①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳';
const CHICAGO = ['*', '†', '‡', '§'];

function padded(n, width) {
  return n < 0 ? String(n) : String(n).padStart(width, '0');
}

export function formatListNumber(n, format, lang = listLanguage) {
  switch (format) {
    case 'decimal-leading-zero': return padded(n, 2);
    case 'decimal-zero3': return padded(n, 3);
    case 'decimal-zero4': return padded(n, 4);
    case 'ordinal': return ordinal(n, lang) ?? String(n);
    case 'cardinal-text': return cardinalText(n, lang) ?? String(n);
    case 'ordinal-text': return ordinalText(n, lang) ?? String(n);
    case 'decimal-enclosed-circle': return n >= 0 && n <= 20 ? [...CIRCLED][n] : String(n);
    case 'chicago': return n > 0 ? CHICAGO[(n - 1) % 4].repeat(Math.floor((n - 1) / 4) + 1) : String(n);
    case 'upper-roman': return roman(n).toUpperCase();
    case 'lower-roman': return roman(n);
    case 'upper-alpha': return letters(n).toUpperCase();
    case 'lower-alpha': return letters(n);
    case 'none': case 'bullet': return '';
    default: return String(n);
  }
}

// The number text of an item at "level" with the counters of the levels.
export function markerText(levels, level, counters, lang = listLanguage) {
  const def = levels[level];
  if (def.format === 'bullet') return def.picture ? '\u00a0' : def.text;
  return def.text.replace(/%([1-9])/g, (_, k) => {
    const i = Number(k) - 1;
    if (i > level) return '';
    const fmt = i < level && def.legal ? 'decimal' : levels[i].format;
    return formatListNumber(counters[i] ?? levels[i].start, fmt, lang);
  });
}

function hasOwnContent(li) {
  for (const n of li.childNodes) {
    if (n.nodeType === 1 && isList(n)) continue;
    if (n.nodeType === 3 && !n.data.trim()) continue;
    if (n.nodeType === 1 && n.classList.contains('ws-push')) continue;
    return true;
  }
  return !li.firstChild || !!li.querySelector(':scope > br');
}

function setVar(node, name, value) {
  if (value === null || value === '') {
    if (node.style.getPropertyValue(name)) node.style.removeProperty(name);
  } else if (node.style.getPropertyValue(name) !== value) {
    node.style.setProperty(name, value);
  }
}

// Computes the numbers of all lists in "root" and the variables that place them.
export function renumberLists(root) {
  const tops = [...root.querySelectorAll('ol, ul')].filter((l) => topList(l, root) === l);
  const previous = new Map();   // definition -> counters of the last list with it
  for (const top of tops) {
    const levels = definitionOf(top);
    const key = top.dataset.list || JSON.stringify(levels);
    const counters = top.hasAttribute('data-continue') && previous.has(key) ? previous.get(key) : [];
    if (!top.hasAttribute('data-continue')) counters.length = 0;
    const startAttr = top.getAttribute('start');
    if (startAttr !== null && !top.hasAttribute('data-continue')) counters.start0 = Number(startAttr);
    else delete counters.start0;
    const lang = (top.closest('[lang]')?.getAttribute('lang') || listLanguage).slice(0, 2).toLowerCase();
    walk(top, 0, levels, counters, -1, lang);
    previous.set(key, counters);
  }
}

function walk(list, level, levels, counters, parentIndent, lang) {
  const def = levels[Math.min(level, MAX_LEVELS - 1)];
  const indentBase = parentIndent < 0 ? 0 : parentIndent;
  setVar(list, '--wsl-pad', `${Math.max(0, def.indent - indentBase)}pt`);
  const listStart = list.getAttribute('start');
  for (const child of [...list.children]) {
    if (isList(child)) {
      // a list directly in a list (as browsers indent): one level deeper
      walk(child, Math.min(level + 1, MAX_LEVELS - 1), levels, counters, def.indent, lang);
      continue;
    }
    if (child.nodeName !== 'LI') continue;
    if (hasOwnContent(child)) {
      const value = child.getAttribute('value');
      if (value !== null && Number.isFinite(Number(value))) counters[level] = Number(value);
      else if (counters[level] === undefined) {
        counters[level] = level === 0 && counters.start0 !== undefined ? counters.start0
          : listStart !== null && level > 0 && Number.isFinite(Number(listStart)) ? Number(listStart) : def.start;
      } else counters[level] += 1;
      // the deeper levels restart after this item unless their definition says otherwise
      for (let d = level + 1; d < MAX_LEVELS; d++) if ((levels[d].restart ?? d) > level) counters[d] = undefined;
      let text = markerText(levels, level, counters, lang);
      if (def.follow === 'space' && text) text += ' ';
      if (child.dataset.marker !== text) child.dataset.marker = text;
      setVar(child, '--wsl-hang', `${def.indent - def.pos}pt`);
      setVar(child, '--wsl-shift', `${def.pos - def.indent}pt`);
      setVar(child, '--wsl-font', def.font ? `"${def.font}"` : '');
      setVar(child, '--wsl-color', def.color);
      setVar(child, '--wsl-weight', def.bold ? 'bold' : '');
      setVar(child, '--wsl-style', def.italic ? 'italic' : '');
      setVar(child, '--wsl-size', def.size ? `${def.size}pt` : '');
      setVar(child, '--wsl-pic', def.format === 'bullet' && def.picture ? `url("${def.picture}")` : '');
      child.classList.toggle('wsl-pic', def.format === 'bullet' && !!def.picture);
      child.classList.toggle('wsl-follow', def.follow === 'tab');
      child.classList.toggle('wsl-right', def.follow === 'tab' && def.align === 'right');
      child.classList.toggle('wsl-center', def.follow === 'tab' && def.align === 'center');
      if (!child.classList.length) child.removeAttribute('class');
    } else if (child.hasAttribute('data-marker')) {
      child.removeAttribute('data-marker');
    }
    for (const sub of child.children) {
      if (isList(sub)) walk(sub, Math.min(level + 1, MAX_LEVELS - 1), levels, counters, def.indent, lang);
    }
  }
}

// Removes what renumberLists() added (for saving and the clipboard).
export function stripListRendering(root) {
  for (const li of root.querySelectorAll('[data-marker]')) li.removeAttribute('data-marker');
  for (const li of root.querySelectorAll('li.wsl-follow, li.wsl-right, li.wsl-center, li.wsl-pic')) {
    li.classList.remove('wsl-follow', 'wsl-right', 'wsl-center', 'wsl-pic');
    if (!li.classList.length) li.removeAttribute('class');
  }
  for (const node of root.querySelectorAll('ol[style*="--wsl"], ul[style*="--wsl"], li[style*="--wsl"]')) {
    for (const v of RENDER_VARS) node.style.removeProperty(v);
    if (!node.getAttribute('style')) node.removeAttribute('style');
  }
}

// ---------------------------------------------------------------------------
// Repairs and editing
// ---------------------------------------------------------------------------

// Puts list structures right: items outside lists, items in items, lists directly in lists
// (moved into the item before them) and empty lists.
export function repairLists(root) {
  for (const li of [...root.querySelectorAll('li')]) {
    const parent = li.parentElement;
    if (!parent) continue;
    if (parent.nodeName === 'LI') {
      // an item in an item: after it, with the rest
      const list = parent.parentElement;
      let after = parent;
      let move = li;
      while (move) {
        const next = move.nextSibling;
        if (move.nodeName === 'LI') {
          after.after(move);
          after = move;
        } else if (move.nodeType === 1 && move.nodeName === 'P' && !move.textContent.trim() && !move.querySelector('img')) {
          move.remove();
        } else {
          after.append(move);
        }
        move = next;
      }
      void list;
    } else if (!isList(parent)) {
      // items outside a list: a list of their own
      const ul = document.createElement('ul');
      li.before(ul);
      let n = li;
      while (n && (n.nodeName === 'LI' || (n.nodeType === 3 && !n.data.trim()))) {
        const next = n.nextSibling;
        ul.append(n);
        n = next;
      }
      // not in a paragraph or heading: the list after it
      const block = ul.parentElement;
      if (block && /^(P|H[1-6]|PRE|BLOCKQUOTE|SPAN|A|B|I|U|STRONG|EM)$/.test(block.nodeName)) {
        let outer = block;
        while (outer.parentElement && /^(P|H[1-6]|PRE|BLOCKQUOTE|SPAN|A|B|I|U|STRONG|EM)$/.test(outer.parentElement.nodeName)) outer = outer.parentElement;
        const rest = document.createRange();
        rest.setStartAfter(ul);
        rest.setEndAfter(outer);
        const tail = rest.extractContents();
        outer.after(ul);
        ul.after(tail);
        for (const e of [outer, ul.nextElementSibling]) {
          if (e && e !== ul && !e.textContent.trim() && !e.querySelector('img, table')) e.remove();
        }
      }
    }
  }
  // a list in a paragraph or heading (as browsers make it): the paragraph is split around it
  for (const list of [...root.querySelectorAll(':is(p, h1, h2, h3, h4, h5, h6) > :is(ol, ul)')]) {
    const block = list.parentElement;
    const after = block.cloneNode(false);
    while (list.nextSibling) after.append(list.nextSibling);
    block.after(list);
    list.after(after);
    for (const b of [block, after]) {
      if (!b.textContent.trim() && !b.querySelector('img, table, br')) b.remove();
      else if (!b.textContent.trim() && !b.querySelector('img, table') && b.childNodes.length === 1) b.remove();
    }
  }
  for (const list of [...root.querySelectorAll('ol > ol, ol > ul, ul > ol, ul > ul')]) {
    const before = list.previousElementSibling;
    if (before && before.nodeName === 'LI') before.append(list);
  }
  for (const list of [...root.querySelectorAll('ol, ul')]) {
    if (!list.querySelector('li')) list.remove();
  }
  // a paragraph as the first child of an item: its content directly in the item
  for (const p of [...root.querySelectorAll('li > p:first-child')]) {
    const li = p.parentElement;
    if (p.previousSibling && p.previousSibling.nodeType === 3 && p.previousSibling.data.trim()) continue;
    if (p.attributes.length) continue;
    while (p.firstChild) li.insertBefore(p.firstChild, p);
    p.remove();
  }
}

// True if repairLists() has something to do.
export function listsNeedRepair(root) {
  return !!root.querySelector(':is(p, h1, h2, h3, h4, h5, h6, li) > li, :is(p, h1, h2, h3, h4, h5, h6) > :is(ol, ul), :is(ol, ul) > :is(ol, ul)') ||
    [...root.querySelectorAll('li')].some((li) => !isList(li.parentElement));
}

// The lists that count together with a list (data-continue and the same definition), with it:
// the lists before that it continues and the lists after that continue it.
export function continuedLists(top, root) {
  const keyOf = (l) => l.dataset.list || JSON.stringify(definitionOf(l));
  const key = keyOf(top);
  const tops = [...root.querySelectorAll('ol, ul')].filter((l) => topList(l, root) === l && keyOf(l) === key);
  let i = tops.indexOf(top);
  while (i > 0 && tops[i].hasAttribute('data-continue')) i--;
  const out = [tops[i]];
  for (let k = i + 1; k < tops.length && tops[k].hasAttribute('data-continue'); k++) out.push(tops[k]);
  return out;
}

// The blocks of a fragment as list items: [{nodes, lists}] (inline nodes and nested lists).
export function fragmentItems(holder) {
  const items = [];
  let inline = null;
  const flush = () => {
    if (inline && inline.some((n) => n.nodeType !== 3 || n.data.trim())) items.push({ nodes: inline, lists: [] });
    inline = null;
  };
  const addItem = (li) => {
    const nodes = [];
    const lists = [];
    for (const n of [...li.childNodes]) {
      if (isList(n)) lists.push(n);
      else if (n.nodeType === 1 && /^(P|H[1-6]|DIV|BLOCKQUOTE|PRE)$/.test(n.nodeName)) {
        if (nodes.length) nodes.push(document.createElement('br'));
        nodes.push(...n.childNodes);
      } else nodes.push(n);
    }
    items.push({ nodes, lists });
  };
  for (const n of [...holder.childNodes]) {
    if (n.nodeType === 1 && isList(n)) {
      flush();
      for (const li of [...n.children]) {
        if (li.nodeName === 'LI') addItem(li);
        else if (isList(li) && items.length) items[items.length - 1].lists.push(li);
      }
    } else if (n.nodeType === 1 && n.nodeName === 'LI') {
      flush();
      addItem(n);
    } else if (n.nodeType === 1 && /^(P|H[1-6]|DIV|BLOCKQUOTE|PRE|TABLE|HR)$/.test(n.nodeName)) {
      flush();
      if (n.nodeName === 'HR') continue;
      items.push({ nodes: n.nodeName === 'TABLE' ? [n] : [...n.childNodes], lists: [] });
    } else {
      if (!inline) inline = [];
      inline.push(n);
    }
  }
  flush();
  return items;
}

// ---------------------------------------------------------------------------
// Editing operations (the caller makes them one undo step)
// ---------------------------------------------------------------------------

function newListLike(list, level) {
  const top = topList(list) || list;
  const levels = definitionOf(top);
  const tag = levels[Math.min(level, MAX_LEVELS - 1)].format === 'bullet' ? 'ul' : 'ol';
  // a derived definition keeps the kind of the existing lists of the level
  return document.createElement(top.dataset.list ? tag : (level === 0 ? top.nodeName : list.nodeName).toLowerCase());
}

// The lists directly in an item.
function sublists(li) {
  return [...li.children].filter(isList);
}

function previousItem(li) {
  let n = li.previousElementSibling;
  while (n && n.nodeName !== 'LI') n = n.previousElementSibling;
  return n;
}

// One level deeper (Tab). The first item of a list moves the whole list to the right.
export function demoteItem(li, root) {
  const prev = previousItem(li);
  const list = li.parentElement;
  if (!prev) {
    if (list === topList(list, root)) {
      const levels = definitionOf(list);
      for (const l of levels) {
        l.pos += 18;
        l.indent += 18;
      }
      setDefinition(list, levels);
    }
    return;
  }
  const level = levelOf(li, root);
  let target = sublists(prev).pop();
  if (!target || prev.lastElementChild !== target) {
    target = newListLike(list, level + 1);
    prev.append(target);
  }
  target.append(li);
  // the items below this one keep their level: they follow it in the same list
  for (const sub of sublists(li)) {
    for (const child of [...sub.children]) target.append(child);
    sub.remove();
  }
}

// One level higher (Shift+Tab); on the first level the item becomes a paragraph.
export function promoteItem(li, root) {
  const list = li.parentElement;
  const top = topList(list, root);
  const parentLi = list.parentElement?.nodeName === 'LI' ? list.parentElement : null;
  // the following items of the list become items below this one
  const following = [];
  for (let n = li.nextSibling; n; n = n.nextSibling) following.push(n);
  if (parentLi && list !== top) {
    if (following.some((n) => n.nodeType === 1)) {
      const rest = list.cloneNode(false);
      rest.removeAttribute('start');
      rest.append(...following);
      li.append(rest);
    }
    parentLi.after(li);
    if (!list.querySelector('li')) list.remove();
    return li;
  }
  return itemToParagraph(li, root);
}

// The item as a paragraph after the part of the list before it; the rest of the list follows
// and continues the numbering.
export function itemToParagraph(li, root) {
  const list = li.parentElement;
  const top = topList(list, root);
  if (list !== top) return null;
  const p = document.createElement('p');
  const lists = sublists(li);
  for (const n of [...li.childNodes]) if (!lists.includes(n)) p.append(n);
  for (const name of ['style', 'data-style']) if (li.hasAttribute(name)) p.setAttribute(name, li.getAttribute(name));
  for (const v of RENDER_VARS) p.style.removeProperty(v);
  if (!p.getAttribute('style')) p.removeAttribute('style');
  if (!p.firstChild) p.append(document.createElement('br'));
  const following = [];
  for (let n = li.nextSibling; n; n = n.nextSibling) following.push(n);
  const rest = list.cloneNode(false);
  rest.removeAttribute('start');
  rest.setAttribute('data-continue', '');
  // nested lists of the item: at the start of the rest
  rest.append(...lists, ...following);
  li.remove();
  list.after(p);
  if (rest.querySelector('li')) p.after(rest);
  if (!list.querySelector('li')) list.remove();
  repairLists(p.parentElement || root);
  return p;
}

// Backspace at the start of an item: the number goes, the text stays at the indent of the list
// (as a paragraph of the item before); the first item becomes a paragraph.
export function removeNumber(li, root) {
  const prev = previousItem(li);
  if (!prev) return itemToParagraph(li, root) || promoteItem(li, root);
  const p = document.createElement('p');
  const lists = sublists(li);
  for (const n of [...li.childNodes]) if (!lists.includes(n)) p.append(n);
  if (!p.firstChild) p.append(document.createElement('br'));
  const prevLists = sublists(prev);
  if (prevLists.length && prev.lastElementChild === prevLists[prevLists.length - 1]) prevLists[prevLists.length - 1].after(p);
  else prev.append(p);
  prev.append(...lists);
  li.remove();
  return p;
}

// Inserts list items (fragmentItems) at a range in an item: the first goes into the item, the
// others become items after it; the text after the cursor follows the last one. Returns the
// node before which the cursor belongs.
export function insertItems(range, items) {
  const startNode = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
  const li = startNode.closest('li');
  range.deleteContents();
  const head = document.createRange();
  head.setStart(li, 0);
  head.setEnd(range.startContainer, range.startOffset);
  const headFragment = head.cloneContents();
  const atStart = !headFragment.textContent.replace(/\u200b/g, '').trim() && !headFragment.querySelector('img');
  const firstList = sublists(li)[0] || null;
  const tailRange = document.createRange();
  tailRange.setStart(range.startContainer, range.startOffset);
  if (firstList) tailRange.setEndBefore(firstList);
  else tailRange.setEnd(li, li.childNodes.length);
  const tail = tailRange.extractContents();
  const nested = sublists(li);
  for (const n of nested) n.remove();
  // an empty item has only a <br>
  if (!li.textContent.trim() && !li.querySelector('img') && items.length) {
    for (const br of [...li.querySelectorAll(':scope > br')]) br.remove();
  }
  let last = li;
  items.forEach((item, i) => {
    let target = li;
    if (i > 0) {
      target = document.createElement('li');
      last.after(target);
    }
    target.append(...item.nodes);
    target.append(...item.lists);
    last = target;
  });
  const caret = document.createTextNode('');
  const lastLists = sublists(last);
  const before = lastLists[0] || null;
  last.insertBefore(caret, before);
  const tailEmpty = !tail.textContent.replace(/\u200b/g, '').trim() && !tail.querySelector('img, table');
  if (atStart && !tailEmpty && items.length) {
    // pasted at the start of an item: the pasted items come before it
    const rest = document.createElement('li');
    rest.append(tail, ...nested);
    last.after(rest);
  } else {
    if (!tailEmpty) for (const n of [...tail.childNodes]) last.insertBefore(n, before);
    last.append(...nested);
  }
  if (!last.textContent && !last.querySelector('img, br')) last.insertBefore(document.createElement('br'), before);
  return caret;
}

// A definition seen from one of its levels: that level becomes the first (for a list that
// starts deeper, and for copied items of a nested list).
export function shiftDefinition(levels, by) {
  if (!by) return levels.map((l) => ({ ...l }));
  const base = levels[by].pos - levels[0].pos;
  return levels.slice(by).map((l) => ({
    ...l, pos: l.pos - base, indent: l.indent - base,
    text: l.format === 'bullet' ? l.text : l.text.replace(/%([1-9])/g, (m, k) => (Number(k) - 1 - by >= 0 ? `%${Number(k) - by}` : '')),
  }));
}

// Word's number formats (w:numFmt) and back.
export const DOCX_FORMATS = {
  decimal: 'decimal', 'decimal-leading-zero': 'decimalZero', 'upper-roman': 'upperRoman', 'lower-roman': 'lowerRoman',
  'upper-alpha': 'upperLetter', 'lower-alpha': 'lowerLetter', ordinal: 'ordinal', 'cardinal-text': 'cardinalText',
  'ordinal-text': 'ordinalText', 'decimal-enclosed-circle': 'decimalEnclosedCircle', chicago: 'chicago', bullet: 'bullet', none: 'none',
};
// value: w:numFmt/@w:val; custom: w:format of a custom format ("001, 002, 003, ...")
export function formatFromDocx(value, custom = '') {
  if (value === 'custom') {
    const m = /^(0+)1\b/.exec(custom || '');
    return m ? ({ 1: 'decimal-leading-zero', 2: 'decimal-zero3', 3: 'decimal-zero4' }[m[1].length] || 'decimal-zero4') : 'decimal';
  }
  const found = Object.entries(DOCX_FORMATS).find(([, v]) => v === value);
  if (found) return found[0];
  if (/^decimalEnclosed/.test(value || '')) return 'decimal-enclosed-circle';
  return 'decimal';
}
