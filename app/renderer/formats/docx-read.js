// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// Reading Word documents (.docx, Office Open XML). The parts are read from the ZIP archive:
// document.xml (text, tables, pictures, page setup), styles.xml (paragraph and character
// styles), numbering.xml (lists), footnotes.xml and endnotes.xml, the headers and footers,
// settings.xml and the pictures in word/media. The result is HTML in WordSpace's subset with
// the page setup, headers and footers, note formats and paragraph styles.
//
// The file is never trusted: the nesting depth, the number of elements and the size of the
// pictures are limited, links are checked by the sanitizer, and nothing is loaded from outside.

import { columnsFromDocx, wrapSections } from '../columns.js';
import { featuresToCss } from '../typography.js';
import { ZipReader } from './zip.js';
import { defaultHeaderFooter, defaultPage, PAPER_SIZES } from '../pages.js';
import { StyleSet, builtInStyles, blankStyle, builtInIdOf, isBuiltIn, SINGLE_LINE } from '../styles.js';
import { sanitizeFragment } from '../sanitize.js';
import { MAX_LEVELS, cleanLevel, defaultLevel, definitionToString, formatFromDocx, shiftDefinition } from '../lists.js';
import { createMark, defaultNoteFormats } from '../notes.js';
import { FormatError } from './txtp.js';
import { t } from '../i18n.js';

const MAX_DEPTH = 16;
const MAX_ELEMENTS = 2_000_000;
const MAX_PICTURE = 64 * 1024 * 1024;
const TWIP_PX = 1 / 15;       // 1440 twips per inch, 96 px per inch
const TWIP_MM = 25.4 / 1440;
const EMU_PX = 1 / 9525;

const PICTURE_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp' };
const HIGHLIGHT = {
  yellow: '#ffff00', green: '#00ff00', cyan: '#00ffff', magenta: '#ff00ff', blue: '#0000ff', red: '#ff0000',
  darkBlue: '#000080', darkCyan: '#008080', darkGreen: '#008000', darkMagenta: '#800080', darkRed: '#800000',
  darkYellow: '#808000', darkGray: '#808080', lightGray: '#c0c0c0', black: '#000000', white: '#ffffff',
};
// CSS list styles of the list formats (lists.js), for other programs reading the HTML
const NUMBER_FORMATS = {
  decimal: 'decimal', 'decimal-leading-zero': 'decimal-leading-zero', 'lower-alpha': 'lower-alpha', 'upper-alpha': 'upper-alpha',
  'lower-roman': 'lower-roman', 'upper-roman': 'upper-roman',
};
// Styles shown by where the paragraph is (notes, header, footer), not by data-style
const PLAIN_STYLES = new Set(['footnoteText', 'endnoteText', 'header', 'footer']);
const NOTE_FORMATS = { decimal: 'arabic', upperRoman: 'roman', lowerRoman: 'roman', lowerLetter: 'lower', upperLetter: 'upper', chicago: 'symbols' };
const PAGE_FORMATS = { decimal: 'arabic', upperRoman: 'roman', lowerRoman: 'lowerRoman', lowerLetter: 'lower', upperLetter: 'upper' };

// ---------------------------------------------------------------------------
// XML helpers (namespace prefixes are not relied upon: elements and attributes are matched by
// their local name)
// ---------------------------------------------------------------------------

