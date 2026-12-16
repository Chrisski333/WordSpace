// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// Reading the Rich Text Format (.rtf). The file is read as a stream of tokens (groups, control
// words, text); a stack holds the state of each group (destination, character and paragraph
// format). Read are the font, colour and style tables, paragraphs and headings, character
// formats, lists (Word's list tables and the older \pn numbering), tables with merged cells and
// cell colours, pictures (PNG and JPEG), hyperlinks, PAGE and NUMPAGES fields, footnotes and
// endnotes, headers and footers and the page setup. Unknown destinations are skipped.
//
// Nesting, the number of tokens and the size of pictures are limited.

import { defaultHeaderFooter, defaultPage, PAPER_SIZES } from '../pages.js';
import { StyleSet, builtInStyles, blankStyle, builtInIdOf, SINGLE_LINE } from '../styles.js';
import { sanitizeFragment } from '../sanitize.js';
import { createMark, defaultNoteFormats } from '../notes.js';
import { FormatError } from './txtp.js';
import { t } from '../i18n.js';
import { equalColumns, wrapSections } from '../columns.js';
import { MAX_LEVELS, cleanLevel, defaultLevel, definitionToString, shiftDefinition } from '../lists.js';

const MAX_GROUPS = 4000;
const MAX_TOKENS = 50_000_000;
const MAX_PICTURE = 64 * 1024 * 1024;
const TWIP_PX = 1 / 15;
const TWIP_MM = 25.4 / 1440;

const CHARSETS = {
  0: null, 1: null, 2: 'symbol', 77: 'macintosh', 128: 'shift_jis', 129: 'euc-kr', 134: 'gbk', 136: 'big5',
  161: 'windows-1253', 162: 'windows-1254', 163: 'windows-1258', 177: 'windows-1255', 178: 'windows-1256',
  186: 'windows-1257', 204: 'windows-1251', 222: 'windows-874', 238: 'windows-1250',
};
const NFC = { 0: 'decimal', 1: 'upper-roman', 2: 'lower-roman', 3: 'upper-alpha', 4: 'lower-alpha', 5: 'ordinal', 6: 'cardinal-text',
  7: 'ordinal-text', 9: 'chicago', 18: 'decimal-enclosed-circle', 22: 'decimal-leading-zero', 23: 'bullet', 255: 'none' };
const PAGE_FORMATS = { pgndec: 'arabic', pgnucrm: 'roman', pgnlcrm: 'lowerRoman', pgnucltr: 'upper', pgnlcltr: 'lower' };
const NOTE_FORMATS = { ftnnar: 'arabic', ftnnrlc: 'roman', ftnnruc: 'roman', ftnnalc: 'lower', ftnnauc: 'upper', ftnnchi: 'symbols' };
const ENDNOTE_FORMATS = { aftnnar: 'arabic', aftnnrlc: 'roman', aftnnruc: 'roman', aftnnalc: 'lower', aftnnauc: 'upper', aftnnchi: 'symbols' };
// destinations whose text is not part of the document
const SKIP = new Set(['author', 'buptim', 'comment', 'company', 'creatim', 'doccomm', 'falt', 'filetbl', 'fldtype',
  'generator', 'keywords', 'manager', 'nonshppict', 'operator', 'printim', 'private', 'revtim', 'revtbl', 'rsidtbl',
  'subject', 'template', 'xmlnstbl', 'listtext', 'pntext', 'pntxta', 'pntxtb',
  'bkmkstart', 'bkmkend', 'latentstyles', 'themedata', 'colorschememapping', 'datastore', 'mmathPr', 'pgdsctbl',
  'listpicture', 'panose', 'fname', 'xe', 'tc', 'tcn', 'userprops', 'docvar', 'wgrffmtfilter', 'ftnsep', 'ftnsepc',
  'aftnsep', 'aftnsepc', 'ftncn', 'aftncn', 'objdata', 'objclass', 'objname', 'protusertbl', 'defchp', 'defpap',
  'background', 'sp', 'sn', 'sv', 'shpinst', 'dptxbxtext', 'nesttableprops', 'blipuid', 'passwordhash', 'pnseclvl']);
const HEADERS = { header: ['header', 'primary'], headerr: ['header', 'primary'], headerl: ['header', 'even'], headerf: ['header', 'first'],
  footer: ['footer', 'primary'], footerr: ['footer', 'primary'], footerl: ['footer', 'even'], footerf: ['footer', 'first'] };

const err = () => new FormatError(t('The RTF file is damaged or uses unsupported features.'));

function el(tag) {
  return document.createElement(tag);
}

function newChar() {
  return { bold: false, italic: false, underline: false, strike: false, size: 24, font: -1, color: 0, background: 0,
    vert: '', caps: false, smallCaps: false, hidden: false, spacing: 0, charStyle: -1 };
}

function newPara() {
  return { align: '', li: 0, ri: 0, fi: 0, sb: null, sa: null, sl: 0, slmult: 0, pageBreak: false, intbl: false,
    style: 0, ls: 0, ilvl: 0, outline: -1, shading: -1, pnType: null, borders: '', borderColor: -1, contextual: false };
}

class RtfReader {
  constructor(bytes) {
    this.data = bytes;
    this.pos = 0;
    this.tokens = 0;
    this.fonts = new Map();     // index -> {name, charset}
    this.colors = [null];       // index -> '#rrggbb' (0: automatic)
    this.styles = new Map();    // index -> {name, char, para, next}
    this.seenLists = new Set(); // list keys that already had a top list
    this.listPictures = [];     // data: URLs of \\listpicture
    this.lists = new Map();     // listid -> levels [{format, start, text}]
    this.overrides = new Map(); // ls -> {listid, starts: Map(level -> start)}
    this.codepage = 'windows-1252';
    this.defaultFont = 0;
    this.page = defaultPage();
    this.hf = defaultHeaderFooter();
    this.noteFormats = defaultNoteFormats();
    this.styleSet = new StyleSet();
    this.styleMap = new Map();  // style index -> {tag, id}
    this.charStyles = new Map();     // \cs index -> {name, char}
    this.charStyleMap = new Map();   // \cs index -> our id (or null)
    this.builtInTaken = new Set();
    this.headingsTaken = new Set();
    this.listCounters = new Map();
    this.bytes = [];            // pending \'hh bytes
    this.colorEntries = 0;
    this.pictures = 0;
    this.comments = [];          // {id, author, date, text, done, parent}
    this.commentRefs = new Map(); // range name -> comment
    this.openComments = [];      // names of the open comment ranges
    this.pendingAuthor = '';
  }

  // ---- tokens -------------------------------------------------------------

  read() {
    const d = this.data;
    // the root group
    this.state = { dest: 'body', char: newChar(), para: newPara(), uc: 1, skipChars: 0, depth: 0 };
    this.stack = [];
    this.body = this.newTarget();
    this.target = this.body;
    this.sectionEnds = [];
    this.cols = { count: 1, gap: 12.5, separator: false };
    let started = false;
    while (this.pos < d.length) {
      if (++this.tokens > MAX_TOKENS) throw err();
      const c = d[this.pos];
      if (c === 0x7b) {  // {
        this.flushBytes();
        this.pos++;
        if (!started) {
          started = true;
          continue;
        }
        if (this.stack.length >= MAX_GROUPS) throw err();
        this.stack.push(this.state);
        this.state = { ...this.state, char: { ...this.state.char }, para: { ...this.state.para }, depth: this.state.depth + 1,
          owner: false, star: false, link: null, groupStart: true };
        continue;
      }
      if (c === 0x7d) {  // }
        this.flushBytes();
        this.pos++;
        this.endGroup();
        if (!this.stack.length && this.state.depth === 0 && this.closedRoot) break;
        continue;
      }
      if (c === 0x5c) {  // backslash
        this.controlWord();
        continue;
      }
      if (c === 0x0d || c === 0x0a) {
        this.pos++;
        continue;
      }
      // plain text up to the next special character
      this.flushBytes();
      let end = this.pos;
      while (end < d.length && d[end] !== 0x7b && d[end] !== 0x7d && d[end] !== 0x5c && d[end] !== 0x0d && d[end] !== 0x0a) end++;
      let text = '';
      let high = false;
      for (let i = this.pos; i < end; i++) {
        if (d[i] > 127) high = true;
        text += String.fromCharCode(d[i]);
      }
      if (high) text = this.decode(Uint8Array.from(text, (ch) => ch.charCodeAt(0)));
      this.pos = end;
      // the replacement characters after \u
      if (this.state.skipChars > 0) {
        const n = Math.min(this.state.skipChars, text.length);
        text = text.slice(n);
        this.state.skipChars -= n;
      }
      this.state.groupStart = false;
      this.text(text);
    }
    this.flushBytes();
    this.finishTarget(this.body);
    return this.result();
  }

