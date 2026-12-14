// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// Writing the Rich Text Format (.rtf). The document is walked like for DOCX: paragraphs with
// their style (\s), character formats, lists (Word's list table with \ls and \ilvl, which Word
// and LibreOffice read), tables (\trowd, \cellx, merged cells), pictures (PNG, \pngblip),
// hyperlinks and PAGE/NUMPAGES fields, footnotes and endnotes, headers and footers and the page
// setup. Text outside ASCII is written as \uN with a "?" for old readers.

import { sectionGroups } from '../columns.js';
import { imageToPngBase64, tableGrid, cssColorToHex } from './txtp.js';
import { mergeFormat, points } from './docx-write.js';
import { pageSizeMm } from '../pages.js';
import { sanitizeFragment } from '../sanitize.js';
import { defaultNoteFormats, kindOf } from '../notes.js';

const MAX_DEPTH = 20;
const PX_TWIPS = 15;
const MM_TWIPS = 1440 / 25.4;
const NFC = { decimal: 0, 'decimal-leading-zero': 22, 'upper-roman': 1, 'lower-roman': 2, 'upper-alpha': 3, 'upper-latin': 3, 'lower-alpha': 4, 'lower-latin': 4 };
const PAGE_FORMATS = { arabic: '\\pgndec', roman: '\\pgnucrm', lowerRoman: '\\pgnlcrm', lower: '\\pgnlcltr', upper: '\\pgnucltr' };
const NOTE_FORMATS = { arabic: 'ar', roman: 'ruc', lower: 'alc', upper: 'auc', symbols: 'chi' };
const BULLETS = ['•', 'o', '▪'];

// Text in RTF: special characters escaped, everything beyond ASCII as \uN?.
function rtfText(text) {
  let out = '';
  for (const ch of text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')) {
    const code = ch.codePointAt(0);
    if (ch === '\\' || ch === '{' || ch === '}') out += `\\${ch}`;
    else if (ch === '\t') out += '\\tab ';
    else if (ch === '\n') out += ' ';
    else if (ch === ' ') out += '\\~';
    else if (ch === '­') out += '\\-';
    else if (ch === '‑') out += '\\_';
    else if (code < 0x80) out += ch;
    else if (code > 0xffff) {
      const s = String.fromCodePoint(code);
      for (let i = 0; i < 2; i++) out += `\\u${signed(s.charCodeAt(i))}?`;
    } else {
      out += `\\u${signed(code)}?`;
    }
  }
  return out;
}

// A date as DTTM (minutes, hours, day, month, year since 1900 in bit fields).
function dttm(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 0;
  return (d.getMinutes() | (d.getHours() << 6) | (d.getDate() << 11) | ((d.getMonth() + 1) << 16) |
    ((d.getFullYear() - 1900) << 20)) >>> 0;  // without the weekday, which some readers take as a sign
}

function signed(code) {
  return code > 32767 ? code - 65536 : code;
}

class RtfWriter {
  constructor(doc) {
    this.doc = doc;
    this.fonts = ['Calibri'];
    this.colors = [];
    this.lists = [];       // list table entries (RTF)
    this.listCount = 0;
    this.styleIndex = new Map();
    this.comments = new Map();      // id -> comment with .replies
    this.commentLast = new Map();
    this.commentStarted = new Set();
    this.body = null;
  }

  prepareComments(holder) {
    this.body = holder;
    const list = this.doc.comments || [];
    for (const c of list) if (!c.parent) this.comments.set(Number(c.id), { ...c, replies: [] });
    for (const c of list) if (c.parent) this.comments.get(Number(c.parent))?.replies.push(c);
    for (const span of holder.querySelectorAll('[data-comment]')) {
      const id = Number(span.dataset.comment);
      if (this.comments.has(id)) this.commentLast.set(id, span);
    }
  }

  // The annotation of a comment (and of each reply) after the end of its range.
  annotations(id) {
    const comment = this.comments.get(id);
    let out = `{\\*\\atrfend ${id}}`;
    for (const c of [comment, ...comment.replies]) {
      const author = String(c.author || '');
      const initials = author.split(/\s+/).filter(Boolean).map((w) => w[0]).join('').slice(0, 9);
      const text = String(c.text || '').split('\n').map((line) => rtfText(line)).join('\\par ');
      out += `{\\*\\atnid ${rtfText(initials)}}{\\*\\atnauthor ${rtfText(author)}}\\chatn ` +
        `{\\*\\annotation{\\*\\atnref ${id}}${c.date ? `{\\*\\atndate ${dttm(c.date)}}` : ''}\\pard\\plain ${text}}`;
    }
    return out;
  }

