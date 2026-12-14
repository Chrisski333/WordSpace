import test from 'node:test';
import assert from 'node:assert/strict';
import { columnsToString, docxCols, equalColumns, narrowColumns, parseColumns } from '../app/renderer/columns.js';

test('column definitions as TextPAD writes them', () => {
  assert.equal(columnsToString(equalColumns(2)), 'TPCOL1|2|50.00,50.00|12.50|0|1');
  const d = parseColumns('TPCOL1|2|33.33,66.67|5.00|1|0');
  assert.equal(d.count, 2);
  assert.ok(Math.abs(d.widths[0] - 33.33) < 0.01);
  assert.equal(d.gap, 5);
  assert.equal(d.separator, true);
  assert.equal(d.balance, false);
  // five fields: older texts are not balanced
  assert.equal(parseColumns('TPCOL1|3|1,1,1|10|0').balance, false);
  assert.equal(parseColumns('nonsense').count, 1);
  assert.equal(parseColumns('TPCOL1|9|1|99|0|1').count, 4);
  assert.equal(columnsToString(narrowColumns('left')), 'TPCOL1|2|33.33,66.67|12.50|0|1');
});

test('Word columns', () => {
  assert.equal(docxCols(null, 9000), '<w:cols w:space="708"/>');
  assert.equal(docxCols(equalColumns(3), 9000), '<w:cols w:num="3" w:space="709" w:equalWidth="1"/>');
  assert.match(docxCols(narrowColumns('right'), 9000), /<w:col w:w="5528" w:space="709"\/><w:col w:w="2763"\/>/);
});