  controlWord() {
    const d = this.data;
    this.pos++;
    const c = d[this.pos];
    if (c === undefined) return;
    const isLetter = (x) => (x >= 0x41 && x <= 0x5a) || (x >= 0x61 && x <= 0x7a);
    if (!isLetter(c)) {
      this.pos++;
      const ch = String.fromCharCode(c);
      if (ch === "'") {
        const hex = String.fromCharCode(d[this.pos] || 0, d[this.pos + 1] || 0);
        this.pos += 2;
        const v = parseInt(hex, 16);
        if (this.state.skipChars > 0) {
          this.state.skipChars--;
          return;
        }
        if (Number.isFinite(v)) this.bytes.push(v);
        return;
      }
      this.flushBytes();
      if (ch === '*') {
        this.state.star = true;
        return;
      }
      if (this.state.skipChars > 0) {
        this.state.skipChars--;
        return;
      }
      if (ch === '\\' || ch === '{' || ch === '}') this.text(ch);
      else if (ch === '~') this.text(' ');
      else if (ch === '-') this.text('­');
      else if (ch === '_') this.text('‑');
      else if (ch === '\n' || ch === '\r') this.word('par', null);
      else if (ch === '\t') this.word('tab', null);
      return;
    }
    let start = this.pos;
    while (this.pos < d.length && isLetter(d[this.pos]) && this.pos - start < 32) this.pos++;
    const name = String.fromCharCode(...d.subarray(start, this.pos));
    let param = null;
    start = this.pos;
    if (d[this.pos] === 0x2d || (d[this.pos] >= 0x30 && d[this.pos] <= 0x39)) {
      this.pos++;
      while (this.pos < d.length && d[this.pos] >= 0x30 && d[this.pos] <= 0x39 && this.pos - start < 11) this.pos++;
      param = parseInt(String.fromCharCode(...d.subarray(start, this.pos)), 10);
      if (!Number.isFinite(param)) param = null;
    }
    if (d[this.pos] === 0x20) this.pos++;
    if (name !== 'bin') this.flushBytes();
    if (name === 'bin') {
      // binary data: skipped (pictures in hex are read; binary ones are rare)
      this.flushBytes();
      this.pos += Math.max(0, Math.min(param || 0, d.length - this.pos));
      return;
    }
    if (this.state.skipChars > 0 && this.state.dest !== 'skip') {
      // the replacement characters after \u are skipped, a control word counts as one
      this.state.skipChars--;
      return;
    }
    this.word(name, param);
  }

  // Bytes of \'hh in the code page of the current font.
  flushBytes() {
    if (!this.bytes.length) return;
    const bytes = Uint8Array.from(this.bytes);
    this.bytes = [];
    this.text(this.decode(bytes));
  }

  decode(bytes) {
    const font = this.fonts.get(this.state.char.font >= 0 ? this.state.char.font : this.defaultFont);
    let enc = this.codepage;
    if (font && CHARSETS[font.charset]) enc = CHARSETS[font.charset];
    if (enc === 'symbol') return String.fromCharCode(...bytes);
    try {
      return new TextDecoder(enc).decode(bytes);
    } catch {
      return new TextDecoder('windows-1252').decode(bytes);
    }
  }

  endGroup() {
    const closing = this.state;
    if (!this.stack.length) {
      this.closedRoot = true;
      return;
    }
    this.state = this.stack.pop();
    // the end of a destination
    if (closing.owner) this.endDestination(closing);
  }

  // ---- control words ------------------------------------------------------

