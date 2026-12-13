// SPDX-License-Identifier: GPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { roman, letters, formatNumber } from '../app/renderer/numbering.js';

test('roman numerals', () => {
  assert.equal(roman(1), 'I');
  assert.equal(roman(4), 'IV');
  assert.equal(roman(1994), 'MCMXCIV');
  assert.equal(roman(0), '0');
});

test('letters', () => {
  assert.equal(letters(1), 'a');
  assert.equal(letters(26), 'z');
  assert.equal(letters(27), 'aa');
  assert.equal(letters(52), 'az');
});

test('formatNumber', () => {
  assert.equal(formatNumber(3, 'arabic'), '3');
  assert.equal(formatNumber(3, 'lowerRoman'), 'iii');
  assert.equal(formatNumber(3, 'upper'), 'C');
  assert.equal(formatNumber(1, 'symbols'), '*');
  assert.equal(formatNumber(7, 'symbols'), '**');
});
