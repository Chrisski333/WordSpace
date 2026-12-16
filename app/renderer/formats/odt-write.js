// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// Writing OpenDocument texts (.odt). The document (WordSpace's HTML) is walked block by block:
// paragraphs and headings with their styles, lists with list styles, tables with merged cells,
// pictures (as PNG in Pictures/), links, footnotes and endnotes. Direct formatting becomes
// automatic styles (P1, T1, ...); the paragraph styles become named styles in styles.xml. The
// master page carries the page layout and the headers and footers (page numbers as fields).

import { isSection, odtSectionProps, parseColumns } from '../columns.js';
import { ZipWriter } from './zip.js';
import { imageToPngBase64, tableGrid, cssColorToHex } from './txtp.js';
import { mergeFormat, points } from './docx-write.js';
import { pageSizeMm } from '../pages.js';
import { sanitizeFragment } from '../sanitize.js';
import { definitionOf } from '../lists.js';
import { defaultNoteFormats, kindOf } from '../notes.js';
import { WORD_STYLE_NAMES, isBuiltIn } from '../styles.js';

const NS = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" ' +
  'xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" ' +
  'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" ' +
  'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" ' +
  'xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" ' +
  'xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" ' +
  'xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:dc="http://purl.org/dc/elements/1.1/" ' +
  'xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0" ' +
  'xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" ' +
  'xmlns:loext="urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0" ' +
  // WordSpace's own attributes for what ODF cannot say (other programs ignore them)
  'xmlns:ws="urn:padoffice:wordspace:1.0" office:version="1.3"';
const MAX_DEPTH = 20;
const PX_PT = 0.75;
// style:num-format of the list formats (the names LibreOffice uses for the extra formats)
const LIST_FORMATS = {
  decimal: '1', 'decimal-leading-zero': '01, 02, 03, ...', 'decimal-zero3': '001, 002, 003, ...', 'decimal-zero4': '0001, 0002, 0003, ...',
  'lower-alpha': 'a', 'lower-latin': 'a', 'upper-alpha': 'A', 'upper-latin': 'A', 'lower-roman': 'i', 'upper-roman': 'I',
  ordinal: '1st', 'cardinal-text': 'One', 'ordinal-text': 'First', 'decimal-enclosed-circle': '①, ②, ③, ...', chicago: '*, †, ‡, §, **, ††, ...',
};
const NOTE_FORMATS = { arabic: '1', roman: 'I', lower: 'a', upper: 'A', symbols: '1' };
const PAGE_FORMATS = { arabic: '1', roman: 'I', lowerRoman: 'i', lower: 'a', upper: 'A' };
const HEADER_GAP_MM = 2.5;
const HEADER_HEIGHT_MM = 5;

