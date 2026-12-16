// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// Reading OpenDocument texts (.odt). The parts are read from the ZIP archive: styles.xml (named
// styles, page layout, headers and footers of the master page) and content.xml (automatic
// styles and the text). Read are paragraphs and headings with their styles, character formats,
// lists, tables with merged cells, pictures, links, sections, footnotes and endnotes, page
// number fields and the page setup. The result is HTML in WordSpace's subset.
//
// The file is never trusted: the nesting depth, the number of elements, repeated rows and
// columns and the size of pictures are limited; nothing is loaded from outside.

import { columnsFromOdt, columnsToString } from '../columns.js';
import { ZipReader } from './zip.js';
import { defaultHeaderFooter, defaultPage, PAPER_SIZES } from '../pages.js';
import { StyleSet, builtInStyles, blankStyle, builtInIdOf, isBuiltIn, SINGLE_LINE } from '../styles.js';
import { sanitizeFragment } from '../sanitize.js';
import { MAX_LEVELS, cleanLevel, defaultLevel, definitionToString } from '../lists.js';
import { createMark, defaultNoteFormats } from '../notes.js';
import { FormatError } from './txtp.js';
import { t } from '../i18n.js';

const MAX_DEPTH = 24;
const MAX_ELEMENTS = 2_000_000;
const MAX_PICTURE = 64 * 1024 * 1024;
const MAX_REPEAT = 1000;
const PX_PT = 0.75;

const PICTURE_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp', svg: 'image/svg+xml' };
const NUM_FORMATS = {
  1: 'decimal', a: 'lower-alpha', A: 'upper-alpha', i: 'lower-roman', I: 'upper-roman', '01, 02, 03, ...': 'decimal-leading-zero',
  '001, 002, 003, ...': 'decimal-zero3', '0001, 0002, 0003, ...': 'decimal-zero4', '1st': 'ordinal', One: 'cardinal-text',
  First: 'ordinal-text', '①, ②, ③, ...': 'decimal-enclosed-circle', '*, †, ‡, §, **, ††, ...': 'chicago',
};
const NOTE_FORMATS = { 1: 'arabic', I: 'roman', i: 'roman', a: 'lower', A: 'upper' };
const PAGE_FORMATS = { 1: 'arabic', I: 'roman', i: 'lowerRoman', a: 'lower', A: 'upper' };
const PLAIN_STYLES = new Set(['standard', 'text body', 'text_20_body', 'textbody', 'body text', 'default paragraph style',
  'footnote', 'endnote', 'header', 'footer', 'table contents', 'table_20_contents', 'list paragraph', 'list', 'list contents']);

const err = () => new FormatError(t('The OpenDocument file is damaged or uses unsupported features.'));

// ---------------------------------------------------------------------------
// XML helpers (elements and attributes are matched by their local name)
// ---------------------------------------------------------------------------

function parseXml(text) {
  if (text === null || text === undefined) return null;
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) return null;
  return doc.documentElement;
}

function attr(el, local) {
  if (!el) return null;
  for (const a of el.attributes) if (a.localName === local) return a.value;
  return null;
}

function child(el, local) {
  if (!el) return null;
  for (const c of el.children) if (c.localName === local) return c;
  return null;
}

function children(el, local) {
  return el ? [...el.children].filter((c) => c.localName === local) : [];
}

// A length ("2.5cm", "12pt", "1in") in points.
export function lengthPt(value) {
  const m = /^\s*(-?[0-9]*\.?[0-9]+)\s*(cm|mm|in|inch|pt|pc|px)?\s*$/.exec(value || '');
  if (!m) return null;
  const n = parseFloat(m[1]);
  const factor = { cm: 72 / 2.54, mm: 72 / 25.4, in: 72, inch: 72, pt: 1, pc: 12, px: 0.75 }[m[2] || 'pt'];
  const v = n * factor;
  return Number.isFinite(v) ? Math.max(-100000, Math.min(100000, v)) : null;
}

function color(value) {
  return /^#[0-9a-fA-F]{6}$/.test(value || '') ? value.toLowerCase() : null;
}