  font(name) {
    let i = this.fonts.indexOf(name);
    if (i < 0) {
      i = this.fonts.length;
      this.fonts.push(name);
    }
    return i;
  }

  color(hex) {
    let i = this.colors.indexOf(hex);
    if (i < 0) {
      i = this.colors.length;
      this.colors.push(hex);
    }
    return i + 1;  // index 0 is "automatic"
  }

  // ---- blocks -------------------------------------------------------------

  async blocks(container, depth, context) {
    if (depth > MAX_DEPTH) return '';
    let out = '';
    let pendingBreak = false;
    for (const node of container.children) {
      const tag = node.nodeName;
      if (tag === 'HR') {
        if (node.classList.contains('ws-page-break') && !context.inNote) pendingBreak = true;
        continue;
      }
      if (tag === 'UL' || tag === 'OL') {
        out += await this.list(node, depth, context, pendingBreak);
      } else if (tag === 'TABLE') {
        if (pendingBreak) out += '\\pard\\plain\\s0\\pagebb\\par\n';
        out += await this.table(node, depth, context);
      } else if (/^(P|H[1-6]|PRE|BLOCKQUOTE|DIV)$/.test(tag)) {
        out += await this.paragraph(node, context, { pageBreak: pendingBreak });
      } else {
        continue;
      }
      pendingBreak = false;
    }
    if (pendingBreak) out += '\\pard\\plain\\s0\\pagebb\\par\n';
    return out;
  }

  styleOf(block) {
    if (/^H[1-6]$/.test(block.nodeName)) return `heading${block.nodeName[1]}`;
    const ws = block.dataset.style;
    return ws && this.doc.styles.get(ws) ? ws : 'normal';
  }

  // The \pard ... of a paragraph: its style and its own formatting.
  paragraphProps(block, extra = {}) {
    const id = extra.styleId || this.styleOf(block);
    const style = this.doc.styles.get(id) || this.doc.styles.get('normal');
    let p = `\\pard\\plain\\s${this.styleIndex.get(id) ?? 0}${this.styleProps(style)}`;
    if (style.headingLevel) p += `\\outlinelevel${style.headingLevel - 1}`;
    if (extra.inTable) p += '\\intbl';
    if (extra.pageBreak) p += '\\pagebb';
    const s = block.style;
    if (s.textAlign === 'center') p += '\\qc';
    else if (s.textAlign === 'right' || s.textAlign === 'end') p += '\\qr';
    else if (s.textAlign === 'justify') p += '\\qj';
    else if (s.textAlign === 'left') p += '\\ql';
    const before = points(s.marginTop);
    const after = points(s.marginBottom);
    if (before !== null) p += `\\sb${Math.round(before * 20)}`;
    if (after !== null) p += `\\sa${Math.round(after * 20)}`;
    else if (extra.list || extra.inTable) p += '\\sa0';
    if (extra.list || extra.inTable) p += before === null ? '\\sb0' : '';
    if (s.lineHeight) {
      if (/^[\d.]+$/.test(s.lineHeight)) p += `\\sl${Math.round(parseFloat(s.lineHeight) / 1.2 * 240)}\\slmult1`;
      else {
        const v = points(s.lineHeight);
        if (v) p += `\\sl-${Math.round(v * 20)}\\slmult0`;
      }
    }
    if (extra.list) {
      const indent = 360 * (extra.level + 1);
      p += `\\ls${extra.list}\\ilvl${extra.level}\\li${indent}\\fi-360`;
    } else {
      const left = points(s.marginLeft);
      const first = points(s.textIndent);
      if (left) p += `\\li${Math.round(left * 20)}`;
      if (first) p += `\\fi${Math.round(first * 20)}`;
    }
    const right = points(s.marginRight);
    if (right) p += `\\ri${Math.round(right * 20)}`;
    const bg = cssColorToHex(s.backgroundColor);
    if (bg) p += `\\cbpat${this.color(bg)}`;
    return p;
  }