  word(name, param) {
    const s = this.state;
    const ch = s.char;
    const pa = s.para;
    const on = param === null || param !== 0;
    // a group starting with \* and an unknown word is skipped
    if (s.groupStart) {
      s.groupStart = false;
      if (this.destination(name, param)) return;
      if (s.star && !(name === 'cs' && s.dest === 'stylesheet')) {
        s.dest = 'skip';
        return;
      }
    }
    if (s.dest === 'skip') return;
    if (s.dest === 'listlevel' && this.listLevelWord(s.level, name, param, on)) return;
    switch (name) {
      // document
      case 'ansicpg': if (param > 0) this.codepage = param === 65001 ? 'utf-8' : `windows-${param}`; break;
      case 'mac': this.codepage = 'macintosh'; break;
      case 'deff': this.defaultFont = param || 0; break;
      case 'paperw': if (param > 0) this.pageWidth = param; break;
      case 'paperh': if (param > 0) this.pageHeight = param; break;
      case 'pgwsxn': if (param > 0) this.pageWidth = param; break;
      case 'pghsxn': if (param > 0) this.pageHeight = param; break;
      case 'margl': case 'marglsxn': this.setMargin('left', param); break;
      case 'margr': case 'margrsxn': this.setMargin('right', param); break;
      case 'margt': case 'margtsxn': this.setMargin('top', param); break;
      case 'margb': case 'margbsxn': this.setMargin('bottom', param); break;
      case 'landscape': case 'lndscpsxn': this.landscape = true; break;
      case 'titlepg': this.hf.differentFirstPage = true; break;
      case 'facingp': this.hf.differentOddEven = true; break;
      case 'pgnstarts': if (param > 0) this.hf.firstNumber = param; break;
      case 'pgndec': case 'pgnucrm': case 'pgnlcrm': case 'pgnucltr': case 'pgnlcltr': this.hf.numberFormat = PAGE_FORMATS[name]; break;
      case 'ftnnar': case 'ftnnrlc': case 'ftnnruc': case 'ftnnalc': case 'ftnnauc': case 'ftnnchi': this.noteFormats.foot = NOTE_FORMATS[name]; break;
      case 'aftnnar': case 'aftnnrlc': case 'aftnnruc': case 'aftnnalc': case 'aftnnauc': case 'aftnnchi': this.noteFormats.end = ENDNOTE_FORMATS[name]; break;
      case 'uc': s.uc = Math.max(0, Math.min(10, param ?? 1)); break;
      case 'u': {
        let code = param ?? 0;
        if (code < 0) code += 65536;
        this.text(String.fromCharCode(code));
        s.skipChars = s.uc;
        break;
      }
      // character format
      case 'plain': s.char = { ...newChar(), font: this.defaultFont }; break;
      case 'b': ch.bold = on; break;
      case 'i': ch.italic = on; break;
      case 'ul': case 'uld': case 'uldb': case 'uldash': case 'ulw': case 'ulwave': case 'ulth': ch.underline = on; break;
      case 'ulnone': ch.underline = false; break;
      case 'strike': case 'striked': ch.strike = on; break;
      case 'fs': if (param > 0) ch.size = param; break;
      case 'f':
        if (s.dest === 'fonttbl' || s.dest === 'font') {
          s.fontIndex = param || 0;
          s.font = { name: '', charset: 0 };
        } else {
          ch.font = param ?? 0;
        }
        break;
      case 'cf': ch.color = param ?? 0; break;
      case 'cb': case 'highlight': case 'chcbpat': ch.background = param ?? 0; break;
      case 'super': ch.vert = 'super'; break;
      case 'sub': ch.vert = 'sub'; break;
      case 'nosupersub': ch.vert = ''; break;
      case 'up': ch.vert = param ? 'super' : ''; break;
      case 'dn': ch.vert = param ? 'sub' : ''; break;
      case 'caps': ch.caps = on; break;
      case 'scaps': ch.smallCaps = on; break;
      case 'v': ch.hidden = on; break;
      case 'expnd': ch.spacing = (param || 0) / 4; break;
      case 'expndtw': ch.spacing = (param || 0) / 20; break;
      // paragraph format
      case 'pard': s.para = newPara(); break;
      case 'fcharset': if (s.font) s.font.charset = param || 0; break;
      case 'red': if (s.dest === 'colortbl') s.color.r = param; break;
      case 'green': if (s.dest === 'colortbl') s.color.g = param; break;
      case 'blue': if (s.dest === 'colortbl') s.color.b = param; break;
      case 'ftnalt': if (s.dest === 'note') s.noteKind = 'end'; break;
      case 's': if (s.dest !== 'stylesheet') pa.style = param || 0; else s.styleIndex = param || 0; break;
      case 'ql': pa.align = 'left'; break;
      case 'qc': pa.align = 'center'; break;
      case 'qr': pa.align = 'right'; break;
      case 'qj': case 'qd': pa.align = 'justify'; break;
      case 'li': case 'lin': pa.li = param || 0; break;
      case 'ri': case 'rin': pa.ri = param || 0; break;
      case 'fi': pa.fi = param || 0; break;
      case 'sb': pa.sb = param || 0; break;
      case 'sa': pa.sa = param || 0; break;
      case 'sl': pa.sl = param || 0; break;
      case 'slmult': pa.slmult = param || 0; break;
      case 'pagebb': pa.pageBreak = on; break;
      case 'intbl': pa.intbl = true; break;
      case 'itap': pa.intbl = (param || 0) > 0; break;
      case 'ls': if (s.dest === 'listoverride') s.override.ls = param || 0; else pa.ls = param || 0; break;
      case 'ilvl': pa.ilvl = Math.max(0, Math.min(8, param || 0)); break;
      case 'outlinelevel': pa.outline = param ?? -1; break;
      case 'cbpat': pa.shading = param ?? -1; break;
      case 'cs': if (s.dest === 'stylesheet') { s.styleIndex = param || 0; s.charStyleDef = true; } else ch.charStyle = param ?? -1; break;
      case 'contextualspace': pa.contextual = true; break;
      case 'sqformat': if (s.dest === 'stylesheet') s.quickStyle = true; break;
      case 'brdrt': case 'brdrb': case 'brdrl': case 'brdrr': pa.borders += name[4]; this.lastBorder = 'para'; break;
      case 'box': pa.borders = 'tblr'; this.lastBorder = 'para'; break;
      case 'pnlvlblt': pa.pnType = 'bullet'; break;
      case 'pnlvlbody': if (!pa.pnType || pa.pnType === 'bullet') pa.pnType = 'decimal'; break;
      case 'pnlvl': pa.ilvl = Math.max(0, Math.min(8, (param || 1) - 1)); if (!pa.pnType) pa.pnType = 'decimal'; break;
      case 'pndec': if (pa.pnType && pa.pnType !== 'bullet') pa.pnType = 'decimal'; break;
      case 'pnucrm': if (pa.pnType) pa.pnType = 'upper-roman'; break;
      case 'pnlcrm': if (pa.pnType) pa.pnType = 'lower-roman'; break;
      case 'pnucltr': if (pa.pnType) pa.pnType = 'upper-alpha'; break;
      case 'pnlcltr': if (pa.pnType) pa.pnType = 'lower-alpha'; break;
      // text
      case 'par': this.endParagraph(); break;
      case 'line': this.inline(el('br')); break;
      case 'page': this.pageBreak(); break;
      case 'sect':
        // The end of a section: its text columns (columns.js).
        if (this.target === this.body) {
          this.sectionEnds.push({ last: this.body.holder.lastChild, def: this.columnsDef() });
        }
        break;
      case 'sectd': this.cols = { count: 1, gap: 12.5, separator: false }; break;
      case 'cols': this.cols.count = Math.min(4, Math.max(1, param || 1)); break;
      case 'colsx': this.cols.gap = Math.min(50, Math.max(0, (param || 0) * TWIP_MM)); break;
      case 'linebetcol': this.cols.separator = true; break;
      case 'tab': {
        const tab = el('span');
        tab.style.whiteSpace = 'pre';
        tab.textContent = '\t';
        this.inline(tab);
        break;
      }
      case 'emdash': this.text('—'); break;
      case 'endash': this.text('–'); break;
      case 'bullet': this.text('•'); break;
      case 'lquote': this.text('‘'); break;
      case 'rquote': this.text('’'); break;
      case 'ldblquote': this.text('“'); break;
      case 'rdblquote': this.text('”'); break;
      case 'emspace': this.text(' '); break;
      case 'enspace': this.text(' '); break;
      case 'qmspace': this.text(' '); break;
      case 'zwj': this.text('‍'); break;
      case 'zwnj': this.text('‌'); break;
      case 'chpgn': this.text('{PAGE}'); break;
      // tables
      case 'trowd': this.target.rowDef = { cells: [], header: false, height: 0 }; this.target.cellDef = newCellDef(); break;
      case 'trhdr': if (this.target.rowDef) this.target.rowDef.header = true; break;
      case 'trrh': if (this.target.rowDef) this.target.rowDef.height = Math.abs(param || 0); break;
      case 'trqc': if (this.target.rowDef) this.target.rowDef.center = true; break;
      case 'clmgf': this.cellDef().merge = 'first'; break;
      case 'clmrg': this.cellDef().merge = 'cont'; break;
      case 'clvmgf': this.cellDef().vmerge = 'first'; break;
      case 'clvmrg': this.cellDef().vmerge = 'cont'; break;
      case 'clcbpat': this.cellDef().shading = param ?? 0; break;
      case 'clvertalc': this.cellDef().valign = 'middle'; break;
      case 'clvertalb': this.cellDef().valign = 'bottom'; break;
      case 'clbrdrt': case 'clbrdrb': case 'clbrdrl': case 'clbrdrr': this.lastBorder = 'cell'; this.cellDef().borderSide = name.slice(6); this.cellDef().borders[name.slice(6)] = { width: 1, style: 'solid', color: 0 }; break;
      case 'brdrnone': case 'brdrnil': this.setBorder({ style: 'none' }); break;
      case 'brdrs': case 'brdrth': case 'brdrsh': this.setBorder({ style: 'solid' }); break;
      case 'brdrdb': this.setBorder({ style: 'double' }); break;
      case 'brdrdot': this.setBorder({ style: 'dotted' }); break;
      case 'brdrdash': case 'brdrdashsm': this.setBorder({ style: 'dashed' }); break;
      case 'brdrw': this.setBorder({ width: Math.max(1, Math.round((param || 15) / 15)) }); break;
      case 'brdrcf': if (this.lastBorder === 'para') pa.borderColor = param || 0; else this.setBorder({ color: param || 0 }); break;
      case 'cellx': {
        const def = this.cellDef();
        def.x = param || 0;
        if (this.target.rowDef) this.target.rowDef.cells.push(def);
        this.target.cellDef = newCellDef();
        break;
      }
      case 'cell': case 'nestcell': this.endCell(); break;
      case 'row': case 'nestrow': this.endRow(); break;
      // pictures
      case 'pngblip': if (s.dest === 'pict') s.pict.type = 'image/png'; break;
      case 'jpegblip': if (s.dest === 'pict') s.pict.type = 'image/jpeg'; break;
      case 'picwgoal': if (s.dest === 'pict') s.pict.w = param; break;
      case 'pichgoal': if (s.dest === 'pict') s.pict.h = param; break;
      case 'picscalex': if (s.dest === 'pict') s.pict.sx = param; break;
      case 'picscaley': if (s.dest === 'pict') s.pict.sy = param; break;
      // lists (inside \listtable)
      case 'listid': if (s.dest === 'list') s.list.id = param; else if (s.dest === 'listoverride') s.override.listid = param; break;
      case 'levelnfc': case 'levelnfcn': if (s.dest === 'listlevel') s.level.format = NFC[param] || 'decimal'; break;
      case 'levelstartat': if (s.dest === 'listlevel') s.level.start = param ?? 1; break;
      case 'levelstartatoverride': break;
      case 'lfolevel': break;
      default: break;
    }
  }

