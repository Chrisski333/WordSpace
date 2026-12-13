// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// Reading classic Word documents (.doc, Word 97 to 2003).
//
// The file is an OLE2 compound file. The text comes from the piece table of the "WordDocument"
// stream; the formatting from the formatted disk pages of character (CHPX) and paragraph
// properties (PAPX), whose sprms are applied on top of the paragraph styles of the style
// sheet (STSH). Read are: paragraphs and headings (by the built-in style identifiers), the
// character formats bold, italic, underline, strike-out, size, font, colour, highlighting,
// super-/subscript and capitals, alignment, indents and spacing, page breaks, lists (with their
// number format from the list tables), tables (from the cell and row marks), hyperlinks and
// the results of other fields, footnotes and endnotes. Pictures, headers and footers are not
// read yet. Encrypted files are refused; all sizes are limited.

import { StyleSet, builtInStyles, SINGLE_LINE } from '../styles.js';
import { sanitizeFragment } from '../sanitize.js';
import { createMark, defaultNoteFormats } from '../notes.js';
import { defaultHeaderFooter, defaultPage } from '../pages.js';
import { FormatError } from './txtp.js';
import { t } from '../i18n.js';

const END_OF_CHAIN = 0xfffffffe;
const FREE_SECTOR = 0xffffffff;
const MAX_CHARACTERS = 50_000_000;
const MAX_ROWS = 5000;
const MAX_COLUMNS = 64;
const CP1252 = [0x20ac, 0x81, 0x201a, 0x192, 0x201e, 0x2026, 0x2020, 0x2021, 0x2c6, 0x2030, 0x160, 0x2039, 0x152, 0x8d, 0x17d, 0x8f,
  0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x2dc, 0x2122, 0x161, 0x203a, 0x153, 0x9d, 0x17e, 0x178];
const ICO = [null, '#000000', '#0000ff', '#00ffff', '#00ff00', '#ff00ff', '#ff0000', '#ffff00', '#ffffff', '#000080', '#008080',
  '#008000', '#800080', '#800000', '#808000', '#808080', '#c0c0c0'];
const NFC = { 0: 'decimal', 1: 'upper-roman', 2: 'lower-roman', 3: 'upper-alpha', 4: 'lower-alpha', 22: 'decimal-leading-zero', 23: 'bullet', 255: 'none' };

const err = () => new FormatError(t('The Word 97-2003 document is damaged, encrypted or uses unsupported features.'));

// ---------------------------------------------------------------------------
// Bytes
// ---------------------------------------------------------------------------

function u8(d, o) {
  return o >= 0 && o < d.length ? d[o] : 0;
}

function u16(d, o) {
  return o >= 0 && o + 2 <= d.length ? d[o] | (d[o + 1] << 8) : 0;
}

function i16(d, o) {
  const v = u16(d, o);
  return v > 32767 ? v - 65536 : v;
}

function u32(d, o) {
  return o >= 0 && o + 4 <= d.length ? (d[o] | (d[o + 1] << 8) | (d[o + 2] << 16)) + d[o + 3] * 0x1000000 : 0;
}

function i32(d, o) {
  const v = u32(d, o);
  return v > 0x7fffffff ? v - 0x100000000 : v;
}

function utf16(d, o, count) {
  let s = '';
  for (let i = 0; i < count && o + 2 * i + 1 < d.length; i++) s += String.fromCharCode(u16(d, o + 2 * i));
  return s;
}

export function isCompoundFile(bytes) {
  const sig = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
  return bytes.length >= 8 && sig.every((b, i) => bytes[i] === b);
}

// ---------------------------------------------------------------------------
// Compound file
// ---------------------------------------------------------------------------

class CompoundFile {
  constructor(data) {
    this.data = data;
    if (!isCompoundFile(data) || data.length < 512) throw err();
    const shift = u16(data, 0x1e);
    if ((shift !== 9 && shift !== 12) || u16(data, 0x20) !== 6) throw err();
    this.sectorSize = 1 << shift;
    this.miniCutoff = u32(data, 0x38);
    this.sectorCount = Math.floor((data.length - this.sectorSize + this.sectorSize - 1) / this.sectorSize);
    const fatSectors = u32(data, 0x2c);
    if (fatSectors > this.sectorCount) throw err();
    const fatIds = [];
    for (let i = 0; i < 109 && fatIds.length < fatSectors; i++) fatIds.push(u32(data, 0x4c + i * 4));
    let difat = u32(data, 0x44);
    let guard = 0;
    while (fatIds.length < fatSectors && difat < this.sectorCount && guard++ < this.sectorCount) {
      const base = this.offset(difat);
      const per = this.sectorSize / 4 - 1;
      for (let i = 0; i < per && fatIds.length < fatSectors; i++) fatIds.push(u32(data, base + i * 4));
      difat = u32(data, base + per * 4);
    }
    this.fat = new Uint32Array(fatIds.length * this.sectorSize / 4);
    fatIds.forEach((id, n) => {
      if (id >= this.sectorCount) throw err();
      const base = this.offset(id);
      for (let i = 0; i < this.sectorSize / 4; i++) this.fat[n * this.sectorSize / 4 + i] = u32(data, base + i * 4);
    });
    const dir = this.chain(u32(data, 0x30), false, -1);
    this.entries = [];
    for (let o = 0; o + 128 <= dir.length && this.entries.length < 100000; o += 128) {
      const nameBytes = Math.min(u16(dir, o + 0x40), 64);
      this.entries.push({ name: utf16(dir, o, Math.max(0, nameBytes / 2 - 1)), type: dir[o + 0x42], start: u32(dir, o + 0x74), size: u32(dir, o + 0x78) });
    }
    if (!this.entries.length || this.entries[0].type !== 5) throw err();
    this.miniStream = this.chain(this.entries[0].start, false, this.entries[0].size);
    const miniFat = this.chain(u32(data, 0x3c), false, -1);
    this.miniFat = new Uint32Array(Math.floor(miniFat.length / 4));
    for (let i = 0; i < this.miniFat.length; i++) this.miniFat[i] = u32(miniFat, i * 4);
  }

