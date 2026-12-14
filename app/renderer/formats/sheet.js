// WordSpace - export of a table as a spreadsheet: CSV, XLSX (Office Open XML), ODS (OpenDocument)
// and XLS (Excel 97-2003, BIFF8 records in an OLE2 compound file).
// SPDX-License-Identifier: GPL-3.0-or-later

import { ZipWriter } from './zip.js';
import { tableGrid, cssColorToHex } from './txtp.js';

const MAX_TEXT = 32767;

function esc(text) {
  return String(text).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c])
    // characters that XML 1.0 does not allow
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '');
}

// The cells of a table: data.cells[row][column] = {text, background, rowSpan, colSpan, covered, bold}.
export function readTableData(table) {
  const grid = tableGrid(table);
  const cells = [];
  for (let r = 0; r < grid.rows; r++) {
    cells.push([]);
    for (let c = 0; c < grid.columns; c++) cells[r].push({ text: '', covered: true, rowSpan: 1, colSpan: 1 });
  }
  for (const { cell, row, column } of grid.cells) {
    const style = getComputedStyle(cell);
    const text = (cell.innerText || cell.textContent || '').replace(/ /g, ' ').replace(/\n+$/, '').trim();
    const rowSpan = Math.min(Math.max(1, cell.rowSpan || 1), grid.rows - row);
    const colSpan = Math.min(Math.max(1, cell.colSpan || 1), grid.columns - column);
    cells[row][column] = {
      text: text.slice(0, MAX_TEXT),
      background: cssColorToHex(cell.style.backgroundColor || style.backgroundColor),
      bold: cell.tagName === 'TH' || Number(style.fontWeight) >= 600,
      rowSpan, colSpan, covered: false,
    };
  }
  return { rows: grid.rows, columns: grid.columns, cells };
}

// A number is written as a number, other cell text as text. Text such as "007" stays text, so that
// no digits are lost. Accepts "1234.5", "-1e3" and with a decimal comma "1.234,5" or "1234,5".
export function parseNumber(text) {
  const s = String(text).trim().replace(/−/g, '-');
  if (!s || s.length > 30) return null;
  const digits = s.replace(/^[-+]/, '');
  if (/^0\d/.test(digits)) return null;
  let value = null;
  if (/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(s)) value = Number(s);
  else if (/^[-+]?\d{1,3}(\.\d{3})+(,\d+)?$/.test(s) || /^[-+]?\d+,\d+$/.test(s)) {
    value = Number(s.replace(/\./g, '').replace(',', '.'));
  } else if (/^[-+]?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) value = Number(s.replace(/,/g, ''));
  return value !== null && Number.isFinite(value) ? value : null;
}

function numberText(value) {
  return String(Number(value.toPrecision(15)));
}

function columnName(column) {
  let name = '';
  for (let n = column + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + (n - 1) % 26) + name;
  return name;
}

const cellRef = (row, column) => columnName(column) + (row + 1);

// The cell formats used: one per combination of background and bold.
function formats(data) {
  const list = [];
  const index = new Map();
  for (const row of data.cells) {
    for (const cell of row) {
      if (cell.covered || (!cell.background && !cell.bold)) continue;
      const key = `${cell.background || ''}|${cell.bold ? 1 : 0}`;
      if (!index.has(key)) {
        index.set(key, list.length);
        list.push({ background: cell.background, bold: cell.bold });
      }
    }
  }
  return { list, of: (cell) => (cell.background || cell.bold ? index.get(`${cell.background || ''}|${cell.bold ? 1 : 0}`) + 1 : 0) };
}

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

