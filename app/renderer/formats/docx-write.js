// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// Writing Word documents (.docx). The document (WordSpace's HTML) is walked block by block:
// paragraphs and headings become <w:p> with their style, lists use numbering definitions
// (numbering.xml), tables keep merged cells, widths, colours and borders, pictures are stored
// as PNG in word/media. Footnotes, endnotes, headers and footers (with PAGE and NUMPAGES fields),
// the page setup and the paragraph styles are written as well.

import { docxCols, sectionGroups } from '../columns.js';
import { cssToFeatures, ligatureChoice } from '../typography.js';
import { ZipWriter } from './zip.js';
import { imageToPngBase64, tableGrid, cssColorToHex } from './txtp.js';
import { pageSizeMm } from '../pages.js';
import { sanitizeFragment } from '../sanitize.js';
import { DOCX_FORMATS, definitionOf } from '../lists.js';
import { defaultNoteFormats, kindOf } from '../notes.js';
import { WORD_STYLE_IDS, WORD_STYLE_NAMES, isBuiltIn } from '../styles.js';

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" ' +
  'xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" ' +
  'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="w14"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
// numbering.xml also holds picture bullets (VML)
const NUMBERING_NS = `${NS} xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office"`;
// number formats that Word 2010 writes as a custom format with a fallback
const CUSTOM_FORMATS = { 'decimal-zero3': '001, 002, 003, ...', 'decimal-zero4': '0001, 0002, 0003, ...' };
const MM_TWIPS = 1440 / 25.4;
const PX_TWIPS = 15;
const PX_EMU = 9525;
const MAX_DEPTH = 20;

const NOTE_FORMATS = { arabic: 'decimal', roman: 'upperRoman', lower: 'lowerLetter', upper: 'upperLetter', symbols: 'chicago' };
const PAGE_FORMATS = { arabic: 'decimal', roman: 'upperRoman', lowerRoman: 'lowerRoman', lower: 'lowerLetter', upper: 'upperLetter' };