  offset(id) {
    return (id + 1) * this.sectorSize;
  }

  chain(start, mini, size) {
    const fat = mini ? this.miniFat : this.fat;
    const sectorSize = mini ? 64 : this.sectorSize;
    const limit = size >= 0 ? size : this.data.length;
    const parts = [];
    let total = 0;
    let sector = start;
    let steps = 0;
    while (sector !== END_OF_CHAIN && sector !== FREE_SECTOR && sector < fat.length && total < limit && steps++ <= fat.length) {
      const part = mini ? this.miniStream.subarray(sector * 64, sector * 64 + 64) : this.data.subarray(this.offset(sector), this.offset(sector) + sectorSize);
      parts.push(part);
      total += part.length;
      sector = fat[sector];
    }
    const out = new Uint8Array(Math.min(total, limit));
    let pos = 0;
    for (const p of parts) {
      const n = Math.min(p.length, out.length - pos);
      out.set(p.subarray(0, n), pos);
      pos += n;
      if (pos >= out.length) break;
    }
    return out;
  }

  stream(name) {
    const e = this.entries.find((x) => x.type === 2 && x.name === name);
    return e ? this.chain(e.start, e.size < this.miniCutoff, e.size) : null;
  }
}

// ---------------------------------------------------------------------------
// Sprms (property modifiers)
// ---------------------------------------------------------------------------

function* sprms(d, start, end) {
  let o = start;
  while (o + 2 <= end) {
    const sprm = u16(d, o);
    o += 2;
    const spra = sprm >> 13;
    let size;
    switch (spra) {
      case 0: case 1: size = 1; break;
      case 2: case 4: case 5: size = 2; break;
      case 3: size = 4; break;
      case 7: size = 3; break;
      default: {
        // variable: a size byte (two bytes for sprmTDefTable and sprmPChgTabs)
        if (sprm === 0xd608) {
          size = u16(d, o) + 1;
        } else if (sprm === 0xc615) {
          size = u8(d, o) === 255 ? 0 : u8(d, o) + 1;
        } else {
          size = u8(d, o) + 1;
        }
      }
    }
    if (o + size > end) return;
    yield { sprm, o, size };
    o += size;
  }
}

// Toggles: 0 off, 1 on, 0x80 as in the style, 0x81 the opposite of the style.
function toggle(v, styleValue) {
  if (v === 0x80) return !!styleValue;
  if (v === 0x81) return !styleValue;
  return v !== 0;
}

function applyChar(props, d, start, end, base = {}) {
  for (const { sprm, o } of sprms(d, start, end)) {
    switch (sprm) {
      case 0x0835: props.bold = toggle(u8(d, o), base.bold); break;
      case 0x0836: props.italic = toggle(u8(d, o), base.italic); break;
      case 0x0837: props.strike = toggle(u8(d, o), base.strike); break;
      case 0x2a53: props.strike = toggle(u8(d, o), base.strike); break;  // double strike-through
      case 0x083b: props.caps = toggle(u8(d, o), base.caps); break;
      case 0x083a: props.smallCaps = toggle(u8(d, o), base.smallCaps); break;
      case 0x083c: props.hidden = toggle(u8(d, o), base.hidden); break;
      case 0x0818: props.special = u8(d, o) !== 0; break;  // sprmCFSpec: the character is a picture, note mark, ...
      case 0x2a3e: props.underline = u8(d, o) !== 0; break;
      case 0x4a43: props.size = u16(d, o) / 2; break;
      case 0x2a42: props.color = ICO[u8(d, o)] || null; break;
      case 0x6870: {
        const auto = u8(d, o + 3) & 0xff;
        props.color = auto === 0xff ? null : `#${[0, 1, 2].map((i) => u8(d, o + i).toString(16).padStart(2, '0')).join('')}`;
        break;
      }
      case 0x2a0c: props.background = ICO[u8(d, o)] || null; break;
      case 0x2a48: props.vert = ['', 'super', 'sub'][u8(d, o)] || ''; break;
      case 0x4a4f: props.font = u16(d, o); break;
      case 0x4a30: props.charStyle = u16(d, o); break;
      default: break;
    }
  }
  return props;
}