function parseXml(text) {
  if (text === null) return null;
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

function val(el, local) {
  return attr(child(el, local), 'val');
}

function num(value, fallback = null) {
  const n = parseFloat(value);
  return Number.isFinite(n) ? n : fallback;
}

// <w:b/>, <w:b w:val="1|true|on"/> are on; "0", "false", "off" and "none" are off.
function toggle(el, local) {
  const e = child(el, local);
  if (!e) return undefined;
  const v = attr(e, 'val');
  return v === null || !['0', 'false', 'off', 'none'].includes(v);
}

function color(value) {
  return /^[0-9a-fA-F]{6}$/.test(value || '') ? `#${value.toLowerCase()}` : null;
}

function mmRound(v) {
  return Math.round(v * 10) / 10;
}

// ---------------------------------------------------------------------------
// Properties
// ---------------------------------------------------------------------------

// Run properties of a <w:rPr>; only what the element sets.
function runProps(rPr) {
  const p = {};
  if (!rPr) return p;
  const b = toggle(rPr, 'b');
  if (b !== undefined) p.bold = b;
  const i = toggle(rPr, 'i');
  if (i !== undefined) p.italic = i;
  const u = child(rPr, 'u');
  if (u) {
    const v = attr(u, 'val');
    p.underline = v === null ? 'single' : v === 'none' ? 'none' : v;
    const uc = color(attr(u, 'color'));
    if (uc) p.underlineColor = uc;
  }
  const strike = toggle(rPr, 'strike');
  const dstrike = toggle(rPr, 'dstrike');
  if (strike !== undefined || dstrike !== undefined) p.strike = !!(strike || dstrike);
  const va = val(rPr, 'vertAlign');
  if (va) p.vertAlign = va;
  const sz = num(val(rPr, 'sz'));
  if (sz) p.size = sz / 2;
  const fonts = child(rPr, 'rFonts');
  if (fonts) {
    const f = attr(fonts, 'ascii') || attr(fonts, 'hAnsi') || attr(fonts, 'cs') || attr(fonts, 'eastAsia');
    if (f) p.font = f;
    const theme = attr(fonts, 'asciiTheme') || attr(fonts, 'hAnsiTheme');
    if (!f && theme) p.themeFont = theme.startsWith('major') ? 'major' : 'minor';
  }
  const c = child(rPr, 'color');
  if (c) {
    const v = attr(c, 'val');
    p.color = v === 'auto' ? 'auto' : color(v);
  }
  const hl = val(rPr, 'highlight');
  if (hl && HIGHLIGHT[hl]) p.background = HIGHLIGHT[hl];
  const shd = child(rPr, 'shd');
  if (shd && !p.background) {
    const fill = color(attr(shd, 'fill'));
    if (fill) p.background = fill;
  }
  const caps = toggle(rPr, 'caps');
  if (caps !== undefined) p.caps = caps;
  const small = toggle(rPr, 'smallCaps');
  if (small !== undefined) p.smallCaps = small;
  const spacing = num(val(rPr, 'spacing'));
  if (spacing) p.spacing = spacing / 20;
  const vanish = toggle(rPr, 'vanish');
  if (vanish !== undefined) p.hidden = vanish;
  const rStyle = val(rPr, 'rStyle');
  if (rStyle) p.rStyle = rStyle;
  // OpenType features (Word 2010)
  const features = new Map();
  const lig = val(rPr, 'ligatures');
  if (lig) {
    const l = lig.toLowerCase();
    if (l === 'none') features.set('liga', 0).set('clig', 0);
    else {
      if (l.includes('standard') || l === 'all') features.set('liga', 1);
      features.set('clig', l.includes('contextual') || l === 'all' ? 1 : 0);
      if (l.includes('historical') || l === 'all') features.set('hlig', 1);
      if (l.includes('discretional') || l === 'all') features.set('dlig', 1);
    }
  }
  const numForm = val(rPr, 'numForm');
  if (numForm === 'oldStyle') features.set('onum', 1);
  else if (numForm === 'lining') features.set('lnum', 1);
  const numSpacing = val(rPr, 'numSpacing');
  if (numSpacing === 'tabular') features.set('tnum', 1);
  else if (numSpacing === 'proportional') features.set('pnum', 1);
  for (const set of children(child(rPr, 'stylisticSets'), 'styleSet')) {
    const n = num(attr(set, 'id'));
    if (n >= 1 && n <= 20) features.set(`ss${String(n).padStart(2, '0')}`, 1);
  }
  if (child(rPr, 'cntxtAlts')) features.set('calt', 1);
  if (features.size) p.features = featuresToCss(features);
  return p;
}

// Paragraph properties of a <w:pPr>; only what the element sets.
function paraProps(pPr) {
  const p = {};
  if (!pPr) return p;
  const style = val(pPr, 'pStyle');
  if (style) p.style = style;
  const jc = val(pPr, 'jc');
  if (jc) p.align = { left: 'left', start: 'left', center: 'center', right: 'right', end: 'right', both: 'justify', distribute: 'justify' }[jc] || 'left';
  const sp = child(pPr, 'spacing');
  if (sp) {
    const before = num(attr(sp, 'before'));
    const after = num(attr(sp, 'after'));
    if (before !== null && attr(sp, 'beforeAutospacing') !== '1') p.before = before / 20;
    if (after !== null && attr(sp, 'afterAutospacing') !== '1') p.after = after / 20;
    const line = num(attr(sp, 'line'));
    if (line) {
      const rule = attr(sp, 'lineRule') || 'auto';
      if (rule === 'auto') p.lineHeight = Math.round((line / 240) * 100);
      else p.lineExact = line / 20;  // points ("exact" and "atLeast")
    }
  }
  const ind = child(pPr, 'ind');
  if (ind) {
    const left = num(attr(ind, 'left') ?? attr(ind, 'start'));
    if (left !== null) p.indent = left / 20;
    const right = num(attr(ind, 'right') ?? attr(ind, 'end'));
    if (right !== null) p.indentRight = right / 20;
    const first = num(attr(ind, 'firstLine'));
    const hanging = num(attr(ind, 'hanging'));
    if (hanging !== null) p.firstLine = -hanging / 20;
    else if (first !== null) p.firstLine = first / 20;
  }
  const pb = toggle(pPr, 'pageBreakBefore');
  if (pb !== undefined) p.pageBreakBefore = pb;
  const numPr = child(pPr, 'numPr');
  if (numPr) {
    p.numId = val(numPr, 'numId');
    p.level = Math.max(0, Math.min(8, num(val(numPr, 'ilvl'), 0)));
  }
  const outline = num(val(pPr, 'outlineLvl'));
  if (outline !== null && outline < 6) p.outline = outline + 1;
  const shd = child(pPr, 'shd');
  if (shd) {
    const fill = color(attr(shd, 'fill'));
    if (fill) p.background = fill;
  }
  const contextual = toggle(pPr, 'contextualSpacing');
  if (contextual !== undefined) p.contextual = contextual;
  const bdr = child(pPr, 'pBdr');
  if (bdr) {
    const on = (side) => { const b = child(bdr, side); return b && !['nil', 'none'].includes(attr(b, 'val')) ? b : null; };
    const top = on('top'), bottom = on('bottom'), left = on('left') || on('start'), right = on('right') || on('end');
    p.border = top && bottom && left && right ? 'box' : top && bottom ? 'top-bottom' : bottom ? 'bottom' : '';
    const c = color(attr(bottom || top || left || right, 'color'));
    if (c) p.borderColor = c;
  }
  p.runProps = runProps(child(pPr, 'rPr'));
  return p;
}

// ---------------------------------------------------------------------------
// The reader
// ---------------------------------------------------------------------------

class DocxReader {
  constructor(zip) {
    this.zip = zip;
    this.elements = 0;
    this.styles = new Map();       // id -> {type, name, basedOn, pPr, rPr, isDefault}
    this.defaults = { r: {}, p: {} };
    this.numbering = new Map();    // numId -> {abstract, overrides}
    this.abstracts = new Map();    // abstractNumId -> Map(level -> {format, text, start})
    this.listCounters = new Map(); // `${numId}:${level}` -> items so far
    this.notes = { foot: new Map(), end: new Map() };
    this.styleMap = new Map();     // Word style id -> {tag, id}
    this.headingsTaken = new Set();
    this.builtInTaken = new Set();
    this.stylesRoot = null;
    this.styleSet = new StyleSet();
    this.themeFonts = { major: '', minor: '' };
    this.rels = new Map();
    this.comments = new Map();     // Word comment id -> {id, author, date, text, done, parent}
    this.openComments = [];        // ids of the comments whose range is open (main text only)
    this.runCount = 0;
    this.lastStart = null;
    this.repliesKnown = false;     // commentsExtended.xml gives the replies
  }

  // comments.xml and commentsExtended.xml (replies and "done")
  async readComments(part, extendedPart) {
    if (!part) return;
    const root = parseXml(await this.zip.text(part));
    if (!root) return;
    const byPara = new Map();
    let n = 0;
    for (const c of children(root, 'comment')) {
      if (++n > 10000) break;
      const id = attr(c, 'id');
      const paragraphs = children(c, 'p');
      const text = paragraphs.map((p) => [...p.getElementsByTagNameNS('*', '*')]
        .map((e) => (e.localName === 't' ? e.textContent : e.localName === 'tab' ? '\t' : e.localName === 'br' ? '\n' : ''))
        .join('')).join('\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
      const comment = { id: this.comments.size + 1, author: attr(c, 'author') || '', date: attr(c, 'date') || '', text, done: false, parent: 0 };
      this.comments.set(id, comment);
      const last = paragraphs[paragraphs.length - 1];
      const paraId = last && attr(last, 'paraId');
      if (paraId) byPara.set(paraId.toUpperCase(), comment);
    }
    const ext = extendedPart ? parseXml(await this.zip.text(extendedPart)) : null;
    this.repliesKnown = children(ext, 'commentEx').some((e) => attr(e, 'paraIdParent'));
    for (const e of children(ext, 'commentEx')) {
      const comment = byPara.get((attr(e, 'paraId') || '').toUpperCase());
      if (!comment) continue;
      comment.done = attr(e, 'done') === '1';
      const parent = byPara.get((attr(e, 'paraIdParent') || '').toUpperCase());
      if (parent && parent !== comment && !parent.parent) comment.parent = parent.id;
    }
  }

  // The comment of the text at the current position (a comment, not a reply).
  activeComment() {
    for (const id of this.openComments) {
      const c = this.comments.get(id);
      if (c && !c.parent) return c.id;
    }
    return 0;
  }

  commentMark(node) {
    const name = node.localName;
    if (name !== 'commentRangeStart' && name !== 'commentRangeEnd') return false;
    const id = attr(node, 'id');
    if (name === 'commentRangeStart') {
      // Two comments on the same text without reply information: the second answers the first.
      const before = this.lastStart;
      const comment = this.comments.get(id);
      const first = before && this.comments.get(before.id);
      if (comment && first && before.runs === this.runCount && !comment.parent && !first.parent && comment !== first &&
        this.openComments.includes(before.id) && !this.repliesKnown) {
        // the older one is the comment
        if (comment.date && first.date && comment.date < first.date) first.parent = comment.id;
        else comment.parent = first.id;
      }
      this.lastStart = { id, runs: this.runCount };
      if (!this.openComments.includes(id)) this.openComments.push(id);
    } else this.openComments = this.openComments.filter((x) => x !== id);
    return true;
  }

  count() {
    if (++this.elements > MAX_ELEMENTS) throw new FormatError(t('The Word document is damaged or uses unsupported features.'));
  }

  async rels_(part) {
    const dir = part.slice(0, part.lastIndexOf('/') + 1);
    const name = `${dir}_rels/${part.slice(dir.length)}.rels`;
    const root = parseXml(await this.zip.text(name));
    const map = new Map();
    if (!root) return map;
    for (const r of children(root, 'Relationship')) {
      const external = attr(r, 'TargetMode') === 'External';
      let target = attr(r, 'Target') || '';
      if (!external) target = resolvePath(dir, target);
      map.set(attr(r, 'Id'), { type: attr(r, 'Type') || '', target, external });
    }
    return map;
  }

  async read() {
    // the main part from [Content_Types] / _rels/.rels, normally word/document.xml
    const rootRels = parseXml(await this.zip.text('_rels/.rels'));
    let main = 'word/document.xml';
    for (const r of children(rootRels, 'Relationship')) {
      if ((attr(r, 'Type') || '').endsWith('/officeDocument')) main = resolvePath('', attr(r, 'Target') || main);
    }
    const root = parseXml(await this.zip.text(main));
    if (!root || root.localName !== 'document') throw new FormatError(t('The Word document is damaged or uses unsupported features.'));
    this.rels = await this.rels_(main);
    const target = (suffix) => [...this.rels.values()].find((r) => r.type.endsWith(suffix) && !r.external)?.target;

    await this.readTheme(target('/theme'));
    this.readStyles(parseXml(await this.zip.text(target('/styles') || 'word/styles.xml')));
    const numberingPath = target('/numbering') || 'word/numbering.xml';
    await this.readNumbering(parseXml(await this.zip.text(numberingPath)), numberingPath);
    const settings = parseXml(await this.zip.text(target('/settings') || 'word/settings.xml'));
    this.noteFormats = defaultNoteFormats();
    const footPr = child(settings, 'footnotePr');
    const endPr = child(settings, 'endnotePr');
    if (NOTE_FORMATS[val(footPr, 'numFmt')]) this.noteFormats.foot = NOTE_FORMATS[val(footPr, 'numFmt')];
    if (NOTE_FORMATS[val(endPr, 'numFmt')]) this.noteFormats.end = NOTE_FORMATS[val(endPr, 'numFmt')];

    for (const [kind, suffix] of [['foot', '/footnotes'], ['end', '/endnotes']]) {
      const part = target(suffix);
      if (!part) continue;
      const root = parseXml(await this.zip.text(part));
      if (!root) continue;
      const saved = this.rels;
      this.rels = await this.rels_(part);
      for (const note of children(root, kind === 'foot' ? 'footnote' : 'endnote')) {
        const type = attr(note, 'type');
        if (type && type !== 'normal') continue;
        const holder = document_createElement('div');
        await this.blocks(note, holder, 1, { inNote: true });
        // the space after the number of the note
        const walker = document.createTreeWalker(holder, NodeFilter.SHOW_TEXT);
        const first = walker.nextNode();
        if (first) first.data = first.data.replace(/^\s+/, '');
        this.notes[kind].set(attr(note, 'id'), holder.innerHTML);
      }
      this.rels = saved;
    }

    await this.readComments(target('/comments'), target('/commentsExtended'));
    const body = child(root, 'body');
    if (!body) throw new FormatError(t('The Word document is damaged or uses unsupported features.'));
    const holder = document_createElement('div');
    this.sectionEnds = [];
    await this.blocks(body, holder, 0, { main: true });
    this.wrapSections(holder, child(child(body, 'sectPr'), 'cols'));

    // page setup, headers and footers: the last section
    const sectPr = child(body, 'sectPr') || [...body.getElementsByTagNameNS('*', 'sectPr')].pop();
    const page = this.pageSetup(sectPr);
    const hf = await this.headersFooters(sectPr, settings);
    if (sectPr) {
      const fp = child(sectPr, 'footnotePr');
      const ep = child(sectPr, 'endnotePr');
      if (NOTE_FORMATS[val(fp, 'numFmt')]) this.noteFormats.foot = NOTE_FORMATS[val(fp, 'numFmt')];
      if (NOTE_FORMATS[val(ep, 'numFmt')]) this.noteFormats.end = NOTE_FORMATS[val(ep, 'numFmt')];
    }
    const clean = document_createElement('div');
    clean.append(sanitizeFragment(holder.innerHTML));
    return {
      html: clean.innerHTML || '<p><br></p>', page, hf, styles: this.styleSet, noteFormats: this.noteFormats, extras: [],
      comments: [...this.comments.values()],
    };
  }

  async readTheme(part) {
    if (!part) return;
    const theme = parseXml(await this.zip.text(part));
    if (!theme) return;
    for (const [key, name] of [['major', 'majorFont'], ['minor', 'minorFont']]) {
      const font = theme.getElementsByTagNameNS('*', name)[0];
      const latin = child(font, 'latin');
      if (latin) this.themeFonts[key] = attr(latin, 'typeface') || '';
    }
  }

  // ---- styles -------------------------------------------------------------

  readStyles(root) {
    this.stylesRoot = root;
    if (!root) return;
    const defaults = child(root, 'docDefaults');
    this.defaults.r = runProps(child(child(defaults, 'rPrDefault'), 'rPr'));
    this.defaults.p = paraProps(child(child(defaults, 'pPrDefault'), 'pPr'));
    for (const s of children(root, 'style')) {
      const id = attr(s, 'styleId');
      if (!id) continue;
      this.styles.set(id, {
        type: attr(s, 'type'), name: val(s, 'name') || id, basedOn: val(s, 'basedOn'),
        p: paraProps(child(s, 'pPr')), r: runProps(child(s, 'rPr')), isDefault: attr(s, 'default') === '1', quick: !!child(s, 'qFormat'),
      });
    }
    // Normal and the headings become WordSpace's built-in styles.
    const normalId = [...this.styles].find(([, s]) => s.type === 'paragraph' && s.isDefault)?.[0] || 'Normal';
    this.normalId = normalId;
    this.setStyle('normal', normalId);
    for (const [id, s] of this.styles) {
      if (s.type !== 'paragraph' || id === normalId) continue;
      const level = headingLevel(id, s.name, this.resolveParagraphStyle(id).outline);
      if (level && !this.headingsTaken.has(level)) {
        this.headingsTaken.add(level);
        this.setStyle(`heading${level}`, id);
      }
    }
    // the other built-in styles of Word (Title, Quote, Strong, footnote text, ...)
    for (const [id, s] of this.styles) {
      if (this.styleMap.has(id) || (s.type !== 'paragraph' && s.type !== 'character')) continue;
      const ours = builtInIdOf(s.name) || builtInIdOf(id);
      if (!ours || /^heading|^normal$/.test(ours) || this.builtInTaken.has(ours)) continue;
      if (builtInStyles().find((b) => b.id === ours).type !== s.type) continue;
      this.builtInTaken.add(ours);
      this.setStyle(ours, id);
    }
  }

  // The properties of a paragraph style with the styles it is based on.
  resolveParagraphStyle(id, depth = 0) {
    const s = this.styles.get(id);
    if (!s || depth > 20) return { ...this.defaults.p, runProps: { ...this.defaults.r } };
    const base = s.basedOn ? this.resolveParagraphStyle(s.basedOn, depth + 1) : { ...this.defaults.p, runProps: { ...this.defaults.r } };
    const p = { ...base, ...withoutUndefined(s.p), runProps: { ...base.runProps, ...withoutUndefined(s.r) } };
    delete p.style;
    return p;
  }

  resolveCharacterStyle(id, depth = 0) {
    const s = this.styles.get(id);
    if (!s || depth > 20) return {};
    const base = s.basedOn ? this.resolveCharacterStyle(s.basedOn, depth + 1) : {};
    return { ...base, ...withoutUndefined(s.r) };
  }

  // Makes a WordSpace style from a Word paragraph or character style.
  setStyle(ourId, wordId) {
    const s = this.styles.get(wordId);
    const base = builtInStyles().find((b) => b.id === ourId) || blankStyle({ quick: !!s?.quick });
    const name = isBuiltIn(ourId) ? '' : (s?.name || ourId).slice(0, 64);
    if (s?.type === 'character') {
      const r = this.resolveCharacterStyle(wordId);
      const style = blankStyle({
        id: ourId, name, type: 'character', quick: base.quick, size: r.size || 0, after: 0, lineHeight: 100,
        family: this.fontOf(r) || '', bold: !!r.bold, italic: !!r.italic, underline: !!r.underline && r.underline !== 'none',
        color: r.color && r.color !== 'auto' ? r.color : '', spacing: r.spacing || 0, smallCaps: !!r.smallCaps, allCaps: !!r.caps,
        shading: r.background || '', vertAlign: r.vertAlign === 'superscript' ? 'super' : r.vertAlign === 'subscript' ? 'sub' : '',
      });
      this.styleSet.set(style);
      this.styleMap.set(wordId, { tag: 'SPAN', id: ourId, wordId, character: true });
      return;
    }
    const p = this.resolveParagraphStyle(wordId);
    const r = p.runProps;
    const style = {
      ...base,
      id: ourId,
      name,
      type: 'paragraph',
      headingLevel: /^heading\d$/.test(ourId) ? Number(ourId.slice(7)) : 0,
      family: this.fontOf(r) || '',
      size: r.size || 11,
      bold: !!r.bold, italic: !!r.italic, underline: !!r.underline && r.underline !== 'none',
      color: r.color && r.color !== 'auto' ? r.color : '',
      align: p.align || 'left',
      before: p.before ?? 0, after: p.after ?? 0,
      // Word's "auto" 240 is single spacing, like WordSpace's 100 %
      lineHeight: p.lineHeight || (p.lineExact ? Math.round(p.lineExact / ((r.size || 11) * SINGLE_LINE) * 100) : 100),
      indent: p.indent || 0, firstLine: p.firstLine || 0, right: p.indentRight || 0,
      spacing: r.spacing || 0, smallCaps: !!r.smallCaps, allCaps: !!r.caps,
      border: p.border || '', borderColor: p.border ? p.borderColor || '' : '', shading: p.background || '',
      contextual: !!p.contextual,
    };
    this.styleSet.set(style);
    this.styleMap.set(wordId, { tag: style.headingLevel ? `H${style.headingLevel}` : 'P', id: ourId, wordId });
  }

  // Our id of another Word style; WordSpace's own styles keep their id ("WScustom1").
  ourIdOf(wordId) {
    if (/^WS[A-Za-z0-9_-]+$/.test(wordId) && !this.styleSet.get(wordId.slice(2))) return wordId.slice(2, 42);
    return `w-${wordId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || 'style'}`;
  }

  // The WordSpace character style of a Word character style (null: none or one shown by its element).
  characterStyle(wordId) {
    const s = wordId && this.styles.get(wordId);
    if (!s || s.type !== 'character') return null;
    if (!this.styleMap.has(wordId)) {
      if (this.styleSet.styles.length >= 200 || /^DefaultParagraphFont$/i.test(wordId) || /^default paragraph font$/i.test(s.name)) return null;
      this.setStyle(this.ourIdOf(wordId), wordId);
    }
    const id = this.styleMap.get(wordId).id;
    return ['hyperlink', 'footnoteReference', 'endnoteReference'].includes(id) ? null : id;
  }

  // The tag and WordSpace style of a paragraph with the given Word style.
  paragraphStyle(wordId) {
    const id = wordId && this.styles.has(wordId) ? wordId : this.normalId;
    if (this.styleMap.has(id) && !this.styleMap.get(id).character) {
      const mapped = this.styleMap.get(id);
      // the styles of notes, headers and footers apply there by themselves
      return PLAIN_STYLES.has(mapped.id) ? { tag: 'P', id: 'normal', wordId: id } : mapped;
    }
    const level = headingLevel(id, this.styles.get(id)?.name || '', this.resolveParagraphStyle(id).outline);
    if (level) return { tag: `H${level}`, id: `heading${level}`, wordId: id };
    // another style: a style of its own in WordSpace
    const ourId = this.ourIdOf(id);
    if (this.styleSet.styles.length < 200) {
      this.setStyle(ourId, id);
      return this.styleMap.get(id);
    }
    return { tag: 'P', id: 'normal' };
  }

  fontOf(r) {
    if (r.font) return r.font;
    if (r.themeFont) return this.themeFonts[r.themeFont] || '';
    return '';
  }

  // ---- numbering ----------------------------------------------------------

  async readNumbering(root, path) {
    if (!root) return;
    // picture bullets: id -> data URL
    const pictures = new Map();
    const picBullets = children(root, 'numPicBullet');
    if (picBullets.length) {
      const rels = await this.rels_(path);
      for (const pb of picBullets.slice(0, 50)) {
        const blip = pb.getElementsByTagNameNS('*', 'blip')[0];
        const imagedata = pb.getElementsByTagNameNS('*', 'imagedata')[0];
        const id = blip ? attr(blip, 'embed') : imagedata ? attr(imagedata, 'id') : null;
        const rel = id ? rels.get(id) : null;
        if (!rel || rel.external || !this.zip.has(rel.target)) continue;
        const type = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif' }[rel.target.split('.').pop().toLowerCase()];
        const entry = this.zip.entries.get(this.zip.find(rel.target));
        if (!type || entry.size > 140000) continue;
        pictures.set(attr(pb, 'numPicBulletId'), `data:${type};base64,${base64(await this.zip.read(rel.target))}`);
      }
    }
    for (const a of children(root, 'abstractNum')) {
      const levels = new Map();
      for (const lvl of children(a, 'lvl')) {
        const rPr = child(lvl, 'rPr');
        const ind = child(child(lvl, 'pPr'), 'ind');
        const twip = (name) => num(attr(ind, name));
        const left = twip('left') ?? twip('start');
        const hanging = twip('hanging') ?? (twip('firstLine') !== null ? -twip('firstLine') : null);
        const color = attr(child(rPr, 'color'), 'val');
        const size = num(attr(child(rPr, 'sz'), 'val'));
        // Word 2010 writes custom formats ("001, 002, 003, ...") inside mc:AlternateContent
        const choice = child(child(lvl, 'AlternateContent'), 'Choice');
        const numFmt = child(lvl, 'numFmt') || child(choice, 'numFmt');
        const on = (name) => !!child(rPr, name) && !['0', 'false'].includes(attr(child(rPr, name), 'val'));
        const restart = num(val(lvl, 'lvlRestart'));
        levels.set(num(attr(lvl, 'ilvl'), 0), {
          format: formatFromDocx(attr(numFmt, 'val') || 'decimal', attr(numFmt, 'format')), text: val(lvl, 'lvlText') || '', start: num(val(lvl, 'start'), 1),
          picture: pictures.get(val(lvl, 'lvlPicBulletId')) || '',
          italic: on('i'), restart,
          font: attr(child(rPr, 'rFonts'), 'ascii') || attr(child(rPr, 'rFonts'), 'hAnsi') || '',
          align: { center: 'center', right: 'right', end: 'right' }[val(lvl, 'lvlJc')] || 'left',
          follow: { space: 'space', nothing: 'nothing' }[val(lvl, 'suff')] || 'tab',
          legal: !!child(lvl, 'isLgl'),
          bold: !!child(rPr, 'b') && attr(child(rPr, 'b'), 'val') !== '0' && attr(child(rPr, 'b'), 'val') !== 'false',
          color: color && /^[0-9a-f]{6}$/i.test(color) ? `#${color.toLowerCase()}` : '',
          size: size ? size / 2 : 0,
          indent: left !== null ? left / 20 : null,
          hang: hanging !== null ? hanging / 20 : null,
        });
      }
      this.abstracts.set(attr(a, 'abstractNumId'), levels);
    }
    for (const n of children(root, 'num')) {
      const overrides = new Map();
      for (const o of children(n, 'lvlOverride')) {
        const start = num(val(o, 'startOverride'));
        if (start !== null) overrides.set(num(attr(o, 'ilvl'), 0), start);
      }
      this.numbering.set(attr(n, 'numId'), { abstract: val(n, 'abstractNumId'), overrides });
    }
  }

  // The nine levels of a numbering as a list definition (lists.js).
  listDefinition(numId) {
    const n = this.numbering.get(numId);
    const abstract = n ? this.abstracts.get(n.abstract) : null;
    return Array.from({ length: MAX_LEVELS }, (_, level) => {
      const lvl = abstract?.get(level);
      const d = defaultLevel(level, !lvl || lvl.format === 'bullet');
      if (!lvl) return d;
      const format = lvl.format;
      const indent = lvl.indent ?? d.indent;
      const picture = format === 'bullet' ? lvl.picture : '';
      return cleanLevel({
        format, text: picture ? '•' : lvl.text, start: n.overrides.get(level) ?? lvl.start, align: lvl.align, follow: lvl.follow, legal: lvl.legal,
        font: picture ? '' : lvl.font, color: lvl.color, bold: lvl.bold, italic: lvl.italic, size: lvl.size, picture,
        restart: lvl.restart ?? level, indent, pos: indent - (lvl.hang ?? (indent - d.pos >= 0 ? 18 : 0)),
      }, level);
    });
  }

  listLevel(numId, level) {
    const n = this.numbering.get(numId);
    if (!n) return null;
    const lvl = this.abstracts.get(n.abstract)?.get(level);
    if (!lvl) return { format: 'bullet', text: '•', start: 1 };
    return { ...lvl, start: n.overrides.get(level) ?? lvl.start };
  }

  // ---- blocks -------------------------------------------------------------

  // The paragraphs and tables of a container (body, cell, note, header) appended to "out".
  async blocks(container, out, depth, context) {
    if (depth > MAX_DEPTH) return;
    const lists = [];  // open lists: [{level, numId, list, item}]
    const closeLists = () => {
      lists.length = 0;
    };
    for (const node of container.children) {
      this.count();
      const name = node.localName;
      if (context.main && this.commentMark(node)) continue;
      if (name === 'p') {
        const { elements, props } = await this.paragraph(node, depth, context);
        elements.forEach((element, i) => {
          if (i === 0 && props.numId && props.numId !== '0' && element.nodeName === 'P' && this.numbering.has(props.numId)) {
            this.addListItem(lists, element, props, out);
          } else {
            closeLists();
            out.append(element);
          }
        });
        // The end of a section (its properties are in the last paragraph): text columns.
        const sectEnd = context.main && depth === 0 ? child(child(node, 'pPr'), 'sectPr') : null;
        if (sectEnd) {
          closeLists();
          // The empty paragraph that only carries the section break is not part of the text.
          const last = out.lastChild;
          const empty = last?.nodeName === 'P' && !last.textContent.trim() && !last.querySelector('img, sup, br + *');
          if (empty && !children(node, 'r').length) last.remove();
          this.sectionEnds.push({ last: out.lastChild, cols: child(sectEnd, 'cols') });
        }
      } else if (name === 'tbl') {
        closeLists();
        const table = await this.table(node, depth, context);
        if (table) out.append(table);
      } else if (name === 'sdt') {
        closeLists();
        await this.blocks(child(node, 'sdtContent') || node, out, depth + 1, context);
      } else if (name === 'customXml' || name === 'ins' || name === 'moveTo') {
        closeLists();
        await this.blocks(node, out, depth + 1, context);
      } else if (name === 'AlternateContent') {
        closeLists();
        await this.blocks(child(node, 'Choice') || child(node, 'Fallback') || node, out, depth + 1, context);
      }
    }
  }

  addListItem(lists, paragraph, props, out) {
    const level = props.level || 0;
    const info = this.listLevel(props.numId, level) || { format: 'bullet', text: '•', start: 1 };
    const ordered = info.format !== 'bullet' && info.format !== 'none';
    // close deeper levels, and lists of another numbering on the same level
    while (lists.length && (lists[lists.length - 1].level > level ||
      (lists[lists.length - 1].level === level && lists[lists.length - 1].numId !== props.numId))) lists.pop();
    let top = lists[lists.length - 1];
    if (!top || top.level < level) {
      const list = document_createElement(ordered ? 'ol' : 'ul');
      if (!top) {
        // the outermost list carries the numbering definition; a list of a numbering that was
        // used before continues its numbers
        const levels = shiftDefinition(this.listDefinition(props.numId), level);
        list.dataset.list = definitionToString(levels);
        this.listsSeen = this.listsSeen || new Set();
        if (this.listsSeen.has(`${props.numId}:${level}`)) list.setAttribute('data-continue', '');
        this.listsSeen.add(`${props.numId}:${level}`);
      }
      if (ordered) {
        list.style.listStyleType = NUMBER_FORMATS[info.format] || 'decimal';
        const key = `${props.numId}:${level}`;
        const done = this.listCounters.get(key) || 0;
        const start = info.start + done;
        if (start !== 1 && !list.hasAttribute('data-continue') && !(top === undefined && start === info.start)) list.setAttribute('start', String(start));
      } else {
        const bullet = info.text;
        list.style.listStyleType = bullet === 'o' ? 'circle' : bullet === '▪' || bullet === '§' || bullet === '' ? 'square' :
          bullet === '–' || bullet === '-' ? 'disc' : 'disc';
        if (bullet === '–' || bullet === '-') list.className = 'dash';
      }
      if (top && top.item) top.item.append(list);
      else out.append(list);
      top = { level, numId: props.numId, list, item: null };
      lists.push(top);
    }
    const li = document_createElement('li');
    // the paragraph's own formatting goes to the item
    for (const p of ['text-align', 'margin-top', 'margin-bottom', 'line-height', 'break-before']) {
      const v = paragraph.style.getPropertyValue(p);
      if (v) li.style.setProperty(p, v);
    }
    // List Paragraph only gives the indent, which the list has itself
    if (paragraph.dataset.style && paragraph.dataset.style !== 'listParagraph') li.dataset.style = paragraph.dataset.style;
    while (paragraph.firstChild) li.append(paragraph.firstChild);
    top.list.append(li);
    top.item = li;
    if (top.list.nodeName === 'OL') {
      const key = `${props.numId}:${level}`;
      this.listCounters.set(key, (this.listCounters.get(key) || 0) + 1);
      // a new item on a higher level restarts the levels below it
      for (let l = level + 1; l < 9; l++) this.listCounters.delete(`${props.numId}:${l}`);
    }
  }

  async paragraph(node, depth, context) {
    const direct = paraProps(child(node, 'pPr'));
    const style = this.paragraphStyle(direct.style);
    const element = document_createElement(style.tag);
    if (style.id !== 'normal' && !/^heading\d$/.test(style.id)) element.dataset.style = style.id;
    const s = element.style;
    if (direct.align) s.textAlign = direct.align;
    if (direct.before !== undefined) s.marginTop = `${direct.before}pt`;
    if (direct.after !== undefined) s.marginBottom = `${direct.after}pt`;
    if (direct.lineHeight) s.lineHeight = String(Math.round(direct.lineHeight * SINGLE_LINE) / 100);
    else if (direct.lineExact) s.lineHeight = `${direct.lineExact}pt`;
    if (direct.indent !== undefined && !direct.numId) s.marginLeft = `${direct.indent}pt`;
    if (direct.firstLine !== undefined && !direct.numId) s.textIndent = `${direct.firstLine}pt`;
    if (direct.pageBreakBefore) s.breakBefore = 'page';
    if (direct.background) s.backgroundColor = direct.background;
    const paragraphRun = this.resolveParagraphStyle(style.wordId || direct.style || this.normalId).runProps;
    const state = { field: null, base: paragraphRun, context, inMain: !!context.main };
    await this.inline(node, element, depth, state);
    // A page break inside the paragraph: the text after it starts a new paragraph on the next page.
    const elements = [element];
    let marker = element.querySelector('[data-ws-break]');
    let current = element;
    while (marker) {
      const r = document.createRange();
      r.setStartAfter(marker);
      r.setEnd(current, current.childNodes.length);
      const rest = r.extractContents();
      marker.remove();
      const next = current.cloneNode(false);
      next.style.removeProperty('break-before');
      next.append(rest);
      const hr = document_createElement('hr');
      hr.className = 'ws-page-break';
      elements.push(hr, next);
      current = next;
      marker = current.querySelector('[data-ws-break]');
    }
    for (const e of elements) {
      if (e.nodeName === 'HR') continue;
      if (!e.textContent && !e.querySelector('img, sup')) e.replaceChildren(document_createElement('br'));
      else if (e.lastChild?.nodeName === 'BR') e.append(document_createElement('br'));
    }
    // an empty paragraph that only carried the break is dropped
    if (elements.length > 1 && !elements[elements.length - 1].textContent && !elements[elements.length - 1].querySelector('img')) elements.pop();
    if (elements.length > 1 && !element.textContent && !element.querySelector('img')) elements.shift();
    // "page break before" of a paragraph outside a list: a page break in front of it
    if (direct.pageBreakBefore && !direct.numId) {
      element.style.removeProperty('break-before');
      const hr = document_createElement('hr');
      hr.className = 'ws-page-break';
      elements.unshift(hr);
    }
    return { elements, props: direct };
  }

  // The runs, links and fields of a paragraph.
  async inline(container, out, depth, state) {
    if (depth > MAX_DEPTH + 8) return;
    for (const node of container.children) {
      this.count();
      switch (node.localName) {
        case 'r': {
          if (state.inMain) this.runCount++;
          const comment = state.inMain ? this.activeComment() : 0;
          if (comment) {
            const span = document_createElement('span');
            span.dataset.comment = String(comment);
            await this.run(node, span, state);
            if (span.firstChild) out.append(span);
          } else await this.run(node, out, state);
          break;
        }
        case 'commentRangeStart': case 'commentRangeEnd':
          if (state.inMain) this.commentMark(node);
          break;
        case 'hyperlink': {
          const id = attr(node, 'id');
          const anchor = attr(node, 'anchor');
          const rel = id ? this.rels.get(id) : null;
          const href = rel?.external ? rel.target : anchor ? `#${anchor}` : null;
          if (href) {
            const a = document_createElement('a');
            a.setAttribute('href', href);
            await this.inline(node, a, depth + 1, state);
            out.append(a);
          } else {
            await this.inline(node, out, depth + 1, state);
          }
          break;
        }
        case 'fldSimple': {
          const instr = (attr(node, 'instr') || '').trim().split(/\s+/)[0].toUpperCase();
          if (instr === 'PAGE') out.append('{PAGE}');
          else if (instr === 'NUMPAGES' || instr === 'SECTIONPAGES') out.append('{PAGES}');
          else await this.inline(node, out, depth + 1, state);
          break;
        }
        case 'smartTag': case 'customXml': case 'ins': case 'moveTo': case 'sdtContent': case 'bdo': case 'dir':
          await this.inline(node, out, depth + 1, state);
          break;
        case 'sdt':
          await this.inline(child(node, 'sdtContent') || node, out, depth + 1, state);
          break;
        case 'AlternateContent':
          await this.inline(child(node, 'Choice') || child(node, 'Fallback') || node, out, depth + 1, state);
          break;
        default: break;  // pPr, bookmarks, proofErr, del, moveFrom, ...
      }
    }
  }

  async run(r, out, state) {
    const rPr = child(r, 'rPr');
    const direct = runProps(rPr);
    const charStyle = this.characterStyle(direct.rStyle);
    // a run with a character style of WordSpace only keeps its direct formatting
    const props = { ...(direct.rStyle && !charStyle ? this.resolveCharacterStyle(direct.rStyle) : {}), ...withoutUndefined(direct) };
    if (props.hidden) return;
    let target = out;
    const spanFor = () => {
      let span = styledSpan(props, state.base, this);
      if (charStyle) {
        span ||= document_createElement('span');
        span.dataset.style = charStyle;
      }
      if (span) out.append(span);
      return span || out;
    };
    for (const node of r.children) {
      this.count();
      const name = node.localName;
      // fields: the result of PAGE and NUMPAGES becomes the placeholder, other fields keep their result
      if (name === 'fldChar') {
        const type = attr(node, 'fldCharType');
        if (type === 'begin') state.field = { instr: '', skip: false };
        else if (type === 'separate' && state.field) {
          const instr = state.field.instr.trim().split(/\s+/)[0].toUpperCase();
          if (instr === 'PAGE' || instr === 'NUMPAGES' || instr === 'SECTIONPAGES') {
            out.append(instr === 'PAGE' ? '{PAGE}' : '{PAGES}');
            state.field.skip = true;
          }
        } else if (type === 'end') state.field = null;
        continue;
      }
      if (name === 'instrText') {
        if (state.field) state.field.instr += node.textContent;
        continue;
      }
      if (state.field?.skip) continue;
      if (target === out && ['t', 'tab', 'sym', 'noBreakHyphen', 'softHyphen', 'br', 'cr'].includes(name)) target = spanFor();
      switch (name) {
        case 't': target.append(node.textContent.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')); break;
        case 'tab': {
          const tab = document_createElement('span');
          tab.style.whiteSpace = 'pre';
          tab.textContent = '\t';
          target.append(tab);
          break;
        }
        case 'noBreakHyphen': target.append('\u2011'); break;
        case 'softHyphen': target.append('\u00ad'); break;
        case 'sym': {
          const code = parseInt(attr(node, 'char') || '', 16);
          if (Number.isFinite(code)) target.append(String.fromCodePoint(code >= 0xf000 && code <= 0xf0ff ? code - 0xf000 : code));
          break;
        }
        case 'br': case 'cr': {
          const type = attr(node, 'type');
          if (type === 'page') {
            const marker = document_createElement('span');
            marker.setAttribute('data-ws-break', '');
            out.append(marker);
            target = out;  // the text after the break goes into a new span after the marker
          }
          else if (type !== 'column') target.append(document_createElement('br'));
          break;
        }
        case 'drawing': case 'pict': case 'object': {
          const img = await this.picture(node);
          if (img) out.append(img);
          break;
        }
        case 'AlternateContent': {
          const choice = child(node, 'Choice') || child(node, 'Fallback');
          const img = choice ? await this.picture(choice) : null;
          if (img) out.append(img);
          break;
        }
        case 'footnoteReference': case 'endnoteReference': {
          if (state.context.inNote) break;
          const kind = name === 'footnoteReference' ? 'foot' : 'end';
          const html = this.notes[kind].get(attr(node, 'id'));
          out.append(createMark(kind, html || ''));
          break;
        }
        default: break;  // footnoteRef (the number inside a note), lastRenderedPageBreak, ...
      }
    }
  }

  // ---- pictures -----------------------------------------------------------

  async picture(node) {
    const blip = node.getElementsByTagNameNS('*', 'blip')[0];
    const imagedata = node.getElementsByTagNameNS('*', 'imagedata')[0];
    const id = blip ? (attr(blip, 'embed') || attr(blip, 'link')) : imagedata ? attr(imagedata, 'id') : null;
    const rel = id ? this.rels.get(id) : null;
    if (!rel || rel.external) return null;
    const ext = rel.target.split('.').pop().toLowerCase();
    const type = PICTURE_TYPES[ext];
    if (!type || !this.zip.has(rel.target)) return null;
    const entry = this.zip.entries.get(this.zip.find(rel.target));
    if (entry.size > MAX_PICTURE) return null;
    const bytes = await this.zip.read(rel.target);
    const img = document_createElement('img');
    img.setAttribute('src', `data:${type};base64,${base64(bytes)}`);
    const extent = node.getElementsByTagNameNS('*', 'extent')[0];
    if (extent) {
      const w = Math.round(num(attr(extent, 'cx'), 0) * EMU_PX);
      const h = Math.round(num(attr(extent, 'cy'), 0) * EMU_PX);
      if (w > 0 && w < 20000) img.setAttribute('width', String(w));
      if (h > 0 && h < 20000) img.setAttribute('height', String(h));
    } else {
      const shape = node.getElementsByTagNameNS('*', 'shape')[0];
      const style = attr(shape, 'style') || '';
      const w = /width:\s*([\d.]+)pt/.exec(style);
      const h = /height:\s*([\d.]+)pt/.exec(style);
      if (w) img.setAttribute('width', String(Math.round(parseFloat(w[1]) * 4 / 3)));
      if (h) img.setAttribute('height', String(Math.round(parseFloat(h[1]) * 4 / 3)));
    }
    const anchor = node.getElementsByTagNameNS('*', 'anchor')[0];
    if (anchor) {
      const square = anchor.getElementsByTagNameNS('*', 'wrapSquare')[0] || anchor.getElementsByTagNameNS('*', 'wrapTight')[0] ||
        anchor.getElementsByTagNameNS('*', 'wrapThrough')[0];
      if (square) {
        const align = anchor.getElementsByTagNameNS('*', 'positionH')[0];
        const a = align ? child(align, 'align')?.textContent : null;
        img.dataset.wrap = a === 'right' || a === 'outside' ? 'right' : 'left';
      } else if (anchor.getElementsByTagNameNS('*', 'wrapNone')[0]) {
        // behind or in front of the text, at its offset (kept for .wsd/.txtp)
        img.dataset.wrap = attr(anchor, 'behindDoc') === '1' ? 'behind' : 'front';
        const offset = (name) => {
          const pos = anchor.getElementsByTagNameNS('*', name)[0];
          const v = parseInt(child(pos, 'posOffset')?.textContent || '0', 10);
          return String(Math.round((Number.isFinite(v) ? v : 0) / 9525));
        };
        img.dataset.offsetX = offset('positionH');
        img.dataset.offsetY = offset('positionV');
      }
    }
    const docPr = node.getElementsByTagNameNS('*', 'docPr')[0];
    const alt = attr(docPr, 'descr') || attr(docPr, 'title');
    if (alt) img.setAttribute('alt', alt.slice(0, 2000));
    return img;
  }

  // ---- tables -------------------------------------------------------------

  async table(node, depth, context) {
    if (depth > MAX_DEPTH) return null;
    const tblPr = child(node, 'tblPr');
    const grid = children(child(node, 'tblGrid'), 'gridCol').map((c) => num(attr(c, 'w'), 0) * TWIP_PX);
    const rows = children(node, 'tr');
    if (!rows.length || rows.length > 10000) return null;
    const table = document_createElement('table');
    table.style.borderCollapse = 'collapse';
    const borders = this.tableBorders(tblPr);
    const tblW = child(tblPr, 'tblW');
    if (tblW) {
      const type = attr(tblW, 'type');
      const w = num(attr(tblW, 'w'), 0);
      if (type === 'pct' && w > 0) table.style.width = `${Math.min(100, (attr(tblW, 'w').endsWith('%') ? w : w / 50))}%`;
      else if (type === 'dxa' && w > 0) table.style.width = `${Math.round(w * TWIP_PX)}px`;
    }
    const jc = val(tblPr, 'jc');
    if (jc === 'center') { table.style.marginLeft = 'auto'; table.style.marginRight = 'auto'; }
    const thead = document_createElement('thead');
    const tbody = document_createElement('tbody');
    const starts = [];  // per grid column: the cell that a vertical merge continues
    for (const tr of rows) {
      this.count();
      const trPr = child(tr, 'trPr');
      const row = document_createElement('tr');
      const height = num(attr(child(trPr, 'trHeight'), 'val'));
      if (height) row.style.height = `${Math.round(height * TWIP_PX)}px`;
      let column = num(val(child(tr, 'trPr'), 'gridBefore'), 0);
      for (const tc of [...tr.children].filter((c) => c.localName === 'tc' || c.localName === 'sdt')) {
        const cellNode = tc.localName === 'sdt' ? child(child(tc, 'sdtContent'), 'tc') : tc;
        if (!cellNode) continue;
        const tcPr = child(cellNode, 'tcPr');
        const span = Math.max(1, Math.min(1000, num(val(tcPr, 'gridSpan'), 1)));
        const vMerge = child(tcPr, 'vMerge');
        const mergeType = vMerge ? (attr(vMerge, 'val') || 'continue') : null;
        if (mergeType === 'continue' && starts[column]) {
          starts[column].rowSpan += 1;
          column += span;
          continue;
        }
        const cell = document_createElement('td');
        if (span > 1) cell.colSpan = span;
        const cs = cell.style;
        if (!borders) cs.border = 'none';
        // borders of the cell itself
        for (const side of [...(child(tcPr, 'tcBorders')?.children || [])]) {
          const name = { top: 'top', bottom: 'bottom', left: 'left', start: 'left', right: 'right', end: 'right' }[side.localName];
          if (!name) continue;
          const type = attr(side, 'val') || 'none';
          if (type === 'nil' || type === 'none') {
            cs.setProperty(`border-${name}`, 'none');
            continue;
          }
          const width = Math.max(1, Math.round(num(attr(side, 'sz'), 4) / 6));
          const style = type === 'double' ? 'double' : /dot/.test(type) ? 'dotted' : /dash/.test(type) ? 'dashed' : 'solid';
          cs.setProperty(`border-${name}`, `${style === 'double' ? Math.max(3, width) : width}px ${style} ${color(attr(side, 'color')) || '#000000'}`);
        }
        const shd = color(attr(child(tcPr, 'shd'), 'fill'));
        if (shd) cs.backgroundColor = shd;
        const v = val(tcPr, 'vAlign');
        if (v === 'center') cs.verticalAlign = 'middle';
        else if (v === 'bottom') cs.verticalAlign = 'bottom';
        const width = grid.slice(column, column + span).reduce((a, b) => a + b, 0);
        if (width > 0) cs.width = `${Math.round(width)}px`;
        await this.blocks(cellNode, cell, depth + 1, context);
        if (!cell.firstChild) cell.append(document_createElement('p'));
        row.append(cell);
        for (let c = column; c < column + span; c++) starts[c] = mergeType === 'restart' ? cell : null;
        column += span;
      }
      if (toggle(trPr, 'tblHeader') && !tbody.rows.length) thead.append(row);
      else tbody.append(row);
    }
    if (thead.rows.length) table.append(thead);
    table.append(tbody);
    return table;
  }

  // Whether the table has visible borders (its own or those of its style).
  tableBorders(tblPr) {
    const visible = (el) => {
      if (!el) return null;
      const sides = [...el.children];
      if (!sides.length) return null;
      return sides.some((s) => !['nil', 'none'].includes(attr(s, 'val') || 'none'));
    };
    const own = visible(child(tblPr, 'tblBorders'));
    if (own !== null) return own;
    let id = val(tblPr, 'tblStyle');
    for (let i = 0; id && i < 20; i++) {
      const s = this.styles.get(id);
      if (!s) break;
      const el = this.rawStyle(id);
      const v = visible(child(child(el, 'tblPr'), 'tblBorders'));
      if (v !== null) return v;
      id = s.basedOn;
    }
    return false;
  }

  rawStyle(id) {
    if (!this.stylesRoot) return null;
    return [...this.stylesRoot.children].find((s) => s.localName === 'style' && attr(s, 'styleId') === id) || null;
  }

  // ---- page setup ---------------------------------------------------------

  // Sections with more than one column become containers (columns.js).
  wrapSections(holder, lastCols) {
    const attrOf = (e, name) => attr(e, name);
    const ends = [...this.sectionEnds, { last: holder.lastChild, cols: lastCols }]
      .map((e) => ({ last: e.last, def: columnsFromDocx(e.cols, attrOf) }));
    wrapSections(holder, ends);
  }

  pageSetup(sectPr) {
    const page = defaultPage();
    if (!sectPr) return page;
    const size = child(sectPr, 'pgSz');
    if (size) {
      let w = num(attr(size, 'w'), 11906) * TWIP_MM;
      let h = num(attr(size, 'h'), 16838) * TWIP_MM;
      const landscape = attr(size, 'orient') === 'landscape' || w > h;
      page.orientation = landscape ? 'landscape' : 'portrait';
      if (landscape && w > h) [w, h] = [h, w];
      const known = Object.entries(PAPER_SIZES).find(([, [pw, ph]]) => Math.abs(pw - w) < 2 && Math.abs(ph - h) < 2);
      page.size = known ? known[0] : 'Custom';
      page.width = mmRound(Math.max(20, Math.min(2000, w)));
      page.height = mmRound(Math.max(20, Math.min(2000, h)));
    }
    const margin = child(sectPr, 'pgMar');
    if (margin) {
      const m = (name, fallback) => mmRound(Math.max(0, Math.min(200, Math.abs(num(attr(margin, name), fallback)) * TWIP_MM)));
      page.margins = { left: m('left', 1417), top: m('top', 1417), right: m('right', 1417), bottom: m('bottom', 1134) };
    }
    return page;
  }

  async headersFooters(sectPr, settings) {
    const hf = defaultHeaderFooter();
    if (!sectPr) return hf;
    hf.differentFirstPage = toggle(sectPr, 'titlePg') === true;
    hf.differentOddEven = toggle(settings, 'evenAndOddHeaders') === true;
    const numType = child(sectPr, 'pgNumType');
    if (numType) {
      hf.numberFormat = PAGE_FORMATS[attr(numType, 'fmt')] || 'arabic';
      const start = num(attr(numType, 'start'));
      if (start !== null) hf.firstNumber = Math.round(start);
    }
    for (const [element, part] of [['headerReference', 'header'], ['footerReference', 'footer']]) {
      for (const ref of children(sectPr, element)) {
        const type = attr(ref, 'type') || 'default';
        const kind = type === 'first' ? 'first' : type === 'even' ? 'even' : 'primary';
        const rel = this.rels.get(attr(ref, 'id'));
        if (!rel || rel.external) continue;
        const root = parseXml(await this.zip.text(rel.target));
        if (!root) continue;
        const saved = this.rels;
        this.rels = await this.rels_(rel.target);
        const holder = document_createElement('div');
        await this.blocks(root, holder, 1, { inNote: true });
        this.rels = saved;
        const text = holder.textContent.trim();
        hf[part][kind] = text || holder.querySelector('img') ? holder.innerHTML : '';
      }
    }
    return hf;
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// Created through the HTML document of the page (the XML documents would create XML elements).
function document_createElement(tag) {
  return document.createElement(tag);
}

function withoutUndefined(o) {
  const out = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined && k !== 'runProps') out[k] = v;
  return out;
}

function resolvePath(dir, target) {
  if (target.startsWith('/')) return target.slice(1);
  const parts = (dir + target).split('/');
  const out = [];
  for (const p of parts) {
    if (p === '..') out.pop();
    else if (p !== '.' && p !== '') out.push(p);
  }
  return out.join('/');
}

const HEADING_NAMES = /^(heading|überschrift|berschrift|titre|titolo|kop|título|titulo|encabezado|otsikko|rubrik|nagłówek)\s*([1-6])$/i;

// Headings are recognised by the name of their style (Word writes the English names of its
// built-in styles, "heading 1", whatever the language of the user interface).
function headingLevel(id, name) {
  const m = HEADING_NAMES.exec(String(name).trim()) || HEADING_NAMES.exec(String(id).trim());
  return m ? Number(m[2]) : 0;
}

// A span with the run properties that differ from the paragraph (null if there are none).
function styledSpan(p, base, reader) {
  const span = document.createElement('span');
  const s = span.style;
  const differs = (key) => p[key] !== undefined && p[key] !== base[key];
  if (differs('bold')) s.fontWeight = p.bold ? 'bold' : 'normal';
  if (differs('italic')) s.fontStyle = p.italic ? 'italic' : 'normal';
  const deco = [];
  if (p.underline && p.underline !== 'none') deco.push('underline');
  if (p.strike) deco.push('line-through');
  if (deco.length) {
    s.textDecorationLine = deco.join(' ');
    if (p.underline === 'double') s.textDecorationStyle = 'double';
    else if (p.underline === 'dotted' || p.underline === 'dottedHeavy') s.textDecorationStyle = 'dotted';
    else if (/^dash/.test(p.underline || '')) s.textDecorationStyle = 'dashed';
    else if (/^wav/.test(p.underline || '')) s.textDecorationStyle = 'wavy';
    if (p.underlineColor) s.textDecorationColor = p.underlineColor;
  } else if ((p.underline === 'none' && base.underline && base.underline !== 'none') || (p.strike === false && base.strike)) {
    s.textDecorationLine = 'none';
  }
  if (p.vertAlign === 'superscript') { s.verticalAlign = 'super'; s.fontSize = 'smaller'; }
  else if (p.vertAlign === 'subscript') { s.verticalAlign = 'sub'; s.fontSize = 'smaller'; }
  if (differs('size') && p.vertAlign !== 'superscript' && p.vertAlign !== 'subscript') s.fontSize = `${p.size}pt`;
  const font = reader.fontOf(p);
  if (font && font !== reader.fontOf(base)) s.fontFamily = `"${font.replace(/["\\<>;{}]/g, '')}"`;
  if (differs('color') && p.color) s.color = p.color === 'auto' ? '#000000' : p.color;
  if (p.background) s.backgroundColor = p.background;
  if (p.caps) s.textTransform = 'uppercase';
  if (p.smallCaps) s.fontVariant = 'small-caps';
  if (p.spacing) s.letterSpacing = `${p.spacing}pt`;
  if (differs('features')) s.fontFeatureSettings = p.features;
  return span.getAttribute('style') ? span : null;
}

function base64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// Reads a .docx file. Returns {html, page, hf, styles, noteFormats, extras}.
export async function parseDocx(bytes) {
  let zip;
  try {
    zip = new ZipReader(bytes);
  } catch {
    throw new FormatError(t('The Word document is damaged or uses unsupported features.'));
  }
  if (zip.has('EncryptedPackage') || zip.find('word/document.xml') === null && !zip.has('_rels/.rels')) {
    throw new FormatError(t('The Word document is damaged or uses unsupported features.'));
  }
  return new DocxReader(zip).read();
}
