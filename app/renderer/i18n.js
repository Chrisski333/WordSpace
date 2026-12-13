// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// Translations. The English text is the key; locales/<lang>.js holds the other languages
// (generated from tools/data.txt by tools/make-locales.js). "%1", "%2", ... are replaced by the
// arguments of t().

export const LANGUAGES = [
  ['en', 'English'], ['de', 'Deutsch'], ['fr', 'Français'], ['it', 'Italiano'],
  ['nl', 'Nederlands'], ['pt', 'Português'], ['es', 'Español'],
];

let table = {};
let current = 'en';

export async function loadLanguage(lang) {
  const code = LANGUAGES.some(([c]) => c === lang) ? lang : 'en';
  current = code;
  if (code === 'en') {
    table = {};
    return code;
  }
  try {
    table = (await import(`./locales/${code}.js`)).default;
  } catch {
    table = {};
    current = 'en';
  }
  document.documentElement.lang = current;
  return current;
}

export function language() {
  return current;
}

// Picks the interface language: the setting, else the system language, else English.
export function chooseLanguage(setting, systemLocale) {
  if (setting && setting !== 'system') return setting;
  const code = String(systemLocale || navigator.language || 'en').slice(0, 2).toLowerCase();
  return LANGUAGES.some(([c]) => c === code) ? code : 'en';
}

export function t(text, ...args) {
  let result = table[text] ?? text;
  args.forEach((arg, i) => {
    result = result.split(`%${i + 1}`).join(String(arg));
  });
  return result;
}

// Removes the "&" accelerator markers of the Qt texts ("&File" -> "File").
export function plain(text) {
  return text.replace(/&(?!&)/g, '').replace(/&&/g, '&');
}