function applyPara(props, d, start, end) {
  for (const { sprm, o } of sprms(d, start, end)) {
    switch (sprm) {
      case 0x2403: case 0x2461: props.align = ['left', 'center', 'right', 'justify', 'justify', 'justify'][u8(d, o)] || 'left'; break;
      case 0x840f: case 0x845e: props.left = i16(d, o); break;
      case 0x840e: case 0x845d: props.right = i16(d, o); break;
      case 0x8411: case 0x8460: props.first = i16(d, o); break;
      case 0xa413: props.before = u16(d, o); break;
      case 0xa414: props.after = u16(d, o); break;
      case 0x6412: props.line = { dya: i16(d, o), mult: u16(d, o + 2) }; break;
      case 0x2407: props.pageBreak = u8(d, o) !== 0; break;
      case 0x260a: props.ilvl = Math.min(8, u8(d, o)); break;
      case 0x460b: props.ilfo = u16(d, o); break;
      case 0x2416: props.inTable = u8(d, o) !== 0; break;
      case 0x2417: props.rowEnd = u8(d, o) !== 0; break;
      case 0x6649: props.depth = i32(d, o); break;   // sprmPItap
      case 0x244b: props.innerCell = u8(d, o) !== 0; break;
      case 0x244c: props.innerRowEnd = u8(d, o) !== 0; break;
      case 0x2640: props.outline = u8(d, o); break;
      case 0xd608: {
        // sprmTDefTable: the cell boundaries and the merge flags of a row (TC80, 20 bytes each)
        const count = Math.min(u8(d, o + 2), 64);
        const centers = o + 3;
        const tcs = centers + (count + 1) * 2;
        props.cells = [];
        for (let i = 0; i < count; i++) {
          const flags = u16(d, tcs + i * 20);
          const width = Math.max(0, i16(d, centers + (i + 1) * 2) - i16(d, centers + i * 2));
          props.cells.push({ x0: i16(d, centers + i * 2), x1: i16(d, centers + (i + 1) * 2), width: Math.round(width / 15), merged: (flags & 2) !== 0, vmerge: (flags & 0x20) !== 0, vrestart: (flags & 0x40) !== 0 });
        }
        break;
      }
      default: break;
    }
  }
  return props;
}

// ---------------------------------------------------------------------------
// The reader
// ---------------------------------------------------------------------------

class DocReader {
  constructor(bytes) {
    const file = new CompoundFile(bytes);
    this.word = file.stream('WordDocument');
    const w = this.word;
    if (!w || w.length < 0x1aa || u16(w, 0) !== 0xa5ec) throw err();
    if (u16(w, 2) < 0xc1) throw err();      // Word 95 or older
    const flags = u16(w, 0x0a);
    if (flags & 0x0100) throw err();          // encrypted
    this.table = file.stream(flags & 0x0200 ? '1Table' : '0Table');
    if (!this.table) throw err();
    this.fcLcb = (index) => ({ fc: u32(w, 154 + index * 8), lcb: u32(w, 158 + index * 8) });
    this.ccp = { text: u32(w, 76), ftn: u32(w, 80), hdd: u32(w, 84), mcr: u32(w, 88), atn: u32(w, 92), edn: u32(w, 96) };
  }

  read() {
    this.readPieces();
    this.readFonts();
    this.readStyles();
    this.readLists();
    this.chpx = this.readFkps(12, false);
    this.papx = this.readFkps(13, true);
    const notes = { foot: this.notes(2, 3, this.ccp.text), end: this.notes(46, 47, this.ccp.text + this.ccp.ftn + this.ccp.hdd + this.ccp.mcr + this.ccp.atn) };
    this.noteTexts = notes;
    const holder = document.createElement('div');
    this.build(0, this.ccp.text, holder, false);
    const clean = document.createElement('div');
    clean.append(sanitizeFragment(holder.innerHTML));
    return { html: clean.innerHTML || '<p><br></p>', page: defaultPage(), hf: defaultHeaderFooter(), styles: this.styleSet, noteFormats: defaultNoteFormats(), extras: [] };
  }

  // ---- text ---------------------------------------------------------------

