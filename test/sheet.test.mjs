import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseNumber, tableToCsv, tableToXls } from '../app/renderer/formats/sheet.js';

const cell = (text, extra = {}) => ({ text, covered: false, rowSpan: 1, colSpan: 1, ...extra });

test('numbers are recognised, codes stay text', () => {
  assert.equal(parseNumber('1234.5'), 1234.5);
  assert.equal(parseNumber('1.234,5'), 1234.5);
  assert.equal(parseNumber('1,234.5'), 1234.5);
  assert.equal(parseNumber('-3e2'), -300);
  assert.equal(parseNumber('007'), null);
  assert.equal(parseNumber('abc'), null);
  assert.equal(parseNumber(''), null);
});

test('csv quotes separators and quotes', () => {
  const csv = tableToCsv({ rows: 1, columns: 2, cells: [[cell('a;b'), cell('say "hi"')]] });
  assert.equal(csv, '﻿"a;b";"say ""hi"""\r\n');
});

test('xls is a compound file with a workbook stream', () => {
  const bytes = tableToXls({ rows: 1, columns: 2, cells: [[cell('x', { background: '#ff0000', bold: true }), cell('2')]] });
  assert.deepEqual([...bytes.subarray(0, 8)], [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  assert.equal(bytes.length % 512, 0);
  // BOF record of the workbook stream in the first stream sector (header, FAT, directory before it)
  assert.deepEqual([...bytes.subarray(512 * 3, 512 * 3 + 2)], [0x09, 0x08]);
});