// RFC 4180, separator ";" for the spreadsheet programs of most languages; with a byte order mark.
export function tableToCsv(data, separator = ';') {
  const lines = data.cells.map((row) => row.map((cell) => {
    const text = cell.covered ? '' : cell.text;
    return /[";,\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }).join(separator));
  return '﻿' + lines.join('\r\n') + '\r\n';
}

// ---------------------------------------------------------------------------
// XLSX
// ---------------------------------------------------------------------------

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

export async function tableToXlsx(data) {
  const fmt = formats(data);
  const zip = new ZipWriter();
  zip.add('[Content_Types].xml', XML +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
    '</Types>');
  zip.add('_rels/.rels', XML +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    `<Relationship Id="rId1" Type="${REL_NS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  zip.add('xl/workbook.xml', XML +
    `<workbook xmlns="${MAIN_NS}" xmlns:r="${REL_NS}"><sheets>` +
    '<sheet name="Table" sheetId="1" r:id="rId1"/></sheets></workbook>');
  zip.add('xl/_rels/workbook.xml.rels', XML +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    `<Relationship Id="rId1" Type="${REL_NS}/worksheet" Target="worksheets/sheet1.xml"/>` +
    `<Relationship Id="rId2" Type="${REL_NS}/styles" Target="styles.xml"/></Relationships>`);

  // Styles: format 0 is the normal cell, format 1 + k the k-th entry of fmt.list.
  const fills = fmt.list.filter((f) => f.background).map((f) => f.background)
    .filter((c, i, all) => all.indexOf(c) === i);
  const fillId = (color) => (color ? 2 + fills.indexOf(color) : 0);
  const xf = (f) => `<xf numFmtId="0" fontId="${f.bold ? 1 : 0}" fillId="${fillId(f.background)}" borderId="0" xfId="0"` +
    ` applyAlignment="1"${f.bold ? ' applyFont="1"' : ''}${f.background ? ' applyFill="1"' : ''}>` +
    '<alignment vertical="top" wrapText="1"/></xf>';
  zip.add('xl/styles.xml', XML +
    `<styleSheet xmlns="${MAIN_NS}">` +
    '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
    `<fills count="${2 + fills.length}"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>` +
    fills.map((c) => `<fill><patternFill patternType="solid"><fgColor rgb="FF${c.slice(1).toUpperCase()}"/><bgColor indexed="64"/></patternFill></fill>`).join('') +
    '</fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    `<cellXfs count="${1 + fmt.list.length}">${[{}, ...fmt.list].map(xf).join('')}</cellXfs>` +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
    '</styleSheet>');

  const merges = [];
  let rows = '';
  data.cells.forEach((row, r) => {
    let cells = '';
    row.forEach((cell, c) => {
      if (cell.covered) return;
      if (cell.rowSpan > 1 || cell.colSpan > 1) merges.push(`${cellRef(r, c)}:${cellRef(r + cell.rowSpan - 1, c + cell.colSpan - 1)}`);
      const style = fmt.of(cell);
      if (!cell.text && !style) return;
      const s = style ? ` s="${style}"` : '';
      const number = parseNumber(cell.text);
      if (number !== null) cells += `<c r="${cellRef(r, c)}"${s}><v>${numberText(number)}</v></c>`;
      else if (cell.text) cells += `<c r="${cellRef(r, c)}"${s} t="inlineStr"><is><t xml:space="preserve">${esc(cell.text)}</t></is></c>`;
      else cells += `<c r="${cellRef(r, c)}"${s}/>`;
    });
    rows += `<row r="${r + 1}">${cells}</row>`;
  });
  zip.add('xl/worksheets/sheet1.xml', XML +
    `<worksheet xmlns="${MAIN_NS}"><sheetData>${rows}</sheetData>` +
    (merges.length ? `<mergeCells count="${merges.length}">${merges.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : '') +
    '</worksheet>');
  return zip.finish();
}

// ---------------------------------------------------------------------------
// ODS
// ---------------------------------------------------------------------------

export async function tableToOds(data) {
  const fmt = formats(data);
  const zip = new ZipWriter();
  // "mimetype" comes first and uncompressed, so that programs can recognise the type
  zip.add('mimetype', 'application/vnd.oasis.opendocument.spreadsheet', false);
  zip.add('META-INF/manifest.xml', XML +
    '<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2">' +
    '<manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.spreadsheet"/>' +
    '<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>' +
    '</manifest:manifest>');
  const styles = fmt.list.map((f, i) => `<style:style style:name="ce${i + 1}" style:family="table-cell">` +
    `<style:table-cell-properties style:vertical-align="top"${f.background ? ` fo:background-color="${f.background}"` : ''}/>` +
    (f.bold ? '<style:text-properties fo:font-weight="bold"/>' : '') + '</style:style>').join('');
  let rows = '';
  for (const row of data.cells) {
    rows += '<table:table-row>';
    for (const cell of row) {
      if (cell.covered) {
        rows += '<table:covered-table-cell/>';
        continue;
      }
      let attrs = '';
      const style = fmt.of(cell);
      if (style) attrs += ` table:style-name="ce${style}"`;
      if (cell.colSpan > 1) attrs += ` table:number-columns-spanned="${cell.colSpan}"`;
      if (cell.rowSpan > 1) attrs += ` table:number-rows-spanned="${cell.rowSpan}"`;
      const number = parseNumber(cell.text);
      if (number !== null) {
        rows += `<table:table-cell${attrs} office:value-type="float" office:value="${numberText(number)}"><text:p>${esc(cell.text)}</text:p></table:table-cell>`;
      } else if (cell.text) {
        rows += `<table:table-cell${attrs} office:value-type="string">` +
          cell.text.split('\n').map((line) => `<text:p>${esc(line)}</text:p>`).join('') + '</table:table-cell>';
      } else rows += `<table:table-cell${attrs}/>`;
    }
    rows += '</table:table-row>';
  }
  zip.add('content.xml', XML +
    '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"' +
    ' xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"' +
    ' xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"' +
    ` office:version="1.2"><office:automatic-styles>${styles}</office:automatic-styles>` +
    '<office:body><office:spreadsheet><table:table table:name="Table">' +
    `<table:table-column table:number-columns-repeated="${Math.max(1, data.columns)}"/>${rows}` +
    '</table:table></office:spreadsheet></office:body></office:document-content>');
  return zip.finish();
}

// ---------------------------------------------------------------------------
// XLS (BIFF8)
// ---------------------------------------------------------------------------

class Bytes {
  constructor() {
    this.parts = [];
    this.length = 0;
  }
  push(bytes) {
    this.parts.push(bytes);
    this.length += bytes.length;
    return this;
  }
  u8(...values) {
    return this.push(Uint8Array.from(values));
  }
  u16(...values) {
    const b = new Uint8Array(values.length * 2);
    values.forEach((v, i) => { b[i * 2] = v & 255; b[i * 2 + 1] = (v >> 8) & 255; });
    return this.push(b);
  }
  u32(...values) {
    const b = new Uint8Array(values.length * 4);
    const view = new DataView(b.buffer);
    values.forEach((v, i) => view.setUint32(i * 4, v >>> 0, true));
    return this.push(b);
  }
  f64(value) {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setFloat64(0, value, true);
    return this.push(b);
  }
  utf16(text) {
    for (let i = 0; i < text.length; i++) this.u16(text.charCodeAt(i));
    return this;
  }
  bytes() {
    const out = new Uint8Array(this.length);
    let at = 0;
    for (const p of this.parts) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  }
}

function record(out, type, data = new Uint8Array(0)) {
  out.u16(type, data.length).push(data);
}

// XLUnicodeString with a 16-bit length, always UTF-16
function string16(text) {
  return new Bytes().u16(text.length).u8(1).utf16(text).bytes();
}

// The XF record (cell format). fill is a palette index (8 to 63) or 0 for no fill.
function xfRecord(style, fill, wrap, font = 0) {
  return new Bytes()
    .u16(font, 0, style ? 0xfff5 : 0x0001)
    .u8(0x20 | (wrap ? 0x08 : 0), 0, 0, style ? 0xf4 : (fill || font ? 0x40 | (font ? 0x08 : 0) : 0))
    .u32(0, fill ? 1 << 26 : 0)
    .u16((fill || 64) | (65 << 7))
    .bytes();
}

function fontRecord(bold) {
  return new Bytes().u16(200, 0, 0x7fff, bold ? 700 : 400, 0).u8(0, 0, 0, 0, 5, 1).utf16('Arial').bytes();
}

function xlsWorkbook(data) {
  // Background colours go into the palette from index 8 on (at most 56 colours).
  const colors = [];
  for (const row of data.cells) {
    for (const cell of row) {
      if (!cell.covered && cell.background && !colors.includes(cell.background) && colors.length < 56) colors.push(cell.background);
    }
  }
  // Cell formats: 0-14 style XFs, 15 the normal cell, then for each (colour or none) x bold x wrap one.
  const xfIndex = (cell) => {
    const color = cell.background ? colors.indexOf(cell.background) : -1;
    return 15 + ((color + 1) * 4) + (cell.bold ? 2 : 0) + (cell.text.includes('\n') ? 1 : 0);
  };

  const strings = [];
  const stringIndex = new Map();
  let stringCount = 0;
  for (const row of data.cells) {
    for (const cell of row) {
      if (cell.covered || !cell.text || parseNumber(cell.text) !== null) continue;
      stringCount++;
      if (!stringIndex.has(cell.text)) {
        stringIndex.set(cell.text, strings.length);
        strings.push(cell.text);
      }
    }
  }

  const bof = (kind) => new Bytes().u16(0x0600, kind, 0x0dbb, 0x07cc).u32(0, 6).bytes();
  const globals = new Bytes();
  record(globals, 0x0809, bof(0x0005));
  record(globals, 0x0042, new Bytes().u16(1200).bytes());  // code page: UTF-16
  record(globals, 0x003d, new Bytes().u16(0, 0, 0x3a5c, 0x23be, 0x0038, 0, 0, 1, 0x0258).bytes());
  // Fonts 0-3 (Excel skips index 4), font 5 bold.
  for (let i = 0; i < 4; i++) record(globals, 0x0031, fontRecord(false));
  record(globals, 0x0031, fontRecord(true));
  for (let i = 0; i < 15; i++) record(globals, 0x00e0, xfRecord(true, 0, false));
  for (let color = -1; color < colors.length; color++) {
    for (const bold of [false, true]) {
      for (const wrap of [false, true]) record(globals, 0x00e0, xfRecord(false, color < 0 ? 0 : 8 + color, wrap, bold ? 5 : 0));
    }
  }
  record(globals, 0x0293, Uint8Array.from([0x00, 0x80, 0x00, 0xff]));  // style "Normal"
  if (colors.length) {
    const palette = new Bytes().u16(56);
    for (let i = 0; i < 56; i++) {
      const hex = colors[i] || '#ffffff';
      palette.u8(parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16), 0);
    }
    record(globals, 0x0092, palette.bytes());
  }
  // The sheet record holds the position of the sheet in the stream; it is filled in below.
  const boundSheetAt = globals.length + 4;
  record(globals, 0x0085, new Bytes().u32(0).u8(0, 0, 5, 1).utf16('Table').bytes());
  // Shared string table. A record holds at most 8224 bytes; further strings follow in CONTINUE
  // records, each starting with a whole string.
  let current = new Bytes().u32(stringCount, strings.length);
  let type = 0x00fc;
  for (const text of strings) {
    const encoded = string16(text.slice(0, 4000));
    if (current.length + encoded.length > 8224) {
      record(globals, type, current.bytes());
      current = new Bytes();
      type = 0x003c;
    }
    current.push(encoded);
  }
  record(globals, type, current.bytes());
  record(globals, 0x000a);

  const sheet = new Bytes();
  record(sheet, 0x0809, bof(0x0010));
  record(sheet, 0x0200, new Bytes().u32(0, data.rows).u16(0, data.columns, 0).bytes());
  record(sheet, 0x023e, new Bytes().u16(0x06b6, 0, 0, 64, 0, 0, 0, 0, 0).bytes());
  const merges = [];
  data.cells.forEach((row, r) => {
    row.forEach((cell, c) => {
      if (cell.covered) return;
      if (cell.rowSpan > 1 || cell.colSpan > 1) merges.push([r, r + cell.rowSpan - 1, c, c + cell.colSpan - 1]);
      const head = new Bytes().u16(r, c, xfIndex(cell));
      const number = parseNumber(cell.text);
      if (!cell.text) {
        if (cell.background || cell.bold) record(sheet, 0x0201, head.bytes());  // BLANK
      } else if (number !== null) record(sheet, 0x0203, head.f64(number).bytes());  // NUMBER
      else record(sheet, 0x00fd, head.u32(stringIndex.get(cell.text)).bytes());  // LABELSST
    });
  });
  for (let i = 0; i < merges.length; i += 1000) {
    const part = merges.slice(i, i + 1000);
    const rec = new Bytes().u16(part.length);
    for (const m of part) rec.u16(...m);
    record(sheet, 0x00e5, rec.bytes());  // MERGEDCELLS
  }
  record(sheet, 0x000a);

  const g = globals.bytes();
  new DataView(g.buffer).setUint32(boundSheetAt, g.length, true);
  const s = sheet.bytes();
  // Streams below 4096 bytes would belong in the mini stream; padding avoids it.
  const out = new Uint8Array(Math.max(4096, g.length + s.length));
  out.set(g);
  out.set(s, g.length);
  return out;
}

// An OLE2 compound file (version 3, 512-byte sectors) with the single stream "Workbook".
function compoundFile(stream) {
  const FREE = 0xffffffff;
  const END = 0xfffffffe;
  const FAT = 0xfffffffd;
  const DIFAT = 0xfffffffc;
  const streamSectors = Math.ceil(stream.length / 512);
  // FAT sectors hold 128 entries each and also cover themselves, the DIFAT sectors and the
  // directory sector. The header lists 109 FAT sectors, each DIFAT sector 127 more.
  let fatSectors = 1;
  let difatSectors = 0;
  for (;;) {
    difatSectors = Math.max(0, Math.ceil((fatSectors - 109) / 127));
    if (fatSectors * 128 >= fatSectors + difatSectors + 1 + streamSectors) break;
    fatSectors++;
  }
  const difatStart = fatSectors;
  const directorySector = fatSectors + difatSectors;
  const firstStreamSector = directorySector + 1;
  const total = firstStreamSector + streamSectors;

  const out = new Uint8Array(512 * (1 + total));
  const view = new DataView(out.buffer);
  out.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  view.setUint16(24, 0x003e, true);
  view.setUint16(26, 0x0003, true);
  view.setUint16(28, 0xfffe, true);
  view.setUint16(30, 9, true);
  view.setUint16(32, 6, true);
  view.setUint32(44, fatSectors, true);
  view.setUint32(48, directorySector, true);
  view.setUint32(56, 4096, true);
  view.setUint32(60, END, true);
  view.setUint32(68, difatSectors ? difatStart : END, true);
  view.setUint32(72, difatSectors, true);
  for (let i = 0; i < 109; i++) view.setUint32(76 + i * 4, i < fatSectors ? i : FREE, true);
  const sector = (n) => 512 * (n + 1);
  // DIFAT sectors: 127 FAT sector numbers and the next DIFAT sector
  for (let d = 0; d < difatSectors; d++) {
    const base = sector(difatStart + d);
    for (let i = 0; i < 127; i++) {
      const fat = 109 + d * 127 + i;
      view.setUint32(base + i * 4, fat < fatSectors ? fat : FREE, true);
    }
    view.setUint32(base + 508, d + 1 < difatSectors ? difatStart + d + 1 : END, true);
  }
  // FAT
  const fat = (index, value) => view.setUint32(sector(Math.floor(index / 128)) + (index % 128) * 4, value, true);
  for (let i = 0; i < fatSectors * 128; i++) fat(i, FREE);
  for (let i = 0; i < fatSectors; i++) fat(i, FAT);
  for (let i = 0; i < difatSectors; i++) fat(difatStart + i, DIFAT);
  fat(directorySector, END);
  for (let i = 0; i < streamSectors; i++) fat(firstStreamSector + i, i + 1 < streamSectors ? firstStreamSector + i + 1 : END);
  // Directory: root, workbook, two empty entries
  const entry = (n, name, type, child, start, size) => {
    const base = sector(directorySector) + n * 128;
    for (let i = 0; i < name.length; i++) view.setUint16(base + i * 2, name.charCodeAt(i), true);
    view.setUint16(base + 64, name ? (name.length + 1) * 2 : 0, true);
    out[base + 66] = type;
    out[base + 67] = 1;
    view.setUint32(base + 68, FREE, true);
    view.setUint32(base + 72, FREE, true);
    view.setUint32(base + 76, child, true);
    view.setUint32(base + 116, start, true);
    view.setUint32(base + 120, size, true);
  };
  entry(0, 'Root Entry', 5, 1, END, 0);
  entry(1, 'Workbook', 2, FREE, firstStreamSector, stream.length);
  entry(2, '', 0, FREE, 0, 0);
  entry(3, '', 0, FREE, 0, 0);
  out.set(stream, sector(firstStreamSector));
  return out;
}

export function tableToXls(data) {
  return compoundFile(xlsWorkbook(data));
}

// The file for a path's extension (csv, xlsx, ods, xls); text for CSV, bytes otherwise.
export async function exportTable(table, extension) {
  const data = readTableData(table);
  switch (extension) {
    case 'xlsx': return tableToXlsx(data);
    case 'ods': return tableToOds(data);
    case 'xls': return tableToXls(data);
    default: return tableToCsv(data);
  }
}