  readPieces() {
    const { fc, lcb } = this.fcLcb(33);
    const tb = this.table;
    if (fc >= tb.length || lcb > tb.length - fc) throw err();
    const clx = tb.subarray(fc, fc + lcb);
    let pos = 0;
    while (pos < clx.length && clx[pos] === 0x01) pos += 3 + i16(clx, pos + 1);
    if (pos >= clx.length || clx[pos] !== 0x02) throw err();
    const plc = clx.subarray(pos + 5, pos + 5 + u32(clx, pos + 1));
    if (plc.length < 16 || (plc.length - 4) % 12 !== 0) throw err();
    const n = (plc.length - 4) / 12;
    const total = Math.min(MAX_CHARACTERS, this.ccp.text + this.ccp.ftn + this.ccp.hdd + this.ccp.mcr + this.ccp.atn + this.ccp.edn + 2);
    this.pieces = [];
    const chars = [];
    let length = 0;
    for (let i = 0; i < n && length < total; i++) {
      const cpStart = u32(plc, i * 4);
      const cpEnd = u32(plc, (i + 1) * 4);
      if (cpEnd <= cpStart || cpEnd - cpStart > MAX_CHARACTERS) continue;
      const value = u32(plc, (n + 1) * 4 + i * 8 + 2);
      const compressed = (value & 0x40000000) !== 0;
      const fc = compressed ? (value & ~0x40000000) / 2 : value;
      const count = Math.min(cpEnd - cpStart, total - length);
      this.pieces.push({ cp: length, end: length + count, fc, compressed });
      const w = this.word;
      let s = '';
      if (compressed) {
        for (let k = 0; k < count && fc + k < w.length; k++) {
          const b = w[fc + k];
          s += String.fromCharCode(b >= 0x80 && b <= 0x9f ? CP1252[b - 0x80] : b);
        }
      } else {
        for (let k = 0; k < count && fc + 2 * k + 1 < w.length; k++) s += String.fromCharCode(u16(w, fc + 2 * k));
      }
      if (s.length < count) s += ' '.repeat(count - s.length);
      chars.push(s);
      length += count;
    }
    this.text = chars.join('');
  }

  // The file position of a character.
  fcOf(cp) {
    for (const p of this.pieces) {
      if (cp >= p.cp && cp < p.end) return p.compressed ? p.fc + (cp - p.cp) : p.fc + 2 * (cp - p.cp);
    }
    return -1;
  }

  // ---- formatted disk pages -----------------------------------------------

  readFkps(index, paragraphs) {
    const { fc, lcb } = this.fcLcb(index);
    const tb = this.table;
    const runs = [];
    if (!lcb || fc + lcb > tb.length || (lcb - 4) % 8 !== 0) return runs;
    const n = (lcb - 4) / 8;
    const w = this.word;
    for (let i = 0; i < n && i < 100000; i++) {
      const pn = u32(tb, fc + (n + 1) * 4 + i * 4) & 0x3fffff;
      const page = pn * 512;
      if (page + 512 > w.length) continue;
      const crun = w[page + 511];
      for (let k = 0; k < crun; k++) {
        const start = u32(w, page + k * 4);
        const end = u32(w, page + (k + 1) * 4);
        if (paragraphs) {
          const bx = w[page + (crun + 1) * 4 + k * 13];
          if (!bx) {
            runs.push({ start, end, props: {}, istd: 0 });
            continue;
          }
          let o = page + bx * 2;
          let cb = w[o];
          let size;
          if (cb === 0) {
            cb = w[o + 1];
            size = cb * 2;
            o += 2;
          } else {
            size = cb * 2 - 1;
            o += 1;
          }
          const istd = u16(w, o);
          const props = applyPara({}, w, o + 2, Math.min(o + size, page + 511));
          runs.push({ start, end, props, istd });
        } else {
          const offset = w[page + (crun + 1) * 4 + k];
          if (!offset) {
            runs.push({ start, end, props: {} });
            continue;
          }
          const o = page + offset * 2;
          const cb = w[o];
          runs.push({ start, end, sprms: [o + 1, Math.min(o + 1 + cb, page + 511)] });
        }
      }
    }
    runs.sort((a, b) => a.start - b.start);
    return runs;
  }