  // The formatting of a style (Word repeats it in each paragraph).
  styleProps(style) {
    let p = '';
    if (style.align === 'center') p += '\\qc';
    else if (style.align === 'right') p += '\\qr';
    else if (style.align === 'justify') p += '\\qj';
    p += `\\sb${Math.round((style.before || 0) * 20)}\\sa${Math.round((style.after || 0) * 20)}`;
    p += `\\sl${Math.round((style.lineHeight || 100) * 2.4)}\\slmult1`;
    if (style.indent) p += `\\li${Math.round(style.indent * 20)}`;
    if (style.firstLine) p += `\\fi${Math.round(style.firstLine * 20)}`;
    p += this.styleChar(style);
    return p;
  }

  styleChar(style) {
    let c = `\\f${this.font(style.family || this.doc.styles.get('normal').family || 'Calibri')}\\fs${Math.round((style.size || 11) * 2)}`;
    if (style.bold) c += '\\b';
    if (style.italic) c += '\\i';
    if (style.underline) c += '\\ul';
    if (style.color) c += `\\cf${this.color(style.color)}`;
    return c;
  }

  async paragraph(block, context, extra = {}) {
    const props = this.paragraphProps(block, { ...extra, inTable: extra.inTable || context.inTable });
    const runs = await this.inline(block, {}, context, 0);
    return `${props} ${runs}\\par\n`;
  }