  cellDef() {
    if (!this.target.cellDef) this.target.cellDef = newCellDef();
    return this.target.cellDef;
  }

  setBorder(values) {
    const def = this.target.cellDef;
    if (!def || !def.borderSide) return;
    Object.assign(def.borders[def.borderSide], values);
  }

  commitFont(s) {
    const name = s.font.name.replace(/;\s*$/, '').trim();
    if (name && !this.fonts.has(s.fontIndex)) this.fonts.set(s.fontIndex, { name, charset: s.font.charset });
  }

  setMargin(side, param) {
    if (param === null || param < 0) return;
    this.page.margins[side] = Math.round(param * TWIP_MM * 10) / 10;
  }

  // A group's first control word may start a destination. Returns true if it did.
  destination(name, param) {
    const s = this.state;
    const parentDest = this.stack.length ? this.stack[this.stack.length - 1].dest : 'body';
    switch (name) {
      case 'fonttbl': s.dest = 'fonttbl'; return true;
      case 'colortbl': s.dest = 'colortbl'; s.color = {}; return true;
      case 'stylesheet': s.dest = 'stylesheet'; return true;
      case 'info': s.dest = 'skip'; return true;
      case 'title': s.dest = 'title'; s.owner = true; s.textBuf = ''; return true;
      case 'listtable': s.dest = 'listtable'; return true;
      case 'listpicture': if (parentDest === 'listtable') { s.dest = 'listpicture'; return true; } break;
      case 'listoverridetable': s.dest = 'listoverridetable'; return true;
      case 'list': if (parentDest === 'listtable') { s.dest = 'list'; s.owner = true; s.list = { id: 0, levels: [] }; return true; } break;
      case 'listlevel': if (parentDest === 'list') { s.dest = 'listlevel'; s.owner = true; s.level = { format: 'decimal', start: 1 }; s.list = this.stack[this.stack.length - 1].list; return true; } break;
      case 'listoverride': if (parentDest === 'listoverridetable') { s.dest = 'listoverride'; s.owner = true; s.override = { listid: 0, ls: 0 }; return true; } break;
      case 'leveltext': case 'levelnumbers':
        if (parentDest === 'listlevel') { s.dest = name; s.level[name === 'leveltext' ? 'textRaw' : 'numbersRaw'] = ''; return true; }
        s.dest = 'skip';
        return true;
      case 'listname': case 'liststylename': s.dest = 'skip'; return true;
      case 'f':
        if (parentDest === 'fonttbl') {
          s.dest = 'font';
          s.owner = true;
          s.fontIndex = param || 0;
          s.font = { name: '', charset: 0 };
          return true;
        }
        break;
      case 'pict':
        if (parentDest === 'skip') return false;
        s.forList = parentDest === 'listpicture';
        s.dest = 'pict';
        s.owner = true;
        s.pict = { type: null, hex: [], w: 0, h: 0, sx: 100, sy: 100, size: 0 };
        return true;
      case 'shppict': s.dest = parentDest; return true;
      case 'pn': s.dest = 'pn'; s.owner = true; return true;
      case 'footnote':
        if (parentDest === 'skip' || s.inNote) return false;
        s.dest = 'note';
        s.owner = true;
        s.inNote = true;
        s.noteKind = 'foot';
        s.para = newPara();
        this.beginTarget(s);
        return true;
      case 'header': case 'headerl': case 'headerr': case 'headerf':
      case 'footer': case 'footerl': case 'footerr': case 'footerf':
        if (parentDest !== 'body') return false;
        s.dest = 'header';
        s.owner = true;
        s.inNote = true;
        s.hfPart = HEADERS[name];
        s.para = newPara();
        this.beginTarget(s);
        return true;
      case 'atrfstart': case 'atrfend': case 'atnauthor': case 'atnid': case 'atnref': case 'atndate': case 'atnparent':
        s.dest = name;
        s.owner = true;
        s.textBuf = '';
        return true;
      case 'annotation':
        if (parentDest !== 'body' || s.inNote) return false;
        s.dest = 'annotation';
        s.owner = true;
        s.inNote = true;
        s.annotation = { ref: '', date: 0, author: this.pendingAuthor || '' };
        this.pendingAuthor = '';
        s.para = newPara();
        this.beginTarget(s);
        return true;
      case 'field': s.field = { instr: '', kind: null }; return false;
      case 'fldinst': s.dest = 'fldinst'; s.owner = true; return true;
      case 'fldrslt': this.beginFieldResult(); return true;
      default:
        if (SKIP.has(name)) {
          s.dest = 'skip';
          return true;
        }
    }
    return false;
  }

  endDestination(closing) {
    switch (closing.dest) {
      case 'font':
        if (closing.font && closing.font.name.trim()) this.commitFont(closing);
        break;
      case 'pn':
        this.state.para.pnType = closing.para.pnType;
        this.state.para.ilvl = closing.para.ilvl;
        break;
      case 'title':
        this.title = closing.textBuf;
        break;
      case 'atrfstart': {
        const name = closing.textBuf.trim();
        if (name && !this.openComments.includes(name) && this.openComments.length < 100) this.openComments.push(name);
        break;
      }
      case 'atrfend': {
        const name = closing.textBuf.trim();
        this.openComments = this.openComments.filter((x) => x !== name);
        break;
      }
      case 'atnauthor':
        this.pendingAuthor = closing.textBuf.trim().slice(0, 200);
        break;
      case 'atnref': case 'atndate': {
        const a = closing.annotation;  // shared with the annotation group
        if (!a) break;
        if (closing.dest === 'atnref') a.ref = closing.textBuf.trim();
        else a.date = Number(closing.textBuf.trim()) || 0;
        break;
      }
      case 'annotation':
        this.endAnnotation(closing);
        break;
      case 'pict':
        if (closing.forList) this.listPicture(closing.pict);
        else this.picture(closing.pict);
        break;
      case 'listlevel':
        closing.list.levels.push(closing.level);
        break;
      case 'list':
        this.lists.set(closing.list.id, closing.list.levels);
        break;
      case 'listoverride':
        this.overrides.set(closing.override.ls, closing.override);
        break;
      case 'note': {
        const holder = this.endTarget(closing);
        // the space after the number of the note
        const walker = document.createTreeWalker(holder, NodeFilter.SHOW_TEXT);
        const first = walker.nextNode();
        if (first) first.data = first.data.replace(/^\s+/, '');
        if (closing.noteKind) this.inline(createMark(closing.noteKind, holder.innerHTML));
        break;
      }
      case 'header': {
        const holder = this.endTarget(closing);
        const [part, kind] = closing.hfPart;
        if (holder.textContent.trim() || holder.querySelector('img')) this.hf[part][kind] = holder.innerHTML;
        break;
      }
      case 'fldrslt':
        this.endFieldResult(closing);
        break;
      default:
        break;
    }
  }

  fieldOwner() {
    for (let i = this.stack.length - 1; i >= 0; i--) if (this.stack[i].field) return this.stack[i];
    return this.state.field ? this.state : null;
  }