  findRun(runs, fc) {
    let lo = 0;
    let hi = runs.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (runs[mid].end <= fc) lo = mid + 1;
      else if (runs[mid].start > fc) hi = mid - 1;
      else return runs[mid];
    }
    return null;
  }

  // ---- style sheet, fonts and lists ---------------------------------------

  readFonts() {
    this.fonts = [];
    const { fc, lcb } = this.fcLcb(15);
    const tb = this.table;
    if (!lcb || fc + lcb > tb.length) return;
    let count = u16(tb, fc);
    let o = fc + 4;
    if (count === 0xffff) {
      count = u16(tb, fc + 2);
      o = fc + 6;
    }
    for (let i = 0; i < count && i < 1000 && o < fc + lcb; i++) {
      const size = tb[o] + 1;
      let name = '';
      for (let k = o + 40; k + 1 < o + size; k += 2) {
        const c = u16(tb, k);
        if (!c) break;
        name += String.fromCharCode(c);
      }
      this.fonts.push(name);
      o += size;
    }
  }

  readStyles() {
    this.styles = [];
    const { fc, lcb } = this.fcLcb(1);
    const tb = this.table;
    this.styleSet = new StyleSet();
    if (!lcb || fc + lcb > tb.length) return;
    const cbStshi = u16(tb, fc);
    const stshi = fc + 2;
    const count = Math.min(u16(tb, stshi), 4000);
    const cbBase = u16(tb, stshi + 2) || 10;
    let o = stshi + cbStshi;
    const end = fc + lcb;
    for (let i = 0; i < count && o + 2 <= end; i++) {
      const cb = u16(tb, o);
      o += 2;
      if (!cb) {
        this.styles.push(null);
        continue;
      }
      const s = o;
      const sti = u16(tb, s) & 0x0fff;
      const stk = u16(tb, s + 2) & 0x000f;
      const istdBase = u16(tb, s + 2) >> 4;
      const cupx = u16(tb, s + 4) & 0x000f;
      let p = s + cbBase;
      const len = u16(tb, p);
      const name = utf16(tb, p + 2, Math.min(len, 255));
      p += 2 + (len + 1) * 2;
      const upx = [];
      for (let k = 0; k < cupx && p + 2 <= s + cb; k++) {
        const size = u16(tb, p);
        upx.push([p + 2, p + 2 + size]);
        p += 2 + size;
        if (size % 2) p++;
      }
      this.styles.push({ sti, stk, base: istdBase === 0x0fff ? null : istdBase, name, upx });
      o += cb;
    }
    // resolved paragraph and character properties of the paragraph styles
    this.resolved = new Map();
    const normal = this.styleProps(0);
    if (normal) this.setStyle('normal', normal, 'Normal');
    for (let i = 0; i < this.styles.length; i++) {
      const st = this.styles[i];
      if (st && st.stk === 1 && st.sti >= 1 && st.sti <= 6) this.setStyle(`heading${st.sti}`, this.styleProps(i), st.name);
    }
  }

  styleProps(istd, depth = 0) {
    if (this.resolved.has(istd)) return this.resolved.get(istd);
    const st = this.styles[istd];
    if (!st || depth > 20) return { para: {}, char: { size: 10 } };
    const base = st.base !== null && st.base !== istd ? this.styleProps(st.base, depth + 1) : { para: {}, char: { size: 10 } };
    const out = { para: { ...base.para }, char: { ...base.char } };
    const tb = this.table;
    if (st.stk === 1) {
      if (st.upx[0]) applyPara(out.para, tb, st.upx[0][0] + 2, st.upx[0][1]);
      if (st.upx[1]) applyChar(out.char, tb, st.upx[1][0], st.upx[1][1], base.char);
    } else if (st.stk === 2 && st.upx[0]) {
      applyChar(out.char, tb, st.upx[0][0], st.upx[0][1], base.char);
    }
    this.resolved.set(istd, out);
    return out;
  }

  setStyle(id, props, name) {
    const b = builtInStyles().find((x) => x.id === id) || builtInStyles()[0];
    const c = props.char;
    const p = props.para;
    const size = c.size || 10;
    this.styleSet.set({
      ...b, id, name: b.id === id ? '' : name, family: this.fonts[c.font] || '', size,
      bold: !!c.bold, italic: !!c.italic, underline: !!c.underline, color: c.color || '',
      align: p.align || 'left', before: (p.before || 0) / 20, after: (p.after || 0) / 20,
      lineHeight: p.line && p.line.mult ? Math.round(p.line.dya / 240 * 100) : p.line ? Math.round(Math.abs(p.line.dya) / 20 / (size * SINGLE_LINE) * 100) : 100,
      indent: (p.left || 0) / 20, firstLine: (p.first || 0) / 20,
    });
  }

  readLists() {
    this.lists = new Map();   // lsid -> levels [{format, start}]
    this.lfos = [];            // ilfo - 1 -> lsid
    const tb = this.table;
    const lst = this.fcLcb(73);
    if (lst.lcb && lst.fc + lst.lcb <= tb.length) {
      const count = Math.min(u16(tb, lst.fc), 1000);
      const ids = [];
      let o = lst.fc + 2;
      for (let i = 0; i < count; i++, o += 28) ids.push({ lsid: i32(tb, o), simple: (tb[o + 26] & 1) !== 0 });
      for (const { lsid, simple } of ids) {
        const levels = [];
        for (let l = 0; l < (simple ? 1 : 9) && o + 28 <= tb.length; l++) {
          const start = i32(tb, o);
          const nfc = tb[o + 4];
          const cbChpx = tb[o + 24];
          const cbPapx = tb[o + 25];
          o += 28 + cbPapx + cbChpx;
          const cch = u16(tb, o);
          const text = utf16(tb, o + 2, Math.min(cch, 64));
          o += 2 + cch * 2;
          levels.push({ format: NFC[nfc] || 'decimal', start, text });
        }
        this.lists.set(lsid, levels);
      }
    }
    const lfo = this.fcLcb(74);
    if (lfo.lcb && lfo.fc + lfo.lcb <= tb.length) {
      const count = Math.min(i32(tb, lfo.fc), 10000);
      for (let i = 0; i < count; i++) this.lfos.push(i32(tb, lfo.fc + 4 + i * 16));
    }
  }

  // Notes: the text of each note from its PLCs.
  notes(refIndex, txtIndex, base) {
    const out = [];
    const tb = this.table;
    const txt = this.fcLcb(txtIndex);
    if (!txt.lcb || txt.fc + txt.lcb > tb.length) return out;
    const n = Math.floor(txt.lcb / 4);
    for (let i = 0; i + 1 < n && i < 10000; i++) {
      const start = base + u32(tb, txt.fc + i * 4);
      const end = base + u32(tb, txt.fc + (i + 1) * 4);
      if (end > start && end <= this.text.length) out.push([start, end]);
    }
    void refIndex;
    return out;
  }

  // ---- building the HTML ----------------------------------------------------

  charPropsAt(cp, base) {
    const fc = this.fcOf(cp);
    const run = fc >= 0 ? this.findRun(this.chpx, fc) : null;
    const props = { ...base };
    if (run?.sprms) {
      applyChar(props, this.word, run.sprms[0], run.sprms[1], base);
      if (props.charStyle) {
        const cs = this.styleProps(props.charStyle).char;
        Object.assign(props, cs, applyChar({}, this.word, run.sprms[0], run.sprms[1], base));
      }
    }
    return props;
  }

  paraPropsAt(cp) {
    const fc = this.fcOf(cp);
    const run = fc >= 0 ? this.findRun(this.papx, fc) : null;
    const istd = run ? run.istd : 0;
    const style = this.styleProps(istd);
    return { istd, style, props: { ...(run?.props || {}) } };
  }

  // The text from start to end as blocks in "out". In a note, the paragraphs are plain.
  build(start, end, out, inNote) {
    const text = this.text;
    let para = [];             // [{text, props}] and elements
    let pendingBreak = false;
    let table = null;          // {rows: [[cell...]]}
    let row = [];
    let cell = [];
    const lists = [];
    const fields = [];         // {instr, result: boolean, link}

    const finishTable = () => {
      if (!table) return;
      if (row.length) table.rows.push({ cells: row, defs: null });
      const el = document.createElement('table');
      el.style.borderCollapse = 'collapse';
      const tbody = document.createElement('tbody');
      // the grid: all cell boundaries (a cell may span several columns of other rows)
      const bounds = [];
      for (const r of table.rows) {
        for (const def of r.defs || []) {
          for (const x of [def.x0, def.x1]) if (!bounds.some((b) => Math.abs(b - x) < 30)) bounds.push(x);
        }
      }
      bounds.sort((a, b) => a - b);
      const at = (x) => bounds.findIndex((b) => Math.abs(b - x) < 30);
      const vstart = [];   // per grid column: the cell a vertical merge continues
      for (const r of table.rows.slice(0, MAX_ROWS)) {
        const tr = document.createElement('tr');
        let last = null;
        r.cells.slice(0, MAX_COLUMNS).forEach((c, index) => {
          const def = r.defs?.[index];
          const i = def ? at(def.x0) : index;
          const span = def ? Math.max(1, at(def.x1) - i) : 1;
          if (def?.merged && last) {
            // the continuation of a horizontal merge
            last.colSpan += span;
            if (def.width) last.style.width = `${(parseFloat(last.style.width) || 0) + def.width}px`;
            return;
          }
          if (def?.vmerge && !def.vrestart && vstart[i]) {
            vstart[i].rowSpan += 1;
            last = null;
            return;
          }
          const td = document.createElement('td');
          for (const e of c) td.append(e);
          if (!td.firstChild) td.append(document.createElement('p'));
          if (def?.width) td.style.width = `${def.width}px`;
          if (span > 1) td.colSpan = span;
          tr.append(td);
          vstart[i] = def?.vmerge ? td : null;
          last = td;
        });
        if (tr.children.length) tbody.append(tr);
      }
      el.append(tbody);
      out.append(el);
      table = null;
      row = [];
    };

    const paragraphElement = (cp) => {
      const { istd, style, props } = this.paraPropsAt(cp);
      const st = this.styles[istd];
      const level = st && st.sti >= 1 && st.sti <= 6 ? st.sti : (props.outline ?? style.para.outline ?? 9) < 6 ? (props.outline ?? style.para.outline) + 1 : 0;
      const e = document.createElement(level && !inNote ? `h${level}` : 'p');
      const s = e.style;
      const base = style.para;
      if (props.align && props.align !== (base.align || 'left')) s.textAlign = props.align;
      if (props.before !== undefined && props.before !== base.before) s.marginTop = `${props.before / 20}pt`;
      if (props.after !== undefined && props.after !== base.after) s.marginBottom = `${props.after / 20}pt`;
      if (props.left !== undefined && props.left !== base.left && !props.ilfo) s.marginLeft = `${props.left / 20}pt`;
      if (props.first !== undefined && props.first !== base.first && !props.ilfo) s.textIndent = `${props.first / 20}pt`;
      if (props.line && JSON.stringify(props.line) !== JSON.stringify(base.line)) {
        if (props.line.mult) s.lineHeight = String(Math.round(props.line.dya / 240 * SINGLE_LINE * 1000) / 1000);
        else s.lineHeight = `${Math.abs(props.line.dya) / 20}pt`;
      }
      return { e, props: { ...style.para, ...props }, charBase: style.char };
    };

    const endParagraph = (cp, kind) => {
      const { e, props, charBase } = paragraphElement(cp);
      // runs
      const runs = mergeRuns(para.map((r) => ({ ...r, base: r.base || charBase })));
      for (const r of runs) {
        if (r.link && !r.link.isConnected && !e.contains(r.link)) {
          e.append(r.link);
        }
        if (r.node) {
          (r.link || e).append(r.node);
        } else {
          const span = spanFor(r.props, r.base, this.fonts);
          const container = r.link || e;
          if (span) {
            span.textContent = r.text;
            container.append(span);
          } else {
            container.append(r.text);
          }
        }
      }
      if (!e.textContent && !e.querySelector('img, sup')) e.replaceChildren(document.createElement('br'));
      else if (e.lastChild?.nodeName === 'BR') e.append(document.createElement('br'));
      para = [];
      // a link that goes on in the next paragraph: a new <a> there
      for (const f of fields) {
        if (!f.link) continue;
        const a = document.createElement('a');
        a.setAttribute('href', f.link.getAttribute('href'));
        f.link = a;
      }
      const inTable = (props.inTable || (props.depth || 0) > 0) && !inNote;
      if (kind === 'cell' || (inTable && kind === 'par')) {
        cell.push(e);
        if (kind === 'cell') {
          if (!table) table = { rows: [] };
          row.push(cell);
          cell = [];
        }
        return;
      }
      if (table) finishTable();
      if ((pendingBreak || props.pageBreak) && !inNote) {
        const hr = document.createElement('hr');
        hr.className = 'ws-page-break';
        out.append(hr);
        lists.length = 0;
      }
      pendingBreak = false;
      // lists
      const lsid = props.ilfo ? this.lfos[props.ilfo - 1] : undefined;
      const levels = lsid !== undefined ? this.lists.get(lsid) : null;
      if (props.ilfo && props.ilfo < 2000 && e.nodeName === 'P') {
        const level = Math.min(8, props.ilvl || 0);
        const info = levels?.[level] || { format: 'bullet', start: 1 };
        addListItem(lists, out, e, level, `${props.ilfo}`, info, this.counters || (this.counters = new Map()));
        return;
      }
      lists.length = 0;
      out.append(e);
    };

    for (let cp = start; cp < end && cp < text.length; cp++) {
      const ch = text.charCodeAt(cp);
      // fields: the instruction (0x13 to 0x14) is read, the result (0x14 to 0x15) kept
      if (ch === 0x13) {
        if (fields.length < 64) fields.push({ instr: '', result: false, link: null });
        continue;
      }
      if (ch === 0x14) {
        const f = fields[fields.length - 1];
        if (f) {
          f.result = true;
          const m = /^\s*HYPERLINK\s+(\\l\s+)?"([^"]*)"/i.exec(f.instr) || /^\s*HYPERLINK\s+(\\l\s+)?(\S+)/i.exec(f.instr);
          if (m && m[2]) {
            const a = document.createElement('a');
            a.setAttribute('href', m[1] ? `#${m[2]}` : m[2]);
            f.link = a;
          }
        }
        continue;
      }
      if (ch === 0x15) {
        fields.pop();
        continue;
      }
      const field = fields[fields.length - 1];
      if (field && !field.result) {
        field.instr += text[cp];
        continue;
      }
      const link = [...fields].reverse().find((f) => f.link)?.link || null;
      if (ch === 0x0d) {
        endParagraph(cp, 'par');
        continue;
      }
      if (ch === 0x07) {
        const { props } = this.paraPropsAt(cp);
        if (props.rowEnd || (!para.length && !cell.length && row.length && props.rowEnd !== false && this.papx.length === 0)) {
          // the end of a row
          if (para.length) endParagraph(cp, 'cell');
          if (!table) table = { rows: [] };
          if (row.length && table.rows.length < MAX_ROWS) table.rows.push({ cells: row, defs: props.cells || null });
          row = [];
          cell = [];
          continue;
        }
        endParagraph(cp, 'cell');
        continue;
      }
      if (ch === 0x0c) {
        if (para.length) endParagraph(cp, 'par');
        pendingBreak = true;
        continue;
      }
      const props = this.charPropsAt(cp, this.paraPropsAt(cp).style.char);
      if (props.hidden) continue;
      const noteRef = inNote ? null : this.noteRef(cp);
      if (noteRef) {
        // a note reference: the i-th reference belongs to the i-th note text
        const [kind, index] = noteRef;
        const range = this.noteTexts[kind][index];
        let html = '';
        if (range) {
          const holder = document.createElement('div');
          this.build(range[0], range[1], holder, true);
          // the space after the number of the note
          const walker = document.createTreeWalker(holder, NodeFilter.SHOW_TEXT);
          const first = walker.nextNode();
          if (first) first.data = first.data.replace(/^\s+/, '');
          html = holder.innerHTML;
        }
        para.push({ node: createMark(kind, html), link });
        continue;
      }
      if (props.special) continue;   // pictures, objects, the number inside a note
      let s;
      if (ch === 0x0b) {
        para.push({ node: document.createElement('br'), link });
        continue;
      }
      if (ch === 0x1e) s = '‑';
      else if (ch === 0x1f) s = '­';
      else if (ch === 0x09 || ch >= 0x20) s = text[cp];
      else continue;
      para.push({ text: s, props, link });
    }
    if (para.length) endParagraph(Math.max(start, end - 1), 'par');
    if (cell.length) {
      row.push(cell);
      cell = [];
    }
    if (table || row.length) {
      if (!table) table = { rows: [] };
      finishTable();
    }
  }

  // [kind, index] if a footnote or endnote reference is at cp.
  noteRef(cp) {
    if (!this.refs) {
      this.refs = new Map();
      const tb = this.table;
      for (const [kind, index] of [['foot', 2], ['end', 46]]) {
        const { fc, lcb } = this.fcLcb(index);
        if (!lcb || fc + lcb > tb.length) continue;
        const n = Math.floor((lcb - 4) / 6);
        for (let i = 0; i < n && i < 10000; i++) this.refs.set(u32(tb, fc + i * 4), [kind, i]);
      }
    }
    return this.refs.get(cp) || null;
  }
}

