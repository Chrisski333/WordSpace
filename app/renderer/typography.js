// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// OpenType features of the text (ligatures, number forms and spacing, stylistic sets, contextual
// alternates, fractions, ordinals, slashed zero, swashes, case-sensitive forms).
//
// In the document they are the CSS property font-feature-settings ('"liga" 0, "tnum" 1'); in
// .wsd/.txtp files the attribute "features" ("liga=0,tnum=1", as in TextPAD).

const MAX_FEATURES = 64;
const TAG = /^[A-Za-z0-9 ]{4}$/;

// "liga=0,tnum=1" -> Map(tag -> value)
export function parseFeatures(text) {
  const map = new Map();
  for (const part of String(text || '').split(',')) {
    const m = /^\s*([A-Za-z0-9 ]{4})=(\d{1,5})\s*$/.exec(part);
    if (!m) continue;
    map.set(m[1], Math.min(65535, Number(m[2])));
    if (map.size >= MAX_FEATURES) break;
  }
  return map;
}

export function joinFeatures(map) {
  return [...map].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join(',');
}

// The CSS value of font-feature-settings -> Map. Accepts '"liga" 0, "tnum"', "on"/"off".
export function cssToFeatures(css) {
  const map = new Map();
  if (!css || css === 'normal') return map;
  for (const part of css.split(',')) {
    const m = /^\s*["']([^"']{4})["']\s*(on|off|\d+)?\s*$/.exec(part);
    if (!m || !TAG.test(m[1])) continue;
    const value = m[2] === undefined || m[2] === 'on' ? 1 : m[2] === 'off' ? 0 : Math.min(65535, Number(m[2]));
    map.set(m[1], value);
    if (map.size >= MAX_FEATURES) break;
  }
  return map;
}

export function featuresToCss(map) {
  if (!map.size) return '';
  return [...map].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `"${k}" ${v}`).join(', ');
}

// The choices of the font dialog <-> features.
export const LIGATURES = {
  default: [],
  none: [['liga', 0], ['clig', 0]],
  standard: [['liga', 1], ['clig', 0]],
  contextual: [['liga', 1], ['clig', 1]],
  all: [['liga', 1], ['clig', 1], ['dlig', 1], ['hlig', 1]],
};

export function ligatureChoice(map) {
  if (!['liga', 'clig', 'dlig', 'hlig'].some((k) => map.has(k))) return 'default';
  if (map.get('liga') === 0) return 'none';
  if (map.get('dlig') === 1 || map.get('hlig') === 1) return 'all';
  if (map.get('clig') === 1) return 'contextual';
  return 'standard';
}

// The settings of the dialog from features: {ligatures, numForm, numSpacing, set, calt, frac, ordn, zero, swsh, case}
export function dialogValues(map) {
  let set = 0;
  for (let i = 1; i <= 20; i++) if (map.get(`ss${String(i).padStart(2, '0')}`) === 1) set = i;
  return {
    ligatures: ligatureChoice(map),
    numForm: map.get('onum') === 1 ? 'oldstyle' : map.get('lnum') === 1 ? 'lining' : 'default',
    numSpacing: map.get('tnum') === 1 ? 'tabular' : map.get('pnum') === 1 ? 'proportional' : 'default',
    set, calt: map.get('calt') !== 0,
    frac: map.get('frac') === 1, ordn: map.get('ordn') === 1, zero: map.get('zero') === 1,
    swsh: map.get('swsh') === 1, case: map.get('case') === 1,
  };
}

export function featuresFromDialog(v) {
  const map = new Map(LIGATURES[v.ligatures] || []);
  if (v.numForm === 'oldstyle') map.set('onum', 1);
  if (v.numForm === 'lining') map.set('lnum', 1);
  if (v.numSpacing === 'tabular') map.set('tnum', 1);
  if (v.numSpacing === 'proportional') map.set('pnum', 1);
  if (v.set >= 1 && v.set <= 20) map.set(`ss${String(v.set).padStart(2, '0')}`, 1);
  if (!v.calt) map.set('calt', 0);
  for (const k of ['frac', 'ordn', 'zero', 'swsh', 'case']) if (v[k]) map.set(k, 1);
  return map;
}
