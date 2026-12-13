// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// Number formats of page numbers and notes, with the names used in the files:
// arabic (1), roman (I), lowerRoman (i), lower (a), upper (A), symbols (*, †, ‡, ...).

export const NUMBER_FORMATS = ['arabic', 'roman', 'lowerRoman', 'lower', 'upper'];

export function roman(n) {
  if (n <= 0 || n >= 4000) return String(n);
  const table = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'],
    [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
  let out = '';
  for (const [value, letters] of table) {
    while (n >= value) {
      out += letters;
      n -= value;
    }
  }
  return out;
}

export function letters(n) {
  if (n <= 0) return String(n);
  let out = '';
  while (n > 0) {
    n--;
    out = String.fromCharCode(97 + (n % 26)) + out;
    n = Math.floor(n / 26);
  }
  return out;
}

const SYMBOLS = ['*', '†', '‡', '§', '‖', '¶'];

export function formatNumber(n, format) {
  switch (format) {
    case 'roman': return roman(n);
    case 'lowerRoman': return roman(n).toLowerCase();
    case 'lower': return letters(n);
    case 'upper': return letters(n).toUpperCase();
    case 'symbols': {
      const symbol = SYMBOLS[(n - 1) % SYMBOLS.length];
      return symbol.repeat(Math.floor((n - 1) / SYMBOLS.length) + 1);
    }
    default: return String(n);
  }
}