function esc(text) {
  return String(text).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function twips(px) {
  return Math.round(px * PX_TWIPS);
}

// A CSS length in points (pt, px, em relative to 11 pt).
export function points(value) {
  if (!value) return null;
  const n = parseFloat(value);
  if (!Number.isFinite(n)) return null;
  if (value.endsWith('px')) return n * 0.75;
  if (value.endsWith('em')) return n * 11;
  if (value.endsWith('cm')) return n * 72 / 2.54;
  if (value.endsWith('mm')) return n * 72 / 25.4;
  return n;  // pt
}

// ---------------------------------------------------------------------------
// The writer
// ---------------------------------------------------------------------------

class DocxWriter {
  constructor(doc) {
    this.doc = doc;
    this.rels = [];          // {id, type, target, external}
    this.media = [];         // {name, data}
    this.abstracts = [];     // numbering definitions (XML)
    this.nums = [];          // {numId, abstractId}
    this.notes = { foot: [], end: [] };
    this.parts = [];         // headers and footers: {name, xml, type}
    this.pictureCount = 0;
    this.comments = new Map();      // id -> comment (with its replies in .replies)
    this.commentLast = new Map();   // id -> last marked element in the text
    this.commentStarted = new Set();
    this.body = null;
  }

  rel(type, target, external = false) {
    const id = `rId${this.rels.length + 10}`;
    this.rels.push({ id, type, target, external });
    return id;
  }

  // ---- blocks -------------------------------------------------------------

  async blocks(container, depth, context) {
    if (depth > MAX_DEPTH) return '';
    let out = '';
    let pendingBreak = false;
    for (const node of container.children) {
      const tag = node.nodeName;
      if (tag === 'HR') {
        if (node.classList.contains('ws-page-break')) pendingBreak = true;
        continue;
      }
      if (tag === 'UL' || tag === 'OL') {
        out += await this.list(node, depth, context, pendingBreak);
        pendingBreak = false;
      } else if (tag === 'TABLE') {
        if (pendingBreak) out += '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
        pendingBreak = false;
        out += await this.table(node, depth, context);
        // Word needs a paragraph between two tables (else they join) and after the last one
        const next = node.nextElementSibling;
        if (!next || next.nodeName === 'TABLE' || (next.nodeName === 'HR' && !next.nextElementSibling)) {
          out += '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="120" w:lineRule="exact"/></w:pPr></w:p>';
        }
      } else if (/^(P|H[1-6]|PRE|BLOCKQUOTE|DIV)$/.test(tag)) {
        out += await this.paragraph(node, context, { pageBreakBefore: pendingBreak });
        pendingBreak = false;
      }
    }
    if (pendingBreak) out += '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
    return out;
  }

  paragraphProps(block, extra = {}) {
    const s = block.style;
    let styleId = null;
    if (/^H[1-6]$/.test(block.nodeName)) styleId = `Heading${block.nodeName[1]}`;
    else if (extra.styleId) styleId = extra.styleId;
    else if (block.dataset.style && block.dataset.style !== 'normal') {
      const ws = block.dataset.style;
      styleId = this.doc.styles.get(ws)?.type === 'paragraph' || /^heading[1-6]$/.test(ws) ? wordStyleId(ws) : null;
    }
    let p = '';
    if (styleId) p += `<w:pStyle w:val="${esc(styleId)}"/>`;
    if (extra.pageBreakBefore || s.breakBefore === 'page' || s.pageBreakBefore === 'always') p += '<w:pageBreakBefore/>';
    if (extra.numId) p += `<w:numPr><w:ilvl w:val="${extra.level}"/><w:numId w:val="${extra.numId}"/></w:numPr>`;
    const bg = cssColorToHex(s.backgroundColor);
    if (bg) p += `<w:shd w:val="clear" w:color="auto" w:fill="${bg.slice(1)}"/>`;
    const spacing = [];
    const before = points(s.marginTop);
    const after = points(s.marginBottom);
    if (before !== null) spacing.push(`w:before="${Math.round(before * 20)}"`);
    if (after !== null) spacing.push(`w:after="${Math.round(after * 20)}"`);
    if (s.lineHeight) {
      if (/^[\d.]+$/.test(s.lineHeight)) spacing.push(`w:line="${Math.round(parseFloat(s.lineHeight) / 1.2 * 240)}" w:lineRule="auto"`);
      else {
        const pt = points(s.lineHeight);
        if (pt) spacing.push(`w:line="${Math.round(pt * 20)}" w:lineRule="exact"`);
      }
    }
    if (spacing.length) p += `<w:spacing ${spacing.join(' ')}/>`;
    const ind = [];
    const left = points(s.marginLeft);
    const right = points(s.marginRight);
    const first = points(s.textIndent);
    if (extra.numId) {
      // the indents of the numbering definition
    } else if (extra.indentOnly) {
      ind.push(`w:left="${extra.indentOnly + Math.round((left || 0) * 20)}"`);
    } else {
      if (left) ind.push(`w:left="${Math.round(left * 20)}"`);
      if (first) ind.push(first < 0 ? `w:hanging="${Math.round(-first * 20)}"` : `w:firstLine="${Math.round(first * 20)}"`);
    }
    if (right) ind.push(`w:right="${Math.round(right * 20)}"`);
    if (ind.length) p += `<w:ind ${ind.join(' ')}/>`;
    const align = s.textAlign;
    if (align === 'center') p += '<w:jc w:val="center"/>';
    else if (align === 'right' || align === 'end') p += '<w:jc w:val="right"/>';
    else if (align === 'justify') p += '<w:jc w:val="both"/>';
    return p ? `<w:pPr>${p}</w:pPr>` : '';
  }

  async paragraph(block, context, extra = {}) {
    const runs = await this.inline(block, {}, context, 0);
    return `<w:p>${this.paragraphProps(block, extra)}${runs}</w:p>`;
  }

  // The runs of a paragraph; "format" is the inherited character format.
  async inline(node, format, context, depth) {
    if (depth > 40) return '';
    let out = '';
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        out += textRuns(child.data.replace(/\u200b/g, ''), format);
        continue;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const tag = child.nodeName;
      if (tag === 'UL' || tag === 'OL' || tag === 'TABLE') continue;  // written as blocks
      if (tag === 'BR') {
        if (child.nextSibling) out += `<w:r>${runProps(format)}<w:br/></w:r>`;
        continue;
      }
      if (tag === 'IMG') {
        out += await this.picture(child);
        continue;
      }
      if (tag === 'SUP' && child.classList.contains('ws-note')) {
        if (context.inNote) continue;
        out += this.noteReference(child);
        continue;
      }
      if (tag === 'A' && child.getAttribute('href')) {
        const href = child.getAttribute('href');
        const inner = await this.inline(child, { ...format, link: true }, context, depth + 1);
        if (href.startsWith('#')) out += `<w:hyperlink w:anchor="${esc(href.slice(1))}">${inner}</w:hyperlink>`;
        else out += `<w:hyperlink r:id="${this.rel(`${REL}/hyperlink`, href, true)}">${inner}</w:hyperlink>`;
        continue;
      }
      if (/^(P|H[1-6]|DIV|LI)$/.test(tag)) {
        // a nested block inside a paragraph (pasted content): its text continues the paragraph
        if (out) out += `<w:r>${runProps(format)}<w:br/></w:r>`;
      }
      const commentId = this.body?.contains(child) ? Number(child.dataset.comment) : 0;
      const comment = commentId ? this.comments.get(commentId) : null;
      if (comment && !this.commentStarted.has(commentId)) {
        this.commentStarted.add(commentId);
        for (const c of [comment, ...comment.replies]) out += `<w:commentRangeStart w:id="${c.wordId}"/>`;
      }
      out += await this.inline(child, mergeFormat(format, child), context, depth + 1);
      if (comment && this.commentLast.get(commentId) === child) {
        for (const c of [comment, ...comment.replies]) {
          out += `<w:commentRangeEnd w:id="${c.wordId}"/><w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="${c.wordId}"/></w:r>`;
        }
      }
    }
    return out;
  }

  // The comments of the text (comments.xml) and their replies and states (commentsExtended.xml).
  prepareComments(holder) {
    this.body = holder;
    const list = this.doc.comments || [];
    let wordId = 0;
    let paraId = 0x10000000;
    for (const c of list) {
      if (c.parent) continue;
      this.comments.set(Number(c.id), { ...c, wordId: wordId++, paraId: (paraId++).toString(16).toUpperCase(), replies: [] });
    }
    for (const c of list) {
      const parent = c.parent && this.comments.get(Number(c.parent));
      if (parent) parent.replies.push({ ...c, wordId: wordId++, paraId: (paraId++).toString(16).toUpperCase(), parentPara: parent.paraId });
    }
    for (const span of holder.querySelectorAll('[data-comment]')) {
      const id = Number(span.dataset.comment);
      if (this.comments.has(id)) this.commentLast.set(id, span);
    }
  }

  commentsXml() {
    const all = [];
    for (const c of this.comments.values()) {
      if (!this.commentStarted.has(Number(c.id))) continue;
      all.push(c, ...c.replies);
    }
    if (!all.length) return null;
    const initials = (name) => name.split(/\s+/).filter(Boolean).map((w) => w[0]).join('').slice(0, 9).toUpperCase();
    const comments = all.map((c) => {
      const lines = String(c.text || '').split('\n');
      const paragraphs = lines.map((line, i) => `<w:p${i === lines.length - 1 ? ` w14:paraId="${c.paraId}" w14:textId="77777777"` : ''}>` +
        '<w:pPr><w:pStyle w:val="CommentText"/></w:pPr>' +
        (i === 0 ? '<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:annotationRef/></w:r>' : '') +
        (line ? `<w:r><w:t xml:space="preserve">${esc(line)}</w:t></w:r>` : '') + '</w:p>').join('');
      return `<w:comment w:id="${c.wordId}" w:author="${esc(c.author || '')}"${c.date ? ` w:date="${esc(c.date)}"` : ''} w:initials="${esc(initials(c.author || ''))}">${paragraphs}</w:comment>`;
    }).join('');
    const ext = all.map((c) => `<w15:commentEx w15:paraId="${c.paraId}"${c.parentPara ? ` w15:paraIdParent="${c.parentPara}"` : ''} w15:done="${c.done ? 1 : 0}"/>`).join('');
    return {
      comments: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:comments ${NS}>${comments}</w:comments>`,
      extended: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w15:commentsEx xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml">' +
        `${ext}</w15:commentsEx>`,
    };
  }

  // ---- lists --------------------------------------------------------------

  async list(list, depth, context, pageBreak) {
    let numId = this.numbering(list);
    let out = '';
    const walk = async (element, level) => {
      for (const li of element.children) {
        if (li.nodeName === 'UL' || li.nodeName === 'OL') {
          await walk(li, Math.min(8, level + 1));
          continue;
        }
        if (li.nodeName !== 'LI') continue;
        // an item with its own number: the list goes on with a numbering that starts there
        if (li.hasAttribute('value')) numId = this.restartNumbering(numId, level, Number(li.getAttribute('value')));
        const paragraphs = [...li.children].filter((c) => /^(P|H[1-6]|DIV)$/.test(c.nodeName));
        if (paragraphs.length && paragraphs.length === [...li.childNodes].filter((n) => n.nodeType === 1 && !/^(UL|OL)$/.test(n.nodeName) || (n.nodeType === 3 && n.data.trim())).length) {
          for (const [i, p] of paragraphs.entries()) {
            out += await this.paragraph(p, context, i === 0 ? { numId, level, pageBreakBefore: pageBreak } : {});
            pageBreak = false;
          }
        } else {
          // the text of the item, then its further paragraphs (without a number, at the indent)
          const own = li.cloneNode(true);
          const extra = [];
          for (const c of [...own.children]) {
            if (/^(UL|OL)$/.test(c.nodeName)) c.remove();
            else if (/^(P|H[1-6]|DIV)$/.test(c.nodeName) && c.previousSibling) {
              extra.push(c);
              c.remove();
            }
          }
          out += `<w:p>${this.paragraphProps(li, { numId, level, pageBreakBefore: pageBreak, styleId: 'ListParagraph' })}${await this.inline(own, {}, context, 0)}</w:p>`;
          for (const p of extra) {
            out += await this.paragraph(p, context, { indentOnly: this.listIndent(numId, level) });
          }
          pageBreak = false;
        }
        for (const nested of li.children) {
          if (nested.nodeName === 'UL' || nested.nodeName === 'OL') await walk(nested, Math.min(8, level + 1));
        }
      }
    };
    await walk(list, 0);
    return out;
  }

  // A numbering for a list (Word's numbering definition with nine levels). Lists that continue
  // the numbering of a list before them (data-continue) use its numbering.
  numbering(list) {
    const levels = definitionOf(list);
    const key = JSON.stringify(levels);
    this.listKeys = this.listKeys || new Map();   // definition -> {abstractId, numId}
    const known = this.listKeys.get(key);
    if (known && list.hasAttribute('data-continue')) return known.numId;
    let abstractId = known?.abstractId;
    if (!abstractId) {
      abstractId = this.abstracts.length + 1;
      let xml = `<w:abstractNum w:abstractNumId="${abstractId}"><w:multiLevelType w:val="hybridMultilevel"/>`;
      levels.forEach((l, level) => {
        const hanging = Math.round((l.indent - l.pos) * 20);
        const ind = hanging >= 0 ? `w:hanging="${hanging}"` : `w:firstLine="${-hanging}"`;
        let rPr = '';
        const font = l.format === 'bullet' && l.picture ? 'Symbol' : l.font;
        if (font) rPr += `<w:rFonts w:ascii="${esc(font)}" w:hAnsi="${esc(font)}" w:cs="${esc(font)}"${l.format === 'bullet' ? ' w:hint="default"' : ''}/>`;
        if (l.bold) rPr += '<w:b/>';
        if (l.italic) rPr += '<w:i/>';
        if (l.color) rPr += `<w:color w:val="${l.color.slice(1).toUpperCase()}"/>`;
        if (l.size) rPr += `<w:sz w:val="${Math.round(l.size * 2)}"/>`;
        const numFmt = CUSTOM_FORMATS[l.format]
          ? `<mc:AlternateContent><mc:Choice Requires="w14"><w:numFmt w:val="custom" w:format="${CUSTOM_FORMATS[l.format]}"/></mc:Choice>` +
            '<mc:Fallback><w:numFmt w:val="decimal"/></mc:Fallback></mc:AlternateContent>'
          : `<w:numFmt w:val="${DOCX_FORMATS[l.format] || 'decimal'}"/>`;
        const restart = level > 0 && l.restart !== level ? `<w:lvlRestart w:val="${l.restart}"/>` : '';
        const picture = l.format === 'bullet' && l.picture ? `<w:lvlPicBulletId w:val="${this.pictureBullet(l.picture)}"/>` : '';
        xml += `<w:lvl w:ilvl="${level}"><w:start w:val="${l.start}"/>${numFmt}${restart}` +
          `${l.legal ? '<w:isLgl/>' : ''}${l.follow !== 'tab' ? `<w:suff w:val="${l.follow}"/>` : ''}` +
          `<w:lvlText w:val="${esc(l.picture && l.format === 'bullet' ? '\uf0b7' : l.text)}"/>${picture}<w:lvlJc w:val="${l.align}"/>` +
          `<w:pPr><w:ind w:left="${Math.round(l.indent * 20)}" ${ind}/></w:pPr>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}</w:lvl>`;
      });
      xml += '</w:abstractNum>';
      this.abstracts.push(xml);
    }
    const numId = this.nums.length + 1;
    const start = list.getAttribute('start');
    const overrides = start !== null && !list.hasAttribute('data-continue') && Number(start) !== levels[0].start ? { 0: Number(start) } : null;
    this.nums.push({ numId, abstractId, overrides });
    this.listKeys.set(key, { abstractId, numId });
    this.numLevels = this.numLevels || new Map();
    this.numLevels.set(numId, levels);
    return numId;
  }

  // A picture bullet (w:numPicBullet with its image in numbering.xml.rels). Returns its id.
  pictureBullet(dataUrl) {
    this.picBullets = this.picBullets || [];
    const known = this.picBullets.find((b) => b.url === dataUrl);
    if (known) return known.id;
    const m = /^data:image\/(png|jpeg|gif);base64,(.*)$/.exec(dataUrl);
    const id = this.picBullets.length;
    const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
    const name = `media/bullet${id + 1}.${ext}`;
    this.media.push({ name: `word/${name}`, data: Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0)) });
    this.picBullets.push({ url: dataUrl, id, rid: `rId${id + 1}`, name });
    return id;
  }

  numberingXml() {
    const pics = (this.picBullets || []).map((b) => `<w:numPicBullet w:numPicBulletId="${b.id}"><w:pict>` +
      `<v:shape id="_x0000_i${1025 + b.id}" type="#_x0000_t75" style="width:9pt;height:9pt" o:bullet="t">` +
      `<v:imagedata r:id="${b.rid}" o:title=""/></v:shape></w:pict></w:numPicBullet>`).join('');
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:numbering ${NUMBERING_NS}>${pics}${this.abstracts.join('')}` +
      `${this.nums.map((n) => `<w:num w:numId="${n.numId}"><w:abstractNumId w:val="${n.abstractId}"/>${Object.entries(n.overrides || {})
        .map(([l, v]) => `<w:lvlOverride w:ilvl="${l}"><w:startOverride w:val="${v}"/></w:lvlOverride>`).join('')}</w:num>`).join('')}</w:numbering>`;
  }

  // A numbering of the same definition that starts "level" at "value" (an item with value).
  restartNumbering(numId, level, value) {
    const n = this.nums.find((x) => x.numId === numId);
    if (!n) return numId;
    const id = this.nums.length + 1;
    this.nums.push({ numId: id, abstractId: n.abstractId, overrides: { [level]: value } });
    this.numLevels.set(id, this.numLevels.get(numId));
    for (const [key, v] of this.listKeys) if (v.numId === numId) this.listKeys.set(key, { ...v, numId: id });
    return id;
  }

  // The indent of the text of a list level (twips), for paragraphs without a number.
  listIndent(numId, level) {
    const l = this.numLevels?.get(numId)?.[level];
    return l ? Math.round(l.indent * 20) : 720;
  }

  // ---- tables -------------------------------------------------------------

  async table(table, depth, context) {
    const grid = tableGrid(table);
    if (!grid.rows || !grid.columns) return '';
    const first = table.querySelector('td, th');
    const borderStyle = first ? getStyle(first, 'border-top-style') : 'solid';
    const borderWidth = first ? parseFloat(first.style.borderTopWidth) || 1 : 1;
    const hasBorder = borderStyle !== 'none' && !(first && /^none/.test(first.style.border || ''));
    const borderColor = (first && cssColorToHex(first.style.borderTopColor))?.slice(1) || '808080';
    const sz = Math.max(2, Math.round(borderWidth * 0.75 * 8));
    // column widths from the cells of one column each (or equal parts of the text width)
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
    let tblW = '<w:tblW w:w="0" w:type="auto"/>';
    if (table.style.width?.endsWith('%')) tblW = `<w:tblW w:w="${Math.round(parseFloat(table.style.width) * 50)}" w:type="pct"/>`;
    else if (table.style.width?.endsWith('px')) tblW = `<w:tblW w:w="${twips(parseFloat(table.style.width))}" w:type="dxa"/>`;
    const border = (side) => hasBorder ? `<w:${side} w:val="single" w:sz="${sz}" w:space="0" w:color="${borderColor}"/>` : `<w:${side} w:val="nil"/>`;
    let xml = `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/>${tblW}` +
      (table.style.marginLeft === 'auto' && table.style.marginRight === 'auto' ? '<w:jc w:val="center"/>' : '') +
      `<w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(border).join('')}</w:tblBorders>` +
      '<w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="60" w:type="dxa"/><w:right w:w="60" w:type="dxa"/></w:tblCellMar>' +
      '<w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="1" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr>';
    xml += `<w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${twips(w)}"/>`).join('')}</w:tblGrid>`;
    const starts = new Map(grid.cells.map((c) => [`${c.row}:${c.column}`, c.cell]));
    const headerRows = table.tHead ? table.tHead.rows.length : 0;
    const rows = [...table.rows].filter((r) => r.closest('table') === table);
    for (let r = 0; r < grid.rows; r++) {
      const tr = rows[r];
      let trPr = '';
      if (r < headerRows) trPr += '<w:tblHeader/>';
      const h = parseFloat(tr?.style.height);
      if (h) trPr += `<w:trHeight w:val="${twips(h)}" w:hRule="atLeast"/>`;
      xml += `<w:tr>${trPr ? `<w:trPr>${trPr}</w:trPr>` : ''}`;
      for (let c = 0; c < grid.columns;) {
        const cell = grid.taken[r]?.[c];
        if (!cell) {
          xml += `<w:tc><w:tcPr><w:tcW w:w="${twips(widths[c])}" w:type="dxa"/></w:tcPr><w:p/></w:tc>`;
          c++;
          continue;
        }
        const span = Math.max(1, cell.colSpan || 1);
        const width = widths.slice(c, c + span).reduce((a, b) => a + b, 0);
        let tcPr = `<w:tcW w:w="${twips(width)}" w:type="dxa"/>`;
        if (span > 1) tcPr += `<w:gridSpan w:val="${span}"/>`;
        const startsHere = starts.get(`${r}:${c}`) === cell;
        if ((cell.rowSpan || 1) > 1) tcPr += startsHere ? '<w:vMerge w:val="restart"/>' : '<w:vMerge/>';
        if (startsHere) {
          const sides = ['top', 'left', 'bottom', 'right'].map((side) => {
            const cap = side[0].toUpperCase() + side.slice(1);
            const style = cell.style[`border${cap}Style`];
            if (!style) return '';
            if (style === 'none' || style === 'hidden') return `<w:${side} w:val="nil"/>`;
            const width = parseFloat(cell.style[`border${cap}Width`]) || 1;
            const type = style === 'double' ? 'double' : style === 'dotted' ? 'dotted' : style === 'dashed' ? 'dashed' : 'single';
            const hex = (cssColorToHex(cell.style[`border${cap}Color`]) || '#000000').slice(1);
            return `<w:${side} w:val="${type}" w:sz="${Math.max(2, Math.round((type === 'double' ? width / 3 : width) * 6))}" w:space="0" w:color="${hex}"/>`;
          }).join('');
          if (sides) tcPr += `<w:tcBorders>${sides}</w:tcBorders>`;
          const bg = cssColorToHex(cell.style.backgroundColor);
          if (bg) tcPr += `<w:shd w:val="clear" w:color="auto" w:fill="${bg.slice(1)}"/>`;
          if (cell.style.verticalAlign === 'middle') tcPr += '<w:vAlign w:val="center"/>';
          else if (cell.style.verticalAlign === 'bottom') tcPr += '<w:vAlign w:val="bottom"/>';
        }
        let body = '';
        if (startsHere) {
          const holder = document.createElement('div');
          // text directly in the cell is one paragraph
          if ([...cell.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.data.trim() || (n.nodeType === 1 && !/^(P|H[1-6]|UL|OL|TABLE|DIV|PRE|BLOCKQUOTE)$/.test(n.nodeName)))) {
            const p = document.createElement('p');
            for (const n of cell.childNodes) p.append(n.cloneNode(true));
            holder.append(p);
          } else {
            for (const n of cell.childNodes) holder.append(n.cloneNode(true));
          }
          body = await this.blocks(holder, depth + 1, context);
        }
        // a cell ends with a paragraph
        if (!body.endsWith('</w:p>')) body += '<w:p/>';
        xml += `<w:tc><w:tcPr>${tcPr}</w:tcPr>${body}</w:tc>`;
        c += span;
      }
      xml += '</w:tr>';
    }
    return xml + '</w:tbl>';
  }

  contentWidthPx() {
    const [w] = pageSizeMm(this.doc.page);
    const m = this.doc.page.margins;
    return (w - m.left - m.right) * 96 / 25.4;
  }

  // ---- pictures -----------------------------------------------------------

  async picture(img) {
    const data = await imageToPngBase64(img.getAttribute('src'));
    if (!data) return '';
    const n = ++this.pictureCount;
    const name = `media/image${n}.png`;
    this.media.push({ name: `word/${name}`, data: Uint8Array.from(atob(data), (c) => c.charCodeAt(0)) });
    const id = this.rel(`${REL}/image`, name);
    let w = parseFloat(img.getAttribute('width')) || img.naturalWidth || 100;
    let h = parseFloat(img.getAttribute('height')) || img.naturalHeight || 100;
    if (!img.getAttribute('height') && img.naturalWidth) h = w * img.naturalHeight / img.naturalWidth;
    const max = this.contentWidthPx();
    if (w > max) {
      h = h * max / w;
      w = max;
    }
    const cx = Math.round(w * PX_EMU);
    const cy = Math.round(h * PX_EMU);
    const alt = esc(img.getAttribute('alt') || '');
    const graphic = `<wp:docPr id="${n}" name="Picture ${n}" descr="${alt}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>` +
      '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic>' +
      `<pic:nvPicPr><pic:cNvPr id="${n}" name="image${n}.png"/><pic:cNvPicPr/></pic:nvPicPr>` +
      `<pic:blipFill><a:blip r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
      `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
      '</pic:pic></a:graphicData></a:graphic>';
    const wrap = img.dataset.wrap;
    if (['left', 'right', 'behind', 'front'].includes(wrap)) {
      // A floating picture: at the left or right edge with the text around it, or behind or in
      // front of the text at its offset from the paragraph.
      const side = wrap === 'left' || wrap === 'right';
      const offset = (v) => Math.round((parseFloat(v) || 0) * PX_EMU);
      const horizontal = side ? `<wp:align>${wrap}</wp:align>` : `<wp:posOffset>${offset(img.dataset.offsetX)}</wp:posOffset>`;
      const vertical = `<wp:posOffset>${side ? 0 : offset(img.dataset.offsetY)}</wp:posOffset>`;
      return `<w:r><w:drawing><wp:anchor distT="0" distB="${side ? 57150 : 0}" distL="${wrap === 'right' ? 114300 : 0}" distR="${wrap === 'left' ? 114300 : 0}" ` +
        `simplePos="0" relativeHeight="${251658240 + n}" behindDoc="${wrap === 'behind' ? 1 : 0}" locked="0" layoutInCell="1" allowOverlap="1">` +
        `<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column">${horizontal}</wp:positionH>` +
        `<wp:positionV relativeFrom="paragraph">${vertical}</wp:positionV><wp:extent cx="${cx}" cy="${cy}"/>` +
        `<wp:effectExtent l="0" t="0" r="0" b="0"/>${side ? '<wp:wrapSquare wrapText="bothSides"/>' : '<wp:wrapNone/>'}` +
        `${graphic}</wp:anchor></w:drawing></w:r>`;
    }
    return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/>` +
      `${graphic}</wp:inline></w:drawing></w:r>`;
  }

  // ---- notes --------------------------------------------------------------

  noteReference(mark) {
    const kind = kindOf(mark);
    this.notes[kind].push(mark.dataset.note || '');
    const id = this.notes[kind].length;
    const element = kind === 'foot' ? 'footnoteReference' : 'endnoteReference';
    const style = kind === 'foot' ? 'FootnoteReference' : 'EndnoteReference';
    return `<w:r><w:rPr><w:rStyle w:val="${style}"/></w:rPr><w:${element} w:id="${id}"/></w:r>`;
  }

  async notesXml(kind) {
    const element = kind === 'foot' ? 'footnote' : 'endnote';
    const textStyle = kind === 'foot' ? 'FootnoteText' : 'EndnoteText';
    const refStyle = kind === 'foot' ? 'FootnoteReference' : 'EndnoteReference';
    const ref = kind === 'foot' ? 'footnoteRef' : 'endnoteRef';
    let xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:${element}s ${NS}>` +
      `<w:${element} w:type="separator" w:id="-1"><w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:separator/></w:r></w:p></w:${element}>` +
      `<w:${element} w:type="continuationSeparator" w:id="0"><w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:continuationSeparator/></w:r></w:p></w:${element}>`;
    for (const [i, html] of this.notes[kind].entries()) {
      const holder = document.createElement('div');
      holder.append(sanitizeFragment(html || '<p></p>'));
      if (!holder.firstElementChild) holder.append(document.createElement('p'));
      let body = await this.blocks(holder, 1, { inNote: true });
      // the number of the note at the start of its first paragraph, and the paragraph style
      const mark = `<w:r><w:rPr><w:rStyle w:val="${refStyle}"/></w:rPr><w:${ref}/></w:r><w:r><w:t xml:space="preserve"> </w:t></w:r>`;
      body = body.replace(/<w:p>(?!<w:pPr><w:pStyle)(<w:pPr>)?/, (m, pPr) => (pPr ? `<w:p><w:pPr><w:pStyle w:val="${textStyle}"/>` : `<w:p><w:pPr><w:pStyle w:val="${textStyle}"/></w:pPr>`));
      body = body.replace(/(<w:p><w:pPr>.*?<\/w:pPr>)/, `$1${mark}`);
      body = body.replace(/<w:p>(?!<w:pPr>)/g, `<w:p><w:pPr><w:pStyle w:val="${textStyle}"/></w:pPr>`);
      xml += `<w:${element} w:id="${i + 1}">${body}</w:${element}>`;
    }
    return xml + `</w:${element}s>`;
  }

  // ---- headers and footers ------------------------------------------------

  async headerFooter(part, kind, html) {
    const holder = document.createElement('div');
    holder.append(sanitizeFragment(html));
    let body = await this.blocks(holder, 1, { inNote: true });
    if (!body) body = '<w:p/>';
    // Word's "Header" and "Footer" styles for paragraphs without a style of their own
    const hfStyle = part === 'header' ? 'Header' : 'Footer';
    body = body.replace(/<w:p\/>/g, '<w:p></w:p>').replace(/<w:p>(?!<w:pPr><w:pStyle)(<w:pPr>)?/g,
      (m, pPr) => (pPr ? `<w:p><w:pPr><w:pStyle w:val="${hfStyle}"/>` : `<w:p><w:pPr><w:pStyle w:val="${hfStyle}"/></w:pPr>`));
    // {PAGE} and {PAGES} become fields
    const field = (instr) => '</w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
      `<w:r><w:instrText xml:space="preserve"> ${instr} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>` +
      '<w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r><w:r><w:t xml:space="preserve">';
    body = body.replace(/\{PAGE\}/g, field('PAGE')).replace(/\{PAGES\}/g, field('NUMPAGES'));
    const n = this.parts.length + 1;
    const name = `${part}${n}.xml`;
    const root = part === 'header' ? 'hdr' : 'ftr';
    this.parts.push({ name, part, xml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:${root} ${NS}>${body}</w:${root}>` });
    const id = this.rel(`${REL}/${part}`, name);
    const type = kind === 'primary' ? 'default' : kind;
    return `<w:${part}Reference w:type="${type}" r:id="${id}"/>`;
  }

  // ---- the parts ----------------------------------------------------------

  async write() {
    const doc = this.doc;
    const holder = document.createElement('div');
    holder.append(sanitizeFragment(doc.html));
    this.prepareComments(holder);
    // Sections with columns: Word stores a section's properties at its end (a paragraph with
    // <w:sectPr>; the last section in the body). Written below, when the headers are known.
    const groups = sectionGroups(holder);
    let body = '';
    for (let i = 0; i < groups.length; i++) {
      const part = document.createElement('div');
      part.append(...groups[i].nodes);
      body += await this.blocks(part, 0, {});
      if (i < groups.length - 1) body += `<w:p><w:pPr>\u0000SECT${i}\u0000</w:pPr></w:p>`;
    }
    const commentParts = this.commentsXml();
    if (commentParts) {
      this.rel(`${REL}/comments`, 'comments.xml');
      this.rel('http://schemas.microsoft.com/office/2011/relationships/commentsExtended', 'commentsExtended.xml');
      this.parts.push({ name: 'comments.xml', part: 'comments', xml: commentParts.comments });
      this.parts.push({ name: 'commentsExtended.xml', part: 'commentsExtended', xml: commentParts.extended });
    }
    if (!body) body = '<w:p/>';

    // section: headers, footers, page
    let refs = '';
    const hf = doc.hf;
    for (const part of ['header', 'footer']) {
      for (const kind of ['primary', 'first', 'even']) {
        const html = hf[part][kind];
        if (!html) continue;
        if (kind === 'first' && !hf.differentFirstPage) continue;
        if (kind === 'even' && !hf.differentOddEven) continue;
        refs += await this.headerFooter(part, kind, html);
      }
    }
    const [wMm, hMm] = pageSizeMm(doc.page);
    const m = doc.page.margins;
    const formats = doc.noteFormats || defaultNoteFormats();
    const textWidth = (wMm - m.left - m.right) * MM_TWIPS;
    const sect = (def) => `<w:sectPr>${refs}` +
      `<w:footnotePr><w:numFmt w:val="${NOTE_FORMATS[formats.foot] || 'decimal'}"/></w:footnotePr>` +
      `<w:endnotePr><w:numFmt w:val="${NOTE_FORMATS[formats.end] || 'upperRoman'}"/></w:endnotePr>` +
      `<w:pgSz w:w="${Math.round(wMm * MM_TWIPS)}" w:h="${Math.round(hMm * MM_TWIPS)}"${doc.page.orientation === 'landscape' ? ' w:orient="landscape"' : ''}/>` +
      `<w:pgMar w:top="${Math.round(m.top * MM_TWIPS)}" w:right="${Math.round(m.right * MM_TWIPS)}" w:bottom="${Math.round(m.bottom * MM_TWIPS)}" ` +
      `w:left="${Math.round(m.left * MM_TWIPS)}" w:header="708" w:footer="708" w:gutter="0"/>` +
      `<w:pgNumType w:fmt="${PAGE_FORMATS[hf.numberFormat] || 'decimal'}"${hf.firstNumber !== 1 ? ` w:start="${hf.firstNumber}"` : ''}/>` +
      `${docxCols(def, textWidth)}${hf.differentFirstPage ? '<w:titlePg/>' : ''}</w:sectPr>`;
    body = body.replace(/\u0000SECT(\d+)\u0000/g, (_, i) => sect(groups[Number(i)].def));
    const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document ${NS}><w:body>${body}${sect(groups[groups.length - 1].def)}</w:body></w:document>`;

    const footnotes = await this.notesXml('foot');
    const endnotes = await this.notesXml('end');
    const fixed = [
      [`${REL}/styles`, 'styles.xml'], [`${REL}/settings`, 'settings.xml'], [`${REL}/numbering`, 'numbering.xml'],
      [`${REL}/footnotes`, 'footnotes.xml'], [`${REL}/endnotes`, 'endnotes.xml'], [`${REL}/fontTable`, 'fontTable.xml'],
    ];
    const rels = fixed.map(([type, target], i) => `<Relationship Id="rId${i + 1}" Type="${type}" Target="${target}"/>`).join('') +
      this.rels.map((r) => `<Relationship Id="${r.id}" Type="${r.type}" Target="${esc(r.target)}"${r.external ? ' TargetMode="External"' : ''}/>`).join('');

    const zip = new ZipWriter();
    zip.add('[Content_Types].xml', contentTypes(this.parts));
    zip.add('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      `<Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/>` +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
      `<Relationship Id="rId3" Type="${REL}/extended-properties" Target="docProps/app.xml"/></Relationships>`);
    zip.add('docProps/core.xml', coreXml(doc));
    zip.add('docProps/app.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>WordSpace</Application></Properties>');
    zip.add('word/document.xml', documentXml);
    zip.add('word/_rels/document.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`);
    zip.add('word/styles.xml', stylesXml(doc.styles));
    zip.add('word/settings.xml', settingsXml(hf, formats));
    zip.add('word/numbering.xml', this.numberingXml());
    if (this.picBullets?.length) {
      zip.add('word/_rels/numbering.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        this.picBullets.map((b) => `<Relationship Id="${b.rid}" Type="${REL}/image" Target="${b.name}"/>`).join('') + '</Relationships>');
    }
    zip.add('word/footnotes.xml', footnotes);
    zip.add('word/endnotes.xml', endnotes);
    zip.add('word/fontTable.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:fonts ${NS}/>`);
    for (const p of this.parts) zip.add(`word/${p.name}`, p.xml);
    for (const m2 of this.media) zip.add(m2.name, m2.data, false);
    return zip.finish();
  }
}

// ---------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------

function getStyle(element, property) {
  return element.style.getPropertyValue(property);
}

// The character format of an element on top of the inherited one.
export function mergeFormat(format, element) {
  const f = { ...format };
  const tag = element.nodeName;
  if (tag === 'B' || tag === 'STRONG') f.bold = true;
  if (tag === 'I' || tag === 'EM') f.italic = true;
  if (tag === 'U') f.underline = 'single';
  if (tag === 'S') f.strike = true;
  if (tag === 'SUB') f.vertAlign = 'subscript';
  if (tag === 'SUP') f.vertAlign = 'superscript';
  if (tag === 'CODE') f.font = 'Consolas';
  if (tag === 'SPAN' && element.dataset.style) f.charStyle = element.dataset.style;
  const s = element.style;
  if (!s) return f;
  if (s.fontWeight) f.bold = s.fontWeight === 'bold' || parseInt(s.fontWeight, 10) >= 600;
  if (s.fontStyle) f.italic = s.fontStyle === 'italic' || s.fontStyle === 'oblique';
  const line = s.textDecorationLine || s.textDecoration;
  if (line) {
    if (line.includes('none')) {
      f.underline = null;
      f.strike = false;
    }
    if (line.includes('underline')) {
      const st = s.textDecorationStyle;
      f.underline = st === 'double' ? 'double' : st === 'dotted' ? 'dotted' : st === 'dashed' ? 'dash' : st === 'wavy' ? 'wave' : 'single';
    }
    if (line.includes('line-through')) f.strike = true;
  }
  if (s.verticalAlign === 'super') f.vertAlign = 'superscript';
  else if (s.verticalAlign === 'sub') f.vertAlign = 'subscript';
  const size = s.fontSize && s.fontSize !== 'smaller' ? points(s.fontSize) : null;
  if (size) f.size = size;
  if (s.fontFamily) f.font = s.fontFamily.split(',')[0].replace(/["']/g, '').trim();
  const color = cssColorToHex(s.color);
  if (color) f.color = color;
  const bg = s.backgroundColor;
  if (bg && bg !== 'transparent') {
    const hex = cssColorToHex(bg);
    if (hex) f.background = hex;
  } else if (bg === 'transparent') {
    f.background = null;
  }
  if (s.letterSpacing) f.spacing = points(s.letterSpacing);
  if (s.textTransform === 'uppercase') f.caps = true;
  if (s.fontVariant === 'small-caps' || s.fontVariantCaps === 'small-caps') f.smallCaps = true;
  if (s.fontFeatureSettings) f.features = cssToFeatures(s.fontFeatureSettings);
  return f;
}

// OpenType features as Word 2010 settings (ligatures, number forms and spacing, stylistic set).
function featureProps(map) {
  if (!map || !map.size) return '';
  let p = '';
  const lig = ligatureChoice(map);
  const word = { none: 'none', standard: 'standard', contextual: 'standardContextual', all: 'all' }[lig];
  if (word) p += `<w14:ligatures w14:val="${word}"/>`;
  if (map.get('onum') === 1) p += '<w14:numForm w14:val="oldStyle"/>';
  else if (map.get('lnum') === 1) p += '<w14:numForm w14:val="lining"/>';
  if (map.get('tnum') === 1) p += '<w14:numSpacing w14:val="tabular"/>';
  else if (map.get('pnum') === 1) p += '<w14:numSpacing w14:val="proportional"/>';
  const sets = [...map].filter(([k, v]) => /^ss\d\d$/.test(k) && v === 1).map(([k]) => Number(k.slice(2))).filter((n) => n >= 1 && n <= 20);
  if (sets.length) p += `<w14:stylisticSets>${sets.map((n) => `<w14:styleSet w14:id="${n}"/>`).join('')}</w14:stylisticSets>`;
  if (map.get('calt') === 1) p += '<w14:cntxtAlts/>';
  return p;
}

function runProps(f) {
  let p = '';
  if (f.charStyle) p += `<w:rStyle w:val="${esc(wordStyleId(f.charStyle))}"/>`;
  else if (f.link) p += '<w:rStyle w:val="Hyperlink"/>';
  if (f.font) {
    const font = esc(f.font);
    p += `<w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:cs="${font}"/>`;
  }
  if (f.bold !== undefined) p += f.bold ? '<w:b/><w:bCs/>' : '<w:b w:val="0"/><w:bCs w:val="0"/>';
  if (f.italic !== undefined) p += f.italic ? '<w:i/><w:iCs/>' : '<w:i w:val="0"/><w:iCs w:val="0"/>';
  if (f.caps) p += '<w:caps/>';
  if (f.smallCaps) p += '<w:smallCaps/>';
  if (f.strike) p += '<w:strike/>';
  if (f.color) p += `<w:color w:val="${f.color.slice(1)}"/>`;
  if (f.spacing) p += `<w:spacing w:val="${Math.round(f.spacing * 20)}"/>`;
  if (f.size) p += `<w:sz w:val="${Math.round(f.size * 2)}"/><w:szCs w:val="${Math.round(f.size * 2)}"/>`;
  if (f.underline) p += `<w:u w:val="${f.underline}"/>`;
  if (f.background) p += `<w:shd w:val="clear" w:color="auto" w:fill="${f.background.slice(1)}"/>`;
  if (f.vertAlign) p += `<w:vertAlign w:val="${f.vertAlign}"/>`;
  p += featureProps(f.features);
  return p ? `<w:rPr>${p}</w:rPr>` : '';
}

// Text as runs: tabs and special characters become their own elements.
function textRuns(text, format) {
  if (!text) return '';
  const props = runProps(format);
  let inner = '';
  for (const part of text.split(/(\t|\u00ad|\u2011)/)) {
    if (!part) continue;
    if (part === '\t') inner += '<w:tab/>';
    else if (part === '\u00ad') inner += '<w:softHyphen/>';
    else if (part === '\u2011') inner += '<w:noBreakHyphen/>';
    else inner += `<w:t xml:space="preserve">${esc(part.replace(/\n/g, ' '))}</w:t>`;
  }
  return `<w:r>${props}${inner}</w:r>`;
}

// ---------------------------------------------------------------------------
// Fixed parts
// ---------------------------------------------------------------------------

// Word style ids of WordSpace's own styles; styles read from Word ("w-<id>") keep their id.
function styleIdFor(id) {
  const clean = id.replace(/[^A-Za-z0-9_-]/g, '');
  return id.startsWith('w-') && clean.length > 2 ? clean.slice(2) : `WS${clean}`;
}

// The w:styleId of one of our styles (Word's own ids for the built-in styles).
function wordStyleId(id) {
  return WORD_STYLE_IDS[id] || styleIdFor(id);
}

function styleXml(s) {
  const wordId = wordStyleId(s.id);
  const name = isBuiltIn(s.id) ? WORD_STYLE_NAMES[s.id] : s.name || s.id;
  const character = s.type === 'character';
  let rPr = '';
  if (s.family) rPr += `<w:rFonts w:ascii="${esc(s.family)}" w:hAnsi="${esc(s.family)}" w:cs="${esc(s.family)}"/>`;
  if (s.bold) rPr += '<w:b/><w:bCs/>';
  if (s.italic) rPr += '<w:i/><w:iCs/>';
  if (s.allCaps) rPr += '<w:caps/>';
  if (s.smallCaps) rPr += '<w:smallCaps/>';
  if (s.color) rPr += `<w:color w:val="${s.color.replace('#', '')}"/>`;
  if (s.spacing) rPr += `<w:spacing w:val="${Math.round(s.spacing * 20)}"/>`;
  if (s.size || !character) rPr += `<w:sz w:val="${Math.round((s.size || 11) * 2)}"/><w:szCs w:val="${Math.round((s.size || 11) * 2)}"/>`;
  if (s.underline) rPr += '<w:u w:val="single"/>';
  if (s.shading && character) rPr += `<w:shd w:val="clear" w:color="auto" w:fill="${s.shading.slice(1)}"/>`;
  if (s.vertAlign) rPr += `<w:vertAlign w:val="${s.vertAlign === 'sub' ? 'subscript' : 'superscript'}"/>`;
  const quick = s.quick ? '<w:qFormat/>' : '';
  if (character) {
    return `<w:style w:type="character" w:styleId="${esc(wordId)}"><w:name w:val="${esc(name)}"/><w:basedOn w:val="DefaultParagraphFont"/>` +
      `${quick}${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}</w:style>`;
  }
  let pPr = '';
  if (s.border) {
    const line = (side) => `<w:${side} w:val="single" w:sz="4" w:space="${side === 'top' || side === 'bottom' ? 10 : 4}" w:color="${(s.borderColor || '#000000').slice(1)}"/>`;
    const sides = { bottom: ['bottom'], 'top-bottom': ['top', 'bottom'], box: ['top', 'left', 'bottom', 'right'] }[s.border] || [];
    pPr += `<w:pBdr>${sides.map(line).join('')}</w:pBdr>`;
  }
  if (s.shading) pPr += `<w:shd w:val="clear" w:color="auto" w:fill="${s.shading.slice(1)}"/>`;
  pPr += `<w:spacing w:before="${Math.round((s.before || 0) * 20)}" w:after="${Math.round((s.after || 0) * 20)}" w:line="${Math.round((s.lineHeight || 100) * 2.4)}" w:lineRule="auto"/>`;
  if (s.indent || s.firstLine || s.right) {
    pPr += `<w:ind w:left="${Math.round((s.indent || 0) * 20)}"${s.right ? ` w:right="${Math.round(s.right * 20)}"` : ''}` +
      `${s.firstLine ? (s.firstLine < 0 ? ` w:hanging="${Math.round(-s.firstLine * 20)}"` : ` w:firstLine="${Math.round(s.firstLine * 20)}"`) : ''}/>`;
  }
  if (s.contextual) pPr += '<w:contextualSpacing/>';
  if (s.align && s.align !== 'left') pPr += `<w:jc w:val="${s.align === 'justify' ? 'both' : s.align}"/>`;
  if (s.headingLevel) pPr += `<w:outlineLvl w:val="${s.headingLevel - 1}"/>`;
  const next = s.next && s.next !== s.id ? `<w:next w:val="${esc(wordStyleId(s.next))}"/>` : '';
  const basedOn = wordId === 'Normal' ? '' : '<w:basedOn w:val="Normal"/>';
  const priority = s.headingLevel ? '<w:uiPriority w:val="9"/>' : '';
  return `<w:style w:type="paragraph"${wordId === 'Normal' ? ' w:default="1"' : ''} w:styleId="${esc(wordId)}"><w:name w:val="${esc(name)}"/>${basedOn}${next}${priority}` +
    `${quick}<w:pPr>${pPr}</w:pPr><w:rPr>${rPr}</w:rPr></w:style>`;
}

function stylesXml(styles) {
  const normal = styles.get('normal');
  const font = esc(normal.family || 'Calibri');
  let xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:styles ${NS}>` +
    `<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${font}" w:eastAsia="${font}" w:hAnsi="${font}" w:cs="${font}"/>` +
    `<w:sz w:val="${Math.round(normal.size * 2)}"/><w:szCs w:val="${Math.round(normal.size * 2)}"/><w:lang w:val="de-DE"/></w:rPr></w:rPrDefault>` +
    '<w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>';
  for (const s of styles.styles) xml += styleXml(s);
  xml += '<w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/></w:style>' +
    '<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>' +
    '<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:basedOn w:val="TableNormal"/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:style>';
  return xml + '</w:styles>';
}

function settingsXml(hf, formats) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:settings ${NS}>` +
    `${hf.differentOddEven ? '<w:evenAndOddHeaders/>' : ''}<w:defaultTabStop w:val="708"/>` +
    `<w:footnotePr><w:numFmt w:val="${NOTE_FORMATS[formats.foot] || 'decimal'}"/><w:footnote w:id="-1"/><w:footnote w:id="0"/></w:footnotePr>` +
    `<w:endnotePr><w:numFmt w:val="${NOTE_FORMATS[formats.end] || 'upperRoman'}"/><w:endnote w:id="-1"/><w:endnote w:id="0"/></w:endnotePr>` +
    '<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>';
}

function contentTypes(parts) {
  const main = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>' +
    '<Default Extension="jpg" ContentType="image/jpeg"/><Default Extension="gif" ContentType="image/gif"/>' +
    `<Override PartName="/word/document.xml" ContentType="${main}.document.main+xml"/>` +
    `<Override PartName="/word/styles.xml" ContentType="${main}.styles+xml"/>` +
    `<Override PartName="/word/settings.xml" ContentType="${main}.settings+xml"/>` +
    `<Override PartName="/word/numbering.xml" ContentType="${main}.numbering+xml"/>` +
    `<Override PartName="/word/footnotes.xml" ContentType="${main}.footnotes+xml"/>` +
    `<Override PartName="/word/endnotes.xml" ContentType="${main}.endnotes+xml"/>` +
    `<Override PartName="/word/fontTable.xml" ContentType="${main}.fontTable+xml"/>` +
    parts.map((p) => `<Override PartName="/word/${p.name}" ContentType="${main}.${p.part}+xml"/>`).join('') +
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
    '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>';
}

function coreXml(doc) {
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" ' +
    'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
    `${doc.title ? `<dc:title>${esc(doc.title)}</dc:title>` : ''}${doc.author ? `<dc:creator>${esc(doc.author)}</dc:creator>` : ''}` +
    `<dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified></cp:coreProperties>`;
}

// doc: {html, page, hf, styles, noteFormats, title, author}. Returns the bytes of the file.
export async function writeDocx(doc) {
  return new DocxWriter(doc).write();
}