  async inline(node, format, context, depth) {
    if (depth > 40) return '';
    let out = '';
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        const text = child.data.replace(/​/g, '');
        if (!text) continue;
        out += this.run(text, format, context);
        continue;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const tag = child.nodeName;
      if (tag === 'UL' || tag === 'OL' || tag === 'TABLE') continue;
      if (tag === 'BR') {
        if (child.nextSibling) out += '\\line ';
        continue;
      }
      if (tag === 'IMG') {
        out += await this.picture(child);
        continue;
      }
      if (tag === 'SUP' && child.classList.contains('ws-note')) {
        if (!context.inNote) out += await this.note(child);
        continue;
      }
      if (tag === 'A' && child.getAttribute('href')) {
        const href = child.getAttribute('href');
        const instr = href.startsWith('#') ? `HYPERLINK \\\\l "${href.slice(1)}"` : `HYPERLINK "${href}"`;
        const inner = await this.inline(child, { ...mergeFormat(format, child), link: true }, context, depth + 1);
        out += `{\\field{\\*\\fldinst {${rtfText(instr)}}}{\\fldrslt {${inner}}}}`;
        continue;
      }
      if (/^(P|H[1-6]|DIV|LI)$/.test(tag) && out) out += '\\line ';
      const commentId = this.body?.contains(child) ? Number(child.dataset.comment) : 0;
      const comment = commentId ? this.comments.get(commentId) : null;
      if (comment && !this.commentStarted.has(commentId)) {
        this.commentStarted.add(commentId);
        out += `{\\*\\atrfstart ${commentId}}`;
      }
      out += await this.inline(child, mergeFormat(format, child), context, depth + 1);
      if (comment && this.commentLast.get(commentId) === child) out += this.annotations(commentId);
    }
    return out;
  }

  run(text, f, context) {
    let p = '';
    if (f.font) p += `\\f${this.font(f.font)}`;
    if (f.size) p += `\\fs${Math.round(f.size * 2)}`;
    if (f.bold !== undefined) p += f.bold ? '\\b' : '\\b0';
    if (f.italic !== undefined) p += f.italic ? '\\i' : '\\i0';
    if (f.underline) p += f.underline === 'double' ? '\\uldb' : f.underline === 'dotted' ? '\\uld' : f.underline === 'wave' ? '\\ulwave' : '\\ul';
    else if (f.underline === null) p += '\\ulnone';
    if (f.strike) p += '\\strike';
    if (f.color) p += `\\cf${this.color(f.color)}`;
    else if (f.link) p += `\\cf${this.color('#0563c1')}\\ul`;
    if (f.background) p += `\\chcbpat${this.color(f.background)}\\highlight${this.color(f.background)}`;
    if (f.vertAlign === 'superscript') p += '\\super';
    else if (f.vertAlign === 'subscript') p += '\\sub';
    if (f.caps) p += '\\caps';
    if (f.smallCaps) p += '\\scaps';
    if (f.spacing) p += `\\expndtw${Math.round(f.spacing * 20)}`;
    let body = rtfText(text);
    if (context.fields) {
      body = body.replace(/\{PAGE\}|\\\{PAGE\\\}/g, '{\\field{\\*\\fldinst { PAGE }}{\\fldrslt {1}}}')
        .replace(/\\\{PAGES\\\}/g, '{\\field{\\*\\fldinst { NUMPAGES }}{\\fldrslt {1}}}');
    }
    return p ? `{${p} ${body}}` : body;
  }

  // ---- lists --------------------------------------------------------------

  async list(list, depth, context, pageBreak) {
    const ls = this.listTable(list);
    let out = '';
    const walk = async (element, level) => {
      for (const li of element.children) {
        if (li.nodeName !== 'LI') continue;
        const blocks = [...li.children].filter((c) => /^(P|H[1-6]|DIV)$/.test(c.nodeName));
        const loose = [...li.childNodes].some((n) => (n.nodeType === 3 && n.data.trim()) ||
          (n.nodeType === 1 && !/^(P|H[1-6]|DIV|UL|OL|TABLE)$/.test(n.nodeName)));
        if (blocks.length && !loose) {
          for (const [i, p] of blocks.entries()) {
            out += await this.paragraph(p, context, i === 0 ? { list: ls, level, pageBreak } : { pageBreak: false });
            pageBreak = false;
          }
        } else {
          out += await this.paragraph(li, context, { list: ls, level, pageBreak });
          pageBreak = false;
        }
        for (const nested of li.children) {
          if (nested.nodeName === 'UL' || nested.nodeName === 'OL') await walk(nested, Math.min(8, level + 1));
          else if (nested.nodeName === 'TABLE') out += await this.table(nested, depth + 1, context);
        }
      }
    };
    await walk(list, 0);
    return out;
  }

  listTable(list) {
    const levels = [];
    const collect = (element, level) => {
      if (level > 8) return;
      if (!levels[level]) levels[level] = element;
      for (const li of element.children) {
        for (const nested of li.children) if (nested.nodeName === 'UL' || nested.nodeName === 'OL') collect(nested, level + 1);
      }
    };
    collect(list, 0);
    const legal = list.classList.contains('ml-legal');
    const outline = list.classList.contains('ml-outline');
    const classic = list.classList.contains('ml-classic');
    const id = ++this.listCount;
    let xml = `{\\list\\listtemplateid${1000 + id}`;
    for (let level = 0; level < 9; level++) {
      const element = levels[level] || levels[levels.length - 1] || list;
      const ordered = element.nodeName === 'OL' || legal || outline || classic;
      let type = element.style.listStyleType || (element.nodeName === 'OL' ? 'decimal' : '');
      if (outline) type = ['decimal', 'lower-alpha', 'lower-roman'][level % 3];
      if (classic) type = ['upper-roman', 'upper-alpha', 'decimal', 'lower-alpha', 'lower-roman'][level % 5];
      if (legal) type = 'decimal';
      const start = levels[level]?.hasAttribute('start') ? levels[level].start : 1;
      const indent = 360 * (level + 1);
      if (ordered) {
        // \leveltext: the length, then the text with \'0N for the numbers of level N
        let text;
        let numbers;
        if (legal) {
          text = Array.from({ length: level + 1 }, (_, i) => `\\'0${i}.`).join('');
          numbers = Array.from({ length: level + 1 }, (_, i) => `\\'${(i * 2 + 1).toString(16).padStart(2, '0')}`).join('');
          text = `\\'${((level + 1) * 2).toString(16).padStart(2, '0')}${text}`;
        } else {
          text = `\\'02\\'0${level}.`;
          numbers = '\\\'01';
        }
        xml += `{\\listlevel\\levelnfc${NFC[type] ?? 0}\\levelnfcn${NFC[type] ?? 0}\\leveljc0\\levelfollow0\\levelstartat${Math.max(0, start)}` +
          `{\\leveltext ${text};}{\\levelnumbers ${numbers};}\\fi-360\\li${indent}}`;
      } else {
        const bullet = element.dataset.bullet || (element.classList.contains('dash') ? '–' :
          type === 'circle' ? 'o' : type === 'square' ? '▪' : BULLETS[level % 3]);
        const font = bullet === 'o' ? `\\f${this.font('Courier New')}` : '';
        xml += `{\\listlevel\\levelnfc23\\levelnfcn23\\leveljc0\\levelfollow0\\levelstartat1{\\leveltext \\'01${rtfText(bullet)};}{\\levelnumbers ;}${font}\\fi-360\\li${indent}}`;
      }
    }
    xml += `{\\listname ;}\\listid${id}}`;
    this.lists.push(xml);
    return id;
  }

  // ---- tables -------------------------------------------------------------

  async table(table, depth, context) {
    const grid = tableGrid(table);
    if (!grid.rows || !grid.columns) return '';
    const widths = Array(grid.columns).fill(0);
    for (const { cell, column } of grid.cells) {
      if ((cell.colSpan || 1) === 1) {
        const w = parseFloat(cell.style.width) || parseFloat(cell.getAttribute('width')) || 0;
        if (w && !String(cell.style.width).endsWith('%')) widths[column] = Math.max(widths[column], w);
      }
    }
    const content = this.contentWidthPx();
    const unknown = widths.filter((w) => !w).length;
    const rest = Math.max(40 * unknown, content - widths.reduce((a, b) => a + b, 0));
    for (let i = 0; i < widths.length; i++) if (!widths[i]) widths[i] = rest / unknown;
    const starts = new Map(grid.cells.map((c) => [`${c.row}:${c.column}`, c.cell]));
    const startRow = new Map(grid.cells.map((c) => [c.cell, c.row]));
    const headerRows = table.tHead ? table.tHead.rows.length : 0;
    const rows = [...table.rows].filter((r) => r.closest('table') === table);
    const center = table.style.marginLeft === 'auto' && table.style.marginRight === 'auto';
    let out = '';
    for (let r = 0; r < grid.rows; r++) {
      let def = `\\trowd\\trgaph60\\trleft0${center ? '\\trqc' : ''}${r < headerRows ? '\\trhdr' : ''}`;
      const h = parseFloat(rows[r]?.style.height);
      if (h) def += `\\trrh${Math.round(h * PX_TWIPS)}`;
      let x = 0;
      let cells = '';
      for (let c = 0; c < grid.columns; c++) {
        const cell = grid.taken[r]?.[c];
        x += widths[c];
        const startsHere = cell && starts.get(`${r}:${c}`) === cell;
        let cd = '';
        if (cell) {
          const firstCol = c === 0 || grid.taken[r][c - 1] !== cell;
          if (!firstCol) cd += '\\clmrg';
          else if ((cell.colSpan || 1) > 1) cd += '\\clmgf';
          if ((cell.rowSpan || 1) > 1) cd += startRow.get(cell) === r ? '\\clvmgf' : '\\clvmrg';
          cd += this.cellBorders(cell);
          const bg = cssColorToHex(cell.style.backgroundColor);
          if (bg) cd += `\\clcbpat${this.color(bg)}`;
          if (cell.style.verticalAlign === 'middle') cd += '\\clvertalc';
          else if (cell.style.verticalAlign === 'bottom') cd += '\\clvertalb';
        }
        def += `${cd}\\cellx${Math.round(x * PX_TWIPS)}`;
        // the content: in the first cell of a merge only
        let body = '';
        if (startsHere) {
          const holder = document.createElement('div');
          if ([...cell.childNodes].some((n) => (n.nodeType === Node.TEXT_NODE && n.data.trim()) || (n.nodeType === 1 && !/^(P|H[1-6]|UL|OL|TABLE|DIV|PRE|BLOCKQUOTE)$/.test(n.nodeName)))) {
            const p = document.createElement('p');
            for (const n of cell.childNodes) p.append(n.cloneNode(true));
            holder.append(p);
          } else {
            for (const n of cell.childNodes) {
              // nested tables are written as their text
              if (n.nodeName === 'TABLE') {
                for (const row of n.rows) {
                  const p = document.createElement('p');
                  p.textContent = [...row.cells].map((x2) => x2.textContent).join('\t');
                  holder.append(p);
                }
              } else {
                holder.append(n.cloneNode(true));
              }
            }
          }
          body = await this.blocks(holder, depth + 1, { ...context, inTable: true });
          // the last paragraph of a cell ends with \cell instead of \par
          body = body.replace(/\\par\n$/, '');
        }
        if (!body) body = '\\pard\\plain\\intbl\\s0 ';
        cells += `${body}\\cell\n`;
      }
      out += `${def}\n${cells}\\pard\\plain\\intbl ${def}\\row\n`;
    }
    return `${out}\\pard\\plain\\s0\n`;
  }

  cellBorders(cell) {
    let out = '';
    for (const [side, code] of [['Top', 't'], ['Left', 'l'], ['Bottom', 'b'], ['Right', 'r']]) {
      const style = cell.style[`border${side}Style`];
      if (style === 'none' || style === 'hidden') {
        out += `\\clbrdr${code}\\brdrnone`;
        continue;
      }
      const width = parseFloat(cell.style[`border${side}Width`]) || 1;
      const kind = style === 'double' ? '\\brdrdb' : style === 'dotted' ? '\\brdrdot' : style === 'dashed' ? '\\brdrdash' : '\\brdrs';
      const color = cssColorToHex(cell.style[`border${side}Color`]) || '#808080';
      out += `\\clbrdr${code}${kind}\\brdrw${Math.max(5, Math.round((style === 'double' ? width / 3 : width) * PX_TWIPS))}\\brdrcf${this.color(color)}`;
    }
    return out;
  }

  contentWidthPx() {
    const [w] = pageSizeMm(this.doc.page);
    const m = this.doc.page.margins;
    return (w - m.left - m.right) * 96 / 25.4;
  }

  // ---- pictures and notes -------------------------------------------------

  async picture(img) {
    const data = await imageToPngBase64(img.getAttribute('src'));
    if (!data) return '';
    const bytes = atob(data);
    let hex = '';
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes.charCodeAt(i).toString(16).padStart(2, '0');
      if (i % 64 === 63) hex += '\n';
    }
    let w = parseFloat(img.getAttribute('width')) || img.naturalWidth || 100;
    let h = parseFloat(img.getAttribute('height')) || img.naturalHeight || 100;
    if (!img.getAttribute('height') && img.naturalWidth) h = w * img.naturalHeight / img.naturalWidth;
    const max = this.contentWidthPx();
    if (w > max) {
      h = h * max / w;
      w = max;
    }
    const nw = img.naturalWidth || w;
    const nh = img.naturalHeight || h;
    return `{\\*\\shppict{\\pict\\pngblip\\picw${Math.round(nw)}\\pich${Math.round(nh)}\\picwgoal${Math.round(w * PX_TWIPS)}\\pichgoal${Math.round(h * PX_TWIPS)}\n${hex}}}`;
  }

  async note(mark) {
    const kind = kindOf(mark);
    const holder = document.createElement('div');
    holder.append(sanitizeFragment(mark.dataset.note || '<p></p>'));
    if (!holder.firstElementChild) holder.append(document.createElement('p'));
    let body = await this.blocks(holder, 1, { inNote: true });
    // the number at the start of the note text, the note's paragraphs in a smaller size
    body = body.replace(/\\par\n$/, '').replace(/(\\pard\\plain[^ ]*) /, `$1 {\\super\\chftn} `);
    return `{\\super\\chftn}{\\footnote${kind === 'end' ? '\\ftnalt' : ''}${body}}`;
  }

  // ---- the document -------------------------------------------------------

  styleSheet() {
    let out = '{\\stylesheet';
    this.doc.styles.styles.forEach((style, i) => {
      const index = style.id === 'normal' ? 0 : i;
      this.styleIndex.set(style.id, index);
    });
    for (const style of this.doc.styles.styles) {
      const index = this.styleIndex.get(style.id);
      const name = style.id === 'normal' ? 'Normal' : /^heading\d$/.test(style.id) ? `heading ${style.headingLevel}` : (style.name || style.id);
      const next = this.styleIndex.get(style.next) ?? 0;
      out += `{\\s${index}${this.styleProps(style)}${style.headingLevel ? `\\outlinelevel${style.headingLevel - 1}` : ''}` +
        `${index ? '\\sbasedon0' : ''}\\snext${next}${style.headingLevel ? '\\sqformat' : ''} ${rtfText(name)};}`;
    }
    return `${out}}`;
  }

  async write() {
    const doc = this.doc;
    const sheet = this.styleSheet();
    const holder = document.createElement('div');
    holder.append(sanitizeFragment(doc.html));
    this.prepareComments(holder);
    // Sections with columns: \sect ends one, \sectd and the columns start the next.
    const groups = sectionGroups(holder);
    let body = '';
    for (let i = 0; i < groups.length; i++) {
      const part = document.createElement('div');
      part.append(...groups[i].nodes);
      if (i > 0) body += `\\sect\u0000SECT${i}\u0000\n`;
      body += await this.blocks(part, 0, {});
    }
    const hf = doc.hf;
    let headers = '';
    for (const part of ['header', 'footer']) {
      for (const [kind, word] of [['primary', part], ['first', `${part}f`], ['even', `${part}l`]]) {
        const html = hf[part][kind];
        if (!html) continue;
        if (kind === 'first' && !hf.differentFirstPage) continue;
        if (kind === 'even' && !hf.differentOddEven) continue;
        const h = document.createElement('div');
        h.append(sanitizeFragment(html));
        const text = await this.blocks(h, 1, { inNote: true, fields: true });
        // with different odd and even pages, Word reads \headerr for the odd ones
        const name = kind === 'primary' && hf.differentOddEven ? `${part}r` : word;
        headers += `{\\${name}${text.replace(/\\par\n$/, '')}\\par}\n`;
      }
    }
    const [w, h] = pageSizeMm(doc.page);
    const m = doc.page.margins;
    const formats = doc.noteFormats || defaultNoteFormats();
    const page = `\\paperw${Math.round(w * MM_TWIPS)}\\paperh${Math.round(h * MM_TWIPS)}\\margl${Math.round(m.left * MM_TWIPS)}` +
      `\\margr${Math.round(m.right * MM_TWIPS)}\\margt${Math.round(m.top * MM_TWIPS)}\\margb${Math.round(m.bottom * MM_TWIPS)}` +
      `${doc.page.orientation === 'landscape' ? '\\landscape' : ''}${hf.differentOddEven ? '\\facingp' : ''}` +
      `\\fet2\\ftnbj\\aenddoc\\ftnn${NOTE_FORMATS[formats.foot] || 'ar'}\\aftnn${NOTE_FORMATS[formats.end] || 'ruc'}`;
    const section = `\\sectd\\pgwsxn${Math.round(w * MM_TWIPS)}\\pghsxn${Math.round(h * MM_TWIPS)}${doc.page.orientation === 'landscape' ? '\\lndscpsxn' : ''}` +
      `${hf.differentFirstPage ? '\\titlepg' : ''}${PAGE_FORMATS[hf.numberFormat] || '\\pgndec'}${hf.firstNumber !== 1 ? `\\pgnrestart\\pgnstarts${hf.firstNumber}` : ''}`;
    // the tables last: fonts and colours are collected while writing
    const fonts = `{\\fonttbl${this.fonts.map((f, i) => `{\\f${i}\\fnil\\fcharset0 ${rtfText(f)};}`).join('')}}`;
    const colors = `{\\colortbl ;${this.colors.map((c) => `\\red${parseInt(c.slice(1, 3), 16)}\\green${parseInt(c.slice(3, 5), 16)}\\blue${parseInt(c.slice(5, 7), 16)};`).join('')}}`;
    const lists = this.lists.length ? `{\\*\\listtable${this.lists.join('')}}{\\*\\listoverridetable${this.lists.map((_, i) => `{\\listoverride\\listid${i + 1}\\listoverridecount0\\ls${i + 1}}`).join('')}}` : '';
    const info = `{\\info${doc.title ? `{\\title ${rtfText(doc.title)}}` : ''}{\\*\\generator WordSpace;}}`;
    const cols = (def) => (def && def.count > 1
      ? `\\cols${def.count}\\colsx${Math.round(def.gap * MM_TWIPS)}${def.separator ? '\\linebetcol' : ''}` : '');
    body = body.replace(/\u0000SECT(\d+)\u0000/g, (_, i) => section + cols(groups[Number(i)].def));
    const rtf = `{\\rtf1\\ansi\\ansicpg1252\\deff0\\uc1\n${fonts}\n${colors}\n${sheet}\n${lists}\n${info}\n${page}\n${section}${cols(groups[0].def)}\n${headers}${body}}\n`;
    return new TextEncoder().encode(rtf);
  }
}

// doc: {html, page, hf, styles, noteFormats, title}. Returns the bytes of the file.
export async function writeRtf(doc) {
  return new RtfWriter(doc).write();
}