  beginFieldResult() {
    const s = this.state;
    const owner = this.fieldOwner();
    s.dest = 'fldrslt';
    s.owner = true;
    s.resultDest = this.stack[this.stack.length - 1]?.dest || 'body';
    const instr = (owner?.field.instr || '').trim();
    const word = instr.split(/\s+/)[0].toUpperCase();
    if (word === 'HYPERLINK') {
      const m = /HYPERLINK\s+(?:\\l\s+)?"([^"]*)"/i.exec(instr) || /HYPERLINK\s+(\S+)/i.exec(instr);
      const local = /\\l/.test(instr);
      const href = m ? (local ? `#${m[1]}` : m[1]) : '';
      if (href) {
        const a = el('a');
        a.setAttribute('href', href);
        this.inline(a);
        s.link = a;
        this.target.link = a;
      }
    } else if (word === 'PAGE' || word === 'NUMPAGES' || word === 'SECTIONPAGES') {
      this.text(word === 'PAGE' ? '{PAGE}' : '{PAGES}');
      s.skipResult = true;
    }
  }

  endFieldResult(closing) {
    if (closing.link && this.target.link === closing.link) this.target.link = null;
  }

  // ---- output -------------------------------------------------------------

  newTarget() {
    return { holder: el('div'), para: null, run: null, runKey: '', lists: [], table: null, rows: [], cells: [], cell: null, rowDef: null, link: null };
  }

  beginTarget(s) {
    s.savedTarget = this.target;
    this.target = this.newTarget();
  }

  endTarget(closing) {
    const target = this.target;
    this.finishTarget(target);
    this.target = closing.savedTarget || this.body;
    return target.holder;
  }

  finishTarget(target) {
    if (target.para && (target.para.textContent || target.para.querySelector('img, sup, br'))) this.endParagraph(target);
    this.flushTable(target);
  }

  text(str) {
    const s = this.state;
    if (!str) return;
    switch (s.dest) {
      case 'body': case 'note': case 'header': case 'fldrslt': case 'annotation':
        if (s.skipResult) return;
        if (s.char.hidden) return;
        this.appendText(str.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ''));
        return;
      case 'font': case 'fonttbl': {
        if (!s.font) return;
        for (const part of str.split(/(;)/)) {
          if (part === ';') {
            this.commitFont(s);
            s.font = { name: '', charset: s.font.charset };
          } else {
            s.font.name += part;
          }
        }
        return;
      }
      case 'colortbl': {
        for (const ch of str) {
          if (ch !== ';') continue;
          const c = s.color;
          const empty = c.r === undefined && c.g === undefined && c.b === undefined;
          const hex = (v) => Math.max(0, Math.min(255, v || 0)).toString(16).padStart(2, '0');
          const value = `#${hex(c.r)}${hex(c.g)}${hex(c.b)}`;
          if (this.colorEntries++ === 0) {
            if (!empty) this.colors[0] = value;  // the first entry is normally empty ("automatic")
          } else {
            this.colors.push(empty ? null : value);
          }
          s.color = {};
        }
        return;
      }
      case 'stylesheet': {
        if (str.includes(';')) {
          const name = ((s.styleName || '') + str.slice(0, str.indexOf(';'))).trim();
          (s.charStyleDef ? this.charStyles : this.styles).set(s.styleIndex ?? 0, { name, char: { ...s.char }, para: { ...s.para }, quick: !!s.quickStyle });
          s.styleName = '';
        } else {
          s.styleName = (s.styleName || '') + str;
        }
        return;
      }
      case 'fldinst': {
        const owner = this.fieldOwner();
        if (owner) owner.field.instr += str;
        return;
      }
      case 'pict': {
        const hex = str.replace(/[^0-9a-fA-F]/g, '');
        s.pict.size += hex.length;
        if (s.pict.size <= MAX_PICTURE * 2) s.pict.hex.push(hex);
        return;
      }
      case 'leveltext': case 'levelnumbers': {
        const key = s.dest === 'leveltext' ? 'textRaw' : 'numbersRaw';
        if (s.level[key].length < 200) s.level[key] += str;
        return;
      }
      case 'title': case 'atrfstart': case 'atrfend': case 'atnauthor': case 'atnid': case 'atnref': case 'atndate': case 'atnparent':
        if (s.textBuf.length < 1000) s.textBuf += str;
        return;
      default:
        return;
    }
  }

  // The end of an annotation: a comment on the range with the same name, a reply when that range
  // already has one, or a comment at this point.
  endAnnotation(closing) {
    const holder = this.endTarget(closing);
    if (this.comments.length >= 10000) return;
    const text = [...holder.querySelectorAll('p, h1, h2, h3, h4, h5, h6, li')].map((p) => p.textContent).join('\n') || holder.textContent;
    const a = closing.annotation;
    const comment = { id: this.comments.length + 1, author: a.author, date: dttmToIso(a.date), text: text.replace(/^\s+/, ''), done: false, parent: 0 };
    this.comments.push(comment);
    const first = a.ref && this.commentRefs.get(a.ref);
    if (first) {
      comment.parent = first.id;
      return;
    }
    if (a.ref) {
      this.commentRefs.set(a.ref, comment);
      return;
    }
    const mark = el('span');
    mark.dataset.comment = String(comment.id);
    mark.textContent = '\u200b';
    this.inline(mark);
  }

  // Text in the current paragraph, in a span with the current character format.
  appendText(str) {
    const target = this.target;
    this.ensureParagraph();
    const comment = target === this.body && this.openComments.length ? this.openComments[0] : '';
    const key = JSON.stringify(this.state.char) + (target.link ? '|a' : '') + (comment ? `|c${comment}` : '');
    if (!target.run || target.runKey !== key || !target.run.isConnected && target.run.parentNode === null) {
      const charStyle = this.characterStyle(this.state.char.charStyle);
      let base = this.paraStyleChar();
      if (charStyle) {
        // the formatting of the character style is not direct formatting
        const cs = this.charStyles.get(this.state.char.charStyle).char;
        const plain = newChar();
        base = { ...base };
        for (const k of Object.keys(plain)) if (k !== 'charStyle' && cs[k] !== plain[k]) base[k] = cs[k];
      }
      let span = this.spanFor(this.state.char, base);
      if (charStyle) {
        span ||= el('span');
        span.dataset.style = charStyle;
      }
      let parent = target.link && target.link.isConnected !== undefined ? target.link : target.para;
      if (comment) {
        const mark = el('span');
        mark.dataset.rtfComment = comment;
        parent.append(mark);
        parent = mark;
      }
      if (span) {
        parent.append(span);
        target.run = span;
      } else {
        target.run = parent;
      }
      target.runKey = key;
    }
    target.run.append(str);
  }

  inline(node) {
    const target = this.target;
    this.ensureParagraph();
    (target.link || target.para).append(node);
    target.run = null;
    target.runKey = '';
  }

  ensureParagraph() {
    const target = this.target;
    if (target.para) return;
    // a paragraph outside a table ends the table
    if (!this.state.para.intbl && target.table) this.flushTable(target);
    target.para = el('p');
    target.paraState = this.state.para;
    target.run = null;
    target.runKey = '';
  }

  paraStyleChar() {
    const style = this.styles.get(this.state.para.style);
    return style ? style.char : { ...newChar(), font: this.defaultFont };
  }

  pageBreak() {
    const target = this.target;
    if (target.para && (target.para.textContent || target.para.querySelector('img'))) this.endParagraph();
    else target.para = null;
    if (this.state.inNote) return;
    const hr = el('hr');
    hr.className = 'ws-page-break';
    this.flushTable(target);
    target.lists = [];
    target.holder.append(hr);
  }

  endParagraph(targetArg) {
    const target = targetArg || this.target;
    const pa = targetArg ? (target.paraState || newPara()) : this.state.para;
    let p = target.para;
    if (!p) {
      p = el('p');
      p.append(el('br'));
    } else if (!p.textContent && !p.querySelector('img, sup')) {
      p.replaceChildren(el('br'));
    } else if (p.lastChild?.nodeName === 'BR') {
      p.append(el('br'));
    }
    target.para = null;
    target.run = null;
    target.link = null;
    // style and heading
    const st = this.paragraphStyle(pa.style, pa.outline);
    let element = p;
    if (st.tag !== 'P') {
      element = el(st.tag);
      while (p.firstChild) element.append(p.firstChild);
    }
    if (st.id !== 'normal' && !/^heading\d$/.test(st.id)) element.dataset.style = st.id;
    this.applyParagraph(element, pa, st);
    // where it goes: a table cell, a list or the container
    if (pa.intbl) {
      for (const prop of ['margin-top', 'margin-bottom']) {
        if (parseFloat(element.style.getPropertyValue(prop)) === 0) element.style.removeProperty(prop);
      }
      if (!target.cell) target.cell = el('td');
      target.cell.append(element);
      target.table = target.table || true;
      return;
    }
    if (target.table) this.flushTable(target);
    if (pa.pageBreak && !this.state.inNote && target === this.body) {
      const hr = el('hr');
      hr.className = 'ws-page-break';
      target.holder.append(hr);
      target.lists = [];
    }
    const list = this.listInfo(pa);
    if (list && element.nodeName === 'P') this.addListItem(target, element, pa, list);
    else {
      target.lists = [];
      target.holder.append(element);
    }
  }

  applyParagraph(element, pa, st) {
    const style = this.styles.get(pa.style);
    const base = style ? style.para : newPara();
    const s = element.style;
    if (pa.align && pa.align !== (base.align || 'left')) s.textAlign = pa.align;
    if (pa.sb !== null && pa.sb !== base.sb) s.marginTop = `${pa.sb / 20}pt`;
    if (pa.sa !== null && pa.sa !== base.sa) s.marginBottom = `${pa.sa / 20}pt`;
    if (pa.sl && pa.sl !== base.sl) {
      if (pa.slmult && pa.sl > 0) s.lineHeight = String(Math.round(pa.sl / 240 * SINGLE_LINE * 1000) / 1000);
      else s.lineHeight = `${Math.abs(pa.sl) / 20}pt`;
    }
    const inList = !!this.listInfo(pa);
    if (!inList && pa.li !== base.li) s.marginLeft = `${pa.li / 20}pt`;
    if (!inList && pa.fi !== base.fi) s.textIndent = `${pa.fi / 20}pt`;
    if (pa.ri && pa.ri !== base.ri) s.marginRight = `${pa.ri / 20}pt`;
    if (pa.shading > 0 && this.colors[pa.shading]) s.backgroundColor = this.colors[pa.shading];
    void st;
  }

  // ---- lists --------------------------------------------------------------

  // The control words of a \listlevel that describe its look.
  listLevelWord(level, name, param, on) {
    switch (name) {
      case 'levelfollow': level.follow = ['tab', 'space', 'nothing'][param] || 'tab'; return true;
      case 'leveljc': case 'leveljcn': level.align = ['left', 'center', 'right'][param] || 'left'; return true;
      case 'levellegal': level.legal = on; return true;
      case 'fi': level.fi = param || 0; return true;
      case 'li': case 'lin': level.li = param || 0; return true;
      case 'f': level.fontIndex = param ?? 0; return true;
      case 'b': level.bold = on; return true;
      case 'cf': level.colorIndex = param ?? 0; return true;
      case 'fs': if (param > 0) level.size = param / 2; return true;
      case 'i': level.italic = on; return true;
      case 'levelnorestart': level.noRestart = on; return true;
      case 'levelpicture': level.pictureIndex = param ?? 0; return true;
      default: return false;
    }
  }

  // A definition (see lists.js) from the levels of an RTF list.
  listDefinition(levels) {
    return Array.from({ length: MAX_LEVELS }, (_, i) => {
      const l = levels[i];
      if (!l) return defaultLevel(i, levels[0]?.format === 'bullet');
      const raw = l.textRaw || '';
      const length = raw.charCodeAt(0) || 0;
      const body = [...raw.slice(1, 1 + length)];
      const numbers = new Set([...(l.numbersRaw || '')].map((c) => c.charCodeAt(0)));
      let text;
      if (l.format === 'bullet') {
        text = body.join('').replace(/;$/, '') || '•';
      } else {
        text = body.map((c, k) => (numbers.has(k + 1) && c.charCodeAt(0) < MAX_LEVELS ? `%${c.charCodeAt(0) + 1}` : c)).join('');
        if (!raw) text = `%${i + 1}.`;
      }
      const indent = l.li !== undefined ? l.li / 20 : undefined;
      const pos = indent !== undefined ? indent + (l.fi || 0) / 20 : undefined;
      const font = l.fontIndex !== undefined ? this.fonts.get(l.fontIndex)?.name || '' : '';
      const picture = l.format === 'bullet' && l.pictureIndex !== undefined ? this.listPictures[l.pictureIndex] || '' : '';
      return cleanLevel({
        format: l.format, text, start: l.start ?? 1, align: l.align, follow: l.follow, legal: !!l.legal,
        pos, indent, font: picture ? '' : font, bold: !!l.bold, italic: !!l.italic, color: l.colorIndex ? this.colors[l.colorIndex] || '' : '',
        size: l.size || 0, restart: l.noRestart ? 0 : i, picture,
      }, i, l.format === 'bullet');
    });
  }

  listInfo(pa) {
    if (pa.ls > 0) {
      const o = this.overrides.get(pa.ls);
      const levels = o ? this.lists.get(o.listid) : null;
      const level = levels?.[pa.ilvl] || { format: 'bullet', start: 1 };
      return { key: `ls${pa.ls}`, format: level.format, start: level.start ?? 1, levels };
    }
    if (pa.pnType) return { key: `pn${pa.pnType === 'bullet' ? 'b' : 'n'}`, format: pa.pnType, start: 1 };
    return null;
  }

  addListItem(target, paragraph, pa, info) {
    const level = pa.ilvl || 0;
    const lists = target.lists;
    const ordered = info.format !== 'bullet' && info.format !== 'none';
    while (lists.length && (lists[lists.length - 1].level > level ||
      (lists[lists.length - 1].level === level && lists[lists.length - 1].key !== info.key))) lists.pop();
    let top = lists[lists.length - 1];
    if (!top || top.level < level) {
      const list = el(ordered ? 'ol' : 'ul');
      if (info.levels && !(top && top.item)) {
        list.dataset.list = definitionToString(shiftDefinition(this.listDefinition(info.levels), level));
        if (this.seenLists.has(info.key)) list.dataset.continue = '';
        this.seenLists.add(info.key);
      }
      if (ordered) {
        list.style.listStyleType = info.format;
        const done = this.listCounters.get(`${info.key}:${level}`) || 0;
        const start = info.start + done;
        if (start !== 1 && !list.hasAttribute('data-continue')) list.setAttribute('start', String(start));
      }
      if (top && top.item) top.item.append(list);
      else target.holder.append(list);
      top = { level, key: info.key, list, item: null };
      lists.push(top);
    }
    const li = el('li');
    for (const prop of ['text-align', 'margin-top', 'margin-bottom', 'line-height']) {
      const v = paragraph.style.getPropertyValue(prop);
      // list items have no spacing of their own in WordSpace
      if (v && !(prop.startsWith('margin') && parseFloat(v) === 0)) li.style.setProperty(prop, v);
    }
    if (paragraph.dataset.style) li.dataset.style = paragraph.dataset.style;
    while (paragraph.firstChild) li.append(paragraph.firstChild);
    top.list.append(li);
    top.item = li;
    if (ordered) {
      const key = `${info.key}:${level}`;
      this.listCounters.set(key, (this.listCounters.get(key) || 0) + 1);
      for (let l = level + 1; l < 9; l++) this.listCounters.delete(`${info.key}:${l}`);
    }
  }

  // ---- tables -------------------------------------------------------------

  endCell() {
    const target = this.target;
    if (target.para) {
      const saved = this.state.para.intbl;
      this.state.para.intbl = true;
      this.endParagraph();
      this.state.para.intbl = saved;
    }
    const cell = target.cell || el('td');
    if (!cell.firstChild) cell.append(el('p'));
    target.cells.push(cell);
    target.cell = null;
    target.table = target.table || true;
  }

  endRow() {
    const target = this.target;
    if (target.para && (target.para.textContent || target.para.querySelector('img'))) this.endCell();
    target.para = null;
    const def = target.rowDef || { cells: [], header: false, height: 0 };
    target.rows.push({ cells: target.cells, def });
    target.cells = [];
    target.table = true;
    target.lastRowDef = def;
  }

  flushTable(target) {
    if (!target.table) return;
    if (target.cells.length) target.rows.push({ cells: target.cells, def: target.rowDef || target.lastRowDef || { cells: [] } });
    target.cells = [];
    target.table = null;
    const rows = target.rows;
    target.rows = [];
    target.lists = [];
    if (!rows.length) return;
    const table = el('table');
    table.style.borderCollapse = 'collapse';
    if (rows[0].def.center) {
      table.style.marginLeft = 'auto';
      table.style.marginRight = 'auto';
    }
    const thead = el('thead');
    const tbody = el('tbody');
    // the grid: all cell boundaries of the table (a cell may span several columns of other rows)
    const bounds = [];
    for (const { def } of rows) {
      for (const cd of def.cells || []) {
        if (cd.x > 0 && !bounds.some((x) => Math.abs(x - cd.x) < 30)) bounds.push(cd.x);
      }
    }
    bounds.sort((x, y) => x - y);
    const indexOf = (x) => {
      if (x <= 0) return 0;
      const i = bounds.findIndex((b) => Math.abs(b - x) < 30);
      return i < 0 ? bounds.length : i + 1;
    };
    const vstart = [];  // per grid column: the cell a vertical merge continues
    for (const { cells, def } of rows) {
      const tr = el('tr');
      if (def.height) tr.style.height = `${Math.round(def.height * TWIP_PX)}px`;
      let prevX = 0;
      let last = null;
      cells.forEach((cell, i) => {
        const cd = def.cells[i] || newCellDef();
        const width = Math.max(0, (cd.x || 0) - prevX);
        const column = indexOf(prevX);
        const span = Math.max(1, indexOf(cd.x || prevX) - column);
        prevX = cd.x || prevX;
        if (cd.merge === 'cont') {
          // part of a horizontal merge (of a vertically merged cell, if there is no cell before it in this row)
          if (last) {
            last.colSpan = (last.colSpan || 1) + span;
            const w = parseFloat(last.style.width) || 0;
            if (width) last.style.width = `${Math.round(w + width * TWIP_PX)}px`;
          }
          return;
        }
        if (cd.vmerge === 'cont' && vstart[column]) {
          vstart[column].rowSpan += 1;
          last = null;
          return;
        }
        if (span > 1) cell.colSpan = span;
        if (width) cell.style.width = `${Math.round(width * TWIP_PX)}px`;
        if (cd.shading > 0 && this.colors[cd.shading]) cell.style.backgroundColor = this.colors[cd.shading];
        if (cd.valign) cell.style.verticalAlign = cd.valign;
        const sides = Object.keys(cd.borders);
        if (!sides.length) cell.style.border = 'none';
        for (const [side, b] of Object.entries(cd.borders)) {
          const name = { t: 'top', b: 'bottom', l: 'left', r: 'right' }[side];
          if (b.style === 'none') cell.style.setProperty(`border-${name}`, 'none');
          else cell.style.setProperty(`border-${name}`, `${b.style === 'double' ? Math.max(3, b.width) : b.width}px ${b.style} ${this.colors[b.color] || '#000000'}`);
        }
        tr.append(cell);
        vstart[column] = cd.vmerge === 'first' ? cell : null;
        last = cell;
      });
      if (!tr.children.length) continue;
      (def.header && !tbody.rows.length ? thead : tbody).append(tr);
    }
    if (thead.rows.length) table.append(thead);
    table.append(tbody);
    target.holder.append(table);
  }

  // ---- pictures -----------------------------------------------------------

  // A picture of \\listpicture (for picture bullets).
  listPicture(pict) {
    if (!pict.type || pict.size > 280000 || !/^image\/(png|jpeg)$/.test(pict.type)) {
      this.listPictures.push('');
      return;
    }
    const hex = pict.hex.join('');
    let s = '';
    for (let i = 0; i < hex.length; i += 2) s += String.fromCharCode(parseInt(hex.substr(i, 2), 16));
    this.listPictures.push(`data:${pict.type};base64,${btoa(s)}`);
  }

  picture(pict) {
    if (!pict.type || pict.size > MAX_PICTURE * 2 || ++this.pictures > 2000) return;
    const hex = pict.hex.join('');
    const bytes = new Uint8Array(hex.length >> 1);
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.substr(i * 2, 2), 16);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    const img = el('img');
    img.setAttribute('src', `data:${pict.type};base64,${btoa(s)}`);
    if (pict.w > 0) img.setAttribute('width', String(Math.round(pict.w * TWIP_PX * (pict.sx || 100) / 100)));
    if (pict.h > 0) img.setAttribute('height', String(Math.round(pict.h * TWIP_PX * (pict.sy || 100) / 100)));
    this.inline(img);
  }

  // ---- styles -------------------------------------------------------------

  paragraphStyle(index, outline) {
    const key = `${index}:${outline}`;
    if (this.styleMap.has(key)) return this.styleMap.get(key);
    const style = this.styles.get(index);
    let result = { tag: 'P', id: 'normal' };
    const level = headingLevel(style?.name || '') || (outline >= 0 && outline < 6 ? outline + 1 : 0) ||
      (style && style.para.outline >= 0 && style.para.outline < 6 ? style.para.outline + 1 : 0);
    if (level) {
      if (!this.headingsTaken.has(level) && style) {
        this.headingsTaken.add(level);
        this.setStyle(`heading${level}`, style);
      }
      result = { tag: `H${level}`, id: `heading${level}` };
    } else if (style && index !== 0 && builtInIdOf(style.name) && !/^heading|^normal$/.test(builtInIdOf(style.name)) &&
      builtInStyles().find((b) => b.id === builtInIdOf(style.name)).type === 'paragraph') {
      // Word's built-in styles (Title, Quote, footnote text, ...)
      const id = builtInIdOf(style.name);
      if (!this.builtInTaken.has(id)) {
        this.builtInTaken.add(id);
        this.setStyle(id, style);
      }
      // the styles of notes, headers and footers apply there by themselves
      if (!['footnoteText', 'endnoteText', 'header', 'footer'].includes(id)) result = { tag: 'P', id };
    } else if (style && index !== 0 && !PLAIN.has(style.name.toLowerCase()) && this.styleSet.styles.length < 200) {
      const id = `r-${style.name.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || index}`;
      this.setStyle(id, style);
      result = { tag: 'P', id };
    }
    this.styleMap.set(key, result);
    return result;
  }

  setStyle(ourId, style) {
    const base = builtInStyles().find((b) => b.id === ourId) || blankStyle();
    const c = style.char;
    const p = style.para;
    const size = (c.size || 24) / 2;
    const color = (i) => (i >= 0 && this.colors[i]) || '';
    const b = p.borders || '';
    this.styleSet.set({
      ...base, id: ourId, name: base.id === ourId ? '' : style.name.slice(0, 64), type: 'paragraph', quick: base.id === ourId ? base.quick : !!style.quick,
      headingLevel: /^heading\d$/.test(ourId) ? Number(ourId.slice(7)) : 0,
      family: this.fonts.get(c.font >= 0 ? c.font : this.defaultFont)?.name || '', size,
      bold: !!c.bold, italic: !!c.italic, underline: !!c.underline, color: this.colors[c.color] || '',
      align: p.align || 'left', before: (p.sb || 0) / 20, after: (p.sa || 0) / 20,
      lineHeight: p.sl && p.slmult ? Math.round(p.sl / 240 * 100) : p.sl ? Math.round(Math.abs(p.sl) / 20 / (size * SINGLE_LINE) * 100) : 100,
      indent: (p.li || 0) / 20, firstLine: (p.fi || 0) / 20, right: (p.ri || 0) / 20,
      spacing: c.spacing || 0, smallCaps: !!c.smallCaps, allCaps: !!c.caps,
      border: /t/.test(b) && /b/.test(b) && /l/.test(b) && /r/.test(b) ? 'box' : /t/.test(b) && /b/.test(b) ? 'top-bottom' : /b/.test(b) ? 'bottom' : '',
      borderColor: b ? color(p.borderColor) : '', shading: color(p.shading), contextual: !!p.contextual,
    });
  }

  // Our id of a character style (\cs), made on first use (null: none or one shown by its element).
  characterStyle(index) {
    if (index === undefined || index < 0 || !this.charStyles.has(index)) return null;
    if (this.charStyleMap.has(index)) return this.charStyleMap.get(index);
    const style = this.charStyles.get(index);
    let id = builtInIdOf(style.name);
    if (id && (builtInStyles().find((b) => b.id === id)?.type !== 'character' || this.builtInTaken.has(id))) id = null;
    if (!id && (/^default paragraph font$/i.test(style.name) || this.styleSet.styles.length >= 200)) {
      this.charStyleMap.set(index, null);
      return null;
    }
    id ||= `r-${style.name.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || `cs${index}`}`;
    this.builtInTaken.add(id);
    const c = style.char;
    const base = builtInStyles().find((b) => b.id === id);
    this.styleSet.set(blankStyle({
      id, name: base ? '' : style.name.slice(0, 64), type: 'character', quick: base ? !!base.quick : !!style.quick, after: 0, lineHeight: 100,
      size: c.size !== 24 ? c.size / 2 : 0, family: c.font >= 0 ? this.fonts.get(c.font)?.name || '' : '',
      bold: !!c.bold, italic: !!c.italic, underline: !!c.underline, color: this.colors[c.color] || '',
      spacing: c.spacing || 0, smallCaps: !!c.smallCaps, allCaps: !!c.caps,
      shading: c.background ? this.colors[c.background] || '' : '', vertAlign: c.vert === 'super' || c.vert === 'sub' ? c.vert : '',
    }));
    const result = ['hyperlink', 'footnoteReference', 'endnoteReference'].includes(id) ? null : id;
    this.charStyleMap.set(index, result);
    return result;
  }

  // A span with the character format that differs from the paragraph's style (null if none).
  spanFor(c, base) {
    const span = el('span');
    const s = span.style;
    if (c.bold !== base.bold) s.fontWeight = c.bold ? 'bold' : 'normal';
    if (c.italic !== base.italic) s.fontStyle = c.italic ? 'italic' : 'normal';
    const deco = [];
    if (c.underline) deco.push('underline');
    if (c.strike) deco.push('line-through');
    if (deco.length && (c.underline !== base.underline || c.strike !== base.strike)) s.textDecorationLine = deco.join(' ');
    else if (!deco.length && (base.underline || base.strike)) s.textDecorationLine = 'none';
    if (c.size !== base.size && !c.vert) s.fontSize = `${c.size / 2}pt`;
    const font = this.fonts.get(c.font >= 0 ? c.font : this.defaultFont);
    const baseFont = this.fonts.get(base.font >= 0 ? base.font : this.defaultFont);
    if (font && font.name && font.name !== baseFont?.name && (c.font !== this.defaultFont || base.font !== -1)) {
      s.fontFamily = /[\s,]/.test(font.name) ? `"${font.name.replace(/"/g, '')}"` : font.name;
    }
    if (c.color !== base.color && this.colors[c.color]) s.color = this.colors[c.color];
    if (c.background > 0 && this.colors[c.background]) s.backgroundColor = this.colors[c.background];
    if (c.vert) {
      s.verticalAlign = c.vert;
      s.fontSize = 'smaller';
    }
    if (c.caps) s.textTransform = 'uppercase';
    if (c.smallCaps) s.fontVariant = 'small-caps';
    if (c.spacing) s.letterSpacing = `${c.spacing}pt`;
    return span.getAttribute('style') ? span : null;
  }

  columnsDef() {
    if (this.cols.count <= 1) return null;
    const def = equalColumns(this.cols.count);
    def.gap = this.cols.gap;
    def.separator = this.cols.separator;
    def.balance = false;
    return def;
  }

  result() {
    // page size
    if (this.pageWidth && this.pageHeight) {
      const w = Math.round(this.pageWidth * TWIP_MM * 10) / 10;
      const h = Math.round(this.pageHeight * TWIP_MM * 10) / 10;
      const [a, b] = w < h ? [w, h] : [h, w];
      this.page.orientation = this.landscape || w > h ? 'landscape' : 'portrait';
      const known = Object.entries(PAPER_SIZES).find(([, [pw, ph]]) => Math.abs(pw - a) < 1.5 && Math.abs(ph - b) < 1.5);
      if (known) this.page.size = known[0];
      else {
        this.page.size = 'Custom';
        this.page.width = w;
        this.page.height = h;
      }
    }
    // sections with columns
    wrapSections(this.body.holder, [...this.sectionEnds, { last: this.body.holder.lastChild, def: this.columnsDef() }]);
    // the normal style from \s0
    const normal = this.styles.get(0);
    if (normal) this.setStyle('normal', normal);
    // comment ranges: their names become the ids of the comments
    for (const mark of this.body.holder.querySelectorAll('[data-rtf-comment]')) {
      const comment = this.commentRefs.get(mark.dataset.rtfComment);
      if (comment) mark.dataset.comment = String(comment.id);
      delete mark.dataset.rtfComment;
    }
    const clean = el('div');
    clean.append(sanitizeFragment(this.body.holder.innerHTML));
    return {
      html: clean.innerHTML || '<p><br></p>', page: this.page, hf: this.hf, styles: this.styleSet, noteFormats: this.noteFormats,
      extras: [], title: this.title, comments: this.comments,
    };
  }
}

