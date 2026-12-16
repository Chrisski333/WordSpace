// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// Colour choice as in Word: a palette with "Automatic" (or "No Color"), the theme colours with
// their lighter and darker variants, the standard colours, the recently used colours and
// "More Colors...", which opens a dialog with a honeycomb of standard colours and a custom
// colour field (RGB, HSL and hex).

import { el, dialog, okCancel, popupMenu, runFromMenu } from './ui.js';
import { t } from './i18n.js';

// The theme colours of Office: [colour, name, role].
const THEME = () => [
  ['#ffffff', t('White'), t('Background 1')], ['#000000', t('Black'), t('Text 1')],
  ['#e7e6e6', t('Light Gray'), t('Background 2')], ['#44546a', t('Blue-Gray'), t('Text 2')],
  ['#4472c4', t('Blue'), t('Accent 1')], ['#ed7d31', t('Orange'), t('Accent 2')],
  ['#a5a5a5', t('Gray'), t('Accent 3')], ['#ffc000', t('Gold'), t('Accent 4')],
  ['#5b9bd5', t('Blue'), t('Accent 5')], ['#70ad47', t('Green'), t('Accent 6')],
];

export const STANDARD_COLORS = () => [
  ['#c00000', t('Dark Red')], ['#ff0000', t('Red')], ['#ffc000', t('Orange')], ['#ffff00', t('Yellow')],
  ['#92d050', t('Light Green')], ['#00b050', t('Green')], ['#00b0f0', t('Light Blue')], ['#0070c0', t('Blue')],
  ['#002060', t('Dark Blue')], ['#7030a0', t('Purple')],
];

// ---------------------------------------------------------------------------
// Colour arithmetic
// ---------------------------------------------------------------------------

export function normalizeColor(value) {
  if (typeof value !== 'string') return '';
  let v = value.trim().toLowerCase();
  if (/^#[0-9a-f]{3}$/.test(v)) v = '#' + [...v.slice(1)].map((c) => c + c).join('');
  if (/^#[0-9a-f]{6}$/.test(v)) return v;
  const m = /^rgba?\(\s*(\d+)[ ,]+(\d+)[ ,]+(\d+)(?:[ ,/]+([\d.]+))?\s*\)$/.exec(v);
  if (m && (m[4] === undefined || Number(m[4]) > 0)) return rgbToHex([Number(m[1]), Number(m[2]), Number(m[3])]);
  return '';
}

export function hexToRgb(hex) {
  const v = normalizeColor(hex) || '#000000';
  return [1, 3, 5].map((i) => parseInt(v.slice(i, i + 2), 16));
}

export function rgbToHex(rgb) {
  return '#' + rgb.map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, '0')).join('');
}

// HSL with all parts in 0..1.
export function rgbToHsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h / 6, s, l];
}

export function hslToRgb([h, s, l]) {
  if (!s) return [l * 255, l * 255, l * 255];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (x) => {
    if (x < 0) x += 1;
    if (x > 1) x -= 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  return [f(h + 1 / 3) * 255, f(h) * 255, f(h - 1 / 3) * 255];
}

// Word's tints and shades: lighter by x moves the luminance towards white, darker towards black.
export function tint(hex, amount) {
  const [h, s, l] = rgbToHsl(hexToRgb(hex));
  const nl = amount >= 0 ? l + (1 - l) * amount : l * (1 + amount);
  return rgbToHex(hslToRgb([h, s, nl]));
}

// The five variants below a theme colour, as Word picks them from its luminance.
function variants(hex) {
  const l = rgbToHsl(hexToRgb(hex))[2];
  if (l >= 0.999) return [-0.05, -0.15, -0.25, -0.35, -0.5];
  if (l <= 0.001) return [0.5, 0.35, 0.25, 0.15, 0.05];
  if (l > 0.8) return [-0.1, -0.25, -0.5, -0.75, -0.9];
  if (l < 0.2) return [0.9, 0.75, 0.5, 0.25, 0.1];
  return [0.8, 0.6, 0.4, -0.25, -0.5];
}

function variantName(amount) {
  const percent = Math.round(Math.abs(amount) * 100);
  return amount > 0 ? t('Lighter %1 %', percent) : t('Darker %1 %', percent);
}

// ---------------------------------------------------------------------------
// Recently used colours (a convenience of this computer only)
// ---------------------------------------------------------------------------

const RECENT_KEY = 'ws-recent-colors';

function recentColors() {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    return Array.isArray(list) ? list.map(normalizeColor).filter(Boolean).slice(0, 10) : [];
  } catch {
    return [];
  }
}