function esc(text) {
  return String(text).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function pt(v) {
  return `${Math.round(v * 100) / 100}pt`;
}

function mm(v) {
  return `${Math.round(v * 100) / 100}mm`;
}

// Text with ODF's white space rules: spaces after the first and leading spaces become <text:s/>.
// "state.space" is true at the start of a paragraph and after a space.
function odfText(text, fields, state = { space: false }) {
  let out = '';
  const parts = fields ? text.split(/(\{PAGE\}|\{PAGES\})/) : [text];
  for (const part of parts) {
    if (part === '{PAGE}') {
      out += '<text:page-number text:select-page="current">1</text:page-number>';
      continue;
    }
    if (part === '{PAGES}') {
      out += '<text:page-count>1</text:page-count>';
      continue;
    }
    if (!part) continue;
    let t = esc(part)
      .replace(/\t/g, '<text:tab/>')
      .replace(/\n/g, ' ')
      .replace(/ {2,}/g, (m) => ` <text:s text:c="${m.length - 1}"/>`);
    if (state.space) t = t.replace(/^ /, '<text:s/>');
    out += t;
    state.space = /[ \t\n]$/.test(part);
  }
  return out;
}

// The paragraph properties of a block element (only what it sets itself).
function blockProps(block) {
  const s = block.style;
  const p = {};
  if (s.textAlign) p.align = s.textAlign === 'right' || s.textAlign === 'end' ? 'end' : s.textAlign === 'center' ? 'center' : s.textAlign === 'justify' ? 'justify' : 'start';
  const before = points(s.marginTop);
  const after = points(s.marginBottom);
  if (before !== null) p.before = before;
  if (after !== null) p.after = after;
  if (s.lineHeight) {
    if (/^[\d.]+$/.test(s.lineHeight)) p.lineHeight = Math.round(parseFloat(s.lineHeight) / 1.2 * 100);
    else {
      const v = points(s.lineHeight);
      if (v) p.lineExact = v;
    }
  }
  const left = points(s.marginLeft);
  const right = points(s.marginRight);
  const first = points(s.textIndent);
  if (left) p.indent = left;
  if (right) p.indentRight = right;
  if (first) p.firstLine = first;
  const bg = cssColorToHex(s.backgroundColor);
  if (bg) p.background = bg;
  if (s.breakBefore === 'page') p.pageBreak = true;
  return p;
}

function paraPropsXml(p) {
  let a = '';
  if (p.align) a += ` fo:text-align="${p.align}"`;
  if (p.before !== undefined) a += ` fo:margin-top="${pt(p.before)}"`;
  if (p.after !== undefined) a += ` fo:margin-bottom="${pt(p.after)}"`;
  if (p.lineHeight) a += ` fo:line-height="${p.lineHeight}%"`;
  else if (p.lineExact) a += ` fo:line-height="${pt(p.lineExact)}"`;
  if (p.indent !== undefined) a += ` fo:margin-left="${pt(p.indent)}"`;
  if (p.indentRight !== undefined) a += ` fo:margin-right="${pt(p.indentRight)}"`;
  if (p.firstLine !== undefined) a += ` fo:text-indent="${pt(p.firstLine)}"`;
  if (p.background) a += ` fo:background-color="${p.background}"`;
  if (p.border) {
    const line = `0.5pt solid ${p.borderColor || '#000000'}`;
    const sides = { bottom: ['bottom'], 'top-bottom': ['top', 'bottom'], box: ['top', 'right', 'bottom', 'left'] }[p.border] || [];
    for (const side of sides) a += ` fo:border-${side}="${line}" fo:padding-${side}="${side === 'top' || side === 'bottom' ? 10 : 4}pt"`;
  }
  if (p.contextual) a += ' style:contextual-spacing="true"';
  if (p.pageBreak) a += ' fo:break-before="page"';
  if (p.pageNumber) a += ` style:page-number="${p.pageNumber}"`;
  return a ? `<style:paragraph-properties${a}/>` : '';
}

function textPropsXml(f, fonts) {
  let a = '';
  if (f.font) {
    fonts.add(f.font);
    a += ` style:font-name="${esc(f.font)}"`;
  }
  if (f.size) a += ` fo:font-size="${pt(f.size)}" style:font-size-asian="${pt(f.size)}" style:font-size-complex="${pt(f.size)}"`;
  if (f.bold !== undefined) {
    const w = f.bold ? 'bold' : 'normal';
    a += ` fo:font-weight="${w}" style:font-weight-asian="${w}" style:font-weight-complex="${w}"`;
  }
  if (f.italic !== undefined) {
    const s = f.italic ? 'italic' : 'normal';
    a += ` fo:font-style="${s}" style:font-style-asian="${s}" style:font-style-complex="${s}"`;
  }
  if (f.underline) {
    const style = { double: 'solid', dotted: 'dotted', dash: 'dash', wave: 'wave' }[f.underline] || 'solid';
    a += ` style:text-underline-style="${style}" style:text-underline-width="auto" style:text-underline-color="font-color"`;
    if (f.underline === 'double') a += ' style:text-underline-type="double"';
  } else if (f.underline === null) {
    a += ' style:text-underline-style="none"';
  }
  if (f.strike) a += ' style:text-line-through-style="solid" style:text-line-through-type="single"';
  if (f.color) a += ` fo:color="${f.color}"`;
  if (f.background) a += ` fo:background-color="${f.background}"`;
  if (f.vertAlign === 'superscript') a += ' style:text-position="super 58%"';
  else if (f.vertAlign === 'subscript') a += ' style:text-position="sub 58%"';
  if (f.smallCaps) a += ' fo:font-variant="small-caps"';
  if (f.caps) a += ' fo:text-transform="uppercase"';
  if (f.spacing) a += ` fo:letter-spacing="${pt(f.spacing)}"`;
  return a ? `<style:text-properties${a}/>` : '';
}

// The names of the built-in styles in LibreOffice
const ODF_NAMES = {
  title: 'Title', subtitle: 'Subtitle', quote: 'Quotations', caption: 'Caption', footnoteText: 'Footnote', endnoteText: 'Endnote',
  header: 'Header', footer: 'Footer', hyperlink: 'Internet_20_link', footnoteReference: 'Footnote_20_anchor',
  endnoteReference: 'Endnote_20_anchor', strong: 'Strong_20_Emphasis', emphasis: 'Emphasis', listParagraph: 'List_20_Paragraph',
};
const ODF_DISPLAY = { quote: 'Quotations', footnoteText: 'Footnote', endnoteText: 'Endnote', header: 'Header', footer: 'Footer',
  hyperlink: 'Internet link', footnoteReference: 'Footnote anchor', endnoteReference: 'Endnote anchor', strong: 'Strong Emphasis' };

// Named style names (ODF writes spaces as "_20_").
export function styleName(id) {
  if (id === 'normal') return 'Standard';
  if (ODF_NAMES[id]) return ODF_NAMES[id];
  if (isBuiltIn(id)) return WORD_STYLE_NAMES[id].replace(/ /g, '_20_');
  if (/^heading[1-6]$/.test(id)) return `Heading_20_${id.slice(7)}`;
  const clean = id.replace(/[^A-Za-z0-9_-]/g, '');
  return (id.startsWith('o-') || id.startsWith('w-')) && clean.length > 2 ? clean.slice(2) : `WS_${clean}`;
}

// ---------------------------------------------------------------------------
// The writer
// ---------------------------------------------------------------------------

class OdtWriter {
  constructor(doc) {
    this.doc = doc;
    this.fonts = new Set();
    this.media = [];
    this.pictureCount = 0;
    this.tableCount = 0;
    this.noteCount = 0;
    this.scopes = {
      content: { autos: new Map(), xml: [], prefix: '' },
      styles: { autos: new Map(), xml: [], prefix: 'M' },
    };
    this.scope = this.scopes.styles;
    this.firstParagraph = false;
    this.comments = new Map();      // id -> comment with .replies
    this.commentLast = new Map();   // id -> last marked element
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

  annotation(c, name, parentName) {
    const paragraphs = String(c.text || '').split('\n').map((line) => `<text:p>${odfText(line, false, { space: true })}</text:p>`).join('');
    return `<office:annotation${name ? ` office:name="${name}"` : ''}${parentName ? ` loext:parent-name="${parentName}"` : ''}` +
      `${c.done ? ' loext:resolved="true"' : ''}><dc:creator>${esc(c.author || '')}</dc:creator>` +
      `${c.date ? `<dc:date>${esc(c.date.replace(/Z$/, ''))}</dc:date>` : ''}${paragraphs}</office:annotation>`;
  }

  // An automatic style: the same properties give the same name.
  auto(family, prefix, inner, attrs = '') {
    const key = `${family}|${attrs}|${inner}`;
    const scope = this.scope;
    if (scope.autos.has(key)) return scope.autos.get(key);
    const name = `${scope.prefix}${prefix}${scope.autos.size + 1}`;
    scope.autos.set(key, name);
    scope.xml.push(`<style:style style:name="${name}" style:family="${family}"${attrs}>${inner}</style:style>`);
    return name;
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
      if (isSection(node) && depth === 0 && !context.inNote) {
        // A section with text columns.
        const def = parseColumns(node.dataset.columns);
        const style = this.auto('section', 'Sect', odtSectionProps(def));
        this.sectionCount = (this.sectionCount || 0) + 1;
        out += `<text:section text:style-name="${style}" text:name="Section${this.sectionCount}">` +
          `${await this.blocks(node, 0, context)}</text:section>`;
      } else if (tag === 'UL' || tag === 'OL') {
        out += await this.list(node, depth, context, pendingBreak);
      } else if (tag === 'TABLE') {
        out += await this.table(node, depth, context, pendingBreak);
      } else if (/^(P|H[1-6]|PRE|BLOCKQUOTE|DIV)$/.test(tag)) {
        out += await this.paragraph(node, context, { pageBreak: pendingBreak, inCell: context.inCell });
      } else {
        continue;
      }
      pendingBreak = false;
    }
    if (pendingBreak) out += `<text:p text:style-name="${this.auto('paragraph', 'P', '<style:paragraph-properties fo:break-before="page"/>', ' style:parent-style-name="Standard"')}"/>`;
    return out;
  }

  paragraphStyle(block, extra = {}) {
    let id = 'normal';
    if (/^H[1-6]$/.test(block.nodeName)) id = `heading${block.nodeName[1]}`;
    else if (block.dataset.style && (this.doc.styles.get(block.dataset.style))) id = block.dataset.style;
    if (extra.styleId) id = extra.styleId;
    const named = extra.namedStyle || styleName(id);
    const props = { ...blockProps(block), ...(extra.pageBreak ? { pageBreak: true } : {}) };
    if (extra.inList) {
      delete props.indent;
      delete props.firstLine;
    }
    // list items and table cells have no spacing of their own in WordSpace
    if ((extra.inList || extra.inCell) && id === 'normal') {
      if (props.before === undefined) props.before = 0;
      if (props.after === undefined) props.after = 0;
    }
    let attrs = ` style:parent-style-name="${named}"`;
    if (this.firstParagraph) {
      this.firstParagraph = false;
      attrs += ' style:master-page-name="Standard"';
      if (this.doc.hf.firstNumber !== 1) props.pageNumber = this.doc.hf.firstNumber;
    }
    const inner = paraPropsXml(props);
    const name = inner || attrs.includes('master-page') ? this.auto('paragraph', 'P', inner, attrs) : named;
    return { name, id };
  }

  async paragraph(block, context, extra = {}) {
    const { name, id } = this.paragraphStyle(block, extra);
    const runs = await this.inline(block, {}, { ...context, space: { space: true } }, 0);
    const level = /^heading([1-6])$/.exec(id);
    if (level && !extra.inList) return `<text:h text:style-name="${name}" text:outline-level="${level[1]}">${runs}</text:h>`;
    return `<text:p text:style-name="${name}">${runs}</text:p>`;
  }

  // The text of a block; "format" is the inherited character format.
  async inline(node, format, context, depth) {
    if (depth > 40) return '';
    let out = '';
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        const text = child.data.replace(/\u200b/g, '');
        if (!text) continue;
        const props = textPropsXml(format, this.fonts);
        const body = odfText(text, context.fields, context.space || { space: false });
        out += props ? `<text:span text:style-name="${this.auto('text', 'T', props)}">${body}</text:span>` : body;
        continue;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const tag = child.nodeName;
      if (tag === 'UL' || tag === 'OL' || tag === 'TABLE') continue;
      if (tag === 'BR') {
        if (child.nextSibling) out += '<text:line-break/>';
        continue;
      }
      if (tag === 'IMG') {
        out += await this.picture(child);
        if (context.space) context.space.space = false;
        continue;
      }
      if (tag === 'SUP' && child.classList.contains('ws-note')) {
        if (!context.inNote) out += await this.note(child);
        if (context.space) context.space.space = false;
        continue;
      }
      if (tag === 'A' && child.getAttribute('href')) {
        const inner = await this.inline(child, mergeFormat(format, child), context, depth + 1);
        out += `<text:a xlink:type="simple" xlink:href="${esc(child.getAttribute('href'))}">${inner}</text:a>`;
        continue;
      }
      if (/^(P|H[1-6]|DIV|LI)$/.test(tag) && out) out += '<text:line-break/>';
      const commentId = this.body?.contains(child) ? Number(child.dataset.comment) : 0;
      const comment = commentId ? this.comments.get(commentId) : null;
      if (comment && !this.commentStarted.has(commentId)) {
        this.commentStarted.add(commentId);
        const name = `__Annotation__${commentId}`;
        out += this.annotation(comment, name);
        comment.replies.forEach((r, i) => { out += this.annotation(r, `${name}_${i + 1}`, name); });
      }
      const charStyle = tag === 'SPAN' && child.dataset.style && this.doc.styles.get(child.dataset.style)?.type === 'character' ? child.dataset.style : '';
      const inner = await this.inline(child, mergeFormat(format, child), context, depth + 1);
      out += charStyle && inner ? `<text:span text:style-name="${esc(styleName(charStyle))}">${inner}</text:span>` : inner;
      if (comment && this.commentLast.get(commentId) === child) {
        out += `<office:annotation-end office:name="__Annotation__${commentId}"/>`;
        comment.replies.forEach((r, i) => { out += `<office:annotation-end office:name="__Annotation__${commentId}_${i + 1}"/>`; });
        if (context.space) context.space.space = false;
      }
    }
    return out;
  }

  // ---- lists --------------------------------------------------------------

  async list(list, depth, context, pageBreak) {
    const styleName_ = this.listStyle(list);
    const walk = async (element, level, top) => {
      let out = top ? `<text:list text:style-name="${styleName_}"${list.hasAttribute('data-continue') ? ' text:continue-numbering="true"' : ''}>` : '<text:list>';
      for (const li of element.children) {
        if (li.nodeName !== 'LI') continue;
        const value = li.getAttribute('value');
        out += value !== null ? `<text:list-item text:start-value="${Number(value)}">` : '<text:list-item>';
        const blocks = [...li.children].filter((c) => /^(P|H[1-6]|DIV)$/.test(c.nodeName));
        const loose = [...li.childNodes].some((n) => (n.nodeType === 3 && n.data.trim()) ||
          (n.nodeType === 1 && !/^(P|H[1-6]|DIV|UL|OL|TABLE)$/.test(n.nodeName)));
        if (blocks.length && !loose) {
          for (const p of blocks) {
            out += await this.paragraph(p, context, { inList: true, pageBreak });
            pageBreak = false;
          }
        } else {
          out += await this.paragraph(li, context, { inList: true, pageBreak, namedStyle: li.dataset.style && this.doc.styles.get(li.dataset.style) ? styleName(li.dataset.style) : 'Standard' });
          pageBreak = false;
        }
        for (const nested of li.children) {
          if (nested.nodeName === 'UL' || nested.nodeName === 'OL') out += await walk(nested, level + 1, false);
          else if (nested.nodeName === 'TABLE') out += await this.table(nested, depth + 1, context, false);
        }
        out += '</text:list-item>';
      }
      return `${out}</text:list>`;
    };
    return walk(list, 0, true);
  }

  // A list style for a list and its nested lists (from its definition, lists.js).
  listStyle(list) {
    const levels = definitionOf(list);
    let xml = '';
    levels.forEach((l, level) => {
      const props = `<style:list-level-properties text:list-level-position-and-space-mode="label-alignment"${l.align !== 'left' ? ` fo:text-align="${l.align === 'right' ? 'end' : 'center'}"` : ''}>` +
        `<style:list-level-label-alignment text:label-followed-by="${{ tab: 'listtab', space: 'space', nothing: 'nothing' }[l.follow]}" text:list-tab-stop-position="${pt(l.indent)}"` +
        ` fo:text-indent="${pt(l.pos - l.indent)}" fo:margin-left="${pt(l.indent)}"/></style:list-level-properties>`;
      let text = '';
      if (l.font) text += ` fo:font-family="${esc(l.font)}" style:font-name="${esc(l.font)}"`;
      if (l.bold) text += ' fo:font-weight="bold"';
      if (l.italic) text += ' fo:font-style="italic"';
      if (l.color) text += ` fo:color="${l.color}"`;
      if (l.size) text += ` fo:font-size="${l.size}pt"`;
      const textProps = text ? `<style:text-properties${text}/>` : '';
      if (l.format === 'bullet' && l.picture) {
        const data = l.picture.slice(l.picture.indexOf(',') + 1);
        const imageProps = props.replace('<style:list-level-properties ', '<style:list-level-properties fo:width="0.32cm" fo:height="0.32cm" style:vertical-pos="middle" style:vertical-rel="line" ');
        xml += `<text:list-level-style-image text:level="${level + 1}">${imageProps}<office:binary-data>${data}</office:binary-data></text:list-level-style-image>`;
        return;
      }
      if (l.format === 'bullet') {
        xml += `<text:list-level-style-bullet text:level="${level + 1}" text:bullet-char="${esc(l.text || '•')}">${props}${textProps}</text:list-level-style-bullet>`;
        return;
      }
      // the number text: prefix, the numbers of the levels shown, suffix
      const marks = [...l.text.matchAll(/%([1-9])/g)];
      const prefix = marks.length ? l.text.slice(0, marks[0].index) : l.text;
      const suffix = marks.length ? l.text.slice(marks[marks.length - 1].index + 2) : '';
      const shown = marks.length ? Math.max(1, Math.min(level + 1, marks.length)) : 1;
      const start = level === 0 && list.hasAttribute('start') && !list.hasAttribute('data-continue') ? list.start : l.start;
      xml += `<text:list-level-style-number text:level="${level + 1}"${prefix ? ` style:num-prefix="${esc(prefix)}"` : ''}${suffix ? ` style:num-suffix="${esc(suffix)}"` : ''}` +
        ` style:num-format="${l.format === 'none' || !marks.length ? '' : LIST_FORMATS[l.format] || '1'}"${start !== 1 ? ` text:start-value="${Math.max(0, start)}"` : ''}` +
        `${shown > 1 ? ` text:display-levels="${shown}"` : ''}${level > 0 && l.restart !== level ? ` ws:restart="${l.restart}"` : ''}>${props}${textProps}</text:list-level-style-number>`;
    });
    const scope = this.scope;
    const name = `${scope.prefix}L${(scope.lists = (scope.lists || 0) + 1)}`;
    scope.xml.push(`<text:list-style style:name="${name}">${xml}</text:list-style>`);
    return name;
  }

  // ---- tables -------------------------------------------------------------

  async table(table, depth, context, pageBreak) {
    const grid = tableGrid(table);
    if (!grid.rows || !grid.columns) return '';
    const n = ++this.tableCount;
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
    const total = widths.reduce((a, b) => a + b, 0);
    let tp = `style:width="${pt(Math.min(total, 100000) * PX_PT)}"`;
    if (table.style.width?.endsWith('%')) tp += ` style:rel-width="${parseFloat(table.style.width)}%"`;
    tp += table.style.marginLeft === 'auto' && table.style.marginRight === 'auto' ? ' table:align="center"' : ' table:align="left"';
    if (pageBreak) tp += ' fo:break-before="page"';
    const tableStyle = this.auto('table', 'Table', `<style:table-properties ${tp}/>`);
    let xml = `<table:table table:name="Table${n}" table:style-name="${tableStyle}">`;
    for (const w of widths) {
      xml += `<table:table-column table:style-name="${this.auto('table-column', 'Col', `<style:table-column-properties style:column-width="${pt(w * PX_PT)}"/>`)}"/>`;
    }
    const starts = new Map(grid.cells.map((c) => [`${c.row}:${c.column}`, c.cell]));
    const headerRows = table.tHead ? table.tHead.rows.length : 0;
    const rows = [...table.rows].filter((r) => r.closest('table') === table);
    for (let r = 0; r < grid.rows; r++) {
      if (r === 0 && headerRows) xml += '<table:table-header-rows>';
      const h = parseFloat(rows[r]?.style.height);
      const rowStyle = h ? ` table:style-name="${this.auto('table-row', 'Row', `<style:table-row-properties style:min-row-height="${pt(h * PX_PT)}"/>`)}"` : '';
      xml += `<table:table-row${rowStyle}>`;
      for (let c = 0; c < grid.columns; c++) {
        const cell = grid.taken[r]?.[c];
        if (!cell) {
          xml += '<table:table-cell office:value-type="string"><text:p text:style-name="Standard"/></table:table-cell>';
          continue;
        }
        if (starts.get(`${r}:${c}`) !== cell) {
          xml += '<table:covered-table-cell/>';
          continue;
        }
        const colSpan = Math.max(1, cell.colSpan || 1);
        const rowSpan = Math.max(1, cell.rowSpan || 1);
        let spans = '';
        if (colSpan > 1) spans += ` table:number-columns-spanned="${colSpan}"`;
        if (rowSpan > 1) spans += ` table:number-rows-spanned="${rowSpan}"`;
        const holder = document.createElement('div');
        if ([...cell.childNodes].some((x) => (x.nodeType === Node.TEXT_NODE && x.data.trim()) || (x.nodeType === 1 && !/^(P|H[1-6]|UL|OL|TABLE|DIV|PRE|BLOCKQUOTE)$/.test(x.nodeName)))) {
          const p = document.createElement('p');
          for (const x of cell.childNodes) p.append(x.cloneNode(true));
          holder.append(p);
        } else {
          for (const x of cell.childNodes) holder.append(x.cloneNode(true));
        }
        let body = await this.blocks(holder, depth + 1, { ...context, inCell: true });
        if (!body) body = '<text:p text:style-name="Standard"/>';
        xml += `<table:table-cell table:style-name="${this.cellStyle(cell)}" office:value-type="string"${spans}>${body}</table:table-cell>`;
      }
      xml += '</table:table-row>';
      if (r === headerRows - 1) xml += '</table:table-header-rows>';
    }
    return `${xml}</table:table>`;
  }

  cellStyle(cell) {
    const s = cell.style;
    let a = ' fo:padding="0.049cm"';
    const bg = cssColorToHex(s.backgroundColor);
    if (bg) a += ` fo:background-color="${bg}"`;
    if (s.verticalAlign === 'middle') a += ' style:vertical-align="middle"';
    else if (s.verticalAlign === 'bottom') a += ' style:vertical-align="bottom"';
    for (const side of ['top', 'right', 'bottom', 'left']) {
      const cap = side[0].toUpperCase() + side.slice(1);
      const style = s[`border${cap}Style`];
      if (style === 'none' || style === 'hidden') {
        a += ` fo:border-${side}="none"`;
        continue;
      }
      const width = parseFloat(s[`border${cap}Width`]) || 1;
      const kind = ['double', 'dotted', 'dashed'].includes(style) ? style : 'solid';
      const c = cssColorToHex(s[`border${cap}Color`]) || (style ? '#000000' : '#808080');
      a += ` fo:border-${side}="${pt((kind === 'double' ? width : width) * PX_PT)} ${kind} ${c}"`;
    }
    return this.auto('table-cell', 'Cell', `<style:table-cell-properties${a}/>`);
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
    const n = ++this.pictureCount;
    const name = `Pictures/image${n}.png`;
    this.media.push({ name, data: Uint8Array.from(atob(data), (c) => c.charCodeAt(0)) });
    let w = parseFloat(img.getAttribute('width')) || img.naturalWidth || 100;
    let h = parseFloat(img.getAttribute('height')) || img.naturalHeight || 100;
    if (!img.getAttribute('height') && img.naturalWidth) h = w * img.naturalHeight / img.naturalWidth;
    const max = this.contentWidthPx();
    if (w > max) {
      h = h * max / w;
      w = max;
    }
    const wrap = img.dataset.wrap;
    let anchor = 'as-char';
    let gp = 'style:vertical-pos="top" style:vertical-rel="baseline"';
    if (wrap === 'left' || wrap === 'right') {
      anchor = 'char';
      gp = `style:wrap="${wrap === 'left' ? 'right' : 'left'}" style:number-wrapped-paragraphs="no-limit" style:horizontal-pos="${wrap}" ` +
        'style:horizontal-rel="paragraph" style:vertical-pos="top" style:vertical-rel="paragraph" fo:margin-left="6pt" fo:margin-right="6pt" fo:margin-bottom="4pt"';
    }
    const style = this.auto('graphic', 'fr', `<style:graphic-properties ${gp}/>`, ' style:parent-style-name="Graphics"');
    const alt = img.getAttribute('alt');
    return `<draw:frame draw:style-name="${style}" draw:name="Image${n}" text:anchor-type="${anchor}" svg:width="${pt(w * PX_PT)}" svg:height="${pt(h * PX_PT)}" draw:z-index="${n}">` +
      `<draw:image xlink:href="${name}" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"/>${alt ? `<svg:desc>${esc(alt)}</svg:desc>` : ''}</draw:frame>`;
  }

  async note(mark) {
    const kind = kindOf(mark);
    const n = ++this.noteCount;
    const holder = document.createElement('div');
    holder.append(sanitizeFragment(mark.dataset.note || '<p></p>'));
    if (!holder.firstElementChild) holder.append(document.createElement('p'));
    const style = kind === 'foot' ? 'Footnote' : 'Endnote';
    const body = await this.blocks(holder, 1, { inNote: true, noteStyle: style });
    const cls = kind === 'foot' ? 'footnote' : 'endnote';
    return `<text:note text:id="${cls === 'footnote' ? 'ftn' : 'edn'}${n}" text:note-class="${cls}"><text:note-citation>${n}</text:note-citation>` +
      `<text:note-body>${body.replace(/style:parent-style-name="Standard"/g, `style:parent-style-name="${style}"`).replace(/text:style-name="Standard"/g, `text:style-name="${style}"`)}</text:note-body></text:note>`;
  }

  // ---- the parts ----------------------------------------------------------

  async masterPage() {
    const hf = this.doc.hf;
    let xml = '';
    for (const part of ['header', 'footer']) {
      for (const [kind, element] of [['primary', part], ['even', `${part}-left`], ['first', `${part}-first`]]) {
        const html = hf[part][kind];
        if (!html) continue;
        if (kind === 'first' && !hf.differentFirstPage) continue;
        if (kind === 'even' && !hf.differentOddEven) continue;
        const holder = document.createElement('div');
        holder.append(sanitizeFragment(html));
        const name = part === 'header' ? 'Header' : 'Footer';
        const body = (await this.blocks(holder, 1, { inNote: true, fields: true }))
          .replace(/style:parent-style-name="Standard"/g, `style:parent-style-name="${name}"`).replace(/text:style-name="Standard"/g, `text:style-name="${name}"`);
        xml += `<style:${element}>${body || '<text:p/>'}</style:${element}>`;
      }
    }
    return xml;
  }

  pageLayout(hasHeader, hasFooter) {
    const page = this.doc.page;
    const [w, h] = pageSizeMm(page);
    const m = page.margins;
    const top = hasHeader ? Math.max(3, m.top - HEADER_HEIGHT_MM - HEADER_GAP_MM) : m.top;
    const bottom = hasFooter ? Math.max(3, m.bottom - HEADER_HEIGHT_MM - HEADER_GAP_MM) : m.bottom;
    const hfStyle = (part, has) => has ? `<style:${part}-style><style:header-footer-properties fo:min-height="${mm(HEADER_HEIGHT_MM)}" ` +
      `fo:${part === 'header' ? 'margin-bottom' : 'margin-top'}="${mm(HEADER_GAP_MM)}" style:dynamic-spacing="false"/></style:${part}-style>` : `<style:${part}-style/>`;
    return `<style:page-layout style:name="pm1"><style:page-layout-properties fo:page-width="${mm(w)}" fo:page-height="${mm(h)}" ` +
      `style:print-orientation="${page.orientation === 'landscape' ? 'landscape' : 'portrait'}" style:num-format="${PAGE_FORMATS[this.doc.hf.numberFormat] || '1'}" ` +
      `fo:margin-top="${mm(top)}" fo:margin-bottom="${mm(bottom)}" fo:margin-left="${mm(m.left)}" fo:margin-right="${mm(m.right)}" style:writing-mode="lr-tb"/>` +
      `${hfStyle('header', hasHeader)}${hfStyle('footer', hasFooter)}</style:page-layout>`;
  }

  namedStyles() {
    const normal = this.doc.styles.get('normal');
    let xml = '<style:default-style style:family="paragraph"><style:paragraph-properties style:tab-stop-distance="1.25cm"/>' +
      textPropsXml({ font: normal.family || 'Calibri', size: normal.size || 11 }, this.fonts) + '</style:default-style>' +
      '<style:default-style style:family="graphic"><style:graphic-properties style:wrap="none"/></style:default-style>';
    for (const s of this.doc.styles.styles) {
      const name = styleName(s.id);
      const display = s.id === 'normal' ? 'Standard' : /^heading\d$/.test(s.id) ? `Heading ${s.headingLevel}`
        : isBuiltIn(s.id) ? ODF_DISPLAY[s.id] || WORD_STYLE_NAMES[s.id] : (s.name || s.id);
      const character = s.type === 'character';
      const text = textPropsXml({
        font: s.family || undefined, size: s.size || (character ? undefined : 11),
        bold: character && !s.bold ? undefined : !!s.bold, italic: character && !s.italic ? undefined : !!s.italic,
        underline: s.underline ? 'single' : undefined, color: s.color || undefined,
        spacing: s.spacing || undefined, smallCaps: s.smallCaps, caps: s.allCaps,
        background: character ? s.shading || undefined : undefined,
        vertAlign: s.vertAlign === 'super' ? 'superscript' : s.vertAlign === 'sub' ? 'subscript' : undefined,
      }, this.fonts);
      if (character) {
        xml += `<style:style style:name="${esc(name)}" style:display-name="${esc(display)}" style:family="text">${text}</style:style>`;
        continue;
      }
      const para = paraPropsXml({
        align: s.align === 'center' ? 'center' : s.align === 'right' ? 'end' : s.align === 'justify' ? 'justify' : 'start',
        before: s.before || 0, after: s.after || 0, lineHeight: s.lineHeight || 100,
        indent: s.indent || undefined, firstLine: s.firstLine || undefined, indentRight: s.right || undefined,
        background: s.shading || undefined, border: s.border, borderColor: s.borderColor, contextual: s.contextual,
      });
      const parent = s.id === 'normal' ? '' : ' style:parent-style-name="Standard"';
      const next = s.next && s.next !== s.id ? ` style:next-style-name="${styleName(s.next)}"` : '';
      const outline = s.headingLevel ? ` style:default-outline-level="${s.headingLevel}"` : '';
      const cls = ['footnoteText', 'endnoteText', 'header', 'footer'].includes(s.id) ? 'extra' : 'text';
      xml += `<style:style style:name="${esc(name)}" style:display-name="${esc(display)}" style:family="paragraph"${parent}${next}${outline} style:class="${cls}">${para}${text}</style:style>`;
    }
    xml += '<style:style style:name="Graphics" style:family="graphic"><style:graphic-properties text:anchor-type="as-char" svg:y="0cm" style:vertical-pos="top" style:vertical-rel="baseline"/></style:style>';
    const formats = this.doc.noteFormats || defaultNoteFormats();
    xml += `<text:notes-configuration text:note-class="footnote" text:default-style-name="Footnote" style:num-format="${NOTE_FORMATS[formats.foot] || '1'}" text:start-value="0" text:footnotes-position="page" text:start-numbering-at="document"/>` +
      `<text:notes-configuration text:note-class="endnote" text:default-style-name="Endnote" style:num-format="${NOTE_FORMATS[formats.end] || 'I'}" text:start-value="0"/>`;
    return xml;
  }

  async write() {
    const doc = this.doc;
    // headers and footers: their automatic styles belong to styles.xml
    this.scope = this.scopes.styles;
    const master = await this.masterPage();
    const hasHeader = /<style:header/.test(master);
    const hasFooter = /<style:footer/.test(master);
    // the body
    this.scope = this.scopes.content;
    this.firstParagraph = true;
    const holder = document.createElement('div');
    holder.append(sanitizeFragment(doc.html));
    this.prepareComments(holder);
    let body = await this.blocks(holder, 0, {});
    if (!body) body = '<text:p text:style-name="Standard"/>';
    const named = this.namedStyles();
    const fontDecls = `<office:font-face-decls>${[...this.fonts].map((f) =>
      `<style:font-face style:name="${esc(f)}" svg:font-family="${esc(/\s/.test(f) ? `'${f}'` : f)}"/>`).join('')}</office:font-face-decls>`;

    const content = `<?xml version="1.0" encoding="UTF-8"?>\n<office:document-content ${NS}>${fontDecls}` +
      `<office:automatic-styles>${this.scopes.content.xml.join('')}</office:automatic-styles>` +
      `<office:body><office:text>${body}</office:text></office:body></office:document-content>`;
    const styles = `<?xml version="1.0" encoding="UTF-8"?>\n<office:document-styles ${NS}>${fontDecls}` +
      `<office:styles>${named}</office:styles>` +
      `<office:automatic-styles>${this.pageLayout(hasHeader, hasFooter)}${this.scopes.styles.xml.join('')}</office:automatic-styles>` +
      `<office:master-styles><style:master-page style:name="Standard" style:page-layout-name="pm1">${master}</style:master-page></office:master-styles></office:document-styles>`;
    const now = new Date().toISOString().replace(/\.\d+Z$/, '');
    const meta = `<?xml version="1.0" encoding="UTF-8"?>\n<office:document-meta ${NS}><office:meta><meta:generator>WordSpace</meta:generator>` +
      `${doc.title ? `<dc:title>${esc(doc.title)}</dc:title>` : ''}<meta:creation-date>${now}</meta:creation-date><dc:date>${now}</dc:date></office:meta></office:document-meta>`;
    const manifest = '<?xml version="1.0" encoding="UTF-8"?>\n<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3">' +
      '<manifest:file-entry manifest:full-path="/" manifest:version="1.3" manifest:media-type="application/vnd.oasis.opendocument.text"/>' +
      '<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>' +
      '<manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/>' +
      '<manifest:file-entry manifest:full-path="meta.xml" manifest:media-type="text/xml"/>' +
      this.media.map((m) => `<manifest:file-entry manifest:full-path="${m.name}" manifest:media-type="image/png"/>`).join('') +
      '</manifest:manifest>';

    const zip = new ZipWriter();
    zip.add('mimetype', 'application/vnd.oasis.opendocument.text', false);
    zip.add('content.xml', content);
    zip.add('styles.xml', styles);
    zip.add('meta.xml', meta);
    for (const m of this.media) zip.add(m.name, m.data, false);
    zip.add('META-INF/manifest.xml', manifest);
    return zip.finish();
  }
}

// doc: {html, page, hf, styles, noteFormats, title}. Returns the bytes of the file.
export async function writeOdt(doc) {
  return new OdtWriter(doc).write();
}