// Neighbouring characters with the same format and link become one run.
function mergeRuns(items) {
  const out = [];
  for (const r of items) {
    const last = out[out.length - 1];
    if (last && !r.node && !last.node && last.link === r.link && last.base === r.base && JSON.stringify(last.props) === JSON.stringify(r.props)) {
      last.text += r.text;
    } else {
      out.push(r.node ? { ...r } : { ...r, text: r.text });
    }
  }
  return out;
}

function addListItem(lists, out, paragraph, level, key, info, counters) {
  const ordered = info.format !== 'bullet' && info.format !== 'none';
  while (lists.length && (lists[lists.length - 1].level > level ||
    (lists[lists.length - 1].level === level && lists[lists.length - 1].key !== key))) lists.pop();
  let top = lists[lists.length - 1];
  if (!top || top.level < level) {
    const list = document.createElement(ordered ? 'ol' : 'ul');
    if (ordered) {
      list.style.listStyleType = info.format;
      const start = (info.start ?? 1) + (counters.get(`${key}:${level}`) || 0);
      if (start !== 1) list.setAttribute('start', String(start));
    } else if (info.text === 'o') {
      list.style.listStyleType = 'circle';
    } else if (info.text === '' || info.text === '▪') {
      list.style.listStyleType = 'square';
    } else if (info.text === '-' || info.text === '–') {
      list.className = 'dash';
    }
    if (top && top.item) top.item.append(list);
    else out.append(list);
    top = { level, key, list, item: null };
    lists.push(top);
  }
  const li = document.createElement('li');
  for (const prop of ['text-align', 'line-height']) {
    const v = paragraph.style.getPropertyValue(prop);
    if (v) li.style.setProperty(prop, v);
  }
  while (paragraph.firstChild) li.append(paragraph.firstChild);
  top.list.append(li);
  top.item = li;
  if (ordered) {
    counters.set(`${key}:${level}`, (counters.get(`${key}:${level}`) || 0) + 1);
    for (let l = level + 1; l < 9; l++) counters.delete(`${key}:${l}`);
  }
}