function remember(color) {
  const c = normalizeColor(color);
  if (!c) return;
  const all = [...THEME().map(([x]) => x), ...STANDARD_COLORS().map(([x]) => x)];
  for (const [base] of THEME()) for (const v of variants(base)) all.push(tint(base, v));
  if (all.includes(c)) return;
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([c, ...recentColors().filter((x) => x !== c)].slice(0, 10)));
  } catch { /* storage not available */ }
}

// ---------------------------------------------------------------------------
// The palette
// ---------------------------------------------------------------------------

function swatchButton(color, title, value, pick) {
  return el('button', {
    type: 'button', class: 'cp-swatch' + (normalizeColor(value) === color ? ' selected' : ''), title, 'aria-label': title,
    style: `background:${color}`, onmousedown: (e) => e.preventDefault(),
    onclick: () => runFromMenu(() => pick(color)),
  });
}

// Opens the palette below anchor. empty: 'automatic' (text colours), 'none' (fills) or null.
// onPick receives '#rrggbb', or '' for "Automatic" / "No Color".
export function colorPalette(anchor, { value = '', empty = 'automatic', automaticColor = '#000000', title = t('More Colors...'), onPick, extra = [] }) {
  const pick = (color) => {
    if (color) remember(color);
    onPick(color);
  };
  const items = [];
  if (empty) {
    items.push({
      label: empty === 'none' ? t('No Color') : t('Automatic'),
      swatch: empty === 'none' ? 'transparent' : automaticColor, checked: !normalizeColor(value),
      run: () => onPick(''),
    });
  }
  const theme = THEME();
  const grid = el('div', { class: 'cp-theme' });
  for (const [color, name, role] of theme) grid.append(swatchButton(color, `${name}, ${role}`, value, pick));
  for (let row = 0; row < 5; row++) {
    for (const [color, name, role] of theme) {
      const amount = variants(color)[row];
      const c = tint(color, amount);
      grid.append(swatchButton(c, `${name}, ${role}, ${variantName(amount)}`, value, pick));
    }
  }
  const standard = el('div', { class: 'cp-row' }, STANDARD_COLORS().map(([c, name]) => swatchButton(c, name, value, pick)));
  const section = (label, node) => el('div', { class: 'cp-section' }, el('div', { class: 'cp-heading' }, label), node);
  const parts = [section(t('Theme Colors'), grid), section(t('Standard Colors'), standard)];
  const recent = recentColors();
  if (recent.length) parts.push(section(t('Recent Colors'), el('div', { class: 'cp-row' }, recent.map((c) => swatchButton(c, c.toUpperCase(), value, pick)))));
  items.push({ element: el('div', { class: 'cp-palette' }, parts) });
  items.push({ separator: true });
  items.push({ label: t('More Colors...'), icon: 'textcolor', run: async () => {
    const chosen = await moreColorsDialog(title.replace(/\.\.\.$/, ''), normalizeColor(value) || automaticColor);
    if (chosen) pick(chosen);
  } });
  for (const item of extra) items.push(item);
  return popupMenu(anchor, items);
}

// A button for dialogs: shows the colour and opens the palette. Use .value ('' = automatic / none).
export function colorButton(value, { empty = 'automatic', automaticColor = '#000000', label = '', onChange } = {}) {
  let current = normalizeColor(value);
  const swatch = el('span', { class: 'cb-swatch' });
  const text = el('span', { class: 'cb-text' });
  const node = el('button', { type: 'button', class: 'color-button', 'aria-label': label || t('Color:') }, swatch, text, el('span', { class: 'cb-arrow' }, '▾'));
  const show = () => {
    swatch.style.background = current || (empty === 'none' ? 'transparent' : automaticColor);
    swatch.classList.toggle('empty', !current && empty === 'none');
    text.textContent = current ? '' : (empty === 'none' ? t('No Color') : t('Automatic'));
  };
  node.addEventListener('click', () => colorPalette(node, {
    value: current, empty, automaticColor, onPick: (c) => {
      current = c;
      show();
      node.focus();
      if (onChange) onChange(c);
    },
  }));
  show();
  return {
    node,
    get value() { return current; },
    set value(v) { current = normalizeColor(v); show(); },
  };
}

// ---------------------------------------------------------------------------
// "More Colors..." dialog
// ---------------------------------------------------------------------------