// A DTTM date (minutes, hours, day, month, year since 1900 in bit fields) as ISO text.
function dttmToIso(v) {
  if (!v) return '';
  const minute = v & 63;
  const hour = (v >>> 6) & 31;
  const day = (v >>> 11) & 31;
  const month = (v >>> 16) & 15;
  const year = 1900 + ((v >>> 20) & 511);
  if (!day || !month || month > 12 || minute > 59 || hour > 23) return '';
  const d = new Date(year, month - 1, day, hour, minute);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString().replace(/\.\d+Z$/, 'Z');
}

function newCellDef() {
  return { x: 0, merge: null, vmerge: null, shading: 0, valign: '', borders: {}, borderSide: null };
}

const PLAIN = new Set(['normal', 'standard', 'default paragraph font', 'body text', 'footnote text', 'endnote text', 'header', 'footer', 'list paragraph']);
const HEADING_NAMES = /^(heading|überschrift|titre|titolo|kop|título|titulo|encabezado)\s*([1-6])$/i;

function headingLevel(name) {
  const m = HEADING_NAMES.exec(String(name).trim());
  return m ? Number(m[2]) : 0;
}

// Reads an .rtf file. Returns {html, page, hf, styles, noteFormats, extras}.
export function parseRtf(bytes) {
  const head = String.fromCharCode(...bytes.subarray(0, 5));
  if (head !== '{\\rtf') throw err();
  return new RtfReader(bytes).read();
}