// A span with the character format that differs from the paragraph's style (null if none).
function spanFor(p, base, fonts) {
  const span = document.createElement('span');
  const s = span.style;
  if (!!p.bold !== !!base.bold) s.fontWeight = p.bold ? 'bold' : 'normal';
  if (!!p.italic !== !!base.italic) s.fontStyle = p.italic ? 'italic' : 'normal';
  const deco = [];
  if (p.underline) deco.push('underline');
  if (p.strike) deco.push('line-through');
  if (deco.length && (!!p.underline !== !!base.underline || !!p.strike !== !!base.strike)) s.textDecorationLine = deco.join(' ');
  else if (!deco.length && (base.underline || base.strike)) s.textDecorationLine = 'none';
  if (p.size && p.size !== base.size && !p.vert) s.fontSize = `${p.size}pt`;
  if (p.font !== undefined && p.font !== base.font && fonts[p.font]) {
    const f = fonts[p.font];
    s.fontFamily = /[\s,]/.test(f) ? `"${f.replace(/"/g, '')}"` : f;
  }
  if (p.color && p.color !== base.color) s.color = p.color;
  if (p.background) s.backgroundColor = p.background;
  if (p.vert) {
    s.verticalAlign = p.vert;
    s.fontSize = 'smaller';
  }
  if (p.caps && !base.caps) s.textTransform = 'uppercase';
  if (p.smallCaps && !base.smallCaps) s.fontVariant = 'small-caps';
  return span.getAttribute('style') ? span : null;
}

// Reads a .doc file. Returns {html, page, hf, styles, noteFormats, extras}.
export function parseDoc(bytes) {
  try {
    return new DocReader(bytes).read();
  } catch (e) {
    if (e instanceof FormatError) throw e;
    throw err();
  }
}