// The honeycomb: hexagons with axial coordinates within radius 6 (127 cells). The centre is
// white, the hue follows the angle, the colours grow stronger and then darker towards the rim.
function honeycombColors() {
  const cells = [];
  const R = 6;
  for (let r = -R; r <= R; r++) {
    for (let q = Math.max(-R, -r - R); q <= Math.min(R, -r + R); q++) {
      const d = Math.max(Math.abs(q), Math.abs(r), Math.abs(-q - r));
      const x = Math.sqrt(3) * (q + r / 2);
      const y = 1.5 * r;
      const angle = Math.atan2(y, x);
      const hue = ((angle / (2 * Math.PI)) + 1 + 0.25) % 1;
      const light = [1, 0.9, 0.8, 0.7, 0.6, 0.47, 0.33][d];
      const sat = d === 0 ? 0 : [0, 1, 1, 1, 1, 1, 0.9][d];
      cells.push({ x, y, color: rgbToHex(hslToRgb([hue, sat, light])) });
    }
  }
  return cells;
}

function hexagon(cx, cy, size) {
  const points = [];
  for (let i = 0; i < 6; i++) {
    const a = Math.PI / 180 * (60 * i - 30);
    points.push(`${(cx + size * Math.cos(a)).toFixed(2)},${(cy + size * Math.sin(a)).toFixed(2)}`);
  }
  return points.join(' ');
}

const SVG_NS = 'http://www.w3.org/2000/svg';
function svg(tag, attrs) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