function round(v, digits = 2) {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

function el(tag) {
  return document.createElement(tag);
}

function base64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// ---------------------------------------------------------------------------
// Properties of a <style:style>
// ---------------------------------------------------------------------------

function textProps(tp, fonts) {
  const p = {};
  if (!tp) return p;
  const fontName = attr(tp, 'font-name');
  const family = attr(tp, 'font-family') || (fontName && fonts.get(fontName)) || fontName;
  if (family) p.font = family.replace(/^['"]|['"]$/g, '');
  const size = attr(tp, 'font-size');
  if (size) {
    if (size.endsWith('%')) p.sizePercent = parseFloat(size);
    else {
      const pt = lengthPt(size);
      if (pt) p.size = pt;
    }
  }
  const weight = attr(tp, 'font-weight');
  if (weight) p.bold = weight === 'bold' || parseInt(weight, 10) >= 600;
  const style = attr(tp, 'font-style');
  if (style) p.italic = style === 'italic' || style === 'oblique';
  const ul = attr(tp, 'text-underline-style');
  if (ul) p.underline = ul !== 'none';
  const lt = attr(tp, 'text-line-through-style');
  if (lt) p.strike = lt !== 'none';
  const c = attr(tp, 'color');
  if (c) p.color = color(c);
  if (attr(tp, 'use-window-font-color') === 'true') p.color = null;
  const bg = attr(tp, 'background-color');
  if (bg) p.background = bg === 'transparent' ? 'transparent' : color(bg);
  const pos = attr(tp, 'text-position');
  if (pos) {
    const first = pos.trim().split(/\s+/)[0];
    p.vertAlign = first === 'super' || parseFloat(first) > 0 ? 'super' : first === 'sub' || parseFloat(first) < 0 ? 'sub' : 'baseline';
  }
  const variant = attr(tp, 'font-variant');
  if (variant) p.smallCaps = variant === 'small-caps';
  const transform = attr(tp, 'text-transform');
  if (transform) p.caps = transform === 'uppercase';
  const ls = attr(tp, 'letter-spacing');
  if (ls && ls !== 'normal') p.spacing = lengthPt(ls);
  if (attr(tp, 'display') === 'none') p.hidden = true;
  return p;
}

function paraProps(pp) {
  const p = {};
  if (!pp) return p;
  const align = attr(pp, 'text-align');
  if (align) p.align = { start: 'left', left: 'left', center: 'center', end: 'right', right: 'right', justify: 'justify' }[align] || 'left';
  for (const [key, name] of [['before', 'margin-top'], ['after', 'margin-bottom'], ['indent', 'margin-left'], ['indentRight', 'margin-right'], ['firstLine', 'text-indent']]) {
    const v = attr(pp, name);
    if (v !== null && !v.endsWith('%')) {
      const pt = lengthPt(v);
      if (pt !== null) p[key] = pt;
    }
  }
  const lh = attr(pp, 'line-height');
  if (lh && lh !== 'normal') {
    if (lh.endsWith('%')) p.lineHeight = parseFloat(lh);
    else {
      const pt = lengthPt(lh);
      if (pt) p.lineExact = pt;
    }
  }
  const atLeast = attr(pp, 'line-height-at-least');
  if (atLeast && !p.lineExact) {
    const pt = lengthPt(atLeast);
    if (pt) p.lineExact = pt;
  }
  if (attr(pp, 'break-before') === 'page') p.pageBreakBefore = true;
  if (attr(pp, 'break-after') === 'page') p.pageBreakAfter = true;
  const bg = attr(pp, 'background-color');
  if (bg && bg !== 'transparent') p.background = color(bg);
  const contextual = attr(pp, 'contextual-spacing');
  if (contextual) p.contextual = contextual === 'true';
  const border = (side) => {
    const v = attr(pp, `border-${side}`) || attr(pp, 'border');
    return v && v !== 'none' && !/^0+(\.0+)?[a-z]*(\s|$)/.test(v.trim()) ? v : null;
  };
  const sides = ['top', 'bottom', 'left', 'right'].map(border);
  if (sides.some(Boolean)) {
    const [top, bottom, left, right] = sides;
    p.border = top && bottom && left && right ? 'box' : top && bottom ? 'top-bottom' : bottom ? 'bottom' : '';
    const c = /#[0-9a-f]{6}/i.exec(bottom || top || left || right);
    if (c) p.borderColor = c[0].toLowerCase();
  }
  return p;
}

function defined(o) {
  const out = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined) out[k] = v;
  return out;
}

// ---------------------------------------------------------------------------
// The reader
// ---------------------------------------------------------------------------

class OdtReader {
  constructor(zip) {
    this.zip = zip;
    this.elements = 0;
    this.fonts = new Map();       // font face name -> family
    this.styles = new Map();      // `${family}:${name}` -> {family, name, display, parent, text, para, raw, listStyle, auto}
    this.listStyles = new Map();  // name -> Map(level -> {ordered, format, start, bullet, display})
    this.listCounters = new Map();
    this.styleMap = new Map();    // ODF paragraph style -> {tag, id}
    this.styleSet = new StyleSet();
    this.headingsTaken = new Set();
    this.noteFormats = defaultNoteFormats();
    this.pictures = 0;
    this.comments = [];           // {id, author, date, text, done, parent}
    this.commentNames = new Map(); // office:name -> comment
    this.openComments = [];       // comments whose range is open
  }

  // An office:annotation in the main text: a comment (ranged up to office:annotation-end, else at
  // a point), or a reply to the annotation before it.
  annotation(node, out) {
    if (this.comments.length >= 10000) return;
    const text = children(node, 'p').map((p) => p.textContent.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')).join('\n');
    const comment = {
      id: this.comments.length + 1, author: child(node, 'creator')?.textContent || '', date: child(node, 'date')?.textContent || '',
      text, done: attr(node, 'resolved') === 'true', parent: 0,
    };
    if (comment.date && !/Z|[+-]\d\d:\d\d$/.test(comment.date)) comment.date += 'Z';
    const name = attr(node, 'name');
    const parentName = attr(node, 'parent-name');
    const previous = node.previousElementSibling;
    const parent = parentName ? this.commentNames.get(parentName)
      : !name && previous?.localName === 'annotation' ? this.commentNames.get(previous) : null;
    this.comments.push(comment);
    if (name) this.commentNames.set(name, comment);
    this.commentNames.set(node, comment);
    if (parent) {
      comment.parent = parent.parent || parent.id;
      return;
    }
    if (parentName) {
      // LibreOffice writes a reply before the comment it answers
      comment.pendingParent = parentName;
      return;
    }
    if (name) this.openComments.push(comment);
    else {
      const span = el('span');
      span.dataset.comment = String(comment.id);
      span.textContent = '\u200b';
      out.append(span);
    }
  }

  count() {
    if (++this.elements > MAX_ELEMENTS) throw err();
  }

  async read() {
    const content = parseXml(await this.zip.text('content.xml'));
    if (!content || content.localName !== 'document-content') throw err();
    const styles = parseXml(await this.zip.text('styles.xml'));
    for (const root of [styles, content]) {
      const decls = child(root, 'font-face-decls');
      for (const f of children(decls, 'font-face')) {
        this.fonts.set(attr(f, 'name'), (attr(f, 'font-family') || attr(f, 'name') || '').replace(/^['"]|['"]$/g, ''));
      }
    }
    if (styles) {
      this.readStyles(child(styles, 'styles'), false);
      this.readStyles(child(styles, 'automatic-styles'), true);
    }
    this.automatic = new Map();
    this.readStyles(child(content, 'automatic-styles'), true, this.automatic);
    this.makeStyleSet(styles);

    const body = child(child(content, 'body'), 'text');
    if (!body) throw err();
    const holder = el('div');
    await this.blocks(body, holder, 0, { main: true });

    for (const c of this.comments) {
      if (!c.pendingParent) continue;
      const parent = this.commentNames.get(c.pendingParent);
      c.parent = parent && parent !== c ? parent.parent || parent.id : 0;
      delete c.pendingParent;
    }
    const { page, hf } = await this.pageSetup(styles);
    const clean = el('div');
    clean.append(sanitizeFragment(holder.innerHTML));
    return {
      html: clean.innerHTML || '<p><br></p>', page, hf, styles: this.styleSet, noteFormats: this.noteFormats, extras: [],
      comments: this.comments,
    };
  }

  readStyles(root, auto, target = this.styles) {
    if (!root) return;
    for (const s of root.children) {
      if (s.localName === 'notes-configuration') {
        const kind = attr(s, 'note-class') === 'endnote' ? 'end' : 'foot';
        const f = NOTE_FORMATS[attr(s, 'num-format') || ''];
        if (f) this.noteFormats[kind] = f;
        continue;
      }
      const name = attr(s, 'name');
      if (!name) continue;
      if (s.localName === 'style') {
        const family = attr(s, 'family') || 'paragraph';
        target.set(`${family}:${name}`, {
          family, name, display: attr(s, 'display-name') || name, parent: attr(s, 'parent-style-name'),
          text: textProps(child(s, 'text-properties'), this.fonts), para: paraProps(child(s, 'paragraph-properties')),
          raw: s, listStyle: attr(s, 'list-style-name'), outline: parseInt(attr(s, 'default-outline-level') || '0', 10) || 0,
          masterPage: attr(s, 'master-page-name'), auto,
        });
      } else if (s.localName === 'list-style') {
        const levels = new Map();
        for (const l of s.children) {
          const level = Math.max(1, Math.min(10, parseInt(attr(l, 'level') || '1', 10))) - 1;
          // the position of the number and the text, and the format of the number
          const props = child(l, 'list-level-properties');
          const label = child(props, 'list-level-label-alignment');
          const tp = child(l, 'text-properties');
          const extra = {
            margin: lengthPt(attr(label, 'margin-left')), textIndent: lengthPt(attr(label, 'text-indent')),
            follow: { space: 'space', nothing: 'nothing' }[attr(label, 'label-followed-by')] || 'tab',
            align: { end: 'right', right: 'right', center: 'center' }[attr(props, 'text-align')] || 'left',
            font: attr(tp, 'font-family')?.replace(/["']/g, '') || attr(tp, 'font-name') || '',
            bold: attr(tp, 'font-weight') === 'bold', color: /^#[0-9a-f]{6}$/i.test(attr(tp, 'color') || '') ? attr(tp, 'color') : '',
            italic: attr(tp, 'font-style') === 'italic',
          };
          if (l.localName === 'list-level-style-number') {
            const format = attr(l, 'num-format') || '';
            levels.set(level, {
              ordered: format !== '', format: NUM_FORMATS[format] || 'decimal', start: parseInt(attr(l, 'start-value') || '1', 10) || 1,
              display: parseInt(attr(l, 'display-levels') || '1', 10) || 1,
              prefix: attr(l, 'num-prefix') || '', suffix: attr(l, 'num-suffix') ?? '', none: format === '', ...extra,
              restart: l.getAttributeNS('urn:padoffice:wordspace:1.0', 'restart'),
            });
          } else if (l.localName === 'list-level-style-bullet') {
            levels.set(level, { ordered: false, bullet: attr(l, 'bullet-char') || '•', ...extra });
          } else if (l.localName === 'list-level-style-image') {
            // a picture bullet: resolved to a data: URL in listPictures()
            levels.set(level, { ordered: false, bullet: '•', image: l, ...extra });
          } else {
            levels.set(level, { ordered: false, bullet: '•', ...extra });
          }
        }
        this.listStyles.set(name, levels);
      } else if (s.localName === 'page-layout') {
        target.set(`page-layout:${name}`, { family: 'page-layout', name, raw: s });
      }
    }
  }

  style(family, name) {
    if (!name) return null;
    return this.automatic?.get(`${family}:${name}`) || this.styles.get(`${family}:${name}`) || null;
  }

  // Properties of a style with its parents (and the default style of its family).
  resolve(family, name, depth = 0) {
    const s = this.style(family, name);
    if (!s || depth > 20) {
      const d = this.defaults?.[family] || { text: {}, para: {} };
      return { text: { ...d.text }, para: { ...d.para }, outline: 0, listStyle: null };
    }
    const base = this.resolve(family, s.parent, depth + 1);
    return {
      text: { ...base.text, ...defined(s.text) }, para: { ...base.para, ...defined(s.para) },
      outline: s.outline || base.outline, listStyle: s.listStyle || base.listStyle,
    };
  }

  // The named paragraph style of a paragraph (an automatic style points to its parent).
  namedStyle(name) {
    let s = this.style('paragraph', name);
    for (let i = 0; s && s.auto && i < 20; i++) s = s.parent ? this.styles.get(`paragraph:${s.parent}`) : null;
    return s;
  }

  makeStyleSet(stylesRoot) {
    // default styles (<style:default-style>)
    this.defaults = {};
    for (const d of children(child(stylesRoot, 'styles'), 'default-style')) {
      this.defaults[attr(d, 'family')] = { text: textProps(child(d, 'text-properties'), this.fonts), para: paraProps(child(d, 'paragraph-properties')) };
    }
    const named = [...this.styles.values()].filter((s) => s.family === 'paragraph' && !s.auto);
    const normal = named.find((s) => s.name === 'Standard') || named.find((s) => !s.parent);
    this.normalName = normal?.name || null;
    if (normal) this.setStyle('normal', normal.name);
    // "Text body" is what LibreOffice uses for ordinary text; it is a normal paragraph here
    for (const s of named) {
      const level = headingLevel(s);
      if (level && !this.headingsTaken.has(level)) {
        this.headingsTaken.add(level);
        this.setStyle(`heading${level}`, s.name);
      }
    }
    // the built-in styles of LibreOffice and Word (Title, Quotations, Footnote, Strong Emphasis, ...)
    const taken = new Set();
    for (const s of this.styles.values()) {
      if (s.auto || (s.family !== 'paragraph' && s.family !== 'text') || this.styleMap.has(`${s.family}:${s.name}`) || this.styleMap.has(s.name)) continue;
      const ours = builtInIdOf(s.display) || builtInIdOf(s.name);
      if (!ours || ours === 'normal' || /^heading/.test(ours) || taken.has(ours)) continue;
      if ((builtInStyles().find((b) => b.id === ours).type === 'character') !== (s.family === 'text')) continue;
      taken.add(ours);
      this.setStyle(ours, s.name, s.family);
    }
  }

  // The WordSpace character style of a named text style (null: none or one shown by its element).
  characterStyle(name) {
    const s = name && this.styles.get(`text:${name}`);
    if (!s) return null;
    if (!this.styleMap.has(`text:${name}`)) {
      if (this.styleSet.styles.length >= 200) return null;
      this.setStyle(/^WS_[A-Za-z0-9_-]+$/.test(name) && !this.styleSet.get(name.slice(3)) ? name.slice(3, 43) : `o-${name.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || 'style'}`, name, 'text');
    }
    const id = this.styleMap.get(`text:${name}`).id;
    return ['hyperlink', 'footnoteReference', 'endnoteReference'].includes(id) ? null : id;
  }

  setStyle(ourId, name, family = 'paragraph') {
    const r = this.resolve(family, name);
    const tp = r.text;
    const p = r.para;
    const s = this.style(family, name);
    const base = builtInStyles().find((b) => b.id === ourId) || blankStyle();
    const display = isBuiltIn(ourId) ? '' : (s?.display || ourId).slice(0, 64);
    const size = tp.size || (tp.sizePercent ? 11 * tp.sizePercent / 100 : family === 'text' ? 0 : 11);
    if (family === 'text') {
      this.styleSet.set(blankStyle({
        id: ourId, name: display, type: 'character', quick: base.quick, size: round(size, 1), after: 0, lineHeight: 100,
        family: tp.font || '', bold: !!tp.bold, italic: !!tp.italic, underline: !!tp.underline, color: tp.color || '',
        spacing: round(tp.spacing || 0, 2), smallCaps: !!tp.smallCaps, allCaps: !!tp.caps,
        shading: tp.background && tp.background !== 'transparent' ? tp.background : '',
        vertAlign: tp.vertAlign === 'super' || tp.vertAlign === 'sub' ? tp.vertAlign : '',
      }));
      this.styleMap.set(`text:${name}`, { tag: 'SPAN', id: ourId, name });
      return;
    }
    const style = {
      ...base,
      id: ourId,
      name: display,
      type: 'paragraph',
      headingLevel: /^heading\d$/.test(ourId) ? Number(ourId.slice(7)) : 0,
      family: tp.font || '', size: round(size, 1),
      bold: !!tp.bold, italic: !!tp.italic, underline: !!tp.underline,
      color: tp.color || '', align: p.align || 'left',
      before: round(p.before ?? 0, 1), after: round(p.after ?? 0, 1),
      lineHeight: p.lineHeight ? Math.round(p.lineHeight) : p.lineExact ? Math.round(p.lineExact / (size * SINGLE_LINE) * 100) : 100,
      indent: round(p.indent || 0, 1), firstLine: round(p.firstLine || 0, 1), right: round(p.indentRight || 0, 1),
      spacing: round(tp.spacing || 0, 2), smallCaps: !!tp.smallCaps, allCaps: !!tp.caps,
      border: p.border || '', borderColor: p.border ? p.borderColor || '' : '', shading: p.background || '', contextual: !!p.contextual,
    };
    this.styleSet.set(style);
    this.styleMap.set(name, { tag: style.headingLevel ? `H${style.headingLevel}` : 'P', id: ourId, name });
  }

  paragraphStyle(styleName, outlineLevel) {
    const named = this.namedStyle(styleName);
    const name = named?.name || this.normalName;
    if (outlineLevel) {
      const level = Math.min(6, outlineLevel);
      if (!this.headingsTaken.has(level) && name) {
        this.headingsTaken.add(level);
        this.setStyle(`heading${level}`, name);
      }
      return { tag: `H${level}`, id: `heading${level}`, name };
    }
    if (!name) return { tag: 'P', id: 'normal', name: null };
    if (this.styleMap.has(name)) {
      const mapped = this.styleMap.get(name);
      // the styles of notes, headers and footers apply there by themselves
      return ['footnoteText', 'endnoteText', 'header', 'footer'].includes(mapped.id) ? { tag: 'P', id: 'normal', name } : mapped;
    }
    const lower = (named?.display || name).toLowerCase();
    if (PLAIN_STYLES.has(lower) || PLAIN_STYLES.has(name.toLowerCase())) {
      const plain = { tag: 'P', id: 'normal', name };
      this.styleMap.set(name, plain);
      return plain;
    }
    // WordSpace's own styles keep their id ("WS_custom1")
    const ourId = /^WS_[A-Za-z0-9_-]+$/.test(name) && !this.styleSet.get(name.slice(3)) ? name.slice(3, 43) : `o-${name.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || 'style'}`;
    if (this.styleSet.styles.length < 200) {
      this.setStyle(ourId, name);
      return this.styleMap.get(name);
    }
    return { tag: 'P', id: 'normal', name };
  }

  // ---- blocks -------------------------------------------------------------

  async blocks(container, out, depth, context) {
    if (depth > MAX_DEPTH) return;
    for (const node of container.children) {
      this.count();
      switch (node.localName) {
        case 'p': case 'h':
          for (const e of await this.paragraph(node, depth, context)) out.append(e);
          break;
        case 'list':
          await this.list(node, out, depth, context, 0, null);
          break;
        case 'table':
          if (node.namespaceURI?.includes('table')) {
            const table = await this.table(node, depth, context);
            if (table) out.append(table);
          }
          break;
        case 'section': case 'index-body': case 'deletion': case 'change-start':
          if (node.localName === 'deletion') break;
          if (node.localName === 'section' && depth === 0 && context.main) {
            // A section with text columns becomes a container (columns.js).
            const name = attr(node, 'style-name');
            const style = this.automatic.get(`section:${name}`) || this.styles.get(`section:${name}`);
            const props = style ? child(style.raw, 'section-properties') : null;
            const def = columnsFromOdt(child(props, 'columns'), (e, n) => attr(e, n));
            if (def) {
              def.balance = attr(props, 'dont-balance-text-columns') !== 'true';
              const div = el('div');
              div.className = 'ws-columns';
              div.dataset.columns = columnsToString(def);
              await this.blocks(node, div, 0, context);
              if (div.firstChild) out.append(div);
              break;
            }
          }
          await this.blocks(node, out, depth + 1, context);
          break;
        case 'table-of-content': case 'alphabetical-index': case 'illustration-index': case 'table-index':
        case 'object-index': case 'user-index': case 'bibliography':
          await this.blocks(child(node, 'index-body') || node, out, depth + 1, context);
          break;
        case 'soft-page-break':
        default:
          break;
      }
    }
  }

  async paragraph(node, depth, context, inList = false) {
    const styleName = attr(node, 'style-name');
    const isHeading = node.localName === 'h';
    let outline = 0;
    if (isHeading) {
      outline = parseInt(attr(node, 'outline-level') || '0', 10) || this.resolve('paragraph', styleName).outline || 1;
    }
    const st = this.paragraphStyle(styleName, isHeading && !inList ? outline : 0);
    if (this.firstMaster === undefined && !context.inNote) this.firstMaster = this.style('paragraph', styleName)?.masterPage || null;
    const element = el(inList ? 'p' : st.tag);
    if (st.id !== 'normal' && !/^heading\d$/.test(st.id) && !(inList && st.id === 'listParagraph')) element.dataset.style = st.id;
    // direct formatting: the properties of the automatic style (and of named styles between it and the paragraph's style)
    const auto = this.style('paragraph', styleName);
    const direct = auto && auto.auto ? auto.para : {};
    const autoText = auto && auto.auto ? auto.text : {};
    const s = element.style;
    if (direct.align) s.textAlign = direct.align;
    if (direct.before !== undefined) s.marginTop = `${round(direct.before)}pt`;
    if (direct.after !== undefined) s.marginBottom = `${round(direct.after)}pt`;
    if (direct.lineHeight) s.lineHeight = String(round(direct.lineHeight * SINGLE_LINE / 100, 3));
    else if (direct.lineExact) s.lineHeight = `${round(direct.lineExact)}pt`;
    if (direct.indent !== undefined && !inList) s.marginLeft = `${round(direct.indent)}pt`;
    if (direct.firstLine !== undefined && !inList) s.textIndent = `${round(direct.firstLine)}pt`;
    if (direct.background) s.backgroundColor = direct.background;
    let target = element;
    const span = spanFor(autoText, {});
    if (span) {
      element.append(span);
      target = span;
    }
    await this.inline(node, target, element, depth, context);
    if (!element.textContent && !element.querySelector('img, sup')) element.replaceChildren(el('br'));
    else if (element.lastChild?.nodeName === 'BR') element.append(el('br'));
    const out = [element];
    // a paragraph made only of a frame with a picture: the picture alone
    const pageBreak = direct.pageBreakBefore || (auto && !auto.auto && auto.para.pageBreakBefore);
    if (pageBreak && !inList && !context.inNote) {
      const hr = el('hr');
      hr.className = 'ws-page-break';
      out.unshift(hr);
    }
    if (direct.pageBreakAfter && !inList && !context.inNote) {
      const hr = el('hr');
      hr.className = 'ws-page-break';
      out.push(hr);
    }
    return out;
  }

  // The text of a paragraph or span. "para" is the paragraph element (frames go there).
  async inline(container, out, para, depth, context) {
    if (depth > MAX_DEPTH + 16) return;
    for (const node of container.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        // white space is collapsed in ODF; <text:s> stands for extra spaces
        const text = node.data.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/[ \t\r\n]+/g, ' ');
        if (!text) continue;
        if (context.main && this.openComments.length) {
          const span = el('span');
          span.dataset.comment = String(this.openComments[0].id);
          span.append(text);
          out.append(span);
        } else out.append(text);
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      this.count();
      switch (node.localName) {
        case 's': {
          const n = Math.max(1, Math.min(MAX_REPEAT, parseInt(attr(node, 'c') || '1', 10) || 1));
          // a normal space first when the text before does not end with one
          const before = para.textContent;
          const free = before && !/[ \u00a0]$/.test(before) && node.nextSibling;
          out.append(free ? ` ${'\u00a0'.repeat(n - 1)}` : '\u00a0'.repeat(n));
          break;
        }
        case 'tab': {
          const tab = el('span');
          tab.style.whiteSpace = 'pre';
          tab.textContent = '\t';
          out.append(tab);
          break;
        }
        case 'line-break':
          out.append(el('br'));
          break;
        case 'span': {
          const style = this.style('text', attr(node, 'style-name'));
          // a named text style (directly or as the parent of the automatic style) is a character style
          const namedText = style && !style.auto ? style.name : style?.parent || null;
          const charStyle = this.characterStyle(namedText);
          const props = !style ? {} : charStyle ? (style.auto ? style.text : {}) : this.resolve('text', style.name).text;
          if (props.hidden) break;
          let span = spanFor(props, {});
          if (charStyle) {
            span ||= el('span');
            span.dataset.style = charStyle;
          }
          if (span) {
            out.append(span);
            await this.inline(node, span, para, depth + 1, context);
          } else {
            await this.inline(node, out, para, depth + 1, context);
          }
          break;
        }
        case 'a': {
          const href = attr(node, 'href');
          if (href && !href.startsWith('../')) {
            const a = el('a');
            a.setAttribute('href', href);
            out.append(a);
            await this.inline(node, a, para, depth + 1, context);
          } else {
            await this.inline(node, out, para, depth + 1, context);
          }
          break;
        }
        case 'note': {
          if (context.inNote) break;
          const kind = attr(node, 'note-class') === 'endnote' ? 'end' : 'foot';
          const holder = el('div');
          await this.blocks(child(node, 'note-body') || node, holder, depth + 1, { inNote: true });
          out.append(createMark(kind, holder.innerHTML));
          break;
        }
        case 'page-number':
          out.append('{PAGE}');
          break;
        case 'page-count':
          out.append('{PAGES}');
          break;
        case 'frame': {
          const img = await this.frame(node);
          if (img) out.append(img);
          break;
        }
        case 'soft-page-break': case 'bookmark': case 'bookmark-start': case 'bookmark-end': case 'reference-mark':
        case 'annotation':
          if (context.main) this.annotation(node, out);
          break;
        case 'annotation-end': {
          const comment = this.commentNames.get(attr(node, 'name'));
          this.openComments = this.openComments.filter((c) => c !== comment);
          break;
        }
        case 'change': case 'change-start': case 'change-end': case 'note-citation':
          break;
        case 'ruby':
          await this.inline(child(node, 'ruby-base') || node, out, para, depth + 1, context);
          break;
        default:
          // fields and other inline elements: their text (e.g. dates, chapter names)
          await this.inline(node, out, para, depth + 1, context);
          break;
      }
    }
  }

  async frame(node) {
    const image = child(node, 'image');
    if (!image) {
      // a text box: its first picture, if any
      const box = child(node, 'text-box');
      const inner = box ? box.getElementsByTagNameNS('*', 'frame')[0] : null;
      return inner ? this.frame(inner) : null;
    }
    let bytes = null;
    let type = null;
    const href = attr(image, 'href');
    if (href && !/^[a-z]+:/i.test(href)) {
      const path = href.replace(/^\.\//, '');
      const ext = path.split('.').pop().toLowerCase();
      type = PICTURE_TYPES[ext];
      const name = this.zip.find(path);
      if (!type || name === null) return null;
      if (this.zip.entries.get(name).size > MAX_PICTURE) return null;
      bytes = await this.zip.read(name);
    } else {
      const data = child(image, 'binary-data');
      if (!data) return null;
      const text = data.textContent.replace(/\s+/g, '');
      if (text.length > MAX_PICTURE * 1.4) return null;
      try {
        bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
      } catch {
        return null;
      }
      type = bytes[0] === 0x89 ? 'image/png' : bytes[0] === 0xff ? 'image/jpeg' : bytes[0] === 0x47 ? 'image/gif' : null;
      if (!type) return null;
    }
    if (++this.pictures > 2000) return null;
    const img = el('img');
    img.setAttribute('src', `data:${type};base64,${base64(bytes)}`);
    const w = lengthPt(attr(node, 'width'));
    const h = lengthPt(attr(node, 'height'));
    if (w && w > 0 && w < 15000) img.setAttribute('width', String(Math.round(w / PX_PT)));
    if (h && h > 0 && h < 15000) img.setAttribute('height', String(Math.round(h / PX_PT)));
    const anchor = attr(node, 'anchor-type');
    if (anchor && anchor !== 'as-char') {
      const gs = this.style('graphic', attr(node, 'style-name'));
      const gp = child(gs?.raw, 'graphic-properties');
      const wrap = attr(gp, 'wrap');
      if (wrap && wrap !== 'none' && wrap !== 'run-through') {
        img.dataset.wrap = attr(gp, 'horizontal-pos') === 'right' || wrap === 'left' ? 'right' : 'left';
      }
    }
    const title = child(node, 'desc') || child(node, 'title');
    if (title?.textContent) img.setAttribute('alt', title.textContent.slice(0, 2000));
    return img;
  }

  // ---- lists --------------------------------------------------------------

  // A list style as a list definition (lists.js).
  listDefinition(styleLevels) {
    return definitionToString(Array.from({ length: MAX_LEVELS }, (_, level) => {
      const info = styleLevels.get(level);
      const d = defaultLevel(level, !info || !info.ordered);
      if (!info) return d;
      const indent = info.margin ?? d.indent;
      const pos = info.textIndent !== null && info.textIndent !== undefined ? indent + info.textIndent : d.pos;
      const common = { start: info.start ?? 1, pos, indent, follow: info.follow, align: info.align, font: info.font, bold: info.bold,
        italic: info.italic, color: info.color };
      if (!info.ordered && !info.none) return cleanLevel({ ...d, ...common, format: 'bullet', text: info.bullet, picture: info.picture || '' }, level);
      if (info.none) return cleanLevel({ ...d, ...common, format: 'none', text: `${info.prefix}${info.suffix}` }, level);
      const shown = Math.max(1, Math.min(level + 1, info.display || 1));
      const numbers = Array.from({ length: shown }, (_, i) => `%${level + 2 - shown + i}`).join('.');
      const restart = info.restart !== null && info.restart !== undefined && info.restart !== '' ? Number(info.restart) : level;
      return cleanLevel({ ...d, ...common, format: info.format, text: `${info.prefix}${numbers}${info.suffix}`, legal: false, restart }, level);
    }));
  }

  // The pictures of the picture bullets of a list style (once).
  async listPictures(levels) {
    for (const info of levels.values()) {
      if (!info.image || info.picture !== undefined) continue;
      info.picture = '';
      const href = attr(info.image, 'href');
      let bytes = null;
      try {
        if (href && !/^[a-z]+:/i.test(href)) {
          const name = this.zip.find(href.replace(/^\.\//, ''));
          if (name !== null && this.zip.entries.get(name).size <= 140000) bytes = await this.zip.read(name);
        } else {
          const data = child(info.image, 'binary-data');
          const text = data ? data.textContent.replace(/\s+/g, '') : '';
          if (text && text.length <= 190000) bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
        }
      } catch {
        bytes = null;
      }
      if (!bytes) continue;
      const type = bytes[0] === 0x89 ? 'image/png' : bytes[0] === 0xff ? 'image/jpeg' : bytes[0] === 0x47 ? 'image/gif' : null;
      if (type) info.picture = `data:${type};base64,${base64(bytes)}`;
    }
  }

  async list(node, out, depth, context, level, inherited) {
    if (depth > MAX_DEPTH || level > 9) return;
    const styleName = attr(node, 'style-name') || inherited || this.listStyleOfFirstParagraph(node);
    const info = this.listStyles.get(styleName)?.get(level) || { ordered: false, bullet: '•' };
    const list = el(info.ordered ? 'ol' : 'ul');
    if (level === 0 && this.listStyles.has(styleName)) {
      await this.listPictures(this.listStyles.get(styleName));
      list.dataset.list = this.listDefinition(this.listStyles.get(styleName));
      if (attr(node, 'continue-numbering') === 'true' || attr(node, 'continue-list')) list.setAttribute('data-continue', '');
    }
    if (info.ordered) {
      list.style.listStyleType = info.format;
      const key = `${styleName}:${level}`;
      const cont = attr(node, 'continue-numbering') === 'true' || attr(node, 'continue-list');
      const done = cont ? this.listCounters.get(key) || 0 : 0;
      const start = info.start + done;
      if (start !== 1) list.setAttribute('start', String(start));
      if (!cont) this.listCounters.set(key, 0);
      if (info.display > 1 && level > 0) list.classList.add('ml-legal');
    } else {
      const b = info.bullet;
      list.style.listStyleType = b === '◦' || b === 'o' || b === '○' ? 'circle' : b === '▪' || b === '■' || b === '' ? 'square' : 'disc';
      if (b === '–' || b === '-' || b === '—') list.className = 'dash';
    }
    for (const item of node.children) {
      this.count();
      if (item.localName !== 'list-item' && item.localName !== 'list-header') continue;
      const li = el('li');
      const startOverride = attr(item, 'start-value');
      if (startOverride && /^\d{1,5}$/.test(startOverride) && info.ordered) li.setAttribute('value', startOverride);
      for (const c of item.children) {
        if (c.localName === 'p' || c.localName === 'h') {
          const [p] = (await this.paragraph(c, depth + 1, context, true)).filter((e) => e.nodeName !== 'HR');
          if (!li.firstChild) {
            for (const prop of ['text-align', 'margin-top', 'margin-bottom', 'line-height']) {
              const v = p.style.getPropertyValue(prop);
              if (v) li.style.setProperty(prop, v);
            }
            if (p.dataset.style) li.dataset.style = p.dataset.style;
            while (p.firstChild) li.append(p.firstChild);
          } else {
            li.append(p);
          }
        } else if (c.localName === 'list') {
          if (!li.firstChild) li.append(el('br'));
          await this.list(c, li, depth + 1, context, level + 1, styleName);
        } else if (c.localName === 'table') {
          const table = await this.table(c, depth + 1, context);
          if (table) li.append(table);
        }
      }
      if (!li.firstChild) li.append(el('br'));
      list.append(li);
      if (info.ordered) {
        const key = `${styleName}:${level}`;
        this.listCounters.set(key, (this.listCounters.get(key) || 0) + 1);
      }
    }
    if (list.children.length) out.append(list);
  }

  listStyleOfFirstParagraph(node) {
    const p = node.getElementsByTagNameNS('*', 'p')[0] || node.getElementsByTagNameNS('*', 'h')[0];
    return p ? this.resolve('paragraph', attr(p, 'style-name')).listStyle : null;
  }

  // ---- tables -------------------------------------------------------------

  async table(node, depth, context) {
    if (depth > MAX_DEPTH) return null;
    const table = el('table');
    table.style.borderCollapse = 'collapse';
    const ts = this.style('table', attr(node, 'style-name'));
    const tp = child(ts?.raw, 'table-properties');
    const width = lengthPt(attr(tp, 'width'));
    const rel = attr(tp, 'rel-width');
    if (rel && rel.endsWith('%')) table.style.width = rel;
    else if (width) table.style.width = `${Math.round(width / PX_PT)}px`;
    if (attr(tp, 'align') === 'center') {
      table.style.marginLeft = 'auto';
      table.style.marginRight = 'auto';
    }
    const columns = [];
    const rows = [];
    const collect = (parent, header) => {
      for (const c of parent.children) {
        if (c.localName === 'table-column') {
          const n = Math.min(MAX_REPEAT, parseInt(attr(c, 'number-columns-repeated') || '1', 10) || 1);
          const cs = this.style('table-column', attr(c, 'style-name'));
          const w = lengthPt(attr(child(cs?.raw, 'table-column-properties'), 'column-width'));
          for (let i = 0; i < n && columns.length < 1000; i++) columns.push(w ? w / PX_PT : 0);
        } else if (c.localName === 'table-columns' || c.localName === 'table-column-group') {
          collect(c, header);
        } else if (c.localName === 'table-header-rows') {
          collect(c, true);
        } else if (c.localName === 'table-rows' || c.localName === 'table-row-group') {
          collect(c, header);
        } else if (c.localName === 'table-row') {
          const n = Math.min(rows.length > 0 && !c.textContent.trim() ? 50 : MAX_REPEAT, parseInt(attr(c, 'number-rows-repeated') || '1', 10) || 1);
          for (let i = 0; i < n && rows.length < 10000; i++) rows.push({ node: c, header });
        }
      }
    };
    collect(node, false);
    if (!rows.length) return null;
    const thead = el('thead');
    const tbody = el('tbody');
    for (const { node: r, header } of rows) {
      this.count();
      const tr = el('tr');
      const rs = this.style('table-row', attr(r, 'style-name'));
      const rp = child(rs?.raw, 'table-row-properties');
      const h = lengthPt(attr(rp, 'row-height') || attr(rp, 'min-row-height'));
      if (h) tr.style.height = `${Math.round(h / PX_PT)}px`;
      let column = 0;
      for (const c of r.children) {
        if (c.localName === 'covered-table-cell') {
          column += Math.min(MAX_REPEAT, parseInt(attr(c, 'number-columns-repeated') || '1', 10) || 1);
          continue;
        }
        if (c.localName !== 'table-cell') continue;
        const repeat = Math.min(c.children.length ? 1 : 64, parseInt(attr(c, 'number-columns-repeated') || '1', 10) || 1);
        for (let i = 0; i < repeat; i++) {
          const td = el('td');
          const colSpan = Math.max(1, Math.min(1000, parseInt(attr(c, 'number-columns-spanned') || '1', 10) || 1));
          const rowSpan = Math.max(1, Math.min(10000, parseInt(attr(c, 'number-rows-spanned') || '1', 10) || 1));
          if (colSpan > 1) td.colSpan = colSpan;
          if (rowSpan > 1) td.rowSpan = rowSpan;
          this.cellStyle(td, this.style('table-cell', attr(c, 'style-name')));
          const w = columns.slice(column, column + colSpan).reduce((a, b) => a + b, 0);
          if (w > 0) td.style.width = `${Math.round(w)}px`;
          await this.blocks(c, td, depth + 1, context);
          if (!td.firstChild) td.append(el('p'));
          tr.append(td);
          column += colSpan;
        }
      }
      (header && !tbody.rows.length ? thead : tbody).append(tr);
    }
    if (thead.rows.length) table.append(thead);
    table.append(tbody);
    return table;
  }

  cellStyle(td, style) {
    const cp = child(style?.raw, 'table-cell-properties');
    const s = td.style;
    if (!cp) {
      s.border = 'none';
      return;
    }
    const bg = attr(cp, 'background-color');
    if (bg && bg !== 'transparent' && color(bg)) s.backgroundColor = color(bg);
    const va = attr(cp, 'vertical-align');
    if (va === 'middle') s.verticalAlign = 'middle';
    else if (va === 'bottom') s.verticalAlign = 'bottom';
    const all = attr(cp, 'border');
    for (const side of ['top', 'right', 'bottom', 'left']) {
      const v = attr(cp, `border-${side}`) || all;
      s.setProperty(`border-${side}`, cssBorder(v));
    }
  }

  // ---- page setup, headers and footers ------------------------------------

  async pageSetup(stylesRoot) {
    const page = defaultPage();
    const hf = defaultHeaderFooter();
    const masters = children(child(stylesRoot, 'master-styles'), 'master-page');
    // the master page of the first paragraph, else "Standard", else the first
    const master = masters.find((m) => attr(m, 'name') === this.firstMaster) || masters.find((m) => attr(m, 'name') === 'Standard') || masters[0];
    if (!master) return { page, hf };
    const layout = this.styles.get(`page-layout:${attr(master, 'page-layout-name')}`)?.raw;
    const lp = child(layout, 'page-layout-properties');
    if (lp) {
      const w = lengthPt(attr(lp, 'page-width'));
      const h = lengthPt(attr(lp, 'page-height'));
      const mm = (pt) => Math.round(pt * 25.4 / 72 * 10) / 10;
      if (w && h) {
        const [wm, hm] = [mm(w), mm(h)];
        page.orientation = attr(lp, 'print-orientation') === 'landscape' || wm > hm ? 'landscape' : 'portrait';
        const [a, b] = wm < hm ? [wm, hm] : [hm, wm];
        const known = Object.entries(PAPER_SIZES).find(([, [pw, ph]]) => Math.abs(pw - a) < 1.5 && Math.abs(ph - b) < 1.5);
        if (known) page.size = known[0];
        else {
          page.size = 'Custom';
          page.width = wm;
          page.height = hm;
        }
      }
      const margins = {};
      for (const side of ['top', 'bottom', 'left', 'right']) {
        const v = lengthPt(attr(lp, `margin-${side}`));
        if (v !== null) margins[side] = v * 25.4 / 72;
      }
      // the header and footer are inside the margins in ODF: the text starts below them
      for (const [part, side] of [['header-style', 'top'], ['footer-style', 'bottom']]) {
        const hp = child(child(layout, part), 'header-footer-properties');
        if (hp && margins[side] !== undefined && master.getElementsByTagNameNS('*', side === 'top' ? 'header' : 'footer').length) {
          const height = lengthPt(attr(hp, 'min-height')) || 0;
          const gap = lengthPt(attr(hp, side === 'top' ? 'margin-bottom' : 'margin-top')) || 0;
          margins[side] += (height + gap) * 25.4 / 72;
        }
      }
      for (const [side, v] of Object.entries(margins)) page.margins[side] = Math.max(0, Math.min(200, Math.round(v * 10) / 10));
      const fmt = PAGE_FORMATS[attr(lp, 'num-format') || ''];
      if (fmt) hf.numberFormat = fmt;
    }
    for (const part of ['header', 'footer']) {
      for (const [element, kind] of [[part, 'primary'], [`${part}-first`, 'first'], [`${part}-left`, 'even']]) {
        const node = child(master, element);
        if (!node || attr(node, 'display') === 'false') continue;
        const holder = el('div');
        await this.blocks(node, holder, 1, { inNote: true });
        if (!holder.textContent.trim() && !holder.querySelector('img')) continue;
        hf[part][kind] = holder.innerHTML;
        if (kind === 'first') hf.differentFirstPage = true;
        if (kind === 'even') hf.differentOddEven = true;
      }
    }
    return { page, hf };
  }
}

// A CSS border from an ODF border ("0.5pt solid #000000", "none").
function cssBorder(v) {
  if (!v || v === 'none' || v === 'hidden') return 'none';
  const width = /([0-9.]+(?:pt|mm|cm|in|px))/.exec(v);
  const style = /(double|dotted|dashed|solid)/.exec(v);
  const c = /#[0-9a-fA-F]{6}/.exec(v);
  const pt = width ? lengthPt(width[1]) : 0.75;
  const px = Math.max(1, Math.round(pt / PX_PT));
  return `${style?.[1] === 'double' ? Math.max(3, px) : px}px ${style?.[1] || 'solid'} ${c ? c[0].toLowerCase() : '#000000'}`;
}

// A span with character properties (null if there are none).
function spanFor(p, base) {
  const span = el('span');
  const s = span.style;
  const differs = (key) => p[key] !== undefined && p[key] !== base[key];
  if (differs('bold')) s.fontWeight = p.bold ? 'bold' : 'normal';
  if (differs('italic')) s.fontStyle = p.italic ? 'italic' : 'normal';
  const deco = [];
  if (p.underline) deco.push('underline');
  if (p.strike) deco.push('line-through');
  if (deco.length) s.textDecorationLine = deco.join(' ');
  else if (p.underline === false || p.strike === false) s.textDecorationLine = 'none';
  if (differs('size')) s.fontSize = `${round(p.size, 1)}pt`;
  else if (p.sizePercent && p.sizePercent !== 100 && !p.vertAlign) s.fontSize = `${round(p.sizePercent / 100, 3)}em`;
  if (differs('font')) s.fontFamily = /[\s,]/.test(p.font) ? `"${p.font.replace(/"/g, '')}"` : p.font;
  if (p.color) s.color = p.color;
  if (p.background && p.background !== 'transparent') s.backgroundColor = p.background;
  if (p.vertAlign === 'super') s.verticalAlign = 'super';
  else if (p.vertAlign === 'sub') s.verticalAlign = 'sub';
  if (p.vertAlign === 'super' || p.vertAlign === 'sub') s.fontSize = s.fontSize || 'smaller';
  if (p.smallCaps) s.fontVariant = 'small-caps';
  if (p.caps) s.textTransform = 'uppercase';
  if (p.spacing) s.letterSpacing = `${round(p.spacing)}pt`;
  return span.getAttribute('style') ? span : null;
}

const HEADING_NAMES = /^(heading|überschrift|berschrift|titre|titolo|kop|título|titulo|encabezado)[\s_]*(?:_20_)?([1-6])$/i;

function headingLevel(s) {
  const m = HEADING_NAMES.exec(s.display.trim()) || HEADING_NAMES.exec(s.name.replace(/_20_/g, ' ').trim());
  return m ? Number(m[2]) : 0;
}

// Reads an .odt file. Returns {html, page, hf, styles, noteFormats, extras}.
export async function parseOdt(bytes) {
  let zip;
  try {
    zip = new ZipReader(bytes);
  } catch {
    throw err();
  }
  if (!zip.has('content.xml')) throw err();
  const manifest = await zip.text('META-INF/manifest.xml');
  if (manifest && /encryption-data/.test(manifest)) throw new FormatError(t('The OpenDocument file is damaged or uses unsupported features.'));
  const mimetype = zip.has('mimetype') ? (await zip.text('mimetype')).trim() : '';
  if (mimetype && !/opendocument\.text/.test(mimetype)) throw err();
  return new OdtReader(zip).read();
}