export async function moreColorsDialog(title, value = '#000000') {
  const original = normalizeColor(value) || '#000000';
  let current = original;
  let hsl = rgbToHsl(hexToRgb(current));
  const listeners = [];
  const setColor = (hex, keepHsl = null) => {
    current = normalizeColor(hex) || current;
    hsl = keepHsl || rgbToHsl(hexToRgb(current));
    for (const f of listeners) f();
  };

  // Standard tab: honeycomb and greys
  const size = 11;
  const cells = honeycombColors();
  const width = size * Math.sqrt(3) * 13 + 4;
  const height = size * 1.5 * 12 + size * 2 + 4;
  const comb = svg('svg', { width, height, viewBox: `${-width / 2} ${-height / 2} ${width} ${height}`, class: 'cp-comb', role: 'listbox' });
  const hexes = [];
  for (const c of cells) {
    const poly = svg('polygon', { points: hexagon(c.x * size, c.y * size, size), fill: c.color, 'data-color': c.color });
    poly.append(svg('title', {}));
    poly.firstChild.textContent = c.color.toUpperCase();
    comb.append(poly);
    hexes.push(poly);
  }
  const greys = svg('svg', { width: size * Math.sqrt(3) * 17 + 4, height: size * 2 + 6, class: 'cp-greys' });
  for (let i = 0; i < 16; i++) {
    const v = Math.round(255 - (255 / 15) * i);
    const color = rgbToHex([v, v, v]);
    const poly = svg('polygon', { points: hexagon(size + 2 + i * size * Math.sqrt(3), size + 3, size), fill: color, 'data-color': color });
    greys.append(poly);
    hexes.push(poly);
  }
  for (const svgNode of [comb, greys]) {
    svgNode.addEventListener('click', (e) => {
      const color = e.target.getAttribute?.('data-color');
      if (color) setColor(color);
    });
    svgNode.addEventListener('dblclick', (e) => {
      if (e.target.getAttribute?.('data-color')) svgNode.closest('.dialog')?.querySelector('.dialog-buttons button.primary')?.click();
    });
  }
  listeners.push(() => {
    for (const h of hexes) h.classList.toggle('selected', h.getAttribute('data-color') === current);
  });
  const standardTab = el('div', { class: 'cp-tab-page' }, el('div', { class: 'field-title' }, t('Colors:')), comb, greys);

  // Custom tab: hue × saturation field, luminance bar, values
  const field = el('div', { class: 'cp-field' });
  const cross = el('div', { class: 'cp-cross' });
  field.append(cross);
  const bar = el('div', { class: 'cp-bar' });
  const pointer = el('div', { class: 'cp-pointer' });
  bar.append(pointer);
  const drag = (node, fn) => {
    const move = (e) => {
      const r = node.getBoundingClientRect();
      fn(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)));
    };
    node.addEventListener('pointerdown', (e) => {
      node.setPointerCapture(e.pointerId);
      move(e);
      node.addEventListener('pointermove', move);
      node.addEventListener('pointerup', () => node.removeEventListener('pointermove', move), { once: true });
    });
  };
  drag(field, (x, y) => {
    const l = hsl[2] <= 0.001 || hsl[2] >= 0.999 ? 0.5 : hsl[2];
    const next = [x, 1 - y, l];
    setColor(rgbToHex(hslToRgb(next)), next);
  });
  drag(bar, (x, y) => {
    const next = [hsl[0], hsl[1], 1 - y];
    setColor(rgbToHex(hslToRgb(next)), next);
  });
  const model = el('select', null, el('option', { value: 'rgb' }, 'RGB'), el('option', { value: 'hsl' }, 'HSL'));
  const inputs = [0, 1, 2].map(() => el('input', { type: 'number', min: 0, max: 255, step: 1 }));
  const labels = [0, 1, 2].map(() => el('span'));
  const hex = el('input', { type: 'text', maxlength: 7, class: 'cp-hex', spellcheck: 'false' });
  const readInputs = () => {
    const v = inputs.map((i) => Math.max(0, Math.min(255, Math.round(Number(i.value) || 0))));
    if (model.value === 'rgb') setColor(rgbToHex(v));
    else {
      const next = v.map((x) => x / 255);
      setColor(rgbToHex(hslToRgb(next)), next);
    }
  };
  for (const i of inputs) i.addEventListener('input', readInputs);
  model.addEventListener('change', () => listeners.forEach((f) => f()));
  hex.addEventListener('change', () => {
    const v = normalizeColor(hex.value.startsWith('#') ? hex.value : '#' + hex.value);
    if (v) setColor(v);
    else hex.value = current.toUpperCase();
  });
  listeners.push(() => {
    cross.style.left = `${hsl[0] * 100}%`;
    cross.style.top = `${(1 - hsl[1]) * 100}%`;
    const mid = rgbToHex(hslToRgb([hsl[0], hsl[1], 0.5]));
    bar.style.background = `linear-gradient(to bottom, #ffffff, ${mid}, #000000)`;
    pointer.style.top = `${(1 - hsl[2]) * 100}%`;
    const rgb = model.value === 'rgb';
    const values = rgb ? hexToRgb(current) : hsl.map((x) => Math.round(x * 255));
    const names = rgb ? [t('Red:'), t('Green:'), t('Blue:')] : [t('Hue:'), t('Sat:'), t('Lum:')];
    inputs.forEach((input, i) => {
      if (document.activeElement !== input) input.value = String(values[i]);
      labels[i].textContent = names[i];
    });
    if (document.activeElement !== hex) hex.value = current.toUpperCase();
  });
  const customTab = el('div', { class: 'cp-tab-page', hidden: true },
    el('div', { class: 'field-title' }, t('Colors:')),
    el('div', { class: 'cp-custom' }, field, bar),
    el('div', { class: 'cp-values' },
      el('label', { class: 'field' }, el('span', null, t('Color model:')), model),
      ...inputs.map((input, i) => el('label', { class: 'field' }, labels[i], input)),
      el('label', { class: 'field' }, el('span', null, t('Hex:')), hex)));

  // Tabs and preview
  const tabs = [[t('Standard'), standardTab], [t('Custom'), customTab]];
  const tabRow = el('div', { class: 'cp-tabs', role: 'tablist' });
  tabs.forEach(([label, page], i) => {
    tabRow.append(el('button', {
      type: 'button', role: 'tab', class: 'cp-tab' + (i === 0 ? ' active' : ''),
      onclick: (e) => {
        tabs.forEach(([, p]) => { p.hidden = p !== page; });
        tabRow.querySelectorAll('.cp-tab').forEach((b) => b.classList.toggle('active', b === e.currentTarget));
      },
    }, label));
  });
  const newSwatch = el('div', { class: 'cp-new' });
  const preview = el('div', { class: 'cp-preview' },
    el('span', { class: 'cp-preview-label' }, t('New')), newSwatch,
    el('div', { class: 'cp-current', style: `background:${original}` }), el('span', { class: 'cp-preview-label' }, t('Current')));
  listeners.push(() => { newSwatch.style.background = current; });
  const content = el('div', { class: 'cp-dialog' }, el('div', null, tabRow, standardTab, customTab), preview);
  setColor(current, hsl);
  const result = await dialog(title || t('Colors'), content, okCancel(), { wide: true });
  if (!result) return null;
  remember(current);
  return current;
}
